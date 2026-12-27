import type { ChatImagePreviewRendition } from './image-service';

// Memory-only signed URL cache for #563 proposed garment previews. It is
// separate from the imageId-only general chat image cache: every entry is
// scoped by authenticated owner/session epoch, action_id, image_id and
// rendition/purpose, and expires at most 50 minutes after the request started.

export const PREVIEW_IMAGE_URL_TTL_MS = 50 * 60 * 1000;
export const PREVIEW_IMAGE_URL_PURPOSE = 'preview' as const;

const RENDITIONS: readonly ChatImagePreviewRendition[] = ['thumb', 'display', 'original'];

export interface PreviewImageUrlCacheEntry {
  readonly url: string;
  readonly rendition: ChatImagePreviewRendition;
  readonly purpose: typeof PREVIEW_IMAGE_URL_PURPOSE;
  readonly expiresAt: number;
}

export interface PreviewImageUrlCacheOptions {
  readonly ttlMs?: number;
  readonly now?: () => number;
}

function cacheKey(
  ownerEpoch: string,
  actionId: string,
  imageId: string,
  rendition: ChatImagePreviewRendition,
  purpose: typeof PREVIEW_IMAGE_URL_PURPOSE,
): string {
  return [purpose, ownerEpoch, actionId, imageId, rendition].join('\u0000');
}

export class PreviewImageUrlCache {
  readonly #entries = new Map<string, PreviewImageUrlCacheEntry>();
  readonly #ttlMs: number;
  readonly #now: () => number;

  constructor(options: PreviewImageUrlCacheOptions = {}) {
    this.#now = options.now ?? Date.now;
    const requested = options.ttlMs ?? PREVIEW_IMAGE_URL_TTL_MS;
    this.#ttlMs = Math.max(0, Math.min(requested, PREVIEW_IMAGE_URL_TTL_MS));
  }

  now(): number {
    return this.#now();
  }

  get(
    ownerEpoch: string,
    actionId: string,
    imageId: string,
    rendition: ChatImagePreviewRendition,
    purpose: typeof PREVIEW_IMAGE_URL_PURPOSE = PREVIEW_IMAGE_URL_PURPOSE,
  ): PreviewImageUrlCacheEntry | undefined {
    const key = cacheKey(ownerEpoch, actionId, imageId, rendition, purpose);
    const entry = this.#entries.get(key);
    if (entry === undefined) return undefined;
    if (entry.expiresAt <= this.#now()) {
      this.#entries.delete(key);
      return undefined;
    }
    return entry;
  }

  /** Finds the one currently cached rendition for this exact scoped image. */
  getImage(
    ownerEpoch: string,
    actionId: string,
    imageId: string,
    purpose: typeof PREVIEW_IMAGE_URL_PURPOSE = PREVIEW_IMAGE_URL_PURPOSE,
  ): PreviewImageUrlCacheEntry | undefined {
    for (const rendition of RENDITIONS) {
      const entry = this.get(ownerEpoch, actionId, imageId, rendition, purpose);
      if (entry !== undefined) return entry;
    }
    return undefined;
  }

  set(
    ownerEpoch: string,
    actionId: string,
    imageId: string,
    rendition: ChatImagePreviewRendition,
    url: string,
    startedAt: number,
    purpose: typeof PREVIEW_IMAGE_URL_PURPOSE = PREVIEW_IMAGE_URL_PURPOSE,
  ): void {
    if (url === '') return;
    for (const existing of RENDITIONS) {
      this.#entries.delete(cacheKey(ownerEpoch, actionId, imageId, existing, purpose));
    }
    this.#entries.set(cacheKey(ownerEpoch, actionId, imageId, rendition, purpose), {
      url,
      rendition,
      purpose,
      expiresAt: startedAt + this.#ttlMs,
    });
  }

  deleteImage(
    ownerEpoch: string,
    actionId: string,
    imageId: string,
    purpose: typeof PREVIEW_IMAGE_URL_PURPOSE = PREVIEW_IMAGE_URL_PURPOSE,
  ): void {
    for (const rendition of RENDITIONS) {
      this.#entries.delete(cacheKey(ownerEpoch, actionId, imageId, rendition, purpose));
    }
  }

  clearAction(
    ownerEpoch: string,
    actionId: string,
    purpose: typeof PREVIEW_IMAGE_URL_PURPOSE = PREVIEW_IMAGE_URL_PURPOSE,
  ): void {
    const prefix = [purpose, ownerEpoch, actionId, ''].join('\u0000');
    for (const key of [...this.#entries.keys()]) {
      if (key.startsWith(prefix)) this.#entries.delete(key);
    }
  }

  clear(): void {
    this.#entries.clear();
  }

  get size(): number {
    return this.#entries.size;
  }
}

/** Shared preview map; never used for general chat image activity resolution. */
export const chatPreviewImageUrlCache = new PreviewImageUrlCache();

export function clearChatPreviewImageUrlCache(): void {
  chatPreviewImageUrlCache.clear();
}

let activePreviewConsumers = 0;

/** Retains the preview map while a preview UI is mounted. */
export function retainChatPreviewImageCache(): void {
  activePreviewConsumers += 1;
}

/** Last preview unmount clears the memory-only map and any remaining URLs. */
export function releaseChatPreviewImageCache(): void {
  activePreviewConsumers = Math.max(0, activePreviewConsumers - 1);
  if (activePreviewConsumers === 0) chatPreviewImageUrlCache.clear();
}

export function resetChatPreviewImageCacheLifecycleForTests(): void {
  activePreviewConsumers = 0;
  chatPreviewImageUrlCache.clear();
}
