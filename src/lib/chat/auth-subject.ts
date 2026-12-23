// The issuer + subject identity a per-subject chat record is scoped to.
//
// The values come from the access token's own claims, never from the email or
// from the persisted Amplify keys (those name a username, not the immutable
// Cognito subject). A token that cannot be decoded, or that carries no issuer or
// subject, resolves to `null`; chat then keeps its session state in memory and
// never writes a shared or guessed key.

export interface ChatSubject {
  readonly iss: string;
  readonly sub: string;
}

/**
 * #528 upgrade build: v5 is a fresh record. The old v4 pointers
 * (`threadId`/`durableRunId`/`turnId`/selection/recovery pointers) are never
 * adopted; only the `thinkingVisible` preference survives. The Beta cutover
 * cleared every server chat, so an old pointer names nothing.
 */
export const CHAT_V5_STORAGE_PREFIX = 'anywear-chat:v5:';

/** The legacy #517 prefix; read only to carry `thinkingVisible` and then removed. */
export const CHAT_V4_STORAGE_PREFIX = 'anywear-chat:v4:';

/** The delivered unkeyed single-conversation record. */
export const CHAT_LEGACY_STORAGE_KEY = 'anywear-chat';

function decodeBase64UrlText(value: string): string | null {
  try {
    const normalised = value.replace(/-/g, '+').replace(/_/g, '/');
    const padded = normalised + '='.repeat((4 - (normalised.length % 4)) % 4);
    const binary = atob(padded);
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  } catch {
    return null;
  }
}

function encodeBase64UrlText(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Reads the access token's `iss` and `sub`; anything unusable is `null`. */
export function parseAccessTokenSubject(token: string | null | undefined): ChatSubject | null {
  if (typeof token !== 'string' || token === '') return null;
  const parts = token.split('.');
  if (parts.length < 2) return null;
  const json = decodeBase64UrlText(parts[1] ?? '');
  if (json === null) return null;
  let payload: unknown;
  try {
    payload = JSON.parse(json);
  } catch {
    return null;
  }
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) return null;
  const record = payload as Record<string, unknown>;
  const iss = record.iss;
  const sub = record.sub;
  if (typeof iss !== 'string' || iss === '' || typeof sub !== 'string' || sub === '') return null;
  return { iss, sub };
}

/** The URL-safe form of an issuer used in the storage key. */
export function urlSafeIssuer(iss: string): string {
  return encodeBase64UrlText(iss);
}

/** `anywear-chat:v4:<url-safe-iss>:<sub>`. */
export function chatStorageKeyFor(subject: ChatSubject): string {
  return `${CHAT_V5_STORAGE_PREFIX}${urlSafeIssuer(subject.iss)}:${subject.sub}`;
}

/** The v4 key for the same subject, derived from a v5 key (null otherwise). */
export function legacyChatStorageKeyFor(key: string): string | null {
  if (!key.startsWith(CHAT_V5_STORAGE_PREFIX)) return null;
  return `${CHAT_V4_STORAGE_PREFIX}${key.slice(CHAT_V5_STORAGE_PREFIX.length)}`;
}
