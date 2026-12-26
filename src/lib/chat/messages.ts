// Pure presentation conversion for the #554 durable message protocol.
//
// A stored `MessageView` becomes one `ThreadMessageLike`; nothing here
// reconstructs a transcript, reasoning, tool event or AG-UI payload, and no
// message is ever written back to the server from a converted value.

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
} from './chat-session-api';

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
  const args = { title: part.title, task_id: part.task_id };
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
  // A tool-call-shaped app renderer keyed by approval_id, with no runtime
  // approval object: Allow/Deny are Service REST calls in ServiceActionCard.
  const args = {
    action_id: part.action_id,
    approval_id: part.approval_id,
    kind: part.kind,
    source_message_id: messageId,
  };
  return {
    type: 'tool-call',
    toolCallId: part.approval_id,
    toolName: ANYWEAR_ACTION_TOOL_NAME,
    args,
    argsText: JSON.stringify(args),
  };
}

type ThreadMessageLikePart = Extract<ThreadMessageLike['content'], readonly unknown[]>[number];

function contentPart(part: ChatMessagePart, messageId: string): ThreadMessageLikePart | null {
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
    case 'action':
      return actionPart(part, messageId);
    default:
      return null;
  }
}

export function toThreadMessageLike(view: ChatMessageView): ThreadMessageLike {
  const content: ThreadMessageLikePart[] = [];
  for (const part of view.parts) {
    const converted = contentPart(part, view.message_id);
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

/** Every stored message as a branchable item; parentage is the server's. */
export function toBranchableItems(messages: readonly ChatMessageView[]): ChatBranchableItem[] {
  return messages.map((message) => ({
    message: toThreadMessageLike(message),
    parentId: message.parent_id,
  }));
}

export interface ActiveReply {
  readonly replyId: string;
  readonly messageId: string;
}

/** The one active reply row (pending/running) in the loaded conversation. */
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
 * Replaces one message with a streamed `ReplyView.message` only when its
 * version is strictly newer; a stale snapshot is ignored.
 */
export function applyReplyView(
  messages: readonly ChatMessageView[],
  view: ChatReplyView,
): { readonly messages: readonly ChatMessageView[]; readonly applied: boolean } {
  const index = messages.findIndex((message) => message.message_id === view.message.message_id);
  if (index < 0) return { messages, applied: false };
  const current = messages[index];
  if (current === undefined || view.message.version <= current.version) {
    return { messages, applied: false };
  }
  const next = [...messages];
  next[index] = view.message;
  return { messages: next, applied: true };
}

export interface ChatActionReference {
  readonly actionId: string;
  readonly approvalId: string;
  readonly kind: string;
  readonly messageId: string;
}

/** Every action reference in the loaded tree, in message order. */
export function actionReferences(messages: readonly ChatMessageView[]): ChatActionReference[] {
  const references: ChatActionReference[] = [];
  for (const message of messages) {
    for (const part of message.parts) {
      if (part.type !== 'action') continue;
      references.push({
        actionId: part.action_id,
        approvalId: part.approval_id,
        kind: part.kind,
        messageId: message.message_id,
      });
    }
  }
  return references;
}
