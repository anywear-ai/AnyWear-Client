import { useChatSessionStore } from '../../store/chatSessionStore';
import { useChatStore } from '../../store/chatStore';

// The app-owned conversation runtime reads and writes its recovery pointers
// through this narrow seam. The delivered single-thread `/stylist` page binds it
// to the legacy `anywear-chat` store; the #517 summoned layer binds it to one
// thread's entry of the per-subject v4 record, so selecting another thread can
// never read or write this thread's pointer.

export interface ChatPointerSnapshot {
  readonly thinkingVisible: boolean;
  readonly threadId: string | null;
  readonly durableRunId: string | null;
  readonly turnId: string | null;
}

export interface ChatPointerHost {
  /** The conversation this runtime belongs to, minting the legacy id when absent. */
  ensureThreadId(): string;
  getThreadId(): string | null;
  getDurableRunId(): string | null;
  getTurnId(): string | null;
  setDurableRunId(id: string | null): void;
  setTurnId(id: string | null): void;
  /** Clears only the run pointer; the conversation and thinking preference stay. */
  resetConversation(): void;
  getThinkingVisible(): boolean;
  /** Whether the conversation can already have server history. */
  hasConversation(): boolean;
  subscribe(listener: () => void): () => void;
  subscribeTransition(
    listener: (next: ChatPointerSnapshot, previous: ChatPointerSnapshot) => void,
  ): () => void;
}

function snapshotOf(state: {
  thinkingVisible: boolean;
  threadId: string | null;
  durableRunId: string | null;
  turnId: string | null;
}): ChatPointerSnapshot {
  return {
    thinkingVisible: state.thinkingVisible,
    threadId: state.threadId,
    durableRunId: state.durableRunId,
    turnId: state.turnId,
  };
}

/** The delivered `/stylist` page's pointer seam over the legacy store. */
export function createLegacyChatPointerHost(): ChatPointerHost {
  return {
    ensureThreadId: () => useChatStore.getState().ensureThreadId(),
    getThreadId: () => useChatStore.getState().threadId,
    getDurableRunId: () => useChatStore.getState().durableRunId,
    getTurnId: () => useChatStore.getState().turnId,
    setDurableRunId: (id) => useChatStore.getState().setDurableRunId(id),
    setTurnId: (id) => useChatStore.getState().setTurnId(id),
    resetConversation: () => useChatStore.getState().resetConversation(),
    getThinkingVisible: () => useChatStore.getState().thinkingVisible,
    hasConversation: () => {
      const state = useChatStore.getState();
      return state.threadId !== null || state.durableRunId !== null;
    },
    subscribe: (listener) => useChatStore.subscribe(listener),
    subscribeTransition: (listener) => useChatStore.subscribe((state, previous) => {
      listener(snapshotOf(state), snapshotOf(previous));
    }),
  };
}

/**
 * One thread's pointer seam over the per-subject v4 record. Late writers from a
 * previous subject epoch (sign-out, account change, reset) are ignored.
 */
export function createSessionChatPointerHost(
  threadId: string,
  options: { readonly isDraft: boolean },
): ChatPointerHost {
  const epoch = useChatSessionStore.getState().subjectEpoch;
  const current = (): ChatPointerSnapshot => {
    const state = useChatSessionStore.getState();
    const pointer = state.pointers[threadId];
    return {
      thinkingVisible: state.thinkingVisible,
      threadId,
      durableRunId: pointer?.durableRunId ?? null,
      turnId: pointer?.turnId ?? null,
    };
  };
  const write = (patch: { durableRunId?: string | null; turnId?: string | null }): void => {
    if (useChatSessionStore.getState().subjectEpoch !== epoch) return;
    useChatSessionStore.getState().setThreadPointer(threadId, patch);
  };
  return {
    ensureThreadId: () => threadId,
    getThreadId: () => threadId,
    getDurableRunId: () => current().durableRunId,
    getTurnId: () => current().turnId,
    setDurableRunId: (id) => write({ durableRunId: id }),
    setTurnId: (id) => write({ turnId: id }),
    resetConversation: () => write({ durableRunId: null, turnId: null }),
    getThinkingVisible: () => useChatSessionStore.getState().thinkingVisible,
    hasConversation: () => !options.isDraft,
    subscribe: (listener) => useChatSessionStore.subscribe(listener),
    subscribeTransition: (listener) => {
      let previous = current();
      return useChatSessionStore.subscribe(() => {
        const next = current();
        if (next.thinkingVisible === previous.thinkingVisible
          && next.durableRunId === previous.durableRunId
          && next.turnId === previous.turnId) return;
        const before = previous;
        previous = next;
        listener(next, before);
      });
    },
  };
}
