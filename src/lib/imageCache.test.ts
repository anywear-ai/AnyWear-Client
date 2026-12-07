// @vitest-environment jsdom
//
// The cache behaviour: every bound ADR-0003 §4 records is exercised here against
// the real module and a byte store that reports the outcomes a test needs. The
// port's own contract is a separate test (`imageCacheStore.contract.test.ts`)
// that runs both real adapters.
import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  NATIVE_CAP_BYTES,
  WEB_CAP_BYTES,
  cacheFileExtension,
  clampImageCacheCap,
  configureImageCache,
  fenceForgottenImages,
  forgetImage,
  forgetImageEntry,
  forgetImages,
  forgetOrphanedOutfitLooks,
  getImageCacheStats,
  holdImage,
  imageCacheReady,
  peekImage,
  purgeImageCache,
  reconcileForgottenImages,
  resetImageCacheForTests,
  resolveImage,
} from './imageCache';
import { setImageCacheStoreForTests } from './imageCacheStore';
import type { ImageCacheStore, ImageCacheStoreEntry } from './imageCacheStore';

const MIB = 1024 * 1024;
const LEDGER_KEY = 'anywear.imageCache.ledger.v1';
const CAP_KEY = 'anywear.imageCache.capBytes';
/** The smallest cap either platform offers, so a test spends the fewest bytes. */
const SMALL_CAP = 32 * MIB;

/** A byte store whose every operation a test can inspect and break. */
class FakeStore implements ImageCacheStore {
  readonly persistent: boolean;
  readonly files = new Map<string, { fileName: string; bytes: number; url: string }>();
  readCalls = 0;
  writeCalls: Array<{ cacheKey: string; fileName: string; bytes: number }> = [];
  removeCalls: string[] = [];
  failRead: Error | null = null;
  failList: Error | null = null;
  failWrite: Error | null = null;
  failRemove: Error | null = null;

  constructor(persistent = true) {
    this.persistent = persistent;
  }

  async read(cacheKey: string): Promise<string | null> {
    this.readCalls += 1;
    if (this.failRead) throw this.failRead;
    return this.files.get(cacheKey)?.url ?? null;
  }

  async write(cacheKey: string, fileName: string, bytes: Uint8Array): Promise<string> {
    if (this.failWrite) throw this.failWrite;
    const url = `mem://${fileName}`;
    this.writeCalls.push({ cacheKey, fileName, bytes: bytes.byteLength });
    this.files.set(cacheKey, { fileName, bytes: bytes.byteLength, url });
    return url;
  }

  async remove(fileName: string): Promise<void> {
    this.removeCalls.push(fileName);
    if (this.failRemove) throw this.failRemove;
    for (const [cacheKey, file] of [...this.files]) {
      if (file.fileName === fileName) this.files.delete(cacheKey);
    }
  }

  async list(): Promise<ImageCacheStoreEntry[]> {
    if (this.failList) throw this.failList;
    return [...this.files.values()].map((file) => ({
      fileName: file.fileName,
      bytes: file.bytes,
      modifiedAt: 1,
    }));
  }
}

const fetchMock = vi.fn();
const infoSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

let store: FakeStore;

/** One zero-filled buffer per size, so a budget test does not allocate per fetch. */
const buffers = new Map<number, ArrayBuffer>();
function bufferOf(size: number): ArrayBuffer {
  const existing = buffers.get(size);
  if (existing) return existing;
  const buffer = new ArrayBuffer(size);
  buffers.set(size, buffer);
  return buffer;
}

/** Every download answers with exactly `size` zero bytes. */
function downloadOfSize(size = 8): void {
  fetchMock.mockResolvedValue({
    ok: true,
    arrayBuffer: async () => bufferOf(size),
  });
}

/** Hydrates the module without going through a paint. */
async function ready(): Promise<void> {
  await imageCacheReady();
}

/** Starts a fresh module on `next` and hydrates it. */
async function restartOn(next: FakeStore): Promise<void> {
  resetImageCacheForTests();
  setImageCacheStoreForTests(next);
  await ready();
}

/** Hydrates the module, then pins the cap the test works against. */
async function useCap(capBytes = SMALL_CAP): Promise<void> {
  await ready();
  await configureImageCache({ capBytes });
  expect(getImageCacheStats().capBytes).toBe(capBytes);
}

/** The byte total the module believes it holds. */
function used(): number {
  return getImageCacheStats().usedBytes;
}

beforeEach(() => {
  vi.clearAllMocks();
  fetchMock.mockReset();
  downloadOfSize();
  globalThis.fetch = fetchMock as unknown as typeof fetch;
  localStorage.clear();
  resetImageCacheForTests();
  store = new FakeStore();
  setImageCacheStoreForTests(store);
});

afterEach(() => {
  vi.useRealTimers();
  resetImageCacheForTests();
  setImageCacheStoreForTests(null);
});

describe('cacheFileExtension', () => {
  it('follows the resolved URL path', () => {
    expect(cacheFileExtension('https://cdn.example.com/a/item-thumb.webp?X-Amz-Signature=abc')).toBe('webp');
    expect(cacheFileExtension('https://cdn.example.com/a/item-display.webp#fragment')).toBe('webp');
    expect(cacheFileExtension('https://cdn.example.com/a/item.PNG')).toBe('png');
    expect(cacheFileExtension('https://cdn.example.com/a/item.jpeg')).toBe('jpeg');
  });

  it('keeps .jpg when the path carries no extension', () => {
    expect(cacheFileExtension('https://cdn.example.com/a/download?X-Amz-Signature=abc')).toBe('jpg');
    expect(cacheFileExtension('wardrobe/user/reservation-1')).toBe('jpg');
    expect(cacheFileExtension('wardrobe/user/reservation-1?token=jpg')).toBe('jpg');
  });
});

describe('the hit decision', () => {
  it('downloads once, then serves the stored entry with no request at all', async () => {
    const first = await resolveImage('https://s3.example/item-thumb.webp?sig=1', 'image-1-thumb');
    expect(first.outcome).toBe('network');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // AC-6: a hit produces no network request. The store probe is not one.
    const second = await resolveImage('https://s3.example/item-thumb.webp?sig=2', 'image-1-thumb');
    expect(second.outcome).toBe('cache');
    expect(second.url).toBe(first.url);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const stats = getImageCacheStats();
    expect(stats).toMatchObject({ hits: 1, misses: 1, fallbacks: 0 });
  });

  it('issues every managed download with cache: no-store', async () => {
    await resolveImage('https://s3.example/item-thumb.webp?sig=1', 'image-1-thumb');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://s3.example/item-thumb.webp?sig=1');
    expect(init.cache).toBe('no-store');
  });

  it('keeps one download in flight per cache key', async () => {
    const settles: Array<() => void> = [];
    fetchMock.mockImplementation(() => new Promise((resolve) => {
      settles.push(() => resolve({ ok: true, arrayBuffer: async () => bufferOf(8) }));
    }));

    const first = resolveImage('https://s3.example/a.webp', 'image-1-thumb');
    const second = resolveImage('https://s3.example/a.webp', 'image-1-thumb');
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    settles.forEach((settle) => settle());

    const [left, right] = await Promise.all([first, second]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(left.url).toBe(right.url);
  });

  it('seeds a synchronous peek and leases the entry it seeds', async () => {
    const stored = await resolveImage('https://s3.example/a.webp', 'image-1-thumb');

    expect(peekImage('image-1-thumb')).toBe(stored.url);
    const release = holdImage('image-1-thumb');
    expect(release).not.toBeNull();
    expect(getImageCacheStats().hits).toBe(1);
    release?.();
    expect(getImageCacheStats().hits).toBe(1);
  });

  it('answers null from peek before the session has painted the entry', async () => {
    expect(peekImage('image-1-thumb')).toBeNull();
    await resolveImage('https://s3.example/a.webp', 'image-1-thumb');
    expect(peekImage('image-1-thumb')).not.toBeNull();
  });

  it('treats a store that lost the bytes as a miss and downloads again', async () => {
    await resolveImage('https://s3.example/a.webp', 'image-1');
    // Android clears the application's data: the ledger can outlive the file.
    store.files.clear();

    const again = await resolveImage('https://s3.example/b.webp', 'image-1');
    expect(again.outcome).toBe('network');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

describe('the byte budget', () => {
  it('evicts at admission until used + entry fits, and drains to 90 % after the write', async () => {
    await useCap();

    downloadOfSize(10 * MIB);
    (await resolveImage('https://s3.example/a.webp', 'image-a')).release();
    downloadOfSize(10 * MIB);
    (await resolveImage('https://s3.example/b.webp', 'image-b')).release();
    expect(used()).toBe(20 * MIB);

    // 20 MiB + 12 MiB fits the cap exactly, but leaves the cache above the
    // 90 % low-water mark, so the sweep drains it to or below 28.8 MiB.
    downloadOfSize(12 * MIB);
    await resolveImage('https://s3.example/c.webp', 'image-c');

    expect(used()).toBeLessThanOrEqual(0.9 * SMALL_CAP);
    expect(getImageCacheStats().entries).toBe(2);
    // The victim is the entry with the lowest access sequence, never the one
    // just written.
    expect(store.files.has('image-c')).toBe(true);
    expect(store.files.has('image-a')).toBe(false);
  });

  it('reserves at admission when the new entry does not fit at all', async () => {
    await useCap();

    downloadOfSize(14 * MIB);
    (await resolveImage('https://s3.example/a.webp', 'image-a')).release();
    downloadOfSize(14 * MIB);
    (await resolveImage('https://s3.example/b.webp', 'image-b')).release();
    expect(used()).toBe(28 * MIB);

    // 28 + 12 > 32, so admission evicts before the write rather than refusing it.
    downloadOfSize(12 * MIB);
    const resolved = await resolveImage('https://s3.example/c.webp', 'image-c');

    expect(resolved.outcome).toBe('network');
    expect(used()).toBeLessThanOrEqual(SMALL_CAP);
    expect(store.files.has('image-a')).toBe(false);
    expect(store.files.has('image-c')).toBe(true);
  });

  it('never selects the entry it has just written, even when it is the largest', async () => {
    await useCap();

    downloadOfSize(8 * MIB);
    (await resolveImage('https://s3.example/a.webp', 'image-a')).release();
    (await resolveImage('https://s3.example/b.webp', 'image-b')).release();
    downloadOfSize(15 * MIB);
    await resolveImage('https://s3.example/c.webp', 'image-c');

    expect(store.files.has('image-c')).toBe(true);
    expect(used()).toBeLessThanOrEqual(0.9 * SMALL_CAP);
  });

  it('breaks an access-sequence tie on the file name, in ascending byte order', async () => {
    store.files.set('image-a', { fileName: 'image-a.webp', bytes: 20 * MIB, url: 'mem://image-a.webp' });
    store.files.set('image-b', { fileName: 'image-b.webp', bytes: 20 * MIB, url: 'mem://image-b.webp' });
    localStorage.setItem(LEDGER_KEY, JSON.stringify({
      version: 1,
      entries: {
        'image-b': { fileName: 'image-b.webp', bytes: 20 * MIB, seq: 1, leased: false },
        'image-a': { fileName: 'image-a.webp', bytes: 20 * MIB, seq: 1, leased: false },
      },
      counters: { hits: 0, misses: 0, fallbacks: 0, refusedTooLarge: 0 },
      pendingForgets: [],
    }));
    await restartOn(store);

    await configureImageCache({ capBytes: SMALL_CAP });

    // `image-a.webp` sorts before `image-b.webp`, so the tie resolves to it.
    expect(store.removeCalls).toContain('image-a.webp');
    expect(store.files.has('image-b')).toBe(true);
    expect(used()).toBeLessThanOrEqual(SMALL_CAP);
  });

  it('does not evict an entry a mounted component is painting', async () => {
    await useCap();

    downloadOfSize(10 * MIB);
    const held = await resolveImage('https://s3.example/a.webp', 'image-a');
    downloadOfSize(10 * MIB);
    (await resolveImage('https://s3.example/b.webp', 'image-b')).release();
    downloadOfSize(10 * MIB);
    await resolveImage('https://s3.example/c.webp', 'image-c');

    // `image-a` is the oldest entry, but a component still paints it, so the
    // sweep takes the next one instead.
    expect(store.files.has('image-a')).toBe(true);
    expect(store.files.has('image-b')).toBe(false);
    held.release();
  });

  it('does not cache an entry when every candidate is being painted', async () => {
    await useCap();

    downloadOfSize(10 * MIB);
    const first = await resolveImage('https://s3.example/a.webp', 'image-a');
    downloadOfSize(10 * MIB);
    const second = await resolveImage('https://s3.example/b.webp', 'image-b');

    // Both entries are leased and 20 MiB + 15 MiB cannot fit 32 MiB.
    downloadOfSize(15 * MIB);
    const third = await resolveImage('https://s3.example/c.webp', 'image-c');

    expect(third.outcome).toBe('fallback');
    expect(third.url).toBe('https://s3.example/c.webp');
    expect(store.files.has('image-c')).toBe(false);
    first.release();
    second.release();
  });
});

describe('the single-entry ceiling', () => {
  it('refuses an entry larger than half the cap, paints it from the network and counts it', async () => {
    await useCap();

    downloadOfSize(SMALL_CAP / 2 + 1);
    const resolved = await resolveImage('https://s3.example/big.webp', 'image-big');

    expect(resolved.outcome).toBe('fallback');
    expect(resolved.url).toBe('https://s3.example/big.webp');
    expect(store.files.has('image-big')).toBe(false);
    expect(getImageCacheStats().refusedTooLarge).toBe(1);

    // The same image again is refused again, so the counter shows how often the
    // ceiling bites rather than collapsing to a boolean.
    downloadOfSize(SMALL_CAP / 2 + 1);
    await resolveImage('https://s3.example/big.webp', 'image-big');
    expect(getImageCacheStats().refusedTooLarge).toBe(2);
  });

  it('accepts an entry exactly at half the cap', async () => {
    await useCap();

    downloadOfSize(SMALL_CAP / 2);
    const resolved = await resolveImage('https://s3.example/edge.webp', 'image-edge');

    expect(resolved.outcome).toBe('network');
    expect(store.files.has('image-edge')).toBe(true);
  });
});

describe('the failure policy', () => {
  it('paints the source when the write is refused, without an error state or a console.error', async () => {
    await ready();
    store.failWrite = new Error('quota exceeded');

    const resolved = await resolveImage('https://s3.example/a.webp', 'image-a');

    expect(resolved.outcome).toBe('fallback');
    expect(resolved.url).toBe('https://s3.example/a.webp');
    expect(getImageCacheStats().fallbacks).toBe(1);
    expect(errorSpy).not.toHaveBeenCalled();
    // One info line, and it names the platform store rather than a signed URL.
    const line = infoSpy.mock.calls.map((call) => String(call[0])).join('\n');
    expect(line).toContain('source=native-fs');
    expect(line).not.toContain('https://');
  });

  it('latches the store unavailable when the listing and the write are denied', async () => {
    store.failList = new Error('permission denied');
    store.failWrite = new Error('permission denied');

    const first = await resolveImage('https://s3.example/a.webp', 'image-a');
    expect(first.outcome).toBe('fallback');
    expect(first.url).toBe('https://s3.example/a.webp');

    const readCallsAfterFirst = store.readCalls;
    const second = await resolveImage('https://s3.example/b.webp', 'image-b');
    expect(second.outcome).toBe('fallback');
    // The broken directory costs one failed operation, not one per image.
    expect(store.readCalls).toBe(readCallsAfterFirst);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it('paints the source when the download fails', async () => {
    await ready();
    fetchMock.mockRejectedValue(new Error('Network Error'));

    const resolved = await resolveImage('https://s3.example/a.webp', 'image-a');

    expect(resolved.outcome).toBe('fallback');
    expect(resolved.url).toBe('https://s3.example/a.webp');
    expect(store.files.size).toBe(0);
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it('abandons a download after 20 seconds with no bytes and reports it as stalled', async () => {
    await ready();
    fetchMock.mockImplementation((_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
    }));

    vi.useFakeTimers();
    const pending = resolveImage('https://s3.example/slow.webp', 'image-slow');
    await vi.advanceTimersByTimeAsync(20_000);
    const resolved = await pending;
    vi.useRealTimers();

    expect(resolved.reason).toBe('stalled');
    expect(resolved.url).toBe('https://s3.example/slow.webp');
    expect(store.files.size).toBe(0);
    expect(infoSpy.mock.calls.map((call) => String(call[0])).join('\n')).toContain('reason=stalled');
  });
});

describe('the runtime budget', () => {
  it('evicts at once when the cap is lowered below current usage', async () => {
    await useCap(128 * MIB);
    downloadOfSize(50 * MIB);
    (await resolveImage('https://s3.example/a.webp', 'image-a')).release();
    downloadOfSize(50 * MIB);
    (await resolveImage('https://s3.example/b.webp', 'image-b')).release();
    expect(getImageCacheStats().entries).toBe(2);

    await configureImageCache({ capBytes: 64 * MIB });

    expect(used()).toBeLessThanOrEqual(64 * MIB);
    expect(getImageCacheStats().capBytes).toBe(64 * MIB);
    expect(getImageCacheStats().entries).toBe(1);
  });

  it('persists the chosen cap and clamps a value outside the platform range on read', async () => {
    await ready();
    await configureImageCache({ capBytes: 40 * MIB });
    expect(localStorage.getItem(CAP_KEY)).toBe(String(40 * MIB));
    expect(getImageCacheStats().capBytes).toBe(40 * MIB);

    // A value from an older build, or a hand-edited one, converges on read.
    localStorage.setItem(CAP_KEY, String(4096 * MIB));
    await restartOn(store);
    expect(getImageCacheStats().capBytes).toBe(NATIVE_CAP_BYTES.max);

    expect(clampImageCacheCap(4096 * MIB, true)).toBe(NATIVE_CAP_BYTES.max);
    expect(clampImageCacheCap(4096 * MIB, false)).toBe(WEB_CAP_BYTES.max);
    expect(clampImageCacheCap(1, true)).toBe(NATIVE_CAP_BYTES.min);
    expect(clampImageCacheCap(1, false)).toBe(WEB_CAP_BYTES.min);
    expect(clampImageCacheCap(Number.NaN, true)).toBe(NATIVE_CAP_BYTES.default);
  });

  it('defaults to 128 MiB natively and 64 MiB in the browser', async () => {
    await ready();
    expect(getImageCacheStats().capBytes).toBe(NATIVE_CAP_BYTES.default);

    const webStore = new FakeStore(false);
    await restartOn(webStore);
    expect(getImageCacheStats().capBytes).toBe(WEB_CAP_BYTES.default);
    expect(getImageCacheStats().persistent).toBe(false);
  });
});

describe('forget', () => {
  it('removes the base entry and its closed variant set from the store', async () => {
    await ready();
    for (const key of ['image-1', 'image-1-thumb', 'image-1-display', 'image-10']) {
      await resolveImage(`https://s3.example/${key}.webp`, key);
    }

    await forgetImage('image-1');

    for (const key of ['image-1', 'image-1-thumb', 'image-1-display']) {
      expect(store.files.has(key)).toBe(false);
      await expect(store.read(key)).resolves.toBeNull();
    }
    // A fixed variant set, never a prefix match: `image-10` is another image.
    expect(store.files.has('image-10')).toBe(true);
    expect((await store.list()).map((entry) => entry.fileName)).not.toContain('image-1-thumb.webp');
  });

  it('forgets several bases in one call', async () => {
    await ready();
    await resolveImage('https://s3.example/a.webp', 'vto-hist-a');
    await resolveImage('https://s3.example/b.webp', 'vto-result-b');

    await forgetImages(['vto-hist-a', 'vto-result-b']);

    expect(store.files.size).toBe(0);
    expect(getImageCacheStats().entries).toBe(0);
  });

  it('forgets one exact key without expanding it', async () => {
    await ready();
    await resolveImage('https://s3.example/a.webp', 'image-2');
    await resolveImage('https://s3.example/b.webp', 'image-2-thumb');

    await forgetImageEntry('image-2');

    expect(store.files.has('image-2')).toBe(false);
    expect(store.files.has('image-2-thumb')).toBe(true);
  });

  it('does not revive a forgotten entry when a download racing it settles', async () => {
    await ready();
    let settle: (() => void) | null = null;
    fetchMock.mockImplementation(() => new Promise((resolve) => {
      settle = () => resolve({ ok: true, arrayBuffer: async () => bufferOf(8) });
    }));

    const racing = resolveImage('https://s3.example/a.webp', 'image-1-thumb');
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await forgetImage('image-1');
    (settle as unknown as () => void)();
    const resolved = await racing;

    expect(resolved.outcome).toBe('fallback');
    expect(store.files.has('image-1-thumb')).toBe(false);
  });

  it('sweeps every outfit look whose generation id is absent', async () => {
    await ready();
    for (const key of ['outfit-look-gen-live', 'outfit-look-gen-live-thumb', 'outfit-look-gen-gone', 'image-1']) {
      await resolveImage(`https://s3.example/${key}.webp`, key);
    }

    await forgetOrphanedOutfitLooks(['gen-live']);

    expect(store.files.has('outfit-look-gen-gone')).toBe(false);
    expect(store.files.has('outfit-look-gen-live')).toBe(true);
    expect(store.files.has('outfit-look-gen-live-thumb')).toBe(true);
    // The sweep is confined to the `outfit-look-` namespace.
    expect(store.files.has('image-1')).toBe(true);
  });

  it('purges every entry and its bytes', async () => {
    await ready();
    await resolveImage('https://s3.example/a.webp', 'image-a');
    await resolveImage('https://s3.example/b.webp', 'image-b');

    await purgeImageCache();

    expect(store.files.size).toBe(0);
    expect(await store.list()).toEqual([]);
    expect(getImageCacheStats().entries).toBe(0);
  });
});

describe('a delete whose outcome is unknown', () => {
  it('keeps the keys fenced, refuses reuse and stops a late download reviving them', async () => {
    await ready();
    await resolveImage('https://s3.example/a.webp', 'vto-hist-image-1');
    expect(store.files.has('vto-hist-image-1')).toBe(true);

    await fenceForgottenImages(['vto-hist-image-1']);

    // The bytes are gone and the key is not reused.
    expect(store.files.has('vto-hist-image-1')).toBe(false);
    const fenced = await resolveImage('https://s3.example/b.webp', 'vto-hist-image-1');
    expect(fenced.outcome).toBe('fallback');
    expect(fenced.reason).toBe('forgotten');
    expect(store.files.has('vto-hist-image-1')).toBe(false);

    // A download that started before the fence settles after it: the writer
    // checks again after the store write and removes what it wrote.
    let settle: (() => void) | null = null;
    fetchMock.mockImplementation(() => new Promise((resolve) => {
      settle = () => resolve({ ok: true, arrayBuffer: async () => bufferOf(8) });
    }));
    const racing = resolveImage('https://s3.example/c.webp', 'vto-result-image-1');
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    await fenceForgottenImages(['vto-result-image-1']);
    (settle as unknown as () => void)();
    const late = await racing;

    expect(late.outcome).toBe('fallback');
    expect(store.files.has('vto-result-image-1')).toBe(false);
  });

  it('retries a cleanup the broken store could not finish, on the next start', async () => {
    await ready();
    await resolveImage('https://s3.example/a.webp', 'vto-base-image-1');

    // The removal fails now, so the file name has to survive in the ledger for
    // the retry rather than being forgotten with the entry.
    store.failRemove = new Error('permission denied');
    await fenceForgottenImages(['vto-base-image-1']);
    expect(store.files.has('vto-base-image-1')).toBe(true);
    expect(localStorage.getItem(LEDGER_KEY)).toContain('vto-base-image-1');

    store.failRemove = null;
    await restartOn(store);

    expect(store.files.has('vto-base-image-1')).toBe(false);
    expect(localStorage.getItem(LEDGER_KEY)).toContain('"pendingForgets":["vto-base-image-1"]');
  });

  it('reconciles only when a successful read says so, and stays fenced otherwise', async () => {
    await ready();
    await resolveImage('https://s3.example/a.webp', 'vto-hist-image-2');
    await fenceForgottenImages(['vto-hist-image-2']);

    const stillFenced = await resolveImage('https://s3.example/b.webp', 'vto-hist-image-2');
    expect(stillFenced.reason).toBe('forgotten');

    await reconcileForgottenImages();
    const afterRead = await resolveImage('https://s3.example/c.webp', 'vto-hist-image-2');

    expect(afterRead.outcome).toBe('network');
    expect(store.files.has('vto-hist-image-2')).toBe(true);
    expect(JSON.parse(localStorage.getItem(LEDGER_KEY) ?? '{}').pendingForgets).toEqual([]);
  });

  /**
   * A proof about one resource is not proof about another: the scoped form
   * lifts only the fences it was given, and leaves the rest of the pending set
   * persisted and enforced.
   */
  it('reconciles only the keys it was given proof for', async () => {
    await ready();
    await resolveImage('https://s3.example/a.webp', 'vto-base-image-a');
    await resolveImage('https://s3.example/b.webp', 'vto-hist-image-b');
    await fenceForgottenImages(['vto-base-image-a', 'vto-hist-image-b']);

    await reconcileForgottenImages(['vto-base-image-a']);

    expect(JSON.parse(localStorage.getItem(LEDGER_KEY) ?? '{}').pendingForgets)
      .toEqual(['vto-hist-image-b']);

    const reconciled = await resolveImage('https://s3.example/c.webp', 'vto-base-image-a');
    expect(reconciled.outcome).toBe('network');
    expect(store.files.has('vto-base-image-a')).toBe(true);

    const stillFenced = await resolveImage('https://s3.example/d.webp', 'vto-hist-image-b');
    expect(stillFenced.reason).toBe('forgotten');
    expect(store.files.has('vto-hist-image-b')).toBe(false);
  });

  /**
   * The trigger is the listener `installLifecycleHooks()` registers on
   * `document` for `visibilitychange` — not the `window.focus` listener beside
   * it, and not the start-up pass inside readiness. Nothing awaits that
   * listener, so the test waits on the effect only it can produce: the file
   * survives the fence's own failed retry and is gone after the event.
   */
  it('retries the pending cleanup when visibilitychange reports the surface visible again', async () => {
    await ready();
    await resolveImage('https://s3.example/a.webp', 'vto-hist-image-3');

    // The removal fails, so the fence's own retry leaves the file and its name
    // in the ledger for the listener's retry to use.
    store.failRemove = new Error('permission denied');
    await fenceForgottenImages(['vto-hist-image-3']);
    store.failRemove = null;

    expect(store.files.has('vto-hist-image-3')).toBe(true);
    // jsdom reports `visible`; a `hidden` surface flushes the ledger instead.
    expect(document.visibilityState).toBe('visible');

    document.dispatchEvent(new Event('visibilitychange'));

    await vi.waitFor(() => expect(store.files.has('vto-hist-image-3')).toBe(false));
  });
});

describe('the ledger', () => {
  it('flushes at most every two seconds, or after 32 touches', async () => {
    await ready();
    await resolveImage('https://s3.example/a.webp', 'image-a');

    vi.useFakeTimers();
    localStorage.removeItem(LEDGER_KEY);

    for (let index = 0; index < 5; index += 1) {
      await resolveImage('https://s3.example/a.webp', 'image-a');
    }
    expect(localStorage.getItem(LEDGER_KEY)).toBeNull();

    await vi.advanceTimersByTimeAsync(2_001);
    await resolveImage('https://s3.example/a.webp', 'image-a');
    expect(localStorage.getItem(LEDGER_KEY)).not.toBeNull();

    // 32 touches flush on their own, without the clock moving.
    localStorage.removeItem(LEDGER_KEY);
    for (let index = 0; index < 31; index += 1) {
      await resolveImage('https://s3.example/a.webp', 'image-a');
    }
    expect(localStorage.getItem(LEDGER_KEY)).toBeNull();
    await resolveImage('https://s3.example/a.webp', 'image-a');
    expect(localStorage.getItem(LEDGER_KEY)).not.toBeNull();
    vi.useRealTimers();
  });

  it('rebuilds from the store listing when the ledger is lost, removing a duplicate', async () => {
    store.files.set('image-a', { fileName: 'image-a.webp', bytes: 10, url: 'mem://image-a.webp' });
    store.files.set('image-b', { fileName: 'image-b.webp', bytes: 20, url: 'mem://image-b.webp' });
    await ready();

    expect(getImageCacheStats().entries).toBe(2);
    expect(getImageCacheStats().usedBytes).toBe(30);

    // Two files for one key: the cache can name only one of them again.
    localStorage.clear();
    const duplicate = new FakeStore();
    duplicate.files.set('image-c', { fileName: 'image-c.webp', bytes: 1, url: 'mem://image-c.webp' });
    duplicate.list = async () => [
      { fileName: 'image-c.webp', bytes: 1, modifiedAt: 1 },
      { fileName: 'image-c.jpg', bytes: 1, modifiedAt: 2 },
    ];
    await restartOn(duplicate);

    expect(duplicate.removeCalls).toContain('image-c.jpg');
    expect(getImageCacheStats().entries).toBe(1);
  });

  it('persists nothing in the browser: the counters are session-scoped', async () => {
    const webStore = new FakeStore(false);
    await restartOn(webStore);
    await resolveImage('https://s3.example/a.webp', 'image-a');

    expect(localStorage.getItem(LEDGER_KEY)).toBeNull();
    expect(getImageCacheStats().persistent).toBe(false);
    expect(getImageCacheStats().misses).toBe(1);
  });
});

describe('one behaviour, two stores', () => {
  /** The same scenario, run against each platform store. */
  async function scenario(platformStore: FakeStore) {
    await restartOn(platformStore);
    await configureImageCache({ capBytes: SMALL_CAP });

    downloadOfSize(10 * MIB);
    const first = await resolveImage('https://s3.example/a.webp', 'image-a');
    const second = await resolveImage('https://s3.example/a.webp', 'image-a');
    downloadOfSize(SMALL_CAP / 2 + 1);
    const tooLarge = await resolveImage('https://s3.example/big.webp', 'image-big');
    downloadOfSize(14 * MIB);
    const third = await resolveImage('https://s3.example/b.webp', 'image-b');
    await forgetImage('image-a');

    return {
      first: first.outcome,
      second: second.outcome,
      tooLarge: tooLarge.outcome,
      tooLargeReason: tooLarge.reason,
      third: third.outcome,
      refused: getImageCacheStats().refusedTooLarge,
      remaining: [...platformStore.files.keys()].sort(),
      fetches: fetchMock.mock.calls.length,
    };
  }

  it('gives the same answers on the native store and the browser store', async () => {
    const native = await scenario(new FakeStore(true));
    fetchMock.mockClear();
    const web = await scenario(new FakeStore(false));

    expect(web).toEqual(native);
    expect(native.second).toBe('cache');
    expect(native.tooLarge).toBe('fallback');
    expect(native.refused).toBe(1);
    expect(native.remaining).toEqual(['image-b']);
  });
});
