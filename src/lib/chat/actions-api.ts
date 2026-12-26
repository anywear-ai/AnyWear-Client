// The #559 Agent-owned immutable action-card transitions.
//
// The graph is read-only: cards come from accepted history as allowlisted
// `action` parts, and the Agent owns their durable lifecycle
// open -> declined | open -> allow_intent -> unknown -> submitted. Service owns
// every effect and its usual idempotency record; Service carries no card state.
// The Client calls these Agent transitions with its owner bearer and no
// credential is stored anywhere.

import type { ChatActionCost, ChatActionState } from './chat-session-api';

export type AgentActionTerminalState = 'declined' | 'submitted';
export type AllowableActionState = 'allow_intent' | 'unknown';

export interface ActionTransitionReceipt {
  readonly action_id: string;
  readonly conversation_id: string;
  readonly state: ChatActionState;
  readonly view_checkpoint_id: string;
  readonly effect_id?: string;
}

/**
 * The frozen ordinary Service request returned by the allow-intent response.
 * The Client calls this path directly with the current in-memory bearer. The
 * idempotency key is a normal Service key minted once and frozen by the Agent.
 */
export interface FrozenServiceRequest {
  readonly method: 'POST';
  readonly path: '/vto/generations' | '/wardrobe/upload';
  readonly idempotency_key: string;
  readonly body: unknown;
}

export interface AllowActionResult extends ActionTransitionReceipt {
  readonly state: AllowableActionState;
  readonly service_request: FrozenServiceRequest;
  readonly disclosed_cost: ChatActionCost | null;
}

export class ActionApiError extends Error {
  readonly status: number;
  readonly code: string | null;
  readonly body: unknown;
  /** The current durable card state a 409 `action_conflict` reports, if any. */
  readonly state: ChatActionState | null;

  constructor(status: number, code: string | null, body: unknown, message?: string) {
    super(message ?? `Action request failed (${status}${code === null ? '' : ` ${code}`})`);
    this.name = 'ActionApiError';
    this.status = status;
    this.code = code;
    this.body = body;
    this.state = isRecord(body) && isActionState(body.state) ? body.state : null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

export function isActionState(value: unknown): value is ChatActionState {
  return value === 'open' || value === 'declined' || value === 'allow_intent'
    || value === 'unknown' || value === 'submitted';
}

function parseCost(value: unknown): ChatActionCost | null {
  if (!isRecord(value)) return null;
  if (typeof value.credits !== 'number' || !Number.isFinite(value.credits) || value.credits < 0) return null;
  if (typeof value.label !== 'string') return null;
  return { credits: value.credits, label: value.label };
}

export function parseActionTransition(value: unknown): ActionTransitionReceipt | null {
  if (!isRecord(value)) return null;
  const actionId = nonEmptyString(value.action_id);
  const conversationId = nonEmptyString(value.conversation_id);
  const viewCheckpointId = nonEmptyString(value.view_checkpoint_id);
  if (actionId === null || conversationId === null || viewCheckpointId === null) return null;
  if (!isActionState(value.state)) return null;
  return {
    action_id: actionId,
    conversation_id: conversationId,
    state: value.state,
    view_checkpoint_id: viewCheckpointId,
    ...(typeof value.effect_id === 'string' && value.effect_id !== '' ? { effect_id: value.effect_id } : {}),
  };
}

function parseFrozenServiceRequest(value: unknown): FrozenServiceRequest | null {
  if (!isRecord(value)) return null;
  if (value.method !== 'POST') return null;
  if (value.path !== '/vto/generations' && value.path !== '/wardrobe/upload') return null;
  if (!isRecord(value.headers)) return null;
  let idempotencyKey: string | null = null;
  for (const [name, headerValue] of Object.entries(value.headers)) {
    if (name.toLowerCase() !== 'idempotency-key') continue;
    if (typeof headerValue === 'string' && headerValue !== '' && headerValue.length <= 128) {
      idempotencyKey = headerValue;
    }
  }
  if (idempotencyKey === null) return null;
  if (!isRecord(value.body)) return null;
  return {
    method: 'POST',
    path: value.path,
    idempotency_key: idempotencyKey,
    body: value.body,
  };
}

export function parseAllowActionResult(value: unknown): AllowActionResult | null {
  if (!isRecord(value)) return null;
  const base = parseActionTransition(value);
  if (base === null) return null;
  if (base.state !== 'allow_intent' && base.state !== 'unknown') return null;
  const serviceRequest = parseFrozenServiceRequest(value.service_request);
  if (serviceRequest === null) return null;
  return {
    ...base,
    state: base.state,
    service_request: serviceRequest,
    disclosed_cost: parseCost(value.disclosed_cost),
  };
}

export interface AgentActionsClientConfig {
  readonly baseUrl: string;
  readonly clientVersion: number;
  readonly getAuthToken: () => Promise<string>;
  readonly fetch?: (url: string, init: RequestInit) => Promise<Response>;
  readonly onUnauthorized?: () => void | Promise<void>;
}

/** Agent action transitions: deny, allow-intent, record unknown, record submitted. */
export class AgentActionsClient {
  readonly #config: AgentActionsClientConfig;
  readonly #fetch: (url: string, init: RequestInit) => Promise<Response>;

  constructor(config: AgentActionsClientConfig) {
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

  #url(conversationId: string, actionId: string, transition: string): string {
    return `${this.#config.baseUrl}/chat/threads/${encodeURIComponent(conversationId)}`
      + `/actions/${encodeURIComponent(actionId)}/${transition}`;
  }

  async #failure(response: Response): Promise<ActionApiError> {
    let body: unknown;
    try {
      body = await response.clone().json();
    } catch {
      body = undefined;
    }
    const code = isRecord(body) ? nonEmptyString(body.error) : null;
    if (response.status === 401 || response.status === 403) {
      try {
        await this.#config.onUnauthorized?.();
      } catch {
        // The session-end handoff must not hide the refused response itself.
      }
    }
    return new ActionApiError(response.status, code, body);
  }

  async #send(
    conversationId: string,
    actionId: string,
    transition: string,
    body: unknown | undefined,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<unknown> {
    const headers = await this.#headers(body === undefined ? {} : { 'Content-Type': 'application/json' });
    const response = await this.#fetch(this.#url(conversationId, actionId, transition), {
      method: 'POST',
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: options.signal,
    });
    if (!response.ok) throw await this.#failure(response);
    return response.json();
  }

  /** `open` -> terminal `declined`; calls no model or Service endpoint. */
  async deny(
    conversationId: string,
    actionId: string,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<ActionTransitionReceipt> {
    const receipt = parseActionTransition(
      await this.#send(conversationId, actionId, 'deny', undefined, options),
    );
    if (receipt === null || receipt.state !== 'declined') {
      throw new Error('The deny response is not a declined transition receipt');
    }
    return receipt;
  }

  /**
   * Records `allow_intent` before returning the frozen Service request. From
   * `allow_intent` or `unknown` this is an idempotent frozen-request read: the
   * same body and ordinary key are returned without changing state. Calling it
   * is always an explicit owner action; nothing here auto-sends on load.
   */
  async allow(
    conversationId: string,
    actionId: string,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<AllowActionResult> {
    const result = parseAllowActionResult(
      await this.#send(conversationId, actionId, 'allow', undefined, options),
    );
    if (result === null) throw new Error('The allow response has no frozen service request');
    return result;
  }

  /** Records an unresolved Allow outcome after an ambiguous Service result. */
  async reportUnknown(
    conversationId: string,
    actionId: string,
    reason?: string,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<ActionTransitionReceipt> {
    const receipt = parseActionTransition(
      await this.#send(
        conversationId,
        actionId,
        'unknown',
        reason === undefined ? {} : { reason },
        options,
      ),
    );
    if (receipt === null || receipt.state !== 'unknown') {
      throw new Error('The unknown response is not an unknown transition receipt');
    }
    return receipt;
  }

  /** Records a verified owner-bound Service acceptance and its effect id. */
  async recordSubmitted(
    conversationId: string,
    actionId: string,
    effectId: string,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<ActionTransitionReceipt> {
    const receipt = parseActionTransition(
      await this.#send(conversationId, actionId, 'submitted', { effect_id: effectId }, options),
    );
    if (receipt === null || receipt.state !== 'submitted') {
      throw new Error('The submitted response is not a submitted transition receipt');
    }
    return receipt;
  }
}
