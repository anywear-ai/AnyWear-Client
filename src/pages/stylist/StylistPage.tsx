import { useCallback, useMemo, useState, useSyncExternalStore } from 'react';
import {
  AssistantRuntimeProvider,
  ExportedMessageRepository,
  useAuiState,
  type ThreadHistoryAdapter,
} from '@assistant-ui/react';
import {
  fromAgUiMessages,
  useAgUiRuntime,
  type AgUiAssistantRuntime,
} from '@assistant-ui/react-ag-ui';
import type { ResumeEntry } from '@ag-ui/client';

import ChatErrorBanner from '../../components/stylist/ChatErrorBanner';
import ChatInput, { type SendResult } from '../../components/stylist/ChatInput';
import MessageList from '../../components/stylist/MessageList';
import { InterruptCards } from '../../components/stylist/ApprovalCard';
import type { AnyWearChatAgent, ColdRebuild } from '../../lib/chat/agent-adapter';
import { messagesInJournal } from '../../lib/chat/agent-adapter';
import {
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
// composer. Nothing here folds, parses or re-orders a stream event.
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

  // The open set is the live run's interrupts plus whatever the journal
  // repainted. A live interrupt supersedes a rebuilt one with the same id.
  const open = useMemo(() => {
    const seen = new Set<string>();
    const merged: OpenInterrupt[] = [];
    for (const interrupt of [...liveInterrupts, ...rebuilt]) {
      if (seen.has(interrupt.id)) continue;
      seen.add(interrupt.id);
      merged.push(interrupt);
    }
    return merged;
  }, [liveInterrupts, rebuilt]);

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
    if (text.trim() === '') return { ok: false };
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

  /**
   * The warm reattach a dropped stream takes.
   *
   * It reads the journal's **SSE** form from the adapter's applied cursor — the
   * replay-then-tail read §6.1 specifies — so the surface applies only the
   * suffix it does not hold and no part is duplicated. Unlike the cold rebuild
   * this read has no drain window: a dropped stream on a live run keeps receiving
   * the answer until the run's terminator, so the banner clears as soon as the
   * reattach starts rather than waiting for the run to end. The transcript the
   * runtime already built is kept; only a park repaints it, from the
   * `MESSAGES_SNAPSHOT` the interrupting finish publishes.
   */
  const warmReattach = useCallback((): void => {
    const durableRunId = useChatStore.getState().durableRunId;
    if (durableRunId === null) {
      onFailure({ kind: 'none' });
      return;
    }
    // The tail may keep the read open for the rest of the run; the failure it
    // repairs is already being repaired, so it stops being shown now.
    onFailure({ kind: 'none' });
    void agent.warmReattach(durableRunId).then(
      (read) => {
        // The adapter already advanced its cursor for every event this read
        // applied; only a park repaints the transcript, from the snapshot its
        // interrupting finish publishes.
        const snapshot = messagesInJournal(read.events);
        if (snapshot.length > 0) {
          runtime.thread.reset(fromAgUiMessages(snapshot, { showThinking: thinkingVisible }));
        }
      },
      () => onFailure({ kind: 'disconnected' }),
    );
  }, [agent, onFailure, runtime, thinkingVisible]);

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
  const canSend = !running && !parked && !blocksSend(failure);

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
          open={open}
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
   * Settles the cards the journal names but this surface never decided.
   *
   * The approvals read is the reconciliation authority: an interrupt the run
   * still names whose approval `GET /chat/approvals` no longer lists has been
   * decided or expired elsewhere, so its card must not ask again.
   */
  const reconcile = useCallback((read: ColdRebuild): void => {
    for (const interrupt of openInterrupts(read.interrupts)) {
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

  // The runtime loads history exactly once, on mount, so this adapter is where a
  // reload repaints a parked run: there is no local transcript to restore, and
  // the journal's own `MESSAGES_SNAPSHOT` is what it repaints from.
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
          rebuild={rebuild}
        />
      </div>
    </AssistantRuntimeProvider>
  );
}
