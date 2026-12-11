import type { ChatFinishStatus } from './types';
import type { ChatTransportError } from './sse';

// The run state machine: the surface's own execution states, in pure TypeScript.
//
// These names are the Client's, not the agent's run status vocabulary. The two
// meet in exactly one place — a `finish` chunk's `messageMetadata.status` — and
// `finish` is the only event that reads it. Everything else is a network event,
// a stream frame, or an explicit person action.
//
// `transition` is a total function over state × event: every pair returns a
// state, identity where nothing changes. Each handler switches over the states it
// cares about and sends the rest to `assertNever`, so adding a state or an event
// fails `pnpm typecheck` instead of silently falling through.

export type ChatRunErrorKind =
  | 'transport'
  | 'unavailable'
  | 'conflict'
  | 'refusal'
  | 'unauthorized'
  | 'invalid'
  | 'failed';

/** A classified run failure: what kind it is, and what the caller can name about it. */
export class ChatRunError extends Error {
  readonly kind: ChatRunErrorKind;
  /** The run a `409 run_active` named. */
  readonly runId?: string;
  /** The body codes a 503 carried, or any other supporting codes. */
  readonly codes?: string[];

  constructor(kind: ChatRunErrorKind, message: string, init: { runId?: string; codes?: string[] } = {}) {
    super(message);
    this.name = 'ChatRunError';
    this.kind = kind;
    if (init.runId !== undefined) this.runId = init.runId;
    if (init.codes !== undefined) this.codes = init.codes;
  }
}

export type RunState =
  | { status: 'idle' }
  | { status: 'sending' }
  | { status: 'streaming' }
  | { status: 'reconnecting' }
  | { status: 'awaiting_approval'; reason: 'approval' | 'grant' }
  | { status: 'attaching_active_run' }
  | { status: 'error'; error: ChatRunError };

/** Why an `attach` was requested. */
export type AttachCause =
  /** A `409 run_active`: the named run is the one to read. */
  | 'conflict'
  /** An accepted approval: tail the run the decision moved. */
  | 'approval'
  /** A rebuild with no in-memory fold: read the run from zero. */
  | 'cold';

/** The approval outcomes a `POST /chat/approvals/{id}` can report. */
export type ApprovalSettleOutcome = 'accepted' | 'expired' | 'already_decided' | 'not_found';

export type RunEvent =
  | { type: 'send' }
  | { type: 'retry' }
  | { type: 'stream-open' }
  | { type: 'frame-admitted' }
  | { type: 'stream-break' }
  | { type: 'stream-ended' }
  | { type: 'retries-exhausted' }
  | { type: 'finish'; status: ChatFinishStatus }
  | { type: 'error-chunk'; message: string }
  | { type: 'http-error'; error: ChatRunError }
  | { type: 'attach'; cause: AttachCause }
  | { type: 'approval-submitted' }
  | { type: 'approval-settled'; outcome: ApprovalSettleOutcome }
  | { type: 'continue-grant' }
  | { type: 'events-terminal'; status: string; terminal: boolean }
  | { type: 'reset' };

/** The state before a turn: nothing in flight and nothing parked. */
export const IDLE: RunState = { status: 'idle' };

function assertNever(value: never): never {
  throw new Error(`Unhandled run machine input: ${JSON.stringify(value)}`);
}

const TRANSPORT_ERROR = new ChatRunError('transport', 'The chat stream was lost.');

/**
 * Classifies a transport failure into the run error the banner renders.
 *
 * The mapping is the issue's own table: a refusal, an expired session, a run
 * conflict, a rejected body and an unconfigured deployment each get their own
 * state, and everything else is a failure.
 */
export function chatRunErrorFromTransport(error: ChatTransportError): ChatRunError {
  const init = {
    ...(error.runId === undefined ? {} : { runId: error.runId }),
    ...(error.codes === undefined ? {} : { codes: error.codes }),
  };

  if (error.code === 'retries_exhausted') {
    return new ChatRunError('transport', error.message, init);
  }
  if (error.status === 400) {
    return error.code === 'CLIENT_VERSION_UNSUPPORTED'
      ? new ChatRunError('refusal', error.message, init)
      : new ChatRunError('invalid', error.message, init);
  }
  if (error.status === 401 || error.status === 403) {
    return new ChatRunError('unauthorized', error.message, init);
  }
  if (error.status === 409) return new ChatRunError('conflict', error.message, init);
  if (error.status === 422) return new ChatRunError('invalid', error.message, init);
  if (error.status === 503) return new ChatRunError('unavailable', error.message, init);
  if (error.status === null) return new ChatRunError('transport', error.message, init);
  return new ChatRunError('failed', error.message, init);
}

/** Whether a `finish` status parks the run on a person. */
function parkedReason(status: ChatFinishStatus): 'approval' | 'grant' | null {
  if (status === 'waiting_approval') return 'approval';
  if (status === 'awaiting_grant') return 'grant';
  return null;
}

function onSend(state: RunState): RunState {
  switch (state.status) {
    case 'idle':
    case 'error':
      return { status: 'sending' };
    case 'sending':
    case 'streaming':
    case 'reconnecting':
    case 'awaiting_approval':
    case 'attaching_active_run':
      return state;
    default:
      return assertNever(state);
  }
}

function onRetry(state: RunState): RunState {
  switch (state.status) {
    case 'error':
      // A new-turn Retry exists only for a turn this surface can send again: a
      // terminal `failed` run, or an error that created no run at all. Any other
      // error is Reconnect's business.
      return state.error.kind === 'failed' || state.error.kind === 'unavailable'
        ? { status: 'sending' }
        : state;
    case 'idle':
    case 'sending':
    case 'streaming':
    case 'reconnecting':
    case 'awaiting_approval':
    case 'attaching_active_run':
      return state;
    default:
      return assertNever(state);
  }
}

function onStreamOpen(state: RunState): RunState {
  switch (state.status) {
    case 'reconnecting':
      return { status: 'streaming' };
    case 'idle':
    case 'sending':
    case 'streaming':
    case 'awaiting_approval':
    case 'attaching_active_run':
    case 'error':
      return state;
    default:
      return assertNever(state);
  }
}

function onFrameAdmitted(state: RunState): RunState {
  switch (state.status) {
    case 'sending':
    case 'reconnecting':
    case 'attaching_active_run':
    case 'streaming':
      return { status: 'streaming' };
    case 'idle':
    case 'awaiting_approval':
    case 'error':
      return state;
    default:
      return assertNever(state);
  }
}

function onStreamBreak(state: RunState): RunState {
  switch (state.status) {
    case 'sending':
    case 'streaming':
    case 'reconnecting':
    case 'attaching_active_run':
      return { status: 'reconnecting' };
    case 'idle':
    case 'awaiting_approval':
    case 'error':
      return state;
    default:
      return assertNever(state);
  }
}

function onStreamEnded(state: RunState): RunState {
  switch (state.status) {
    case 'sending':
    case 'streaming':
    case 'reconnecting':
    case 'attaching_active_run':
      // `[DONE]` with no `finish` yet: the run's own event page decides the
      // terminal state, so the surface stops claiming a stream it no longer has.
      return { status: 'idle' };
    case 'idle':
    case 'awaiting_approval':
    case 'error':
      return state;
    default:
      return assertNever(state);
  }
}

function onRetriesExhausted(state: RunState): RunState {
  switch (state.status) {
    case 'sending':
    case 'streaming':
    case 'reconnecting':
    case 'attaching_active_run':
      return { status: 'error', error: TRANSPORT_ERROR };
    case 'idle':
    case 'awaiting_approval':
    case 'error':
      return state;
    default:
      return assertNever(state);
  }
}

function finishState(status: ChatFinishStatus): RunState {
  const parked = parkedReason(status);
  if (parked !== null) return { status: 'awaiting_approval', reason: parked };
  if (status === 'succeeded' || status === 'succeeded_with_tool_errors') {
    // The partial marker lives on the message; the run itself succeeded.
    return { status: 'idle' };
  }
  return {
    status: 'error',
    error: new ChatRunError('failed', 'The run failed.'),
  };
}

function onFinish(state: RunState, status: ChatFinishStatus): RunState {
  switch (state.status) {
    case 'error':
      // A more specific failure already won; a generic finish must not erase it.
      return state;
    case 'idle':
    case 'sending':
    case 'streaming':
    case 'reconnecting':
    case 'awaiting_approval':
    case 'attaching_active_run':
      return finishState(status);
    default:
      return assertNever(state);
  }
}

function onErrorChunk(state: RunState, message: string): RunState {
  switch (state.status) {
    case 'error':
    case 'idle':
      return state;
    case 'sending':
    case 'streaming':
    case 'reconnecting':
    case 'awaiting_approval':
    case 'attaching_active_run':
      return { status: 'error', error: new ChatRunError('failed', message) };
    default:
      return assertNever(state);
  }
}

function onHttpError(state: RunState, error: ChatRunError): RunState {
  // The error's classification is the whole answer; the previous state only
  // matters to the handlers that must not overwrite it.
  void state;
  return { status: 'error', error };
}

function onAttach(state: RunState): RunState {
  void state;
  return { status: 'attaching_active_run' };
}

function onApprovalSubmitted(state: RunState): RunState {
  switch (state.status) {
    case 'awaiting_approval':
      return { status: 'attaching_active_run' };
    case 'idle':
    case 'sending':
    case 'streaming':
    case 'reconnecting':
    case 'attaching_active_run':
    case 'error':
      return state;
    default:
      return assertNever(state);
  }
}

function onApprovalSettled(state: RunState, outcome: ApprovalSettleOutcome): RunState {
  switch (state.status) {
    case 'awaiting_approval':
      // Only an accepted decision moved the run, so only it needs a read. Every
      // refusal — expired, already decided, missing — leaves nothing to wait for:
      // the card settles and the surface is idle. A caller that has more to read
      // after a refusal starts that read itself.
      return outcome === 'accepted' ? { status: 'attaching_active_run' } : { status: 'idle' };
    case 'idle':
    case 'sending':
    case 'streaming':
    case 'reconnecting':
    case 'attaching_active_run':
    case 'error':
      return state;
    default:
      return assertNever(state);
  }
}

function onContinueGrant(state: RunState): RunState {
  switch (state.status) {
    case 'awaiting_approval':
      return state.reason === 'grant' ? { status: 'sending' } : state;
    case 'idle':
    case 'sending':
    case 'streaming':
    case 'reconnecting':
    case 'attaching_active_run':
    case 'error':
      return state;
    default:
      return assertNever(state);
  }
}

function onEventsTerminal(state: RunState, status: string, terminal: boolean): RunState {
  if (terminal) {
    if (status === 'failed') {
      return {
        status: 'error',
        error: new ChatRunError('failed', 'The run ended without finishing successfully.'),
      };
    }
    // `succeeded` and `succeeded_with_tool_errors` are both terminal success; the
    // partial marker is the message's, not the run's.
    return { status: 'idle' };
  }
  if (status === 'waiting_approval') return { status: 'awaiting_approval', reason: 'approval' };
  if (status === 'awaiting_grant') return { status: 'awaiting_approval', reason: 'grant' };
  if (status === 'running' || status === 'waiting_children') return { status: 'streaming' };
  switch (state.status) {
    case 'idle':
    case 'sending':
    case 'streaming':
    case 'reconnecting':
    case 'awaiting_approval':
    case 'attaching_active_run':
    case 'error':
      return state;
    default:
      return assertNever(state);
  }
}

/**
 * The next state. Every `(state, event)` pair is defined: a pair with no rule
 * returns its input state unchanged.
 */
export function transition(state: RunState, event: RunEvent): RunState {
  switch (event.type) {
    case 'send':
      return onSend(state);
    case 'retry':
      return onRetry(state);
    case 'stream-open':
      return onStreamOpen(state);
    case 'frame-admitted':
      return onFrameAdmitted(state);
    case 'stream-break':
      return onStreamBreak(state);
    case 'stream-ended':
      return onStreamEnded(state);
    case 'retries-exhausted':
      return onRetriesExhausted(state);
    case 'finish':
      return onFinish(state, event.status);
    case 'error-chunk':
      return onErrorChunk(state, event.message);
    case 'http-error':
      return onHttpError(state, event.error);
    case 'attach':
      return onAttach(state);
    case 'approval-submitted':
      return onApprovalSubmitted(state);
    case 'approval-settled':
      return onApprovalSettled(state, event.outcome);
    case 'continue-grant':
      return onContinueGrant(state);
    case 'events-terminal':
      return onEventsTerminal(state, event.status, event.terminal);
    case 'reset':
      return IDLE;
    default:
      return assertNever(event);
  }
}

/**
 * Whether a `send` starts a new turn from this state.
 *
 * This asks the machine's own `send` rule, the one `runTurn` enforces: `onSend`
 * returns a fresh `sending` state only where the event is accepted and hands back
 * the same state object where it is refused, so identity is the acceptance test.
 * A `sending` state is not `canStartTurn`: a second send there is refused, and
 * only the status comparison would misread it as a new turn because the status is
 * already `'sending'`. The page reads the composer's enabled state from here, so
 * the control cannot drift from the machine.
 */
export function canStartTurn(state: RunState): boolean {
  return transition(state, { type: 'send' }) !== state;
}

/** Every event kind, for the table-driven totality test. */
export const RUN_EVENTS: readonly RunEvent['type'][] = [
  'send',
  'retry',
  'stream-open',
  'frame-admitted',
  'stream-break',
  'stream-ended',
  'retries-exhausted',
  'finish',
  'error-chunk',
  'http-error',
  'attach',
  'approval-submitted',
  'approval-settled',
  'continue-grant',
  'events-terminal',
  'reset',
];
