// Durable Stop/cancellation (#508).
//
// A local abort is not cancellation. The app-owned capture handler intercepts
// the official composer Stop control only while a run is genuinely generating,
// sends the owner-scoped cancel command through the Agent transport for a
// verified durable run id, and keeps the stream/pending/old branch until the
// server has durably reconciled the stop. These helpers are the framework-free
// vocabulary and parsers shared by the page, the agent adapter and the tests.

/** What the surface is asking about a Stop command. Never persisted. */
export type StopRequestState = 'idle' | 'stopping' | 'unconfirmed';

export const STOPPING_COPY = 'Stopping…';
export const STOP_UNCONFIRMED_COPY =
  'Can’t confirm the stop yet; the reply may still be continuing.';
export const STOP_RETRY_LABEL = 'Try stopping again';
export const STOPPED_REPLACEMENT_COPY =
  'Generation stopped; the previous reply is unchanged.';

export type CancelRunStatus =
  | 'cancelled'
  | 'succeeded'
  | 'succeeded_with_tool_errors'
  | 'failed';
export type CancelRunOutcome = 'cancelled' | 'already_cancelled' | 'already_terminal';

/** The HTTP 200 body of `POST /chat/runs/{runId}/cancel`. */
export interface CancelRunResult {
  readonly runId: string;
  readonly status: CancelRunStatus;
  readonly terminal: boolean;
  readonly outcome: CancelRunOutcome;
  readonly stopReason: string | null;
  readonly errorCode: string | null;
  readonly lastSeq: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The owner-scoped cancel command path for one durable run id. */
export function cancelRunPath(durableRunId: string): string {
  return `/chat/runs/${encodeURIComponent(durableRunId)}/cancel`;
}

const CANCEL_STATUSES: ReadonlySet<string> = new Set([
  'cancelled',
  'succeeded',
  'succeeded_with_tool_errors',
  'failed',
]);

const CANCEL_OUTCOMES: ReadonlySet<string> = new Set([
  'cancelled',
  'already_cancelled',
  'already_terminal',
]);

/**
 * Parses the cancel command's reconciled response defensively. Anything that
 * does not name this run with a closed status/outcome and terminal=true is not
 * confirmation and must not clear the running state.
 */
export function parseCancelRunResult(body: unknown, expectedRunId: string): CancelRunResult | null {
  if (!isRecord(body)) return null;
  if (body.run_id !== expectedRunId) return null;
  if (body.terminal !== true) return null;
  const status = body.status;
  const outcome = body.outcome;
  if (typeof status !== 'string' || !CANCEL_STATUSES.has(status)) return null;
  if (typeof outcome !== 'string' || !CANCEL_OUTCOMES.has(outcome)) return null;
  if (typeof body.last_seq !== 'number' || !Number.isSafeInteger(body.last_seq) || body.last_seq < 0) {
    return null;
  }
  return {
    runId: expectedRunId,
    status: status as CancelRunStatus,
    terminal: true,
    outcome: outcome as CancelRunOutcome,
    stopReason: typeof body.stop_reason === 'string' ? body.stop_reason : null,
    errorCode: typeof body.error_code === 'string' ? body.error_code : null,
    lastSeq: body.last_seq,
  };
}

/** Whether the response confirms a durable cancellation (cancelled or already cancelled). */
export function isCancelledCancelResult(result: CancelRunResult): boolean {
  if (result.outcome === 'cancelled' || result.outcome === 'already_cancelled') {
    return result.status === 'cancelled';
  }
  return result.outcome === 'already_terminal' && result.status === 'cancelled';
}

/** Whether the cancel command lost the race to a committed success. */
export function isSuccessfulTerminalCancelResult(result: CancelRunResult): boolean {
  return result.outcome === 'already_terminal'
    && (result.status === 'succeeded' || result.status === 'succeeded_with_tool_errors');
}

/** Whether the cancel command lost the race to a terminal failure. */
export function isFailedTerminalCancelResult(result: CancelRunResult): boolean {
  return result.outcome === 'already_terminal' && result.status === 'failed';
}

/** Whether a wire event is the cancellation terminator (`RUN_FINISHED` cancelled). */
export function isCancelledRunFinishedEvent(event: unknown): boolean {
  return isRecord(event)
    && event.type === 'RUN_FINISHED'
    && isRecord(event.outcome)
    && event.outcome.type === 'cancelled';
}

/** The durable run id a protocol run id (`${durableRunId}#${attempt}`) names. */
export function durableRunIdOfProtocolRunId(runId: unknown): string | null {
  if (typeof runId !== 'string' || runId === '') return null;
  const hash = runId.indexOf('#');
  if (hash <= 0) return null;
  return runId.slice(0, hash);
}

/** The durable run id a terminal cancelled payload names, if any. */
export function cancelledDurableRunIdOfEvent(event: unknown): string | null {
  if (!isCancelledRunFinishedEvent(event) || !isRecord(event)) return null;
  return durableRunIdOfProtocolRunId(event.runId);
}

/**
 * The official thread composer's cancel button for an event target.
 *
 * Matches the exact rendered `.aui-composer-cancel` button, including nested
 * SVG/path targets. The Edit Composer's own Cancel button has no such class
 * and is additionally excluded by its editing wrapper.
 */
export function stopControlForTarget(target: EventTarget | null): Element | null {
  const element = target as Element | null;
  if (element === null || typeof element !== 'object' || typeof element.closest !== 'function') {
    return null;
  }
  const button = element.closest('button.aui-composer-cancel');
  if (button === null) return null;
  if (button.closest('.aui-edit-composer-root, [data-slot="aui_edit-composer-wrapper"]') !== null) {
    return null;
  }
  return button;
}

/** The keyboard keys that activate a button (Enter and Space, including legacy aliases). */
export function isStopActivationKey(key: string): boolean {
  return key === 'Enter' || key === ' ' || key === 'Spacebar' || key === 'Space';
}
