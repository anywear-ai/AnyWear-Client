// @vitest-environment jsdom
import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, screen, waitFor, cleanup } from '@testing-library/react';

/**
 * The vendor boundary: a real in-memory filesystem behind the `fs` plugin and
 * the two `api` functions the Tauri store uses. Every line of the store and of
 * the cache behaviour runs; only the IPC is replaced.
 */
const fsState = vi.hoisted(() => ({
  files: new Map<string, Uint8Array>(),
  directories: new Set<string>(['/mock/appdata']),
}));

vi.mock('@tauri-apps/api/core', () => ({
  isTauri: vi.fn(),
  convertFileSrc: vi.fn((path: string) => `http://asset.localhost/${path}`),
}));

vi.mock('@tauri-apps/api/path', () => ({
  appDataDir: vi.fn(async () => '/mock/appdata'),
  join: vi.fn(async (...parts: string[]) => parts.join('/')),
}));

vi.mock('@tauri-apps/plugin-fs', () => ({
  exists: vi.fn(async (path: string) => fsState.files.has(path) || fsState.directories.has(path)),
  mkdir: vi.fn(async (path: string) => {
    fsState.directories.add(path);
  }),
  writeFile: vi.fn(async (path: string, bytes: Uint8Array) => {
    fsState.files.set(path, bytes);
  }),
  readDir: vi.fn(async (path: string) =>
    [...fsState.files.keys()]
      .filter((file) => file.startsWith(`${path}/`))
      .map((file) => file.slice(path.length + 1))
      .filter((name) => !name.includes('/'))
      .map((name) => ({ name, isDirectory: false, isFile: true, isSymlink: false }))),
  stat: vi.fn(async (path: string) => ({ size: fsState.files.get(path)?.byteLength ?? 0, mtime: new Date(0) })),
  remove: vi.fn(async (path: string) => {
    fsState.files.delete(path);
  }),
}));

import CachedImage from './CachedImage';
import { getImageRendition } from '../lib/image-utils';
import { isTauri, convertFileSrc } from '@tauri-apps/api/core';
import { exists, writeFile } from '@tauri-apps/plugin-fs';
import { createTauriImageCacheStore } from '../lib/imageCacheStore.tauri';
import { createWebImageCacheStore } from '../lib/imageCacheStore.web';
import { resetImageCacheForTests, resolveImage } from '../lib/imageCache';
import { setImageCacheStoreForTests } from '../lib/imageCacheStore';
import type { ImageCacheStore } from '../lib/imageCacheStore';

const CACHE_DIRECTORY = '/mock/appdata/cache/images';

/** Puts bytes on the fake filesystem, as a previous session would have. */
function seedFile(fileName: string, bytes = new Uint8Array([1, 2, 3, 4])): void {
  fsState.directories.add(CACHE_DIRECTORY);
  fsState.files.set(`${CACHE_DIRECTORY}/${fileName}`, bytes);
}

/** Defines the object URL functions jsdom does not implement. */
function stubObjectUrls(): void {
  let created = 0;
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    writable: true,
    value: () => `blob:cached-${(created += 1)}`,
  });
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    writable: true,
    value: () => {},
  });
}

describe('CachedImage Component', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
    cleanup();
    globalThis.fetch = vi.fn() as unknown as typeof fetch;
    localStorage.clear();
    resetImageCacheForTests();
    fsState.files.clear();
    fsState.directories.clear();
    fsState.directories.add('/mock/appdata');
    stubObjectUrls();
    vi.mocked(isTauri).mockReturnValue(true);
    setImageCacheStoreForTests(createTauriImageCacheStore());
  });

  afterEach(() => {
    resetImageCacheForTests();
    setImageCacheStoreForTests(null);
    globalThis.fetch = originalFetch;
    vi.useRealTimers();
  });

  it('uses locally cached image if it already exists', async () => {
    // A file written by an earlier session; the component never asks the network.
    seedFile('test-key-2.jpg');

    render(<CachedImage src="https://example.com/image.jpg" cacheKey="test-key-2" alt="Test 2" />);

    const img = await screen.findByRole('img');

    // It should convert the local file path to an asset URL
    expect(convertFileSrc).toHaveBeenCalledWith('/mock/appdata/cache/images/test-key-2.jpg');
    expect(img).toHaveAttribute('src', 'http://asset.localhost//mock/appdata/cache/images/test-key-2.jpg');

    // Should not try to download
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('downloads and saves the image if it does not exist locally', async () => {
    // No cache directory yet either: the store creates it before the write.
    // Mock successful fetch
    const mockArrayBuffer = new ArrayBuffer(8);
    vi.mocked(globalThis.fetch).mockResolvedValue({
      ok: true,
      arrayBuffer: async () => mockArrayBuffer,
    } as Response);

    render(<CachedImage src="https://example.com/image.jpg" cacheKey="test-key-3" alt="Test 3" />);

    const img = await waitFor(() => screen.getByRole('img'));

    // Verify it fetched the image, and that the request cannot be answered from
    // the platform's own HTTP cache.
    expect(globalThis.fetch).toHaveBeenCalledWith(
      'https://example.com/image.jpg',
      expect.objectContaining({ cache: 'no-store' }),
    );

    // Verify it wrote the file
    expect(writeFile).toHaveBeenCalledWith(
      '/mock/appdata/cache/images/test-key-3.jpg',
      new Uint8Array(mockArrayBuffer)
    );

    // Verify it set the correct local asset source
    expect(convertFileSrc).toHaveBeenCalledWith('/mock/appdata/cache/images/test-key-3.jpg');
    expect(img).toHaveAttribute('src', 'http://asset.localhost//mock/appdata/cache/images/test-key-3.jpg');
  });

  it('falls back to network src if download fails', async () => {
    // Mock failed fetch
    vi.mocked(globalThis.fetch).mockRejectedValue(new Error('Network error'));

    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    render(<CachedImage src="https://example.com/image.jpg" cacheKey="test-key-4" alt="Test 4" />);

    const img = await waitFor(() => screen.getByRole('img'));

    // Since download failed, it should fallback to the original src
    expect(img).toHaveAttribute('src', 'https://example.com/image.jpg');

    // File shouldn't have been written
    expect(writeFile).not.toHaveBeenCalled();

    consoleSpy.mockRestore();
  });

  it('names a derivative cache file by its rendition key and .webp path', async () => {
    const mockArrayBuffer = new ArrayBuffer(8);
    vi.mocked(globalThis.fetch).mockResolvedValue({
      ok: true,
      arrayBuffer: async () => mockArrayBuffer,
    } as Response);

    const derivativeUrl =
      'https://cdn.example.com/wearable-items/user/reservation-1-thumb.webp?X-Amz-Signature=abc';
    render(<CachedImage src={derivativeUrl} cacheKey="image-1-thumb" alt="Thumb" />);

    const img = await waitFor(() => screen.getByRole('img'));

    // The extension follows the resolved URL's path, not a hard-coded .jpg.
    expect(writeFile).toHaveBeenCalledWith(
      '/mock/appdata/cache/images/image-1-thumb.webp',
      new Uint8Array(mockArrayBuffer),
    );
    expect(convertFileSrc).toHaveBeenCalledWith('/mock/appdata/cache/images/image-1-thumb.webp');
    expect(img).toHaveAttribute('src', 'http://asset.localhost//mock/appdata/cache/images/image-1-thumb.webp');
  });

  it('keeps a derivative cache entry and the original cache entry apart', async () => {
    const buffer = new ArrayBuffer(8);
    vi.mocked(globalThis.fetch).mockResolvedValue({
      ok: true,
      arrayBuffer: async () => buffer,
    } as Response);

    const derivative = render(
      <CachedImage
        src="https://cdn.example.com/wearable-items/user/reservation-1-thumb.webp?X-Amz-Signature=abc"
        cacheKey="image-1-thumb"
        alt="Thumb"
      />,
    );
    await waitFor(() => screen.getByAltText('Thumb'));
    derivative.unmount();

    render(
      <CachedImage
        src="https://cdn.example.com/wearable-items/user/reservation-1.jpg?X-Amz-Signature=def"
        cacheKey="image-1"
        alt="Original"
      />,
    );
    await waitFor(() => screen.getByAltText('Original'));

    // Two cache files, two keys: neither render can serve or overwrite the other.
    expect(writeFile).toHaveBeenNthCalledWith(
      1,
      '/mock/appdata/cache/images/image-1-thumb.webp',
      new Uint8Array(buffer),
    );
    expect(writeFile).toHaveBeenNthCalledWith(
      2,
      '/mock/appdata/cache/images/image-1.jpg',
      new Uint8Array(buffer),
    );
    expect(convertFileSrc).toHaveBeenCalledWith('/mock/appdata/cache/images/image-1-thumb.webp');
    expect(convertFileSrc).toHaveBeenCalledWith('/mock/appdata/cache/images/image-1.jpg');
  });

  it('paints an absent derivative as the original under the original cache key', async () => {
    // A derivative cache file from an earlier render already exists.
    seedFile('image-1-thumb.webp');

    const buffer = new ArrayBuffer(8);
    vi.mocked(globalThis.fetch).mockResolvedValue({
      ok: true,
      arrayBuffer: async () => buffer,
    } as Response);

    // What a call site renders when `urls.thumb` is absent: the retained url and
    // the original's cache key, never the derivative's.
    render(
      <CachedImage
        src="https://cdn.example.com/wearable-items/user/reservation-1.jpg?X-Amz-Signature=def"
        cacheKey="image-1"
        alt="Original"
      />,
    );

    const img = await waitFor(() => screen.getByRole('img'));

    expect(globalThis.fetch).toHaveBeenCalledWith(
      'https://cdn.example.com/wearable-items/user/reservation-1.jpg?X-Amz-Signature=def',
      expect.objectContaining({ cache: 'no-store' }),
    );
    expect(writeFile).toHaveBeenCalledWith(
      '/mock/appdata/cache/images/image-1.jpg',
      new Uint8Array(buffer),
    );
    expect(img).toHaveAttribute('src', 'http://asset.localhost//mock/appdata/cache/images/image-1.jpg');
    // The fallback neither reads nor writes the derivative's cache entry.
    expect(convertFileSrc).not.toHaveBeenCalledWith('/mock/appdata/cache/images/image-1-thumb.webp');
    expect(writeFile).not.toHaveBeenCalledWith(
      '/mock/appdata/cache/images/image-1-thumb.webp',
      expect.anything(),
    );
  });

  it('takes the cache key from the source actually resolved, not the requested rendition', async () => {
    const buffer = new ArrayBuffer(8);
    vi.mocked(globalThis.fetch).mockResolvedValue({
      ok: true,
      arrayBuffer: async () => buffer,
    } as Response);

    const original = {
      url: 'https://cdn.example.com/wearable-items/user/reservation-1.jpg?X-Amz-Signature=def',
      urls: { original: 'https://cdn.example.com/wearable-items/user/reservation-1.jpg?X-Amz-Signature=def' },
    };

    // The requested rendition is thumb, but no thumb was produced: the resolved
    // source is the original, so the cache key stays the original's. A key derived
    // from the requested size would write `image-1-thumb.jpg` and let the fallback
    // occupy the derivative's namespace.
    const fallback = getImageRendition(original, 'image-1', 'thumb');
    expect(fallback).toEqual({ src: original.url, cacheKey: 'image-1' });
    const fallbackRender = render(
      <CachedImage src={fallback!.src} cacheKey={fallback!.cacheKey} alt="Fallback" />,
    );
    await waitFor(() => screen.getByAltText('Fallback'));
    expect(writeFile).toHaveBeenCalledWith(
      '/mock/appdata/cache/images/image-1.jpg',
      new Uint8Array(buffer),
    );
    expect(vi.mocked(writeFile).mock.calls.map(([path]) => path))
      .not.toContain('/mock/appdata/cache/images/image-1-thumb.jpg');
    fallbackRender.unmount();

    // The same requested rendition, now produced: the source is the derivative,
    // so the key gains the rendition and the file is a `.webp`.
    const thumb = 'https://cdn.example.com/wearable-items/user/reservation-1-thumb.webp?X-Amz-Signature=abc';
    const derivative = getImageRendition(
      { ...original, urls: { original: original.url, thumb } },
      'image-1',
      'thumb',
    );
    expect(derivative).toEqual({ src: thumb, cacheKey: 'image-1-thumb' });
    render(<CachedImage src={derivative!.src} cacheKey={derivative!.cacheKey} alt="Thumb" />);
    await waitFor(() => screen.getByAltText('Thumb'));
    expect(writeFile).toHaveBeenLastCalledWith(
      '/mock/appdata/cache/images/image-1-thumb.webp',
      new Uint8Array(buffer),
    );
    expect(screen.getByAltText('Thumb')).toHaveAttribute(
      'src',
      'http://asset.localhost//mock/appdata/cache/images/image-1-thumb.webp',
    );
  });
});

describe('CachedImage in the browser build', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
    cleanup();
    globalThis.fetch = vi.fn() as unknown as typeof fetch;
    localStorage.clear();
    resetImageCacheForTests();
    stubObjectUrls();
    vi.mocked(isTauri).mockReturnValue(false);
    setImageCacheStoreForTests(createWebImageCacheStore());
  });

  afterEach(() => {
    resetImageCacheForTests();
    setImageCacheStoreForTests(null);
    globalThis.fetch = originalFetch;
  });

  it('paints a web hit from the session store as a blob URL without a single fetch', async () => {
    // The first appearance already fetched and stored the bytes.
    vi.mocked(globalThis.fetch).mockResolvedValue({
      ok: true,
      arrayBuffer: async () => new ArrayBuffer(8),
    } as Response);
    await resolveImage('https://example.com/image.jpg', 'web-key-1');
    vi.mocked(globalThis.fetch).mockClear();

    render(<CachedImage src="https://example.com/image.jpg" cacheKey="web-key-1" alt="Web hit" />);

    const img = await screen.findByRole('img');
    expect(img).toHaveAttribute('src', expect.stringMatching(/^blob:/));
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('fetches a web miss exactly once and paints the stored blob', async () => {
    vi.mocked(globalThis.fetch).mockResolvedValue({
      ok: true,
      arrayBuffer: async () => new ArrayBuffer(8),
    } as Response);

    render(<CachedImage src="https://example.com/image.jpg" cacheKey="web-key-2" alt="Web miss" />);

    const img = await screen.findByRole('img');
    expect(img).toHaveAttribute('src', expect.stringMatching(/^blob:/));
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    expect(globalThis.fetch).toHaveBeenCalledWith(
      'https://example.com/image.jpg',
      expect.objectContaining({ cache: 'no-store' }),
    );
  });

  it('passes the source through when the store is unavailable, without touching the filesystem', async () => {
    const unavailable: ImageCacheStore = {
      persistent: false,
      read: async () => { throw new Error('quota exceeded'); },
      write: async () => { throw new Error('quota exceeded'); },
      remove: async () => {},
      list: async () => { throw new Error('quota exceeded'); },
    };
    resetImageCacheForTests();
    setImageCacheStoreForTests(unavailable);

    render(<CachedImage src="https://example.com/image.jpg" cacheKey="web-key-3" alt="Web fallback" />);

    const img = await screen.findByRole('img');
    expect(img).toHaveAttribute('src', 'https://example.com/image.jpg');
    // The browser store is the only store in play: no IPC call is made.
    expect(exists).not.toHaveBeenCalled();
    expect(writeFile).not.toHaveBeenCalled();
    expect(convertFileSrc).not.toHaveBeenCalled();
  });
});
