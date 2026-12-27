import { create } from 'zustand';
import { useChatSessionStore } from './chatSessionStore';

// The summoned Stylist layer's transient app-shell memory (ADR-0053 §1, §9).
//
// Open / minimized / closed, the phone history subview, the fresh unsaved
// draft and each conversation's in-memory composer draft live for this signed-in
// document only; no message text or composer draft is persisted. The active
// unsaved New chat draft UUID is the one exception: it is kept in the
// per-subject chat-session record (identity only, never in a URL), so a reload
// can reopen the same draft and find its pending request key. A reload starts
// closed; that per-subject record restores the thread or active draft.

export type ChatLayerPhase = 'closed' | 'summoned' | 'minimized';

/** Desktop-only window bounds (ADR-0053 §resize/maximize). */
export const CHAT_LAYER_MIN_WIDTH = 640;
export const CHAT_LAYER_MAX_WIDTH = 1120;
export const CHAT_LAYER_DEFAULT_WIDTH = 800;

/** The computed desktop upper bound at a viewport width. */
export function chatLayerMaxWidth(viewportWidth: number): number {
  return Math.max(CHAT_LAYER_MIN_WIDTH, Math.min(CHAT_LAYER_MAX_WIDTH, viewportWidth - 32 - 240));
}

/** Clamp a chosen normal width into the current viewport's allowed range. */
export function clampChatLayerWidth(width: number, viewportWidth: number): number {
  return Math.min(Math.max(width, CHAT_LAYER_MIN_WIDTH), chatLayerMaxWidth(viewportWidth));
}

export interface ChatLayerSelection {
  readonly kind: 'thread' | 'draft';
  readonly id: string;
}

export interface ChatLayerState {
  phase: ChatLayerPhase;
  /** Whether the layer has ever been opened in this document (lazy first mount). */
  everOpened: boolean;
  /** Phone-only HistoryView subview; the conversation stays retained behind it. */
  historyOpen: boolean;
  selection: ChatLayerSelection | null;
  /** A list-backed selection whose detail read returned 404 (explicit missing state). */
  missingThreadId: string | null;
  /** The one unsaved New chat draft UUID, restored/persisted through the per-subject chat session record until its first admitted turn. */
  draftThreadId: string | null;
  /** Per-thread composer text drafts (memory-only). */
  composerDrafts: Record<string, string>;
  /** The selected conversation's run status reported by the mounted runtime. */
  runningByThread: Record<string, boolean>;
  /** Whether the Cleanup issues panel is open in the history surface. */
  cleanupOpen: boolean;
  /** The row whose inline rename editor is open (transient, memory-only). */
  renamingThreadId: string | null;
  /** The row whose official DropdownMenu is open (transient, memory-only). */
  openMenuThreadId: string | null;
  /** Layer-level transient notice (e.g. the exact delete-success copy). */
  notice: string | null;
  /** Desktop-only chosen normal width; memory-only session state. */
  desktopWidth: number;
  /** Desktop-only Maximize/Restore flag; memory-only session state. */
  desktopMaximized: boolean;
  summon: () => void;
  minimize: () => void;
  dismiss: () => void;
  setHistoryOpen: (open: boolean) => void;
  selectThread: (id: string) => void;
  /** Select a draft, optionally restoring the persisted UUID instead of minting one. */
  selectDraft: (restoredId?: string) => void;
  /** A draft's first turn was admitted: it is a list-backed conversation now. */
  admitDraft: (id: string) => void;
  markMissing: (id: string) => void;
  setComposerDraft: (id: string, text: string) => void;
  setRunning: (id: string, running: boolean) => void;
  setCleanupOpen: (open: boolean) => void;
  beginRename: (id: string | null) => void;
  setOpenMenuThreadId: (id: string | null) => void;
  setNotice: (notice: string | null) => void;
  setDesktopWidth: (width: number) => void;
  setDesktopMaximized: (maximized: boolean) => void;
  reset: () => void;
}

const CLOSED = {
  phase: 'closed' as ChatLayerPhase,
  everOpened: false,
  historyOpen: false,
  selection: null as ChatLayerSelection | null,
  missingThreadId: null as string | null,
  draftThreadId: null as string | null,
  composerDrafts: {} as Record<string, string>,
    runningByThread: {} as Record<string, boolean>,
  cleanupOpen: false,
  renamingThreadId: null as string | null,
  openMenuThreadId: null as string | null,
  notice: null as string | null,
  desktopWidth: CHAT_LAYER_DEFAULT_WIDTH,
  desktopMaximized: false,
};

function mintDraftId(): string {
  return crypto.randomUUID().toLowerCase();
}

export const useChatLayerStore = create<ChatLayerState>((set, get) => ({
  ...CLOSED,

  summon: () => {
    const state = get();
    if (state.phase === 'summoned') return;
    set({ phase: 'summoned', everOpened: true });
  },

  minimize: () => {
    if (get().phase !== 'summoned') return;
    set({ phase: 'minimized', historyOpen: false, cleanupOpen: false, renamingThreadId: null, openMenuThreadId: null });
  },

  dismiss: () => {
    set({ phase: 'closed', historyOpen: false, cleanupOpen: false, renamingThreadId: null, openMenuThreadId: null });
  },

  setHistoryOpen: (open) => {
    set({ historyOpen: open });
    if (open) set({ cleanupOpen: false });
  },

  selectThread: (id) => {
    set({
      selection: { kind: 'thread', id },
      missingThreadId: null,
      historyOpen: false,
      cleanupOpen: false,
      renamingThreadId: null,
      openMenuThreadId: null,
    });
    // A list-backed selection replaces any active draft in the persisted record.
    useChatSessionStore.getState().selectThread(id);
  },

  selectDraft: (restoredId) => {
    const existing = get().draftThreadId;
    const id = restoredId ?? existing ?? mintDraftId();
    set({
      draftThreadId: id,
      selection: { kind: 'draft', id },
      missingThreadId: null,
      historyOpen: false,
      cleanupOpen: false,
      renamingThreadId: null,
      openMenuThreadId: null,
    });
    // Only the conversation UUID is persisted; the composer text stays memory-only.
    useChatSessionStore.getState().selectDraft(id);
  },

  admitDraft: (id) => {
    const state = get();
    const wasSelectedDraft = state.selection?.kind === 'draft' && state.selection.id === id;
    set({
      selection: wasSelectedDraft
        ? { kind: 'thread', id }
        : state.selection,
      draftThreadId: state.draftThreadId === id ? null : state.draftThreadId,
      missingThreadId: state.missingThreadId === id ? null : state.missingThreadId,
    });
    // It is a list-backed thread now: selection persists as that thread and
    // the active-draft record is cleared.
    if (wasSelectedDraft) useChatSessionStore.getState().selectThread(id);
  },

  markMissing: (id) => {
    set({
      missingThreadId: id,
      selection: null,
      historyOpen: false,
      cleanupOpen: false,
    });
  },

  setComposerDraft: (id, text) => {
    const drafts = { ...get().composerDrafts };
    if (text === '') delete drafts[id];
    else drafts[id] = text;
    set({ composerDrafts: drafts });
  },

  setRunning: (id, running) => {
    const current = get().runningByThread;
    if (current[id] === running) return;
    const next = { ...current };
    if (running) next[id] = true;
    else delete next[id];
    set({ runningByThread: next });
  },


  setCleanupOpen: (open) => {
    set({ cleanupOpen: open });
  },

  beginRename: (id) => {
    set({ renamingThreadId: id });
  },

  setOpenMenuThreadId: (id) => {
    set({ openMenuThreadId: id });
  },


  setNotice: (notice) => {
    set({ notice });
  },

  setDesktopWidth: (width) => {
    set({ desktopWidth: width });
  },

  setDesktopMaximized: (maximized) => {
    set({ desktopMaximized: maximized });
  },

  reset: () => {
    set({
      ...CLOSED,
      composerDrafts: {},
      runningByThread: {},
      renamingThreadId: null,
      openMenuThreadId: null,
      notice: null,
      desktopWidth: CHAT_LAYER_DEFAULT_WIDTH,
      desktopMaximized: false,
    });
  },
}));
