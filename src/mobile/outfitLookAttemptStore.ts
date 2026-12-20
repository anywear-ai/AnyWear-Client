import { useSyncExternalStore } from 'react';

/**
 * The in-session look request for each outfit. It is user-level outcome state
 * like the accepted latch: leaving the phone Edit Outfit page (or closing a
 * direct desktop Dialog) must not discard the original request body and
 * Idempotency-Key that a recovery confirmation has to replay. A submitting
 * attempt is retained immediately so reopening while its POST is still held
 * cannot mint a fresh UUID, and Wardrobe's card/dialog path subscribes to the
 * same state instead of keeping a stale private copy.
 */
export interface StoredOutfitLookAttempt {
  outfitId: string;
  idempotencyKey: string;
  body: { outfit_id: string };
  phase: 'submitting' | 'unresolved';
  baselineLatestGenerationId: string | null;
  errorMessage?: string | null;
}

let attempts: Record<string, StoredOutfitLookAttempt> = {};
let snapshot: Record<string, StoredOutfitLookAttempt> = {};
let lookAttemptEpoch = 0;
const listeners = new Set<() => void>();

function cloneAttempt(attempt: StoredOutfitLookAttempt): StoredOutfitLookAttempt {
  // Attempt objects are immutable; keep the body reference stable so a replay
  // uses the exact same request object (and the Wardrobe identity contract).
  return { ...attempt };
}

function cloneRecord(
  source: Record<string, StoredOutfitLookAttempt>,
): Record<string, StoredOutfitLookAttempt> {
  return Object.fromEntries(
    Object.entries(source).map(([id, attempt]) => [id, cloneAttempt(attempt)]),
  );
}

function emit(): void {
  for (const listener of [...listeners]) listener();
}

function publish(): void {
  snapshot = cloneRecord(attempts);
  emit();
}

export function subscribeOutfitLookAttempts(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Session boundary epoch; late continuations from a signed-out session are ignored. */
export function getOutfitLookAttemptEpoch(): number {
  return lookAttemptEpoch;
}

/** Stable snapshot for useSyncExternalStore; includes both submitting and unresolved attempts. */
export function getOutfitLookAttemptsSnapshot(): Record<string, StoredOutfitLookAttempt> {
  return snapshot;
}

export function useOutfitLookAttempts(): Record<string, StoredOutfitLookAttempt> {
  return useSyncExternalStore(
    subscribeOutfitLookAttempts,
    getOutfitLookAttemptsSnapshot,
    getOutfitLookAttemptsSnapshot,
  );
}

export function peekOutfitLookAttempts(): Record<string, StoredOutfitLookAttempt> {
  return cloneRecord(attempts);
}

export function peekOutfitLookAttempt(outfitId: string): StoredOutfitLookAttempt | null {
  const attempt = attempts[outfitId];
  return attempt ? cloneAttempt(attempt) : null;
}

/** Persist an attempt immediately, including its held submitting phase. */
export function rememberOutfitLookAttempt(attempt: StoredOutfitLookAttempt): void {
  const next = { ...attempts, [attempt.outfitId]: cloneAttempt(attempt) };
  attempts = next;
  publish();
}

/** Stores only unresolved work; a submitting retry keeps the previous unresolved key. */
export function rememberUnresolvedOutfitLookAttempt(attempt: StoredOutfitLookAttempt): void {
  if (attempt.phase !== 'unresolved') return;
  rememberOutfitLookAttempt(attempt);
}

export function updateOutfitLookAttempts(
  update: (
    previous: Record<string, StoredOutfitLookAttempt>,
  ) => Record<string, StoredOutfitLookAttempt>,
): void {
  const next = update(attempts);
  if (next === attempts) return;
  attempts = next;
  publish();
}

export function clearOutfitLookAttempt(outfitId: string): void {
  if (attempts[outfitId] === undefined) return;
  const next = { ...attempts };
  delete next[outfitId];
  attempts = next;
  publish();
}

/** Replace the shared table (unit/test seam); unlike the old local sync it keeps all phases. */
export function syncOutfitLookAttempts(
  current: Record<string, StoredOutfitLookAttempt>,
): void {
  attempts = cloneRecord(current);
  publish();
}

export function clearOutfitLookAttempts(): void {
  lookAttemptEpoch += 1;
  attempts = {};
  snapshot = {};
  emit();
}

export function resetOutfitLookAttemptsForTests(): void {
  lookAttemptEpoch += 1;
  attempts = {};
  snapshot = {};
  listeners.clear();
}
