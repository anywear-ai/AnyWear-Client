"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { useQueryClient, type InfiniteData } from '@tanstack/react-query';
import {
  ChevronDownIcon,
  HistoryIcon,
  Loader2Icon,
  MessageSquarePlusIcon,
  Maximize2Icon,
  Minimize2Icon,
  MinusIcon,
  SparklesIcon,
  SquarePenIcon,
  XIcon,
} from 'lucide-react';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { useAppMode } from '@/mobile/widthPolicy';
import { registerChatLayerBack } from '@/mobile/overlayRegistry';
import { COARSE_TARGET } from '@/mobile/touch';
import { type ChatThreadListPage, type ChatThreadSummary } from '../../lib/chat/chat-session-api';
import { refreshChatCapabilities, useChatCapabilityStore } from '../../store/chatCapabilityStore';
import {
  CHAT_LAYER_MIN_WIDTH,
  chatLayerMaxWidth,
  clampChatLayerWidth,
  useChatLayerStore,
  type ChatLayerSelection,
} from '../../store/chatLayerStore';
import { useChatSessionStore } from '../../store/chatSessionStore';
import { StylistConversation } from '../../pages/stylist/StylistPage';
import ChatDirectory from './ChatDirectory';
import { runStatusLabel } from './chatDirectoryModel';
import {
  chatThreadQueryKey,
  chatThreadsQueryKey,
  flattenThreadPages,
  isNotFound,
  removeThreadFromCaches,
  useChatThreadDetail,
  useChatThreadList,
} from './chatSessionQueries';

function FutureContextChip() {
  return (
    <span
      data-slot="future-context-hook"
      className="border-muted-foreground/40 text-muted-foreground inline-flex w-fit max-w-full items-center rounded-full border border-dashed px-2 py-0.5 text-xs"
    >
      Future context hook · …
    </span>
  );
}

function AskStylistLauncher({ onSummon, buttonRef }: {
  readonly onSummon: () => void;
  readonly buttonRef: React.RefObject<HTMLButtonElement | null>;
}) {
  return (
    <button
      ref={buttonRef}
      type="button"
      data-slot="stylist-launcher"
      aria-keyshortcuts="Control+/"
      onClick={onSummon}
      className={cn(
        'bg-background focus-visible:ring-ring fixed right-4 bottom-20 z-30 inline-flex min-h-11 min-w-11 items-center gap-2 rounded-full border px-4 text-sm font-medium shadow-lg outline-none focus-visible:ring-2 md:bottom-4',
      )}
    >
      <MessageSquarePlusIcon aria-hidden="true" className="size-4" />
      <span>Ask Stylist</span>
      <kbd
        aria-hidden="true"
        className="text-muted-foreground bg-muted hidden rounded border px-1.5 py-0.5 font-mono text-[10px] md:inline"
      >
        Ctrl+/
      </kbd>
    </button>
  );
}

function MinimizedPill({ running, onReopen, buttonRef }: {
  readonly running: boolean;
  readonly onReopen: () => void;
  readonly buttonRef: React.RefObject<HTMLButtonElement | null>;
}) {
  return (
    <button
      ref={buttonRef}
      type="button"
      data-slot="stylist-pill"
      onClick={onReopen}
      className="bg-background focus-visible:ring-ring fixed right-4 bottom-20 z-30 inline-flex min-h-11 min-w-11 items-center gap-2 rounded-full border px-4 text-sm font-medium shadow-lg outline-none focus-visible:ring-2 md:bottom-4"
    >
      <SparklesIcon aria-hidden="true" className="size-4" />
      <span>Stylist</span>
      {running ? (
        <>
          <Loader2Icon aria-hidden="true" className="size-3.5 animate-spin motion-reduce:animate-none" />
          <span className="text-muted-foreground text-xs">Working</span>
        </>
      ) : null}
    </button>
  );
}

function LayerIconButton({ label, onClick, children, pressed }: {
  readonly label: string;
  readonly onClick: () => void;
  readonly children: ReactNode;
  readonly pressed?: boolean;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      aria-label={label}
      aria-pressed={pressed}
      className="size-11 min-h-11 min-w-11 shrink-0"
      onClick={onClick}
    >
      {children}
    </Button>
  );
}

function PaneMessage({ title, children }: { readonly title: string; readonly children?: ReactNode }) {
  return (
    <div className="flex flex-col items-start gap-2 p-4">
      <p className="text-sm">{title}</p>
      {children}
    </div>
  );
}

/**
 * The summary a just-admitted draft can show until the real detail read
 * refreshes it. `chatThreadQueryKey` is seeded before the selection switches
 * so the draft and thread branches render the same keyed SessionConversation
 * instead of an intermediate "Loading this chat…" pane.
 */
function provisionalAdmittedThread(id: string): ChatThreadSummary {
  const now = new Date().toISOString();
  return {
    thread_id: id,
    title: 'New chat',
    title_source: 'fallback',
    title_version: 0,
    created_at: now,
    last_activity_at: now,
    default_head_id: null,
    latest_reply: null,
  };
}

function subscribeViewportWidth(listener: () => void): () => void {
  window.addEventListener('resize', listener);
  return () => window.removeEventListener('resize', listener);
}

function readViewportWidth(): number {
  return window.innerWidth;
}

/** One conversation identity's mounted runtime, keyed by the thread id. */
function SessionConversation({
  threadId,
  isDraft,
  initialComposerText,
  onComposerTextChange,
  onRunningChange,
  onRunEnded,
  onMissingThread,
  onAdmitted,
}: {
  readonly threadId: string;
  readonly isDraft: boolean;
  readonly initialComposerText: string;
  readonly onComposerTextChange: (text: string) => void;
  readonly onRunningChange: (running: boolean) => void;
  readonly onRunEnded: () => void;
  readonly onMissingThread: () => void;
  readonly onAdmitted: () => void;
}) {
  const previousRunningRef = useRef(false);
  const onRunningChangeRef = useRef(onRunningChange);
  const onRunEndedRef = useRef(onRunEnded);
  useEffect(() => {
    onRunningChangeRef.current = onRunningChange;
    onRunEndedRef.current = onRunEnded;
  });
  return (
    <StylistConversation
      threadId={threadId}
      isDraft={isDraft}
      initialComposerText={initialComposerText}
      onComposerTextChange={onComposerTextChange}
      onRunningChange={(next) => {
        const previous = previousRunningRef.current;
        previousRunningRef.current = next;
        onRunningChangeRef.current(next);
        if (previous && !next) onRunEndedRef.current();
      }}
      onMissingThread={onMissingThread}
      onAdmitted={onAdmitted}
    />
  );
}

/**
 * The #517 summoned Stylist layer host, migrated to the #559 accepted-checkpoint
 * runtime. It is app-shell state, never a route, Dialog, Drawer or Sheet.
 * `conversations` gates the layer mount; the `durable-checkpoint-v1` protocol
 * plus `durable_checkpoint` / `checkpoint_memory` capability gates gate the
 * accepted-checkpoint message runtime (missing/below-minimum shows the honest
 * unavailable/update state instead of any old transcript reader).
 */
export default function StylistLayerHost() {
  const phase = useChatLayerStore((state) => state.phase);
  const everOpened = useChatLayerStore((state) => state.everOpened);
  const historyOpen = useChatLayerStore((state) => state.historyOpen);
  const selection = useChatLayerStore((state) => state.selection);
  const missingThreadId = useChatLayerStore((state) => state.missingThreadId);
  const composerDrafts = useChatLayerStore((state) => state.composerDrafts);
  const runningByThread = useChatLayerStore((state) => state.runningByThread);
  const notice = useChatLayerStore((state) => state.notice);
  const renamingThreadId = useChatLayerStore((state) => state.renamingThreadId);
  const desktopWidth = useChatLayerStore((state) => state.desktopWidth);
  const desktopMaximized = useChatLayerStore((state) => state.desktopMaximized);
  const checkpointMemoryGate = useChatCapabilityStore((state) => state.checkpointMemoryGate);
  const viewportWidth = useSyncExternalStore(subscribeViewportWidth, readViewportWidth, readViewportWidth);
  const subjectKey = useChatSessionStore((state) => state.subjectKey);
  const persistedSelected = useChatSessionStore((state) => state.selectedThreadId);
  const persistedDraftThreadId = useChatSessionStore((state) => state.draftThreadId);
  const isPhone = useAppMode() === 'phone';
  const isPhoneRef = useRef(isPhone);
  useEffect(() => {
    isPhoneRef.current = isPhone;
  }, [isPhone]);

  const queryClient = useQueryClient();
  const layerRef = useRef<HTMLElement | null>(null);
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const launcherRef = useRef<HTMLButtonElement | null>(null);
  const pillRef = useRef<HTMLButtonElement | null>(null);
  const conversationHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const lastConversationFocusRef = useRef<string | null>(null);
  const dragRef = useRef<{ pointerId: number; startX: number; startWidth: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  const suppressPillFocusRef = useRef(false);

  const endDrag = useCallback((pointerId?: number, captureTarget?: Element | null) => {
    const drag = dragRef.current;
    if (drag === null) return;
    if (pointerId !== undefined && drag.pointerId !== pointerId) return;
    dragRef.current = null;
    setDragging(false);
    if (captureTarget !== null && captureTarget !== undefined) {
      try {
        captureTarget.releasePointerCapture(drag.pointerId);
      } catch {
        // Already released or unsupported (jsdom).
      }
    }
  }, []);

  useEffect(() => {
    const onBlur = () => { endDrag(); };
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('blur', onBlur);
      // Keep the last valid clamped width already written by pointer moves.
      dragRef.current = null;
    };
  }, [endDrag]);

  const listQuery = useChatThreadList(subjectKey, everOpened);
  const threads = useMemo(() => flattenThreadPages(listQuery.data), [listQuery.data]);
  const selectionId = selection?.id ?? null;

  const detailId = selection?.kind === 'thread'
    ? selection.id
    : selection === null && missingThreadId === null && persistedDraftThreadId === null
      ? persistedSelected
      : null;
  const detailQuery = useChatThreadDetail(subjectKey, detailId, everOpened);

  // ── Selection resolution: last live selection → most recent → fresh draft ──
  useEffect(() => {
    if (!everOpened) return;
    if (selection !== null || missingThreadId !== null) return;
    // The active unsaved draft owns its UUID across reload. Restore it before
    // looking at the persisted list-backed selection, the first listed thread
    // or a fresh draft: its pending request key is filed under this UUID.
    if (persistedDraftThreadId !== null) {
      useChatLayerStore.getState().selectDraft(persistedDraftThreadId);
      return;
    }
    if (persistedSelected !== null) {
      if (detailQuery.isError) {
        if (isNotFound(detailQuery.error)) {
          useChatLayerStore.getState().markMissing(persistedSelected);
          useChatSessionStore.getState().removeThread(persistedSelected);
          removeThreadFromCaches(queryClient, subjectKey, persistedSelected);
          void queryClient.invalidateQueries({ queryKey: chatThreadsQueryKey(subjectKey) });
        }
        return;
      }
      if (detailQuery.data !== undefined && detailQuery.data.thread_id === persistedSelected) {
        useChatLayerStore.getState().selectThread(persistedSelected);
      }
      return;
    }
    if (listQuery.isPending) return;
    if (listQuery.isError) return;
    if (threads.length === 0) {
      useChatLayerStore.getState().selectDraft();
    } else {
      const first = threads[0];
      if (first !== undefined) {
        useChatLayerStore.getState().selectThread(first.thread_id);
        useChatSessionStore.getState().selectThread(first.thread_id);
      }
    }
  }, [
    everOpened, selection, missingThreadId, persistedSelected, persistedDraftThreadId,
    detailQuery.isError, detailQuery.error, detailQuery.data, listQuery.isPending,
    listQuery.isError, listQuery.data, threads, queryClient, subjectKey,
  ]);

  useEffect(() => {
    lastConversationFocusRef.current = null;
  }, [selectionId]);

  // ── Selection handlers ──
  const handleSelectThread = useCallback((id: string) => {
    queryClient.removeQueries({ queryKey: chatThreadQueryKey(subjectKey, id) });
    useChatLayerStore.getState().selectThread(id);
    useChatSessionStore.getState().selectThread(id);
  }, [queryClient, subjectKey]);

  const handleNewChat = useCallback(() => {
    useChatLayerStore.getState().selectDraft();
  }, []);

  const handleThreadMissing = useCallback((
    id: string,
    expectedSelection?: ChatLayerSelection | null,
  ) => {
    const layer = useChatLayerStore.getState();
    if (expectedSelection !== undefined && layer.selection !== expectedSelection) return;
    const selectionStillRelevant = layer.selection?.id === id
      || layer.missingThreadId === id
      || (layer.selection === null
        && useChatSessionStore.getState().selectedThreadId === id);
    if (!selectionStillRelevant) return;
    useChatSessionStore.getState().removeThread(id);
    removeThreadFromCaches(queryClient, subjectKey, id);
    layer.markMissing(id);
    void queryClient.invalidateQueries({ queryKey: chatThreadsQueryKey(subjectKey) });
  }, [queryClient, subjectKey]);

  useEffect(() => {
    if (selection?.kind !== 'thread') return;
    if (detailId !== selection.id) return;
    if (!detailQuery.isError || !isNotFound(detailQuery.error)) return;
    handleThreadMissing(selection.id);
  }, [selection, detailId, detailQuery.isError, detailQuery.error, handleThreadMissing]);

  const handleThreadDeleted = useCallback((id: string) => {
    useChatSessionStore.getState().removeThread(id);
    const layer = useChatLayerStore.getState();
    const after = flattenThreadPages(
      queryClient.getQueryData<InfiniteData<ChatThreadListPage>>(chatThreadsQueryKey(subjectKey)),
    );
    if (layer.selection?.id === id || layer.missingThreadId === id) {
      const next = after.find((thread) => thread.thread_id !== id);
      if (next !== undefined) {
        layer.selectThread(next.thread_id);
        useChatSessionStore.getState().selectThread(next.thread_id);
      } else {
        layer.selectDraft();
      }
    }
    void queryClient.invalidateQueries({ queryKey: chatThreadsQueryKey(subjectKey) });
  }, [queryClient, subjectKey]);

  const handleThreadAdmitted = useCallback((id: string) => {
    const layer = useChatLayerStore.getState();
    if (layer.selection?.kind !== 'draft' || layer.selection.id !== id || layer.draftThreadId !== id) {
      // A late admission from an abandoned draft must never reselect the old
      // thread, overwrite the fresh draft pointer or paint into the fresh
      // draft. Its server-admitted row may still appear from the authoritative
      // directory refresh.
      void queryClient.invalidateQueries({ queryKey: chatThreadsQueryKey(subjectKey) });
      return;
    }
    const detailKey = chatThreadQueryKey(subjectKey, id);
    if (queryClient.getQueryData<ChatThreadSummary>(detailKey)?.thread_id !== id) {
      queryClient.setQueryData<ChatThreadSummary>(detailKey, provisionalAdmittedThread(id));
    }
    layer.admitDraft(id);
    useChatSessionStore.getState().selectThread(id);
    void queryClient.invalidateQueries({ queryKey: chatThreadsQueryKey(subjectKey) });
  }, [queryClient, subjectKey]);

  const handleRunEnded = useCallback((id: string) => {
    void queryClient.invalidateQueries({ queryKey: chatThreadsQueryKey(subjectKey) });
    void queryClient.invalidateQueries({ queryKey: chatThreadQueryKey(subjectKey, id) });
  }, [queryClient, subjectKey]);

  // ── Refresh triggers ──
  const previousPhaseRef = useRef(phase);
  useEffect(() => {
    const previous = previousPhaseRef.current;
    previousPhaseRef.current = phase;
    if (phase === 'summoned' && previous !== 'summoned' && everOpened) {
      void listQuery.refetch();
    }
  }, [phase, everOpened, listQuery]);

  useEffect(() => {
    if (phase !== 'summoned') return undefined;
    const refresh = () => {
      void listQuery.refetch();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [phase, listQuery]);

  useEffect(() => {
    if (!isPhone && historyOpen && renamingThreadId === null) {
      useChatLayerStore.getState().setHistoryOpen(false);
    }
  }, [isPhone, historyOpen, renamingThreadId]);

  // ── Focus ownership ──
  useEffect(() => {
    if (phase === 'summoned') {
      if (useChatLayerStore.getState().selection === null) {
        requestAnimationFrame(() => headingRef.current?.focus());
      }
    } else if (phase === 'minimized') {
      if (suppressPillFocusRef.current) {
        suppressPillFocusRef.current = false;
        return;
      }
      requestAnimationFrame(() => pillRef.current?.focus());
    } else if (everOpened) {
      requestAnimationFrame(() => launcherRef.current?.focus());
    }
  }, [phase, everOpened]);

  useEffect(() => {
    if (phase !== 'summoned' || historyOpen) {
      lastConversationFocusRef.current = null;
      return undefined;
    }
    const key = selection !== null
      ? `${selection.kind}:${selection.id}`
      : missingThreadId !== null ? `missing:${missingThreadId}` : 'resolving';
    if (lastConversationFocusRef.current === key) return undefined;
    lastConversationFocusRef.current = key;
    const frame = requestAnimationFrame(() => conversationHeadingRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [phase, historyOpen, selection, missingThreadId, detailId]);

  // ── Ctrl+/ summon accelerator (focus not editable, no modal open) ──
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat) return;
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      if (event.key !== '/' && event.code !== 'Slash') return;
      const target = event.target;
      if (target instanceof HTMLElement
        && (target.isContentEditable || target.closest('input, textarea, select') !== null)) return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"]') !== null) return;
      event.preventDefault();
      useChatLayerStore.getState().summon();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // ── Escape order: menu → Dialog → rename → phone history → dismiss ──
  useEffect(() => {
    if (phase !== 'summoned') return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (document.querySelector('[role="menu"], [role="listbox"]') !== null) return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"], [aria-modal="true"]') !== null) return;
      const insideLayer = layerRef.current?.contains(document.activeElement) === true;
      const phone = isPhoneRef.current;
      if (!phone && !insideLayer) return;
      const layer = useChatLayerStore.getState();
      if (layer.renamingThreadId !== null) {
        event.preventDefault();
        event.stopPropagation();
        layer.beginRename(null);
        return;
      }
      if (phone && layer.historyOpen) {
        event.preventDefault();
        event.stopPropagation();
        layer.setHistoryOpen(false);
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      layer.dismiss();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [phase]);

  // ── Desktop outside pointerdown: minimize to the pill, not dismiss ──
  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (event.defaultPrevented) return;
      if (event.button !== 0 || event.isPrimary === false) return;
      const layer = useChatLayerStore.getState();
      if (layer.phase !== 'summoned' || layer.desktopMaximized) return;
      if (isPhoneRef.current) return;
      const target = event.target;
      if (!(target instanceof Element)) return;
      const root = layerRef.current;
      if (root === null || root.contains(target)) return;
      if (target.closest('[data-slot="workbench-shell"]') === null) return;
      if (target.closest(
        '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [data-slot="dialog-overlay"]',
      ) !== null) return;
      suppressPillFocusRef.current = true;
      layer.minimize();
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => window.removeEventListener('pointerdown', onPointerDown, true);
  }, []);

  // ── Android Back entry, after Dialogs/official overlays, before route pop ──
  useEffect(() => {
    if (phase !== 'summoned') return undefined;
    return registerChatLayerBack(() => {
      const layer = useChatLayerStore.getState();
      if (layer.renamingThreadId !== null) {
        layer.beginRename(null);
        return true;
      }
      if (isPhoneRef.current && layer.historyOpen) {
        layer.setHistoryOpen(false);
        return true;
      }
      layer.dismiss();
      return true;
    });
  }, [phase]);

  const selectedIdForStatus = selection?.id ?? missingThreadId;
  const running = selectedIdForStatus === null ? false : runningByThread[selectedIdForStatus] === true;

  const headingText = missingThreadId !== null
    ? 'Chat unavailable'
    : selection?.kind === 'draft'
      ? 'New chat'
      : selection?.kind === 'thread' && detailQuery.data?.thread_id === selection.id
        ? detailQuery.data.title
        : 'Chat';

  const liveStatus = (() => {
    if (missingThreadId !== null) return null;
    if (selection === null) return null;
    if (running) return 'Working';
    if (selection.kind === 'thread' && detailQuery.data?.thread_id === selection.id) {
      return runStatusLabel(detailQuery.data.latest_reply?.status);
    }
    return null;
  })();

  let pane: ReactNode;
  if (checkpointMemoryGate === 'update-required') {
    pane = (
      <PaneMessage title="Update the app to keep using Stylist.">
        <p className="text-muted-foreground text-sm">
          This version cannot open the new Stylist chat. Install the latest update to continue.
        </p>
        <Button type="button" variant="outline" size="sm" className={COARSE_TARGET} onClick={() => { void refreshChatCapabilities(); }}>
          Check again
        </Button>
      </PaneMessage>
    );
  } else if (checkpointMemoryGate !== 'enabled') {
    pane = (
      <PaneMessage title="Stylist is unavailable">
        <p className="text-muted-foreground text-sm">
          Stylist isn’t available right now. Refresh to check again.
        </p>
        <Button type="button" variant="outline" size="sm" className={COARSE_TARGET} onClick={() => { void refreshChatCapabilities(); }}>
          Refresh
        </Button>
      </PaneMessage>
    );
  } else if (missingThreadId !== null) {
    pane = (
      <div className="flex flex-col items-start gap-3 p-4" data-slot="missing-chat">
        <p className="text-sm">This chat is no longer available.</p>
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className={COARSE_TARGET}
            onClick={() => useChatLayerStore.getState().setHistoryOpen(true)}
          >
            Back to chats
          </Button>
          <Button type="button" size="sm" className={COARSE_TARGET} onClick={handleNewChat}>
            New chat
          </Button>
        </div>
      </div>
    );
  } else if (selection === null) {
    if (persistedSelected !== null && detailQuery.isError && !isNotFound(detailQuery.error)) {
      pane = (
        <PaneMessage title="Couldn't load this chat.">
          <Button type="button" variant="outline" size="sm" className={COARSE_TARGET} onClick={() => { void detailQuery.refetch(); }}>
            Retry
          </Button>
        </PaneMessage>
      );
    } else if (persistedSelected === null && listQuery.isError) {
      pane = (
        <PaneMessage title="Couldn't load your chats.">
          <Button type="button" variant="outline" size="sm" className={COARSE_TARGET} onClick={() => { void listQuery.refetch(); }}>
            Retry
          </Button>
        </PaneMessage>
      );
    } else if (persistedSelected === null && listQuery.isPending) {
      pane = (
        <p role="status" className="text-muted-foreground p-4 text-sm">Loading chats…</p>
      );
    } else {
      pane = (
        <p role="status" className="text-muted-foreground p-4 text-sm">Loading this chat…</p>
      );
    }
  } else if (selection.kind === 'draft') {
    pane = (
      <SessionConversation
        key={selection.id}
        threadId={selection.id}
        isDraft
        initialComposerText={composerDrafts[selection.id] ?? ''}
        onComposerTextChange={(text) => { useChatLayerStore.getState().setComposerDraft(selection.id, text); }}
        onRunningChange={(nextRunning) => {
          useChatLayerStore.getState().setRunning(selection.id, nextRunning);
        }}
        onRunEnded={() => handleRunEnded(selection.id)}
        onMissingThread={() => handleThreadMissing(selection.id, selection)}
        onAdmitted={() => handleThreadAdmitted(selection.id)}
      />
    );
  } else if (detailQuery.isError && !isNotFound(detailQuery.error)) {
    pane = (
      <PaneMessage title="Couldn't load this chat.">
        <Button type="button" variant="outline" size="sm" className={COARSE_TARGET} onClick={() => { void detailQuery.refetch(); }}>
          Retry
        </Button>
      </PaneMessage>
    );
  } else if (!detailQuery.isSuccess || detailQuery.data?.thread_id !== selection.id) {
    pane = (
      <p role="status" className="text-muted-foreground p-4 text-sm">Loading this chat…</p>
    );
  } else {
    pane = (
      <SessionConversation
        key={selection.id}
        threadId={selection.id}
        isDraft={false}
        initialComposerText={composerDrafts[selection.id] ?? ''}
        onComposerTextChange={(text) => { useChatLayerStore.getState().setComposerDraft(selection.id, text); }}
        onRunningChange={(nextRunning) => {
          useChatLayerStore.getState().setRunning(selection.id, nextRunning);
        }}
        onRunEnded={() => handleRunEnded(selection.id)}
        onMissingThread={() => handleThreadMissing(selection.id, selection)}
        onAdmitted={() => handleThreadAdmitted(selection.id)}
      />
    );
  }

  const layerSummoned = phase === 'summoned';
  const maxWidth = chatLayerMaxWidth(viewportWidth);
  const appliedWidth = clampChatLayerWidth(desktopWidth, viewportWidth);
  const desktopNormal = !isPhone && !desktopMaximized;
  const updateDesktopWidth = (nextWidth: number) => {
    useChatLayerStore.getState().setDesktopWidth(clampChatLayerWidth(Math.round(nextWidth), viewportWidth));
  };
  const layerStyle = !layerSummoned
    ? { display: 'none' as const }
    : desktopNormal ? { width: `${appliedWidth}px` } : undefined;
  const className = cn(
    'bg-background fixed z-40 flex min-h-0 flex-col overflow-hidden',
    isPhone
      ? 'inset-x-0 top-[4dvh] bottom-0 rounded-t-xl pb-[env(safe-area-inset-bottom)] shadow-lg ring-1 ring-foreground/10'
      : desktopMaximized
        ? 'inset-0 rounded-none'
        : 'top-4 right-4 bottom-4 left-auto rounded-xl shadow-lg ring-1 ring-foreground/10',
  );

  return (
    <>
      {phase === 'closed' ? (
        <AskStylistLauncher
          buttonRef={launcherRef}
          onSummon={() => useChatLayerStore.getState().summon()}
        />
      ) : null}
      {phase === 'minimized' ? (
        <MinimizedPill
          buttonRef={pillRef}
          running={running}
          onReopen={() => useChatLayerStore.getState().summon()}
        />
      ) : null}
      {everOpened ? (
        <section
          ref={layerRef}
          id="stylist-layer"
          data-slot="stylist-layer"
          data-state={phase}
          aria-label="Stylist"
          hidden={!layerSummoned}
          style={layerStyle}
          className={className}
        >
          {desktopNormal ? (
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize Stylist window"
              aria-controls="stylist-layer"
              aria-valuemin={CHAT_LAYER_MIN_WIDTH}
              aria-valuemax={maxWidth}
              aria-valuenow={appliedWidth}
              aria-valuetext={`${appliedWidth} pixels`}
              tabIndex={0}
              data-slot="stylist-resize-grip"
              data-dragging={dragging ? 'true' : 'false'}
              className="group focus-visible:ring-ring absolute inset-y-0 left-0 z-20 flex w-6 cursor-col-resize touch-none items-center justify-center outline-none focus-visible:ring-2 focus-visible:ring-inset"
              onPointerDown={(event) => {
                if (event.button !== 0 || event.isPrimary === false) return;
                event.preventDefault();
                dragRef.current = {
                  pointerId: event.pointerId,
                  startX: event.clientX,
                  startWidth: appliedWidth,
                };
                setDragging(true);
                try {
                  event.currentTarget.setPointerCapture(event.pointerId);
                } catch {
                  // Pointer capture is unavailable in jsdom; the handler still works on the grip.
                }
              }}
              onPointerMove={(event) => {
                const drag = dragRef.current;
                if (drag === null || drag.pointerId !== event.pointerId) return;
                const next = clampChatLayerWidth(
                  drag.startWidth + (drag.startX - event.clientX),
                  viewportWidth,
                );
                if (next !== appliedWidth) updateDesktopWidth(next);
              }}
              onPointerUp={(event) => {
                endDrag(event.pointerId, event.currentTarget);
              }}
              onPointerCancel={(event) => {
                endDrag(event.pointerId);
              }}
              onLostPointerCapture={(event) => {
                endDrag(event.pointerId);
              }}
              onKeyDown={(event) => {
                let next: number | null = null;
                if (event.key === 'ArrowLeft') next = appliedWidth + 16;
                else if (event.key === 'ArrowRight') next = appliedWidth - 16;
                else if (event.key === 'Home') next = CHAT_LAYER_MIN_WIDTH;
                else if (event.key === 'End') next = maxWidth;
                if (next === null) return;
                event.preventDefault();
                updateDesktopWidth(next);
              }}
            >
              <span
                aria-hidden="true"
                data-slot="stylist-resize-handle"
                className={cn(
                  'block rounded-full transition-[height,width,background-color] duration-150 ease-out motion-reduce:transition-none',
                  dragging
                    ? 'bg-foreground/80 h-20 w-2.5'
                    : 'bg-muted-foreground/40 group-hover:bg-muted-foreground/75 group-focus-visible:bg-foreground/75 h-10 w-1 group-hover:h-14 group-hover:w-2 group-focus-visible:h-16 group-focus-visible:w-2.5',
                )}
              />
            </div>
          ) : null}
          <header
            data-slot="stylist-layer-header"
            className={cn('flex shrink-0 flex-col gap-1 border-b px-3 py-2', desktopNormal && 'pl-6')}
          >
            <div className="flex min-w-0 items-center gap-1">
              <div className="flex min-w-0 flex-1 items-center gap-1.5">
                <SparklesIcon aria-hidden="true" className="size-4 shrink-0" />
                <h2
                  ref={headingRef}
                  tabIndex={-1}
                  className="min-w-0 truncate text-sm font-semibold outline-none"
                >
                  Stylist
                </h2>
              </div>
              {isPhone ? (
                <>
                  <LayerIconButton
                    label="History"
                    pressed={historyOpen}
                    onClick={() => {
                      const next = !useChatLayerStore.getState().historyOpen;
                      useChatLayerStore.getState().setHistoryOpen(next);
                      if (next) {
                        void listQuery.refetch();
                      }
                    }}
                  >
                    <HistoryIcon aria-hidden="true" />
                  </LayerIconButton>
                  <LayerIconButton label="New chat" onClick={handleNewChat}>
                    <SquarePenIcon aria-hidden="true" />
                  </LayerIconButton>
                  <LayerIconButton
                    label="Minimize"
                    onClick={() => useChatLayerStore.getState().minimize()}
                  >
                    <ChevronDownIcon aria-hidden="true" />
                  </LayerIconButton>
                  <LayerIconButton
                    label="Close Stylist"
                    onClick={() => useChatLayerStore.getState().close()}
                  >
                    <XIcon aria-hidden="true" />
                  </LayerIconButton>
                </>
              ) : (
                <>
                  <LayerIconButton
                    label={desktopMaximized ? 'Restore Stylist window' : 'Maximize Stylist window'}
                    pressed={desktopMaximized}
                    onClick={() => {
                      useChatLayerStore.getState().setDesktopMaximized(!useChatLayerStore.getState().desktopMaximized);
                    }}
                  >
                    {desktopMaximized
                      ? <Minimize2Icon aria-hidden="true" />
                      : <Maximize2Icon aria-hidden="true" />}
                  </LayerIconButton>
                  <LayerIconButton
                    label="Minimize"
                    onClick={() => useChatLayerStore.getState().minimize()}
                  >
                    <MinusIcon aria-hidden="true" />
                  </LayerIconButton>
                  <LayerIconButton
                    label="Close Stylist"
                    onClick={() => useChatLayerStore.getState().close()}
                  >
                    <XIcon aria-hidden="true" />
                  </LayerIconButton>
                </>
              )}
            </div>
            {layerSummoned ? (
              <div className="flex min-w-0">
                <FutureContextChip />
              </div>
            ) : null}
          </header>

          {notice === null ? null : (
            <p
              role="status"
              data-slot="stylist-notice"
              className={cn('shrink-0 border-b px-3 py-2 text-xs', desktopNormal && 'pl-6')}
            >
              {notice}
            </p>
          )}

          <div className="flex min-h-0 flex-1">
            <div
              data-slot="stylist-history-surface"
              className={cn(
                'min-h-0 w-full min-w-0 flex-col md:flex md:w-[272px] md:shrink-0 md:border-r',
                desktopNormal && 'pl-6',
                historyOpen ? 'flex' : 'hidden',
              )}
            >
              <ChatDirectory
                variant={isPhone ? 'view' : 'column'}
                subjectKey={subjectKey}
                threads={threads}
                listLoading={listQuery.isPending}
                listError={listQuery.isError && !listQuery.isFetchNextPageError}
                hasNextPage={listQuery.hasNextPage === true}
                loadingMore={listQuery.isFetchingNextPage}
                loadMoreError={listQuery.isFetchNextPageError}
                onRetryList={() => { void listQuery.refetch(); }}
                onRefresh={() => {
                  void listQuery.refetch();
                }}
                onShowMore={() => { void listQuery.fetchNextPage(); }}
                onNewChat={handleNewChat}
                onSelectThread={handleSelectThread}
                onBackToChat={() => useChatLayerStore.getState().setHistoryOpen(false)}
                onThreadMissing={handleThreadMissing}
                onThreadDeleted={handleThreadDeleted}
              />
            </div>

            <div
              data-slot="stylist-conversation-pane"
              className={cn(
                'flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden',
                isPhone && historyOpen ? 'hidden md:flex' : 'flex',
              )}
            >
              <div
                data-slot="stylist-conversation-header"
                className="flex min-w-0 shrink-0 items-center gap-2 border-b px-3 py-2"
              >
                <h3
                  ref={conversationHeadingRef}
                  tabIndex={-1}
                  data-slot="conversation-title"
                  className="min-w-0 flex-1 truncate text-sm font-medium outline-none"
                >
                  {headingText}
                </h3>
                {liveStatus === null ? null : (
                  <span
                    data-slot="conversation-status"
                    className="text-muted-foreground inline-flex shrink-0 items-center gap-1 text-xs"
                  >
                    {running ? (
                      <Loader2Icon aria-hidden="true" className="size-3 animate-spin motion-reduce:animate-none" />
                    ) : null}
                    {liveStatus}
                  </span>
                )}
              </div>
              <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
                {pane}
              </div>
            </div>
          </div>
        </section>
      ) : null}
    </>
  );
}
