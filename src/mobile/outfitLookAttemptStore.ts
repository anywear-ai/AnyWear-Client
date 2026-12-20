/**
 * The in-session unresolved look request for each outfit. It is user-level
 * outcome state like the accepted latch: leaving the phone Edit Outfit page (or
 * closing a direct desktop Dialog) must not discard the original request body
 * and Idempotency-Key that a recovery confirmation has to replay.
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

export function peekOutfitLookAttempts(): Record<string, StoredOutfitLookAttempt> {
  return Object.fromEntries(
    Object.entries(attempts).map(([id, attempt]) => [
      id,
      { ...attempt, body: { ...attempt.body } },
    ]),
  );
}

export function peekOutfitLookAttempt(outfitId: string): StoredOutfitLookAttempt | null {
  const attempt = attempts[outfitId];
  return attempt ? { ...attempt, body: { ...attempt.body } } : null;
}

/** Stores only unresolved work; a submitting retry keeps the previous unresolved key. */
export function rememberUnresolvedOutfitLookAttempt(attempt: StoredOutfitLookAttempt): void {
  if (attempt.phase !== 'unresolved') return;
  attempts = { ...attempts, [attempt.outfitId]: { ...attempt, body: { ...attempt.body } } };
}

export function clearOutfitLookAttempt(outfitId: string): void {
  if (attempts[outfitId] === undefined) return;
  const next = { ...attempts };
  delete next[outfitId];
  attempts = next;
}

/**
 * WardrobePage's local attempt table is the other writer of the same unresolved
 * state (desktop card Dialog). Mirror its unresolved entries, keeping a stored
 * key while that page is submitting a retry.
 */
export function syncOutfitLookAttempts(
  current: Record<string, StoredOutfitLookAttempt>,
): void {
  const next: Record<string, StoredOutfitLookAttempt> = {};
  for (const [id, attempt] of Object.entries(current)) {
    if (attempt.phase === 'unresolved') next[id] = { ...attempt, body: { ...attempt.body } };
    else if (attempt.phase === 'submitting' && attempts[id] !== undefined) next[id] = attempts[id];
  }
  attempts = next;
}

export function clearOutfitLookAttempts(): void {
  attempts = {};
}

export function resetOutfitLookAttemptsForTests(): void {
  attempts = {};
}
