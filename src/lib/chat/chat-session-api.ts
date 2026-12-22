// The framework-free client for the owner-scoped conversation-session routes
// (ADR-0053 §5, api_specification.md §5.5).
//
// Reads carry the bearer token (and the build's Client version, as every chat
// call does); PATCH/DELETE/retry additionally sit behind the Agent's
// Client-version mutation floor. Every path is owner-scoped on the server; this
// module never invents a title, a cleanup state or a run status.

export type ChatRunStatus =
  | 'running'
  | 'waiting_children'
  | 'waiting_approval'
  | 'awaiting_grant'
  | 'succeeded'
  | 'succeeded_with_tool_errors'
  | 'failed'
  | 'cancelled';

export interface ChatLatestRun {
  readonly run_id: string;
  readonly status: string;
  readonly terminal: boolean;
}

export interface ChatThreadSummary {
  readonly thread_id: string;
  readonly title: string;
  readonly title_source: string;
  readonly title_version: number;
  readonly created_at: string;
  readonly last_activity_at: string;
  readonly latest_run: ChatLatestRun | null;
}

export interface ChatThreadListPage {
  readonly threads: readonly ChatThreadSummary[];
  readonly next_cursor: string | null;
}

export type ChatCleanupState = 'pending_cleanup' | 'waiting_retention' | 'failed' | 'complete';

export interface ChatDeletionCleanup {
  readonly state: string;
  readonly retryable: boolean;
  readonly next_retry_at: string | null;
}

export interface ChatDeletionReceipt {
  readonly thread_id: string;
  readonly deleted_at: string;
  readonly cleanup: ChatDeletionCleanup;
}

export interface ChatDeletionListPage {
  readonly deletions: readonly ChatDeletionReceipt[];
  readonly next_cursor: string | null;
}

export interface ChatDeleteThreadResponse {
  readonly thread_id: string;
  readonly deleted: boolean;
  readonly deleted_at: string;
  readonly outcome: string;
  readonly cleanup: ChatDeletionCleanup;
}

/** One refused or unreadable session call. */
export class ChatSessionError extends Error {
  readonly status: number;
  readonly code: string | null;
  readonly body: unknown;

  constructor(status: number, code: string | null, body: unknown, message?: string) {
    super(message ?? `Chat session request failed (${status}${code === null ? '' : ` ${code}`})`);
    this.name = 'ChatSessionError';
    this.status = status;
    this.code = code;
    this.body = body;
  }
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

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** Parses one `ThreadSummary`, or `null` when the body is not one. */
export function parseThreadSummary(value: unknown): ChatThreadSummary | null {
  if (!isRecord(value)) return null;
  const threadId = nonEmptyString(value.thread_id);
  const title = typeof value.title === 'string' ? value.title : null;
  const titleVersion = finiteNumber(value.title_version);
  const createdAt = nonEmptyString(value.created_at);
  const lastActivityAt = nonEmptyString(value.last_activity_at);
  if (threadId === null || title === null || titleVersion === null
    || createdAt === null || lastActivityAt === null) return null;
  const source = value.title_source;
  const titleSource = source === 'auto' || source === 'fallback' || source === 'manual'
    ? source
    : 'auto';
  let latestRun: ChatLatestRun | null = null;
  if (isRecord(value.latest_run)) {
    const runId = nonEmptyString(value.latest_run.run_id);
    const status = nonEmptyString(value.latest_run.status);
    if (runId !== null && status !== null) {
      latestRun = {
        run_id: runId,
        status,
        terminal: value.latest_run.terminal === true,
      };
    }
  }
  return {
    thread_id: threadId,
    title,
    title_source: titleSource,
    title_version: titleVersion,
    created_at: createdAt,
    last_activity_at: lastActivityAt,
    latest_run: latestRun,
  };
}

export function parseThreadListPage(body: unknown): ChatThreadListPage {
  if (!isRecord(body) || !Array.isArray(body.threads)) {
    throw new Error('The chat list response is not a thread page');
  }
  const threads: ChatThreadSummary[] = [];
  for (const entry of body.threads) {
    const parsed = parseThreadSummary(entry);
    if (parsed !== null) threads.push(parsed);
  }
  return { threads, next_cursor: nullableString(body.next_cursor) };
}

function parseCleanup(value: unknown): ChatDeletionCleanup | null {
  if (!isRecord(value)) return null;
  const state = nonEmptyString(value.state);
  if (state === null || typeof value.retryable !== 'boolean') return null;
  return {
    state,
    retryable: value.retryable,
    next_retry_at: nullableString(value.next_retry_at),
  };
}

export function parseDeletionReceipt(value: unknown): ChatDeletionReceipt | null {
  if (!isRecord(value)) return null;
  const threadId = nonEmptyString(value.thread_id);
  const deletedAt = nonEmptyString(value.deleted_at);
  const cleanup = parseCleanup(value.cleanup);
  if (threadId === null || deletedAt === null || cleanup === null) return null;
  return { thread_id: threadId, deleted_at: deletedAt, cleanup };
}

export function parseDeletionListPage(body: unknown): ChatDeletionListPage {
  if (!isRecord(body) || !Array.isArray(body.deletions)) {
    throw new Error('The cleanup receipts response is not a deletion page');
  }
  const deletions: ChatDeletionReceipt[] = [];
  for (const entry of body.deletions) {
    const parsed = parseDeletionReceipt(entry);
    if (parsed !== null) deletions.push(parsed);
  }
  return { deletions, next_cursor: nullableString(body.next_cursor) };
}

export function parseDeleteThreadResponse(body: unknown): ChatDeleteThreadResponse {
  if (!isRecord(body)) throw new Error('The delete response is not an object');
  const threadId = nonEmptyString(body.thread_id);
  const deletedAt = nonEmptyString(body.deleted_at);
  const cleanup = parseCleanup(body.cleanup);
  const outcome = nonEmptyString(body.outcome);
  if (threadId === null || deletedAt === null || cleanup === null || outcome === null || body.deleted !== true) {
    throw new Error('The delete response is incomplete');
  }
  return {
    thread_id: threadId,
    deleted: true,
    deleted_at: deletedAt,
    outcome,
    cleanup,
  };
}

/** The one endpoint a capability read is made against. */
export const CHAT_CAPABILITIES_PATH = '/chat/capabilities';

export interface ChatSessionClientConfig {
  readonly baseUrl: string;
  readonly clientVersion: number;
  readonly getAuthToken: () => Promise<string>;
  readonly fetch?: (url: string, init: RequestInit) => Promise<Response>;
  /**
   * Runs on a confirmed 401/403 session-route answer, before the error is
   * raised. The app wires this to the one auth-session-end handoff (sign-out →
   * single chat reset boundary → /login); reads stay pure and testable here.
   */
  readonly onUnauthorized?: () => void | Promise<void>;
}

export class ChatSessionClient {
  readonly #config: ChatSessionClientConfig;
  readonly #fetch: (url: string, init: RequestInit) => Promise<Response>;

  constructor(config: ChatSessionClientConfig) {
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

  async #failure(response: Response): Promise<ChatSessionError> {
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
    return new ChatSessionError(response.status, code, body);
  }

  async listThreads(options: {
    readonly limit?: number;
    readonly after?: string | null;
    readonly signal?: AbortSignal;
  } = {}): Promise<ChatThreadListPage> {
    const query = new URLSearchParams();
    query.set('limit', String(options.limit ?? 50));
    if (options.after !== null && options.after !== undefined && options.after !== '') {
      query.set('after', options.after);
    }
    const response = await this.#fetch(this.#url(`/chat/threads?${query.toString()}`), {
      method: 'GET',
      headers: await this.#headers(),
      signal: options.signal,
    });
    if (!response.ok) throw await this.#failure(response);
    return parseThreadListPage(await response.json());
  }

  async getThread(threadId: string, options: { readonly signal?: AbortSignal } = {}): Promise<ChatThreadSummary> {
    const response = await this.#fetch(this.#url(`/chat/threads/${encodeURIComponent(threadId)}`), {
      method: 'GET',
      headers: await this.#headers(),
      signal: options.signal,
    });
    if (!response.ok) throw await this.#failure(response);
    const body: unknown = await response.json();
    if (!isRecord(body)) throw new Error('The chat detail response is not an object');
    const thread = parseThreadSummary(body.thread);
    if (thread === null) throw new Error('The chat detail response is incomplete');
    return thread;
  }

  async renameThread(
    threadId: string,
    title: string,
    expectedTitleVersion: number,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<ChatThreadSummary> {
    const response = await this.#fetch(this.#url(`/chat/threads/${encodeURIComponent(threadId)}`), {
      method: 'PATCH',
      headers: await this.#headers({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({ title, expected_title_version: expectedTitleVersion }),
      signal: options.signal,
    });
    if (!response.ok) throw await this.#failure(response);
    const body: unknown = await response.json();
    if (!isRecord(body)) throw new Error('The rename response is not an object');
    const thread = parseThreadSummary(body.thread);
    if (thread === null) throw new Error('The rename response is incomplete');
    return thread;
  }

  async deleteThread(
    threadId: string,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<ChatDeleteThreadResponse> {
    const response = await this.#fetch(this.#url(`/chat/threads/${encodeURIComponent(threadId)}`), {
      method: 'DELETE',
      headers: await this.#headers(),
      signal: options.signal,
    });
    if (!response.ok) throw await this.#failure(response);
    return parseDeleteThreadResponse(await response.json());
  }

  async listDeletions(options: {
    readonly limit?: number;
    readonly after?: string | null;
    readonly signal?: AbortSignal;
  } = {}): Promise<ChatDeletionListPage> {
    const query = new URLSearchParams();
    query.set('limit', String(options.limit ?? 50));
    if (options.after !== null && options.after !== undefined && options.after !== '') {
      query.set('after', options.after);
    }
    const response = await this.#fetch(this.#url(`/chat/deletions?${query.toString()}`), {
      method: 'GET',
      headers: await this.#headers(),
      signal: options.signal,
    });
    if (!response.ok) throw await this.#failure(response);
    return parseDeletionListPage(await response.json());
  }

  async retryDeletion(
    threadId: string,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<ChatDeletionReceipt> {
    const response = await this.#fetch(this.#url(`/chat/deletions/${encodeURIComponent(threadId)}/retry`), {
      method: 'POST',
      headers: await this.#headers(),
      signal: options.signal,
    });
    if (!response.ok) throw await this.#failure(response);
    const body: unknown = await response.json();
    if (!isRecord(body)) throw new Error('The cleanup retry response is not an object');
    const deletion = parseDeletionReceipt(body.deletion);
    if (deletion === null) throw new Error('The cleanup retry response is incomplete');
    return deletion;
  }

  /** The raw capability document; the caller reads the additive conversations member. */
  async capabilities(options: { readonly signal?: AbortSignal } = {}): Promise<unknown> {
    const response = await this.#fetch(this.#url(CHAT_CAPABILITIES_PATH), {
      method: 'GET',
      headers: await this.#headers(),
      signal: options.signal,
    });
    if (!response.ok) throw await this.#failure(response);
    return response.json();
  }
}

/**
 * `conversations.version === 1 && conversations.enabled === true`.
 * Absent, malformed or false keeps the delivered single-thread surface.
 */
export function conversationsEnabledFromCapabilities(body: unknown): boolean {
  if (!isRecord(body) || !isRecord(body.conversations)) return false;
  return body.conversations.version === 1 && body.conversations.enabled === true;
}
