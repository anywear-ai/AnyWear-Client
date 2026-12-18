import { getOutfitLookImage } from './image-utils';
import {
  classifyOutfitLookAction,
  inspectOutfitLook,
  outfitLookLatestStatus,
  type LocalLookState,
  type OutfitLookState,
} from './outfit-look';

/**
 * The five cover states of a saved outfit, each with its own predicate.
 *
 * The two states that show no image are distinct facts and are never collapsed:
 *
 * - **never generated**: `latestGeneration == null && look == null` (both fields
 *   explicitly null). The outfit has never been rendered — a set saved from the
 *   Fitting Room's `Save outfit` path lands here. It paints the Client's bundled
 *   placeholder graphic, and it makes no image request and adds no API field.
 * - **image unavailable**: a completed look record exists but this read could not
 *   sign any displayable rendition.
 *
 * Painting a freshly saved outfit as "image unavailable" would report a normal
 * save as a failure, and painting an unsigned completed look as "never generated"
 * would hide a record that exists.
 */
export type OutfitCoverState = 'look' | 'generating' | 'failed' | 'image-unavailable' | 'never-generated';

/** The cover copy of the states that have no image to paint. */
export const COVER_PLACEHOLDER: Record<Exclude<OutfitCoverState, 'look' | 'generating'>, string> = {
  failed: 'Last try-on failed',
  'image-unavailable': 'Image unavailable',
  'never-generated': 'No look yet',
};

/** `latestGeneration` and `look` are both explicitly null: nothing was ever rendered. */
export function outfitWasNeverGenerated(outfit: OutfitLookState | null | undefined): boolean {
  return inspectOutfitLook(outfit).neverGenerated;
}

/** The signed look image resolved through the one signed-source helper, if any. */
function signedLookImage(outfit: OutfitLookState | null | undefined) {
  const look = inspectOutfitLook(outfit).look;
  if (look === null) return null;
  return getOutfitLookImage({ generationId: look.generationId, url: look.url, urls: look.urls ?? null });
}

/** A completed look record exists, but neither signed source yields an image. */
export function outfitLookIsImageUnavailable(outfit: OutfitLookState | null | undefined): boolean {
  return outfitHasLook(outfit) && signedLookImage(outfit) === null;
}

/**
 * The cover the card paints, in precedence order: a completed look with a signed
 * source, then a running generation (which outranks the failed and empty
 * states), then a failed last generation, then the two no-image states above.
 */
export function outfitCoverState(outfit: OutfitLookState): OutfitCoverState {
  if (signedLookImage(outfit)) return 'look';
  const latestStatus = outfitLookLatestStatus(outfit);
  if (latestStatus === 'Pending' || latestStatus === 'Processing') return 'generating';
  if (latestStatus === 'Failed') return 'failed';
  if (outfitLookIsImageUnavailable(outfit)) return 'image-unavailable';
  if (outfitWasNeverGenerated(outfit)) return 'never-generated';
  // A completed generation whose look the response omitted, or a malformed row:
  // the record is unusable, which is the unavailable state rather than a first look.
  return 'image-unavailable';
}

/** The placeholder sentence a cover state paints, or null when it paints an image or skeleton. */
export function coverPlaceholder(state: OutfitCoverState): string | null {
  return state === 'look' || state === 'generating' ? null : COVER_PLACEHOLDER[state];
}

/**
 * The approved label the Look section offers for the live evidence, or null when
 * the single classifier withholds every normal action.
 */
export function outfitActionLabel(
  outfit: OutfitLookState,
  localState: LocalLookState = 'idle',
): string | null {
  return classifyOutfitLookAction(outfit, localState).action;
}

/** The outfit carries a structurally valid look record, whether or not it is signed. */
export function outfitHasLook(outfit: OutfitLookState | null | undefined): boolean {
  return inspectOutfitLook(outfit).look !== null;
}

/**
 * The sentence the compose step shows after `Save outfit` succeeds.
 *
 * `POST /outfits` is find-or-create: a `201` creates the set, a `200` returns the
 * outfit that already holds it — and that outfit may already carry a look. The
 * notice therefore follows the look the response returned instead of assuming the
 * set is new. A set without a look points at the Edit Outfit dialog, which is now
 * the only Wardrobe surface that offers the look action.
 */
export function describeSavedOutfitNotice(
  outfit: OutfitLookState & { name?: string | null },
): string {
  const name = outfit.name || 'This outfit';
  if (outfitHasLook(outfit)) {
    return `Matched an existing outfit — ${name} already has a look for this combination.`;
  }
  return `${name} is saved in My Outfits with no look yet. Open Edit Outfit and choose Generate look to render it later.`;
}
