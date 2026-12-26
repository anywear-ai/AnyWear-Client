// Direct execution of the frozen Allow request against the existing Service.
//
// After the Agent has durably recorded `allow_intent`, the Client calls the
// existing Service endpoint itself with the owner's current in-memory bearer,
// the frozen body and the ordinary Service `Idempotency-Key`. The Agent never
// proxies the bearer. The ordinary Service receipt belongs to the Service and
// lasts its normal seven-day window; after that window or record cleanup a
// retry may be treated as a new request and charge again. Nothing here retries
// automatically and nothing here runs on reload, branch change or reconnect:
// `execute` only runs inside an explicit Allow/retry click.

import type { AxiosAdapter } from 'axios';
import type { PostVtoGenerations202, PostVtoGenerationsBody } from '../../api/model';
import { postVtoGenerations } from '../../api/endpoints/vto/vto';
import { postWardrobeUpload } from '../../api/endpoints/wardrobe/wardrobe';
import type { FrozenServiceRequest } from './actions-api';

/** The outcome of one explicit direct Service Allow call. */
export type AllowServiceOutcome =
  | { readonly kind: 'accepted'; readonly effectId: string }
  | { readonly kind: 'unresolved'; readonly reason: string; readonly status?: number };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function vtoBody(value: unknown): PostVtoGenerationsBody | null {
  if (!isRecord(value)) return null;
  const outfit = nonEmptyString(value.outfit_id);
  const wearable = Array.isArray(value.wearable_item_ids)
    && value.wearable_item_ids.length >= 1
    && value.wearable_item_ids.length <= 5
    && value.wearable_item_ids.every((id) => typeof id === 'string' && id !== '');
  if (outfit === null && !wearable) return null;
  return value as PostVtoGenerationsBody;
}

interface WardrobeAddBody {
  readonly source_image_id: string;
}

function wardrobeAddBody(value: unknown): WardrobeAddBody | null {
  if (!isRecord(value)) return null;
  const sourceImageId = nonEmptyString(value.source_image_id);
  if (sourceImageId === null) return null;
  if (Object.keys(value).some((key) => key !== 'source_image_id')) return null;
  return { source_image_id: sourceImageId };
}

function responseStatus(error: unknown): number | null {
  if (!isRecord(error)) return null;
  const response = error.response;
  if (!isRecord(response)) return null;
  return typeof response.status === 'number' ? response.status : null;
}

function unresolved(error: unknown): AllowServiceOutcome {
  const status = responseStatus(error);
  if (status !== null) {
    return {
      kind: 'unresolved',
      reason: status === 409 ? 'service_conflict' : `service_http_${status}`,
      status,
    };
  }
  if (isRecord(error) && (error.name === 'AbortError' || error.name === 'CanceledError')) {
    return { kind: 'unresolved', reason: 'service_aborted' };
  }
  return { kind: 'unresolved', reason: 'service_response_lost' };
}

/**
 * Executes the frozen Service request directly. `postVtoGenerations` and
 * `postWardrobeUpload` are the generated Service clients: they send the
 * current in-memory bearer (through the shared Axios interceptor), the normal
 * Client version header and the supplied ordinary `Idempotency-Key`.
 *
 * Those generated calls go through the shared Axios instance, which normally
 * retries a keyed request once when it gets no response. The Allow path opts
 * out explicitly (`anywearNoNetworkRetry`): a lost response must become an
 * unresolved card, and only the owner's manual retry may issue the next POST.
 */
export interface AllowServiceExecutorOptions {
  /** Transport adapter override used by the transport-level tests. */
  readonly adapter?: AxiosAdapter;
}

export class AllowServiceExecutor {
  readonly #adapter: AxiosAdapter | undefined;

  constructor(options: AllowServiceExecutorOptions = {}) {
    this.#adapter = options.adapter;
  }

  async execute(
    request: FrozenServiceRequest,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<AllowServiceOutcome> {
    const headers = {
      'Content-Type': 'application/json',
      'Idempotency-Key': request.idempotency_key,
    };
    const requestOptions = {
      headers,
      // One explicit owner action = one Service POST. Never let the shared
      // no-response interceptor add a hidden retry to this Allow.
      anywearNoNetworkRetry: true,
      ...(this.#adapter === undefined ? {} : { adapter: this.#adapter }),
    };
    try {
      if (request.path === '/vto/generations') {
        const body = vtoBody(request.body);
        if (body === null) return { kind: 'unresolved', reason: 'invalid_frozen_body' };
        const accepted: PostVtoGenerations202 = await postVtoGenerations(body, requestOptions, options.signal);
        const effectId = isRecord(accepted) ? nonEmptyString(accepted.generation_id) : null;
        if (effectId === null) return { kind: 'unresolved', reason: 'unexpected_service_response' };
        return { kind: 'accepted', effectId };
      }
      if (request.path === '/wardrobe/upload') {
        const body = wardrobeAddBody(request.body);
        if (body === null) return { kind: 'unresolved', reason: 'invalid_frozen_body' };
        // The merged Service contract publishes POST /wardrobe/upload as the
        // union `{reservationId}` | `{source_image_id}` with the 202 union
        // `{itemId, taggingStatus}` | `{add_id}`. The generated function now
        // types the exact frozen `{ source_image_id }` branch and its `add_id`
        // acceptance; anything else is an unexpected response.
        const response = await postWardrobeUpload(body, requestOptions, options.signal);
        if ('add_id' in response) {
          const effectId = nonEmptyString(response.add_id);
          if (effectId !== null) return { kind: 'accepted', effectId };
        }
        return { kind: 'unresolved', reason: 'unexpected_service_response' };
      }
      return { kind: 'unresolved', reason: 'unsupported_service_path' };
    } catch (error) {
      return unresolved(error);
    }
  }
}
