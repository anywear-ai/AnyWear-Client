// Pure presentation conversion for the #559 accepted-checkpoint protocol.
//
// A stored `MessageView` becomes one `ThreadMessageLike`; nothing here
// reconstructs a transcript, reasoning or internal file. The allowlisted
// Agent DTO parts are mapped in their given order: text, image, selection,
// root tool calls/results, task cards and action cards. No message is ever
// written back to the server from a converted value.
//
// `view_checkpoint_id` is the snapshot revision and `message_id` is identity.
// `version` is informational only and never selects an order or a page.

import {
  fromThreadMessageLike,
  type MessageStatus,
  type ThreadMessage,
  type ThreadMessageLike,
} from '@assistant-ui/react';

import type {
  ChatMessagePart,
  ChatMessageView,
  ChatReplyView,
  ChatTaskCardChild,
  ChatTaskCardPart,
  ChatActionPart,
  ChatToolCallPart,
  ChatImageActivityImage,
  ChatTaskActivityToolName,
} from './chat-session-api';
import { isReservedProposalToolName } from './structured-proposals';

export const ANYWEAR_IMAGE_DATA_PART = 'anywear.image';
export const ANYWEAR_SELECTION_DATA_PART = 'anywear.selection-choice';
export const ANYWEAR_ACTION_TOOL_NAME = 'anywear.action';
export const ANYWEAR_TASK_TOOL_NAME = 'task';

/** Fixed epoch used when a message carries no valid ISO `created_at`. */
export const MESSAGE_EPOCH = new Date(0);

const COMPLETE: MessageStatus = { type: 'complete', reason: 'stop' };
const RUNNING: MessageStatus = { type: 'running' };
const INCOMPLETE_ERROR: MessageStatus = { type: 'incomplete', reason: 'error' };
const INCOMPLETE_CANCELLED: MessageStatus = { type: 'incomplete', reason: 'cancelled' };

function validDate(value: string): Date {
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed) : MESSAGE_EPOCH;
}

/** §2.5 assistant status mapping; pending/running are both the runtime's running state. */
export function chatMessageStatus(view: ChatMessageView): MessageStatus {
  if (view.role !== 'assistant') return COMPLETE;
  switch (view.status) {
    case 'pending':
    case 'running':
      return RUNNING;
    case 'complete':
      return COMPLETE;
    case 'cancelled':
      return INCOMPLETE_CANCELLED;
    case 'failed':
    case 'expired':
      return INCOMPLETE_ERROR;
    default:
      return { type: 'complete', reason: 'unknown' };
  }
}

function childStatus(child: ChatTaskCardChild): MessageStatus {
  return child.state === 'done' ? COMPLETE : INCOMPLETE_ERROR;
}

function childMessage(taskId: string, index: number, child: ChatTaskCardChild): ThreadMessage {
  const status = childStatus(child);
  const id = `${taskId}:child:${index}`;
  return fromThreadMessageLike({
    id,
    role: 'assistant',
    content: child.text === '' ? [] : [{ type: 'text', text: child.text }],
    status,
    createdAt: MESSAGE_EPOCH,
    metadata: { custom: {} },
  }, id, status);
}

function taskCardPart(part: ChatTaskCardPart): ThreadMessageLikePart {
  const messages = part.children.map((child, index) => childMessage(part.task_id, index, child));
  if (part.state !== 'done') {
    const holdsFailure = messages.some((message) => message.role === 'assistant'
      && message.status.type === 'incomplete');
    if (!holdsFailure) {
      // The official task composition reads failure from its nested message
      // status; an empty failed task still states its outcome.
      const id = `${part.task_id}:state`;
      messages.push(fromThreadMessageLike({
        id,
        role: 'assistant',
        content: [],
        status: INCOMPLETE_ERROR,
        createdAt: MESSAGE_EPOCH,
        metadata: { custom: {} },
      }, id, INCOMPLETE_ERROR));
    }
  }
  const args = {
    title: part.title,
    task_id: part.task_id,
    ...(part.subagent_type === null ? {} : { subagent_type: part.subagent_type }),
    ...(part.tool_activity === undefined ? {} : {
      tool_activity: {
        version: part.tool_activity.version,
        entries: part.tool_activity.entries.map((entry) => ({
          activity_id: entry.activity_id,
          tool_name: entry.tool_name,
          state: entry.state,
        })),
        truncated: part.tool_activity.truncated,
        ...(part.tool_activity.incomplete === undefined ? {} : { incomplete: part.tool_activity.incomplete }),
      },
    }),
  };
  return {
    type: 'tool-call',
    toolCallId: part.task_id,
    toolName: ANYWEAR_TASK_TOOL_NAME,
    args,
    argsText: JSON.stringify(args),
    messages,
  };
}

function actionPart(part: ChatActionPart, messageId: string): ThreadMessageLikePart {
  // A tool-call-shaped app renderer keyed by the immutable action_id, with no
  // runtime approval object. Allow/Deny are Agent card transitions and, only
  // after a durable allow_intent, a direct Service endpoint call.
  const args = {
    action_id: part.action_id,
    kind: part.kind,
    state: part.state,
    summary: part.summary,
    disclosed_cost: part.disclosed_cost === null
      ? null
      : { credits: part.disclosed_cost.credits, label: part.disclosed_cost.label },
    source_message_id: messageId,
    legacy: part.legacy,
    effect_id: part.effect_id,
  };
  return {
    type: 'tool-call',
    toolCallId: part.action_id,
    toolName: ANYWEAR_ACTION_TOOL_NAME,
    args,
    argsText: JSON.stringify(args),
  } as unknown as ThreadMessageLikePart;
}

type ThreadMessageLikePart = Extract<ThreadMessageLike['content'], readonly unknown[]>[number];

function imageActivityDataPart(images: readonly ChatImageActivityImage[]): ThreadMessageLikePart {
  return {
    type: 'data',
    name: ANYWEAR_IMAGE_DATA_PART,
    data: {
      images: images.map((image) => ({
        imageId: image.image_id,
        itemId: image.item_id,
        name: image.name,
      })),
    },
  };
}

function toolCallPart(part: ChatToolCallPart): ThreadMessageLikePart {
  const args = part.args !== null && typeof part.args === 'object' && !Array.isArray(part.args)
    ? part.args as Record<string, unknown>
    : {};
  return {
    type: 'tool-call',
    toolCallId: part.tool_call_id,
    toolName: part.name,
    args,
    argsText: part.args_truncated ? '' : JSON.stringify(args),
    ...(part.args_truncated ? { isPreliminary: false } : {}),
  } as unknown as ThreadMessageLikePart;
}

function singlePart(part: ChatMessagePart, messageId: string): ThreadMessageLikePart | null {
  switch (part.type) {
    case 'text':
      return { type: 'text', text: part.text };
    case 'image':
      return {
        type: 'data',
        name: ANYWEAR_IMAGE_DATA_PART,
        data: {
          images: [{
            imageId: part.image_id,
            name: part.alt ?? '',
            ...(part.alt === null ? {} : { alt: part.alt }),
          }],
        },
      };
    case 'image_activity':
      return imageActivityDataPart(part.images);
    case 'selection_choice':
      return {
        type: 'data',
        name: ANYWEAR_SELECTION_DATA_PART,
        data: { kind: part.kind, payload: part.payload },
      };
    case 'task_card':
      return taskCardPart(part);
    case 'action':
      return actionPart(part, messageId);
    case 'tool_call':
      return toolCallPart(part);
    case 'tool_result':
      return null;
    default:
      return null;
  }
}

/** Maps the ordered allowlisted parts; tool results attach to their root call by id. */
function contentFromParts(parts: readonly ChatMessagePart[], messageId: string): ThreadMessageLikePart[] {
  const content: ThreadMessageLikePart[] = [];
  const byToolCallId = new Map<string, number>();
  const reservedProposalCallIds = new Set<string>();
  for (const part of parts) {
    if (part.type === 'tool_call' && isReservedProposalToolName(part.name)) {
      reservedProposalCallIds.add(part.tool_call_id);
      continue;
    }
    if (part.type === 'tool_result'
      && (isReservedProposalToolName(part.name) || reservedProposalCallIds.has(part.tool_call_id))) {
      continue;
    }
    if (part.type === 'tool_result') {
      const index = byToolCallId.get(part.tool_call_id);
      if (index === undefined) continue;
      const call = content[index] as unknown as Record<string, unknown>;
      // Results may arrive in a following native message; attaching the
      // bounded text here lets the official ToolFallback render call+result.
      content[index] = {
        ...call,
        result: part.text,
        isError: part.state === 'failed',
      } as unknown as ThreadMessageLikePart;
      continue;
    }
    const mapped = singlePart(part, messageId);
    if (mapped === null) continue;
    content.push(mapped);
    if (part.type === 'tool_call') {
      byToolCallId.set(part.tool_call_id, content.length - 1);
    }
  }
  return content;
}

/** Ephemeral stream overlay: never durable, never part of accepted history. */
export interface EphemeralToolActivity {
  readonly tool_call_id: string;
  readonly name: string;
  readonly done: boolean;
  readonly ok: boolean | null;
  /** Validated owner-scoped refs from a successful show_wardrobe_images end frame. */
  readonly images?: readonly ChatImageActivityImage[];
  /** Bounded task-only start event hints (same identifier/title as task_card). */
  readonly subagent_type?: string;
  readonly title?: string;
  readonly description?: string;
}

export type EphemeralStreamEvent =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'tool'; readonly tool: EphemeralToolActivity };

export interface EphemeralTaskActivity {
  readonly task_id: string;
  readonly activity_id: string;
  readonly tool_name: ChatTaskActivityToolName;
  readonly state: 'running' | 'done' | 'failed';
  readonly order: number;
  readonly subagent_type?: string;
  readonly description?: string;
}

export interface EphemeralStreamActivity {
  readonly replyId: string;
  readonly text: string;
  readonly tools: readonly EphemeralToolActivity[];
  /**
   * Arrival-ordered live events (text chunks and tool updates). Absent only on
   * legacy synthetic fixtures, which fall back to tools-then-text.
   */
  readonly events?: readonly EphemeralStreamEvent[];
  /** Live O7 activity rows; cleared with the ephemeral overlay. */
  readonly taskActivities?: readonly EphemeralTaskActivity[];
}

function ephemeralToolParts(
  tool: EphemeralToolActivity,
  taskActivities: readonly EphemeralTaskActivity[] | undefined,
): ThreadMessageLikePart[] {
  const parts: ThreadMessageLikePart[] = [];
  if (isReservedProposalToolName(tool.name)) return parts;
  if (tool.name === ANYWEAR_TASK_TOOL_NAME) {
    // A streamed `task` tool event is the subagent starting/finishing. Keep it
    // in its own titled task card instead of showing a transient generic
    // "1 tool call" group that the accepted task_card would later replace.
    // Start-event hints use the same bounded identifier/title as the accepted
    // task_card, so the friendly name does not jump at settlement.
    const key = tool.tool_call_id;
    const childId = `${key}:child`;
    const childStatus = tool.done ? (tool.ok === false ? INCOMPLETE_ERROR : COMPLETE) : RUNNING;
    const child = fromThreadMessageLike({
      id: childId,
      role: 'assistant',
      content: [],
      status: childStatus,
      createdAt: MESSAGE_EPOCH,
      metadata: { custom: {} },
    }, childId, childStatus);
    const rowsById = new Map<string, EphemeralTaskActivity>();
    for (const row of taskActivities ?? []) {
      if (row.task_id === tool.tool_call_id) rowsById.set(row.activity_id, row);
    }
    const rows = [...rowsById.values()]
      .sort((left, right) => left.order - right.order || left.activity_id.localeCompare(right.activity_id))
      .slice(0, 16);
    const forTask = (taskActivities ?? []).filter((row) => row.task_id === tool.tool_call_id);
    const hintDescription = forTask.filter((row) => row.description !== undefined).at(-1)?.description;
    const hintSubagent = forTask.filter((row) => row.subagent_type !== undefined).at(-1)?.subagent_type;
    const subagentType = tool.subagent_type ?? hintSubagent;
    const args = {
      title: tool.title ?? tool.description ?? hintDescription ?? 'Delegated task',
      task_id: tool.tool_call_id,
      ...(subagentType === undefined ? {} : { subagent_type: subagentType }),
      ...(rows.length === 0 ? {} : {
        tool_activity: {
          version: 1,
          entries: rows.map((row) => ({
            activity_id: row.activity_id,
            tool_name: row.tool_name,
            state: row.state,
          })),
          truncated: false,
        },
      }),
    };
    parts.push({
      type: 'tool-call',
      toolCallId: key,
      toolName: ANYWEAR_TASK_TOOL_NAME,
      args,
      argsText: JSON.stringify(args),
      messages: [child],
    } as unknown as ThreadMessageLikePart);
    return parts;
  }
  parts.push({
    type: 'tool-call',
    toolCallId: `stream:${tool.tool_call_id}`,
    toolName: tool.name,
    args: {},
    argsText: '{}',
    ...(tool.done ? { result: tool.ok === false ? 'failed' : 'done', isError: tool.ok === false } : {}),
  });
  if (tool.images !== undefined && tool.images.length > 0) {
    parts.push(imageActivityDataPart(tool.images));
  }
  return parts;
}

function ephemeralParts(activity: EphemeralStreamActivity | null | undefined, view: ChatMessageView): ThreadMessageLikePart[] {
  if (activity === null || activity === undefined) return [];
  if (view.message_id !== activity.replyId && view.reply_id !== activity.replyId) return [];
  const parts: ThreadMessageLikePart[] = [];
  const events: readonly EphemeralStreamEvent[] = activity.events ?? [
    ...activity.tools.map((tool): EphemeralStreamEvent => ({ type: 'tool', tool })),
    ...(activity.text === '' ? [] : [{ type: 'text' as const, text: activity.text }]),
  ];
  for (const event of events) {
    if (event.type === 'text') {
      if (event.text !== '') parts.push({ type: 'text', text: event.text });
    } else {
      parts.push(...ephemeralToolParts(event.tool, activity.taskActivities));
    }
  }
  return parts;
}

export function toThreadMessageLike(
  view: ChatMessageView,
  ephemeral?: EphemeralStreamActivity | null,
): ThreadMessageLike {
  const content: ThreadMessageLikePart[] = contentFromParts(view.parts, view.message_id);
  for (const part of ephemeralParts(ephemeral, view)) content.push(part);
  const status = chatMessageStatus(view);
  return {
    id: view.message_id,
    role: view.role,
    content,
    createdAt: validDate(view.created_at),
    ...(view.role === 'assistant' ? { status } : {}),
    metadata: {
      custom: {
        anywear: {
          status: view.status,
          errorCode: view.error_code,
          replyId: view.reply_id,
        },
      },
    },
  };
}

export interface ChatBranchableItem {
  readonly message: ThreadMessageLike;
  readonly parentId: string | null;
}

/** Every accepted message as a branchable item; parentage is the server's. */
export function toBranchableItems(
  messages: readonly ChatMessageView[],
  ephemeral?: EphemeralStreamActivity | null,
): ChatBranchableItem[] {
  return messages.map((message) => ({
    message: toThreadMessageLike(message, ephemeral),
    parentId: message.parent_id,
  }));
}

export interface ActiveReply {
  readonly replyId: string;
  readonly messageId: string;
}

/** The one active reply (pending/running) in the loaded accepted history. */
export function findActiveReply(messages: readonly ChatMessageView[]): ActiveReply | null {
  for (const message of messages) {
    if (message.role !== 'assistant') continue;
    if (message.status !== 'pending' && message.status !== 'running') continue;
    if (message.reply_id === null || message.reply_id === '') continue;
    return { replyId: message.reply_id, messageId: message.message_id };
  }
  return null;
}

/**
 * Replaces one message with a streamed `ReplyView.message` from committed
 * state. `version` is informational: it only avoids a stale stream snapshot
 * overwriting a newer accepted read.
 */
export function applyReplyView(
  messages: readonly ChatMessageView[],
  view: ChatReplyView,
): { readonly messages: readonly ChatMessageView[]; readonly applied: boolean } {
  const index = messages.findIndex((message) => message.message_id === view.message.message_id);
  if (index < 0) return { messages, applied: false };
  const current = messages[index];
  if (current === undefined || view.message.version < current.version) {
    return { messages, applied: false };
  }
  const next = [...messages];
  next[index] = view.message;
  return { messages: next, applied: true };
}

/**
 * The accepted `parent_id` a new send must use: only an accepted assistant
 * message whose accepted status is `complete` is a completed-memory checkpoint.
 * Starting from the selected local head (or runtime parent), walk verified
 * `parent_id` links to the nearest complete assistant; no such ancestor means
 * an explicit root send from the empty baseline.
 */
export function completedAssistantParent(
  messages: readonly ChatMessageView[],
  startId: string | null | undefined,
): string | null {
  if (startId === null || startId === undefined || startId === '') return null;
  const byId = new Map(messages.map((message) => [message.message_id, message]));
  let current = byId.get(startId);
  const visited = new Set<string>();
  while (current !== undefined && !visited.has(current.message_id)) {
    visited.add(current.message_id);
    if (current.role === 'assistant' && current.status === 'complete') return current.message_id;
    current = current.parent_id === null ? undefined : byId.get(current.parent_id);
  }
  return null;
}

/** Edit targets the accepted user_message_id (assistant-ui sourceId may be either role). */
export function userMessageTargetForEdit(
  messages: readonly ChatMessageView[],
  sourceId: string | null | undefined,
): string | null {
  if (sourceId === null || sourceId === undefined) return null;
  const byId = new Map(messages.map((message) => [message.message_id, message]));
  const source = byId.get(sourceId);
  if (source === undefined) return null;
  if (source.role === 'user') return source.message_id;
  if (source.parent_id === null) return null;
  const parent = byId.get(source.parent_id);
  return parent !== undefined && parent.role === 'user' ? parent.message_id : null;
}

/** Reload targets the accepted user message of the assistant-ui Reload source's turn. */
export function userMessageTargetForReload(
  messages: readonly ChatMessageView[],
  sourceId: string | null | undefined,
): string | null {
  if (sourceId === null || sourceId === undefined) return null;
  const byId = new Map(messages.map((message) => [message.message_id, message]));
  const source = byId.get(sourceId);
  if (source === undefined) return null;
  if (source.role === 'user') return source.message_id;
  if (source.parent_id === null) return null;
  const parent = byId.get(source.parent_id);
  return parent !== undefined && parent.role === 'user' ? parent.message_id : null;
}

export interface ChatActionReference {
  readonly actionId: string;
  readonly kind: string;
  readonly state: string;
  readonly messageId: string;
}

/** Every accepted action reference in the loaded tree, in message order. */
export function actionReferences(messages: readonly ChatMessageView[]): ChatActionReference[] {
  const references: ChatActionReference[] = [];
  for (const message of messages) {
    if (message.role !== 'assistant') continue;
    for (const part of message.parts) {
      if (part.type !== 'action') continue;
      references.push({
        actionId: part.action_id,
        kind: part.kind,
        state: part.state,
        messageId: message.message_id,
      });
    }
  }
  return references;
}
