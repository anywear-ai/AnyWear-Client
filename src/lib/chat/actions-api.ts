// The owner-scoped Service action reads and commands (#554 §5.2).
//
// Service owns `service_actions`: this Client only reads the frozen ActionView
// and calls the documented Service routes with the owner bearer. Allow/Deny are
// Service decisions, not agent-model callbacks or runtime tool approvals.

export interface ActionRefund {
  readonly amount: number;
  readonly refunded_at: string;
}

export interface ActionView {
  readonly action_id: string;
  readonly approval_id: string;
  readonly kind: string;
  readonly status: string;
  readonly gate_seq: number;
  readonly selection: unknown;
  readonly credit_cost: number;
  readonly created_at: string;
  readonly expires_at: string;
  readonly decided_at: string | null;
  readonly terminal_at: string | null;
  readonly receipt: Record<string, unknown> | null;
  readonly refund: ActionRefund | null;
  readonly error_code: string | null;
}

export interface OpenActionSummary {
  readonly conversation_id: string;
  readonly action_id: string;
  readonly approval_id: string;
  readonly kind: string;
  readonly expires_at: string;
}

export class ActionApiError extends Error {
  readonly status: number;
  readonly code: string | null;
  readonly body: unknown;

  constructor(status: number, code: string | null, body: unknown, message?: string) {
    super(message ?? `Action request failed (${status}${code === null ? '' : ` ${code}`})`);
    this.name = 'ActionApiError';
    this.status = status;
    this.code = code;
    this.body = body;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nullableString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function requiredString(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function gateSequence(value: unknown): number | null {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return value;
  if (typeof value === 'string' && /^[0-9]+$/.test(value)) {
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) ? parsed : null;
  }
  return null;
}

export function parseActionView(value: unknown): ActionView | null {
  if (!isRecord(value)) return null;
  const actionId = requiredString(value.action_id);
  const approvalId = requiredString(value.approval_id);
  const kind = requiredString(value.kind);
  const status = requiredString(value.status);
  const gateSeq = gateSequence(value.gate_seq);
  const createdAt = requiredString(value.created_at);
  const expiresAt = requiredString(value.expires_at);
  if (actionId === null || approvalId === null || kind === null || status === null
    || gateSeq === null || createdAt === null || expiresAt === null) return null;
  const creditCost = typeof value.credit_cost === 'number' && Number.isFinite(value.credit_cost)
    ? value.credit_cost
    : 0;
  const refund = isRecord(value.refund) && typeof value.refund.amount === 'number'
    && typeof value.refund.refunded_at === 'string'
    ? { amount: value.refund.amount, refunded_at: value.refund.refunded_at }
    : null;
  return {
    action_id: actionId,
    approval_id: approvalId,
    kind,
    status,
    gate_seq: gateSeq,
    selection: value.selection,
    credit_cost: creditCost,
    created_at: createdAt,
    expires_at: expiresAt,
    decided_at: nullableString(value.decided_at),
    terminal_at: nullableString(value.terminal_at),
    receipt: isRecord(value.receipt) ? value.receipt : null,
    refund,
    error_code: nullableString(value.error_code),
  };
}

/** The current view a 409 (`action_closed` / `action_expired` / `action_terminal`) carries. */
export function actionViewFromErrorBody(body: unknown): ActionView | null {
  const direct = parseActionView(body);
  if (direct !== null) return direct;
  if (!isRecord(body)) return null;
  for (const key of ['action', 'action_view', 'view', 'current']) {
    const candidate = parseActionView(body[key]);
    if (candidate !== null) return candidate;
  }
  return null;
}

export function parseOpenSummaries(body: unknown): OpenActionSummary[] {
  if (!isRecord(body) || !Array.isArray(body.open)) {
    throw new Error('The open action summaries response is not an open list');
  }
  const open: OpenActionSummary[] = [];
  for (const entry of body.open) {
    if (!isRecord(entry)) continue;
    const conversationId = requiredString(entry.conversation_id);
    const actionId = requiredString(entry.action_id);
    const approvalId = requiredString(entry.approval_id);
    const kind = requiredString(entry.kind);
    const expiresAt = requiredString(entry.expires_at);
    if (conversationId === null || actionId === null || approvalId === null
      || kind === null || expiresAt === null) continue;
    open.push({
      conversation_id: conversationId,
      action_id: actionId,
      approval_id: approvalId,
      kind,
      expires_at: expiresAt,
    });
  }
  return open;
}

export interface ServiceActionsClientConfig {
  readonly baseUrl: string;
  readonly clientVersion: number;
  readonly getAuthToken: () => Promise<string>;
  readonly fetch?: (url: string, init: RequestInit) => Promise<Response>;
  readonly onUnauthorized?: () => void | Promise<void>;
}

export class ServiceActionsClient {
  readonly #config: ServiceActionsClientConfig;
  readonly #fetch: (url: string, init: RequestInit) => Promise<Response>;

  constructor(config: ServiceActionsClientConfig) {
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

  async #failure(response: Response): Promise<ActionApiError> {
    let body: unknown;
    try {
      body = await response.clone().json();
    } catch {
      body = undefined;
    }
    const code = isRecord(body) ? requiredString(body.error) : null;
    if (response.status === 401 || response.status === 403) {
      try {
        await this.#config.onUnauthorized?.();
      } catch {
        // Never hide the refused response behind the session-end handoff.
      }
    }
    return new ActionApiError(response.status, code, body);
  }

  async getAction(actionId: string, options: { readonly signal?: AbortSignal } = {}): Promise<ActionView> {
    const response = await this.#fetch(this.#url(`/chat/actions/${encodeURIComponent(actionId)}`), {
      method: 'GET',
      headers: await this.#headers(),
      signal: options.signal,
    });
    if (!response.ok) throw await this.#failure(response);
    const view = parseActionView(await response.json());
    if (view === null) throw new Error('The action view is incomplete');
    return view;
  }

  async decide(
    actionId: string,
    approvalId: string,
    decision: 'allow' | 'deny',
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<ActionView> {
    const response = await this.#fetch(this.#url(`/chat/actions/${encodeURIComponent(actionId)}/decision`), {
      method: 'POST',
      headers: await this.#headers({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ approval_id: approvalId, decision }),
      signal: options.signal,
    });
    if (!response.ok) throw await this.#failure(response);
    const view = parseActionView(await response.json());
    if (view === null) throw new Error('The decision response is not an action view');
    return view;
  }

  async cancel(actionId: string, options: { readonly signal?: AbortSignal } = {}): Promise<ActionView> {
    const response = await this.#fetch(this.#url(`/chat/actions/${encodeURIComponent(actionId)}/cancel`), {
      method: 'POST',
      headers: await this.#headers(),
      signal: options.signal,
    });
    if (!response.ok) throw await this.#failure(response);
    const view = parseActionView(await response.json());
    if (view === null) throw new Error('The cancel response is not an action view');
    return view;
  }

  /** Owner-request-driven activation repair: the Client's own bearer is used and dropped. */
  async activate(
    actionId: string,
    approvalId: string,
    sourceMessageId: string,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<ActionView> {
    const response = await this.#fetch(this.#url(`/chat/actions/${encodeURIComponent(actionId)}/activate`), {
      method: 'POST',
      headers: await this.#headers({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ approval_id: approvalId, source_message_id: sourceMessageId }),
      signal: options.signal,
    });
    if (!response.ok) throw await this.#failure(response);
    const view = parseActionView(await response.json());
    if (view === null) throw new Error('The activation response is not an action view');
    return view;
  }

  async openSummaries(
    conversationIds: readonly string[],
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<OpenActionSummary[]> {
    const response = await this.#fetch(this.#url('/chat/actions/open-summaries'), {
      method: 'POST',
      headers: await this.#headers({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ conversation_ids: conversationIds }),
      signal: options.signal,
    });
    if (!response.ok) throw await this.#failure(response);
    return parseOpenSummaries(await response.json());
  }
}

/**
 * The Client's activation-repair rule: consider only the highest-`gate_seq`
 * reference per conversation whose action still claims a gate, and only when
 * that reference is `registered`. A lower sequence is never attempted while a
 * higher one is registered, proposed or activated.
 */
export function highestGateToRepair(
  references: readonly { readonly actionId: string; readonly approvalId: string; readonly messageId: string }[],
  views: ReadonlyMap<string, ActionView>,
): { readonly actionId: string; readonly approvalId: string; readonly sourceMessageId: string } | null {
  const byAction = new Map<string, { approvalId: string; messageId: string; view: ActionView }>();
  for (const reference of references) {
    const view = views.get(reference.actionId);
    if (view === undefined) continue;
    if (!byAction.has(reference.actionId)) {
      byAction.set(reference.actionId, {
        approvalId: reference.approvalId,
        messageId: reference.messageId,
        view,
      });
    }
  }
  let highest: { approvalId: string; messageId: string; view: ActionView } | null = null;
  for (const entry of byAction.values()) {
    if (highest === null || entry.view.gate_seq > highest.view.gate_seq) highest = entry;
  }
  if (highest === null) return null;
  // Only the highest-gate_seq reference is ever considered. When it is not
  // registered (proposed / activated / terminal) no lower reference is tried;
  // Service's activated-row monotonicity is the independent backstop.
  if (highest.view.status !== 'registered') return null;
  return {
    actionId: highest.view.action_id,
    approvalId: highest.approvalId,
    sourceMessageId: highest.messageId,
  };
}
