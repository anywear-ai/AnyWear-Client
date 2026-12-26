// Presentation-only derivation for Agent-owned action cards.
//
// Visibility comes from loaded, complete assistant messages (a version-1
// `action` part). The current card is the newest open one in conversation
// order. Messages arrive from the Agent ordered by conversation `order_seq`;
// that order is the only recency input. No clock, expiry, gate or Service
// summary participates.

import type {
  ChatActionPart,
  ChatActionStatePart,
  ChatMessageView,
} from './chat-session-api';

export interface ActionCardModel {
  readonly conversationId: string;
  readonly assistantMessageId: string;
  readonly action: ChatActionPart;
  readonly state: ChatActionStatePart | null;
  readonly current: boolean;
}

/** The chat-local state part belonging to one action on this same message. */
export function actionStateFor(
  view: Pick<ChatMessageView, 'parts'>,
  actionId: string,
): ChatActionStatePart | null {
  for (const part of view.parts) {
    if (part.type === 'action_state' && part.action_id === actionId) return part;
  }
  return null;
}

/** Visible cards in conversation order, with only the newest open one current. */
export function deriveActionCards(
  conversationId: string,
  messages: readonly ChatMessageView[],
): ActionCardModel[] {
  const visible: ActionCardModel[] = [];
  for (const message of messages) {
    if (message.role !== 'assistant' || message.status !== 'complete') continue;
    for (const part of message.parts) {
      if (part.type !== 'action') continue;
      visible.push({
        conversationId,
        assistantMessageId: message.message_id,
        action: part,
        state: actionStateFor(message, part.action_id),
        current: false,
      });
    }
  }
  let currentIndex = -1;
  for (let index = visible.length - 1; index >= 0; index -= 1) {
    if (visible[index]?.state === null) {
      currentIndex = index;
      break;
    }
  }
  return visible.map((card, index) => ({ ...card, current: index === currentIndex }));
}

/** Map key used by the message-to-runtime conversion for one action part. */
export function actionCardKey(messageId: string, actionId: string): string {
  return `${messageId}\n${actionId}`;
}
