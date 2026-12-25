import { useMemo } from 'react';

import type { ChatPointerHost, ChatPointerSnapshot } from '../../lib/chat/chat-pointer-host';
import { useChatStore } from '../../store/chatStore';
import { StylistConversation } from './StylistPage';
import { recordStylistRuntime } from './stylistRuntimeTestHook';

/**
 * Test-only harness for the conversation coverage. It binds the shared session
 * StylistConversation to the legacy pointer store so the existing runtime,
 * approval, Stop and image cases keep exercising the same conversation code
 * without maintaining a legacy production page or route.
 */
function createLegacyTestPointerHost(): ChatPointerHost {
  const snapshotOf = (state: {
    thinkingVisible: boolean;
    threadId: string | null;
    durableRunId: string | null;
    turnId: string | null;
  }): ChatPointerSnapshot => ({
    thinkingVisible: state.thinkingVisible,
    threadId: state.threadId,
    durableRunId: state.durableRunId,
    turnId: state.turnId,
  });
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

export default function StylistConversationHarness({
  onMissingThread,
}: { readonly onMissingThread?: () => void } = {}) {
  const pointers = useMemo(() => createLegacyTestPointerHost(), []);
  return (
    <StylistConversation
      pointers={pointers}
      {...(onMissingThread === undefined ? {} : { onMissingThread })}
      onRuntime={(runtime) => recordStylistRuntime(runtime)}
    />
  );
}
