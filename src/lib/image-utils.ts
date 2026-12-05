/**
 * The URLs the Service signs for one image record. `url` is retained beside
 * this map as the fallback every older response shape carries; `thumb` and
 * `display` are absent when the rendition row does not exist and null when it
 * exists but signing failed.
 */
export interface ImageUrls {
  original?: string | null;
  thumb?: string | null;
  display?: string | null;
}

/** The list-sized and detail-sized WebP renditions this Client paints. */
export type ImageRendition = 'thumb' | 'display';

interface ImageRenditionSource {
  /** The original rendition's signed URL, retained as the fallback. */
  url: string | null;
  /** The signed URL of each produced rendition. */
  urls?: ImageUrls | null;
}

export interface ResolvedImage {
  src: string;
  cacheKey: string;
}

/**
 * The cache key of one rendition. The original keeps the value it has always
 * had, so a fallback can never serve or overwrite a derivative's cache file.
 */
export function renditionCacheKey(baseCacheKey: string, rendition: ImageRendition): string {
  return `${baseCacheKey}-${rendition}`;
}

/**
 * Resolves the URL and cache key a call site paints for one image.
 *
 * A produced derivative whose URL signed is painted under its own cache key.
 * A missing or failed derivative leaves the retained `url` in place, under the
 * original's cache key, so the user sees the original with no error state.
 */
export function getImageRendition(
  image: ImageRenditionSource | null | undefined,
  baseCacheKey: string,
  rendition: ImageRendition,
): ResolvedImage | null {
  if (!image) return null;
  const derivative = image.urls?.[rendition];
  if (typeof derivative === 'string' && derivative.length > 0) {
    return { src: derivative, cacheKey: renditionCacheKey(baseCacheKey, rendition) };
  }
  const fallback = image.url;
  if (typeof fallback !== 'string' || fallback.length === 0) return null;
  return { src: fallback, cacheKey: baseCacheKey };
}

interface PrimaryImageSource extends ImageRenditionSource {
  imageId: string;
  isPrimary?: boolean;
}

/**
 * The primary entry of an image list - or the first entry when none is marked
 * primary - resolved for one rendition. Returns null when the list is absent,
 * empty, or the chosen entry has neither a derivative nor an original URL.
 *
 * The Service signs a URL when it produces the response and returns null when
 * signing failed. The value is painted as it arrives: this module never tests
 * whether a string looks like a URL, because the contract - not a pattern -
 * says which member is displayable.
 */
export function getPrimaryImageRendition(
  images: readonly PrimaryImageSource[] | undefined,
  rendition: ImageRendition,
): ResolvedImage | null {
  if (!images || images.length === 0) return null;
  const primary = images.find((entry) => entry.isPrimary === true) ?? images[0];
  return getImageRendition(primary, primary.imageId, rendition);
}

/**
 * The image of a saved outfit is its completed look, never a garment.
 *
 * `look` is the Service's newest complete generation with a stored image;
 * `generationId` is part of the cache key so a regenerated look is not served
 * from the previous generation's cached file. There is no fallback to
 * `wearableItems`: an outfit without a completed look, or whose look has no
 * signed URL, shows the empty state.
 *
 * The card cover and the lookup notice are list-sized surfaces, so they paint
 * the `thumb` rendition and fall back to the retained `url`.
 */
export interface OutfitLook extends ImageRenditionSource {
  generationId: string;
  createdAt?: string;
}

export function getOutfitLookImage(look: OutfitLook | null | undefined): ResolvedImage | null {
  if (!look) return null;
  if (typeof look.generationId !== 'string' || look.generationId.length === 0) return null;
  return getImageRendition(look, `outfit-look-${look.generationId}`, 'thumb');
}
