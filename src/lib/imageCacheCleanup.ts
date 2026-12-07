/**
 * The delete side of the image cache: which cache keys a deleted resource owns,
 * what an unconfirmable delete outcome means, and the orphan sweep that closes
 * the gap a cascading item delete leaves.
 *
 * Every function here is one call site's work, so a handler states the resource
 * it deleted rather than the key shape it happens to use (ADR-0003 §5).
 */

import { getHttpStatus } from './errors';
import {
  fenceForgottenImages,
  forgetImages,
  forgetOrphanedOutfitLooks,
  reconcileForgottenImages,
} from './imageCache';

/**
 * What a delete's rejection means for the local copy:
 *
 * - `deleted`: the requested end state holds - the request succeeded, or the
 *   Service answered 404 because the row was already gone - so the cache is
 *   cleaned up now;
 * - `unknown`: no response arrived at all (a timeout, or a response lost after
 *   the Service committed), so the outcome is not read as either a refusal or a
 *   success: the keys stay fenced and the cleanup is retried later;
 * - `refused`: the Service answered and refused (409, 403, 5xx), so nothing is
 *   cleaned up and nothing is fenced.
 */
export type ImageDeleteOutcome = 'deleted' | 'unknown' | 'refused';

/** Classifies one delete rejection for the cache. */
export function imageDeleteOutcome(error: unknown): ImageDeleteOutcome {
  if (error === undefined || error === null) return 'deleted';
  const status = getHttpStatus(error);
  if (status === undefined) return 'unknown';
  if (status === 404) return 'deleted';
  return 'refused';
}

/** The base keys one wardrobe item owns: one per gallery image. */
export function wardrobeItemCacheKeys(imageIds: readonly string[] | undefined | null): string[] {
  if (!imageIds) return [];
  return imageIds.filter((imageId): imageId is string => typeof imageId === 'string' && imageId.length > 0);
}

/** The base key an outfit's look is painted under. */
export function outfitLookCacheKeys(generationId: string | null | undefined): string[] {
  if (typeof generationId !== 'string' || generationId.length === 0) return [];
  return [`outfit-look-${generationId}`];
}

/**
 * The base keys one try-on generation owns: its history key, its result-area
 * key, its outfit-look alias and the result-area key the generation id can
 * occupy. A null `imageId` contributes nothing - a `vto-hist-null` key would
 * name no image.
 */
export function vtoGenerationCacheKeys(
  generationId: string,
  imageId: string | null | undefined,
): string[] {
  const keys: string[] = [];
  if (typeof generationId === 'string' && generationId.length > 0) {
    keys.push(`vto-result-${generationId}`, `outfit-look-${generationId}`);
  }
  if (typeof imageId === 'string' && imageId.length > 0) {
    keys.push(`vto-hist-${imageId}`, `vto-result-${imageId}`);
  }
  return keys;
}

/** The base key one base photo is painted under. */
export function basePhotoCacheKeys(imageId: string | null | undefined): string[] {
  if (typeof imageId !== 'string' || imageId.length === 0) return [];
  return [`vto-base-${imageId}`];
}

/** Forgets every cache entry a deleted wardrobe item's gallery owns. */
export function forgetWardrobeItemImages(imageIds: readonly string[] | undefined | null): Promise<void> {
  return forgetImages(wardrobeItemCacheKeys(imageIds));
}

/** Forgets the one entry a deleted outfit's look is painted under. */
export function forgetOutfitLookImage(generationId: string | null | undefined): Promise<void> {
  return forgetImages(outfitLookCacheKeys(generationId));
}

/** Forgets every entry a deleted try-on generation owns. */
export function forgetVtoGenerationImages(
  generationId: string,
  imageId: string | null | undefined,
): Promise<void> {
  return forgetImages(vtoGenerationCacheKeys(generationId, imageId));
}

/** Forgets the one entry a deleted base photo is painted under. */
export function forgetBasePhotoImage(imageId: string | null | undefined): Promise<void> {
  return forgetImages(basePhotoCacheKeys(imageId));
}

/**
 * Fences the keys of a delete whose outcome is unknown, so they are neither
 * reused nor revived by a download that settles late. The cleanup is retried on
 * the next start or when the surface returns to the foreground.
 */
export function fenceUnknownDelete(baseKeys: readonly string[]): Promise<void> {
  return fenceForgottenImages(baseKeys);
}

/**
 * Reconciles the fenced deletes after a read the Service answered: only a
 * successful read proves the rows are gone. A 409 or a 500 never reaches here.
 */
export function reconcileAfterServerRead(): Promise<void> {
  return reconcileForgottenImages();
}

/**
 * Reconciles the fenced keys one successful DELETE proved gone - and only
 * those. A delete of one base photo says nothing about another resource's
 * fence, so this never clears the whole pending set.
 */
export function reconcileDeletedResource(baseKeys: readonly string[]): Promise<void> {
  return reconcileForgottenImages(baseKeys);
}

/**
 * The orphan sweep: after a deleted wardrobe item took its outfits with it, the
 * cache forgets every `outfit-look-*` whose generation id is absent from a
 * fresh read of the live outfits.
 *
 * The read is supplied by the caller because it must be the page's own fresh
 * request, never cached data. A failed read returns null and forgets nothing:
 * over-deletion costs a re-download, but a wrong read would cost a wrong image.
 */
export async function sweepOrphanedOutfitLooks(
  readLiveGenerationIds: () => Promise<readonly string[] | null>,
): Promise<void> {
  const live = await readLiveGenerationIds();
  if (live === null) return;
  await forgetOrphanedOutfitLooks(live);
}
