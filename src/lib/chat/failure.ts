import { parseClientVersionRefusal } from '../client-version-refusal';
import { imageAdmissionCodeFrom, type ImageRefusalCode } from './image-admission';

// What the surface tells a person when a request or stream failed. This is
// presentation, not execution state: the server rows own history and statuses,
// the runtime owns the live view and Service owns every action outcome.

/** The one failure the surface is showing, or `none`. */
export type ChatFailure =
  | { readonly kind: 'none' }
  /** `400 CLIENT_VERSION_UNSUPPORTED`: this build is below the server floor. */
  | { readonly kind: 'refusal'; readonly minimum: number | null; readonly received: number | null }
  /** `401`/`403`: the session ended; the shell replaces the surface. */
  | { readonly kind: 'unauthorized' }
  /** `503`: the surface is not serving right now; nothing was admitted. */
  | { readonly kind: 'unavailable' }
  /** `422`: the server refused the body, so nothing was admitted. */
  | { readonly kind: 'invalid' }
  /** A 422 admission refusal naming an image error; the draft returns to the composer. */
  | { readonly kind: 'image_refused'; readonly code: ImageRefusalCode }
  /** `503 image_service_unavailable`: the server could not reach the image service. */
  | { readonly kind: 'image_service_unavailable' }
  /** The reply failed, or the request failed with no more specific reason. */
  | { readonly kind: 'failed' }
  /** A transport failure; a fresh read/retry follows the server. */
  | { readonly kind: 'disconnected' }
  /** `409 idempotency_conflict`: the same turn key named a different body. */
  | { readonly kind: 'idempotency_conflict' }
  /** `409 reply_active`: the current reply must finish or be stopped. */
  | { readonly kind: 'reply_active' }
  /** The accepted snapshot pointer moved between history pages; reload from the first page. */
  | { readonly kind: 'snapshot_changed' };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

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
    if (payload.error === 'reply_active') return { kind: 'reply_active' };
    return { kind: 'failed' };
  }
  if (status === 422) {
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
 * The failure one thrown request represents. `ChatSessionError` carries
 * `status` + `body`; an aborted fetch is not a failure at all.
 */
export function failureFor(error: unknown): ChatFailure {
  if (isRecord(error) && error.name === 'AbortError') return { kind: 'none' };
  if (isRecord(error) && typeof error.status === 'number') {
    return failureForResponse(error.status, error.body ?? error.payload);
  }
  const message = error instanceof Error ? error.message : String(error);
  if (/network|fetch|connection|stream/i.test(message)) return { kind: 'disconnected' };
  return { kind: 'failed' };
}

/** Whether a standing failure stops the composer. */
export function blocksSend(failure: ChatFailure): boolean {
  return failure.kind === 'refusal' || failure.kind === 'unauthorized';
}
