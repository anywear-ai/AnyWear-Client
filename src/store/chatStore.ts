import { create } from 'zustand';
import { persist } from 'zustand/middleware';

import type { ApprovalOutcome } from '../lib/chat-approvals';

// The chat surface's run pointer and preferences, in one persisted store.
//
// What is persisted is the pointer, never the transcript: the run's event log is
// the only copy of the answer, and a reload rebuilds it by reading the replay
// from `after_seq=0`. Persisting parts as well would leave two copies that can
// disagree after a crash.
//
// `requestId` is persisted with the rest of the pointer because re-posting it is
// the only request that wakes a run parked in `awaiting_grant`; a different value
// is refused with `409 run_active`.
//
// `decidedApprovals` is the other half of the pointer: one sentence per approval
// this surface has been told about, never a message part. It lets a rebuilt card
// render the decision a replay cannot yet show, and it is cleared with the run it
// belongs to.

/** The single `localStorage` key the chat surface owns. */
export const CHAT_STORAGE_KEY = 'anywear-chat';

/** The conversation id shape the agent accepts without silently minting a new one. */
export const CONVERSATION_ID_PATTERN = /^[0-9a-f-]{36}$/;

export interface ChatStoreState {
  /** Whether agent reasoning is rendered. On by default: progress is visible, reasoning text is not. */
  thinkingVisible: boolean;
  /** The conversation this surface is in. */
  conversationId: string | null;
  /** The run to reattach to. */
  runId: string | null;
  /** The idempotency key of the current turn. */
  requestId: string | null;
  /** The highest frame `id:` applied, never a count. */
  lastAppliedSeq: number;
  /** The approvals still waiting on a person. */
  pendingApprovalIds: string[];
  /** The decisions this surface has been told about, keyed by `approvalId`. */
  decidedApprovals: Record<string, ApprovalOutcome>;
  toggleThinking: () => void;
  /** The current conversation id, minted as a lowercase UUID when absent or malformed. */
  ensureConversationId: () => string;
  setConversationId: (id: string | null) => void;
  setRunId: (id: string | null) => void;
  setRequestId: (id: string | null) => void;
  setLastAppliedSeq: (seq: number) => void;
  setPendingApprovalIds: (ids: string[]) => void;
  /** Records one settled decision, so a rebuilt card can render it. */
  setDecidedApproval: (approvalId: string, outcome: ApprovalOutcome) => void;
  /** Forgets every recorded decision; the next turn's cards are all live questions. */
  clearDecidedApprovals: () => void;
  /** Clears the run pointer and keeps the conversation and the preference. */
  resetConversation: () => void;
}

/** The fields that survive a reload. */
export type ChatPersistedState = Pick<
  ChatStoreState,
  | 'thinkingVisible'
  | 'conversationId'
  | 'runId'
  | 'requestId'
  | 'lastAppliedSeq'
  | 'pendingApprovalIds'
  | 'decidedApprovals'
>;

export const useChatStore = create<ChatStoreState>()(
  persist<ChatStoreState, [], [], ChatPersistedState>(
    (set, get) => ({
      thinkingVisible: true,
      conversationId: null,
      runId: null,
      requestId: null,
      lastAppliedSeq: 0,
      pendingApprovalIds: [],
      decidedApprovals: {},

      toggleThinking: () => {
        set((state) => ({ thinkingVisible: !state.thinkingVisible }));
      },

      ensureConversationId: () => {
        const current = get().conversationId;
        if (current !== null && CONVERSATION_ID_PATTERN.test(current)) return current;
        // Lowercase on purpose: any other string makes the agent mint a different
        // conversation without an error.
        const created = crypto.randomUUID().toLowerCase();
        set({ conversationId: created });
        return created;
      },

      setConversationId: (id) => {
        set({ conversationId: id });
      },
      setRunId: (id) => {
        set({ runId: id });
      },
      setRequestId: (id) => {
        set({ requestId: id });
      },
      setLastAppliedSeq: (seq) => {
        set({ lastAppliedSeq: seq });
      },
      setPendingApprovalIds: (ids) => {
        set({ pendingApprovalIds: ids });
      },
      setDecidedApproval: (approvalId, outcome) => {
        set((state) => ({
          decidedApprovals: { ...state.decidedApprovals, [approvalId]: outcome },
        }));
      },
      clearDecidedApprovals: () => {
        set({ decidedApprovals: {} });
      },

      resetConversation: () => {
        // The conversation and the reasoning preference outlive a reset; the run
        // pointer does not, because the next turn is a different run.
        set({
          runId: null,
          requestId: null,
          lastAppliedSeq: 0,
          pendingApprovalIds: [],
          decidedApprovals: {},
        });
      },
    }),
    {
      name: CHAT_STORAGE_KEY,
      version: 1,
      partialize: (state): ChatPersistedState => ({
        thinkingVisible: state.thinkingVisible,
        conversationId: state.conversationId,
        runId: state.runId,
        requestId: state.requestId,
        lastAppliedSeq: state.lastAppliedSeq,
        pendingApprovalIds: state.pendingApprovalIds,
        decidedApprovals: state.decidedApprovals,
      }),
    },
  ),
);
