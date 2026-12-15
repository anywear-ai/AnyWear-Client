import type { PropsWithChildren } from 'react';
import { act, cleanup, renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const patchRating = vi.hoisted(() => vi.fn());

// Keep the real query-key helpers: the hook uses them to name the status read
// and the history-list pages it acknowledges into.
vi.mock('../api/endpoints/vto/vto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/endpoints/vto/vto')>();
  return {
    ...actual,
    usePatchVtoGenerationsGenerationIdRating: () => ({ mutateAsync: patchRating }),
  };
});

import useVtoRating from './useVtoRating';
import {
  getGetVtoGenerationsGenerationIdQueryKey,
  getGetVtoGenerationsQueryKey,
} from '../api/endpoints/vto/vto';
import type { GetVtoGenerations200 } from '../api/model/getVtoGenerations200';
import type { GetVtoGenerations200GenerationsItem } from '../api/model/getVtoGenerations200GenerationsItem';
import type { VtoStatusResponse } from '../api/model/vtoStatusResponse';

const SAVE_FAILURE = "Couldn't save your rating. Choose a star to try again.";
const NOT_FOUND_FAILURE = 'This try-on no longer exists, so your rating was not saved.';

function status(overrides: Partial<VtoStatusResponse> = {}): VtoStatusResponse {
  return {
    generation_id: 'generation-1',
    status: 'Complete',
    state_version: 3,
    imageId: 'image-1',
    url: 'https://example.com/result.jpg',
    urls: null,
    created_at: '2026-11-07T00:00:00.000Z',
    rating: null,
    ...overrides,
  };
}

function historyItem(id: string, rating: number | null): GetVtoGenerations200GenerationsItem {
  return {
    id,
    createdAt: '2026-11-07T00:00:00.000Z',
    status: 'Complete',
    imageId: `image-${id}`,
    url: `https://example.com/${id}.jpg`,
    urls: null,
    rating,
    promptUsed: null,
    advancedSettings: null,
    items: [],
  };
}

/** A history-list page carrying every page field plus an extra field to preserve. */
function historyPage(
  generations: GetVtoGenerations200GenerationsItem[],
  overrides: Partial<GetVtoGenerations200 & { cursor: string }> = {},
): GetVtoGenerations200 & { cursor: string } {
  return {
    generations,
    total: 12,
    page: 1,
    limit: 12,
    nextPage: null,
    cursor: 'history-page-cursor',
    ...overrides,
  };
}

function setup() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: PropsWithChildren) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return { queryClient, ...renderHook(() => useVtoRating(), { wrapper }) };
}

async function settle() {
  await act(async () => {
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  });
}

async function saveAndSettle(
  save: (generationId: string | null, rating: number) => void,
  generationId: string | null,
  rating: number,
) {
  act(() => {
    save(generationId, rating);
  });
  await settle();
}

describe('useVtoRating', () => {
  beforeEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('writes the acknowledged rating into a mounted status read and invalidates both reads', async () => {
    const { queryClient, result } = setup();
    const statusKey = getGetVtoGenerationsGenerationIdQueryKey('generation-1');
    queryClient.setQueryData(statusKey, status({ rating: null }));
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    patchRating.mockResolvedValueOnce(undefined);

    await saveAndSettle(result.current.save, 'generation-1', 4);

    expect(patchRating).toHaveBeenCalledWith({ generationId: 'generation-1', data: { rating: 4 } });
    expect(queryClient.getQueryData(statusKey)).toEqual(status({ rating: 4 }));
    expect(result.current.echoResetTokens['generation-1']).toBe(1);
    expect(result.current.failures).toEqual({});
    expect(invalidate).toHaveBeenCalledWith({ queryKey: statusKey });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['/vto/generations'] });
  });

  it('presents nothing as stored until the rating write settles', async () => {
    const { queryClient, result } = setup();
    const statusKey = getGetVtoGenerationsGenerationIdQueryKey('generation-1');
    const listKey = getGetVtoGenerationsQueryKey({ page: 1, limit: 12 });
    const listBefore = historyPage(
      [historyItem('generation-1', 1), historyItem('generation-2', 2)],
      { total: 9, page: 1, limit: 12, nextPage: 2, cursor: 'before-settlement' },
    );
    queryClient.setQueryData(statusKey, status({ rating: 1 }));
    queryClient.setQueryData(listKey, listBefore);
    let resolveWrite!: () => void;
    patchRating.mockImplementationOnce(
      () => new Promise<void>((resolve) => { resolveWrite = resolve; }),
    );

    act(() => {
      result.current.save('generation-1', 4);
    });

    // While the write is in flight, nothing the surface reads has moved: neither
    // the status cache nor the history-list page is written before the await.
    expect(patchRating).toHaveBeenCalledTimes(1);
    expect(patchRating).toHaveBeenCalledWith({ generationId: 'generation-1', data: { rating: 4 } });
    expect(queryClient.getQueryData(statusKey)).toEqual(status({ rating: 1 }));
    expect(queryClient.getQueryData(listKey)).toEqual(listBefore);
    expect(result.current.echoResetTokens['generation-1']).toBeUndefined();
    expect(result.current.failures).toEqual({});

    await act(async () => {
      resolveWrite();
      await new Promise((resolve) => {
        setTimeout(resolve, 0);
      });
    });

    expect(queryClient.getQueryData(statusKey)).toEqual(status({ rating: 4 }));
    expect(queryClient.getQueryData(listKey)).toEqual(
      historyPage(
        [historyItem('generation-1', 4), historyItem('generation-2', 2)],
        { total: 9, page: 1, limit: 12, nextPage: 2, cursor: 'before-settlement' },
      ),
    );
    expect(result.current.echoResetTokens['generation-1']).toBe(1);
  });

  it('writes the acknowledged rating into every cached history-list page containing the generation', async () => {
    const { queryClient, result } = setup();
    const statusKey = getGetVtoGenerationsGenerationIdQueryKey('generation-1');
    const otherStatusKey = getGetVtoGenerationsGenerationIdQueryKey('generation-2');
    const firstKey = getGetVtoGenerationsQueryKey({ page: 1, limit: 12 });
    const secondKey = getGetVtoGenerationsQueryKey({ page: 2, limit: 12, status: 'Complete' });
    const missingKey = getGetVtoGenerationsQueryKey({ page: 3, limit: 12 });
    const statusShapedKey = ['/vto/generations', { page: 99, limit: 12 }];
    const unrelatedKey = ['/vto/generations', { note: 'not-a-page' }];

    const firstBefore = historyPage(
      [historyItem('generation-2', 4), historyItem('generation-1', null), historyItem('generation-3', 5)],
      { total: 31, page: 1, limit: 12, nextPage: 2, cursor: 'first-page-cursor' },
    );
    const secondBefore = historyPage(
      [historyItem('generation-1', 0), historyItem('generation-4', 2)],
      { total: 7, page: 2, limit: 6, nextPage: null, cursor: 'second-page-cursor' },
    );
    const missingBefore = historyPage(
      [historyItem('generation-5', 3)],
      { total: 3, page: 3, limit: 12, nextPage: null, cursor: 'missing-page-cursor' },
    );
    const otherStatusBefore = status({ generation_id: 'generation-2', rating: 1 });
    const statusShapedBefore = status({ generation_id: 'generation-1', rating: 1 });
    const unrelatedBefore = { generations: 'not an array', note: 'leave me alone' };

    queryClient.setQueryData(firstKey, firstBefore);
    queryClient.setQueryData(secondKey, secondBefore);
    queryClient.setQueryData(missingKey, missingBefore);
    queryClient.setQueryData(otherStatusKey, otherStatusBefore);
    queryClient.setQueryData(statusShapedKey, statusShapedBefore);
    queryClient.setQueryData(unrelatedKey, unrelatedBefore);
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    patchRating.mockResolvedValueOnce(undefined);

    await saveAndSettle(result.current.save, 'generation-1', 4);

    // Both pages containing the generation are acknowledged, each keeping its
    // own params-derived metadata and its other rows.
    expect(queryClient.getQueryData(firstKey)).toEqual(
      historyPage(
        [historyItem('generation-2', 4), historyItem('generation-1', 4), historyItem('generation-3', 5)],
        { total: 31, page: 1, limit: 12, nextPage: 2, cursor: 'first-page-cursor' },
      ),
    );
    expect(queryClient.getQueryData(secondKey)).toEqual(
      historyPage(
        [historyItem('generation-1', 4), historyItem('generation-4', 2)],
        { total: 7, page: 2, limit: 6, nextPage: null, cursor: 'second-page-cursor' },
      ),
    );
    const firstAfter = queryClient.getQueryData<typeof firstBefore>(firstKey);
    expect(firstAfter?.generations[0]).toEqual(historyItem('generation-2', 4));
    expect(firstAfter?.generations[2]).toEqual(historyItem('generation-3', 5));
    expect(firstAfter?.total).toBe(31);
    expect(firstAfter?.page).toBe(1);
    expect(firstAfter?.limit).toBe(12);
    expect(firstAfter?.nextPage).toBe(2);
    expect(firstAfter?.cursor).toBe('first-page-cursor');
    const secondAfter = queryClient.getQueryData<typeof secondBefore>(secondKey);
    expect(secondAfter?.generations[1]).toEqual(historyItem('generation-4', 2));
    expect(secondAfter?.total).toBe(7);
    expect(secondAfter?.page).toBe(2);
    expect(secondAfter?.limit).toBe(6);
    expect(secondAfter?.nextPage).toBeNull();
    expect(secondAfter?.cursor).toBe('second-page-cursor');

    // A list page without the generation and every non-list entry are untouched.
    expect(queryClient.getQueryData(missingKey)).toEqual(missingBefore);
    expect(queryClient.getQueryData(otherStatusKey)).toEqual(otherStatusBefore);
    expect(queryClient.getQueryData(statusShapedKey)).toEqual(statusShapedBefore);
    expect(queryClient.getQueryData(unrelatedKey)).toEqual(unrelatedBefore);
    // No status read for this generation was mounted, so none is invented.
    expect(queryClient.getQueryData(statusKey)).toBeUndefined();

    expect(result.current.echoResetTokens['generation-1']).toBe(1);
    expect(result.current.failures).toEqual({});
    expect(invalidate).toHaveBeenCalledWith({ queryKey: statusKey });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['/vto/generations'] });
  });

  it('writes the acknowledged rating into both a mounted status read and a matching history-list page', async () => {
    const { queryClient, result } = setup();
    const statusKey = getGetVtoGenerationsGenerationIdQueryKey('generation-1');
    const listKey = getGetVtoGenerationsQueryKey({ page: 1, limit: 12 });
    const statusBefore = status({ rating: 1 });
    const listBefore = historyPage(
      [historyItem('generation-1', 1), historyItem('generation-2', 3)],
      { total: 22, page: 1, limit: 12, nextPage: 2, cursor: 'keep-both-metadata' },
    );
    queryClient.setQueryData(statusKey, statusBefore);
    queryClient.setQueryData(listKey, listBefore);
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    patchRating.mockResolvedValueOnce(undefined);

    await saveAndSettle(result.current.save, 'generation-1', 4);

    expect(queryClient.getQueryData(statusKey)).toEqual(status({ rating: 4 }));
    expect(queryClient.getQueryData(listKey)).toEqual(
      historyPage(
        [historyItem('generation-1', 4), historyItem('generation-2', 3)],
        { total: 22, page: 1, limit: 12, nextPage: 2, cursor: 'keep-both-metadata' },
      ),
    );
    expect(result.current.echoResetTokens['generation-1']).toBe(1);
    expect(result.current.failures).toEqual({});
    expect(invalidate).toHaveBeenCalledWith({ queryKey: statusKey });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['/vto/generations'] });
  });

  it('lets only the latest attempt settle, so an earlier response writes nothing', async () => {
    const { queryClient, result } = setup();
    const statusKey = getGetVtoGenerationsGenerationIdQueryKey('generation-1');
    const listKey = getGetVtoGenerationsQueryKey({ page: 1, limit: 12 });
    const listBefore = historyPage(
      [historyItem('generation-1', null), historyItem('generation-2', 2)],
      { total: 18, page: 1, limit: 12, nextPage: 2, cursor: 'latest-attempt' },
    );
    queryClient.setQueryData(statusKey, status({ rating: null }));
    queryClient.setQueryData(listKey, listBefore);
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');

    let resolveFirst!: () => void;
    let resolveSecond!: () => void;
    patchRating
      .mockImplementationOnce(() => new Promise<void>((resolve) => { resolveFirst = resolve; }))
      .mockImplementationOnce(() => new Promise<void>((resolve) => { resolveSecond = resolve; }));

    act(() => {
      result.current.save('generation-1', 2);
    });
    act(() => {
      result.current.save('generation-1', 5);
    });
    expect(patchRating).toHaveBeenCalledTimes(2);

    // The newer attempt settles first: both the status cache and the history
    // list page acknowledge its value, and both invalidations are dispatched.
    await act(async () => {
      resolveSecond();
      await new Promise((resolve) => {
        setTimeout(resolve, 0);
      });
    });
    expect(queryClient.getQueryData(statusKey)).toEqual(status({ rating: 5 }));
    expect(queryClient.getQueryData(listKey)).toEqual(
      historyPage(
        [historyItem('generation-1', 5), historyItem('generation-2', 2)],
        { total: 18, page: 1, limit: 12, nextPage: 2, cursor: 'latest-attempt' },
      ),
    );
    expect(result.current.echoResetTokens['generation-1']).toBe(1);
    expect(invalidate).toHaveBeenCalledTimes(2);

    // The older response arrives last and is ignored: no history-list or status
    // overwrite, no token bump, no failure record and no further invalidation.
    await act(async () => {
      resolveFirst();
      await new Promise((resolve) => {
        setTimeout(resolve, 0);
      });
    });
    expect(queryClient.getQueryData(statusKey)).toEqual(status({ rating: 5 }));
    expect(queryClient.getQueryData(listKey)).toEqual(
      historyPage(
        [historyItem('generation-1', 5), historyItem('generation-2', 2)],
        { total: 18, page: 1, limit: 12, nextPage: 2, cursor: 'latest-attempt' },
      ),
    );
    expect(result.current.echoResetTokens['generation-1']).toBe(1);
    expect(result.current.failures).toEqual({});
    expect(invalidate).toHaveBeenCalledTimes(2);
  });

  it('ignores a stale failed attempt after the newer attempt has settled', async () => {
    const { queryClient, result } = setup();
    const statusKey = getGetVtoGenerationsGenerationIdQueryKey('generation-1');
    const listKey = getGetVtoGenerationsQueryKey({ page: 1, limit: 12 });
    const listBefore = historyPage(
      [historyItem('generation-1', null)],
      { total: 18, page: 1, limit: 12, nextPage: 2, cursor: 'stale-failure' },
    );
    queryClient.setQueryData(statusKey, status({ rating: null }));
    queryClient.setQueryData(listKey, listBefore);
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');

    let rejectFirst!: (error: unknown) => void;
    patchRating
      .mockImplementationOnce(() => new Promise<void>((_resolve, reject) => { rejectFirst = reject; }))
      .mockResolvedValueOnce(undefined);

    act(() => {
      result.current.save('generation-1', 2);
    });
    act(() => {
      result.current.save('generation-1', 5);
    });
    await settle();

    expect(queryClient.getQueryData(statusKey)).toEqual(status({ rating: 5 }));
    expect(queryClient.getQueryData(listKey)).toEqual(
      historyPage(
        [historyItem('generation-1', 5)],
        { total: 18, page: 1, limit: 12, nextPage: 2, cursor: 'stale-failure' },
      ),
    );
    expect(result.current.echoResetTokens['generation-1']).toBe(1);
    expect(result.current.failures).toEqual({});
    expect(invalidate).toHaveBeenCalledTimes(2);

    await act(async () => {
      rejectFirst({ response: { status: 500 } });
      await new Promise((resolve) => {
        setTimeout(resolve, 0);
      });
    });

    expect(queryClient.getQueryData(statusKey)).toEqual(status({ rating: 5 }));
    expect(queryClient.getQueryData(listKey)).toEqual(
      historyPage(
        [historyItem('generation-1', 5)],
        { total: 18, page: 1, limit: 12, nextPage: 2, cursor: 'stale-failure' },
      ),
    );
    expect(result.current.echoResetTokens['generation-1']).toBe(1);
    expect(result.current.failures).toEqual({});
    expect(invalidate).toHaveBeenCalledTimes(2);
  });

  it('records the not-found sentence and resets the echo when the generation is gone', async () => {
    const { queryClient, result } = setup();
    const statusKey = getGetVtoGenerationsGenerationIdQueryKey('generation-1');
    const listKey = getGetVtoGenerationsQueryKey({ page: 1, limit: 12 });
    const listBefore = historyPage(
      [historyItem('generation-1', 3), historyItem('generation-2', 1)],
      { total: 14, page: 1, limit: 12, nextPage: 2, cursor: 'not-found-keeps-caches' },
    );
    queryClient.setQueryData(statusKey, status({ rating: 3 }));
    queryClient.setQueryData(listKey, listBefore);
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    patchRating.mockRejectedValueOnce({ response: { status: 404 } });

    await saveAndSettle(result.current.save, 'generation-1', 4);

    expect(result.current.failures['generation-1']).toBe(NOT_FOUND_FAILURE);
    expect(result.current.echoResetTokens['generation-1']).toBe(1);
    expect(queryClient.getQueryData(statusKey)).toEqual(status({ rating: 3 }));
    expect(queryClient.getQueryData(listKey)).toEqual(listBefore);
    expect(invalidate).not.toHaveBeenCalled();
  });

  it.each<[string, unknown]>([
    ['a 500 response', { response: { status: 500 } }],
    ['a network failure', new Error('Network Error')],
  ])('records the generic sentence for %s without writing any stored cache', async (_label, error) => {
    const { queryClient, result } = setup();
    const listKey = getGetVtoGenerationsQueryKey({ page: 1, limit: 12 });
    const listBefore = historyPage(
      [historyItem('generation-1', 3)],
      { total: 14, page: 1, limit: 12, nextPage: 2, cursor: 'failure-keeps-caches' },
    );
    queryClient.setQueryData(listKey, listBefore);
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    patchRating.mockRejectedValueOnce(error);

    await saveAndSettle(result.current.save, 'generation-1', 4);

    expect(result.current.failures['generation-1']).toBe(SAVE_FAILURE);
    expect(result.current.echoResetTokens['generation-1']).toBe(1);
    expect(queryClient.getQueryData(listKey)).toEqual(listBefore);
    expect(invalidate).not.toHaveBeenCalled();
  });

  it('sends nothing for a null generation id', async () => {
    const { result } = setup();

    await saveAndSettle(result.current.save, null, 4);

    expect(patchRating).not.toHaveBeenCalled();
    expect(result.current.failures).toEqual({});
    expect(result.current.echoResetTokens).toEqual({});
  });

  it('clears the failure and sends again when a second star is chosen after a failure', async () => {
    const { queryClient, result } = setup();
    const statusKey = getGetVtoGenerationsGenerationIdQueryKey('generation-1');
    const listKey = getGetVtoGenerationsQueryKey({ page: 1, limit: 12 });
    queryClient.setQueryData(statusKey, status({ rating: null }));
    queryClient.setQueryData(listKey, historyPage([historyItem('generation-1', null)]));
    patchRating
      .mockRejectedValueOnce({ response: { status: 500 } })
      .mockResolvedValueOnce(undefined);

    await saveAndSettle(result.current.save, 'generation-1', 4);
    expect(result.current.failures['generation-1']).toBe(SAVE_FAILURE);
    expect(queryClient.getQueryData(listKey)).toEqual(historyPage([historyItem('generation-1', null)]));

    await saveAndSettle(result.current.save, 'generation-1', 5);

    expect(patchRating).toHaveBeenCalledTimes(2);
    expect(patchRating).toHaveBeenLastCalledWith({ generationId: 'generation-1', data: { rating: 5 } });
    expect(result.current.failures['generation-1']).toBeUndefined();
    expect(queryClient.getQueryData(statusKey)).toEqual(status({ rating: 5 }));
    expect(queryClient.getQueryData(listKey)).toEqual(historyPage([historyItem('generation-1', 5)]));
    expect(result.current.echoResetTokens['generation-1']).toBe(2);
  });
});
