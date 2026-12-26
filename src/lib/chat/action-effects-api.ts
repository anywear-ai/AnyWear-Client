// Direct calls from an Agent-owned card to the existing Service execution API.
//
// Allow confirms through the ordinary VTO / wardrobe endpoints with the stable
// chat-action key. Submitted cards read and cancel only the existing (or new
// no-DDL) effect records. There is no Service proposal, gate, decision or
// summary route here, and no card expiry/age input.

import { parseClientVersionRefusal } from '../client-version-refusal';
import { useClientVersionRefusalStore } from '../../store/clientVersionRefusalStore';
import type { ChatVtoActionRequest, ChatWardrobeActionRequest } from './chat-session-api';

export type ActionEffectState = 'pending' | 'processing' | 'succeeded' | 'failed' | 'cancelled';

export interface VtoAccepted {
  readonly generation_id: string;
  readonly outfit_id: string;
}

/** Exact `WardrobeAddView` from the Service source branch and add routes. */
export interface WardrobeAddView {
  readonly add_id: string;
  readonly state: ActionEffectState;
  readonly item_id: string | null;
  readonly error_code: string | null;
}

export interface VtoEffectView {
  readonly effect_id: string;
  readonly state: ActionEffectState;
  readonly image_id: string | null;
  readonly error_code: string | null;
  readonly error_message: string | null;
  readonly credit_refunded: boolean | null;
}

export class ActionEffectError extends Error {
  readonly status: number;
  readonly code: string | null;
  readonly body: unknown;

  constructor(status: number, code: string | null, body: unknown, message?: string) {
    super(message ?? `Service effect request failed (${status}${code === null ? '' : ` ${code}`})`);
    this.name = 'ActionEffectError';
    this.status = status;
    this.code = code;
    this.body = body;
  }
}

export interface ActionEffectsClientConfig {
  readonly baseUrl: string;
  readonly clientVersion: number;
  readonly getAuthToken: () => Promise<string>;
  readonly fetch?: (url: string, init: RequestInit) => Promise<Response>;
  readonly onUnauthorized?: () => void | Promise<void>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function nullableString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function actionEffectState(value: unknown): ActionEffectState | null {
  return value === 'pending' || value === 'processing' || value === 'succeeded'
    || value === 'failed' || value === 'cancelled'
    ? value
    : null;
}

function parseVtoAccepted(value: unknown): VtoAccepted | null {
  if (!isRecord(value)) return null;
  const generationId = nonEmptyString(value.generation_id);
  const outfitId = nonEmptyString(value.outfit_id);
  if (generationId === null || outfitId === null) return null;
  return { generation_id: generationId, outfit_id: outfitId };
}

export function parseWardrobeAddView(value: unknown): WardrobeAddView | null {
  if (!isRecord(value)) return null;
  const addId = nonEmptyString(value.add_id);
  const state = actionEffectState(value.state);
  if (addId === null || state === null) return null;
  if (!Object.prototype.hasOwnProperty.call(value, 'item_id')
    || !Object.prototype.hasOwnProperty.call(value, 'error_code')) return null;
  if (value.item_id !== null && typeof value.item_id !== 'string') return null;
  if (value.error_code !== null && typeof value.error_code !== 'string') return null;
  return {
    add_id: addId,
    state,
    item_id: value.item_id,
    error_code: value.error_code,
  };
}

/** Maps the existing `GET /vto/generations/{id}` status payload. */
export function parseVtoStatus(value: unknown): VtoEffectView | null {
  if (!isRecord(value)) return null;
  const generationId = nonEmptyString(value.generation_id);
  if (generationId === null) return null;
  let state: ActionEffectState;
  switch (value.status) {
    case 'Pending':
      state = 'pending';
      break;
    case 'Processing':
      state = 'processing';
      break;
    case 'Complete':
      state = 'succeeded';
      break;
    case 'Failed':
      state = 'failed';
      break;
    default:
      return null;
  }
  const errorMessage = nullableString(value.error_message)
    ?? nullableString(value.errorMessage);
  let errorCode = nullableString(value.error_code)
    ?? nullableString(value.errorCode);
  if (state === 'failed' && (errorCode === 'cancelled_by_owner' || errorMessage === 'Cancelled by owner')) {
    state = 'cancelled';
    errorCode = 'cancelled_by_owner';
  }
  const imageId = nullableString(value.imageId) ?? nullableString(value.image_id);
  const creditRefunded = typeof value.credit_refunded === 'boolean' ? value.credit_refunded : null;
  return {
    effect_id: generationId,
    state,
    image_id: imageId,
    error_code: errorCode,
    error_message: errorMessage,
    credit_refunded: creditRefunded,
  };
}

function parseVtoCancelResponse(value: unknown): VtoEffectView | null {
  if (!isRecord(value)) return null;
  const generationId = nonEmptyString(value.generation_id);
  if (generationId === null || value.status !== 'Failed' || value.error_code !== 'cancelled_by_owner') return null;
  if (typeof value.credit_refunded !== 'boolean') return null;
  return {
    effect_id: generationId,
    state: 'cancelled',
    image_id: null,
    error_code: 'cancelled_by_owner',
    error_message: 'Cancelled by owner',
    credit_refunded: value.credit_refunded,
  };
}

/**
 * A 409 `effect_terminal` means success already committed and is never undone.
 * Keep only the explicit terminal state the conflict names; do not infer one.
 */
export function terminalEffectFromConflict(
  kind: 'vto.start' | 'wardrobe.add_item',
  effectId: string,
  body: unknown,
): VtoEffectView | WardrobeAddView | null {
  if (!isRecord(body) || body.error !== 'effect_terminal') return null;
  if (kind === 'vto.start') {
    return {
      effect_id: effectId,
      state: 'succeeded',
      image_id: null,
      error_code: null,
      error_message: null,
      credit_refunded: null,
    };
  }
  if (kind === 'wardrobe.add_item') {
    return {
      add_id: effectId,
      state: 'succeeded',
      item_id: stringOrNull(body.item_id),
      error_code: null,
    };
  }
  return null;
}

function stringOrNull(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function recordRefusal(status: number, body: unknown): void {
  const refusal = parseClientVersionRefusal(status, body);
  if (refusal !== null) useClientVersionRefusalStore.getState().recordRefusal(refusal);
}

async function responseBody(response: Response): Promise<unknown> {
  try {
    return await response.clone().json();
  } catch {
    return undefined;
  }
}

export class ActionEffectsClient {
  readonly #config: ActionEffectsClientConfig;
  readonly #fetch: (url: string, init: RequestInit) => Promise<Response>;

  constructor(config: ActionEffectsClientConfig) {
    this.#config = { ...config, baseUrl: config.baseUrl.replace(/\/$/, '') };
    this.#fetch = config.fetch ?? ((url, init) => fetch(url, init));
  }

  async #headers(extra: Record<string, string> = {}): Promise<Headers> {
    const token = await this.#config.getAuthToken();
    return new Headers({
      Authorization: `Bearer ${token}`,
      'X-AnyWear-Client-Version': String(this.#config.clientVersion),
      Accept: 'application/json',
      ...extra,
    });
  }

  #url(path: string): string {
    return `${this.#config.baseUrl}${path}`;
  }

  async #failure(response: Response): Promise<ActionEffectError> {
    const body = await responseBody(response);
    const code = isRecord(body) ? nonEmptyString(body.error) : null;
    const message = isRecord(body) ? nonEmptyString(body.message) : null;
    recordRefusal(response.status, body);
    if (response.status === 401 || response.status === 403) {
      try {
        await this.#config.onUnauthorized?.();
      } catch {
        // Never hide the refused response behind the session-end handoff.
      }
    }
    return new ActionEffectError(response.status, code, body, message ?? undefined);
  }

  async #accepted(response: Response): Promise<unknown> {
    if (!response.ok) throw await this.#failure(response);
    const body: unknown = await response.json();
    if (response.status !== 202) {
      throw new ActionEffectError(response.status, null, body, 'The Service did not accept this effect (expected 202)');
    }
    return body;
  }

  /** `POST /vto/generations` with only the immutable request and the stable key. */
  async confirmVto(request: ChatVtoActionRequest, confirmationKey: string): Promise<VtoAccepted> {
    const response = await this.#fetch(this.#url('/vto/generations'), {
      method: 'POST',
      headers: await this.#headers({
        'Content-Type': 'application/json',
        'Idempotency-Key': confirmationKey,
      }),
      body: JSON.stringify(request),
    });
    const accepted = parseVtoAccepted(await this.#accepted(response));
    if (accepted === null) throw new Error('The accepted VTO response is incomplete');
    return accepted;
  }

  /** `POST /wardrobe/upload` source_image_id branch with the stable key. */
  async confirmWardrobe(
    request: ChatWardrobeActionRequest,
    confirmationKey: string,
  ): Promise<WardrobeAddView> {
    const response = await this.#fetch(this.#url('/wardrobe/upload'), {
      method: 'POST',
      headers: await this.#headers({
        'Content-Type': 'application/json',
        'Idempotency-Key': confirmationKey,
      }),
      body: JSON.stringify({ source_image_id: request.source_image_id }),
    });
    const view = parseWardrobeAddView(await this.#accepted(response));
    if (view === null) throw new Error('The accepted wardrobe-add view is incomplete');
    return view;
  }

  async getVtoStatus(generationId: string, options: { readonly signal?: AbortSignal } = {}): Promise<VtoEffectView> {
    const response = await this.#fetch(
      this.#url(`/vto/generations/${encodeURIComponent(generationId)}`),
      { method: 'GET', headers: await this.#headers(), signal: options.signal },
    );
    if (!response.ok) throw await this.#failure(response);
    const view = parseVtoStatus(await response.json());
    if (view === null) throw new Error('The VTO status response is incomplete');
    return view;
  }

  async cancelVto(generationId: string, options: { readonly signal?: AbortSignal } = {}): Promise<VtoEffectView> {
    const response = await this.#fetch(
      this.#url(`/vto/generations/${encodeURIComponent(generationId)}/cancel`),
      { method: 'POST', headers: await this.#headers(), signal: options.signal },
    );
    if (!response.ok) throw await this.#failure(response);
    const view = parseVtoCancelResponse(await response.json());
    if (view === null) throw new Error('The VTO cancel response is incomplete');
    return view;
  }

  async getWardrobeAdd(addId: string, options: { readonly signal?: AbortSignal } = {}): Promise<WardrobeAddView> {
    const response = await this.#fetch(
      this.#url(`/wardrobe/adds/${encodeURIComponent(addId)}`),
      { method: 'GET', headers: await this.#headers(), signal: options.signal },
    );
    if (!response.ok) throw await this.#failure(response);
    const view = parseWardrobeAddView(await response.json());
    if (view === null) throw new Error('The wardrobe-add view is incomplete');
    return view;
  }

  async cancelWardrobeAdd(addId: string, options: { readonly signal?: AbortSignal } = {}): Promise<WardrobeAddView> {
    const response = await this.#fetch(
      this.#url(`/wardrobe/adds/${encodeURIComponent(addId)}/cancel`),
      { method: 'POST', headers: await this.#headers(), signal: options.signal },
    );
    if (!response.ok) throw await this.#failure(response);
    const view = parseWardrobeAddView(await response.json());
    if (view === null) throw new Error('The wardrobe-add cancel response is incomplete');
    return view;
  }
}
