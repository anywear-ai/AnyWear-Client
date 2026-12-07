// @vitest-environment jsdom
//
// The byte-store port contract, run against both real adapters.
//
// The Tauri adapter is stubbed only at the `@tauri-apps/plugin-fs` vendor
// boundary - `exists`, `mkdir`, `writeFile`, `readDir`, `stat` and `remove` -
// and its sibling `@tauri-apps/api` path/asset boundaries, so every line of the
// adapter itself runs. The web adapter is its real in-memory implementation.
// Neither case substitutes a fake of the port: a fake would agree with the
// behaviour module about a contract no platform implements.
import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';

const files = new Map<string, Uint8Array>();
const directories = new Set<string>(['/mock/appdata']);
const modifiedAt = new Map<string, number>();

vi.mock('@tauri-apps/api/core', () => ({
  convertFileSrc: vi.fn((path: string) => `asset://localhost/${path}`),
}));

vi.mock('@tauri-apps/api/path', () => ({
  appDataDir: vi.fn(async () => '/mock/appdata'),
  join: vi.fn(async (...parts: string[]) => parts.join('/')),
}));

vi.mock('@tauri-apps/plugin-fs', () => ({
  exists: vi.fn(async (path: string) => files.has(path) || directories.has(path)),
  mkdir: vi.fn(async (path: string) => {
    directories.add(path);
  }),
  writeFile: vi.fn(async (path: string, bytes: Uint8Array) => {
    files.set(path, bytes);
    modifiedAt.set(path, Date.now());
  }),
  readDir: vi.fn(async (path: string) =>
    [...files.keys()]
      .filter((file) => file.startsWith(`${path}/`))
      .map((file) => file.slice(path.length + 1))
      .filter((name) => !name.includes('/'))
      .map((name) => ({ name, isDirectory: false, isFile: true, isSymlink: false }))),
  stat: vi.fn(async (path: string) => ({
    size: files.get(path)?.byteLength ?? 0,
    mtime: new Date(modifiedAt.get(path) ?? 0),
  })),
  remove: vi.fn(async (path: string) => {
    files.delete(path);
  }),
}));

import { createTauriImageCacheStore } from './imageCacheStore.tauri';
import { createWebImageCacheStore } from './imageCacheStore.web';
import type { ImageCacheStore } from './imageCacheStore';

const CACHE_DIRECTORY = '/mock/appdata/cache/images';

/** Defines the object URL functions jsdom does not implement. */
function stubObjectUrls(): void {
  let created = 0;
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    writable: true,
    value: () => `blob:test-${(created += 1)}`,
  });
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    writable: true,
    value: () => {},
  });
}

/** One contract run, so both adapters answer the same assertions. */
function describeContract(name: string, createStore: () => ImageCacheStore, expectedPrefix: string): void {  describe(`${name} implements the byte-store port`, () => {
    let store: ImageCacheStore;

    beforeEach(() => {
      store = createStore();
    });

    it('reads back what it wrote', async () => {
      const bytes = new Uint8Array([1, 2, 3, 4]);
      const written = await store.write('image-1', 'image-1.webp', bytes);

      expect(written.startsWith(expectedPrefix)).toBe(true);
      expect(await store.read('image-1')).toBe(written);
    });

    it('answers null for a key it does not hold', async () => {
      expect(await store.read('absent-key')).toBeNull();
    });

    it('removes a file and treats a second removal as a no-op', async () => {
      await store.write('image-2', 'image-2.webp', new Uint8Array([1]));
      await store.remove('image-2.webp');
      expect(await store.read('image-2')).toBeNull();

      await expect(store.remove('image-2.webp')).resolves.toBeUndefined();
      await expect(store.remove('never-written.webp')).resolves.toBeUndefined();
    });

    it('lists every stored file with its byte count', async () => {
      await store.write('image-3', 'image-3.webp', new Uint8Array([1, 2, 3]));
      await store.write('image-4', 'image-4.jpg', new Uint8Array([4, 5]));

      const listing = await store.list();
      const byName = new Map(listing.map((entry) => [entry.fileName, entry]));

      expect(byName.get('image-3.webp')?.bytes).toBe(3);
      expect(byName.get('image-4.jpg')?.bytes).toBe(2);
      expect(listing.every((entry) => typeof entry.modifiedAt === 'number')).toBe(true);
    });

    it('replaces the bytes behind a key when it is written again', async () => {
      await store.write('image-5', 'image-5.webp', new Uint8Array([1]));
      const replacement = await store.write('image-5', 'image-5.webp', new Uint8Array([2, 2]));

      expect(await store.read('image-5')).toBe(replacement);
      const listing = await store.list();
      expect(listing.filter((entry) => entry.fileName === 'image-5.webp')).toHaveLength(1);
      expect(listing.find((entry) => entry.fileName === 'image-5.webp')?.bytes).toBe(2);
    });

    it('reports whether its bytes survive a page reload', () => {
      expect(typeof store.persistent).toBe('boolean');
    });
  });
}

describeContract('the Tauri filesystem adapter', createTauriImageCacheStore, 'asset://localhost/');
describeContract('the browser session adapter', createWebImageCacheStore, 'blob:test-');

// jsdom implements neither object-URL function; the browser adapter needs both.
beforeEach(() => {
  stubObjectUrls();
});

describe('the Tauri filesystem adapter at the vendor boundary', () => {
  beforeEach(() => {
    files.clear();
    modifiedAt.clear();
    directories.clear();
    directories.add('/mock/appdata');
  });

  it('creates the cache directory before the first write', async () => {
    const store = createTauriImageCacheStore();
    await store.write('image-9', 'image-9.webp', new Uint8Array([9]));

    expect(directories.has(CACHE_DIRECTORY)).toBe(true);
    expect(files.has(`${CACHE_DIRECTORY}/image-9.webp`)).toBe(true);
  });

  it('is persistent, while the browser store is not', () => {
    expect(createTauriImageCacheStore().persistent).toBe(true);
    expect(createWebImageCacheStore().persistent).toBe(false);
  });

  it('treats an absent cache directory as an empty listing rather than a failure', async () => {
    directories.clear();
    const store = createTauriImageCacheStore();
    expect(await store.list()).toEqual([]);
    expect(await store.read('anything')).toBeNull();
  });
});

describe('the browser session adapter', () => {
  beforeEach(() => {
    stubObjectUrls();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('revokes the object URL it no longer needs', async () => {
    const revoke = vi.fn();
    Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, writable: true, value: revoke });

    const store = createWebImageCacheStore();
    const url = await store.write('image-6', 'image-6.webp', new Uint8Array([6]));
    await store.remove('image-6.webp');

    expect(revoke).toHaveBeenCalledWith(url);
  });

  it('holds nothing across two stores, which is what a reload is', async () => {
    const first = createWebImageCacheStore();
    await first.write('image-7', 'image-7.webp', new Uint8Array([7]));

    const second = createWebImageCacheStore();
    expect(await second.read('image-7')).toBeNull();
  });
});
