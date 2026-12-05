// @vitest-environment jsdom
import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, screen, waitFor, cleanup } from '@testing-library/react';
import CachedImage from './CachedImage';
import { getImageRendition } from '../lib/image-utils';
import { isTauri, convertFileSrc } from '@tauri-apps/api/core';
import { exists, writeFile } from '@tauri-apps/plugin-fs';

// Mock Tauri APIs
vi.mock('@tauri-apps/api/core', () => ({
  isTauri: vi.fn(),
  convertFileSrc: vi.fn((path) => `http://asset.localhost/${path}`),
}));

vi.mock('@tauri-apps/api/path', () => ({
  appDataDir: vi.fn(async () => '/mock/appdata'),
  join: vi.fn(async (...args) => args.join('/')),
}));

vi.mock('@tauri-apps/plugin-fs', () => ({
  exists: vi.fn(),
  mkdir: vi.fn(),
  writeFile: vi.fn(),
}));

describe('CachedImage Component', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.clearAllMocks();
    cleanup();
    globalThis.fetch = vi.fn() as any;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('renders with original src if not running in Tauri', async () => {
    vi.mocked(isTauri).mockReturnValue(false);

    render(<CachedImage src="https://example.com/image.jpg" cacheKey="test-key-1" alt="Test 1" />);

    const img = await screen.findByRole('img');
    expect(img).toHaveAttribute('src', 'https://example.com/image.jpg');
    expect(exists).not.toHaveBeenCalled();
  });

  it('uses locally cached image if it already exists', async () => {
    vi.mocked(isTauri).mockReturnValue(true);
    // Mock that the file exists
    vi.mocked(exists).mockImplementation(async (path) => {
      if (typeof path === 'string' && path.endsWith('test-key-2.jpg')) return true;
      return false;
    });

    render(<CachedImage src="https://example.com/image.jpg" cacheKey="test-key-2" alt="Test 2" />);

    const img = await screen.findByRole('img');
    
    // It should convert the local file path to an asset URL
    expect(convertFileSrc).toHaveBeenCalledWith('/mock/appdata/cache/images/test-key-2.jpg');
    expect(img).toHaveAttribute('src', 'http://asset.localhost//mock/appdata/cache/images/test-key-2.jpg');
    
    // Should not try to download
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('downloads and saves the image if it does not exist locally', async () => {
    vi.mocked(isTauri).mockReturnValue(true);
    
    // Mock file does NOT exist initially, but directory exists check
    vi.mocked(exists).mockImplementation(async (path) => {
      // Return true for directory check to simplify test, false for file
      if (typeof path === 'string' && path.endsWith('cache/images')) return true;
      return false; // File doesn't exist
    });

    // Mock successful fetch
    const mockArrayBuffer = new ArrayBuffer(8);
    vi.mocked(globalThis.fetch).mockResolvedValue({
      ok: true,
      arrayBuffer: async () => mockArrayBuffer,
    } as Response);

    render(<CachedImage src="https://example.com/image.jpg" cacheKey="test-key-3" alt="Test 3" />);

    const img = await waitFor(() => screen.getByRole('img'));

    // Verify it fetched the image
    expect(globalThis.fetch).toHaveBeenCalledWith('https://example.com/image.jpg');
    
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
    vi.mocked(isTauri).mockReturnValue(true);
    vi.mocked(exists).mockResolvedValue(false);

    // Mock failed fetch
    vi.mocked(globalThis.fetch).mockRejectedValue(new Error('Network error'));

    // Suppress console.error for this specific test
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
    vi.mocked(isTauri).mockReturnValue(true);
    // Only the cache directory exists; the derivative's file does not.
    vi.mocked(exists).mockImplementation(async (path) =>
      typeof path === 'string' && path.endsWith('cache/images'));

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
    vi.mocked(isTauri).mockReturnValue(true);
    vi.mocked(exists).mockImplementation(async (path) =>
      typeof path === 'string' && path.endsWith('cache/images'));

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
    vi.mocked(isTauri).mockReturnValue(true);
    // A derivative cache file from an earlier render already exists.
    vi.mocked(exists).mockImplementation(async (path) =>
      typeof path === 'string'
      && (path.endsWith('cache/images') || path.endsWith('image-1-thumb.webp')));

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
    vi.mocked(isTauri).mockReturnValue(true);
    vi.mocked(exists).mockImplementation(async (path) =>
      typeof path === 'string' && path.endsWith('cache/images'));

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
