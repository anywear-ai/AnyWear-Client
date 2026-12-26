// The stable Idempotency-Key of an Agent-owned action card.
//
// It is derived from durable message identity with Web Crypto, never minted as
// a random retry token, never persisted, and never expires. Every retry and
// every reload computes the same key.

export const ACTION_CONFIRMATION_PREFIX = 'chat-action:v1:';

export interface ActionConfirmationIdentity {
  readonly conversationId: string;
  readonly assistantMessageId: string;
  readonly actionId: string;
  readonly kind: string;
}

/** Web Crypto SHA-256 over the newline-joined durable identity. */
export async function deriveActionConfirmationKey(identity: ActionConfirmationIdentity): Promise<string> {
  const canonical = [
    identity.conversationId,
    identity.assistantMessageId,
    identity.actionId,
    identity.kind,
  ].join('\n');
  const digest = await globalThis.crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical));
  const hex = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${ACTION_CONFIRMATION_PREFIX}${hex}`;
}
