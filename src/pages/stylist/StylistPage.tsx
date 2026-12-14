import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  AssistantRuntimeProvider,
  ExportedMessageRepository,
  type ThreadHistoryAdapter,
  type ThreadMessage,
} from '@assistant-ui/react';
import {
  fromAgUiMessages,
  useAgUiRuntime,
  type AgUiAssistantRuntime,
} from '@assistant-ui/react-ag-ui';
import { EventType, type AssistantMessage, type Interrupt } from '@ag-ui/client';

import { Thread } from '../../components/assistant-ui/elements/thread.aui';
import ChatErrorBanner from '../../components/stylist/ChatErrorBanner';
import type { ColdRebuild, JournalEvent } from '../../lib/chat/agent-adapter';
import { interruptsInJournal } from '../../lib/chat/agent-adapter';
import { applyJournalEvent, isParkedPage, type JournalMessageState } from '../../lib/chat/journal-page';
import { AUTHORIZATION_INTERRUPT_REASON, isExpired as isInterruptExpired, openInterrupt } from '../../lib/chat/interrupts';
import { settleUnattachedActionState, withAuthoritativeInterrupts } from '../../lib/chat/local-history';
import { blocksSend, failureFor, type ChatFailure } from '../../lib/chat/failure';
import { useChatStore } from '../../store/chatStore';
import { createStylistAgent } from './stylistAgent';

// The stylist chat surface (`stylist_chat_frontend.md` §4.1, ADR-0048).
//
// The whole visible conversation is the official assistant-ui `Thread` mounted
// from the vendored registry path inside the official
// `AssistantRuntimeProvider`. The app keeps only what official components
// cannot know: the AG-UI agent transport, journal/local-history assembly,
// authoritative approval reconciliation (D22), send admission (`isSendDisabled`)
// and the app error/credential banners (D12).
//
// Path A: official `ToolFallback` owns the approval UI and submits the
// `{approved}` resume. The Client never renders an approval card and never
// builds an approval `resume[]`.

const NO_INTERRUPTS = '';

/** The official welcome suggestions (D8). */
const STYLIST_SUGGESTIONS = [
  { title: 'What should I wear for a date night?', prompt: 'What should I wear for a date night?' },
  { title: 'Find me a casual weekend outfit', prompt: 'Find me a casual weekend outfit' },
  { title: 'I need something warm for a rainy day', prompt: 'I need something warm for a rainy day' },
];

/**
 * The official local history for one authoritative journal read.
 *
 * The parked snapshot's protocol-faithful `toolCalls` stay untouched; the
 * Client adds `metadata.custom.agui.interrupts` only for the gates the
 * authoritative run status and the pending-only approvals read still name.
 */
function localHistory(
  read: Pick<ColdRebuild, 'messages' | 'status' | 'interrupts' | 'approvals'>,
  showThinking: boolean,
): ReturnType<typeof fromAgUiMessages> {
  return settleUnattachedActionState(fromAgUiMessages(
    withAuthoritativeInterrupts(read.messages, {
      status: read.status,
      interrupts: read.interrupts,
      approvals: read.approvals,
    }),
    { showThinking },
  ));
}

/** A suffix can start inside a text block or an already visible call. */
function continuation(
  messages: readonly ThreadMessage[],
  events: readonly JournalEvent[],
  liveTextId: string | undefined,
) {
  const starts = new Set<string>();
  const callStarts = new Set<string>();
  let wireId: string | undefined;
  let owner: ThreadMessage | undefined;
  for (const { payload } of events) {
    const { messageId, toolCallId, type } = payload;
    if (typeof messageId === 'string') {
      if (type === EventType.TEXT_MESSAGE_START) starts.add(messageId);
      if (type === EventType.TEXT_MESSAGE_CONTENT && !starts.has(messageId) && payload.delta) wireId ??= messageId;
    }
    if (typeof toolCallId !== 'string') continue;
    if (type === EventType.TOOL_CALL_START) callStarts.add(toolCallId);
    if ((type === EventType.TOOL_CALL_ARGS || type === EventType.TOOL_CALL_RESULT || type === EventType.TOOL_CALL_END) && !callStarts.has(toolCallId)) {
      owner ??= messages.find((message) => message.role === 'assistant' && message.content.some(
        (part) => part.type === 'tool-call' && part.toolCallId === toolCallId,
      ));
    }
  }
  // The runtime derives its own ids and materializes no part for an empty text
  // buffer, so only the wire message the live stream already painted may be
  // continued. A start that arrived without content left no bubble to seed, and
  // its first replayed content must open a new bubble rather than merge into
  // the previous one.
  if (wireId && !owner && wireId === liveTextId) {
    owner = [...messages].reverse().find((message) => message.role === 'assistant' && message.content.length > 0);
  }
  if (owner?.role !== 'assistant') return undefined;
  const seed: AssistantMessage = {
    role: 'assistant', id: wireId ?? owner.id,
    content: owner.content.map((part) => part.type === 'text' ? part.text : '').join(''),
    toolCalls: owner.content.flatMap((part) => part.type === 'tool-call' && part.result === undefined ? [{
      id: part.toolCallId, type: 'function', function: { name: part.toolName, arguments: part.argsText },
    }] : []),
  };
  return { owner, seed };
}

function paintSuffix(
  runtime: AgUiAssistantRuntime,
  messages: readonly ThreadMessage[],
  events: readonly JournalEvent[],
  showThinking: boolean,
  liveTextId: string | undefined,
): number | undefined {
  const continued = continuation(messages, events, liveTextId);
  let paintedSeq: number | undefined;
  const folded = events.reduce<JournalMessageState>((state, row) => {
    const next = applyJournalEvent(state, row);
    if (next !== state) paintedSeq = row.seq;
    else {
      // Never acknowledge a later row across a gap we could not project.
      const event = row.payload;
      if (event.type === EventType.TOOL_CALL_RESULT
        || ((event.type === EventType.TEXT_MESSAGE_CONTENT || event.type === EventType.TOOL_CALL_ARGS) && event.delta)
        || (event.type === EventType.TOOL_CALL_START && (!event.toolCallId || !event.toolCallName))) {
        throw new Error('Cannot restore the journal content');
      }
    }
    return next;
  }, { messages: continued ? [continued.seed] : [] });
  if (paintedSeq === undefined) return;

  const projected = fromAgUiMessages(folded.messages, { showThinking });
  // A live start whose buffer never materialized a part leaves an empty
  // assistant message in the repository. It paints no bubble, so a repaint
  // keeps only the messages that carry something.
  const kept = messages.filter((message) => message.role !== 'assistant' || message.content.length > 0);
  if (continued) {
    const [replacement, ...added] = projected;
    if (replacement?.role !== 'assistant') throw new Error('Cannot restore the continued message');
    const settled = continued.owner.content.filter((part) => part.type === 'tool-call' && part.result !== undefined);
    const content = typeof replacement.content === 'string'
      ? [{ type: 'text' as const, text: replacement.content }] : replacement.content;
    const updated = { ...replacement, id: continued.owner.id, content: [...content, ...settled] };
    runtime.thread.reset([...kept.map((message) => message === continued.owner ? updated : message), ...added]);
  } else {
    runtime.thread.reset([...kept, ...projected]);
  }
  return paintedSeq;
}

/** Whether the runtime reports a run in progress. A primitive snapshot, so it is stable. */
function useThreadRunning(runtime: AgUiAssistantRuntime): boolean {
  return useSyncExternalStore(
    runtime.thread.subscribe,
    () => runtime.thread.getState().isRunning,
    () => false,
  );
}

/**
 * The pending interrupts the official runtime reports, keyed by identity. The
 * external store compares snapshots by identity, so the string is the snapshot
 * and the array is derived from it in a memo.
 */
function useRuntimePendingInterrupts(runtime: AgUiAssistantRuntime, epoch: number): readonly Interrupt[] {
  const keys = useSyncExternalStore(
    runtime.thread.subscribe,
    () => runtime.unstable_getPendingInterrupts().map((interrupt) => `${interrupt.id}:${interrupt.reason}`).join('|'),
    () => NO_INTERRUPTS,
  );
  const snapshot = keys === NO_INTERRUPTS ? NO_INTERRUPTS : `${keys}#${epoch}`;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => (keys === NO_INTERRUPTS ? [] : runtime.unstable_getPendingInterrupts()), [snapshot, runtime, keys]);
}

/**
 * The `/stylist` page.
 *
 * One full-height column: the app error banner above the official `Thread`.
 */
export default function StylistPage() {
  const thinkingVisible = useChatStore((state) => state.thinkingVisible);
  const [agent] = useState(() => createStylistAgent());
  const [failure, setFailure] = useState<ChatFailure>({ kind: 'none' });
  const [reconnecting, setReconnecting] = useState(false);
  const [epoch, setEpoch] = useState(0);
  const [sendDisabledState, setSendDisabledState] = useState(false);
  const reading = useRef(false);
  const resyncRef = useRef<() => void>(() => {});

  /**
   * The history adapter the official runtime loads once on mount. The cold
   * rebuild reads the journal from `after_seq=0` plus the authoritative run
   * status and `GET /chat/approvals` (pending-only), then assembles the history
   * with Client-side interrupt metadata for still-pending gates (D22).
   */
  const history = useMemo<ThreadHistoryAdapter>(() => ({
    append: async () => undefined,
    load: async () => {
      const durableRunId = useChatStore.getState().durableRunId;
      if (durableRunId === null) return { messages: [] };
      const read = await agent.coldRebuild(durableRunId);
      if (!read.reachable) return { messages: [] };
      agent.adoptCursor(read.lastSeq);
      return ExportedMessageRepository.fromArray(localHistory(read, thinkingVisible));
    },
  }), [agent, thinkingVisible]);

  const runtime = useAgUiRuntime({
    agent,
    showThinking: thinkingVisible,
    isSendDisabled: sendDisabledState,
    suggestions: STYLIST_SUGGESTIONS,
    adapters: { history },
    onError: (error) => {
      const next = failureFor(error);
      if (next.kind !== 'none') {
        setFailure(next);
        // D22: the official runtime clears its pending interrupt before sending
        // and never restores it on failure. Re-read the authoritative journal,
        // run status and pending approvals, then reset/repaint the history.
        resyncRef.current();
      }
    },
  });

  const running = useThreadRunning(runtime);
  const pending = useRuntimePendingInterrupts(runtime, epoch);
  const parked = pending.length > 0;
  const grantPending = pending.some((interrupt) => interrupt.reason === AUTHORIZATION_INTERRUPT_REASON);
  const nextSendDisabled = running || parked || reconnecting || blocksSend(failure);

  // The official runtime takes `isSendDisabled` as an option on each render.
  // The computed value depends on runtime state read after that option is
  // consumed, so mirror it into the next render once it changes. This is
  // React's guarded "adjust state during render" pattern: the condition makes
  // it converge instead of looping.
  if (nextSendDisabled !== sendDisabledState) setSendDisabledState(nextSendDisabled);

  const applyRead = useCallback((read: ColdRebuild): void => {
    agent.adoptCursor(read.lastSeq);
    runtime.thread.reset(localHistory(read, thinkingVisible));
    setEpoch((value) => value + 1);
  }, [agent, runtime, thinkingVisible]);

  /** Re-reads the authoritative state and resets/repaints the official history. */
  const resync = useCallback((): void => {
    const durableRunId = useChatStore.getState().durableRunId;
    if (durableRunId === null) return;
    void agent.coldRebuild(durableRunId).then(
      (read) => {
        if (useChatStore.getState().durableRunId !== durableRunId) return;
        if (!read.reachable) {
          setFailure({ kind: 'disconnected' });
          return;
        }
        applyRead(read);
      },
      () => setFailure({ kind: 'disconnected' }),
    );
  }, [agent, applyRead]);
  useEffect(() => {
    resyncRef.current = resync;
  }, [resync]);

  const repaint = useCallback((durableRunId: string): void => {
    void agent.coldRebuild(durableRunId).then(
      (read) => {
        if (useChatStore.getState().durableRunId !== durableRunId) return;
        if (!read.reachable) {
          setFailure({ kind: 'disconnected' });
          return;
        }
        applyRead(read);
        setFailure({ kind: 'none' });
      },
      () => setFailure({ kind: 'disconnected' }),
    );
  }, [agent, applyRead]);

  const reattach = useCallback((): void => {
    if (failure.kind !== 'conflict') {
      setFailure({ kind: 'none' });
      return;
    }
    agent.clearLatch();
    useChatStore.getState().setDurableRunId(failure.runId);
    repaint(failure.runId);
  }, [agent, failure, repaint]);

  /** Fold the committed tail on a terminator or clean EOF. A park is re-read
   * authoritatively (whole journal + run status + pending approvals). */
  const warmReattach = useCallback(async (): Promise<void> => {
    const durableRunId = useChatStore.getState().durableRunId;
    if (reading.current) return;
    if (durableRunId === null) {
      setFailure({ kind: 'none' });
      return;
    }
    reading.current = true;
    setReconnecting(true);
    try {
      const { messages } = runtime.thread.getState();
      const { events, terminated } = await agent.warmReattach(durableRunId);
      const last = events[events.length - 1];
      const current = runtime.thread.getState();
      if (current.isRunning || current.messages !== messages || useChatStore.getState().durableRunId !== durableRunId) return;
      if (isParkedPage(events) || interruptsInJournal(events).length > 0) {
        const read = await agent.coldRebuild(durableRunId);
        if (!read.reachable) {
          setFailure({ kind: 'disconnected' });
          return;
        }
        applyRead(read);
        setFailure({ kind: 'none' });
        return;
      }
      const paintedSeq = paintSuffix(runtime, messages, events, thinkingVisible, agent.liveTextMessageId);
      if (paintedSeq !== undefined) agent.adoptCursor(paintedSeq);
      setFailure(terminated && last?.kind === EventType.RUN_ERROR ? { kind: 'failed' } : { kind: 'none' });
    } catch {
      // Keep the disconnected banner and cursor for another press.
    } finally {
      reading.current = false;
      setReconnecting(false);
    }
  }, [agent, applyRead, runtime, thinkingVisible]);

  /** The credential park's Continue action: an empty-object authorization resume. */
  const continueAfterGrant = useCallback((): void => {
    const grants = runtime.unstable_getPendingInterrupts().filter(
      (interrupt) => interrupt.reason === AUTHORIZATION_INTERRUPT_REASON
        && !isInterruptExpired(openInterrupt(interrupt)),
    );
    if (grants.length === 0) {
      setFailure({ kind: 'none' });
      return;
    }
    void runtime.unstable_submitInterruptResponses(
      grants.map((grant) => ({ interruptId: grant.id, status: 'resolved' as const, payload: {} })),
    ).then(
      () => setFailure({ kind: 'none' }),
      (error: unknown) => {
        setFailure(failureFor(error));
        resyncRef.current();
      },
    );
  }, [runtime]);

  const parkFailure: ChatFailure = parked
    ? (grantPending ? { kind: 'awaiting_grant' } : { kind: 'awaiting_approval' })
    : { kind: 'none' };
  const shown: ChatFailure = failure.kind === 'none' ? parkFailure : failure;

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <div className="flex min-h-0 flex-1 flex-col gap-4">
        <h1 className="sr-only">Stylist</h1>
        <ChatErrorBanner
          failure={shown}
          onReattach={reattach}
          onRetry={() => { setFailure({ kind: 'none' }); }}
          onReconnect={() => { void warmReattach(); }}
          onContinueGrant={continueAfterGrant}
        />
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <Thread autoFocus={false} />
        </div>
      </div>
    </AssistantRuntimeProvider>
  );
}
