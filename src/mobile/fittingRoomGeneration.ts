import { postVtoGenerations } from '@/api/endpoints/vto/vto';
import type { PostVtoGenerationsBody } from '@/api/model/postVtoGenerationsBody';
import { getErrorMessage } from '../lib/errors';
import {
  acceptWizardGeneration,
  beginAcceptedGenerationRetry,
  failAcceptedGenerationRetry,
  finishAcceptedGenerationRetry,
  getFittingRoomSession,
  patchWizardDraft,
  patchWizardDraftIfEpoch,
  replaceAcceptedGeneration,
} from './fittingRoomSession';

export type PhoneGenerationOutcome =
  | { status: 'accepted'; generationId: string }
  | { status: 'skipped' }
  | { status: 'error'; error: unknown };

/**
 * One start request under the controller's single-flight latch. Only a response
 * carrying a `generation_id` is a 202-accepted attempt that may enter Step 5;
 * the caller keeps 400 refusals on Step 4. A Retry from the terminal step keeps
 * the accepted body and replaces the outcome once its new 202 lands.
 *
 * `outcomeOnly` is for View current result after a room reset: the accepted
 * generation owns its own retry latch/error and never writes any room draft.
 */
export async function submitPhoneGeneration(
  body: PostVtoGenerationsBody,
  options: { retry?: boolean; outcomeOnly?: boolean } = {},
): Promise<PhoneGenerationOutcome> {
  const session = getFittingRoomSession();

  if (options.outcomeOnly) {
    const accepted = session.accepted;
    if (accepted === null) return { status: 'skipped' };
    if (!beginAcceptedGenerationRetry(accepted.generationId)) return { status: 'skipped' };
    try {
      const response = await postVtoGenerations(body);
      const generationId = typeof response?.generation_id === 'string' && response.generation_id.length > 0
        ? response.generation_id
        : null;
      if (generationId === null) {
        throw new Error('The Service did not confirm the try-on request. Check the status before trying again.');
      }
      finishAcceptedGenerationRetry(accepted.generationId, generationId, body);
      return { status: 'accepted', generationId };
    } catch (error) {
      failAcceptedGenerationRetry(
        accepted.generationId,
        getErrorMessage(error, 'Failed to start generation'),
      );
      return { status: 'error', error };
    }
  }

  if (session.draft === null) return { status: 'skipped' };
  if (session.draft.starting) return { status: 'skipped' };

  const epoch = session.draft.epoch;
  patchWizardDraft({ starting: true, startError: null });
  try {
    const response = await postVtoGenerations(body);
    const generationId = typeof response?.generation_id === 'string' && response.generation_id.length > 0
      ? response.generation_id
      : null;
    if (generationId === null) {
      throw new Error('The Service did not confirm the try-on request. Check the status before trying again.');
    }
    if (options.retry) {
      replaceAcceptedGeneration(generationId, body);
      patchWizardDraftIfEpoch(epoch, { starting: false, startError: null });
    } else {
      acceptWizardGeneration(generationId, body);
    }
    return { status: 'accepted', generationId };
  } catch (error) {
    patchWizardDraftIfEpoch(epoch, { starting: false });
    return { status: 'error', error };
  }
}
