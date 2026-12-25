import { useChatSessionStore } from '../../store/chatSessionStore';
import { useChatLayerStore } from '../../store/chatLayerStore';

// The app-owned conversation runtime reads and writes its recovery pointers
// through this narrow seam. The #517 summoned layer binds it to one thread's
// entry of the per-subject v4 record, so selecting another thread can never
// read or write this thread's pointer. There is no legacy production page.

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
    hasConversation: () => {
      if (!options.isDraft) return true;
      // A draft's first admitted turn writes its durable run pointer at
      // RUN_STARTED and the layer moves the selection to `thread`. The host is
      // stable across that transition, so the answer must read live state:
      // after admission the same thread id is a persisted conversation whose
      // tree 404 is a missing thread, not an empty draft.
      const pointer = useChatSessionStore.getState().pointers[threadId];
      if ((pointer?.durableRunId ?? null) !== null) return true;
      const selection = useChatLayerStore.getState().selection;
      return selection?.kind === 'thread' && selection.id === threadId;
    },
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
