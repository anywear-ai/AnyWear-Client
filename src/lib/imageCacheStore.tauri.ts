/**
 * The Tauri filesystem byte store: the one used on desktop and on Android.
 *
 * Bytes live in `$APPDATA/cache/images/<cacheKey>.<ext>`, where the extension
 * follows the resolved URL's path so a `thumb` or `display` derivative is a
 * `.webp`. The store enumerates, sizes and deletes files, which is why the
 * capability grants `fs:allow-read-dir`, `fs:allow-stat` and `fs:allow-remove`
 * beside the three commands the delivered component already used. It never
 * reads bytes back through the plugin: `read()` answers with an asset-protocol
 * URL, so `fs:allow-read-file` is not granted and not needed.
 *
 * It carries no policy. It keeps one index of the file name behind each key so
 * `read(cacheKey)` needs a single `exists()` probe, and it re-lists when the
 * index is not built yet.
 */

import { convertFileSrc } from '@tauri-apps/api/core';
import { appDataDir, join } from '@tauri-apps/api/path';
import { exists, mkdir, readDir, remove, stat, writeFile } from '@tauri-apps/plugin-fs';
import type { ImageCacheStore, ImageCacheStoreEntry } from './imageCacheStore';

/** One directory entry, in the shape the `fs` plugin reports it. */
interface StoredDirEntry {
  name: string;
  isDirectory: boolean;
  isFile: boolean;
  isSymlink: boolean;
}

/** One file's metadata, in the shape the `fs` plugin reports it. */
interface StoredFileInfo {
  size?: number;
  mtime?: Date | string | number | null;
}

/**
 * The cache key behind one stored file name: the name with its final extension
 * removed. A name with no extension is its own key. Returns null for the empty
 * name, which no write produces.
 */
export function cacheKeyOfFile(fileName: string): string | null {
  if (!fileName) return null;
  const at = fileName.lastIndexOf('.');
  const key = at > 0 ? fileName.slice(0, at) : fileName;
  return key.length > 0 ? key : null;
}

/** Whether one directory entry is a regular stored file. */
function isStoredFile(entry: StoredDirEntry): boolean {
  return entry.isFile && !entry.isDirectory && !entry.isSymlink;
}

/** A store whose bytes are files under `$APPDATA/cache/images`. */
export function createTauriImageCacheStore(): ImageCacheStore {
  let directory: string | null = null;
  /** `cacheKey` to the file name that holds it; null until the first listing. */
  let index: Map<string, string> | null = null;

  async function cacheDirectory(): Promise<string> {
    if (directory === null) {
      const appData = await appDataDir();
      directory = await join(appData, 'cache', 'images');
    }
    return directory;
  }

  const filePath = async (fileName: string): Promise<string> => join(await cacheDirectory(), fileName);

  function forgetIndexed(cacheKey: string, fileName: string): void {
    if (index !== null && index.get(cacheKey) === fileName) index.delete(cacheKey);
  }

  async function list(): Promise<ImageCacheStoreEntry[]> {
    const directoryPath = await cacheDirectory();
    if (!(await exists(directoryPath))) {
      index = new Map();
      return [];
    }
    const entries = (await readDir(directoryPath)) as StoredDirEntry[];
    const listing: ImageCacheStoreEntry[] = [];
    const nextIndex = new Map<string, string>();
    for (const entry of entries) {
      if (!isStoredFile(entry)) continue;
      const cacheKey = cacheKeyOfFile(entry.name);
      if (cacheKey === null) continue;
      const info = (await stat(await filePath(entry.name))) as StoredFileInfo;
      listing.push({
        fileName: entry.name,
        bytes: typeof info.size === 'number' ? info.size : 0,
        modifiedAt: info.mtime ? new Date(info.mtime).getTime() : 0,
      });
      if (!nextIndex.has(cacheKey)) nextIndex.set(cacheKey, entry.name);
    }
    index = nextIndex;
    return listing;
  }

  async function read(cacheKey: string): Promise<string | null> {
    if (index === null) await list();
    const fileName = index?.get(cacheKey);
    if (!fileName) return null;
    const path = await filePath(fileName);
    // A hit still probes the file: Android clears application data, and the
    // ledger can outlive the bytes it names.
    if (!(await exists(path))) {
      forgetIndexed(cacheKey, fileName);
      return null;
    }
    return convertFileSrc(path);
  }

  async function write(cacheKey: string, fileName: string, bytes: Uint8Array): Promise<string> {
    const directoryPath = await cacheDirectory();
    if (!(await exists(directoryPath))) await mkdir(directoryPath, { recursive: true });
    const path = await filePath(fileName);
    await writeFile(path, bytes);
    const previous = index?.get(cacheKey);
    index?.set(cacheKey, fileName);
    // The same key written with a different extension leaves a file nothing
    // names again; it is removed rather than left to the next rebuild.
    if (previous !== undefined && previous !== fileName) {
      const stalePath = await filePath(previous);
      if (await exists(stalePath)) await remove(stalePath);
    }
    return convertFileSrc(path);
  }

  async function removeFile(fileName: string): Promise<void> {
    const path = await filePath(fileName);
    if (await exists(path)) await remove(path);
    for (const [cacheKey, indexed] of index ?? new Map<string, string>()) {
      if (indexed === fileName) index?.delete(cacheKey);
    }
  }

  return { persistent: true, read, write, remove: removeFile, list };
}
