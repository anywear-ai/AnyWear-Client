import { fetchAuthSession } from 'aws-amplify/auth';
import { CLIENT_VERSION, CLIENT_VERSION_HEADER } from '../client-version';
import { parseClientVersionRefusal } from '../client-version-refusal';
import { useAuthStore } from '../../store/authStore';
import { isClientVersionRefused, useClientVersionRefusalStore } from '../../store/clientVersionRefusalStore';

// The chat transport. This is the only module that calls `fetch` for chat: the
// approvals pair and the JSON event page go through `chatFetch` too, so the
// bearer token, the Client version header and the refusal/401 handling exist in
// exactly one place.
//
// The reader is deliberately separate from `src/lib/sse.ts`. That reader is
// filtered by `event:` name and yields parsed `status` payloads for the VTO
// resource; the chat stream is a different contract — `id: <seq>` on every
// committed chunk (the replay cursor), an unfiltered chunk vocabulary, a
// heartbeat frame that must never become a chunk, and a `[DONE]` sentinel.
// Merging the two would make each contract a mode of the other.

const DEFAULT_BASE_URL = 'http://localhost:3000';

/** The API origin, without a trailing slash. */
function chatBaseUrl(): string {
  return (import.meta.env.VITE_API_BASE_URL || DEFAULT_BASE_URL).replace(/\/$/, '');
}

/**
 * One Server-Sent Events frame, as the chat contract frames it.
 *
 * `id` is the committed chunk's database sequence (`id: <seq>`), the replay
 * cursor. `event` is `heartbeat` for the keepalive and absent for chunk frames.
 * `data` is the chunk JSON, or the literal `[DONE]`.
 */
export interface SseFrame {
  readonly id?: number;
  readonly event?: string;
  readonly data: string;
}

/** Why a chat request failed at the HTTP boundary. */
export interface ChatTransportErrorInit {
  /** The HTTP status, or null when the request never produced a response. */
  readonly status: number | null;
  /** The body's `error` code, when the body carried one. */
  readonly code?: string | null;
  /** The parsed body, kept for the caller's own reading. */
  readonly body?: unknown;
  /** The run a `409 run_active` names. */
  readonly runId?: string;
  /** Additional body codes, such as a 503's configuration reasons. */
  readonly codes?: string[];
}

/**
 * A typed transport failure. Every non-2xx chat response reaches the caller as
 * one of these, so a caller never has to inspect a `Response` to classify a
 * failure.
 */
export class ChatTransportError extends Error {
  readonly status: number | null;
  readonly code: string | null;
  readonly body: unknown;
  readonly runId?: string;
  readonly codes?: string[];

  constructor(message: string, init: ChatTransportErrorInit) {
    super(message);
    this.name = 'ChatTransportError';
    this.status = init.status;
    this.code = init.code ?? null;
    this.body = init.body;
    if (init.runId !== undefined) this.runId = init.runId;
    if (init.codes !== undefined) this.codes = init.codes;
  }
}

/** The code used when the reconnect budget is spent rather than a response failing. */
export const RETRIES_EXHAUSTED = 'retries_exhausted';

/** The code used when the stream page never produced a body. */
export const INVALID_RESPONSE = 'invalid_response';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key];
  return typeof value === 'string' ? value : undefined;
}

/** The response body as JSON, or undefined when it is not JSON. */
async function readJsonBody(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

/** The bearer token for this request; a missing session is its own failure. */
async function accessToken(): Promise<string> {
  const session = await fetchAuthSession();
  const token = session.tokens?.accessToken?.toString();
  if (!token) {
    throw new ChatTransportError('No access token is available for chat', {
      status: null,
      code: 'no_session',
    });
  }
  return token;
}

/**
 * Maps one failed response to the typed error, recording the two terminal facts
 * a screen cannot act on by itself.
 *
 * The refusal is recognised before the 401 branch, exactly as `custom-instance`
 * does: a refused build that also answers 401 must replace the shell rather than
 * bounce through `/login` into the same refusal.
 */
async function transportErrorFor(response: Response, body: unknown): Promise<ChatTransportError> {
  const status = response.status;
  const record = isRecord(body) ? body : undefined;
  const code = record === undefined ? null : readString(record, 'error') ?? null;
  const runId = record === undefined ? undefined : readString(record, 'run_id');
  const codes = record !== undefined && Array.isArray(record.codes)
    ? record.codes.filter((value): value is string => typeof value === 'string')
    : undefined;

  if (status === 400) {
    const refusal = parseClientVersionRefusal(status, body);
    if (refusal !== null) {
      useClientVersionRefusalStore.getState().recordRefusal(refusal);
      return new ChatTransportError('The chat service refused this Client version', {
        status,
        code,
        body,
      });
    }
  }

  if ((status === 401 || status === 403) && !isClientVersionRefused()) {
    // The same store and the same landing page the Axios interceptor uses, so
    // both paths end in one place.
    await useAuthStore.getState().logout().catch(() => undefined);
    if (typeof window !== 'undefined') window.location.href = '/login';
    return new ChatTransportError('The chat session ended; sign in again', {
      status,
      code: code ?? 'unauthorized',
      body,
    });
  }

  const init: ChatTransportErrorInit = { status, code, body };
  return new ChatTransportError(
    `Chat request failed with status ${status}${code === null ? '' : ` (${code})`}`,
    { ...init, ...(runId === undefined ? {} : { runId }), ...(codes === undefined ? {} : { codes }) },
  );
}

/**
 * One authenticated chat request. Resolves with the response for a 2xx answer and
 * rejects with a `ChatTransportError` for everything else, after the refusal
 * latch and the session clearing above have run.
 */
export async function chatFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const token = await accessToken();
  const headers = new Headers(init.headers);
  headers.set('Authorization', `Bearer ${token}`);
  headers.set(CLIENT_VERSION_HEADER, String(CLIENT_VERSION));

  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const response = await fetch(`${chatBaseUrl()}${normalizedPath}`, { ...init, headers });
  if (response.ok) return response;
  throw await transportErrorFor(response, await readJsonBody(response));
}

/** The body of one `POST /chat` turn. */
export interface ChatTurnBody {
  readonly messages: readonly unknown[];
  readonly id: string;
  readonly conversationId: string;
}

/**
 * One attempt at `POST /chat`, re-invoked per attempt by `connectChatStream`, so
 * a retry is the same request id rather than a second turn.
 */
export function chatTurnRequest(body: ChatTurnBody): (signal: AbortSignal) => Promise<Response> {
  return (signal) => chatFetch('/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
    body: JSON.stringify({ messages: body.messages, id: body.id, conversationId: body.conversationId }),
    signal,
  });
}

/**
 * One attempt at `GET /chat/runs/{id}/events?after_seq=<n>` in its streaming
 * form: the committed chunks after `after_seq` followed by the live tail.
 *
 * The function takes `afterSeq` as a value, so the caller builds a fresh request
 * per attempt and a reconnect resumes from the cursor it now holds.
 */
export function runEventsRequest(runId: string, afterSeq: number): (signal: AbortSignal) => Promise<Response> {
  return (signal) => chatFetch(`/chat/runs/${runId}/events?after_seq=${afterSeq}`, {
    headers: { Accept: 'text/event-stream' },
    signal,
  });
}

/** The terminal state of a run, from the JSON form of the event page. */
export interface RunEventsPage {
  readonly runId: string;
  readonly status: string;
  readonly terminal: boolean;
  readonly lastSeq: number;
}

/**
 * The JSON form of the same event path, read only for the terminal state.
 *
 * `afterSeq` is the cursor the fold already holds, so the read asks for the
 * state after the sequence that was applied. Its `events` array also carries the
 * audit kinds (`run_status`, `run_recovered`, …) that must never reach the
 * renderer, so exactly four fields are parsed and the array is never returned.
 */
export async function readRunEventsPage(runId: string, afterSeq: number): Promise<RunEventsPage> {
  const safeAfterSeq = Number.isSafeInteger(afterSeq) && afterSeq >= 0 ? afterSeq : 0;
  const response = await chatFetch(`/chat/runs/${runId}/events?after_seq=${safeAfterSeq}`, {
    headers: { Accept: 'application/json' },
  });
  const body = await readJsonBody(response);
  if (!isRecord(body)) {
    throw new ChatTransportError('The chat run page is not a JSON object', {
      status: response.status,
      code: INVALID_RESPONSE,
      body,
    });
  }
  return {
    runId: readString(body, 'run_id') ?? runId,
    status: readString(body, 'status') ?? 'unknown',
    terminal: body.terminal === true,
    lastSeq: typeof body.last_seq === 'number' ? body.last_seq : 0,
  };
}

/**
 * Accumulates decoded text and yields complete SSE frames. The buffer owns the
 * cross-chunk cases: a CRLF split between two reads, a frame boundary split
 * between two reads, and multi-line `data:` joined with `\n`.
 */
export class SseFrameBuffer {
  #buffer = '';
  #trailingCr = false;

  /** Appends one decoded chunk and returns every frame it completed. */
  push(chunk: string, final = false): SseFrame[] {
    // A trailing CR may be the first half of a CRLF split across chunks.
    let text = (this.#trailingCr ? '\r' : '') + chunk;
    this.#trailingCr = !final && text.endsWith('\r');
    if (this.#trailingCr) text = text.slice(0, -1);
    this.#buffer += text.replace(/\r\n?/g, '\n');

    const frames: SseFrame[] = [];
    let boundary = this.#buffer.indexOf('\n\n');
    while (boundary >= 0) {
      const raw = this.#buffer.slice(0, boundary);
      this.#buffer = this.#buffer.slice(boundary + 2);
      const frame = parseSseFrame(raw);
      if (frame !== null) frames.push(frame);
      boundary = this.#buffer.indexOf('\n\n');
    }
    return frames;
  }
}

/** Parses one frame's text. Comment-only frames and frames without data yield null. */
function parseSseFrame(raw: string): SseFrame | null {
  let id: number | undefined;
  let event: string | undefined;
  const dataLines: string[] = [];

  for (const line of raw.split('\n')) {
    if (line.startsWith('id:')) {
      const value = line.slice('id:'.length).trim();
      // The seq is a database sequence: a non-numeric id names no cursor.
      if (/^(0|[1-9][0-9]*)$/.test(value)) id = Number(value);
    } else if (line.startsWith('event:')) {
      event = line.slice('event:'.length).trim();
    } else if (line.startsWith('data:')) {
      dataLines.push(line.slice('data:'.length).replace(/^ /, ''));
    }
  }

  if (dataLines.length === 0) return null;
  return {
    data: dataLines.join('\n'),
    ...(id === undefined ? {} : { id }),
    ...(event === undefined ? {} : { event }),
  };
}

/** What the reader observed. */
export type ChatStreamEvent =
  | { readonly type: 'open' }
  | { readonly type: 'frame'; readonly frame: SseFrame }
  | { readonly type: 'done' }
  | { readonly type: 'reconnecting'; readonly attempt: number }
  | { readonly type: 'closed' }
  | { readonly type: 'error'; readonly error: ChatTransportError };

/** The one live chat connection. */
export interface ChatStreamConnection {
  close(): void;
}

export interface ChatStreamOptions {
  readonly initialRetryMs?: number;
  readonly maxRetryMs?: number;
  /**
   * How long the stream may go without any frame — a chunk or a heartbeat —
   * before the request is aborted and reconnected. The bridge heartbeats every
   * 15 seconds inside CloudFront's 60-second origin read timeout, so 45 seconds
   * of silence is a half-open socket rather than a quiet one: the same window
   * and the same reasoning as the VTO reader.
   */
  readonly idleTimeoutMs?: number;
  /** How many reconnects a stream may spend before it reports exhaustion. */
  readonly maxAttempts?: number;
}

/**
 * Whether a status ends the connection.
 *
 * A 4xx is the answer to this request and will not change, and a 503 is a
 * deployment fact: the banner offers a user action, not an automatic loop. A
 * network break, an idle socket and a 5xx without a configuration meaning are
 * reconnected under bounded backoff.
 */
export function isTerminalChatStatus(status: number | null): boolean {
  if (status === null) return false;
  return (status >= 400 && status < 500) || status === 503;
}

type ConsumeOutcome = 'done' | 'ended' | 'idle';

/**
 * Reads one SSE response until `[DONE]`, the end of the body, or the idle
 * watchdog fires.
 */
async function consumeChatStream(
  response: Response,
  controller: AbortController,
  emit: (event: ChatStreamEvent) => void,
  idleTimeoutMs: number,
): Promise<ConsumeOutcome> {
  if (!response.body) {
    throw new ChatTransportError('The chat stream response has no body', { status: response.status });
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const buffer = new SseFrameBuffer();
  let lastFrameAt = Date.now();
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let idleTimedOut = false;

  const armIdleTimer = (delay = idleTimeoutMs): void => {
    idleTimer = setTimeout(() => {
      idleTimer = null;
      const idleFor = Date.now() - lastFrameAt;
      if (idleFor < idleTimeoutMs) {
        // A frame landed after this check was armed (a timer may fire late).
        armIdleTimer(idleTimeoutMs - idleFor);
        return;
      }
      idleTimedOut = true;
      controller.abort();
    }, delay);
  };

  /** Any frame keeps the socket alive, including the heartbeat that is filtered below. */
  const noteAnyFrame = (): void => {
    lastFrameAt = Date.now();
    if (idleTimer !== null) clearTimeout(idleTimer);
    armIdleTimer();
  };

  armIdleTimer();

  try {
    while (!controller.signal.aborted) {
      const { done, value } = await reader.read();
      if (idleTimedOut) return 'idle';
      if (controller.signal.aborted) return 'ended';

      const text = done ? decoder.decode() : decoder.decode(value, { stream: true });
      for (const frame of buffer.push(text, done)) {
        noteAnyFrame();
        // A heartbeat is transport life, never a chunk and never a cursor step.
        if (frame.event === 'heartbeat') continue;
        if (frame.data.trim() === '[DONE]') return 'done';
        emit({ type: 'frame', frame });
      }

      if (done) return 'ended';
    }
    return 'ended';
  } catch (error) {
    if (idleTimedOut) return 'idle';
    throw error;
  } finally {
    if (idleTimer !== null) clearTimeout(idleTimer);
  }
}

/**
 * Opens a chat stream and reports what it saw, reconnecting under bounded
 * exponential backoff with jitter.
 *
 * `openRequest` is re-invoked per attempt, so the caller supplies a request
 * built from the cursor it now holds (`runEventsRequest(runId, afterSeq)`) or
 * the same idempotent turn (`chatTurnRequest(body)`).
 *
 * The reader reports `reconnecting` rather than `error` for a transient failure:
 * a banner states that it is retrying, and `error` is reserved for a failure no
 * retry can fix (`isTerminalChatStatus`) or for a spent budget
 * (`RETRIES_EXHAUSTED`).
 */
export function connectChatStream(
  openRequest: (signal: AbortSignal) => Promise<Response>,
  onEvent: (event: ChatStreamEvent) => void,
  options: ChatStreamOptions = {},
): ChatStreamConnection {
  const initialRetryMs = options.initialRetryMs ?? 1_000;
  const maxRetryMs = options.maxRetryMs ?? 30_000;
  const idleTimeoutMs = options.idleTimeoutMs ?? 45_000;
  const maxAttempts = options.maxAttempts ?? 6;

  let closed = false;
  let attempt = 0;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let activeController: AbortController | null = null;

  const emit = (event: ChatStreamEvent): void => {
    if (!closed) onEvent(event);
  };

  /** Ends the connection without a reconnect. Returns false when already closed. */
  const closeConnection = (): boolean => {
    if (closed) return false;
    closed = true;
    if (retryTimer !== null) clearTimeout(retryTimer);
    retryTimer = null;
    activeController?.abort();
    activeController = null;
    return true;
  };

  const scheduleReconnect = (): void => {
    if (closed || retryTimer !== null) return;
    if (attempt >= maxAttempts) {
      emit({
        type: 'error',
        error: new ChatTransportError(
          `The chat stream did not reconnect after ${maxAttempts} attempts`,
          { status: null, code: RETRIES_EXHAUSTED },
        ),
      });
      if (closeConnection()) onEvent({ type: 'closed' });
      return;
    }

    emit({ type: 'reconnecting', attempt });
    const exponentialDelay = Math.min(initialRetryMs * (2 ** attempt), maxRetryMs);
    const jitteredDelay = Math.round(exponentialDelay * (0.8 + Math.random() * 0.4));
    attempt += 1;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      void run();
    }, jitteredDelay);
  };

  const run = async (): Promise<void> => {
    if (closed) return;
    const controller = new AbortController();
    activeController = controller;

    try {
      const response = await openRequest(controller.signal);
      if (closed) return;
      if (!response.ok) {
        // The builders go through `chatFetch`, which never resolves for a
        // non-2xx; an `openRequest` supplied by a test may not.
        throw new ChatTransportError(`The chat stream failed with status ${response.status}`, {
          status: response.status,
        });
      }

      attempt = 0;
      emit({ type: 'open' });
      const outcome = await consumeChatStream(response, controller, emit, idleTimeoutMs);
      if (closed) return;
      if (outcome === 'done') {
        emit({ type: 'done' });
        if (closeConnection()) onEvent({ type: 'closed' });
        return;
      }
      // An idle socket and a body that ended without `[DONE]` are both a break:
      // the same bounded backoff as any transient failure.
      scheduleReconnect();
    } catch (error) {
      if (closed || (error instanceof Error && error.name === 'AbortError')) return;
      if (error instanceof ChatTransportError && isTerminalChatStatus(error.status)) {
        emit({ type: 'error', error });
        if (closeConnection()) onEvent({ type: 'closed' });
        return;
      }
      scheduleReconnect();
    } finally {
      if (activeController === controller) activeController = null;
    }
  };

  void run();

  return {
    close: () => {
      if (closeConnection()) onEvent({ type: 'closed' });
    },
  };
}
