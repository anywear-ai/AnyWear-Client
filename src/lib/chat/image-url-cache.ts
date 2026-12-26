// Memory-only signed URL cache for chat images (issue #500).
//
// Signed read/display URLs are 3,600-second bearer capabilities. They must
// never reach localStorage, the durable chat messages or any durable Agent record, so
// this cache lives only in the running page's memory. A reload therefore starts
// empty and re-signs through `POST /images/urls`.

/** How long a signed display URL is reused before it is re-resolved. */
export const IMAGE_URL_CACHE_TTL_MS = 50 * 60 * 1000;

interface CacheEntry {
  readonly url: string;
  readonly expiresAt: number;
}

export class ImageUrlCache {
  readonly #entries = new Map<string, CacheEntry>();
  readonly #ttlMs: number;
  readonly #now: () => number;

  constructor(ttlMs: number = IMAGE_URL_CACHE_TTL_MS, now: () => number = Date.now) {
    this.#ttlMs = ttlMs;
    this.#now = now;
  }

  /** The unexpired signed URL of one imageId, when this page resolved it recently. */
  get(imageId: string): string | undefined {
    const entry = this.#entries.get(imageId);
    if (entry === undefined) return undefined;
    if (entry.expiresAt <= this.#now()) {
      this.#entries.delete(imageId);
      return undefined;
    }
    return entry.url;
  }

  set(imageId: string, url: string): void {
    this.#entries.set(imageId, { url, expiresAt: this.#now() + this.#ttlMs });
  }

  delete(imageId: string): void {
    this.#entries.delete(imageId);
  }

  clear(): void {
    this.#entries.clear();
  }

  get size(): number {
    return this.#entries.size;
  }
}

/** The page-wide memory-only cache shared by history hydration and the renderer. */
export const chatImageUrlCache = new ImageUrlCache();

/** Clears the cache (used by tests and by a sign-out). */
export function clearChatImageUrlCache(): void {
  chatImageUrlCache.clear();
}
