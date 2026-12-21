import { useState, useCallback, useMemo, useRef } from 'react';
import { useGetVtoGenerations, useDeleteVtoGenerationsGenerationId } from '../api/endpoints/vto/vto';
import type { GetVtoGenerationsParams } from '../api/model/getVtoGenerationsParams';
import { keepPreviousData } from '@tanstack/react-query';
import { applySettledVtoStatus } from '../lib/vtoHistoryStatus';
import type { VtoSettledStatus } from '../lib/vtoHistoryStatus';
import { retainedKeyCountFromGenerationDelete } from '../lib/vtoGenerationDeleteFailure';
import { getErrorMessage } from '../lib/errors';
import {
  fenceUnknownDelete,
  forgetVtoGenerationImages,
  imageDeleteOutcome,
  reconcileAfterServerRead,
  vtoGenerationCacheKeys,
} from '../lib/imageCacheCleanup';
import useVtoRating from './useVtoRating';

const DEFAULT_LIMIT = 12;
const DELETE_REFUSAL_FALLBACK = 'This try-on could not be deleted. Try again.';
const DELETE_UNKNOWN_MESSAGE =
  'We could not confirm whether this try-on was deleted. Check the list before trying again.';

/** The truthful settlement of the latest delete attempt for one generation. */
export type VtoDeleteSettlement = 'deleted' | 'cleanup-pending' | 'refused' | 'unknown';

export interface VtoDeleteState {
  phase: 'deleting' | VtoDeleteSettlement;
  /** A readable in-Dialog error for ordinary refusals and unknown outcomes. */
  error: string | null;
}

export type VtoDeleteOutcome =
  | { kind: 'deleted' }
  | { kind: 'cleanup-pending'; retainedKeyCount: number }
  | { kind: 'refused'; message: string }
  | { kind: 'unknown'; message: string };

/**
 * The History read and the actions over it.
 *
 * `settledStatus` is the terminal status the page already holds for the
 * generation Step 4 is showing, if any. The fetched page stays in the query
 * cache; the rows returned here are derived at render from that page and the
 * status, so a page fetched before the settle cannot show the row as running.
 *
 * `deleteGeneration` returns the settled outcome so a surface can tell a
 * confirmed delete from a retained-key 502, an ordinary refusal and a lost
 * outcome. `deleteStates[generationId]` is the same truth while it is pending
 * and after it settles; no new store or API is involved.
 */
export default function useVtoHistory(settledStatus: VtoSettledStatus | null = null) {
  const [page, setPage] = useState(1);
  const [filters, setFilters] = useState<GetVtoGenerationsParams>({ limit: DEFAULT_LIMIT });
  // The retained-key count of the last delete that committed its rows and
  // still owed object deletion, or null when no incomplete delete is being
  // reported. It is one number for the list, not per row: the row it describes
  // has already left the list.
  const [deleteRetainedKeyCount, setDeleteRetainedKeyCount] = useState<number | null>(null);
  const [deleteStates, setDeleteStates] = useState<Record<string, VtoDeleteState>>({});
  const deleteInFlight = useRef(new Map<string, Promise<VtoDeleteOutcome>>());

  const params: GetVtoGenerationsParams = {
    ...filters,
    page,
    limit: DEFAULT_LIMIT,
  };

  const { data, isLoading, refetch } = useGetVtoGenerations(params, {
    query: { placeholderData: keepPreviousData },
  });

  const { save: saveRating, failures: ratingFailures, echoResetTokens: ratingEchoResetTokens } = useVtoRating();
  const deleteMutation = useDeleteVtoGenerationsGenerationId();

  // The page is the source for every row field except the three the terminal
  // status signs; deriving before paint is what keeps a late page from
  // restoring a `Pending` badge the page no longer holds.
  const generations = useMemo(
    () => applySettledVtoStatus(data ?? null, settledStatus)?.generations ?? [],
    [data, settledStatus],
  );
  const total = data?.total ?? 0;
  const nextPage = data?.nextPage ?? null;

  const goToPage = useCallback((newPage: number) => {
    setPage(newPage);
  }, []);

  // The rating hook invalidates the list, which refetches it; the previous
  // `onSuccess: refetch` would have read the same list twice.
  const rateGeneration = useCallback((generationId: string, rating: number) => {
    saveRating(generationId, rating);
  }, [saveRating]);

  // The list read that follows a delete attempt is the successful server read
  // that lets a fenced delete reconcile. A failed read reconciles nothing.
  const refetchAndReconcile = useCallback(() => {
    const pending = refetch() as unknown;
    if (pending !== null && typeof pending === 'object' && typeof (pending as { then?: unknown }).then === 'function') {
      void (pending as Promise<{ isError?: boolean }>)
        .then((result) => {
          if (result?.isError === false) return reconcileAfterServerRead();
          return undefined;
        })
        .catch(() => undefined);
    }
  }, [refetch]);

  const setDeleteState = useCallback((generationId: string, state: VtoDeleteState) => {
    setDeleteStates((previous) => ({ ...previous, [generationId]: state }));
  }, []);

  const deleteGeneration = useCallback((generationId: string): Promise<VtoDeleteOutcome> => {
    const existing = deleteInFlight.current.get(generationId);
    if (existing !== undefined) return existing;

    // A new attempt supersedes the previous report, so a later delete can never
    // show a count that belonged to an earlier one.
    setDeleteRetainedKeyCount(null);
    // The row that is about to disappear is the only place the result image's
    // id is named; the list is re-read after the request, not before it.
    const imageId = generations.find((generation) => generation.id === generationId)?.imageId ?? null;
    /** The local cleanup the delete owes once the outcome is known. */
    const forget = () => forgetVtoGenerationImages(generationId, imageId);

    setDeleteState(generationId, { phase: 'deleting', error: null });

    const run = (async (): Promise<VtoDeleteOutcome> => {
      try {
        await deleteMutation.mutateAsync({ generationId });
        void forget();
        refetchAndReconcile();
        setDeleteState(generationId, { phase: 'deleted', error: null });
        return { kind: 'deleted' };
      } catch (error) {
        const retainedKeyCount = retainedKeyCountFromGenerationDelete(error);
        // A generation whose rows are committed as deleted still owes its
        // cached image; only the object cleanup is unfinished.
        if (retainedKeyCount !== null) {
          void forget();
          refetchAndReconcile();
          setDeleteRetainedKeyCount(retainedKeyCount);
          setDeleteState(generationId, { phase: 'cleanup-pending', error: null });
          return { kind: 'cleanup-pending', retainedKeyCount };
        }
        const cacheOutcome = imageDeleteOutcome(error);
        if (cacheOutcome === 'deleted') {
          // A 404 already holds the requested end state.
          void forget();
          refetchAndReconcile();
          setDeleteState(generationId, { phase: 'deleted', error: null });
          return { kind: 'deleted' };
        }
        if (cacheOutcome === 'unknown') {
          // Never report success, and never remove the row locally: fence the
          // cached images, reconcile from an authoritative read, and let the
          // surface disclose the uncertainty and allow a deliberate retry.
          void fenceUnknownDelete(vtoGenerationCacheKeys(generationId, imageId));
          refetchAndReconcile();
          setDeleteState(generationId, { phase: 'unknown', error: DELETE_UNKNOWN_MESSAGE });
          return { kind: 'unknown', message: DELETE_UNKNOWN_MESSAGE };
        }
        const message = getErrorMessage(error, DELETE_REFUSAL_FALLBACK);
        setDeleteState(generationId, { phase: 'refused', error: message });
        return { kind: 'refused', message };
      } finally {
        deleteInFlight.current.delete(generationId);
      }
    })();

    deleteInFlight.current.set(generationId, run);
    return run;
  }, [deleteMutation, generations, refetchAndReconcile, setDeleteState]);

  return {
    generations,
    total,
    page,
    nextPage,
    goToPage,
    isLoading,
    filters,
    setFilters,
    rateGeneration,
    deleteGeneration,
    deleteStates,
    deleteRetainedKeyCount,
    ratingFailures,
    ratingEchoResetTokens,
  };
}
