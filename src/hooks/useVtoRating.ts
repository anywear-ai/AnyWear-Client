import { useCallback, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  getGetVtoGenerationsGenerationIdQueryKey,
  usePatchVtoGenerationsGenerationIdRating,
} from '../api/endpoints/vto/vto';
import type { GetVtoGenerations200 } from '../api/model/getVtoGenerations200';
import type { VtoStatusResponse } from '../api/model/vtoStatusResponse';
import { getHttpStatus } from '../lib/errors';

const SAVE_FAILURE = "Couldn't save your rating. Choose a star to try again.";
const NOT_FOUND_FAILURE = 'This try-on no longer exists, so your rating was not saved.';
const HISTORY_LIST_KEY = '/vto/generations';

/**
 * A cached `/vto/generations` entry is only writable as a history list page
 * when it has the page's shape. The status cache lives at a different key, but
 * a query placed under the list prefix (or any other data) must be left alone.
 */
function isHistoryListPage(value: unknown): value is GetVtoGenerations200 {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const page = value as Partial<GetVtoGenerations200>;
  if (!Array.isArray(page.generations)) return false;
  if (
    typeof page.total !== 'number'
    || typeof page.page !== 'number'
    || typeof page.limit !== 'number'
    || !(page.nextPage === null || typeof page.nextPage === 'number')
  ) {
    return false;
  }
  return page.generations.every(
    (row) => typeof row === 'object' && row !== null && typeof (row as { id?: unknown }).id === 'string',
  );
}

export interface VtoRating {
  /** Saves one rating; a null generation id sends nothing. */
  save: (generationId: string | null, rating: number) => void;
  /** The failure sentence recorded for a generation, keyed by its id. */
  failures: Record<string, string>;
  /** A per-generation number that changes whenever a save settles. */
  echoResetTokens: Record<string, number>;
}

/**
 * The single owner of the generated rating write.
 *
 * The rating write does not bump `state_version`, so the status read cannot
 * announce the change by version. On a 200 the acknowledged value is written
 * into every cached history-list page whose `generations` contains the
 * generation, and into its cached status read when one is mounted (the result
 * area is displaying it). The echo is then reset for every latest success, so
 * the history card stops showing the pending selection without waiting for a
 * refetch. Both reads are invalidated as reconciliation only: the card already
 * shows the acknowledged value, and a pending or failed refetch cannot roll it
 * back. Only the latest attempt for a generation may change state.
 */
export default function useVtoRating(): VtoRating {
  const queryClient = useQueryClient();
  const rateMutation = usePatchVtoGenerationsGenerationIdRating();
  const [failures, setFailures] = useState<Record<string, string>>({});
  const [echoResetTokens, setEchoResetTokens] = useState<Record<string, number>>({});
  const attempts = useRef<Record<string, number>>({});

  const save = useCallback((generationId: string | null, rating: number) => {
    if (!generationId) return;
    const id = generationId;
    const attempt = (attempts.current[id] ?? 0) + 1;
    attempts.current[id] = attempt;
    const isLatest = () => attempts.current[id] === attempt;

    void (async () => {
      try {
        await rateMutation.mutateAsync({ generationId: id, data: { rating } });
        // A superseded settlement has no effect at all: no cache write, no
        // token bump, no failure record and no invalidation.
        if (!isLatest()) return;

        const statusKey = getGetVtoGenerationsGenerationIdQueryKey(id);
        // The status read is written only when it is cached; a history card
        // normally has no mounted status read of its own.
        const cached = queryClient.getQueryData<VtoStatusResponse>(statusKey);
        if (cached !== undefined) {
          queryClient.setQueryData<VtoStatusResponse>(statusKey, { ...cached, rating });
        }

        // Every cached history-list page that contains this generation gets
        // the acknowledged value. Other rows and all page metadata stay as
        // they were, and entries that are not list-page shaped are untouched.
        for (const query of queryClient.getQueryCache().findAll({ queryKey: [HISTORY_LIST_KEY] })) {
          const page = query.state.data;
          if (!isHistoryListPage(page)) continue;
          if (!page.generations.some((row) => row.id === id)) continue;
          queryClient.setQueryData<GetVtoGenerations200>(query.queryKey, {
            ...page,
            generations: page.generations.map((row) => (row.id === id ? { ...row, rating } : row)),
          });
        }

        setFailures((current) => {
          if (!(id in current)) return current;
          const next = { ...current };
          delete next[id];
          return next;
        });
        setEchoResetTokens((tokens) => ({ ...tokens, [id]: (tokens[id] ?? 0) + 1 }));

        queryClient.invalidateQueries({ queryKey: statusKey });
        queryClient.invalidateQueries({ queryKey: [HISTORY_LIST_KEY] });
      } catch (error) {
        if (!isLatest()) return;
        setFailures((current) => ({
          ...current,
          [id]: getHttpStatus(error) === 404 ? NOT_FOUND_FAILURE : SAVE_FAILURE,
        }));
        setEchoResetTokens((tokens) => ({ ...tokens, [id]: (tokens[id] ?? 0) + 1 }));
      }
    })();
  }, [queryClient, rateMutation]);

  return { save, failures, echoResetTokens };
}
