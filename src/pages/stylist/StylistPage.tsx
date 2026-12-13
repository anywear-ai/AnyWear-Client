import { useCallback, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import {
  AssistantRuntimeProvider,
  ExportedMessageRepository,
  useAuiState,
  type ThreadHistoryAdapter,
  type ThreadMessage,
} from '@assistant-ui/react';
import {
  fromAgUiMessages,
  useAgUiRuntime,
  type AgUiAssistantRuntime,
} from '@assistant-ui/react-ag-ui';
import { EventType, type AssistantMessage, type ResumeEntry } from '@ag-ui/client';

import ChatErrorBanner from '../../components/stylist/ChatErrorBanner';
import ChatInput, { type SendResult } from '../../components/stylist/ChatInput';
import MessageList from '../../components/stylist/MessageList';
import { InterruptCards } from '../../components/stylist/ApprovalCard';
import type { AnyWearChatAgent, ColdRebuild, JournalEvent } from '../../lib/chat/agent-adapter';
import { interruptsInJournal, messagesInJournal } from '../../lib/chat/agent-adapter';
import { applyJournalEvent, isParkedPage, type JournalMessageState } from '../../lib/chat/journal-page';
import {
  isApprovalInterrupt,
  isAuthorizationInterrupt,
  isExpired,
  openInterrupts,
  outcomeForDecision,
  outcomeForRefusal,
  resumeEntries,
  type InterruptDecision,
  type OpenInterrupt,
} from '../../lib/chat/interrupts';
import { blocksSend, failureFor, type ChatFailure } from '../../lib/chat/failure';
import { useChatStore } from '../../store/chatStore';
import { createStylistAgent } from './stylistAgent';

// The stylist chat surface (`stylist_chat_frontend.md` §4.1).
//
// The composition is the whole of it: one `AnyWearChatAgent` (the app-owned
// `HttpAgent` subclass) is handed to `useAgUiRuntime`, and the runtime's
// `AssistantRuntimeProvider` supplies the thread, the message parts and the
// composer. Live projection stays with the runtime. Only a warm reconnect folds
// journal rows into the transcript the runtime already painted.
//
// Two application facts are decided here rather than in a component:
//
//   * whether the composer can send, and
//   * what the banner says when it cannot.
//
// The send rule is the #446 rule re-expressed on the new runtime: a turn is
// unavailable while the runtime is running, while a run is parked on an
// interrupt (an approval card or a credential park), and while a latch or a
// terminal failure stands. A parked run is not running, so a park claims no
// stream: no typing indicator and no reply announcement.

const NO_INTERRUPTS = '';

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
    if ((type === EventType.TOOL_CALL_ARGS || type === EventType.TOOL_CALL_RESULT) && !callStarts.has(toolCallId)) {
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
 * The interrupts the live run holds, keyed by their identity.
 *
 * The external store is read as a string: `useSyncExternalStore` compares
 * snapshots by identity, and handing it a fresh array on every read would loop.
 * The string changes exactly when the open set changes, and the array is derived
 * from it in a memo.
 */
function useRuntimeInterrupts(runtime: AgUiAssistantRuntime): readonly OpenInterrupt[] {
  const keys = useSyncExternalStore(
    runtime.thread.subscribe,
    () => runtime.unstable_getPendingInterrupts().map((interrupt) => interrupt.id).join('|'),
    () => NO_INTERRUPTS,
  );
  return useMemo(
    () => (keys === NO_INTERRUPTS ? [] : openInterrupts(runtime.unstable_getPendingInterrupts())),
    [keys, runtime],
  );
}

interface SurfaceProps {
  readonly agent: AnyWearChatAgent;
  readonly runtime: AgUiAssistantRuntime;
  readonly thinkingVisible: boolean;
  readonly failure: ChatFailure;
  readonly onFailure: (failure: ChatFailure) => void;
  /** The interrupts a journal rebuild repainted; the live run's supersede them. */
  readonly rebuilt: readonly OpenInterrupt[];
  readonly onRebuilt: (interrupts: readonly OpenInterrupt[]) => void;
  readonly reconcile: (read: Pick<ColdRebuild, 'interrupts' | 'approvals'>) => void;
  /** The cold rebuild, shared with the history adapter the page installed. */
  readonly rebuild: (durableRunId: string) => Promise<ColdRebuild | null>;
}

/**
 * Everything inside the runtime provider.
 *
 * It is a separate component because the transcript's primitives read the
 * runtime from React context, while the page owns the runtime's construction and
 * the history adapter it loads through.
 */
function StylistSurface({
  agent,
  runtime,
  thinkingVisible,
  failure,
  onFailure,
  rebuilt,
  onRebuilt,
  reconcile,
  rebuild,
}: SurfaceProps) {
  const running = useThreadRunning(runtime);
  const liveInterrupts = useRuntimeInterrupts(runtime);
  // The interrupt card names the input the stream already delivered, so it reads
  // the thread's own parts rather than a copy this surface kept.
  const threadMessages = useAuiState((state) => state.thread.messages);
  const decidedApprovals = useChatStore((state) => state.decidedApprovals);
  const setDecidedApproval = useChatStore((state) => state.setDecidedApproval);
  const clearDecidedApprovals = useChatStore((state) => state.clearDecidedApprovals);
  const [inFlight, setInFlight] = useState<readonly string[]>([]);
  const [choices, setChoices] = useState<Readonly<Record<string, InterruptDecision>>>({});
  const reading = useRef(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [warmPark, setWarmPark] = useState<readonly OpenInterrupt[]>();

  // The open set is the live run's interrupts plus whatever the journal
  // repainted. A live interrupt supersedes a rebuilt one with the same id.
  const cards = useMemo(() => {
    const seen = new Set<string>();
    const merged: OpenInterrupt[] = [];
    for (const interrupt of [...liveInterrupts, ...rebuilt]) {
      if (seen.has(interrupt.id)) continue;
      seen.add(interrupt.id);
      merged.push(interrupt);
    }
    return merged;
  }, [liveInterrupts, rebuilt]);
  // Warm reconciliation keeps each named card, but only pending approvals
  // block the composer or need a response in a covered resume.
  const open = useMemo(() => cards.filter((card) => !warmPark?.includes(card) || !decidedApprovals[card.id]),
    [cards, decidedApprovals, warmPark]);

  const decide = useCallback(async (interruptId: string, decision: InterruptDecision): Promise<void> => {
    const nextChoices = { ...choices, [interruptId]: decision };
    setChoices(nextChoices);
    const decisions = new Map<string, InterruptDecision>(Object.entries(nextChoices));

    let entries: readonly ResumeEntry[];
    try {
      entries = resumeEntries(open, decisions);
    } catch {
      // Not every open interrupt has an answer yet. The press is remembered on
      // the card and the resume is dispatched when the whole open set is
      // answered, because the protocol and the agent both refuse a partial list.
      return;
    }

    setInFlight(open.map((interrupt) => interrupt.id));
    const expired = open.filter((interrupt) => isExpired(interrupt));
    for (const interrupt of open) {
      const chosen = decisions.get(interrupt.id);
      if (chosen === undefined) continue;
      // The recorded decision settles the card from its first paint, before the
      // answer is handled, so a reload after a press keeps the sentence.
      setDecidedApproval(
        interrupt.id,
        isExpired(interrupt) ? 'expired' : outcomeForDecision(chosen),
      );
    }
    if (expired.length > 0) {
      // Nothing to dispatch: the expiry is a fact this surface can already prove.
      setInFlight([]);
      setChoices({});
      return;
    }

    try {
      if (liveInterrupts.length > 0) {
        await runtime.unstable_submitInterruptResponses(entries);
      } else {
        // A park repainted from the journal is not the runtime's live run, so the
        // resume is dispatched as one more protocol run on the same thread and
        // the transcript is repainted from the journal afterwards.
        await agent.runAgent({ resume: [...entries] });
        const durableRunId = useChatStore.getState().durableRunId;
        if (durableRunId !== null) await rebuild(durableRunId);
      }
      onRebuilt([]);
    } catch (error) {
      for (const interrupt of open) {
        const chosen = decisions.get(interrupt.id);
        if (chosen === undefined) continue;
        setDecidedApproval(interrupt.id, outcomeForRefusal(error));
      }
      onFailure(failureFor(error));
    } finally {
      setInFlight([]);
      setChoices({});
    }
  }, [agent, choices, liveInterrupts, onFailure, onRebuilt, open, rebuild, runtime, setDecidedApproval]);

  const send = useCallback(async (text: string): Promise<SendResult> => {
    if (reading.current || text.trim() === '') return { ok: false };
    // A new turn replaces the previous answer, so the previous turn's settled
    // cards are no longer rendered and their record is forgotten.
    clearDecidedApprovals();
    setChoices({});
    onRebuilt([]);
    agent.beginTurn();
    runtime.thread.append(text);
    onFailure({ kind: 'none' });
    return { ok: true };
  }, [agent, clearDecidedApprovals, onFailure, onRebuilt, runtime]);

  /** Re-reads the run's journal and repaints the transcript from it. */
  const repaint = useCallback((): void => {
    const durableRunId = useChatStore.getState().durableRunId;
    if (durableRunId === null) {
      onFailure({ kind: 'none' });
      return;
    }
    void rebuild(durableRunId).then(
      (read) => {
        if (read === null) {
          onFailure({ kind: 'disconnected' });
          return;
        }
        if (read.messages.length > 0) {
          runtime.thread.reset(fromAgUiMessages(read.messages, { showThinking: thinkingVisible }));
        }
        onFailure({ kind: 'none' });
      },
      () => onFailure({ kind: 'disconnected' }),
    );
  }, [onFailure, rebuild, runtime, thinkingVisible]);

  /** Fold the committed tail on a terminator or clean EOF. A park instead
   * restores its snapshot and reconciles the approvals it names. */
  const warmReattach = useCallback(async (): Promise<void> => {
    const durableRunId = useChatStore.getState().durableRunId;
    if (reading.current) return;
    if (durableRunId === null) {
      onFailure({ kind: 'none' });
      return;
    }
    reading.current = true;
    setReconnecting(true);
    try {
      const { messages } = runtime.thread.getState();
      const { events, terminated } = await agent.warmReattach(durableRunId);
      const last = events[events.length - 1];
      const approvals = isParkedPage(events) ? await agent.readApprovals({ strict: true }) : undefined;
      const current = runtime.thread.getState();
      if (current.isRunning || current.messages !== messages || useChatStore.getState().durableRunId !== durableRunId) return;
      if (approvals) {
        const snapshot = messagesInJournal(events);
        const interrupts = interruptsInJournal(events);
        // A snapshot the live stream already applied is behind the cursor, so the
        // suffix carries the park's finish alone. The transcript is then current:
        // keep it and reconcile the park, rather than re-reading and returning.
        if (snapshot.length > 0) {
          runtime.thread.reset(fromAgUiMessages(snapshot, { showThinking: thinkingVisible }));
        }
        reconcile({ interrupts, approvals });
        const named = openInterrupts(interrupts);
        setWarmPark(named);
        onRebuilt(named);
        agent.adoptCursor(last.seq);
      } else {
        const paintedSeq = paintSuffix(runtime, messages, events, thinkingVisible, agent.liveTextMessageId);
        if (paintedSeq !== undefined) agent.adoptCursor(paintedSeq);
      }
      onFailure(terminated && last.kind === EventType.RUN_ERROR ? { kind: 'failed' } : { kind: 'none' });
    } catch {
      // Keep the disconnected banner and cursor for another press.
    } finally {
      reading.current = false;
      setReconnecting(false);
    }
  }, [agent, onFailure, onRebuilt, reconcile, runtime, thinkingVisible]);

  const reattach = useCallback((): void => {
    const runId = failure.kind === 'conflict' ? failure.runId : null;
    if (runId === null) {
      onFailure({ kind: 'none' });
      return;
    }
    agent.clearLatch();
    useChatStore.getState().setDurableRunId(runId);
    repaint();
  }, [agent, failure, onFailure, repaint]);

  const continueAfterGrant = useCallback((): void => {
    const grant = open.find(isAuthorizationInterrupt);
    if (grant === undefined) {
      onFailure({ kind: 'none' });
      return;
    }
    void decide(grant.id, 'approve');
  }, [decide, onFailure, open]);

  // #446: the send rule, re-expressed. A running turn, a park on either reason,
  // and a standing latch or terminal failure all make the composer unavailable,
  // so a press can never be discarded without a message.
  const parked = open.length > 0;
  const canSend = !running && !parked && !reconnecting && !blocksSend(failure);

  const parkFailure: ChatFailure = parked
    ? (open.some(isAuthorizationInterrupt) ? { kind: 'awaiting_grant' } : { kind: 'awaiting_approval' })
    : { kind: 'none' };
  const shown: ChatFailure = failure.kind === 'none' ? parkFailure : failure;

  return (
    <>
      <ChatErrorBanner
        failure={shown}
        onReattach={reattach}
        onRetry={() => {
          onFailure({ kind: 'none' });
        }}
        onReconnect={warmReattach}
        onContinueGrant={continueAfterGrant}
      />
      <MessageList streaming={running} onPickExample={(text) => { void send(text); }}>
        <InterruptCards
          open={cards}
          decided={decidedApprovals}
          inFlight={inFlight}
          messages={threadMessages}
          onDecide={(interruptId, decision) => { void decide(interruptId, decision); }}
        />
      </MessageList>
      <ChatInput disabled={!canSend} streaming={running} onSend={send} />
    </>
  );
}

/**
 * The `/stylist` page.
 *
 * One full-height column holding the banner, the transcript and the composer, in
 * normal flow and inside the space the shell leaves below its top row.
 */
export default function StylistPage() {
  const thinkingVisible = useChatStore((state) => state.thinkingVisible);
  const setDecidedApproval = useChatStore((state) => state.setDecidedApproval);
  const [agent] = useState(() => createStylistAgent());
  const [failure, setFailure] = useState<ChatFailure>({ kind: 'none' });
  const [rebuilt, setRebuilt] = useState<readonly OpenInterrupt[]>([]);

  /**
   * Settles the approval cards the journal names but this surface never decided.
   *
   * The approvals read is the reconciliation authority: an approval interrupt the
   * run still names whose approval `GET /chat/approvals` no longer lists has been
   * decided or expired elsewhere, so its card must not ask again. A credential
   * park is a request for a fresh sign-in, never an entry in that list, so nothing
   * here may infer it away — its card keeps asking for the `resume` that presents
   * the new token.
   */
  const reconcile = useCallback((read: Pick<ColdRebuild, 'interrupts' | 'approvals'>): void => {
    for (const interrupt of openInterrupts(read.interrupts)) {
      if (!isApprovalInterrupt(interrupt)) continue;
      const recorded = useChatStore.getState().decidedApprovals[interrupt.id];
      if (recorded !== undefined) continue;
      if (read.approvals.some((approval) => approval.id === interrupt.id)) continue;
      setDecidedApproval(interrupt.id, 'already_decided');
    }
  }, [setDecidedApproval]);

  /**
   * The cold rebuild: the whole journal from `after_seq=0` plus the approvals
   * read, deduplicated by `metadata.anywear.seq`.
   */
  const rebuild = useCallback(async (durableRunId: string): Promise<ColdRebuild | null> => {
    const read = await agent.coldRebuild(durableRunId);
    if (!read.reachable) return null;
    agent.adoptCursor(read.lastSeq);
    setRebuilt(openInterrupts(read.interrupts));
    reconcile(read);
    return read;
  }, [agent, reconcile]);

  // The runtime loads history once, on mount. A reload restores a parked run
  // from its MESSAGES_SNAPSHOT and a completed or still-running reply from the
  // journal's text deltas, including those from any resumed attempt.
  const history = useMemo<ThreadHistoryAdapter>(() => ({
    append: async () => undefined,
    load: async () => {
      const durableRunId = useChatStore.getState().durableRunId;
      if (durableRunId === null) return { messages: [] };
      const read = await rebuild(durableRunId);
      if (read === null) return { messages: [] };
      return ExportedMessageRepository.fromArray(
        fromAgUiMessages(read.messages, { showThinking: thinkingVisible }),
      );
    },
  }), [rebuild, thinkingVisible]);

  const runtime = useAgUiRuntime({
    agent,
    showThinking: thinkingVisible,
    adapters: { history },
    onError: (error) => {
      const next = failureFor(error);
      if (next.kind !== 'none') setFailure(next);
    },
  });

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <div className="flex h-[calc(100vh-10.25rem)] min-h-0 flex-col rounded-xl border border-gray-200 bg-white sm:h-[calc(100vh-5.75rem)]">
        <h1 className="sr-only">Stylist</h1>
        <StylistSurface
          agent={agent}
          runtime={runtime}
          thinkingVisible={thinkingVisible}
          failure={failure}
          onFailure={setFailure}
          rebuilt={rebuilt}
          onRebuilt={setRebuilt}
          reconcile={reconcile}
          rebuild={rebuild}
        />
      </div>
    </AssistantRuntimeProvider>
  );
}
