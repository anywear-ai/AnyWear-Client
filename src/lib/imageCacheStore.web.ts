/**
 * The browser byte store: a session-scoped in-memory map of the bytes this page
 * has fetched.
 *
 * One entry per cache key holds the blob, the object URL created from it and
 * the byte count. Nothing survives the page session, which is the decision
 * ADR-0003 §3 records: no application-managed durable byte store in the
 * browser, because the guidance that covers private photographs excludes the
 * Cache API for exactly this content. A reload starts empty and re-fetches.
 *
 * It carries no policy. It never touches the filesystem and it never fetches.
 */

import type { ImageCacheStore, ImageCacheStoreEntry } from './imageCacheStore';

interface MemoryEntry {
  fileName: string;
  bytes: number;
  modifiedAt: number;
  url: string;
}

/** Whether this platform can create the object URL an entry is painted from. */
function canCreateObjectUrl(): boolean {
  return typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function';
}

/**
 * A store whose bytes are blobs held in this page's heap.
 *
 * A platform that cannot create an object URL cannot paint bytes out of a heap
 * map, so the write fails: the caller's failure policy then paints the network
 * URL, which is the one outcome the user can still see the image through.
 */
export function createWebImageCacheStore(): ImageCacheStore {
  const entries = new Map<string, MemoryEntry>();
  /** `fileName` to `cacheKey`, so `remove(fileName)` is the same call here. */
  const byFileName = new Map<string, string>();

  function forget(cacheKey: string): void {
    const entry = entries.get(cacheKey);
    if (!entry) return;
    if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(entry.url);
    }
    entries.delete(cacheKey);
    byFileName.delete(entry.fileName);
  }

  async function read(cacheKey: string): Promise<string | null> {
    return entries.get(cacheKey)?.url ?? null;
  }

  async function write(cacheKey: string, fileName: string, bytes: Uint8Array): Promise<string> {
    if (!canCreateObjectUrl()) throw new Error('This platform cannot create an object URL');
    forget(cacheKey);
    const url = URL.createObjectURL(new Blob([bytes as unknown as BlobPart]));
    entries.set(cacheKey, { fileName, bytes: bytes.byteLength, modifiedAt: Date.now(), url });
    byFileName.set(fileName, cacheKey);
    return url;
  }

  async function remove(fileName: string): Promise<void> {
    const cacheKey = byFileName.get(fileName);
    if (cacheKey === undefined) return;
    forget(cacheKey);
  }

  async function list(): Promise<ImageCacheStoreEntry[]> {
    return [...entries.values()].map(({ fileName, bytes, modifiedAt }) => ({ fileName, bytes, modifiedAt }));
  }

  return { persistent: false, read, write, remove, list };
}
