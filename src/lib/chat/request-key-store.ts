// The #559 R-b request-key persistence.
//
// A send/edit/reload admission carries its owner-wide request key in the
// `Idempotency-Key` header. The key must survive a lost response so the same
// explicit intent can be retried with the identical key: a fresh key is minted
// only for a genuinely new intent. The key is never a body field, never a
// credential, and never a transcript: this store holds only the key, the
// conversation, the intent fingerprint and its kind. It never auto-sends;
// reusing a key only happens when the owner performs the same action again.
//
// It is scoped to the signed-in subject's storage key and removed by the one
// chat reset boundary, so another owner can never inherit a pending key.
// A brand-new chat's `conversation_id` is its draft UUID; the same per-subject
// chat-session record persists that active draft UUID (`draftThreadId`) so a
// reload can reopen the draft and find this key again instead of minting a
// fresh conversation id.

import type { ChatMessagePart } from './chat-session-api';

export type ChatIntentKind = 'send' | 'edit' | 'reload';

export interface PendingIntent {
  readonly fingerprint: string;
  readonly request_key: string;
  readonly conversation_id: string;
  readonly kind: ChatIntentKind;
  readonly created_at: number;
}

interface StoredIntents {
  readonly version: 1;
  readonly intents: readonly PendingIntent[];
}

const MAX_STORED_INTENTS = 32;

/** Same `anywear-chat:v5:` family so the one reset boundary clears it. */
export function requestKeyStorageKey(subjectKey: string): string {
  return `anywear-chat:v5:pending-intents:${subjectKey}`;
}

/** Memory fallback when the signed-in subject key is unavailable. */
const memoryIntents = new Map<string, PendingIntent[]>();

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Deterministic JSON: object keys sorted, so the same intent never changes fingerprint. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (isRecord(value)) {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** cyrb53-style 64-bit string hash used only to identify an intent without storing its text. */
function hashString(value: string, seed: number): string {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(16, '0');
}

/**
 * The one-way digest of kind + conversation + target + user parts. An
 * identical explicit resend reuses the persisted key; anything else is a new
 * intent and gets a new key. Only this digest is stored, never the message
 * parts or their text.
 */
export function intentFingerprint(
  kind: ChatIntentKind,
  conversationId: string,
  targetId: string | null,
  parts: readonly ChatMessagePart[],
): string {
  const canonical = canonicalJson({ kind, conversation_id: conversationId, target_id: targetId, parts });
  return [1, 2, 3, 4].map((seed) => hashString(canonical, seed)).join('');
}

function storageAvailable(): boolean {
  return typeof localStorage !== 'undefined';
}

function readIntents(subjectKey: string | null): PendingIntent[] {
  if (subjectKey === null) return [...(memoryIntents.get('memory') ?? [])];
  const key = requestKeyStorageKey(subjectKey);
  if (!storageAvailable()) return [...(memoryIntents.get(key) ?? [])];
  try {
    const raw = localStorage.getItem(key);
    if (raw === null) return [...(memoryIntents.get(key) ?? [])];
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed) || parsed.version !== 1 || !Array.isArray(parsed.intents)) return [];
    const intents: PendingIntent[] = [];
    for (const entry of parsed.intents) {
      if (!isRecord(entry)) continue;
      const kind = entry.kind;
      if (kind !== 'send' && kind !== 'edit' && kind !== 'reload') continue;
      if (typeof entry.fingerprint !== 'string' || typeof entry.request_key !== 'string'
        || typeof entry.conversation_id !== 'string' || typeof entry.created_at !== 'number') continue;
      intents.push({
        fingerprint: entry.fingerprint,
        request_key: entry.request_key,
        conversation_id: entry.conversation_id,
        kind,
        created_at: entry.created_at,
      });
    }
    return intents;
  } catch {
    return [];
  }
}

function writeIntents(subjectKey: string | null, intents: readonly PendingIntent[]): void {
  const bounded = intents.slice(-MAX_STORED_INTENTS);
  if (subjectKey === null) {
    memoryIntents.set('memory', [...bounded]);
    return;
  }
  const key = requestKeyStorageKey(subjectKey);
  if (!storageAvailable()) {
    memoryIntents.set(key, [...bounded]);
    return;
  }
  try {
    const record: StoredIntents = { version: 1, intents: bounded };
    localStorage.setItem(key, JSON.stringify(record));
  } catch {
    // Storage may be unavailable or full; the in-memory copy still serves this tab.
    memoryIntents.set(key, [...bounded]);
  }
}

export interface IntentIdentity {
  readonly subjectKey: string | null;
  readonly kind: ChatIntentKind;
  readonly conversationId: string;
  readonly targetId: string | null;
  readonly parts: readonly ChatMessagePart[];
}

function fingerprintOf(identity: IntentIdentity): string {
  return intentFingerprint(identity.kind, identity.conversationId, identity.targetId, identity.parts);
}

/**
 * Returns the persisted key for this exact intent, or mints and persists a
 * fresh one. Only a genuinely new intent reaches the mint branch.
 */
export function requestKeyForIntent(identity: IntentIdentity): string {
  const fingerprint = fingerprintOf(identity);
  const intents = readIntents(identity.subjectKey);
  const existing = intents.find((entry) => entry.fingerprint === fingerprint
    && entry.conversation_id === identity.conversationId);
  if (existing !== undefined) return existing.request_key;
  const requestKey = crypto.randomUUID().toLowerCase();
  const next = intents.filter((entry) => entry.fingerprint !== fingerprint
    || entry.conversation_id !== identity.conversationId);
  next.push({
    fingerprint,
    request_key: requestKey,
    conversation_id: identity.conversationId,
    kind: identity.kind,
    created_at: Date.now(),
  });
  writeIntents(identity.subjectKey, next);
  return requestKey;
}

/**
 * Forgets one intent after a definite admission receipt (or a terminal
 * refusal that makes the key unusable). A transport failure keeps the entry so
 * an explicit retry repeats the identical key.
 */
export function settleIntent(identity: IntentIdentity): void {
  const fingerprint = fingerprintOf(identity);
  const intents = readIntents(identity.subjectKey);
  const next = intents.filter((entry) => !(entry.fingerprint === fingerprint
    && entry.conversation_id === identity.conversationId));
  if (next.length !== intents.length) writeIntents(identity.subjectKey, next);
  if (identity.subjectKey !== null) {
    const key = requestKeyStorageKey(identity.subjectKey);
    const memory = memoryIntents.get(key);
    if (memory !== undefined) memoryIntents.set(key, next);
  }
}

/** Test/reset helper: forget every in-memory fallback intent. */
export function clearMemoryIntentsForTests(): void {
  memoryIntents.clear();
}
