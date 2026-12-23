import { classifyRefusal, type ChatLatch } from './agent-adapter';
import { imageAdmissionCodeFrom, type ImageRefusalCode } from './image-admission';

// What the surface tells a person when a turn or a stream failed.
//
// This is presentation, not execution state: assistant-ui owns the run, the
// adapter owns the ingress latches and the journal reads, and the open
// interrupts say whether the run is parked. This module turns those facts into
// the one union `ChatErrorBanner` renders, so the banner has no classification
// logic of its own and the page has no second state machine.

/** The one failure the surface is showing, or `none`. */
export type ChatFailure =
  | { readonly kind: 'none' }
  /** `409 run_active`: another run holds the conversation, and the response named it. */
  | { readonly kind: 'conflict'; readonly runId: string }
  /** `400 CLIENT_VERSION_UNSUPPORTED`: this build is below the agent's floor. */
  | { readonly kind: 'refusal'; readonly minimum: number | null; readonly received: number | null }
  /** `401`/`403`: the session ended; the shell replaces the surface. */
  | { readonly kind: 'unauthorized' }
  /** `503`: the deployment is not configured, and no run was created. */
  | { readonly kind: 'unavailable' }
  /** `422`: the agent refused the body, so nothing was queued. */
  | { readonly kind: 'invalid' }
  /** `422` admission refusal naming an image error; the draft is handed back to the composer. */
  | { readonly kind: 'image_refused'; readonly code: ImageRefusalCode }
  /** `503 image_service_unavailable`: the Agent could not reach the image service; the draft is not sent. */
  | { readonly kind: 'image_service_unavailable' }
  /** `RUN_ERROR` or a spent stream: the reply did not finish. */
  | { readonly kind: 'failed' }
  /** The stream dropped and the journal read is the repair. */
  | { readonly kind: 'disconnected' }
  /** The run parked on a tool approval only the person can decide. */
  | { readonly kind: 'awaiting_approval' }
  /** The run parked waiting for a fresh bearer token. */
  | { readonly kind: 'awaiting_grant' }
  /**
   * #528: the transcript revision/target is stale (`409 revision_conflict`,
   * `409 edit_target_retired`) or the run is retired (`410 run_retired`). The
   * caller reloads canonical history and adopts the new revision; the stale
   * request is never retried.
   */
  | {
    readonly kind: 'stale';
    readonly reason: 'revision_conflict' | 'edit_target_retired' | 'run_retired';
    readonly transcriptRevision: string | null;
  };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * The closed terminal `RUN_ERROR` code vocabulary the Agent may put on the
 * runtime error (`@assistant-ui/react-ag-ui` copies `RUN_ERROR.code` onto the
 * thrown `Error`). A terminal run error is not a transport failure: its message
 * can mention a provider's own words (for example "stream", "connection" or
 * "fetch"), so the known code must classify it before the message heuristics
 * below. No new `ChatFailure` kind is introduced for any of them.
 */
const TERMINAL_RUN_ERROR_CODES: ReadonlySet<string> = new Set([
  'authorization_expired',
  'approval_expired',
  'model_error',
  'storage_error',
  'max_steps',
  'child_failed',
  'internal_error',
]);

/** The latch as the banner's own union. */
export function failureForLatch(latch: ChatLatch): ChatFailure {
  switch (latch.kind) {
    case 'idle':
      return { kind: 'none' };
    case 'conflict':
      return { kind: 'conflict', runId: latch.runId };
    case 'refusal':
      return {
        kind: 'refusal',
        minimum: latch.refusal.minimumClientVersion,
        received: latch.refusal.receivedClientVersion,
      };
    case 'unauthorized':
      return { kind: 'unauthorized' };
    default:
      return { kind: 'none' };
  }
}

/**
 * The failure one thrown request or run represents.
 *
 * `@ag-ui/client` raises an `Error` carrying the response `status` and the
 * parsed `payload`, so the same classifier the request wrapper uses decides what
 * a person reads. A `RUN_ERROR` arrives as a plain `Error` and is a failed reply;
 * an aborted run is not a failure at all.
 */
export function failureFor(error: unknown): ChatFailure {
  if (isRecord(error) && error.name === 'AbortError') return { kind: 'none' };

  // A terminal RUN_ERROR is a failed reply whatever words its bounded provider
  // message carries. Check the known vocabulary before the transport-like
  // message heuristics so `model_error` cannot be read as a dropped stream.
  if (isRecord(error) && typeof error.code === 'string' && TERMINAL_RUN_ERROR_CODES.has(error.code)) {
    return { kind: 'failed' };
  }

  if (isRecord(error)) {
    const status = typeof error.status === 'number' ? error.status : undefined;
    if (status !== undefined) {
      const latch = classifyRefusal(status, error.payload);
      if (latch !== null) return failureForLatch(latch);
      const payload = isRecord(error.payload) ? error.payload : undefined;
      const code = payload !== undefined && typeof payload.error === 'string' ? payload.error : null;
      if (status === 409 && (code === 'revision_conflict' || code === 'edit_target_retired')) {
        const revision = payload !== undefined && payload.transcript_revision !== undefined
          ? String(payload.transcript_revision)
          : null;
        return { kind: 'stale', reason: code, transcriptRevision: revision };
      }
     const imageCode = imageAdmissionCodeFrom(status, error.payload);
      if (imageCode === 'image_service_unavailable') return { kind: 'image_service_unavailable' };
      if (imageCode !== null) return { kind: 'image_refused', code: imageCode };
      if (status === 410 && code === 'run_retired') {
        const revision = payload !== undefined && payload.transcript_revision !== undefined
          ? String(payload.transcript_revision)
          : null;
        return { kind: 'stale', reason: 'run_retired', transcriptRevision: revision };
      }
      if (status === 422) return { kind: 'invalid' };
      if (status === 503) return { kind: 'unavailable' };
      if (status === 408 || status === 504) return { kind: 'disconnected' };
      return { kind: 'failed' };
    }
  }

  const message = error instanceof Error ? error.message : String(error);
  if (/network|fetch|connection|stream/i.test(message)) return { kind: 'disconnected' };
  return { kind: 'failed' };
}

/** Whether the failure stops the composer: nothing can be sent while it stands. */
export function blocksSend(failure: ChatFailure): boolean {
  return failure.kind === 'conflict'
    || failure.kind === 'refusal'
    || failure.kind === 'unauthorized'
    || failure.kind === 'invalid'
    || failure.kind === 'stale';
}
