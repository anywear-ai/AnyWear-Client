import { useCallback, useEffect, useState } from 'react';
import {
  listPendingApprovals,
  submitApproval,
  type ApprovalDecision,
  type ApprovalOutcome,
} from '../lib/chat-approvals';
import {
  createChatFold,
  type ChatFoldSnapshot,
  type ChatPart,
} from '../lib/chat/fold';
import {
  ChatTransportError,
  RETRIES_EXHAUSTED,
  chatTurnRequest,
  connectChatStream,
  readRunEventsPage,
  runEventsRequest,
  type ChatStreamConnection,
  type ChatStreamEvent,
  type SseFrame,
} from '../lib/chat/sse';
import {
  IDLE,
  chatRunErrorFromTransport,
  transition,
  type ChatRunError,
  type RunEvent,
  type RunState,
} from '../lib/chat/run-machine';
import type { ChatFinishStatus, ChatMessageMetadata } from '../lib/chat/types';
import { useChatStore } from '../store/chatStore';

// The one React seam over the chat core.
//
// Everything below is assembly: the SSE reader, the fold and the run state
// machine own the transport, the parts and the lifecycle. This module owns the
// wiring — which pointer to read, which request to build, which store field to
// write — and the two side effects React owns (subscribe on mount, tear down on
// unmount).
//
// A user turn is ephemeral. It is appended to the transcript for the life of the
// mount and never persisted; after a reload the surface shows the assistant
// message rebuilt from the run's replay, which is the only copy of the answer.

/** The composer's cap, in characters. */
export const MAX_CHAT_MESSAGE_LENGTH = 1000;

/** How many malformed-frame restarts the surface spends before it gives up. */
const MALFORMED_RESTART_LIMIT = 5;
/** The first malformed-frame restart delay, in milliseconds. */
const MALFORMED_RESTART_INITIAL_MS = 250;
/** The malformed-frame restart ceiling, in milliseconds. */
const MALFORMED_RESTART_MAX_MS = 30_000;

/**
 * The turn a grant wake posts when no turn is in memory.
 *
 * A reload leaves only the persisted pointer, and the endpoint's request gate
 * needs a non-empty `messages` array even on the same-`id` wake branch. The wake
 * resumes the parked run from its interrupt, so this text is a placeholder and
 * never a new turn; it is not persisted anywhere.
 */
const WAKE_PLACEHOLDER_TEXT = 'Continue this conversation.';

export interface ChatUserMessage {
  readonly role: 'user';
  readonly id: string;
  readonly text: string;
}

export interface ChatAssistantMessage {
  readonly role: 'assistant';
  readonly id: string;
  readonly parts: readonly ChatPart[];
  readonly degraded: boolean;
  readonly partial: boolean;
  readonly status: ChatFinishStatus | null;
  readonly metadata: ChatMessageMetadata | null;
  readonly errorText: string | null;
}

export type ChatMessage = ChatUserMessage | ChatAssistantMessage;

export type SendFailureReason =
  | 'invalid'
  | 'busy'
  | 'unauthorized'
  | 'unavailable'
  | 'conflict'
  | 'refusal'
  | 'failed'
  | 'transport';

export type SendResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: SendFailureReason };

/** The card's settled states, keyed by `approvalId`; owned by the approvals module and persisted by the store. */
export type { ApprovalOutcome } from '../lib/chat-approvals';

export interface AgentChat {
  readonly messages: ChatMessage[];
  readonly state: RunState;
  readonly pendingApprovals: string[];
  readonly thinkingVisible: boolean;
  readonly approvalOutcomes: Record<string, ApprovalOutcome>;
  readonly approvalInFlight: string[];
  /** The run a 409 named, while the surface is reattaching to it. */
  readonly conflictRunId: string | null;

  send(text: string): Promise<SendResult>;
  retry(): Promise<SendResult>;
  approve(approvalId: string, decision: ApprovalDecision): Promise<void>;
  reconnect(): void;
  reattach(): void;
  continueWithGrant(): void;
  reload(): void;
  reset(): void;
}

interface PendingTurn {
  readonly text: string;
  readonly requestId: string;
  readonly conversationId: string;
}

interface EngineCallbacks {
  onSnapshot: (snapshot: ChatFoldSnapshot) => void;
  onState: (state: RunState) => void;
  onUserMessages: (messages: ChatUserMessage[]) => void;
  onApprovalOutcomes: (outcomes: Record<string, ApprovalOutcome>) => void;
  onApprovalInFlight: (ids: string[]) => void;
  onConflict: (runId: string | null) => void;

}

interface AgentChatEngine {
  /** Points the engine at this render's state setters. Called once, from the mount effect. */
  subscribe(callbacks: EngineCallbacks): void;
  bootstrap(): void;
  dispose(): void;
  snapshot(): ChatFoldSnapshot;
  runState(): RunState;
  userMessages(): ChatUserMessage[];
  approvalOutcomes(): Record<string, ApprovalOutcome>;
  approvalInFlight(): string[];
  conflictRunId(): string | null;
  send(text: string): Promise<SendResult>;
  retry(): Promise<SendResult>;
  approve(approvalId: string, decision: ApprovalDecision): Promise<void>;
  reconnect(): void;
  reattach(): void;
  continueWithGrant(): void;
  reload(): void;
  reset(): void;
}

/** A transport error for a failure that never was one. */
function asTransport(error: unknown): ChatTransportError {
  if (error instanceof ChatTransportError) return error;
  return new ChatTransportError(
    error instanceof Error ? error.message : 'The chat request failed.',
    { status: null },
  );
}

/** The reason a failed turn reports to the composer. */
function sendReason(error: ChatRunError): SendFailureReason {
  return error.kind;
}

/** The AI-SDK user turn the agent's parser expects. */
function uiTurns(turn: PendingTurn): unknown[] {
  return [{ id: turn.requestId, role: 'user', parts: [{ type: 'text', text: turn.text }] }];
}

function emptyApprovalOutcomes(): Record<string, ApprovalOutcome> {
  return {};
}

/** The engine's callbacks before the mount effect installs the real setters. */
const NO_CALLBACKS: EngineCallbacks = {
  onSnapshot: () => undefined,
  onState: () => undefined,
  onUserMessages: () => undefined,
  onApprovalOutcomes: () => undefined,
  onApprovalInFlight: () => undefined,
  onConflict: () => undefined,
};

/**
 * The mutable core behind the hook. One instance per mount; it owns the fold,
 * the state machine's current state, the live connection and the pointers.
 */
function createChatEngine(): AgentChatEngine {
  const fold = createChatFold();

  let callbacks: EngineCallbacks = NO_CALLBACKS;
  let state: RunState = IDLE;
  let userMessages: ChatUserMessage[] = [];
  // A decision this surface was told about outlives the mount: the replayed tool
  // part cannot show it until the run commits the effect, and the store can.
  let approvalOutcomes: Record<string, ApprovalOutcome> = {
    ...useChatStore.getState().decidedApprovals,
  };
  const inFlight = new Set<string>();
  let connection: ChatStreamConnection | null = null;
  let runId: string | null = null;
  let cursor = 0;
  let pendingTurn: PendingTurn | null = null;
  let sendResolver: ((result: SendResult) => void) | null = null;
  let resetOnOpen = false;
  /**
   * Whether the current turn's run has started. Until a `start` chunk is
   * applied there is no run to read, so a retry re-posts the same idempotent
   * turn; afterwards a retry reads the run's committed events instead, because
   * the design's reconnect is `GET /chat/runs/{id}/events?after_seq=`.
   */
  let turnRunStarted = false;

  /** Malformed-frame restarts spent so far, and the pending backoff timer. */
  let malformedRestarts = 0;
  let malformedTimer: ReturnType<typeof setTimeout> | null = null;
  let conflictRunId: string | null = null;
  let disposed = false;

  const store = () => useChatStore.getState();

  const publish = (): void => {
    const snapshot = fold.snapshot();
    cursor = snapshot.lastAppliedSeq;
    callbacks.onSnapshot(snapshot);
  };

  const setState = (next: RunState): void => {
    state = next;
    callbacks.onState(next);
  };

  const dispatch = (event: RunEvent): RunState => {
    setState(transition(state, event));
    return state;
  };

  const settleSend = (result: SendResult): void => {
    const resolve = sendResolver;
    if (resolve === null) return;
    sendResolver = null;
    resolve(result);
  };

  const closeConnection = (): void => {
    const active = connection;
    connection = null;
    active?.close();
  };

  const cancelMalformedRestart = (): void => {
    if (malformedTimer !== null) clearTimeout(malformedTimer);
    malformedTimer = null;
  };

  /**
   * A chunk parsed and applied, so the replay is healthy: the storm counter and
   * the fold's sticky reconnect signal both clear, and a later storm can arm the
   * restart again.
   */
  const noteHealthyChunk = (): void => {
    malformedRestarts = 0;
    cancelMalformedRestart();
    fold.clearReconnectSignal();
  };

  /**
   * Re-reads a replay that keeps arriving malformed, through one bounded
   * exponential backoff that ends in `error` rather than an endless reopen. The
   * budget counts restarts, not opens: a stream that opens and then delivers
   * broken bytes must not look like a fresh connection.
   */
  const scheduleMalformedRestart = (): void => {
    if (malformedTimer !== null) return;
    const target = runId ?? store().runId;
    if (target === null || malformedRestarts >= MALFORMED_RESTART_LIMIT) {
      // No run to read, or the replay is broken past the budget: stop and say so.
      cancelMalformedRestart();
      dispatch({ type: 'retries-exhausted' });
      closeConnection();
      return;
    }

    const exponentialDelay = Math.min(
      MALFORMED_RESTART_INITIAL_MS * (2 ** malformedRestarts),
      MALFORMED_RESTART_MAX_MS,
    );
    const jitteredDelay = Math.round(exponentialDelay * (0.8 + Math.random() * 0.4));
    malformedRestarts += 1;
    dispatch({ type: 'stream-break' });

    malformedTimer = setTimeout(() => {
      malformedTimer = null;
      closeConnection();
      startEventsStream(target);
    }, jitteredDelay);
  };

  /**
   * Records one settled decision in memory and in the store.
   *
   * The store write is what survives the mount: the card renders from either
   * source, and a reload seeds the memory map from the record.
   */
  const recordOutcome = (approvalId: string, outcome: ApprovalOutcome): void => {
    approvalOutcomes = { ...approvalOutcomes, [approvalId]: outcome };
    callbacks.onApprovalOutcomes(approvalOutcomes);
    store().setDecidedApproval(approvalId, outcome);
  };

  /** Writes the pointer the fold now holds, in the same step as the parts. */
  const persistFoldPointers = (snapshot: ChatFoldSnapshot): void => {
    const chat = store();
    chat.setLastAppliedSeq(snapshot.lastAppliedSeq);
    const messageRunId = snapshot.metadata?.runId ?? snapshot.messageId;
    if (messageRunId !== null && messageRunId !== undefined) {
      runId = messageRunId;
      chat.setRunId(messageRunId);
    }
    const conversationId = snapshot.metadata?.conversationId;
    if (conversationId !== undefined) chat.setConversationId(conversationId);
    // A decision already taken is not pending, whatever the replayed part says.
    chat.setPendingApprovalIds(
      snapshot.pendingApprovalIds.filter((id) => approvalOutcomes[id] === undefined),
    );
  };

  const applyFrame = (frame: SseFrame): void => {
    const outcome = fold.apply(frame);
    const snapshot = fold.snapshot();

    if (outcome.applied || outcome.reason === 'unknown-type') {
      cursor = snapshot.lastAppliedSeq;
      callbacks.onSnapshot(snapshot);
      persistFoldPointers(snapshot);
    }

    if (outcome.applied) {
      noteHealthyChunk();
      if (outcome.type === 'start') turnRunStarted = true;
      dispatch({ type: 'frame-admitted' });
      if (outcome.type === 'finish') {
        const status = snapshot.finishStatus;
        if (status !== null) dispatch({ type: 'finish', status });
      } else if (outcome.type === 'error') {
        dispatch({ type: 'error-chunk', message: snapshot.errorText ?? 'The run failed.' });
      }
      return;
    }

    if (outcome.reason === 'unknown-type') {
      dispatch({ type: 'frame-admitted' });
      return;
    }

    if (outcome.reason === 'malformed' && fold.shouldReconnect) {
      // Three malformed frames in a row: the committed replay is the authority,
      // so it is re-read from the cursor under one bounded backoff. The reopen is
      // deferred by `scheduleMalformedRestart`, never immediate.
      scheduleMalformedRestart();
    }
  };

  /**
   * The run's own event page, read only when the stream ended in `[DONE]`
   * without a `finish` chunk — the shape a run the sweeper expired leaves.
   *
   * The read names the cursor the fold already holds, so it asks for the state
   * after the same sequence the surface applied rather than for the whole log.
   */
  const settleFromEventsPage = async (): Promise<void> => {
    const target = runId ?? store().runId;
    if (target === null) return;
    try {
      const page = await readRunEventsPage(target, cursor);
      if (disposed) return;
      dispatch({ type: 'events-terminal', status: page.status, terminal: page.terminal });
      if (!page.terminal) {
        // Still alive: tail it. The frames carry the rest.
        closeConnection();
        startEventsStream(target);
      }
    } catch (error) {
      if (disposed) return;
      dispatch({ type: 'http-error', error: chatRunErrorFromTransport(asTransport(error)) });
    }
  };

  const handleStreamEvent = (event: ChatStreamEvent): void => {
    if (disposed) return;
    switch (event.type) {
      case 'open': {
        dispatch({ type: 'stream-open' });
        if (resetOnOpen) {
          // A new turn starts a new answer: the cursor and the parts are cleared
          // together, at the moment the request is accepted.
          resetOnOpen = false;
          fold.resetForRebuild();
          cursor = 0;
          publish();
          store().setLastAppliedSeq(0);
          store().setPendingApprovalIds([]);
          // The transcript is replaced with this turn's answer, so the decisions
          // recorded for the previous turn's cards are no longer renderable.
          store().clearDecidedApprovals();
        }
        settleSend({ ok: true });
        return;
      }
      case 'frame':
        applyFrame(event.frame);
        return;
      case 'reconnecting':
        dispatch({ type: 'stream-break' });
        return;
      case 'done':
        dispatch({ type: 'stream-ended' });
        if (fold.snapshot().finishStatus === null) void settleFromEventsPage();
        return;
      case 'error': {
        settleSend({ ok: false, reason: sendReason(chatRunErrorFromTransport(event.error)) });
        handleTransportError(event.error);
        return;
      }
      case 'closed':
        connection = null;
        settleSend({ ok: false, reason: 'transport' });
        return;
    }
  };

  const handleTransportError = (error: ChatTransportError): void => {
    if (error.code === RETRIES_EXHAUSTED) {
      dispatch({ type: 'retries-exhausted' });
      return;
    }
    const runError = chatRunErrorFromTransport(error);
    if (runError.kind === 'conflict') {
      // The response named the run that is already active: reattach to it and
      // never post a second turn.
      if (runError.runId !== undefined) {
        conflictRunId = runError.runId;
        callbacks.onConflict(conflictRunId);
        runId = runError.runId;
        store().setRunId(runError.runId);
      }
      dispatch({ type: 'attach', cause: 'conflict' });
      return;
    }
    dispatch({ type: 'http-error', error: runError });
  };

  /**
   * Tails a run's committed events from the cursor the fold now holds.
   *
   * The request is rebuilt per attempt, and it reads `cursor` at that moment
   * rather than the value captured when the stream opened: a retry after a break
   * resumes past everything the fold applied in the meantime, so the overlapping
   * replay window never grows and `after_seq` stays the true watermark.
   */
  const startEventsStream = (target: string): void => {
    resetOnOpen = false;
    runId = target;
    connection = connectChatStream(
      (signal) => runEventsRequest(target, cursor)(signal),
      handleStreamEvent,
      { initialRetryMs: 1_000, maxRetryMs: 30_000, idleTimeoutMs: 45_000, maxAttempts: 6 },
    );
  };

  const startTurnStream = (turn: PendingTurn, resetOnOpenFlag: boolean): void => {
    resetOnOpen = resetOnOpenFlag;
    turnRunStarted = false;
    connection = connectChatStream(
      (signal) => (turnRunStarted && runId !== null
        // The run exists: the committed replay is the authority, so a retry is
        // the events read and never a second `POST /chat`.
        ? runEventsRequest(runId, cursor)(signal)
        : chatTurnRequest({
          messages: uiTurns(turn),
          id: turn.requestId,
          conversationId: turn.conversationId,
        })(signal)),
      handleStreamEvent,
      { initialRetryMs: 1_000, maxRetryMs: 30_000, idleTimeoutMs: 45_000, maxAttempts: 6 },
    );
  };

  /** Reads a run from its start, cold: the fold and the cursor are reset first. */
  const attachCold = (target: string): void => {
    fold.resetForRebuild();
    cursor = 0;
    publish();
    store().setLastAppliedSeq(0);
    dispatch({ type: 'attach', cause: 'cold' });
    closeConnection();
    startEventsStream(target);
  };

  /** Tails a run from the cursor the fold holds. */
  const attachHot = (target: string): void => {
    dispatch({ type: 'attach', cause: 'approval' });
    closeConnection();
    startEventsStream(target);
  };

  /**
   * The run's own page decides what a refused decision left to read.
   *
   * `409 approval_already_decided` means the decision was recorded before this
   * press, so the card is settled; whether that decision released a reply is the
   * run's answer, never the Client's guess. One dispatch follows the probe, and
   * no answer to it can turn the successful decision into a failure: a refused
   * probe leaves the surface exactly where the settle put it.
   */
  const continueDecidedRun = async (): Promise<void> => {
    const target = runId ?? store().runId;
    if (target === null) return;
    // A new turn owns the surface if one started while the decision was in flight.
    if (state.status !== 'idle') return;
    const at = cursor;
    let page: Awaited<ReturnType<typeof readRunEventsPage>>;
    try {
      page = await readRunEventsPage(target, at);
    } catch {
      return;
    }
    if (disposed || state.status !== 'idle') return;

    if (page.lastSeq > at || page.status === 'running' || page.status === 'waiting_children') {
      // Committed chunks after the cursor, or a run still working: tail it at the
      // cursor and let its own finish return the surface to idle.
      attachHot(target);
      return;
    }
    if (page.status === 'waiting_approval') {
      // Still parked at this approval with nothing after the cursor: the decision
      // is recorded and the run has nothing more to show, so the surface stays idle.
      return;
    }
    // `awaiting_grant` raises the grant banner, a terminal status settles the run,
    // and any other status is left to the machine's identity rule.
    dispatch({ type: 'events-terminal', status: page.status, terminal: page.terminal });
  };

  const appendUserMessage = (turn: PendingTurn): void => {
    if (userMessages.some((message) => message.id === turn.requestId)) return;
    userMessages = [...userMessages, { role: 'user', id: turn.requestId, text: turn.text }];
    callbacks.onUserMessages(userMessages);
  };

  const removeUserMessage = (id: string): void => {
    userMessages = userMessages.filter((message) => message.id !== id);
    callbacks.onUserMessages(userMessages);
  };

  const runTurn = async (turn: PendingTurn, event: RunEvent): Promise<SendResult> => {
    if (disposed) return { ok: false, reason: 'busy' };
    const next = transition(state, event);
    if (next.status !== 'sending') return { ok: false, reason: 'busy' };
    if (sendResolver !== null) return { ok: false, reason: 'busy' };

    // The previous stream ends before this turn's verdict exists, so its own
    // `closed` event cannot reject the request that has not been sent yet.
    closeConnection();
    setState(next);
    pendingTurn = turn;
    appendUserMessage(turn);

    const verdict = new Promise<SendResult>((resolve) => {
      sendResolver = resolve;
    });
    // A grant continuation re-posts the parked turn: the agent replays that run
    // from sequence zero, and the fold drops the overlap by `seq`. Resetting the
    // fold instead would repaint the same answer from scratch.
    startTurnStream(turn, event.type !== 'continue-grant');
    const result = await verdict;
    if (!result.ok) removeUserMessage(turn.requestId);
    return result;
  };

  const send = (text: string): Promise<SendResult> => {
    const trimmed = text.trim();
    if (trimmed === '' || trimmed.length > MAX_CHAT_MESSAGE_LENGTH) {
      return Promise.resolve({ ok: false, reason: 'invalid' });
    }
    const chat = store();
    const conversationId = chat.ensureConversationId();
    const requestId = crypto.randomUUID();
    chat.setRequestId(requestId);
    return runTurn({ text: trimmed, requestId, conversationId }, { type: 'send' });
  };

  const retry = (): Promise<SendResult> => {
    const turn = pendingTurn;
    if (turn === null) return Promise.resolve({ ok: false, reason: 'busy' });

    if (state.status === 'error' && state.error.kind === 'failed') {
      // A new turn, not the same request. The agent answers a repeated `id` with
      // the run it already has, so re-posting a terminally failed turn would only
      // replay the failure: `Retry` after `failed` sends a fresh idempotency key
      // in the same conversation.
      const requestId = crypto.randomUUID();
      store().setRequestId(requestId);
      return runTurn({ text: turn.text, requestId, conversationId: turn.conversationId }, { type: 'retry' });
    }

    // A turn no run was created for (an unconfigured deployment, a request that
    // never reached the agent) is re-sent with its own id, which is exactly the
    // replay the agent answers with the same turn.
    return runTurn(turn, { type: 'retry' });
  };

  /**
   * The parked turn, from memory or from the persisted pointer.
   *
   * A reload keeps the pointer and drops the in-memory turn, so the wake must be
   * reconstructable from `chatStore` alone: `requestId` is the parked idempotency
   * key, `conversationId` the conversation, and the placeholder text satisfies
   * the endpoint's non-empty `messages` gate without persisting any message text.
   * Re-posting the same `id` resumes the run from its interrupt.
   */
  const parkedTurn = (): PendingTurn | null => {
    if (pendingTurn !== null) return pendingTurn;
    const chat = store();
    if (chat.requestId === null || chat.conversationId === null) return null;
    return {
      text: WAKE_PLACEHOLDER_TEXT,
      requestId: chat.requestId,
      conversationId: chat.conversationId,
    };
  };

  const continueWithGrant = (): void => {
    if (disposed) return;
    const turn = parkedTurn();
    if (turn === null) return;
    const next = transition(state, { type: 'continue-grant' });
    if (next.status !== 'sending') return;

    // The one request that wakes a run parked on a grant: the same id and the
    // same conversation, with a fresh access token minted inside `chatFetch`.
    // The response is the resumed stream — the agent replays the run from
    // sequence zero and the fold drops the overlap — so no events read follows.
    // Not resetting the fold is deliberate: the replay repaints the same answer,
    // and resetting would discard the parts that are already on screen.
    closeConnection();
    setState(next);
    startTurnStream(turn, false);
  };

  const approve = async (approvalId: string, decision: ApprovalDecision): Promise<void> => {
    if (inFlight.has(approvalId)) return;
    inFlight.add(approvalId);
    callbacks.onApprovalInFlight([...inFlight]);

    try {
      const result = await submitApproval(approvalId, decision);
      if (disposed) return;

      if (result.kind === 'accepted') {
        recordOutcome(approvalId, decision === 'approve' ? 'approved' : 'rejected');
        store().setPendingApprovalIds(store().pendingApprovalIds.filter((id) => id !== approvalId));
        dispatch({ type: 'approval-submitted' });
        dispatch({ type: 'approval-settled', outcome: 'accepted' });

        const target = runId ?? store().runId;
        if (target !== null) {
          if (fold.hasMessage) attachHot(target);
          else attachCold(target);
        }
        return;
      }

      if (result.kind === 'expired' || result.kind === 'already_decided' || result.kind === 'not_found') {
        recordOutcome(approvalId, result.kind);
        store().setPendingApprovalIds(store().pendingApprovalIds.filter((id) => id !== approvalId));
        dispatch({ type: 'approval-settled', outcome: result.kind });
        // A decision someone else already recorded may still have a reply the run
        // has not shown this surface; the run's page is the only thing that knows.
        if (result.kind === 'already_decided') await continueDecidedRun();
      }
    } finally {
      inFlight.delete(approvalId);
      if (!disposed) callbacks.onApprovalInFlight([...inFlight]);
    }
  };

  const reconnect = (): void => {
    if (disposed) return;
    const target = runId ?? store().runId;
    if (target === null || malformedRestarts >= MALFORMED_RESTART_LIMIT) {
      dispatch({ type: 'retries-exhausted' });
      return;
    }
    if (fold.hasMessage) attachHot(target);
    else attachCold(target);
  };

  /** `Reattach` after a 409: the named run is read from zero, never re-posted. */
  const reattach = (): void => {
    if (disposed) return;
    const target = conflictRunId ?? runId ?? store().runId;
    // Clicking Reattach answers the conflict, so the banner stops asking.
    conflictRunId = null;
    callbacks.onConflict(null);
    if (target === null) return;
    attachCold(target);
  };

  /** `Reload this answer`: the same cold rebuild the mount performs. */
  const reload = (): void => {
    if (disposed) return;
    const target = runId ?? store().runId;
    if (target === null) return;
    attachCold(target);
  };

  const reset = (): void => {
    closeConnection();
    cancelMalformedRestart();
    malformedRestarts = 0;
    fold.resetForRebuild();
    cursor = 0;
    userMessages = [];
    approvalOutcomes = emptyApprovalOutcomes();
    inFlight.clear();
    pendingTurn = null;
    conflictRunId = null;
    callbacks.onConflict(null);
    runId = null;
    sendResolver = null;
    callbacks.onUserMessages(userMessages);
    callbacks.onApprovalOutcomes(approvalOutcomes);
    callbacks.onApprovalInFlight([]);
    publish();
    store().resetConversation();
    dispatch({ type: 'reset' });
  };

  const reconcile = async (remembered: string[]): Promise<void> => {
    try {
      const pending = await listPendingApprovals();
      if (disposed) return;
      const alive = new Set(pending.map((approval) => approval.id));
      const missing = remembered.filter((id) => !alive.has(id));
      if (missing.length === 0) return;
      // The approvals read can no longer see these, so the decision is gone from
      // the server's point of view; the record keeps the card settled after a reload.
      for (const id of missing) recordOutcome(id, 'expired');
      store().setPendingApprovalIds(remembered.filter((id) => alive.has(id)));
    } catch {
      // Reconciliation is a second opinion, never the card: a failed read leaves
      // the replayed cards exactly as the stream painted them.
    }
  };

  const bootstrap = (): void => {
    disposed = false;
    const chat = store();
    const remembered = chat.runId;
    if (remembered === null) return; // No run pointer: send nothing, read nothing.

    runId = remembered;
    // The in-memory fold starts empty, so the cursor is zero too: reading from
    // zero is the only form that repaints the answer.
    attachCold(remembered);
    if (chat.pendingApprovalIds.length > 0) void reconcile([...chat.pendingApprovalIds]);
  };

  const dispose = (): void => {
    disposed = true;
    cancelMalformedRestart();
    closeConnection();
    settleSend({ ok: false, reason: 'transport' });
  };

  return {
    subscribe(next: EngineCallbacks) {
      callbacks = next;
    },
    bootstrap,
    dispose,
    snapshot: () => fold.snapshot(),
    runState: () => state,
    userMessages: () => userMessages,
    approvalOutcomes: () => approvalOutcomes,
    approvalInFlight: () => [...inFlight],
    conflictRunId: () => conflictRunId,
    send,
    retry,
    approve,
    reconnect,
    reattach,
    continueWithGrant,
    reload,
    reset,
  };
}

function assistantMessageFrom(snapshot: ChatFoldSnapshot): ChatAssistantMessage {
  return {
    role: 'assistant',
    id: snapshot.messageId ?? 'assistant',
    parts: snapshot.parts,
    degraded: snapshot.degraded,
    partial: snapshot.partial,
    status: snapshot.finishStatus,
    metadata: snapshot.metadata,
    errorText: snapshot.errorText,
  };
}

function emptySnapshot(): ChatFoldSnapshot {
  return createChatFold().snapshot();
}

/**
 * The chat surface's state and actions.
 *
 * Mount behaviour is deliberate: a store with no run pointer sends no request at
 * all (no `/chat`, no events read), and a store with one rebuilds the answer by
 * reading the run's replay from `after_seq=0`.
 */
export function useAgentChat(): AgentChat {
  const [engine] = useState<AgentChatEngine>(() => createChatEngine());

  const [snapshot, setSnapshot] = useState<ChatFoldSnapshot>(() => engine.snapshot());
  const [runState, setRunState] = useState<RunState>(() => engine.runState());
  const [userMessages, setUserMessages] = useState<ChatUserMessage[]>(() => engine.userMessages());
  const [approvalOutcomes, setApprovalOutcomes] = useState<Record<string, ApprovalOutcome>>(
    () => engine.approvalOutcomes(),
  );
  const [approvalInFlight, setApprovalInFlight] = useState<string[]>(() => engine.approvalInFlight());
  const [conflictRunId, setConflictRunId] = useState<string | null>(() => engine.conflictRunId());

  const thinkingVisible = useChatStore((state) => state.thinkingVisible);
  const pendingApprovals = useChatStore((state) => state.pendingApprovalIds);

  useEffect(() => {
    engine.subscribe({
      onSnapshot: setSnapshot,
      onState: setRunState,
      onUserMessages: setUserMessages,
      onApprovalOutcomes: setApprovalOutcomes,
      onApprovalInFlight: setApprovalInFlight,
      onConflict: setConflictRunId,
    });
    engine.bootstrap();
    return () => {
      engine.dispose();
    };
  }, [engine]);

  const send = useCallback((text: string) => engine.send(text), [engine]);
  const retry = useCallback(() => engine.retry(), [engine]);
  const approve = useCallback(
    (approvalId: string, decision: ApprovalDecision) => engine.approve(approvalId, decision),
    [engine],
  );
  const reconnect = useCallback(() => engine.reconnect(), [engine]);
  const reattach = useCallback(() => engine.reattach(), [engine]);
  const continueWithGrant = useCallback(() => engine.continueWithGrant(), [engine]);
  const reload = useCallback(() => engine.reload(), [engine]);
  const reset = useCallback(() => engine.reset(), [engine]);

  const messages: ChatMessage[] = [...userMessages];
  if (snapshot.messageId !== null || snapshot.parts.length > 0) {
    messages.push(assistantMessageFrom(snapshot));
  }

  return {
    messages,
    state: runState,
    pendingApprovals,
    thinkingVisible,
    approvalOutcomes,
    approvalInFlight,
    conflictRunId,
    send,
    retry,
    approve,
    reconnect,
    reattach,
    continueWithGrant,
    reload,
    reset,
  };
}

/** The empty snapshot, exported for the component tests' fixtures. */
export { emptySnapshot };
