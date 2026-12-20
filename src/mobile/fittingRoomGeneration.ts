import { postVtoGenerations } from '@/api/endpoints/vto/vto';
import type { PostVtoGenerationsBody } from '@/api/model/postVtoGenerationsBody';
import { getErrorMessage, getHttpStatus } from '../lib/errors';
import {
  beginPhoneGenerationAttempt,
  failPhoneGenerationAttempt,
  finishPhoneGenerationAttempt,
  getFittingRoomSession,
  getFittingRoomSessionEpoch,
  type PhoneGenerationKind,
} from './fittingRoomSession';

export type PhoneGenerationOutcome =
  | { status: 'accepted'; generationId: string }
  | { status: 'skipped' }
  | { status: 'error'; error: unknown };

function isDefinitiveRefusal(error: unknown): boolean {
  const status = getHttpStatus(error);
  return typeof status === 'number' && status >= 400 && status < 500;
}

/**
 * The one controller for every phone generation start: Compose, terminal Retry
 * and the hub's View-current-result Retry. One shared in-flight attempt admits
 * a single POST; an ambiguous failure keeps its original Idempotency-Key and
 * body for the next explicit tap. A session reset invalidates every awaiting
 * continuation before it can publish a late 202 into a signed-in session.
 */
export async function submitPhoneGeneration(
  body: PostVtoGenerationsBody,
  options: {
    retry?: boolean;
    outcomeOnly?: boolean;
    /** Hub History Retry: a stable scope keyed by that history generation. */
    retrySourceGenerationId?: string;
  } = {},
): Promise<PhoneGenerationOutcome> {
  const session = getFittingRoomSession();
  const sessionEpoch = getFittingRoomSessionEpoch();
  const accepted = session.accepted;

  let kind: PhoneGenerationKind;
  let draftEpoch: number | null;
  let retriedGenerationId: string | null;
  let scopeKey: string;

  if (options.outcomeOnly) {
    if (accepted === null) return { status: 'skipped' };
    kind = 'retry';
    draftEpoch = null;
    retriedGenerationId = accepted.generationId;
    scopeKey = `retry:${accepted.generationId}`;
  } else if (options.retry) {
    if (session.draft === null || accepted === null) return { status: 'skipped' };
    kind = 'retry';
    draftEpoch = session.draft.epoch;
    retriedGenerationId = accepted.generationId;
    scopeKey = `retry:${accepted.generationId}`;
  } else if (options.retrySourceGenerationId !== undefined) {
    if (session.draft === null) return { status: 'skipped' };
    // A history retry keeps the ordinary draft-bound success behavior (Step 5),
    // but its identity is the source generation: Step 5 Retry/History Retry for
    // A share retry:A, while a different target never inherits Compose's scope.
    kind = 'compose';
    draftEpoch = session.draft.epoch;
    retriedGenerationId = options.retrySourceGenerationId;
    scopeKey = `retry:${options.retrySourceGenerationId}`;
  } else {
    if (session.draft === null) return { status: 'skipped' };
    kind = 'compose';
    draftEpoch = session.draft.epoch;
    retriedGenerationId = null;
    scopeKey = `compose:${draftEpoch}`;
  }

  const attempt = beginPhoneGenerationAttempt({
    kind,
    body,
    draftEpoch,
    retriedGenerationId,
    scopeKey,
  });
  if (attempt === null) return { status: 'skipped' };

  try {
    const response = await postVtoGenerations(attempt.body, {
      headers: { 'Idempotency-Key': attempt.idempotencyKey },
    });
    if (getFittingRoomSessionEpoch() !== sessionEpoch) return { status: 'skipped' };
    const generationId = typeof response?.generation_id === 'string' && response.generation_id.length > 0
      ? response.generation_id
      : null;
    if (generationId === null) {
      throw new Error('The Service did not confirm the try-on request. Check the status before trying again.');
    }
    if (!finishPhoneGenerationAttempt(attempt.idempotencyKey, generationId)) {
      return { status: 'skipped' };
    }
    return { status: 'accepted', generationId };
  } catch (error) {
    if (getFittingRoomSessionEpoch() !== sessionEpoch) return { status: 'skipped' };
    failPhoneGenerationAttempt(attempt.idempotencyKey, {
      definitive: isDefinitiveRefusal(error),
      errorMessage: getErrorMessage(error, 'Failed to start generation'),
    });
    return { status: 'error', error };
  }
}
