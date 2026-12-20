import { postVtoGenerations } from '@/api/endpoints/vto/vto';
import type { PostVtoGenerationsBody } from '@/api/model/postVtoGenerationsBody';
import {
  acceptWizardGeneration,
  getFittingRoomSession,
  patchWizardDraft,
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
 */
export async function submitPhoneGeneration(
  body: PostVtoGenerationsBody,
  options: { retry?: boolean } = {},
): Promise<PhoneGenerationOutcome> {
  const session = getFittingRoomSession();
  if (session.draft === null) return { status: 'skipped' };
  if (session.draft.starting) return { status: 'skipped' };

  patchWizardDraft({ starting: true, startError: null });
  try {
    const response = await postVtoGenerations(body);
    const generationId = typeof response?.generation_id === 'string' && response.generation_id.length > 0
      ? response.generation_id
      : null;
    if (generationId === null) {
      throw new Error('The Service did not confirm the try-on request. Check the status before trying again.');
    }
    if (options.retry) replaceAcceptedGeneration(generationId, body);
    else acceptWizardGeneration(generationId, body);
    return { status: 'accepted', generationId };
  } catch (error) {
    patchWizardDraft({ starting: false });
    return { status: 'error', error };
  }
}
