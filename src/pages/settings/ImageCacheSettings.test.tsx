// @vitest-environment jsdom
import { vi, describe, it, expect, beforeEach } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ImageCacheStats } from '../../lib/imageCache';

const MIB = 1024 * 1024;
const CAP_KEY = 'anywear.imageCache.capBytes';

/** The read-out one test wants; the module's own numbers are covered elsewhere. */
const mocks = vi.hoisted(() => ({
  stats: null as unknown as import('../../lib/imageCache').ImageCacheStats,
  purge: vi.fn(async () => {}),
}));

// Only the read-out is replaced: the cap control runs the real
// `configureImageCache`, so its write to `localStorage` is the shipped one.
vi.mock('../../lib/imageCache', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/imageCache')>();
  return {
    ...actual,
    getImageCacheStats: () => mocks.stats,
    imageCacheReady: async () => {},
    purgeImageCache: mocks.purge,
  };
});

import ImageCacheSettings from './ImageCacheSettings';

function nativeStats(overrides: Partial<ImageCacheStats> = {}): ImageCacheStats {
  return {
    hits: 12,
    misses: 5,
    fallbacks: 2,
    refusedTooLarge: 3,
    entries: 7,
    usedBytes: 40 * MIB,
    capBytes: 64 * MIB,
    minCapBytes: 32 * MIB,
    maxCapBytes: 512 * MIB,
    persistent: true,
    ...overrides,
  };
}

beforeEach(() => {
  cleanup();
  localStorage.clear();
  mocks.purge.mockClear();
  mocks.stats = nativeStats();
});

describe('the Settings image-cache read-out', () => {
  it('shows every counter, the entry count, the usage and the cap', async () => {
    render(<ImageCacheSettings />);

    expect(await screen.findByTestId('image-cache-hits')).toHaveTextContent('12');
    expect(screen.getByTestId('image-cache-misses')).toHaveTextContent('5');
    expect(screen.getByTestId('image-cache-fallbacks')).toHaveTextContent('2');
    expect(screen.getByTestId('image-cache-refused')).toHaveTextContent('3');
    expect(screen.getByTestId('image-cache-usage')).toHaveTextContent('7 images stored · 40 MiB of 64 MiB used');
    expect(screen.getByTestId('image-cache-scope')).toHaveTextContent('Counters are kept on this device');
    expect(screen.getByRole('heading', { name: 'Image cache' })).toBeInTheDocument();
  });

  it('states a session-scoped read-out as session-scoped and offers only the web caps', async () => {
    mocks.stats = nativeStats({ persistent: false, capBytes: 64 * MIB, minCapBytes: 32 * MIB, maxCapBytes: 128 * MIB, entries: 1 });
    render(<ImageCacheSettings />);

    expect(await screen.findByTestId('image-cache-scope')).toHaveTextContent(
      'Counters and cached images last for this page session only',
    );
    const select = screen.getByLabelText('Size limit');
    fireEvent.click(select);
    expect(screen.getAllByRole('option').map((option) => option.textContent)).toEqual([
      '32 MiB',
      '64 MiB',
      '128 MiB',
    ]);
    fireEvent.keyDown(document.activeElement ?? select, { key: 'Escape' });
    expect(screen.getByTestId('image-cache-usage')).toHaveTextContent('1 image stored');
  });

  it('writes a chosen cap to the persisted setting', async () => {
    render(<ImageCacheSettings />);
    const select = await screen.findByLabelText('Size limit');

    fireEvent.click(select);
    const option = screen.getByRole('option', { name: '128 MiB' });
    fireEvent.pointerDown(option);
    fireEvent.mouseUp(option);
    fireEvent.click(option);

    await waitFor(() => expect(localStorage.getItem(CAP_KEY)).toBe(String(128 * MIB)));
  });

  it('clears the cache from its one control', async () => {
    render(<ImageCacheSettings />);

    fireEvent.click(await screen.findByRole('button', { name: 'Clear cached images' }));

    await waitFor(() => expect(mocks.purge).toHaveBeenCalledTimes(1));
  });
});
