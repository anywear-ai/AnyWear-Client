import {
  HttpAgent,
  type AgentSubscriber,
  type BaseEvent,
  type RunAgentInput,
  type RunAgentParameters,
  type RunAgentResult,
} from '@ag-ui/client';
import { fetchAuthSession } from 'aws-amplify/auth';

import { CLIENT_VERSION, CLIENT_VERSION_HEADER } from '../client-version';
import { parseClientVersionRefusal } from '../client-version-refusal';
import { useAuthStore } from '../../store/authStore';
import { useClientVersionRefusalStore } from '../../store/clientVersionRefusalStore';
import { cancelRunPath, parseCancelRunResult, type CancelRunResult, type StopRequestState } from './durable-stop';
import { hydrateSnapshotImageRefs } from './history';
import type { TreeResume } from './tree';

// The app-owned AG-UI agent: the thin transport between the pinned
// assistant-ui runtime and AnyWear-Agent. The runtime owns every message-tree,
// branch, streaming, optimistic, approval and resume decision; this subclass
// keeps only what the framework cannot know:
//
//   * the Cognito bearer token and the compiled Client-version header,
//   * the conversation/run ids the conversation shell records,
//   * a fresh `forwardedProps.turnId` for each non-resume new-root run attempt,
//   * the real stored-event replay `connect()` uses to rejoin one active run,
//   * `abortRun()` stopping the stream and calling the durable cancel route,
//   * the error classification the conversation surface presents.
//
// It keeps no revision, operation, transcript or pending-run state: the server
// admits commands and settles nodes; the runtime owns the live view.

/** Where the agent's chat ingress sits on the shared API origin. */
export const CHAT_PATH = '/chat';

/** The approvals reconciliation read (`GET /chat/approvals`). */
export const APPROVALS_PATH = '/chat/approvals';

/** The origin the chat surface talks to when the build names none. */
const DEFAULT_BASE_URL = 'http://localhost:3000';

/** The API origin this build uses, without a trailing slash. */
export function chatBaseUrl(): string {
  const configured = import.meta.env?.VITE_API_BASE_URL as string | undefined;
  return (configured === undefined || configured === '' ? DEFAULT_BASE_URL : configured).replace(/\/$/, '');
}

/** The events read, in either its paged or its streaming form. */
export function eventsPath(durableRunId: string, afterSeq: number): string {
  const safeAfterSeq = Number.isSafeInteger(afterSeq) && afterSeq >= 0 ? afterSeq : 0;
  return `/chat/runs/${encodeURIComponent(durableRunId)}/events?after_seq=${safeAfterSeq}`;
}

/** The transport one request uses; injectable so a test needs no network. */
export type ChatFetch = (url: string, init: RequestInit) => Promise<Response>;

/** Why the transport asked the conversation surface to reload its stored tree. */
export type TreeReloadReason = 'run_active' | 'approval_pending' | 'invalid_branch';

/** Everything the adapter needs from the application. */
export interface AnyWearChatAgentConfig {
  /** The API origin, usually `chatBaseUrl()`. */
  readonly baseUrl: string;
  /** The compiled-in Client version announced on every chat request. */
  readonly clientVersion: number;
  /** Resolves the Cognito access token for one request. */
  readonly getAuthToken: () => Promise<string>;
  /** The selected conversation thread, a lowercase UUID. */
  readonly getThreadId: () => string;
  /** Records the durable run id a `RUN_STARTED` names, for the conversation shell. */
  readonly onDurableRunId?: (durableRunId: string) => void;
  /** Observes each wire event (live or replayed) before the runtime projects it. */
  readonly onEvent?: (event: unknown) => void;
  /** A 404: the selected conversation no longer exists. */
  readonly onNotFound?: () => void;
  /**
   * The server refused an admission in a way a fresh stored-tree load resolves:
   * `409 run_active` / `409 approval_pending` (follow the authoritative active
   * run) or `422 invalid_branch_command` / `invalid_branch_path` (discard the
   * local orphan and show the stored tree while keeping the draft).
   */
  readonly onReloadTree?: (reason: TreeReloadReason) => void;
  /** Durable Stop presentation: stopping, unconfirmed or idle. */
  readonly onStopState?: (state: StopRequestState) => void;
  /** The transport; defaults to the platform `fetch`. */
  readonly fetch?: ChatFetch;
}

/** The default bearer-token provider: the signed-in Amplify session's access token. */
export async function amplifyAccessToken(): Promise<string> {
  const session = await fetchAuthSession();
  const token = session.tokens?.accessToken?.toString();
  if (token === undefined || token === '') throw new Error('No access token is available for chat');
  return token;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function textOf(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

/** The metadata `metadata.anywear.seq` position of one committed wire event. */
export function seqOfEvent(event: unknown): number | undefined {
  if (!isRecord(event)) return undefined;
  const metadata = isRecord(event.metadata) ? event.metadata : undefined;
  const anywear = metadata !== undefined && isRecord(metadata.anywear) ? metadata.anywear : undefined;
  const seq = anywear?.seq;
  return typeof seq === 'number' && Number.isSafeInteger(seq) && seq >= 0 ? seq : undefined;
}

/** The durable run a protocol run id (`${durableRunId}#${attempt}`) names. */
export function durableRunIdOf(runId: unknown): string | null {
  if (typeof runId !== 'string' || runId === '') return null;
  const hash = runId.indexOf('#');
  return hash > 0 ? runId.slice(0, hash) : runId;
}

/**
 * The one confirmed-session-end handoff shared by the AG-UI transport and the
 * conversation-session client: sign out (the single chat reset boundary clears
 * subject records, drafts, runtime state, image URL cache and chat queries
 * without cancelling a server run) and hand the document to the sign-in route.
 */
export async function endUnauthorizedChatSession(): Promise<void> {
  await useAuthStore.getState().logout().catch(() => undefined);
  if (typeof window !== 'undefined') window.location.href = '/login';
}

/**
 * The one request wrapper: it authenticates, announces the Client version and
 * classifies the answers the surface must act on, then hands the untouched
 * response to `@ag-ui/client` (which raises its own typed error).
 */
function authorizedFetch(config: AnyWearChatAgentConfig): ChatFetch {
  const transport = config.fetch ?? ((url: string, init: RequestInit) => fetch(url, init));
  return async (url, init) => {
    const token = await config.getAuthToken();
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${token}`);
    headers.set(CLIENT_VERSION_HEADER, String(config.clientVersion));
    const response = await transport(url, { ...init, headers });
    if (response.ok) return response;

    // The body is read from a clone: `@ag-ui/client` reads the original to build
    // its own error, and a refused stream must not be left half consumed.
    let body: unknown;
    try {
      body = await response.clone().json();
    } catch {
      body = undefined;
    }
    if (response.status === 404) {
      config.onNotFound?.();
      return response;
    }
    if (response.status === 409 && isRecord(body)) {
      if (body.error === 'run_active' || body.error === 'approval_pending') {
        config.onReloadTree?.(body.error);
        return response;
      }
    }
    if (response.status === 422 && isRecord(body)
      && (body.error === 'invalid_branch_command' || body.error === 'invalid_branch_path')) {
      config.onReloadTree?.('invalid_branch');
      return response;
    }
    const refusal = parseClientVersionRefusal(response.status, body);
    if (refusal !== null) useClientVersionRefusalStore.getState().recordRefusal(refusal);
    if (response.status === 401 || response.status === 403) await endUnauthorizedChatSession();
    return response;
  };
}

/**
 * An SSE `data:` reader for the stored-event replay. Comment frames (the
 * `: anywear-keepalive` keepalive) yield no data; multi-line `data:` is joined.
 */
export class SseDataBuffer {
  #buffer = '';
  #trailingCr = false;

  push(chunk: string, final = false): string[] {
    let text = (this.#trailingCr ? '\r' : '') + chunk;
    this.#trailingCr = !final && text.endsWith('\r');
    if (this.#trailingCr) text = text.slice(0, -1);
    this.#buffer += text.replace(/\r\n?/g, '\n');

    const payloads: string[] = [];
    let boundary = this.#buffer.indexOf('\n\n');
    while (boundary >= 0) {
      const raw = this.#buffer.slice(0, boundary);
      this.#buffer = this.#buffer.slice(boundary + 2);
      const data = dataOfFrame(raw);
      if (data !== null) payloads.push(data);
      boundary = this.#buffer.indexOf('\n\n');
    }
    return payloads;
  }
}

function dataOfFrame(raw: string): string | null {
  const dataLines: string[] = [];
  for (const line of raw.split('\n')) {
    if (line.startsWith(':')) continue;
    if (line.startsWith('data:')) dataLines.push(line.slice('data:'.length).replace(/^ /, ''));
  }
  if (dataLines.length === 0) return null;
  return dataLines.join('\n');
}

function isTerminatorType(type: unknown): boolean {
  return type === 'RUN_FINISHED' || type === 'RUN_ERROR';
}

/**
 * The Agent's park `MESSAGES_SNAPSHOT` is a run-scoped projection (this run's
 * admitted users, completed wire messages, gate owners, task calls and activity
 * only), NOT the full conversation. The pinned react-ag-ui controller handles
 * `MESSAGES_SNAPSHOT` through `importMessagesSnapshot` →
 * `applyExternalMessages`, which treats the list as the whole linear
 * conversation and re-roots the thread when parent links do not match; a
 * one-message park snapshot would hide every prior stored reply. The parented
 * tree and the streamed events own the repository, so that one event must
 * never reach the runtime's subscriber. Every other event — including
 * RUN_FINISHED's interrupt outcome, which materializes the gate metadata — is
 * still delivered. The agent-level observer subscribers still see the event
 * through the normal apply pipeline.
 */
function withoutRepositorySnapshot(subscriber: AgentSubscriber | undefined): AgentSubscriber {
  if (subscriber === undefined) return {};
  const safe: AgentSubscriber = { ...subscriber };
  delete safe.onMessagesSnapshotEvent;
  const onEvent = subscriber.onEvent;
  if (onEvent !== undefined) {
    safe.onEvent = (params) => (
      params.event.type === 'MESSAGES_SNAPSHOT' ? undefined : onEvent(params)
    );
  }
  return safe;
}

/** A plain interop observable; rxjs accepts an object with `@@observable`. */
interface ReplayObserver {
  next(value: BaseEvent): void;
  error?(error: unknown): void;
  complete(): void;
}

type ReplayObservable = {
  subscribe(observer: ReplayObserver): { unsubscribe(): void };
  ['@@observable'](): ReplayObservable;
};

/**
 * One in-flight POST /chat attempt. The HttpAgent owns a controller per
 * `runAgent`; holding it here lets a Stop that arrives before RUN_STARTED keep
 * the admission open just long enough to learn the durable run id, and lets a
 * late RUN_STARTED from a superseded attempt be cancelled without touching the
 * newer attempt's stream.
 */
interface ChatAttempt {
  readonly controller: AbortController;
  durableRunId: string | null;
  pendingStop: boolean;
  stopIssued: boolean;
  ended: boolean;
}

/**
 * The application's chat agent.
 *
 * Extends `@ag-ui/client`'s `HttpAgent`, so the runtime consumes it as any other
 * AG-UI agent. The class adds only credentials, the version header, a fresh
 * turn key per new-root attempt, the stored-event connect replay and durable
 * Stop.
 */
export class AnyWearChatAgent extends HttpAgent {
  readonly #config: AnyWearChatAgentConfig;
  readonly #fetch: ChatFetch;
  #resume: TreeResume | null = null;
  #appliedSeq = 0;
  #activeRunId: string | null = null;
  #attempt: ChatAttempt | null = null;
  #lastCancelRunId: string | null = null;
  #cancelRequestToken = 0;
  #replayAbort: AbortController | null = null;
  #eventHandler: ((event: unknown) => void) | undefined;

  constructor(config: AnyWearChatAgentConfig) {
    const transport = authorizedFetch(config);
    super({
      url: config.baseUrl.replace(/\/$/, '') + CHAT_PATH,
      threadId: config.getThreadId(),
      headers: {},
      fetch: transport,
    });
    this.#config = config;
    this.#fetch = transport;
    this.subscribe({
      onEvent: ({ event }) => {
        if (isRecord(event)) {
          if (event.type === 'MESSAGES_SNAPSHOT' && Array.isArray(event.messages)) {
            const hydrated = hydrateSnapshotImageRefs(event.messages);
            if (hydrated !== event.messages) event.messages = hydrated as unknown[];
          }
        }
        const seq = seqOfEvent(event);
        if (seq !== undefined && seq > this.#appliedSeq) this.#appliedSeq = seq;
        this.#config.onEvent?.(event);
        this.#eventHandler?.(event);
      },
    });
  }

  /** Installs the page's live-event observer (#509 child failures). */
  setEventHandler(handler: ((event: unknown) => void) | undefined): void {
    this.#eventHandler = handler;
  }

  /** The active-run resume the history adapter read from the tree's first page. */
  setResumeState(resume: TreeResume | null): void {
    this.#resume = resume;
  }

  /** The events this agent has observed (or replayed) so far. */
  get appliedSeq(): number {
    return this.#appliedSeq;
  }

  /** The durable run id the current or most recent protocol run named. */
  get activeRunId(): string | null {
    return this.#activeRunId;
  }

  /** The client version this build announces. */
  get clientVersion(): number {
    return this.#config.clientVersion;
  }

  /**
   * The run input this Client sends. The conversation id is this surface's
   * lowercase UUID; the turn id is minted in `run()` for one non-resume
   * attempt so a resume never reuses a persisted key.
   */
  protected override prepareRunAgentInput(parameters?: RunAgentParameters): RunAgentInput {
    const input = super.prepareRunAgentInput(parameters);
    return { ...input, threadId: this.#config.getThreadId() };
  }

  /**
   * One non-resume new-root attempt (send, Edit or Reload) mints its own
   * `turnId`. A transport-level retry of that same request carries the same
   * prepared body and therefore the same key. A `resume[]` continuation is not
   * a new admission and carries no turn id.
   */
  override run(input: RunAgentInput): ReturnType<HttpAgent['run']> {
    const forwarded = isRecord(input.forwardedProps) ? { ...input.forwardedProps } : {};
    const resuming = Array.isArray(input.resume) && input.resume.length > 0;
    if (resuming) delete forwarded.turnId;
    else forwarded.turnId = crypto.randomUUID().toLowerCase();
    return super.run({ ...input, forwardedProps: forwarded } as RunAgentInput);
  }

  /**
   * One POST /chat attempt with its own AbortController and event observer.
   * The pinned controller passes its input/subscriber and ignores extra
   * arguments; the attempt-scoped observer is what lets a Stop that arrives
   * before RUN_STARTED keep the admission open until the durable run id is
   * known, and stops a late RUN_STARTED from a superseded attempt from
   * touching the newer attempt's active run or stream.
   */
  override async runAgent(
    parameters?: RunAgentParameters & { abortController?: AbortController },
    subscriber?: AgentSubscriber,
  ): Promise<RunAgentResult> {
    const attempt: ChatAttempt = {
      controller: new AbortController(),
      durableRunId: null,
      pendingStop: false,
      stopIssued: false,
      ended: false,
    };
    this.#attempt = attempt;
    this.#activeRunId = null;
    // A cancel settle from the previous attempt must not drive this attempt's
    // Stop presentation.
    this.#cancelRequestToken += 1;
    try {
      return await super.runAgent(
        { ...(parameters ?? {}), abortController: attempt.controller },
        this.#wrapAttemptSubscriber(attempt, subscriber),
      );
    } finally {
      this.#endAttempt(attempt);
    }
  }

  #wrapAttemptSubscriber(attempt: ChatAttempt, subscriber: AgentSubscriber | undefined): AgentSubscriber {
    // The per-attempt subscriber is the pinned runtime's subscriber. Strip the
    // run-scoped park MESSAGES_SNAPSHOT from everything delivered to it (both
    // the generic onEvent and the specific snapshot callback).
    const filtered = withoutRepositorySnapshot(subscriber);
    return {
      ...filtered,
      onEvent: async (params) => {
        await filtered.onEvent?.(params);
        this.#observeAttemptEvent(attempt, params.event);
      },
      onRunFailed: async (params) => {
        this.#endAttempt(attempt);
        await filtered.onRunFailed?.(params);
      },
      onRunFinalized: async (params) => {
        this.#endAttempt(attempt);
        await filtered.onRunFinalized?.(params);
      },
    };
  }

  /**
   * The stored-event resume path reaches the same runtime subscriber through
   * `connectAgent` (built by the pinned controller). Wrap that subscriber with
   * the same snapshot filter so a replayed run-scoped `MESSAGES_SNAPSHOT` can
   * never replace the repository either.
   */
  override async connectAgent(
    parameters?: RunAgentParameters,
    subscriber?: AgentSubscriber,
  ): Promise<RunAgentResult> {
    return super.connectAgent(parameters, withoutRepositorySnapshot(subscriber));
  }

  #observeAttemptEvent(attempt: ChatAttempt, event: BaseEvent): void {
    if (!isRecord(event) || typeof event.type !== 'string') return;
    const isCurrent = this.#attempt === attempt;
    if (event.type === 'RUN_STARTED') {
      const durable = durableRunIdOf(event.runId);
      if (durable === null) return;
      attempt.durableRunId = durable;
      if (isCurrent) {
        this.#activeRunId = durable;
        this.#config.onDurableRunId?.(durable);
      }
      if (attempt.pendingStop && !attempt.stopIssued) {
        attempt.pendingStop = false;
        attempt.stopIssued = true;
        this.#lastCancelRunId = durable;
        // A superseded attempt's late RUN_STARTED still needs its durable
        // cancel, but its presentation belongs to the old run.
        this.#requestDurableCancel(durable, isCurrent);
        attempt.controller.abort();
      } else if (isCurrent) {
        this.#config.onStopState?.('idle');
      }
      return;
    }
    if (event.type === 'RUN_FINISHED' || event.type === 'RUN_ERROR') {
      if (attempt.pendingStop && !attempt.stopIssued) {
        // The admission ended without ever naming a durable run: nothing can be
        // cancelled and the stop intent must not survive into a later attempt.
        attempt.pendingStop = false;
        if (isCurrent) this.#config.onStopState?.('idle');
      }
      attempt.ended = true;
    }
  }

  #endAttempt(attempt: ChatAttempt): void {
    attempt.ended = true;
    if (attempt.pendingStop && !attempt.stopIssued) {
      attempt.pendingStop = false;
      if (this.#attempt === attempt) this.#config.onStopState?.('idle');
    }
  }

  /**
   * Stops following the active stream and asks the server to durably cancel the
   * active run. The local abort alone is not cancellation; the cancel command
   * is the same owner-scoped existing route.
   *
   * A Stop pressed before RUN_STARTED names the durable run does NOT abort the
   * in-flight admission: the intent is held on that attempt until RUN_STARTED
   * arrives (or the admission ends), then the cancel route is called and that
   * attempt's own stream is stopped. A new attempt gets a fresh controller, so
   * a late RUN_STARTED from the old one cannot cancel or clobber it.
   */
  override abortRun(): void {
    this.#replayAbort?.abort();
    this.#replayAbort = null;
    const attempt = this.#attempt;
    if (attempt !== null && !attempt.ended) {
      if (attempt.durableRunId === null) {
        if (!attempt.stopIssued) {
          attempt.pendingStop = true;
          this.#config.onStopState?.('stopping');
        }
        return;
      }
      if (!attempt.stopIssued) {
        attempt.stopIssued = true;
        attempt.pendingStop = false;
        this.#lastCancelRunId = attempt.durableRunId;
        this.#requestDurableCancel(attempt.durableRunId, true);
      }
      attempt.controller.abort();
      return;
    }
    // A stored-event connect replay (or no live POST attempt): its run id is
    // already known, so stop following and cancel when it is named.
    super.abortRun();
    if (this.#activeRunId !== null) {
      this.#lastCancelRunId = this.#activeRunId;
      this.#requestDurableCancel(this.#activeRunId, true);
    }
  }

  #requestDurableCancel(runId: string | null, announce: boolean): void {
    if (runId === null) return;
    if (!announce) {
      // A superseded attempt's durable cancel is still sent; its outcome must
      // not drive the Stop presentation of the current attempt.
      void this.cancelRun(runId).catch(() => undefined);
      return;
    }
    this.#config.onStopState?.('stopping');
    const token = ++this.#cancelRequestToken;
    const isCurrent = (): boolean => this.#cancelRequestToken === token;
    void this.cancelRun(runId).then(
      (result) => {
        void result;
        if (isCurrent()) this.#config.onStopState?.('idle');
      },
      () => {
        // Timeout/network/5xx/malformed is unconfirmed: never claim cancelled.
        if (isCurrent()) this.#config.onStopState?.('unconfirmed');
      },
    );
  }

  /** Retry the durable cancel for the last active run (StopRequestNotice). */
  retryStop(): void {
    this.#requestDurableCancel(this.#activeRunId ?? this.#lastCancelRunId, true);
  }

  /**
   * `POST /chat/runs/{durableRunId}/cancel`: the owner-scoped idempotent cancel
   * command. The request has no body; the shared authorized transport adds the
   * Bearer token and client-version header. Only HTTP 200 with a recognised
   * terminal body is confirmation.
   */
  async cancelRun(durableRunId: string): Promise<CancelRunResult> {
    if (durableRunId === '') throw new Error('A durable run id is required to cancel');
    const response = await this.#fetch(this.#url(cancelRunPath(durableRunId)), { method: 'POST' });
    if (response.status !== 200) throw new Error(`The chat cancel failed with status ${response.status}`);
    const result = parseCancelRunResult(await response.json(), durableRunId);
    if (result === null) throw new Error('The chat cancel response was not recognised');
    return result;
  }

  /**
   * The real resume source: replays the run's stored AG-UI events in SSE form
   * and rejoins the same run. `connectAgent` pipes these through the pinned
   * client's event validation/projection exactly like a live stream.
   *
   * Frames are emitted to the observer as they arrive (the SSE read is
   * replay-then-tail); only a terminal before the known stored bound is held
   * briefly to classify it (see `#streamStoredEvents`). A freshly hydrated
   * runtime has applied no events, so it replays the same run from position 0 —
   * the only position whose snapshots/interrupts rebuild the parked state.
   * `resume.last_event_seq` is the stored lower bound this runtime has already
   * seen; a reconnect after live events continues from the applied sequence
   * once it is at or beyond that bound. A run that is terminal without a wire
   * terminator (for example an expired approval) ends with one synthetic
   * terminal derived from the JSON status read. `resume.last_event_seq` is the
   * wire-only bound (AG-UI event rows), matching the SSE wire replay. A
   * selection revision appends STATE_SNAPSHOT + interrupting RUN_FINISHED
   * after the run's earlier terminal, so the replay reads through that bound
   * instead of stopping at the first terminal frame it encounters.
   */
  protected override connect(input: RunAgentInput): ReturnType<HttpAgent['run']> {
    void input;
    const runId = this.#resume?.runId ?? null;
    const observable: ReplayObservable = {
      subscribe: (observer: ReplayObserver) => {
        const controller = new AbortController();
        this.#replayAbort = controller;
        this.#activeRunId = runId;
        if (runId !== null) this.#lastCancelRunId = runId;
        let stopped = false;
        void (async () => {
          try {
            if (runId === null) throw new Error('There is no active run to resume');
            const resumeSeq = this.#resume?.runId === runId ? this.#resume.lastEventSeq : 0;
            const startSeq = this.#appliedSeq > 0 && this.#appliedSeq >= resumeSeq
              ? this.#appliedSeq
              : 0;
            let terminal = false;
            terminal = await this.#streamStoredEvents(runId, startSeq, controller.signal, resumeSeq, (event) => {
              if (stopped) return;
              observer.next(event);
            });
            if (stopped || controller.signal.aborted) {
              observer.complete();
              return;
            }
            if (!terminal) {
              // No wire terminator: the JSON read is the authoritative status
              // carrier for a run that settled without a delivered terminator.
              const state = await this.#readRunState(runId, this.#appliedSeq);
              if (state.terminal) {
                const terminalEvent = syntheticTerminal(runId, state.status);
                if (terminalEvent !== null) {
                  terminal = true;
                  observer.next(terminalEvent);
                }
              }
            }
            if (!terminal) throw new Error('The stored run stream ended without a terminal status');
            observer.complete();
          } catch (error) {
            if (stopped || controller.signal.aborted) {
              observer.complete();
              return;
            }
            observer.error?.(error);
          } finally {
            if (this.#replayAbort === controller) this.#replayAbort = null;
          }
        })();
        return {
          unsubscribe: () => {
            stopped = true;
            controller.abort();
            if (this.#replayAbort === controller) this.#replayAbort = null;
          },
        };
      },
      ['@@observable']() {
        return observable;
      },
    };
    const symbolObservable = (Symbol as unknown as { observable?: symbol }).observable;
    if (symbolObservable !== undefined) {
      (observable as unknown as Record<PropertyKey, unknown>)[symbolObservable] = () => observable;
    }
    return observable as unknown as ReturnType<HttpAgent['run']>;
  }

  /**
   * One SSE read of the stored events from `afterSeq`, emitting every parsed
   * event to `onEvent` as soon as its frame arrives. Resolves `true` when the
   * delivered sequence reached a terminator (`RUN_FINISHED` / `RUN_ERROR`),
   * `false` when the stream ended first.
   *
   * `stopAtSeq` is the tree read's wire-only `resume.last_event_seq`. A
   * selection revision appends STATE_SNAPSHOT + RUN_FINISHED(waiting_approval)
   * to the same run after its earlier interrupting RUN_FINISHED. That earlier
   * terminal is superseded: the pinned validator would reject the appended
   * frames (and it would name the old approval id). So a terminal that the
   * known wire bound shows is not the end is held until the next frame: a
   * following RUN_STARTED is another invocation after that terminal, so the
   * held terminal is delivered before the restart; the revision-append shape
   * (STATE_SNAPSHOT / RUN_FINISHED without a new RUN_STARTED) means the held
   * terminal was superseded and is dropped. Continue until a terminal at or
   * beyond `stopAtSeq` arrives. Zero (unknown) keeps the previous
   * first-terminator behavior.
   */
  async #streamStoredEvents(
    runId: string,
    afterSeq: number,
    signal: AbortSignal,
    stopAtSeq: number,
    onEvent: (event: BaseEvent) => void,
  ): Promise<boolean> {
    const controller = new AbortController();
    const abort = (): void => controller.abort();
    signal.addEventListener('abort', abort, { once: true });
    try {
      const response = await this.#fetch(this.#url(eventsPath(runId, afterSeq)), {
        headers: { Accept: 'text/event-stream' },
        signal: controller.signal,
      });
      if (!response.ok || response.body === null) {
        let body: unknown;
        try {
          body = await response.clone().json();
        } catch {
          body = undefined;
        }
        throw Object.assign(new Error(`The chat run read failed with status ${response.status}`), {
          status: response.status,
          payload: body,
        });
      }
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      const frames = new SseDataBuffer();
      let terminal = false;
      let heldTerminal: BaseEvent | null = null;
      let finished = false;
      for (;;) {
        const { done, value } = await reader.read();
        const text = done ? decoder.decode() : decoder.decode(value, { stream: true });
        for (const payload of frames.push(text, done)) {
          let parsed: unknown;
          try {
            parsed = JSON.parse(payload);
          } catch {
            continue;
          }
          if (!isRecord(parsed) || typeof parsed.type !== 'string') continue;
          const seq = seqOfEvent(parsed);
          const event = parsed as unknown as BaseEvent;
          if (heldTerminal !== null) {
            if (parsed.type === 'RUN_STARTED') {
              // Another invocation starts after the held terminal: deliver
              // that terminal before this restart.
              onEvent(heldTerminal);
              terminal = true;
            } else {
              // Revision frames are appended to the same run without a new
              // RUN_STARTED: the held terminal was superseded by these.
              terminal = false;
            }
            heldTerminal = null;
          }
          if (isTerminatorType(parsed.type)) {
            if (stopAtSeq > 0 && seq !== undefined && seq < stopAtSeq) {
              // There are known stored frames after this terminal. Hold it
              // until the next frame says whether it was a prior attempt
              // (RUN_STARTED) or a superseded revision terminal.
              heldTerminal = event;
              continue;
            }
            terminal = true;
            onEvent(event);
            finished = true;
            break;
          }
          if (parsed.type === 'RUN_STARTED') terminal = false;
          onEvent(event);
        }
        if (finished) {
          await reader.cancel().catch(() => undefined);
          break;
        }
        if (done) break;
      }
      if (heldTerminal !== null) {
        // The stream closed before the known stored position was reached (an
        // older/stale resume bound): the held terminal is the latest one.
        onEvent(heldTerminal);
        terminal = true;
      }
      return terminal;
    } catch (error) {
      if (controller.signal.aborted && signal.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      throw error;
    } finally {
      signal.removeEventListener('abort', abort);
    }
  }

  /** The JSON events page's run state, used only for a wire-less terminal. */
  async #readRunState(
    runId: string,
    afterSeq: number,
  ): Promise<{ readonly status: string; readonly terminal: boolean }> {
    const response = await this.#fetch(this.#url(eventsPath(runId, afterSeq)), {
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) {
      let body: unknown;
      try {
        body = await response.clone().json();
      } catch {
        body = undefined;
      }
      throw Object.assign(new Error(`The chat run read failed with status ${response.status}`), {
        status: response.status,
        payload: body,
      });
    }
    const body: unknown = await response.json();
    return {
      status: isRecord(body) && typeof body.status === 'string' ? body.status : 'unknown',
      terminal: isRecord(body) && body.terminal === true,
    };
  }

  #url(path: string): string {
    return this.#config.baseUrl.replace(/\/$/, '') + path;
  }
}

/** One terminal AG-UI event for a run the JSON status read reports terminal. */
function syntheticTerminal(durableRunId: string, status: string): BaseEvent | null {
  if (status === 'succeeded' || status === 'succeeded_with_tool_errors') {
    return {
      type: 'RUN_FINISHED',
      runId: `${durableRunId}#status`,
      threadId: durableRunId,
      outcome: { type: 'success' },
    } as unknown as BaseEvent;
  }
  if (status === 'cancelled') {
    return {
      type: 'RUN_FINISHED',
      runId: `${durableRunId}#status`,
      threadId: durableRunId,
      outcome: { type: 'cancelled' },
    } as unknown as BaseEvent;
  }
  if (status === 'failed') {
    return {
      type: 'RUN_ERROR',
      message: 'The reply failed.',
      code: 'model_error',
    } as unknown as BaseEvent;
  }
  return null;
}

/** The version this build announces, re-exported so a caller needs one import. */
export const ANNOUNCED_CLIENT_VERSION = CLIENT_VERSION;

/** The approval read used by the conversation shell's compatibility probe. */
export function parseApprovalsPage(body: unknown): readonly { readonly id: string }[] {
  if (!isRecord(body) || !Array.isArray(body.approvals)) return [];
  return body.approvals.flatMap((entry) => {
    const id = isRecord(entry) ? textOf(entry.id) : null;
    return id === null ? [] : [{ id }];
  });
}
