// @vitest-environment jsdom
import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';

vi.mock('../api/endpoints/vto/vto', () => ({
  useGetVtoGenerations: vi.fn(),
  useDeleteVtoGenerationsGenerationId: vi.fn(),
}));

vi.mock('./useVtoRating', () => ({ default: vi.fn() }));

import { useGetVtoGenerations, useDeleteVtoGenerationsGenerationId } from '../api/endpoints/vto/vto';
import useVtoRating from './useVtoRating';
import useVtoHistory from './useVtoHistory';
import { resetImageCacheForTests } from '../lib/imageCache';
import { setImageCacheStoreForTests } from '../lib/imageCacheStore';
import { createWebImageCacheStore } from '../lib/imageCacheStore.web';
import { seedCachedImage, stubObjectUrls } from '../lib/imageCacheTestSupport';
import type { ImageCacheStore } from '../lib/imageCacheStore';

const mutateAsync = vi.fn<(variables: { generationId: string }) => Promise<unknown>>();
const refetch = vi.fn();
/** The session cache the delete cleanup removes entries from. */
let cacheStore: ImageCacheStore;

/** An Axios rejection: the status and the body live on `error.response`. */
function rejection(status: number, data?: unknown) {
  return { isAxiosError: true, response: { status, data } };
}

/** The generation delete's `502 OBJECT_DELETION_INCOMPLETE` body. */
function incompleteBody(details: unknown) {
  return {
    error: 'OBJECT_DELETION_INCOMPLETE',
    message: 'The resource was deleted, but stored objects could not be proven deleted',
    details,
  };
}

describe('useVtoHistory generation delete', () => {
  beforeEach(() => {
    mutateAsync.mockReset();
    refetch.mockReset();
    vi.mocked(useGetVtoGenerations).mockReturnValue({
      data: undefined,
      isLoading: false,
      refetch,
    } as unknown as ReturnType<typeof useGetVtoGenerations>);
    vi.mocked(useDeleteVtoGenerationsGenerationId).mockReturnValue({
      mutateAsync,
    } as unknown as ReturnType<typeof useDeleteVtoGenerationsGenerationId>);
    vi.mocked(useVtoRating).mockReturnValue({
      save: vi.fn(),
      failures: {},
      echoResetTokens: {},
    });
    stubObjectUrls();
    resetImageCacheForTests();
    cacheStore = createWebImageCacheStore();
    setImageCacheStoreForTests(cacheStore);
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('reports and closes a retained-key 502 as committed-with-cleanup-debt', async () => {
    mutateAsync.mockRejectedValueOnce(
      rejection(502, incompleteBody({ manifest_id: '5f0c', retained_key_count: 3 })),
    );
    const { result } = renderHook(() => useVtoHistory());

    let outcome: Awaited<ReturnType<typeof result.current.deleteGeneration>> | undefined;
    await act(async () => {
      outcome = await result.current.deleteGeneration('gen-1');
    });
    expect(mutateAsync).toHaveBeenCalledWith({ generationId: 'gen-1' });
    expect(outcome).toEqual({ kind: 'cleanup-pending', retainedKeyCount: 3 });
    expect(result.current.deleteRetainedKeyCount).toBe(3);
    expect(result.current.deleteStates['gen-1']).toEqual({ phase: 'cleanup-pending', error: null });
    // The rows are committed as deleted, so the stale row leaves with the read.
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('tracks per-ID pending and settlement and clears the retained count for a new attempt', async () => {
    let rejectFirst!: (error: unknown) => void;
    const first = new Promise<unknown>((_resolve, reject) => { rejectFirst = reject; });
    mutateAsync.mockReturnValueOnce(first).mockResolvedValueOnce(undefined);
    const { result } = renderHook(() => useVtoHistory());

    let firstOutcome: Promise<unknown>;
    act(() => {
      firstOutcome = result.current.deleteGeneration('gen-1');
    });
    expect(result.current.deleteStates['gen-1']?.phase).toBe('deleting');
    await act(async () => {
      rejectFirst(rejection(502, incompleteBody({ manifest_id: '5f0c', retained_key_count: 2 })));
      await firstOutcome!;
    });
    expect(result.current.deleteStates['gen-1']).toEqual({ phase: 'cleanup-pending', error: null });
    expect(result.current.deleteRetainedKeyCount).toBe(2);

    await act(async () => {
      await result.current.deleteGeneration('gen-2');
    });
    expect(result.current.deleteRetainedKeyCount).toBeNull();
    expect(result.current.deleteStates['gen-2']).toEqual({ phase: 'deleted', error: null });
  });

  it('keeps a transport failure as an unknown outcome, fences the cache, and reconciles', async () => {
    mutateAsync.mockRejectedValueOnce(new Error('Network Error'));
    const { result } = renderHook(() => useVtoHistory());

    let outcome: Awaited<ReturnType<typeof result.current.deleteGeneration>> | undefined;
    await act(async () => {
      outcome = await result.current.deleteGeneration('gen-1');
    });
    expect(outcome?.kind).toBe('unknown');
    expect(result.current.deleteRetainedKeyCount).toBeNull();
    expect(result.current.deleteStates['gen-1']?.phase).toBe('unknown');
    expect(result.current.deleteStates['gen-1']?.error).toMatch(/could not confirm/i);
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it.each<[string, unknown]>([
    [
      'a 502 whose body carries no count',
      rejection(502, incompleteBody({ manifest_id: '5f0c' })),
    ],
    [
      'a 502 whose body still carries the outfit-shaped key list',
      rejection(502, incompleteBody({
        manifest_id: '5f0c',
        retained_object_keys: ['outfit-generations/u/o/g/execution-1.png'],
      })),
    ],
    [
      'a 502 with a zero count',
      rejection(502, incompleteBody({ manifest_id: '5f0c', retained_key_count: 0 })),
    ],
    [
      'a non-502 carrying the incomplete-delete body',
      rejection(500, incompleteBody({ manifest_id: '5f0c', retained_key_count: 3 })),
    ],
    ['a 409 refusal', rejection(409, { error: 'CONFLICT', message: 'No longer deletable' })],
  ])('keeps an ordinary refusal in place with a retryable error for %s', async (_label, error) => {
    mutateAsync.mockRejectedValueOnce(error);
    const { result } = renderHook(() => useVtoHistory());

    let outcome: Awaited<ReturnType<typeof result.current.deleteGeneration>> | undefined;
    await act(async () => {
      outcome = await result.current.deleteGeneration('gen-1');
    });
    expect(outcome?.kind).toBe('refused');
    expect(result.current.deleteRetainedKeyCount).toBeNull();
    expect(result.current.deleteStates['gen-1']?.phase).toBe('refused');
    expect(result.current.deleteStates['gen-1']?.error).toBeTruthy();
    expect(refetch).not.toHaveBeenCalled();
  });

  it('treats a 404 as already deleted and still re-reads after a 204 success', async () => {
    mutateAsync
      .mockRejectedValueOnce(rejection(404, { error: 'NOT_FOUND' }))
      .mockResolvedValueOnce(undefined);
    const { result } = renderHook(() => useVtoHistory());

    await act(async () => {
      expect(await result.current.deleteGeneration('gen-1')).toEqual({ kind: 'deleted' });
    });
    await act(async () => {
      expect(await result.current.deleteGeneration('gen-2')).toEqual({ kind: 'deleted' });
    });
    expect(result.current.deleteRetainedKeyCount).toBeNull();
    expect(result.current.deleteStates['gen-1']?.phase).toBe('deleted');
    expect(result.current.deleteStates['gen-2']?.phase).toBe('deleted');
    expect(refetch).toHaveBeenCalledTimes(2);
  });

  it('returns the same in-flight promise for a duplicate delete of one id', async () => {
    let resolve!: () => void;
    const pending = new Promise<void>((done) => { resolve = done; });
    mutateAsync.mockReturnValueOnce(pending);
    const { result } = renderHook(() => useVtoHistory());

    let first!: Promise<unknown>;
    let second!: Promise<unknown>;
    act(() => {
      first = result.current.deleteGeneration('gen-1');
      second = result.current.deleteGeneration('gen-1');
    });
    expect(mutateAsync).toHaveBeenCalledTimes(1);
    await act(async () => {
      resolve();
      await Promise.all([first, second]);
    });
    expect(result.current.deleteStates['gen-1']?.phase).toBe('deleted');
  });

  /**
   * Issue 366 - a deleted generation takes its history, result and outfit-look
   * entries with it, including the generation-id alias the result area and the
   * outfit card paint. The row's `imageId` comes from the page the hook holds,
   * because the delete response names no image.
   */
  it('removes every cache entry the deleted generation owns', async () => {
    vi.mocked(useGetVtoGenerations).mockReturnValue({
      data: {
        generations: [{
          id: 'gen-1',
          createdAt: '2026-06-01T00:00:00.000Z',
          status: 'Complete',
          imageId: 'image-9',
          url: 'https://s3.example/result.png?X-Amz-Signature=a',
          urls: { original: 'https://s3.example/result.png?X-Amz-Signature=a' },
          rating: null,
          promptUsed: null,
          items: [],
        }],
        total: 1,
        nextPage: null,
      },
      isLoading: false,
      refetch,
    } as unknown as ReturnType<typeof useGetVtoGenerations>);
    for (const key of ['vto-hist-image-9', 'vto-result-image-9', 'outfit-look-gen-1', 'vto-result-gen-1']) {
      await seedCachedImage(key);
    }
    mutateAsync.mockResolvedValueOnce(undefined);

    const { result } = renderHook(() => useVtoHistory());
    await act(async () => {
      await result.current.deleteGeneration('gen-1');
    });

    await waitFor(async () => expect(await cacheStore.read('vto-hist-image-9')).toBeNull());
    expect(await cacheStore.read('vto-result-image-9')).toBeNull();
    expect(await cacheStore.read('outfit-look-gen-1')).toBeNull();
    expect(await cacheStore.read('vto-result-gen-1')).toBeNull();
  });

  it('forgets nothing for an image id the row does not carry', async () => {
    vi.mocked(useGetVtoGenerations).mockReturnValue({
      data: {
        generations: [{
          id: 'gen-1',
          createdAt: '2026-06-01T00:00:00.000Z',
          status: 'Failed',
          imageId: null,
          url: null,
          urls: null,
          rating: null,
          promptUsed: null,
          items: [],
        }],
        total: 1,
        nextPage: null,
      },
      isLoading: false,
      refetch,
    } as unknown as ReturnType<typeof useGetVtoGenerations>);
    await seedCachedImage('outfit-look-gen-1');
    mutateAsync.mockResolvedValueOnce(undefined);

    const { result } = renderHook(() => useVtoHistory());
    await act(async () => {
      await result.current.deleteGeneration('gen-1');
    });

    await waitFor(async () => expect(await cacheStore.read('outfit-look-gen-1')).toBeNull());
    // No `vto-hist-null` key is ever built or removed.
    expect(await cacheStore.read('vto-hist-null')).toBeNull();
  });
});
