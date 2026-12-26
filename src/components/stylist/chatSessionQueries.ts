import { useMemo } from 'react';
import {
  useInfiniteQuery,
  useQuery,
  type InfiniteData,
  type QueryClient,
} from '@tanstack/react-query';

import { CHAT_QUERY_ROOT } from '../../lib/chat/chat-session-reset';
import {
  ChatSessionError,
  type ChatDeletionListPage,
  type ChatThreadListPage,
  type ChatThreadSummary,
} from '../../lib/chat/chat-session-api';
import { createChatSessionClient } from '../../pages/stylist/stylistAgent';

// Server-authoritative conversation directory reads. They live only in the
// TanStack Query memory cache: never a durable list or title cache, no polling.

export function chatThreadsQueryKey(subjectKey: string | null): readonly unknown[] {
  return [CHAT_QUERY_ROOT, 'threads', subjectKey];
}

export function chatThreadQueryKey(subjectKey: string | null, id: string): readonly unknown[] {
  return [CHAT_QUERY_ROOT, 'thread', subjectKey, id];
}

export function chatDeletionsQueryKey(subjectKey: string | null): readonly unknown[] {
  return [CHAT_QUERY_ROOT, 'deletions', subjectKey];
}

export function useChatSessionClient() {
  return useMemo(() => createChatSessionClient(), []);
}

export function useChatThreadList(subjectKey: string | null, enabled: boolean) {
  const client = useChatSessionClient();
  return useInfiniteQuery({
    queryKey: chatThreadsQueryKey(subjectKey),
    queryFn: ({ pageParam, signal }) => client.listThreads({
      limit: 50,
      cursor: pageParam ?? null,
      signal,
    }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next_cursor,
    enabled,
    retry: false,
    refetchOnWindowFocus: false,
    staleTime: 0,
  });
}

export function useChatThreadDetail(
  subjectKey: string | null,
  id: string | null,
  enabled: boolean,
) {
  const client = useChatSessionClient();
  return useQuery({
    queryKey: chatThreadQueryKey(subjectKey, id ?? 'none'),
    queryFn: ({ signal }) => client.getThread(id as string, { signal }),
    enabled: enabled && id !== null,
    retry: false,
    refetchOnWindowFocus: false,
    staleTime: 0,
  });
}

export function useChatDeletions(
  subjectKey: string | null,
  enabled: boolean,
  limit = 50,
) {
  const client = useChatSessionClient();
  return useInfiniteQuery({
    queryKey: chatDeletionsQueryKey(subjectKey),
    queryFn: ({ pageParam, signal }) => client.listDeletions({
      limit,
      after: pageParam ?? null,
      signal,
    }),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.next_cursor,
    enabled,
    retry: false,
    refetchOnWindowFocus: false,
    staleTime: 0,
  });
}

export function isNotFound(error: unknown): boolean {
  return error instanceof ChatSessionError && error.status === 404;
}

export function isTitleConflict(error: unknown): boolean {
  return error instanceof ChatSessionError && error.status === 409 && error.code === 'title_conflict';
}

export function isInvalidTitle(error: unknown): boolean {
  return error instanceof ChatSessionError && error.status === 422;
}

/** Replaces (or appends) a thread in every loaded page and the detail cache. */
export function updateThreadCaches(
  queryClient: QueryClient,
  subjectKey: string | null,
  thread: ChatThreadSummary,
): void {
  queryClient.setQueryData(chatThreadQueryKey(subjectKey, thread.thread_id), thread);
  queryClient.setQueriesData<InfiniteData<ChatThreadListPage>>(
    { queryKey: chatThreadsQueryKey(subjectKey) },
    (data) => {
      if (data === undefined) return data;
      let found = false;
      const pages = data.pages.map((page) => {
        const threads = page.threads.map((candidate) => {
          if (candidate.thread_id !== thread.thread_id) return candidate;
          found = true;
          return thread;
        });
        return { ...page, threads };
      });
      return { ...data, pages: found ? pages : [{ ...pages[0], threads: [thread, ...(pages[0]?.threads ?? [])] }, ...pages.slice(1)] };
    },
  );
}

/** Removes a deleted/missing thread from the list and detail caches. */
export function removeThreadFromCaches(
  queryClient: QueryClient,
  subjectKey: string | null,
  threadId: string,
): void {
  queryClient.removeQueries({ queryKey: chatThreadQueryKey(subjectKey, threadId) });
  queryClient.setQueriesData<InfiniteData<ChatThreadListPage>>(
    { queryKey: chatThreadsQueryKey(subjectKey) },
    (data) => {
      if (data === undefined) return data;
      return {
        ...data,
        pages: data.pages.map((page) => ({
          ...page,
          threads: page.threads.filter((candidate) => candidate.thread_id !== threadId),
        })),
      };
    },
  );
}

/** Removes a receipt from the cleanup pages after a successful retry. */
export function updateDeletionCache(
  queryClient: QueryClient,
  subjectKey: string | null,
  receipt: { readonly thread_id: string; readonly cleanup: { readonly state: string } },
): void {
  queryClient.setQueriesData<InfiniteData<ChatDeletionListPage>>(
    { queryKey: chatDeletionsQueryKey(subjectKey) },
    (data) => {
      if (data === undefined) return data;
      if (receipt.cleanup.state === 'complete') {
        return {
          ...data,
          pages: data.pages.map((page) => ({
            ...page,
            deletions: page.deletions.filter((entry) => entry.thread_id !== receipt.thread_id),
          })),
        };
      }
      return {
        ...data,
        pages: data.pages.map((page) => ({
          ...page,
          deletions: page.deletions.map((entry) => (
            entry.thread_id === receipt.thread_id
              ? { ...entry, cleanup: (receipt as ChatDeletionListPage['deletions'][number]).cleanup }
              : entry
          )),
        })),
      };
    },
  );
}

/** Flattens infinite pages, de-duplicating by thread_id (a live keyset list). */
export function flattenThreadPages(
  data: InfiniteData<ChatThreadListPage> | undefined,
): ChatThreadSummary[] {
  if (data === undefined) return [];
  const seen = new Set<string>();
  const threads: ChatThreadSummary[] = [];
  for (const page of data.pages) {
    for (const thread of page.threads) {
      if (seen.has(thread.thread_id)) continue;
      seen.add(thread.thread_id);
      threads.push(thread);
    }
  }
  return threads;
}
