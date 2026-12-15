import {
  EventType,
  type ActivityMessage,
  type AssistantMessage,
  type Message,
  type UserMessage,
} from '@ag-ui/client';

/** The fold needs only the payload of each row, in journal order. */
export interface JournalEventLike {
  readonly payload: unknown;
}

/**
 * A caller can start at any journal position by supplying the assistant messages
 * and tool results already painted there. Use the continued message's wire id
 * and the calls' raw argument prefixes, which need not be complete JSON yet.
 */
export interface JournalMessageState {
  readonly messages: readonly Message[];
}

export const EMPTY_JOURNAL_MESSAGES: JournalMessageState = { messages: [] };

/** The CUSTOM event name the Agent records for an admitted image-bearing user message. */
export const USER_MESSAGE_CUSTOM_NAME = 'anywear.user_message';
/** The structured-activity type Agent-returned wardrobe images use. */
export const IMAGE_ACTIVITY_TYPE = 'anywear.image';
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasText(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function sameJson(left: unknown, right: unknown): boolean {
  try {
    return JSON.stringify(left) === JSON.stringify(right);
  } catch {
    return false;
  }
}

/** The protocol events that end an attempt, including one that parks. */
export function isTerminator(type: unknown): boolean {
  return type === EventType.RUN_FINISHED || type === EventType.RUN_ERROR;
}

/** A resume appends to the same run, so only the last row can still name a park. */
export function isParkedPage(rows: readonly JournalEventLike[]): boolean {
  const last = rows[rows.length - 1]?.payload;
  return isRecord(last) && last.type === EventType.RUN_FINISHED
    && isRecord(last.outcome) && last.outcome.type === 'interrupt';
}

function isAssistant(message: Message): message is AssistantMessage {
  return message.role === 'assistant';
}

function putAssistant(state: JournalMessageState, message: AssistantMessage): JournalMessageState {
  const messages = [...state.messages];
  const index = messages.findIndex((item) => item.role === 'assistant' && item.id === message.id);
  if (index < 0) messages.push(message);
  else messages[index] = message;
  return { messages };
}

/**
 * The journal-only `CUSTOM anywear.user_message` record carries the admitted
 * user message with its text and image refs. It replaces an earlier copy of the
 * same wire message id, so a replayed journal cannot duplicate the bubble.
 */
function applyUserMessage(state: JournalMessageState, event: Record<string, unknown>): JournalMessageState {
  if (event.name !== USER_MESSAGE_CUSTOM_NAME) return state;
  const value = isRecord(event.value) ? event.value : undefined;
  const raw = value?.message;
  if (!isRecord(raw) || raw.role !== 'user' || !hasText(raw.id)) return state;
  if (typeof raw.content !== 'string' && !Array.isArray(raw.content)) return state;
  const message = raw as unknown as UserMessage;
  const index = state.messages.findIndex((item) => item.role === 'user' && item.id === message.id);
  if (index < 0) return { messages: [...state.messages, message] };
  const existing = state.messages[index];
  if (sameJson(existing, message)) return state;
  return { messages: state.messages.map((item, itemIndex) => itemIndex === index ? message : item) };
}

/**
 * `ACTIVITY_SNAPSHOT anywear.image` becomes the same structured-activity message
 * the parked `MESSAGES_SNAPSHOT` carries. `fromAgUiMessages` attaches it to the
 * owning assistant message as the `agui-activity/anywear.image` data part.
 */
function applyImageActivity(state: JournalMessageState, event: Record<string, unknown>): JournalMessageState {
  if (event.activityType !== IMAGE_ACTIVITY_TYPE || !hasText(event.messageId)) return state;
  const content = isRecord(event.content) ? event.content : undefined;
  if (content === undefined || !Array.isArray(content.images)) return state;
  const id = event.messageId;
  const index = state.messages.findIndex((item) => item.role === 'activity' && item.id === id);
  if (index >= 0) {
    if (event.replace === false) return state;
    const existing = state.messages[index] as ActivityMessage;
    if (sameJson(existing.content, content) && existing.activityType === IMAGE_ACTIVITY_TYPE) return state;
    const replacement: ActivityMessage = {
      id,
      role: 'activity',
      activityType: IMAGE_ACTIVITY_TYPE,
      content,
    };
    return { messages: state.messages.map((item, itemIndex) => itemIndex === index ? replacement : item) };
  }
  const message: ActivityMessage = {
    id,
    role: 'activity',
    activityType: IMAGE_ACTIVITY_TYPE,
    content,
  };
  return { messages: [...state.messages, message] };
}

/**
 * Only the first non-empty delta gives a block its place in the transcript.
 * A park's snapshot repeats text already in the journal, so it adds nothing.
 *
 * A row that adds nothing to the transcript returns the very same state, which
 * is what lets a warm reattach acknowledge only what it painted (#473). Tool
 * rows carry no message id, so they are routed by `toolCallId` to the message
 * that owns the call — the one a caller may have seeded before this fold.
 */
export function applyJournalEvent(state: JournalMessageState, row: JournalEventLike): JournalMessageState {
  const event = row.payload;
  if (!isRecord(event)) return state;
  const { type, messageId, delta, toolCallId } = event;
  if (type === EventType.CUSTOM) return applyUserMessage(state, event);
  if (type === EventType.ACTIVITY_SNAPSHOT) return applyImageActivity(state, event);

  const assistants = state.messages.filter(isAssistant);
  if (type === EventType.TEXT_MESSAGE_CONTENT) {
    if (!hasText(messageId) || !hasText(delta)) return state;
    const existing = assistants.find((message) => message.id === messageId);
    return putAssistant(state, {
      ...existing, role: 'assistant', id: messageId, content: (existing?.content ?? '') + delta,
    });
  }

  if (!hasText(toolCallId)) return state;
  const owner = assistants.find((message) => message.toolCalls?.some((call) => call.id === toolCallId));
  if (type === EventType.TOOL_CALL_START) {
    const { parentMessageId, toolCallName } = event;
    if (!hasText(toolCallName)) return state;
    const parent = owner ?? (hasText(parentMessageId)
      ? assistants.find((message) => message.id === parentMessageId)
      : assistants[assistants.length - 1]);
    const calls = [...(parent?.toolCalls ?? [])];
    const index = calls.findIndex((call) => call.id === toolCallId);
    if (index < 0) {
      calls.push({ id: toolCallId, type: 'function', function: { name: toolCallName, arguments: '' } });
    } else {
      const call = calls[index];
      if (call.function.name === toolCallName) return state;
      calls[index] = { ...call, function: { ...call.function, name: toolCallName } };
    }
    return putAssistant(state, {
      ...parent,
      id: parent?.id ?? (hasText(parentMessageId) ? parentMessageId : `call:${toolCallId}`),
      role: 'assistant',
      toolCalls: calls,
    });
  }

  if (!owner) return state;
  if (type === EventType.TOOL_CALL_ARGS && hasText(delta)) {
    return putAssistant(state, {
      ...owner,
      toolCalls: owner.toolCalls?.map((call) => call.id !== toolCallId ? call : {
        ...call, function: { ...call.function, arguments: call.function.arguments + delta },
      }),
    });
  }
  // TOOL_CALL_END closes the argument stream. AG-UI messages have no end
  // marker: only an actual result can settle the card.
  if (type === EventType.TOOL_CALL_RESULT && typeof event.content === 'string') {
    if (state.messages.some((message) => message.role === 'tool' && message.toolCallId === toolCallId)) return state;
    const id = hasText(messageId) ? messageId : `${toolCallId}:result`;
    return { messages: [...state.messages, { role: 'tool', id, toolCallId, content: event.content }] };
  }
  return state;
}

export function foldJournalMessages(rows: readonly JournalEventLike[]): JournalMessageState['messages'] {
  return rows.reduce(applyJournalEvent, EMPTY_JOURNAL_MESSAGES).messages;
}
