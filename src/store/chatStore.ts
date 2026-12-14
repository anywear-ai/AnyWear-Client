import { create } from 'zustand';
import { persist } from 'zustand/middleware';

// The chat surface's run pointer and preferences, in one persisted store
// (`stylist_chat_frontend.md` §5.1).
//
// What is persisted is the pointer, never the transcript: the run's event
// journal is the only copy of the answer, and a reload rebuilds the parts by
// reading it from `after_seq=0`. Persisting parts as well would leave two copies
// that can disagree after a crash.
//
// D23: `decidedApprovals` / `ApprovalOutcome` are gone. Approval is an official
// in-thread `ToolFallback` gate; the official runtime owns its pending state and
// the authoritative read is the journal plus `GET /chat/approvals` (pending-only,
// T1). The old settled-approval display is not persisted or recreated.
//
// The store carries four fields and no execution state. The sequence cursor
// lives in the agent adapter, and the open interrupts derive from the journal
// and the authoritative pending read; neither is a client value that survives a
// reload, so neither is stored here.

/** The single `localStorage` key the chat surface owns. */
export const CHAT_STORAGE_KEY = 'anywear-chat';

/** The persisted shape's version. Version 3 removed `decidedApprovals`. */
export const CHAT_STORE_VERSION = 3;

/** The conversation id shape the agent accepts without silently minting a new one. */
export const THREAD_ID_PATTERN = /^[0-9a-f-]{36}$/;

export interface ChatStoreState {
  /** Whether agent reasoning is rendered. On by default: progress is visible, reasoning text is not. */
  thinkingVisible: boolean;
  /** The conversation this surface is in; the AG-UI `threadId`. */
  threadId: string | null;
  /** The active durable run (`chat.runs.id`), which the journal read names. */
  durableRunId: string | null;
  /** The client-minted durable turn idempotency key, carried in `forwardedProps.turnId`. */
  turnId: string | null;
  toggleThinking: () => void;
  /** The current thread id, minted as a lowercase UUID when absent or malformed. */
  ensureThreadId: () => string;
  setThreadId: (id: string | null) => void;
  setDurableRunId: (id: string | null) => void;
  setTurnId: (id: string | null) => void;
  /** Clears the run pointer and keeps the conversation and the preference. */
  resetConversation: () => void;
}

/** The fields that survive a reload. */
export type ChatPersistedState = Pick<
  ChatStoreState,
  'thinkingVisible' | 'threadId' | 'durableRunId' | 'turnId'
>;

function textOrNull(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Whatever an older build left in `localStorage`, made harmless.
 *
 * Version 1 stored the same pointer under different names (`conversationId`,
 * `runId`, `requestId`) plus a cursor and a pending-approval list that no longer
 * exist. Version 2 added `decidedApprovals`, which D23 removed: it is dropped on
 * load, never trusted or copied forward. Every field is read by type; anything
 * unknown, malformed or of the wrong type is dropped.
 */
export function migratePersistedState(persisted: unknown, fromVersion: number): ChatPersistedState {
  const source = isRecord(persisted) ? persisted : {};
  const renamed = fromVersion < CHAT_STORE_VERSION
    ? {
      thinkingVisible: source.thinkingVisible,
      threadId: source.threadId ?? source.conversationId,
      durableRunId: source.durableRunId ?? source.runId,
      turnId: source.turnId ?? source.requestId,
    }
    : source;
  return {
    thinkingVisible: typeof renamed.thinkingVisible === 'boolean' ? renamed.thinkingVisible : true,
    threadId: textOrNull(renamed.threadId),
    durableRunId: textOrNull(renamed.durableRunId),
    turnId: textOrNull(renamed.turnId),
  };
}

export const useChatStore = create<ChatStoreState>()(
  persist<ChatStoreState, [], [], ChatPersistedState>(
    (set, get) => ({
      thinkingVisible: true,
      threadId: null,
      durableRunId: null,
      turnId: null,

      toggleThinking: () => {
        set((state) => ({ thinkingVisible: !state.thinkingVisible }));
      },

      ensureThreadId: () => {
        const current = get().threadId;
        if (current !== null && THREAD_ID_PATTERN.test(current)) return current;
        // Lowercase on purpose: any other string makes the agent mint a different
        // conversation without an error.
        const created = crypto.randomUUID().toLowerCase();
        set({ threadId: created });
        return created;
      },

      setThreadId: (id) => {
        set({ threadId: id });
      },
      setDurableRunId: (id) => {
        set({ durableRunId: id });
      },
      setTurnId: (id) => {
        set({ turnId: id });
      },

      resetConversation: () => {
        // The conversation and the reasoning preference outlive a reset; the run
        // pointer does not, because the next turn is a different run.
        set({
          durableRunId: null,
          turnId: null,
        });
      },
    }),
    {
      name: CHAT_STORAGE_KEY,
      version: CHAT_STORE_VERSION,
      migrate: (persisted, version) => migratePersistedState(persisted, version),
      // `migrate` runs only when the stored version differs, so the shape is
      // read by type again on every load: a record this build wrote is still
      // untrusted input, and a hand-edited one must not reach the surface.
      merge: (persisted, current) => ({
        ...current,
        ...migratePersistedState(persisted, CHAT_STORE_VERSION),
      }),
      partialize: (state): ChatPersistedState => ({
        thinkingVisible: state.thinkingVisible,
        threadId: state.threadId,
        durableRunId: state.durableRunId,
        turnId: state.turnId,
      }),
    },
  ),
);
