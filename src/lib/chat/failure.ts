import { parseClientVersionRefusal } from '../client-version-refusal';
import { imageAdmissionCodeFrom, type ImageRefusalCode } from './image-admission';

// What the surface tells a person when a turn or a stream failed.
//
// This is presentation, not execution state: assistant-ui owns the run and the
// live tree, the thin transport owns the ingress latches, and the open
// interrupts say whether the run is parked. This module turns those facts into
// the one union `ChatErrorBanner` renders.

/** The one failure the surface is showing, or `none`. */
export type ChatFailure =
  | { readonly kind: 'none' }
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
  /** `503 image_service_unavailable`: the Agent could not reach the image service. */
  | { readonly kind: 'image_service_unavailable' }
  /** `RUN_ERROR` or a spent stream: the reply did not finish. */
  | { readonly kind: 'failed' }
  /** The stream dropped; a fresh stored-tree load resumes from the server. */
  | { readonly kind: 'disconnected' }
  /** The run parked on a tool approval only the person can decide. */
  | { readonly kind: 'awaiting_approval' }
  /** The run parked waiting for a fresh bearer token. */
  | { readonly kind: 'awaiting_grant' }
  /** `409 idempotency_conflict`: the same turn key named a different body. */
  | { readonly kind: 'idempotency_conflict' }
  /** `422 invalid_branch_command` / `invalid_branch_path`: the draft is kept. */
  | { readonly kind: 'branch_invalid' };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * The closed terminal `RUN_ERROR` code vocabulary the Agent may put on the
 * runtime error. A terminal run error is not a transport failure: its message
 * can mention a provider's own words, so the known code is classified first.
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

/** The surface failure named by one HTTP status and parsed body. */
export function failureForResponse(status: number, payload: unknown): ChatFailure {
  const refusal = parseClientVersionRefusal(status, payload);
  if (refusal !== null) {
    return {
      kind: 'refusal',
      minimum: refusal.minimumClientVersion,
      received: refusal.receivedClientVersion,
    };
  }
  if (status === 401 || status === 403) return { kind: 'unauthorized' };
  if (status === 404) return { kind: 'none' };
  if (status === 409 && isRecord(payload)) {
    if (payload.error === 'idempotency_conflict') return { kind: 'idempotency_conflict' };
    // `run_active` / `approval_pending` reload the stored tree and follow the
    // authoritative run natively; no custom gate or banner action is added.
    if (payload.error === 'run_active' || payload.error === 'approval_pending') return { kind: 'none' };
    return { kind: 'failed' };
  }
  if (status === 422) {
    if (isRecord(payload)
      && (payload.error === 'invalid_branch_command' || payload.error === 'invalid_branch_path')) {
      return { kind: 'branch_invalid' };
    }
    const imageCode = imageAdmissionCodeFrom(status, payload);
    if (imageCode === 'image_service_unavailable') return { kind: 'image_service_unavailable' };
    if (imageCode !== null) return { kind: 'image_refused', code: imageCode };
    return { kind: 'invalid' };
  }
  if (status === 503) {
    if (isRecord(payload) && payload.error === 'image_service_unavailable') {
      return { kind: 'image_service_unavailable' };
    }
    return { kind: 'unavailable' };
  }
  if (status === 408 || status === 504) return { kind: 'disconnected' };
  if (status === 400) return { kind: 'invalid' };
  return { kind: 'failed' };
}

/**
 * The failure one thrown request or run represents.
 *
 * `@ag-ui/client` raises an `Error` carrying the response `status` and the
 * parsed `payload`, so the same classifier that the request wrapper uses decides
 * what a person reads. A `RUN_ERROR` arrives as a plain `Error` and is a failed
 * reply; an aborted run is not a failure at all.
 */
export function failureFor(error: unknown): ChatFailure {
  if (isRecord(error) && error.name === 'AbortError') return { kind: 'none' };

  if (isRecord(error) && typeof error.code === 'string' && TERMINAL_RUN_ERROR_CODES.has(error.code)) {
    return { kind: 'failed' };
  }

  if (isRecord(error) && typeof error.status === 'number') {
    return failureForResponse(error.status, error.payload);
  }

  const message = error instanceof Error ? error.message : String(error);
  if (/network|fetch|connection|stream/i.test(message)) return { kind: 'disconnected' };
  return { kind: 'failed' };
}

/** Whether a standing failure stops the composer. */
export function blocksSend(failure: ChatFailure): boolean {
  return failure.kind === 'refusal' || failure.kind === 'unauthorized';
}
