// Pure presentation conversion for the #554 v8 durable message protocol.
//
// A stored `MessageView` becomes one `ThreadMessageLike`; nothing here
// reconstructs a transcript, reasoning, tool event or AG-UI payload, and no
// message is ever written back to the server from a converted value. An Agent
// action part is rendered from frozen message data; a v7 action without
// `version` is inert historical content.

import {
  fromThreadMessageLike,
  type MessageStatus,
  type ThreadMessage,
  type ThreadMessageLike,
} from '@assistant-ui/react';

import {
  actionCardKey,
  deriveActionCards,
  type ActionCardModel,
} from './action-cards';
import type {
  ChatActionPart,
  ChatLegacyActionPart,
  ChatMessagePart,
  ChatMessageView,
  ChatReplyView,
  ChatTaskCardChild,
  ChatTaskCardPart,
} from './chat-session-api';

export const ANYWEAR_IMAGE_DATA_PART = 'anywear.image';
export const ANYWEAR_SELECTION_DATA_PART = 'anywear.selection-choice';
export const ANYWEAR_ACTION_TOOL_NAME = 'anywear.action';
export const ANYWEAR_LEGACY_ACTION_TOOL_NAME = 'anywear.action-legacy';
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
  if (child.state === 'done') return COMPLETE;
  return child.state === 'cancelled' ? INCOMPLETE_CANCELLED : INCOMPLETE_ERROR;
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
    const desired = part.state === 'cancelled' ? 'cancelled' : 'error';
    const holdsState = messages.some((message) => message.role === 'assistant'
      && message.status.type === 'incomplete'
      && (desired === 'cancelled' ? message.status.reason === 'cancelled' : message.status.reason !== 'cancelled'));
    if (!holdsState) {
      // The official task composition reads failure/cancellation from its
      // nested message status; an empty failed task still states its outcome.
      const status = part.state === 'cancelled' ? INCOMPLETE_CANCELLED : INCOMPLETE_ERROR;
      const id = `${part.task_id}:state`;
      messages.push(fromThreadMessageLike({
        id,
        role: 'assistant',
        content: [],
        status,
        createdAt: MESSAGE_EPOCH,
        metadata: { custom: {} },
      }, id, status));
    }
  }
  const args = { title: part.title, task_id: part.task_id, state: part.state };
  return {
    type: 'tool-call',
    toolCallId: part.task_id,
    toolName: ANYWEAR_TASK_TOOL_NAME,
    args,
    argsText: JSON.stringify(args),
    messages,
  };
}

function actionPart(part: ChatActionPart, card: ActionCardModel): ThreadMessageLikePart {
  // App renderer seam only: no runtime approval/respondToApproval object exists.
  // Allow/Deny are direct Service execution + Agent chat-local state calls.
  const args = {
    conversation_id: card.conversationId,
    assistant_message_id: card.assistantMessageId,
    action: card.action,
    action_state: card.state,
    is_current: card.current,
  } as unknown as Extract<ThreadMessageLikePart, { type: 'tool-call' }>['args'];
  return {
    type: 'tool-call',
    toolCallId: part.action_id,
    toolName: ANYWEAR_ACTION_TOOL_NAME,
    args,
    argsText: JSON.stringify(args),
  };
}

function legacyActionPart(part: ChatLegacyActionPart, messageId: string, index: number): ThreadMessageLikePart {
  const args = { action_id: part.action_id, kind: part.kind, version_available: false };
  return {
    type: 'tool-call',
    toolCallId: `legacy-action:${messageId}:${index}`,
    toolName: ANYWEAR_LEGACY_ACTION_TOOL_NAME,
    args,
    argsText: JSON.stringify(args),
  };
}

type ThreadMessageLikePart = Extract<ThreadMessageLike['content'], readonly unknown[]>[number];

function contentPart(part: ChatMessagePart): ThreadMessageLikePart | null {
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
    case 'selection_choice':
      return {
        type: 'data',
        name: ANYWEAR_SELECTION_DATA_PART,
        data: { kind: part.kind, payload: part.payload },
      };
    case 'task_card':
      return taskCardPart(part);
    default:
      return null;
  }
}

export function toThreadMessageLike(
  view: ChatMessageView,
  actionCards: ReadonlyMap<string, ActionCardModel> = new Map(),
): ThreadMessageLike {
  const content: ThreadMessageLikePart[] = [];
  for (let index = 0; index < view.parts.length; index += 1) {
    const part = view.parts[index];
    if (part === undefined) continue;
    if (part.type === 'action') {
      const card = actionCards.get(actionCardKey(view.message_id, part.action_id));
      if (card !== undefined) content.push(actionPart(part, card));
      continue;
    }
    if (part.type === 'action_state') continue;
    if (part.type === 'legacy_action') {
      content.push(legacyActionPart(part, view.message_id, index));
      continue;
    }
    const converted = contentPart(part);
    if (converted !== null) content.push(converted);
  }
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
        },
      },
    },
  };
}

export interface ChatBranchableItem {
  readonly message: ThreadMessageLike;
  readonly parentId: string | null;
}

/** Every stored message as a branchable item; parentage is the server's. */
export function toBranchableItems(
  messages: readonly ChatMessageView[],
  conversationId = '',
): ChatBranchableItem[] {
  const cards = new Map<string, ActionCardModel>();
  for (const card of deriveActionCards(conversationId, messages)) {
    cards.set(actionCardKey(card.assistantMessageId, card.action.action_id), card);
  }
  return messages.map((message) => ({
    message: toThreadMessageLike(message, cards),
    parentId: message.parent_id,
  }));
}

export interface ActiveReply {
  readonly messageId: string;
}

/** The one active reply row (pending/running), whose reply alias is its message_id. */
export function findActiveReply(messages: readonly ChatMessageView[]): ActiveReply | null {
  for (const message of messages) {
    if (message.role !== 'assistant') continue;
    if (message.status !== 'pending' && message.status !== 'running') continue;
    return { messageId: message.message_id };
  }
  return null;
}

/**
 * Replaces one message with a streamed MessageView only when its version is
 * strictly newer; a stale snapshot is ignored.
 */
export function applyMessageView(
  messages: readonly ChatMessageView[],
  view: ChatMessageView,
): { readonly messages: readonly ChatMessageView[]; readonly applied: boolean } {
  const index = messages.findIndex((message) => message.message_id === view.message_id);
  if (index < 0) return { messages, applied: false };
  const current = messages[index];
  if (current === undefined || view.version <= current.version) {
    return { messages, applied: false };
  }
  const next = [...messages];
  next[index] = view;
  return { messages: next, applied: true };
}

/** The GET/stop ReplyView's message is applied through the same version fence. */
export function applyReplyView(
  messages: readonly ChatMessageView[],
  view: ChatReplyView,
): { readonly messages: readonly ChatMessageView[]; readonly applied: boolean } {
  return applyMessageView(messages, view.message);
}
