// @vitest-environment jsdom
//
// The delete side of the cache: what a delete rejection means, which keys a
// deleted resource owns, and the orphan sweep. Every assertion reads the byte
// store, not a spy on the cache's own functions: the entry is gone when the
// store no longer holds the bytes.
import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  basePhotoCacheKeys,
  fenceUnknownDelete,
  forgetBasePhotoImage,
  forgetOutfitLookImage,
  forgetVtoGenerationImages,
  forgetWardrobeItemImages,
  imageDeleteOutcome,
  outfitLookCacheKeys,
  reconcileAfterServerRead,
  sweepOrphanedOutfitLooks,
  vtoGenerationCacheKeys,
  wardrobeItemCacheKeys,
} from './imageCacheCleanup';
import { resetImageCacheForTests, resolveImage } from './imageCache';
import { setImageCacheStoreForTests } from './imageCacheStore';
import type { ImageCacheStore, ImageCacheStoreEntry } from './imageCacheStore';

/** A byte store the assertions can read directly. */
class FakeStore implements ImageCacheStore {
  readonly persistent = true;
  readonly files = new Map<string, { fileName: string; bytes: number; url: string }>();

  async read(cacheKey: string): Promise<string | null> {
    return this.files.get(cacheKey)?.url ?? null;
  }

  async write(cacheKey: string, fileName: string, bytes: Uint8Array): Promise<string> {
    const url = `mem://${fileName}`;
    this.files.set(cacheKey, { fileName, bytes: bytes.byteLength, url });
    return url;
  }

  async remove(fileName: string): Promise<void> {
    for (const [cacheKey, file] of [...this.files]) {
      if (file.fileName === fileName) this.files.delete(cacheKey);
    }
  }

  async list(): Promise<ImageCacheStoreEntry[]> {
    return [...this.files.values()].map((file) => ({ fileName: file.fileName, bytes: file.bytes, modifiedAt: 1 }));
  }
}

const fetchMock = vi.fn();
let store: FakeStore;

/** Seeds one entry through the cache's own download path. */
async function seed(cacheKey: string): Promise<void> {
  await resolveImage(`https://s3.example/${cacheKey}.webp`, cacheKey);
}

beforeEach(() => {
  localStorage.clear();
  fetchMock.mockReset();
  fetchMock.mockResolvedValue({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) });
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  resetImageCacheForTests();
  store = new FakeStore();
  setImageCacheStoreForTests(store);
  vi.spyOn(console, 'info').mockImplementation(() => {});
});

afterEach(() => {
  resetImageCacheForTests();
  setImageCacheStoreForTests(null);
  vi.restoreAllMocks();
});

describe('what a delete rejection means for the local copy', () => {
  it('reads a success or a 404 as a removal', () => {
    expect(imageDeleteOutcome(undefined)).toBe('deleted');
    expect(imageDeleteOutcome(null)).toBe('deleted');
    expect(imageDeleteOutcome({ response: { status: 404 } })).toBe('deleted');
    expect(imageDeleteOutcome({ status: 404 })).toBe('deleted');
  });

  it('reads a request that never got a response as unknown, never as a refusal', () => {
    expect(imageDeleteOutcome(new Error('timeout of 10000ms exceeded'))).toBe('unknown');
    expect(imageDeleteOutcome({ message: 'Network Error' })).toBe('unknown');
    expect(imageDeleteOutcome({ isAxiosError: true, code: 'ECONNABORTED' })).toBe('unknown');
  });

  it('reads every answered refusal as refused, so nothing is cleaned up or fenced', () => {
    for (const status of [400, 403, 409, 500, 502, 503]) {
      expect(imageDeleteOutcome({ response: { status } })).toBe('refused');
    }
  });
});

describe('the keys a deleted resource owns', () => {
  it('maps a wardrobe item to one base key per gallery image', () => {
    expect(wardrobeItemCacheKeys(['image-1', 'image-2'])).toEqual(['image-1', 'image-2']);
    expect(wardrobeItemCacheKeys([])).toEqual([]);
    expect(wardrobeItemCacheKeys(null)).toEqual([]);
  });

  it('maps an outfit to its look generation only', () => {
    expect(outfitLookCacheKeys('gen-1')).toEqual(['outfit-look-gen-1']);
    expect(outfitLookCacheKeys(null)).toEqual([]);
  });

  it('maps a try-on generation to its history, result and outfit-look aliases', () => {
    expect(vtoGenerationCacheKeys('gen-1', 'image-9')).toEqual([
      'vto-result-gen-1',
      'outfit-look-gen-1',
      'vto-hist-image-9',
      'vto-result-image-9',
    ]);
    // A null image id contributes nothing: `vto-hist-null` names no image.
    expect(vtoGenerationCacheKeys('gen-1', null)).toEqual(['vto-result-gen-1', 'outfit-look-gen-1']);
  });

  it('maps a base photo to its own key', () => {
    expect(basePhotoCacheKeys('image-3')).toEqual(['vto-base-image-3']);
    expect(basePhotoCacheKeys(null)).toEqual([]);
  });
});

describe('the delete cleanups read the store', () => {
  it('removes a wardrobe item gallery, its derivatives and nothing else', async () => {
    await seed('image-1');
    await seed('image-1-thumb');
    await seed('image-2');
    await seed('image-10');

    await forgetWardrobeItemImages(['image-1']);

    expect(await store.read('image-1')).toBeNull();
    expect(await store.read('image-1-thumb')).toBeNull();
    expect((await store.list()).map((entry) => entry.fileName)).not.toContain('image-1-thumb.webp');
    // A fixed variant set, never a prefix match.
    expect(await store.read('image-10')).not.toBeNull();
    // Another image of the same gallery is untouched when only one was listed.
    expect(await store.read('image-2')).not.toBeNull();
  });

  it('removes an outfit look and leaves the surviving generation alone', async () => {
    await seed('outfit-look-gen-1');
    await seed('outfit-look-gen-1-thumb');
    await seed('vto-hist-image-9');
    await seed('vto-result-image-9');

    await forgetOutfitLookImage('gen-1');

    expect(await store.read('outfit-look-gen-1')).toBeNull();
    expect(await store.read('outfit-look-gen-1-thumb')).toBeNull();
    expect(await store.read('vto-hist-image-9')).not.toBeNull();
    expect(await store.read('vto-result-image-9')).not.toBeNull();
  });

  it('removes every alias of a deleted try-on generation', async () => {
    await seed('vto-hist-image-9');
    await seed('vto-result-image-9');
    await seed('vto-result-gen-1');
    await seed('outfit-look-gen-1');
    await seed('vto-base-image-3');

    await forgetVtoGenerationImages('gen-1', 'image-9');

    for (const key of ['vto-hist-image-9', 'vto-result-image-9', 'vto-result-gen-1', 'outfit-look-gen-1']) {
      expect(await store.read(key)).toBeNull();
    }
    // Another resource's entry is never part of this delete.
    expect(await store.read('vto-base-image-3')).not.toBeNull();
  });

  it('removes a base photo and forgets nothing for a null image id', async () => {
    await seed('vto-base-image-3');
    await seed('image-1');

    await forgetBasePhotoImage('image-3');

    expect(await store.read('vto-base-image-3')).toBeNull();
    expect(await store.read('image-1')).not.toBeNull();

    await forgetBasePhotoImage(null);
    await forgetVtoGenerationImages('gen-2', null);
    expect(await store.read('image-1')).not.toBeNull();
  });
});

describe('the orphan look sweep', () => {
  it('forgets every look whose generation id is absent from a fresh read', async () => {
    await seed('outfit-look-gen-live');
    await seed('outfit-look-gen-live-thumb');
    await seed('outfit-look-gen-gone');
    await seed('vto-hist-image-9');

    await sweepOrphanedOutfitLooks(async () => ['gen-live']);

    expect(await store.read('outfit-look-gen-gone')).toBeNull();
    expect(await store.read('outfit-look-gen-live')).not.toBeNull();
    expect(await store.read('outfit-look-gen-live-thumb')).not.toBeNull();
    // The sweep is confined to the `outfit-look-` namespace.
    expect(await store.read('vto-hist-image-9')).not.toBeNull();
  });

  it('forgets nothing when the read failed', async () => {
    await seed('outfit-look-gen-live');
    await seed('outfit-look-gen-gone');

    await sweepOrphanedOutfitLooks(async () => null);

    expect(await store.read('outfit-look-gen-gone')).not.toBeNull();
    expect(await store.read('outfit-look-gen-live')).not.toBeNull();
  });

  it('forgets everything when the live set is empty', async () => {
    await seed('outfit-look-gen-1');

    await sweepOrphanedOutfitLooks(async () => []);

    expect(await store.read('outfit-look-gen-1')).toBeNull();
  });
});

describe('an unknown delete outcome', () => {
  it('fences the keys so they are neither reused nor revived, and a successful read reconciles', async () => {
    await seed('vto-hist-image-9');
    await seed('vto-result-image-9');

    await fenceUnknownDelete(vtoGenerationCacheKeys('gen-1', 'image-9'));

    expect(await store.read('vto-hist-image-9')).toBeNull();
    expect(await store.read('vto-result-image-9')).toBeNull();

    // While fenced, the same key is painted from the network and not stored.
    await resolveImage('https://s3.example/fresh.webp', 'vto-hist-image-9');
    expect(await store.read('vto-hist-image-9')).toBeNull();

    // Only a successful server read reconciles; after it the key may be stored.
    await reconcileAfterServerRead();
    await resolveImage('https://s3.example/fresh.webp', 'vto-hist-image-9');
    expect(await store.read('vto-hist-image-9')).not.toBeNull();
  });

  it('fences nothing for a refused delete', async () => {
    await seed('outfit-look-gen-1');
    const outcome = imageDeleteOutcome({ response: { status: 409 } });

    // The handler's rule: only `unknown` fences.
    if (outcome === 'unknown') await fenceUnknownDelete(outfitLookCacheKeys('gen-1'));

    expect(outcome).toBe('refused');
    expect(await store.read('outfit-look-gen-1')).not.toBeNull();
  });
});
