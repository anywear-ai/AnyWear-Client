import {
  HttpAgent,
  type BaseEvent,
  type Interrupt,
  type Message,
  type RunAgentInput,
  type RunAgentParameters,
} from '@ag-ui/client';
import { fetchAuthSession } from 'aws-amplify/auth';

import { CLIENT_VERSION, CLIENT_VERSION_HEADER } from '../client-version';
import { parseClientVersionRefusal, type ClientVersionRefusal } from '../client-version-refusal';
import { useAuthStore } from '../../store/authStore';
import { isClientVersionRefused, useClientVersionRefusalStore } from '../../store/clientVersionRefusalStore';
import { foldJournalMessages, isParkedPage, isTerminator } from './journal-page';
import { cancelRunPath, parseCancelRunResult, type CancelRunResult } from './durable-stop';
import {
  UNKNOWN_REPLACEMENT_DESCRIPTOR,
  parseReplacementDescriptor,
  type ReplacementDescriptor,
} from './replacement-identity';
import {
  HistoryReadError,
  dedupeThreadHistoryEntries,
  historyPath,
  hydrateSnapshotImageRefs,
  parseThreadHistoryPage,
  type ThreadHistoryEntry,
  type ThreadHistoryOperations,
  type ThreadHistoryPage,
} from './history';

export { isTerminator };

// The app-owned AG-UI agent: the one framework-free seam between the assistant-ui
// runtime and `AnyWear-Agent` (ADR-0045 §2, `stylist_chat_frontend.md` §6.1).
//
// `@assistant-ui/react-ag-ui` owns the event-to-part projection. What it cannot
// know is this application's transport: the Cognito bearer token, the
// `X-AnyWear-Client-Version` header, the two terminal latches `POST /chat` can
// answer with, and the durable journal a dropped stream is rebuilt from. Those
// live here, in one `HttpAgent` subclass, so no component invents them again.
//
// Three rules this module keeps:
//
//   * The vocabulary is not redeclared. An event is `@ag-ui/client`'s `BaseEvent`,
//     which is `@ag-ui/core`'s published `Event`; nothing below lists event kinds.
//   * The latch is classified here, once. A 409 `run_active` names the run a
//     `Reattach` acts on, and a 400 `CLIENT_VERSION_UNSUPPORTED` is the terminal
//     refusal — the agent emits the refusal versions at the top level of the body
//     while `AnyWear-Service` nests them under `details`, and `parseClientVersionRefusal`
//     recognises both placements through one parser.
//   * The live subscriber records positions before projection. Journal reads
//     never move that cursor: the surface adopts the warm position after paint
//     or the cold position after rebuilding from zero plus `GET /chat/approvals`.

/** Where the agent's chat ingress sits on the shared API origin. */
export const CHAT_PATH = '/chat';

/** The approvals reconciliation read (`GET /chat/approvals`). */
export const APPROVALS_PATH = '/chat/approvals';

/** The origin the chat surface talks to when the build names none. */
const DEFAULT_BASE_URL = 'http://localhost:3000';

/** The protocol `runId` the agent mints: `${durableRunId}#${attempt}`. */
export function protocolRunIdOf(durableRunId: string, attempt: number): string {
  return `${durableRunId}#${attempt}`;
}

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

/**
 * What the surface must show when the ingress refused the request outright.
 *
 * `conflict` is a second active run on the conversation; `refusal` is this
 * build's version being below the floor; `unauthorized` is an ended session.
 * All three are terminal for the request that produced them.
 */
export type ChatLatch =
  | { readonly kind: 'idle' }
  | { readonly kind: 'conflict'; readonly runId: string; readonly status: string }
  | { readonly kind: 'refusal'; readonly refusal: ClientVersionRefusal }
  | { readonly kind: 'unauthorized' };

/** One committed journal row, as the events read returns it. */
export interface JournalEvent {
  /** The `chat.events.seq` position of this row. */
  readonly seq: number;
  /** The protocol event type, verbatim from the journal. */
  readonly kind: string;
  /** The complete AG-UI event this row stored. */
  readonly payload: BaseEvent;
}

/** One page of the journal, plus the run state it names. */
export interface JournalRead {
  readonly runId: string;
  readonly status: string;
  readonly terminal: boolean;
  readonly lastSeq: number;
  readonly events: readonly JournalEvent[];
  /** Server-authoritative admission identity; missing or malformed is `unknown`. */
  readonly replacement: ReplacementDescriptor;
}

/** What one SSE replay/tail of the journal produced. */
export interface JournalStream {
  readonly runId: string;
  /** The committed events this read collected, in `seq` order, deduplicated. */
  readonly events: readonly JournalEvent[];
  /**
   * Whether the last applied event is `RUN_FINISHED` or `RUN_ERROR`. An earlier
   * interrupting finish does not count once a resumed attempt has started.
   */
  readonly terminated: boolean;
}

/**
 * One #528 command that rides the next new root admission.
 *
 * `edit` replaces the outgoing AG-UI `messages` with the canonical prefix and
 * the edited user turn so the official append/edit sibling path is never used.
 * `retry` carries only the newest committed reply anchor. Both add the
 * revision/CAS member to `forwardedProps.runConfig.anywear` for that run.
 */
export type RunCommand =
  | {
    readonly kind: 'edit';
    readonly messages: readonly Message[];
    readonly editTarget: { readonly version: 1; readonly targetUserId: string };
  }
  | {
    readonly kind: 'retry';
    readonly retryTarget: { readonly version: 1; readonly targetAssistantId: string };
  };

/**
 * How one journal SSE read behaves, and why the two reads differ.
 *
 * The agent's events read is replay-then-tail: committed rows first, then the
 * live tail, closed when the run row is terminal. Two callers want two different
 * ends of it, and neither is the other's bound:
 *
 *   * **Warm (`warmReattach`) tails to the terminator.** A person whose stream
 *     dropped expects the answer to keep arriving, so this read sets no
 *     `drainIdleMs` and applies every replayed and every tailed event until
 *     `RUN_FINISHED`/`RUN_ERROR`.
 *   * **Cold (`coldRebuild`) drains at the committed page.** A mount must not
 *     hold itself open for a run that is still going, so this read bounds itself
 *     with `drainIdleMs` and takes what is committed.
 */
export interface JournalStreamOptions {
  /** Aborts the read; the caller keeps the events it already received. */
  readonly signal?: AbortSignal;
  /** Called once per collected event, in order, as it arrives. */
  readonly onEvent?: (event: JournalEvent) => void;
  /**
   * Resolve once no frame has arrived for this long, instead of following until
   * the run terminates.
   *
   * Set by the **cold** rebuild only, so a mount cannot wait on a live run. The
   * agent writes a `: anywear-keepalive` comment at most every 15 s, so silence
   * well inside that window means the committed page is drained. Left unset, the
   * read follows the tail to the terminator, which is what the warm reattach
   * needs: a dropped stream on a live run has to keep receiving the answer.
   */
  readonly drainIdleMs?: number;
  /**
   * Read past an interrupting `RUN_FINISHED` to include any resumed attempt in
   * the same journal. Only the cold rebuild opts in; a warm read stops at the
   * first finish, including a park.
   */
  readonly continuePastInterrupts?: boolean;
  /**
   * Read the committed journal from zero as a replacement history, ignoring the
   * live cursor dedupe. The cold rebuild resets/repaints the official thread
   * from this read, so rows at or below the old cursor are still needed; any
   * caller-held records are deduplicated through `alreadyApplied`/mergeJournal.
   * Warm reattaches keep the cursor floor because they paint only a suffix.
   */
  readonly ignoreAppliedCursor?: boolean;
}

/** The drain window a read that asks only for committed events uses. */
export const DEFAULT_DRAIN_IDLE_MS = 250;

/**
 * An incremental SSE `data:` reader for the journal.
 *
 * The agent frames a committed event as `data: <json>\n\n` and its transport
 * keepalive as `: anywear-keepalive\n\n`. A comment frame yields no data and is
 * ignored here, which is what keeps a keepalive out of the journal and out of the
 * cursor; multi-line `data:` is joined with a newline, as SSE requires.
 */
export class SseDataBuffer {
  #buffer = '';
  #trailingCr = false;

  /** Appends one decoded chunk and returns the complete frames' data payloads. */
  push(chunk: string, final = false): string[] {
    // A trailing CR may be the first half of a CRLF split across two chunks.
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

/** One frame's `data:` payload, or null for a comment-only frame. */
function dataOfFrame(raw: string): string | null {
  const dataLines: string[] = [];
  for (const line of raw.split('\n')) {
    if (line.startsWith(':')) continue;
    if (line.startsWith('data:')) dataLines.push(line.slice('data:'.length).replace(/^ /, ''));
  }
  if (dataLines.length === 0) return null;
  return dataLines.join('\n');
}

/** One pending approval, as the reconciliation read reports it. */
export interface PendingApproval {
  readonly id: string;
  readonly runId: string;
  readonly childRunId: string | null;
  readonly specialist: string | null;
  readonly toolName: string;
  readonly argsHash: string;
  readonly expiresAt: string;
}

/** A cold rebuild: the whole journal from zero, the approvals read, and the park. */
export interface ColdRebuild extends JournalRead {
  /** The approvals still alive for this person, from `GET /chat/approvals`. */
  readonly approvals: readonly PendingApproval[];
  /**
   * The interrupted turn's last `MESSAGES_SNAPSHOT` while parked. Otherwise,
   * the assistant text committed across all attempts.
   */
  readonly messages: readonly unknown[];
  /** The final row's interrupts while parked; empty once the run resumes. */
  readonly interrupts: readonly Interrupt[];
  /** Whether the journal could be read at all. */
  readonly reachable: boolean;
  /**
   * #528: the server refused this run/read as stale (`410 run_retired`, or a
   * `409 revision_conflict` / `edit_target_retired`). The caller drops its
   * pointers and reloads canonical history; it never retries the stale read.
   */
  readonly stale?: {
    readonly reason: 'revision_conflict' | 'edit_target_retired' | 'run_retired';
    readonly transcriptRevision: string | null;
  };
}

/** Parses the #528 stale-transcript refusals from a response body. */
export function staleRefusalOf(
  status: number,
  body: unknown,
): ColdRebuild['stale'] | undefined {
  if (!isRecord(body) || typeof body.error !== 'string') return undefined;
  const revision = body.transcript_revision === undefined || body.transcript_revision === null
    ? null
    : String(body.transcript_revision);
  if (status === 410 && body.error === 'run_retired') {
    return { reason: 'run_retired', transcriptRevision: revision };
  }
  if (status === 409 && (body.error === 'revision_conflict' || body.error === 'edit_target_retired')) {
    return { reason: body.error, transcriptRevision: revision };
  }
  return undefined;
}

function staleOfThrown(error: unknown): ColdRebuild['stale'] | undefined {
  if (!isRecord(error)) return undefined;
  const stale = error.stale;
  if (isRecord(stale) && typeof stale.reason === 'string') {
    return stale as unknown as ColdRebuild['stale'];
  }
  return undefined;
}

/** The transport one journal read uses; injectable so a test needs no network. */
export type ChatFetch = (url: string, init: RequestInit) => Promise<Response>;

/** Everything the adapter needs from the application. */
export interface AnyWearChatAgentConfig {
  /** The API origin, usually `chatBaseUrl()`. */
  readonly baseUrl: string;
  /** The compiled-in Client version announced on every chat request. */
  readonly clientVersion: number;
  /** Resolves the Cognito access token for one request. */
  readonly getAuthToken: () => Promise<string>;
  /** The durable run a reattach reads, from the persisted run pointer. */
  readonly getDurableRunId: () => string | null;
  /** The conversation thread, minted as a lowercase UUID when the pointer has none. */
  readonly getThreadId: () => string;
  /** The turn idempotency key the run input carries in `forwardedProps.turnId`. */
  readonly getTurnId: () => string | null;
  /** Called once per run start, so the pointer can mint a fresh turn key. */
  readonly startTurn?: () => void;
  /** Records the durable run id a `RUN_STARTED` names, so a reattach can find it. */
  readonly onDurableRunId?: (durableRunId: string) => void;
  /** Observes each live wire event before the official runtime subscriber projects it. */
  readonly onEvent?: (event: unknown) => void;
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

/**
 * The journal position one AG-UI event carries in `metadata.anywear.seq`.
 *
 * The position travels inside the conformant payload; the deleted `id: <seq>`
 * frame field is not replaced by a header. An event without one is not a
 * committed event and never advances the cursor.
 */
export function seqOfEvent(event: unknown): number | undefined {
  if (!isRecord(event)) return undefined;
  const metadata = isRecord(event.metadata) ? event.metadata : undefined;
  const anywear = metadata !== undefined && isRecord(metadata.anywear) ? metadata.anywear : undefined;
  const seq = anywear?.seq;
  return typeof seq === 'number' && Number.isSafeInteger(seq) && seq >= 0 ? seq : undefined;
}

/**
 * Drops every row whose position was already read, keeping the first occurrence.
 *
 * A warm reattach and a cold rebuild can overlap: the warm cursor is where the
 * runtime stopped applying, so the rebuild may re-read rows the surface already
 * holds. Deduplicating by `metadata.anywear.seq` is what makes the second read
 * idempotent instead of doubling a transcript.
 */
export function dedupeBySeq(events: readonly JournalEvent[]): readonly JournalEvent[] {
  const seen = new Set<number>();
  const kept: JournalEvent[] = [];
  for (const event of events) {
    if (seen.has(event.seq)) continue;
    seen.add(event.seq);
    kept.push(event);
  }
  return kept;
}

/** Merges journal pages into one, ordered by position and deduplicated. */
export function mergeJournal(
  ...pages: ReadonlyArray<readonly JournalEvent[]>
): readonly JournalEvent[] {
  const bySeq = new Map<number, JournalEvent>();
  for (const page of pages) {
    for (const event of page) {
      if (!bySeq.has(event.seq)) bySeq.set(event.seq, event);
    }
  }
  return [...bySeq.values()].sort((left, right) => left.seq - right.seq);
}

/** Only a page that still ends at a park has interrupts to repaint. */
export function interruptsInJournal(events: readonly JournalEvent[]): readonly Interrupt[] {
  if (!isParkedPage(events)) return [];
  const { outcome } = events[events.length - 1].payload as { outcome?: unknown };
  if (!isRecord(outcome) || !Array.isArray(outcome.interrupts)) return [];
  return outcome.interrupts.filter((interrupt): interrupt is Interrupt => isRecord(interrupt) && typeof interrupt.id === 'string');
}

/** The assistant messages the journal's last `MESSAGES_SNAPSHOT` carried. */
export function messagesInJournal(events: readonly JournalEvent[]): readonly unknown[] {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const payload = events[index].payload as { type?: unknown; messages?: unknown };
    if (payload.type === 'MESSAGES_SNAPSHOT' && Array.isArray(payload.messages)) return payload.messages;
  }
  return [];
}

/** The body of one journal read, parsed into this module's shape. */
export function parseJournalPage(durableRunId: string, body: unknown): JournalRead {
  if (!isRecord(body)) throw new Error('The chat run page is not a JSON object');
  const rawEvents = Array.isArray(body.events) ? body.events : [];
  const events: JournalEvent[] = [];
  for (const entry of rawEvents) {
    if (!isRecord(entry)) continue;
    const seq = typeof entry.seq === 'number' ? entry.seq : undefined;
    const payload = entry.payload;
    if (seq === undefined || !isRecord(payload)) continue;
    events.push({ seq, kind: textOf(entry.kind) ?? '', payload: payload as unknown as BaseEvent });
  }
  return {
    runId: textOf(body.run_id) ?? durableRunId,
    status: textOf(body.status) ?? 'unknown',
    terminal: body.terminal === true,
    lastSeq: typeof body.last_seq === 'number' ? body.last_seq : 0,
    events: dedupeBySeq(events),
    replacement: parseReplacementDescriptor(body.replacement),
  };
}

/** The approvals page, parsed into this module's shape. */
export function parseApprovalsPage(body: unknown): readonly PendingApproval[] {
  if (!isRecord(body) || !Array.isArray(body.approvals)) return [];
  const approvals: PendingApproval[] = [];
  for (const entry of body.approvals) {
    if (!isRecord(entry)) continue;
    const id = textOf(entry.id);
    if (id === null) continue;
    approvals.push({
      id,
      runId: textOf(entry.run_id) ?? '',
      childRunId: textOf(entry.child_run_id),
      specialist: textOf(entry.specialist),
      toolName: textOf(entry.tool_name) ?? '',
      argsHash: textOf(entry.args_hash) ?? '',
      expiresAt: textOf(entry.expires_at) ?? '',
    });
  }
  return approvals;
}

/**
 * Classifies one refused response into the latch, or `null` for a body that is
 * not one of the three terminal answers.
 */
export function classifyRefusal(status: number, body: unknown): ChatLatch | null {
  if (status === 409 && isRecord(body) && body.error === 'run_active') {
    const runId = textOf(body.run_id);
    if (runId !== null) return { kind: 'conflict', runId, status: textOf(body.status) ?? 'running' };
  }
  const refusal = parseClientVersionRefusal(status, body);
  if (refusal !== null) return { kind: 'refusal', refusal };
  if (status === 401 || status === 403) return { kind: 'unauthorized' };
  return null;
}

/** The latch store: one value, and a subscription the page reads through React. */
class LatchBox {
  #latch: ChatLatch = { kind: 'idle' };
  readonly #listeners = new Set<() => void>();

  get current(): ChatLatch {
    return this.#latch;
  }

  set(next: ChatLatch): void {
    if (next.kind === this.#latch.kind && next.kind === 'idle') return;
    this.#latch = next;
    for (const listener of this.#listeners) listener();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };
}

/**
 * The one confirmed-session-end handoff shared by the AG-UI transport and the
 * conversation-session client: sign out (logout runs the single chat reset
 * boundary, which clears subject records, legacy pointer fields, drafts,
 * runtime/layer state, image URL cache and chat queries without cancelling a
 * server run) and hand the document to the sign-in route. A client-version
 * refusal is a terminal build state, not an ended session, so it is never
 * mistaken for one. Recoverable access-token refresh happens inside Amplify's
 * `fetchAuthSession` before a request is sent; only a confirmed 401/403 that
 * remains after that reaches this handoff.
 */
export async function endUnauthorizedChatSession(): Promise<void> {
  if (isClientVersionRefused()) return;
  await useAuthStore.getState().logout().catch(() => undefined);
  if (typeof window !== 'undefined') window.location.href = '/login';
}

/**
 * The one request wrapper: it authenticates, announces the Client version, and
 * records the latch a refusal leaves behind, then hands the untouched response
 * to the caller (or to `@ag-ui/client`, which raises its own typed error).
 */
function authorizedFetch(config: AnyWearChatAgentConfig, latch: LatchBox): ChatFetch {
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
    const classified = classifyRefusal(response.status, body);
    if (classified === null) return response;
    latch.set(classified);
    if (classified.kind === 'refusal') {
      useClientVersionRefusalStore.getState().recordRefusal(classified.refusal);
    }
    if (classified.kind === 'unauthorized') await endUnauthorizedChatSession();
    return response;
  };
}

/**
 * The application's chat agent.
 *
 * Extends `@ag-ui/client`'s `HttpAgent`, so the runtime consumes it as any other
 * AG-UI agent: the class adds what is ours — credentials, the version header,
 * the two terminal latches, and journal reads — and nothing else.
 */
export class AnyWearChatAgent extends HttpAgent {
  readonly #config: AnyWearChatAgentConfig;
  readonly #latch: LatchBox;
  readonly #fetch: ChatFetch;
  #appliedSeq = 0;
  #liveTextMessageId: string | undefined;
  #eventHandler: ((event: unknown) => void) | undefined;
  #transcriptRevision: string | null = null;
  #operations: ThreadHistoryOperations | null = null;
  #runCommand: RunCommand | null = null;

  constructor(config: AnyWearChatAgentConfig) {
    const latch = new LatchBox();
    const transport = authorizedFetch(config, latch);
    super({
      url: config.baseUrl.replace(/\/$/, '') + CHAT_PATH,
      threadId: config.getThreadId(),
      headers: {},
      fetch: transport,
    });
    this.#config = config;
    this.#latch = latch;
    this.#fetch = transport;
    // Live events arrive here before projection. The journal reader does not
    // dispatch them a second time; its caller acknowledges the repaint.
    //
    // Our subscriber is installed in the constructor, before the AG-UI runtime
    // appends its per-run handler, so a live park's `MESSAGES_SNAPSHOT` is
    // rewritten in place from the memory-only URL cache before the official
    // `importMessagesSnapshot` turns the admitted user message into an
    // attachment. Without this the snapshot's durable `anywear-image:<id>` ref
    // would replace the optimistic composer preview with a non-loadable URL.
    this.subscribe({
      onEvent: ({ event }) => {
        if (isRecord(event) && event.type === 'MESSAGES_SNAPSHOT' && Array.isArray(event.messages)) {
          const hydrated = hydrateSnapshotImageRefs(event.messages);
          if (hydrated !== event.messages) event.messages = hydrated as unknown[];
        }
        this.noteApplied(event);
        this.#config.onEvent?.(event);
        this.#eventHandler?.(event);
      },
    });
  }

  /** Installs the page's live-event observer (durable Stop terminal detection). */
  setEventHandler(handler: ((event: unknown) => void) | undefined): void {
    this.#eventHandler = handler;
  }

  /**
   * The run input this Client sends.
   *
   * Two application facts are enforced here rather than in a component: the
   * conversation id is this surface's lowercase UUID (the agent silently mints a
   * different conversation for anything else), and the turn idempotency key
   * rides `forwardedProps.turnId`, which the agent dedups against
   * `runs(owner_id, client_request_id)` (`stylist_chat_frontend.md` §6.2).
   */
  protected override prepareRunAgentInput(parameters?: RunAgentParameters): RunAgentInput {
    const input = super.prepareRunAgentInput(parameters);
    const resuming = (parameters?.resume?.length ?? 0) > 0;
    // D21/D22: each ordinary new run mints its own turn key here. An Edit or
    // Retry command already carries the fresh key minted at confirmation, so
    // it is kept across transport retries of that same admission. A resume
    // never mints or rotates the key.
    if (!resuming && (this.#runCommand === null || this.#config.getTurnId() === null)) {
      this.beginTurn();
    }
    const threadId = this.#config.getThreadId();
    const turnId = this.#config.getTurnId();
    const command = resuming ? null : this.#runCommand;
    const forwarded = isRecord(input.forwardedProps) ? input.forwardedProps : {};
    const existingConfig = isRecord(forwarded.runConfig) ? forwarded.runConfig : undefined;
    const existingAnywear = existingConfig !== undefined && isRecord(existingConfig.anywear)
      ? existingConfig.anywear
      : {};
    const anywear: Record<string, unknown> = {
      ...existingAnywear,
      ...(command?.kind === 'edit' ? { editTarget: command.editTarget } : {}),
      ...(command?.kind === 'retry' ? { retryTarget: command.retryTarget } : {}),
      ...(resuming ? {} : { expectedRevision: this.#transcriptRevision ?? '0' }),
    };
    const runConfig = { ...(existingConfig ?? {}), anywear };
    return {
      ...input,
      ...(command?.kind === 'edit' ? { messages: command.messages as RunAgentInput['messages'] } : {}),
      threadId,
      forwardedProps: {
        ...forwarded,
        ...(turnId === null ? {} : { turnId }),
        runConfig,
      },
    };
  }

  /** The last canonical history revision this agent read. */
  get transcriptRevision(): string | null {
    return this.#transcriptRevision;
  }

  /** The last server-advertised operation availability, or null before a read. */
  get operations(): ThreadHistoryOperations | null {
    return this.#operations;
  }

  /** Adopts a revision the server returned (or clears it on stale state). */
  adoptTranscriptRevision(revision: string | null): void {
    this.#transcriptRevision = revision;
  }

  /**
   * Adopts the revision and operations of a page read with `adopt: false` at
   * the owner's final synchronous commit (after its token checks).
   */
  adoptHistoryState(page: Pick<ThreadHistoryPage, 'transcriptRevision' | 'operations'>): void {
    this.#transcriptRevision = page.transcriptRevision;
    this.#operations = page.operations;
  }

  /** Stages the one command that rides the next new root admission. */
  setRunCommand(command: RunCommand | null): void {
    this.#runCommand = command;
  }

  /** Forgets a staged Edit/Retry command without touching the canonical state. */
  clearRunCommand(): void {
    this.#runCommand = null;
  }

  /** Forgets the revision/operations/cursor/latch of a stale transcript. */
  clearHistoryState(): void {
    this.#transcriptRevision = null;
    this.#operations = null;
    this.#runCommand = null;
    this.#appliedSeq = 0;
    this.#liveTextMessageId = undefined;
    this.#latch.set({ kind: 'idle' });
  }

  /**
   * Forgets the AG-UI client's latched pending interrupts after an
   * authoritative rollback or terminal cancellation. The pinned AbstractAgent
   * stores them when a replayed `RUN_FINISHED(interrupt)` is processed; when a
   * duplicate terminal terminator then throws in its validator, the reset it
   * carries is skipped, and the next `startRun` rejects with "Thread has N
   * pending interrupt(s) not addressed by resume" before sending. Clear only
   * once the pending state has authoritatively ended: a live pending gate must
   * still be answered.
   */
  clearPendingInterrupts(): void {
    this.pendingInterrupts = [];
  }

  /** The client version this build announces. */
  get clientVersion(): number {
    return this.#config.clientVersion;
  }

  /** The ingress latch: `idle` unless a request was refused. */
  get latch(): ChatLatch {
    return this.#latch.current;
  }

  /** Subscribes to the latch; the returned function unsubscribes. */
  subscribeLatch = (listener: () => void): (() => void) => this.#latch.subscribe(listener);

  /** Forgets a latch once the surface has acted on it. */
  clearLatch(): void {
    this.#latch.set({ kind: 'idle' });
  }

  /**
   * Mints the next turn's idempotency key.
   *
   * Called once per new turn, never on a resume: a resume continues the run the
   * same key already dedups.
   */
  beginTurn(): void {
    this.#config.startTurn?.();
  }

  /**
   * The highest live or explicitly adopted `metadata.anywear.seq`.
   *
   * It is the position a warm reattach names in `after_seq`, never a count.
   */
  get appliedSeq(): number {
    return this.#appliedSeq;
  }

  /** Advances the warm cursor from one live event. Returns whether it moved. */
  noteApplied(event: unknown): boolean {
    // A `RUN_STARTED` names the protocol run, `${durableRunId}#${attempt}`. The
    // durable run is what a reattach addresses, and the attempt is what makes the
    // protocol id unique per invocation, so the pointer keeps only the first half.
    if (isRecord(event) && event.type === 'RUN_STARTED') {
      const runId = textOf(event.runId);
      const durableRunId = runId === null ? null : runId.split('#')[0];
      if (durableRunId !== null && durableRunId !== '') this.#config.onDurableRunId?.(durableRunId);
      // The admission is committed; the one staged command has been consumed.
      this.#runCommand = null;
      // A new attempt begins: the message the previous one painted is no longer
      // the continuation point, even if a wire id were reused.
      this.#liveTextMessageId = undefined;
    }
    const seq = seqOfEvent(event);
    if (seq === undefined || seq <= this.#appliedSeq) return false;
    this.#appliedSeq = seq;
    // The runtime materializes no text part until the buffer trims non-empty
    // (`run-message-snapshot.js`), so the eligibility below must match that
    // projection rather than the raw delta: the Agent forwards whitespace-only
    // deltas verbatim, and recording one would name a message that has no
    // bubble. The fold still appends the raw text.
    if (isRecord(event) && event.type === 'TEXT_MESSAGE_CONTENT') {
      const paintedId = textOf(event.messageId);
      const delta = textOf(event.delta);
      if (paintedId !== null && paintedId !== '' && delta !== null && delta.trim() !== '') {
        this.#liveTextMessageId = paintedId;
      }
    }
    return true;
  }

  /**
   * The wire message whose text the live stream last painted, if any.
   *
   * A `TEXT_MESSAGE_START` applied live leaves no bubble, so a reattach needs
   * this to know whether a replayed text row continues a visible message or
   * opens a new one (#473 review).
   */
  get liveTextMessageId(): string | undefined {
    return this.#liveTextMessageId;
  }

  /** Seeds the cursor from a journal read the caller already applied. */
  adoptCursor(lastSeq: number): void {
    if (!Number.isSafeInteger(lastSeq) || lastSeq < 0 || lastSeq <= this.#appliedSeq) return;
    this.#appliedSeq = lastSeq;
  }

  /**
   * Restores the warm cursor saved with a branch snapshot.
   *
   * A whole-reply Refresh that does not reach a terminal success rolls the
   * surface back to that snapshot; the replacement run's applied events must
   * not move the cursor past what the visible branch has acknowledged.
   */
  restoreCursor(lastSeq: number): void {
    this.#appliedSeq = Number.isSafeInteger(lastSeq) && lastSeq >= 0 ? lastSeq : 0;
    this.#liveTextMessageId = undefined;
  }

  /** Forgets the cursor and the latch: a new conversation starts at zero. */
  reset(): void {
    this.#appliedSeq = 0;
    this.#liveTextMessageId = undefined;
    this.#latch.set({ kind: 'idle' });
  }

  /**
   * The run's terminal state, from the events read in its **JSON** form.
   *
   * This is not a replay: it answers one question a replay cannot when a stream
   * ends without a protocol terminator — was the run terminal, and with what
   * status? `stylist_chat_frontend.md` §8 records that case (the sweeper expires
   * an approval and the run becomes terminal with no wire event), and the answer
   * is the only thing this read is for. Repaints use `readJournalStream`.
   */
  async readTerminalState(durableRunId: string, afterSeq: number): Promise<JournalRead> {
    const response = await this.#fetch(this.#url(eventsPath(durableRunId, afterSeq)), {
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
        stale: staleRefusalOf(response.status, body),
      });
    }
    return parseJournalPage(durableRunId, await response.json());
  }

  /**
   * `POST /chat/runs/{durableRunId}/cancel`: the owner-scoped idempotent cancel
   * command. The request has no body; the shared authorized transport adds the
   * Bearer token and client-version header. A non-200 or malformed response is
   * not confirmation, so it rejects and leaves the caller's Stop unconfirmed.
   */
  async cancelRun(durableRunId: string): Promise<CancelRunResult> {
    if (durableRunId === '') throw new Error('A durable run id is required to cancel');
    const response = await this.#fetch(this.#url(cancelRunPath(durableRunId)), { method: 'POST' });
    // The reconciled cancel result is specifically HTTP 200. Any other 2xx
    // (201, 202, 204) has no confirmed body/outcome and is not confirmation.
    if (response.status !== 200) throw new Error(`The chat cancel failed with status ${response.status}`);
    const result = parseCancelRunResult(await response.json(), durableRunId);
    if (result === null) throw new Error('The chat cancel response was not recognised');
    return result;
  }

  /**
   * One journal read in its **SSE** form: replay from `after_seq`, then tail.
   *
   * This is the read the design specifies for both reattaches (ADR-0045 §6,
   * `stylist_chat_frontend.md` §6.1): the committed events after `afterSeq` in
   * `seq` order, excluding duplicates and positions already applied by the live
   * subscriber, then whatever the agent commits next. It never moves the cursor:
   * the caller acknowledges only what it painted (#473). Both reads stop at EOF,
   * success or `RUN_ERROR`. A warm reattach also stops at an interrupting
   * `RUN_FINISHED`; the cold rebuild reads past it for any resumed attempt,
   * stopping when the committed page has gone quiet for `drainIdleMs`.
   */
  async readJournalStream(
    durableRunId: string,
    afterSeq: number,
    options: JournalStreamOptions = {},
  ): Promise<JournalStream> {
    const controller = new AbortController();
    const abort = (): void => {
      controller.abort();
    };
    options.signal?.addEventListener('abort', abort, { once: true });

    const response = await this.#fetch(this.#url(eventsPath(durableRunId, afterSeq)), {
      headers: { Accept: 'text/event-stream' },
      signal: controller.signal,
    });
    if (!response.ok || response.body === null) {
      options.signal?.removeEventListener('abort', abort);
      let body: unknown;
      try {
        body = await response.clone().json();
      } catch {
        body = undefined;
      }
      throw Object.assign(new Error(`The chat run read failed with status ${response.status}`), {
        status: response.status,
        payload: body,
        stale: staleRefusalOf(response.status, body),
      });
    }

    const events: JournalEvent[] = [];
    const seen = new Set<number>();
    // Everything at or below the cursor this read starts from is already applied
    // by definition, so a server that re-sends a row cannot duplicate a part.
    const floor = options.ignoreAppliedCursor === true ? 0 : this.#appliedSeq;
    let idleTimer: ReturnType<typeof setTimeout> | null = null;

    /** Collects one decoded payload. Returns false once the stream must stop. */
    const apply = (payload: string): boolean => {
      let parsed: unknown;
      try {
        parsed = JSON.parse(payload);
      } catch {
        return true;
      }
      if (!isRecord(parsed) || typeof parsed.type !== 'string') return true;
      const seq = seqOfEvent(parsed);
      if (seq === undefined || seq <= floor || seen.has(seq)) return true;
      seen.add(seq);
      const entry: JournalEvent = { seq, kind: parsed.type, payload: parsed as unknown as BaseEvent };
      events.push(entry);
      options.onEvent?.(entry);
      if (!isTerminator(parsed.type)) return true;
      return options.continuePastInterrupts === true && isParkedPage(events);
    };

    const clearIdle = (): void => {
      if (idleTimer !== null) clearTimeout(idleTimer);
      idleTimer = null;
    };

    try {
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      const frames = new SseDataBuffer();
      for (;;) {
        const { done, value } = await reader.read();
        const text = done ? decoder.decode() : decoder.decode(value, { stream: true });
        let stop = false;
        for (const payload of frames.push(text, done)) {
          if (!apply(payload)) {
            stop = true;
            break;
          }
        }
        if (stop) {
          await reader.cancel().catch(() => undefined);
          break;
        }
        if (done) break;
        if (options.drainIdleMs !== undefined) {
          // Re-arm the drain window on every chunk: a chunk is the replay still
          // arriving, silence is the replay finished.
          clearIdle();
          idleTimer = setTimeout(() => {
            abort();
          }, options.drainIdleMs);
        }
      }
    } catch (error) {
      // An aborted read is how a bounded replay ends, not a failure.
      if (!controller.signal.aborted) throw error;
    } finally {
      clearIdle();
      options.signal?.removeEventListener('abort', abort);
    }

    const terminated = events.length > 0 && isTerminator(events[events.length - 1].payload.type);
    return { runId: durableRunId, events, terminated };
  }

  /**
   * The warm reattach: the rest of the run, followed to its terminator.
   *
   * This is the replay-**then-tail** read from the cursor the runtime applied: a
   * stream that dropped on a live run keeps receiving the answer instead of
   * freezing at the committed prefix, so there is no `drainIdleMs` here. The
   * cursor and the `metadata.anywear.seq` dedupe make the replay idempotent, and
   * the keepalive comment is ignored while the tail is quiet.
   */
  async warmReattach(durableRunId?: string): Promise<JournalStream> {
    const runId = durableRunId ?? this.#config.getDurableRunId();
    if (runId === null) throw new Error('There is no durable run to reattach to');
    return this.readJournalStream(runId, this.appliedSeq);
  }

  /**
   * The conversation-wide history read: every committed run of one thread,
   * page by page until `next_cursor` is null, deduplicated by
   * `(run_id, message.id)` across pages. The caller drops the active durable
   * run and hydrates the rest; this method never filters and never moves the
   * warm journal cursor.
   */
  async readThreadHistory(
    threadId: string,
    options: { readonly signal?: AbortSignal; readonly adopt?: boolean } = {},
  ): Promise<ThreadHistoryPage> {
    // #528: a page cursor is bound to the transcript revision. A stale cursor
    // is `409 revision_conflict` carrying the current revision; the read
    // restarts from a clean first page and adopts that revision once.
    let revisionHint: string | null = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const all: ThreadHistoryEntry[] = [];
      let after: string | null = null;
      let transcriptRevision: string | null = revisionHint;
      let operations: ThreadHistoryOperations | null = null;
      let restart = false;
      for (;;) {
        const response = await this.#fetch(this.#url(historyPath(threadId, after)), {
          headers: { Accept: 'application/json' },
          signal: options.signal,
        });
        if (!response.ok) {
          let code: string | null;
          let conflictRevision: string | null = null;
          try {
            const body: unknown = await response.clone().json();
            code = isRecord(body) && typeof body.error === 'string' ? body.error : null;
            if (isRecord(body) && body.transcript_revision !== undefined) {
              conflictRevision = String(body.transcript_revision);
            }
          } catch {
            code = null;
          }
          if (response.status === 409 && code === 'revision_conflict' && after !== null && attempt < 2) {
            // Restart from an empty page at the revision the server named.
            revisionHint = conflictRevision;
            restart = true;
            break;
          }
          throw new HistoryReadError(response.status, code, conflictRevision);
        }
        const page = parseThreadHistoryPage(await response.json(), threadId);
        all.push(...page.entries);
        if (page.transcriptRevision !== null) transcriptRevision = page.transcriptRevision;
        if (page.operations !== null) operations = page.operations;
        if (page.nextCursor === null) break;
        if (page.nextCursor === after) throw new Error('The conversation history cursor did not advance');
        after = page.nextCursor;
      }
      if (restart) continue;
      const entries = dedupeThreadHistoryEntries(all);
      // A gate-owning rebuild passes `adopt: false`: it commits the page's
      // revision and operations only at its own token-checked commit point
      // (`adoptHistoryState`), so a superseded read cannot overwrite newer state.
      if (options.adopt !== false) {
        this.#transcriptRevision = transcriptRevision;
        this.#operations = operations;
      }
      return {
        threadId,
        entries,
        nextCursor: null,
        transcriptRevision,
        operations,
      };
    }
    throw new Error('The conversation history revision did not settle');
  }

  /** The approvals reconciliation read. */
  async readApprovals(options: { strict?: boolean } = {}): Promise<readonly PendingApproval[]> {
    const response = await this.#fetch(this.#url(APPROVALS_PATH), {
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) {
      if (options.strict) throw new Error(`The approvals read failed with status ${response.status}`);
      return [];
    }
    const body: unknown = await response.json();
    const approvals = parseApprovalsPage(body);
    if (options.strict && (!isRecord(body) || !Array.isArray(body.approvals) || approvals.length !== body.approvals.length)) {
      throw new Error('The approvals read returned an incomplete page');
    }
    return approvals;
  }

  /**
   * The cold rebuild a fresh mount or a reload performs.
   *
   * It replays the journal's committed page from `after_seq=0` in its **SSE**
   * form and adds the approvals read, deduplicating both against whatever the
   * caller already applied, so a rebuild after a warm read cannot double a
   * transcript. It reads past parks to include resumed attempts, but bounds the
   * wait with `drainIdleMs` so a mount can paint a still-running reply. It reads
   * the JSON page for `status`/`terminal` only if the journal contains no protocol
   * terminator, as when the sweeper expired the run (§8). A run with no
   * readable journal reports `reachable: false` rather than throwing: a rebuild
   * is a repair, and a repair that cannot read must not take the surface down
   * with it.
   */
  async coldRebuild(
    durableRunId?: string,
    alreadyApplied: readonly JournalEvent[] = [],
  ): Promise<ColdRebuild> {
    const runId = durableRunId ?? this.#config.getDurableRunId();
    if (runId === null) {
      return {
        runId: '',
        status: 'unknown',
        terminal: false,
        lastSeq: 0,
        events: [],
        approvals: [],
        messages: [],
        interrupts: [],
        replacement: UNKNOWN_REPLACEMENT_DESCRIPTOR,
        reachable: false,
      };
    }
    let stream: JournalStream;
    try {
      stream = await this.readJournalStream(runId, 0, {
        drainIdleMs: DEFAULT_DRAIN_IDLE_MS,
        continuePastInterrupts: true,
        ignoreAppliedCursor: true,
      });
    } catch (error) {
      const stale = staleOfThrown(error);
      return {
        runId,
        status: 'unknown',
        terminal: false,
        lastSeq: 0,
        events: [...alreadyApplied],
        approvals: [],
        messages: [],
        interrupts: [],
        replacement: UNKNOWN_REPLACEMENT_DESCRIPTOR,
        reachable: false,
        ...(stale === undefined ? {} : { stale }),
      };
    }
    const events = mergeJournal(alreadyApplied, stream.events);
    const approvals = await this.readApprovals();
    const replayed = events.length === 0 ? null : events[events.length - 1].seq;

    // The run row is the authoritative status (D22): a park, a running reply
    // and a settled run are told apart by the server, never inferred from the
    // presence of a terminator or from the local resume attempt.
    let status: string;
    let terminal: boolean;
    let replacement: ReplacementDescriptor = UNKNOWN_REPLACEMENT_DESCRIPTOR;
    try {
      const state = await this.readTerminalState(runId, replayed ?? 0);
      status = state.status;
      terminal = state.terminal;
      replacement = state.replacement;
    } catch (error) {
      const stale = staleOfThrown(error);
      if (stale !== undefined) {
        return {
          runId,
          status: 'unknown',
          terminal: false,
          lastSeq: replayed ?? 0,
          events,
          approvals,
          messages: [],
          interrupts: [],
          replacement: UNKNOWN_REPLACEMENT_DESCRIPTOR,
          reachable: false,
          stale,
        };
      }
      status = 'unknown';
      terminal = false;
    }
    const lastSeq = replayed === null ? 0 : replayed;
    return {
      runId,
      status,
      terminal,
      lastSeq,
      events,
      approvals,
      // Only a current park owns a snapshot. After a resume it would omit the new text.
      messages: isParkedPage(events) ? messagesInJournal(events) : foldJournalMessages(events),
      interrupts: interruptsInJournal(events),
      replacement,
      reachable: true,
    };
  }

  #url(path: string): string {
    return this.#config.baseUrl.replace(/\/$/, '') + path;
  }
}

/** The version this build announces, re-exported so a caller needs one import. */
export const ANNOUNCED_CLIENT_VERSION = CLIENT_VERSION;
