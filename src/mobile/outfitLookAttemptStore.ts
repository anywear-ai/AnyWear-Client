/**
 * The in-session look request for each outfit. It is user-level outcome state
 * like the accepted latch: leaving the phone Edit Outfit page (or closing a
 * direct desktop Dialog) must not discard the original request body and
 * Idempotency-Key that a recovery confirmation has to replay. A submitting
 * attempt is retained immediately so reopening while its POST is still held
 * cannot mint a fresh UUID.
 */
export interface StoredOutfitLookAttempt {
  outfitId: string;
  idempotencyKey: string;
  body: { outfit_id: string };
  phase: 'submitting' | 'unresolved';
  baselineLatestGenerationId: string | null;
  errorMessage?: string | null;
}

/** Unresolved attempts shared with WardrobePage's local card-dialog state. */
let attempts: Record<string, StoredOutfitLookAttempt> = {};
/** In-flight attempts belong to the Edit Outfit page and are not card state. */
let submittingAttempts: Record<string, StoredOutfitLookAttempt> = {};
const listeners = new Set<() => void>();
let lookAttemptEpoch = 0;

function cloneAttempt(attempt: StoredOutfitLookAttempt): StoredOutfitLookAttempt {
  return { ...attempt, body: { ...attempt.body } };
}

function emit(): void {
  for (const listener of [...listeners]) listener();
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

export function peekOutfitLookAttempts(): Record<string, StoredOutfitLookAttempt> {
  return Object.fromEntries(
    Object.entries(attempts).map(([id, attempt]) => [id, cloneAttempt(attempt)]),
  );
}

export function peekOutfitLookAttempt(outfitId: string): StoredOutfitLookAttempt | null {
  const attempt = submittingAttempts[outfitId] ?? attempts[outfitId];
  return attempt ? cloneAttempt(attempt) : null;
}

/** Persist an attempt immediately, including its held submitting phase. */
export function rememberOutfitLookAttempt(attempt: StoredOutfitLookAttempt): void {
  const copy = cloneAttempt(attempt);
  if (attempt.phase === 'submitting') {
    submittingAttempts = { ...submittingAttempts, [attempt.outfitId]: copy };
  } else {
    const nextSubmitting = { ...submittingAttempts };
    delete nextSubmitting[attempt.outfitId];
    submittingAttempts = nextSubmitting;
    attempts = { ...attempts, [attempt.outfitId]: copy };
  }
  emit();
}

/** Stores only unresolved work; a submitting retry keeps the previous unresolved key. */
export function rememberUnresolvedOutfitLookAttempt(attempt: StoredOutfitLookAttempt): void {
  if (attempt.phase !== 'unresolved') return;
  rememberOutfitLookAttempt(attempt);
}

export function clearOutfitLookAttempt(outfitId: string): void {
  if (attempts[outfitId] === undefined && submittingAttempts[outfitId] === undefined) return;
  const nextAttempts = { ...attempts };
  const nextSubmitting = { ...submittingAttempts };
  delete nextAttempts[outfitId];
  delete nextSubmitting[outfitId];
  attempts = nextAttempts;
  submittingAttempts = nextSubmitting;
  emit();
}

/**
 * WardrobePage's local attempt table is the other writer of the same unresolved
 * state (desktop card Dialog). Mirror its unresolved entries, keeping a stored
 * key while that page is submitting a retry. Submitting Edit Outfit attempts
 * stay private to the page and do not seed the Wardrobe card.
 */
export function syncOutfitLookAttempts(
  current: Record<string, StoredOutfitLookAttempt>,
): void {
  const next: Record<string, StoredOutfitLookAttempt> = {};
  for (const [id, attempt] of Object.entries(current)) {
    if (attempt.phase === 'unresolved') next[id] = cloneAttempt(attempt);
    else if (attempt.phase === 'submitting' && attempts[id] !== undefined) next[id] = cloneAttempt(attempts[id]);
  }
  attempts = next;
  emit();
}

export function clearOutfitLookAttempts(): void {
  lookAttemptEpoch += 1;
  attempts = {};
  submittingAttempts = {};
  emit();
}

export function resetOutfitLookAttemptsForTests(): void {
  lookAttemptEpoch += 1;
  attempts = {};
  submittingAttempts = {};
  listeners.clear();
}
