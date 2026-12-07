/**
 * The byte-store port every platform implements, and the one place that picks
 * which platform this bundle is running on.
 *
 * The cache makes every decision above this port - the key, the ledger, the
 * budget, eviction, delete cleanup and the failure policy. A store only moves
 * bytes and answers four questions: what URL paints this key, store these
 * bytes, remove this file, and list what is stored. Nothing here may grow a
 * policy, because a second policy is exactly what this port exists to prevent
 * (ADR-0003 §1).
 *
 * `isTauri` is read in this module and nowhere else for the cache, so the
 * platform branch is one line rather than one per call site.
 */

import { isTauri } from '@tauri-apps/api/core';
import { createTauriImageCacheStore } from './imageCacheStore.tauri';
import { createWebImageCacheStore } from './imageCacheStore.web';

/** One stored file, as the budget and the ledger rebuild need it. */
export interface ImageCacheStoreEntry {
  /** The file name inside the cache directory, `<cacheKey>.<ext>`. */
  fileName: string;
  /** The byte length of the stored bytes. */
  bytes: number;
  /** Last modification time in epoch milliseconds; 0 when unavailable. */
  modifiedAt: number;
}

/**
 * The four operations a platform supplies. Implementations carry no policy: no
 * budget, no eviction, no hit decision, no ledger.
 */
export interface ImageCacheStore {
  /**
   * True when this store keeps its bytes across page loads. It decides whether
   * the ledger and the counters are persisted, so it is a platform fact rather
   * than a policy.
   */
  readonly persistent: boolean;
  /** A URL this platform can paint the stored entry from, or null when absent. */
  read(cacheKey: string): Promise<string | null>;
  /** Stores `bytes` as `fileName` and resolves the URL that paints them. */
  write(cacheKey: string, fileName: string, bytes: Uint8Array): Promise<string>;
  /** Removes one file. A file that is already absent resolves without error. */
  remove(fileName: string): Promise<void>;
  /** Every stored file with its byte count, for the budget and the rebuild. */
  list(): Promise<ImageCacheStoreEntry[]>;
}

let selected: ImageCacheStore | null = null;

/** The store this platform uses; selected once per page session. */
export function imageCacheStore(): ImageCacheStore {
  if (selected === null) {
    selected = isTauri() ? createTauriImageCacheStore() : createWebImageCacheStore();
  }
  return selected;
}

/**
 * Replaces the selected store for one test, or restores platform selection with
 * `null`. It exists only so a behaviour test can drive the real module with a
 * store that reports the outcomes the test needs; production code never calls
 * it.
 */
export function setImageCacheStoreForTests(store: ImageCacheStore | null): void {
  selected = store;
}
