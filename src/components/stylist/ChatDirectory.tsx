"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeftIcon,
  MoreHorizontalIcon,
  PlusIcon,
  RefreshCwIcon,
} from 'lucide-react';

import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';
import {
  ChatSessionError,
  parseThreadSummary,
  type ChatDeletionReceipt,
  type ChatThreadSummary,
} from '../../lib/chat/chat-session-api';
import type { OpenActionSummary } from '../../lib/chat/actions-api';
import { useChatLayerStore } from '../../store/chatLayerStore';
import { registerTransientSurface } from '../../mobile/overlayRegistry';
import { COARSE_TARGET } from '@/mobile/touch';
import DeleteChatDialog from './DeleteChatDialog';
import {
  cleanupStateLabel,
  conversationRowLabel,
  dayGroupOf,
  hasControlCharacters,
  scalarCount,
  type ChatDayGroup,
} from './chatDirectoryModel';
import {
  chatDeletionsQueryKey,
  chatThreadsQueryKey,
  isInvalidTitle,
  isNotFound,
  isTitleConflict,
  removeThreadFromCaches,
  updateDeletionCache,
  updateThreadCaches,
  useChatDeletions,
  useChatSessionClient,
} from './chatSessionQueries';

function groupThreads(threads: readonly ChatThreadSummary[]): Array<{ label: ChatDayGroup; rows: ChatThreadSummary[] }> {
  const groups: Record<ChatDayGroup, ChatThreadSummary[]> = { Today: [], Yesterday: [], Earlier: [] };
  for (const thread of threads) groups[dayGroupOf(thread.last_activity_at)].push(thread);
  return (['Today', 'Yesterday', 'Earlier'] as const)
    .filter((label) => groups[label].length > 0)
    .map((label) => ({ label, rows: groups[label] }));
}

export interface ChatDirectoryProps {
  readonly variant: 'column' | 'view';
  readonly subjectKey: string | null;
  readonly threads: readonly ChatThreadSummary[];
  readonly openSummaries: ReadonlyMap<string, OpenActionSummary>;
  readonly openSummaryError: boolean;
  readonly listLoading: boolean;
  readonly listError: boolean;
  readonly hasNextPage: boolean;
  readonly loadingMore: boolean;
  readonly loadMoreError: boolean;
  readonly onRetryList: () => void;
  readonly onRefresh: () => void;
  readonly onShowMore: () => void;
  readonly onNewChat: () => void;
  readonly onSelectThread: (id: string) => void;
  readonly onBackToChat: () => void;
  readonly onThreadMissing: (id: string) => void;
  readonly onThreadDeleted: (id: string) => void;
}

/**
 * The conversation directory inside the summoned layer: the desktop column
 * (`Chats`) and the phone HistoryView share this one surface. It hosts the
 * official DropdownMenu row actions, the inline rename editor and the official
 * `Delete chat` confirmation Dialog.
 */
export default function ChatDirectory({
  variant,
  subjectKey,
  threads,
  openSummaries,
  openSummaryError,
  listLoading,
  listError,
  hasNextPage,
  loadingMore,
  loadMoreError,
  onRetryList,
  onRefresh,
  onShowMore,
  onNewChat,
  onSelectThread,
  onBackToChat,
  onThreadMissing,
  onThreadDeleted,
}: ChatDirectoryProps) {
  const queryClient = useQueryClient();
  const client = useChatSessionClient();
  const selection = useChatLayerStore((state) => state.selection);
  const cleanupOpen = useChatLayerStore((state) => state.cleanupOpen);
  const setCleanupOpen = useChatLayerStore((state) => state.setCleanupOpen);
  const renamingThreadId = useChatLayerStore((state) => state.renamingThreadId);
  const beginRename = useChatLayerStore((state) => state.beginRename);
  const menuForId = useChatLayerStore((state) => state.openMenuThreadId);
  const setMenuForId = useChatLayerStore((state) => state.setOpenMenuThreadId);
  const selectedThreadId = selection?.kind === 'thread' ? selection.id : null;

  const [renameValue, setRenameValue] = useState('');
  const [renameError, setRenameError] = useState<string | null>(null);
  const [renamePending, setRenamePending] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<ChatThreadSummary | null>(null);
  const [deletePending, setDeletePending] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const triggersRef = useRef(new Map<string, HTMLButtonElement | null>());
  const previousRenamingRef = useRef<string | null>(null);

  const liveDeleteTarget = deleteTarget === null
    ? null
    : threads.find((thread) => thread.thread_id === deleteTarget.thread_id) ?? deleteTarget;

  const groups = useMemo(() => groupThreads(threads), [threads]);

  // Android Back: an open row menu is a transient surface closed before any
  // Dialog, rename, history or layer step (backCoordinator order).
  useEffect(() => {
    if (menuForId === null) return undefined;
    return registerTransientSurface({
      id: 'stylist-row-menu',
      dismiss: () => setMenuForId(null),
    });
  }, [menuForId, setMenuForId]);

  // Rename cancel/end returns focus to the row's ellipsis action that opened it.
  useEffect(() => {
    const previous = previousRenamingRef.current;
    previousRenamingRef.current = renamingThreadId;
    if (previous !== null && renamingThreadId === null) {
      const target = previous;
      requestAnimationFrame(() => triggersRef.current.get(target)?.focus());
    }
  }, [renamingThreadId]);

  function startRename(thread: ChatThreadSummary): void {
    setRenameValue(thread.title);
    setRenameError(null);
    beginRename(thread.thread_id);
  }

  async function submitRename(event: FormEvent<HTMLFormElement>, thread: ChatThreadSummary): Promise<void> {
    event.preventDefault();
    if (renamePending) return;
    const raw = renameValue;
    const normalized = raw.normalize('NFC').replace(/\s+/g, ' ').trim();
    if (normalized === '') {
      setRenameError('Enter a chat title.');
      return;
    }
    if (hasControlCharacters(raw)) {
      setRenameError('Chat titles can\'t contain control characters.');
      return;
    }
    if (scalarCount(normalized) > 80) {
      setRenameError('Use 80 characters or fewer.');
      return;
    }
    setRenameError(null);
    setRenamePending(true);
    try {
      const updated = await client.renameThread(thread.thread_id, normalized, thread.title_version);
      updateThreadCaches(queryClient, subjectKey, updated);
      beginRename(null);
      void queryClient.invalidateQueries({ queryKey: chatThreadsQueryKey(subjectKey) });
    } catch (error) {
      if (isTitleConflict(error)) {
        const conflictThread = parseThreadSummary((error as ChatSessionError).body
          && typeof (error as ChatSessionError).body === 'object'
          ? ((error as ChatSessionError).body as Record<string, unknown>).thread
          : undefined);
        if (conflictThread !== null) updateThreadCaches(queryClient, subjectKey, conflictThread);
        setRenameError('Title changed on another device');
      } else if (isNotFound(error)) {
        removeThreadFromCaches(queryClient, subjectKey, thread.thread_id);
        beginRename(null);
        onThreadMissing(thread.thread_id);
      } else if (isInvalidTitle(error)) {
        setRenameError('Use a chat title with 1–80 characters and no control characters.');
      } else {
        setRenameError('Couldn\'t rename this chat. Try again.');
      }
    } finally {
      setRenamePending(false);
    }
  }

  async function confirmDelete(): Promise<void> {
    if (liveDeleteTarget === null || deletePending) return;
    const target = liveDeleteTarget;
    setDeletePending(true);
    setDeleteError(null);
    try {
      await client.deleteThread(target.thread_id);
      removeThreadFromCaches(queryClient, subjectKey, target.thread_id);
      setDeletePending(false);
      setDeleteTarget(null);
      useChatLayerStore.getState().setNotice('Chat deleted. Uploaded images and wardrobe items were not deleted.');
      onThreadDeleted(target.thread_id);
      void queryClient.invalidateQueries({ queryKey: chatThreadsQueryKey(subjectKey) });
      void queryClient.invalidateQueries({ queryKey: chatDeletionsQueryKey(subjectKey) });
      requestAnimationFrame(() => {
        const remaining = [...triggersRef.current.values()].find(
          (element) => element !== null && element.isConnected,
        );
        if (remaining !== undefined && remaining !== null) remaining.focus();
        else document.querySelector<HTMLElement>('[data-slot="stylist-layer"] h2')?.focus();
      });
    } catch (error) {
      setDeletePending(false);
      if (isNotFound(error)) {
        removeThreadFromCaches(queryClient, subjectKey, target.thread_id);
        setDeleteTarget(null);
        onThreadMissing(target.thread_id);
      } else {
        setDeleteError('Couldn\'t delete this chat. Try again.');
      }
    }
  }

  function handleDeleteDialogOpen(next: boolean): void {
    if (deletePending) return;
    if (next) return;
    const target = liveDeleteTarget;
    setDeleteTarget(null);
    setDeleteError(null);
    if (target !== null) {
      requestAnimationFrame(() => triggersRef.current.get(target.thread_id)?.focus());
    }
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-slot="chat-directory">
      {variant === 'view' ? (
        <div className="flex shrink-0 items-center gap-2 border-b p-2 md:hidden">
          <Button type="button" variant="ghost" size="sm" className={COARSE_TARGET} onClick={onBackToChat}>
            <ArrowLeftIcon aria-hidden="true" />
            Back to chat
          </Button>
          <span className="flex-1" />
          <Button type="button" variant="outline" size="sm" className={COARSE_TARGET} onClick={onNewChat}>
            <PlusIcon aria-hidden="true" />
            New chat
          </Button>
        </div>
      ) : null}

      <div className={cn('shrink-0 items-center gap-2 px-3 py-2', variant === 'view' ? 'hidden md:flex' : 'hidden md:flex')}>
        <h3 className="min-w-0 flex-1 truncate text-sm font-medium">Chats</h3>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className={cn('size-8', COARSE_TARGET)}
          aria-label="Refresh chats"
          onClick={onRefresh}
        >
          <RefreshCwIcon aria-hidden="true" />
        </Button>
        <Button type="button" variant="outline" size="sm" className={COARSE_TARGET} onClick={onNewChat}>
          <PlusIcon aria-hidden="true" />
          New chat
        </Button>
      </div>

      {cleanupOpen ? (
        <CleanupIssues subjectKey={subjectKey} />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain p-2" data-slot="chat-directory-list">
          {listError && threads.length === 0 ? (
            <div className="flex flex-col items-start gap-2 p-2" role="alert">
              <p className="text-sm">Couldn't load your chats.</p>
              <Button type="button" variant="outline" size="sm" className={COARSE_TARGET} onClick={onRetryList}>
                Retry
              </Button>
            </div>
          ) : listLoading && threads.length === 0 ? (
            <p role="status" className="text-muted-foreground p-2 text-sm">
              Loading chats…
            </p>
          ) : threads.length === 0 ? (
            <p className="text-muted-foreground p-2 text-sm">No chats yet</p>
          ) : (
            <>
              {listError ? (
                <div role="alert" className="flex items-center gap-2 p-2 text-xs">
                  <span className="min-w-0 flex-1">Couldn't refresh chats.</span>
                  <Button type="button" variant="outline" size="sm" className={COARSE_TARGET} onClick={onRetryList}>
                    Retry
                  </Button>
                </div>
              ) : null}
              {openSummaryError ? (
                <div
                  role="alert"
                  data-slot="chat-open-summary-error"
                  className="flex items-center gap-2 p-2 text-xs"
                >
                  <span className="min-w-0 flex-1">Couldn’t refresh approval status.</span>
                  <Button type="button" variant="outline" size="sm" className={COARSE_TARGET} onClick={onRefresh}>
                    Retry
                  </Button>
                </div>
              ) : null}
              <ul className="flex flex-col gap-1" aria-label="Chats">
                {groups.map((group) => (
                  <li key={group.label}>
                    <p className="text-muted-foreground px-1 py-1 text-xs font-medium">{group.label}</p>
                    <ul className="flex flex-col gap-0.5">
                      {group.rows.map((thread) => {
                        const selected = selectedThreadId === thread.thread_id;
                        const status = conversationRowLabel(thread, openSummaries.get(thread.thread_id));
                        const renaming = renamingThreadId === thread.thread_id;
                        const menuOpen = menuForId === thread.thread_id;
                        return (
                          <li
                            key={thread.thread_id}
                            data-slot="chat-row"
                            data-selected={selected ? 'true' : undefined}
                            className={cn(
                              'group flex min-w-0 items-start gap-1 rounded-md px-1 py-1',
                              selected && 'bg-accent',
                            )}
                          >
                            {renaming ? (
                              <form
                                className="flex min-w-0 flex-1 flex-col gap-1"
                                onSubmit={(event) => { void submitRename(event, thread); }}
                              >
                                <input
                                  aria-label="Chat title"
                                  className={cn(
                                    'border-input bg-background min-h-9 w-full min-w-0 rounded-md border px-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring',
                                    COARSE_TARGET,
                                  )}
                                  value={renameValue}
                                  autoFocus
                                  disabled={renamePending}
                                  onChange={(event) => { setRenameValue(event.target.value); }}
                                />
                                <div className="flex flex-wrap items-center gap-1">
                                  <Button type="submit" size="sm" className={COARSE_TARGET} disabled={renamePending}>
                                    Save
                                  </Button>
                                  <Button
                                    type="button"
                                    size="sm"
                                    variant="ghost"
                                    className={COARSE_TARGET}
                                    disabled={renamePending}
                                    onClick={() => beginRename(null)}
                                  >
                                    Cancel
                                  </Button>
                                </div>
                                {renameError === null ? null : (
                                  <div className="flex flex-col gap-0.5">
                                    <p role="alert" className="text-destructive text-xs">{renameError}</p>
                                    {renameError === 'Title changed on another device' ? (
                                      <p className="text-muted-foreground text-xs">Current title: {thread.title}</p>
                                    ) : null}
                                  </div>
                                )}
                              </form>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  aria-current={selected ? 'true' : undefined}
                                  className={cn(
                                    'flex min-w-0 flex-1 flex-col items-start gap-0.5 rounded-sm px-1 py-0.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring',
                                    COARSE_TARGET,
                                  )}
                                  onClick={() => onSelectThread(thread.thread_id)}
                                >
                                  <span className="w-full truncate text-sm">{thread.title}</span>
                                  {status === null ? null : (
                                    <span data-slot="chat-run-status" className="text-muted-foreground text-xs">
                                      {status}
                                    </span>
                                  )}
                                </button>
                                <DropdownMenu
                                  open={menuOpen}
                                  onOpenChange={(open) => {
                                    setMenuForId(open ? thread.thread_id : null);
                                  }}
                                >
                                  <DropdownMenuTrigger
                                    render={(
                                      <Button
                                        ref={(element) => { triggersRef.current.set(thread.thread_id, element); }}
                                        type="button"
                                        variant="ghost"
                                        size="icon"
                                        className={cn(
                                          'size-8 shrink-0 opacity-100 transition-opacity md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100',
                                          COARSE_TARGET,
                                        )}
                                        aria-label={`Chat actions for ${thread.title}`}
                                      />
                                    )}
                                  >
                                    <MoreHorizontalIcon aria-hidden="true" />
                                  </DropdownMenuTrigger>
                                  <DropdownMenuContent align="end" side="bottom">
                                    <DropdownMenuItem
                                      className={COARSE_TARGET}
                                      onClick={() => {
                                        setMenuForId(null);
                                        startRename(thread);
                                      }}
                                    >
                                      Rename
                                    </DropdownMenuItem>
                                    <DropdownMenuItem
                                      variant="destructive"
                                      className={COARSE_TARGET}
                                      onClick={() => {
                                        setMenuForId(null);
                                        setDeleteError(null);
                                        setDeleteTarget(thread);
                                      }}
                                    >
                                      Delete
                                    </DropdownMenuItem>
                                  </DropdownMenuContent>
                                </DropdownMenu>
                              </>
                            )}
                          </li>
                        );
                      })}
                    </ul>
                  </li>
                ))}
              </ul>
              {hasNextPage ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className={cn('mt-2 self-center', COARSE_TARGET)}
                  disabled={loadingMore}
                  onClick={onShowMore}
                >
                  {loadingMore ? 'Loading…' : 'Show more'}
                </Button>
              ) : null}
              {loadMoreError ? (
                <div role="alert" className="flex items-center gap-2 p-2 text-xs">
                  <span className="min-w-0 flex-1">Couldn't load more chats.</span>
                  <Button type="button" variant="outline" size="sm" className={COARSE_TARGET} onClick={onShowMore}>
                    Retry
                  </Button>
                </div>
              ) : null}
            </>
          )}
        </div>
      )}

      <div className="shrink-0 border-t p-2" data-slot="cleanup-issues-footer">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className={cn('w-full justify-start', COARSE_TARGET)}
          aria-expanded={cleanupOpen}
          onClick={() => setCleanupOpen(!cleanupOpen)}
        >
          Cleanup issues
        </Button>
      </div>

      <DeleteChatDialog
        open={deleteTarget !== null}
        onOpenChange={handleDeleteDialogOpen}
        thread={liveDeleteTarget}
        pending={deletePending}
        error={deleteError}
        onConfirm={() => { void confirmDelete(); }}
      />
    </div>
  );
}

function flattenReceipts(pages: readonly { deletions: readonly ChatDeletionReceipt[] }[] | undefined): ChatDeletionReceipt[] {
  if (pages === undefined) return [];
  const seen = new Set<string>();
  const receipts: ChatDeletionReceipt[] = [];
  for (const page of pages) {
    for (const receipt of page.deletions) {
      if (seen.has(receipt.thread_id)) continue;
      seen.add(receipt.thread_id);
      receipts.push(receipt);
    }
  }
  return receipts;
}

/**
 * Non-restorable cleanup receipts opened from the history footer: only
 * unresolved owner receipts, no title/content/open/restore, `Retry cleanup`
 * only for a failed retryable receipt.
 */
function CleanupIssues({ subjectKey }: { readonly subjectKey: string | null }) {
  const queryClient = useQueryClient();
  const client = useChatSessionClient();
  const query = useChatDeletions(subjectKey, true);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [retryErrors, setRetryErrors] = useState<Record<string, string>>({});

  const receipts = useMemo(() => flattenReceipts(query.data?.pages), [query.data]);

  async function retry(threadId: string): Promise<void> {
    if (retryingId !== null) return;
    setRetryingId(threadId);
    setRetryErrors((current) => {
      const next = { ...current };
      delete next[threadId];
      return next;
    });
    try {
      const receipt = await client.retryDeletion(threadId);
      updateDeletionCache(queryClient, subjectKey, receipt);
      void query.refetch();
    } catch (error) {
      const message = isNotFound(error) ? 'This cleanup issue is no longer available.' : 'Couldn\'t retry cleanup. Try again.';
      setRetryErrors((current) => ({ ...current, [threadId]: message }));
    } finally {
      setRetryingId(null);
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain p-2" data-slot="cleanup-issues">
      <div className="flex items-center gap-2 px-1 pb-2">
        <h4 className="text-sm font-medium">Cleanup issues</h4>
      </div>
      {query.isError && receipts.length === 0 ? (
        <div role="alert" className="flex flex-col items-start gap-2 p-1">
          <p className="text-sm">Couldn't load cleanup issues.</p>
          <Button type="button" variant="outline" size="sm" className={COARSE_TARGET} onClick={() => { void query.refetch(); }}>
            Retry
          </Button>
        </div>
      ) : query.isPending ? (
        <p role="status" className="text-muted-foreground p-1 text-sm">Loading cleanup issues…</p>
      ) : receipts.length === 0 ? (
        <p className="text-muted-foreground p-1 text-sm">No cleanup issues</p>
      ) : (
        <>
          {query.isError ? (
            <div role="alert" className="flex items-center gap-2 px-1 pb-2 text-xs">
              <span className="min-w-0 flex-1">Couldn't refresh cleanup issues.</span>
              <Button type="button" variant="outline" size="sm" className={COARSE_TARGET} onClick={() => { void query.refetch(); }}>
                Retry
              </Button>
            </div>
          ) : null}
          <ul className="flex flex-col gap-1">
            {receipts.map((receipt) => {
              const state = cleanupStateLabel(receipt.cleanup.state, receipt.cleanup.next_retry_at);
              const canRetry = receipt.cleanup.state === 'failed' && receipt.cleanup.retryable;
              return (
                <li key={receipt.thread_id} data-slot="cleanup-receipt" className="flex flex-col gap-1 rounded-md border px-2 py-1.5">
                  <div className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 text-sm">Deleted chat</span>
                    <span className="text-muted-foreground text-xs">{state}</span>
                  </div>
                  {canRetry ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className={COARSE_TARGET}
                      disabled={retryingId === receipt.thread_id}
                      onClick={() => { void retry(receipt.thread_id); }}
                    >
                      Retry cleanup
                    </Button>
                  ) : null}
                  {retryErrors[receipt.thread_id] === undefined ? null : (
                    <p role="alert" className="text-destructive text-xs">{retryErrors[receipt.thread_id]}</p>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </div>
  );
}
