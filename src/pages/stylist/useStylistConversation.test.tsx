// @vitest-environment jsdom
//
// Tests against the REAL pinned `useExternalStoreRuntime` and
// `ExportedMessageRepository.fromBranchableArray`: no runtime mock and no fake
// repository. Only the HTTP boundary is scripted: a tiny in-memory Agent that
// speaks the #559 accepted-checkpoint contract (history snapshot, admissions
// with the owner-wide request key, ephemeral reply stream, Stop).

import { useMemo } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import {
  AssistantRuntimeProvider,
  BranchPickerPrimitive,
  ExportedMessageRepository,
  MessagePrimitive,
  ThreadPrimitive,
  useExternalStoreRuntime,
  useAuiState,
  type AssistantRuntime,
  type ExternalStoreAdapter,
  type ThreadMessageLike,
} from '@assistant-ui/react';

import {
  ChatMessagesClient,
  type ChatMessageView,
} from '../../lib/chat/chat-session-api';
import { AgentActionsClient } from '../../lib/chat/actions-api';
import { ChatImageService } from '../../lib/chat/image-service';
import { AllowServiceExecutor } from '../../lib/chat/service-allow';
import { useChatSessionStore } from '../../store/chatSessionStore';
import { useChatLayerStore } from '../../store/chatLayerStore';
import { useChatCapabilityStore } from '../../store/chatCapabilityStore';
import { requestKeyStorageKey } from '../../lib/chat/request-key-store';
import { SessionAssistantMessage, SessionThread } from '../../components/stylist/SessionThread';
import StylistTaskGroup from '../../components/stylist/StylistTaskCard';
import { StylistActionContext, type StylistActionContextValue } from '../../components/stylist/stylist-action-context';
import { StylistRunTruthContext } from '../../components/stylist/stylist-run-activity-context';
import { resetWidthPolicyForTests } from '../../mobile/widthPolicy';
import {
  useStylistConversation,
  type UseStylistConversationResult,
} from './useStylistConversation';
import { toBranchableItems } from '../../lib/chat/messages';

const THREAD = '11111111-1111-4111-8111-111111111111';

function deferred<T = void>() {
  let resolve!: (value?: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res as (value?: T) => void;
    reject = rej;
  });
  return { promise, resolve, reject };
}

type Deferred = ReturnType<typeof deferred<void>>;

function view(overrides: Partial<ChatMessageView> & Pick<ChatMessageView, 'message_id' | 'role'>): ChatMessageView {
  return {
    parent_id: null,
    status: 'complete',
    parts: [],
    version: 1,
    reply_id: null,
    created_at: '2026-12-22T11:00:00.000Z',
    terminal_at: null,
    error_code: null,
    ...overrides,
  };
}

function textView(id: string, role: 'user' | 'assistant', text: string, overrides: Partial<ChatMessageView> = {}): ChatMessageView {
  return view({ message_id: id, role, parts: [{ type: 'text', text }], ...overrides });
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

interface Receipt {
  conversation_id: string;
  turn_id: string;
  user_message_id: string;
  reply_id: string;
  assistant_message_id: string;
  duplicate: boolean;
}

interface StreamState {
  replyId: string;
  controller: ReadableStreamDefaultController<Uint8Array>;
  signal: AbortSignal | null;
  aborted: boolean;
  closed: boolean;
}

/** A tiny scripted Agent that speaks the accepted-checkpoint wire contract. */
class FakeServer {
  /** Conversation id used in history paths and response envelopes (a draft UUID works too). */
  conversationId = THREAD;
  messages: ChatMessageView[] = [];
  defaultHeadId: string | null = null;
  viewCheckpointId = 'cp-1';
  checkpointSeq = 1;
  calls: Array<{ path: string; method: string; body: unknown; key: string | null }> = [];
  stream: StreamState | null = null;
  streamRequests = 0;
  postGate: Deferred | null = null;
  /** Held after the server committed the admission but before the receipt is acknowledged. */
  postCommitGate: Deferred | null = null;
  stopGate: Deferred | null = null;
  stopError: { status: number; body: unknown } | null = null;
  postError: { status: number; body: unknown } | null = null;
  stopRequestedBeforeAbort: boolean | null = null;
  pageSize = 100;
  snapshotChangeAtCursor: string | null = null;
  snapshotReplacement: ChatMessageView[] | null = null;
  mismatchAtCursor: string | null = null;
  historyNotFound = false;
  historyGate: Deferred | null = null;
  /** Per-read gates consumed in order before the shared `historyGate`. */
  historyGates: Array<Deferred | null> = [];
  historyError: { status: number; body: unknown } | null = null;
  historyReads = 0;
  failAdmissions = 0;
  private sequence = 0;
  private receipts = new Map<string, { fingerprint: string; receipt: Receipt }>();

  next(prefix: string): string {
    this.sequence += 1;
    return `${prefix}-${this.sequence}`;
  }

  bump(): void {
    this.checkpointSeq += 1;
    this.viewCheckpointId = `cp-${this.checkpointSeq}`;
  }

  message(id: string): ChatMessageView | undefined {
    return this.messages.find((entry) => entry.message_id === id);
  }

  messageByReply(replyId: string): ChatMessageView | undefined {
    return this.messages.find((entry) => entry.reply_id === replyId);
  }

  setMessage(next: ChatMessageView): void {
    this.messages = this.messages.map((entry) => (entry.message_id === next.message_id ? next : entry));
  }

  enqueue(event: string, data: unknown): void {
    if (this.stream === null || this.stream.closed) throw new Error('no open reply stream');
    this.stream.controller.enqueue(new TextEncoder().encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
  }

  delta(replyId: string, text: string): void {
    this.enqueue('delta', { reply_id: replyId, text });
  }

  tool(
    replyId: string,
    phase: 'start' | 'end',
    name: string,
    toolCallId = 'call-1',
    ok: boolean | null = null,
    extra: Record<string, unknown> = {},
  ): void {
    this.enqueue('tool', { reply_id: replyId, phase, tool_call_id: toolCallId, name, ok, ...extra });
  }

  taskActivity(replyId: string, data: Record<string, unknown>): void {
    this.enqueue('task_activity', { reply_id: replyId, ...data });
  }

  status(replyId: string, status: string, terminal: boolean): void {
    this.enqueue('status', { reply_id: replyId, status, terminal });
  }

  /** Commit the reply terminal state, bump the accepted pointer, then send `done`. */
  completeReply(
    status: 'complete' | 'failed' = 'complete',
    errorCode: string | null = null,
    acceptedText?: string,
  ): void {
    if (this.stream === null) throw new Error('no reply stream');
    const replyId = this.stream.replyId;
    const target = this.messageByReply(replyId);
    if (target === undefined) throw new Error('no reply message');
    this.setMessage({
      ...target,
      status,
      error_code: errorCode,
      terminal_at: '2026-12-22T11:00:05.000Z',
      version: target.version + 1,
      ...(acceptedText === undefined
        ? {}
        : { parts: [{ type: 'text' as const, text: acceptedText }] }),
    });
    this.bump();
    this.enqueue('done', {
      reply_id: replyId,
      conversation_id: this.conversationId,
      status,
      terminal: true,
      view_checkpoint_id: this.viewCheckpointId,
    });
    this.stream.closed = true;
    this.stream.controller.close();
  }

  fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    const path = url.pathname;
    const method = init?.method ?? 'GET';
    const headers = new Headers(init?.headers);
    const rawBody = typeof init?.body === 'string' && init.body !== '' ? init.body : null;
    const body = rawBody === null ? null : JSON.parse(rawBody) as Record<string, unknown>;
    this.calls.push({ path, method, body, key: headers.get('Idempotency-Key') });

    if (method === 'GET' && path === `/chat/threads/${this.conversationId}/history`) {
      this.historyReads += 1;
      if (this.historyNotFound) return json({ error: 'not_found' }, 404);
      if (this.historyError !== null) return json(this.historyError.body, this.historyError.status);
      const readGate = this.historyGates.length > 0
        ? this.historyGates.shift() ?? null
        : this.historyGate;
      if (readGate !== null) await readGate.promise;
      const cursor = url.searchParams.get('cursor');
      if (cursor !== null && cursor === this.snapshotChangeAtCursor) {
        this.snapshotChangeAtCursor = null;
        if (this.snapshotReplacement !== null) {
          this.messages = this.snapshotReplacement;
          this.defaultHeadId = this.messages.at(-1)?.message_id ?? null;
        }
        this.bump();
        return json({ error: 'snapshot_changed' }, 409);
      }
      if (cursor !== null && cursor === this.mismatchAtCursor) {
        this.mismatchAtCursor = null;
        this.bump();
      }
      const start = cursor === null ? 0 : Number(cursor.slice('page:'.length));
      const slice = this.messages.slice(start, start + this.pageSize);
      const end = start + slice.length;
      return json({
        conversation_id: this.conversationId,
        view_checkpoint_id: this.viewCheckpointId,
        default_head_id: this.defaultHeadId,
        messages: slice,
        next_cursor: end < this.messages.length ? `page:${end}` : null,
      });
    }

    const admissionMatch = /^\/chat\/threads\/[^/]+\/messages(?:\/([^/]+)\/(edit|reload))?$/.exec(path);
    if (method === 'POST' && admissionMatch !== null) {
      const targetId = admissionMatch[1] === undefined ? null : decodeURIComponent(admissionMatch[1]);
      const kind = admissionMatch[2] ?? 'send';
      const key = headers.get('Idempotency-Key');
      if (key === null) return json({ error: 'idempotency_key_required' }, 400);
      const fingerprint = JSON.stringify({ path, body });
      const existing = this.receipts.get(key);
      if (existing !== undefined) {
        if (existing.fingerprint !== fingerprint) return json({ error: 'idempotency_conflict' }, 409);
        if (this.failAdmissions > 0) {
          this.failAdmissions -= 1;
          throw new TypeError('network down');
        }
        if (this.postCommitGate !== null) await this.postCommitGate.promise;
        return json({ ...existing.receipt, duplicate: true }, 200);
      }
      if (this.postGate !== null) await this.postGate.promise;
      if (this.postError !== null) return json(this.postError.body, this.postError.status);

      let parentId: string | null = null;
      if (kind === 'send') {
        parentId = (body?.parent_id ?? null) as string | null;
        if (parentId !== null) {
          const parent = this.message(parentId);
          if (parent === undefined) return json({ error: 'not_found' }, 404);
          if (parent.role !== 'assistant' || parent.status !== 'complete') {
            return json({ error: 'invalid_parent' }, 422);
          }
        }
      } else if (targetId !== null) {
        const target = this.message(targetId);
        if (target === undefined) return json({ error: 'not_found' }, 404);
        if (target.role !== 'user') {
          return json({ error: kind === 'reload' ? 'invalid_reload_target' : 'invalid_edit_target' }, 422);
        }
        parentId = kind === 'edit' ? target.parent_id : target.message_id;
      }

      const userId = kind === 'send' || kind === 'edit' ? this.next('user') : targetId ?? this.next('user');
      const assistantId = this.next('assistant');
      // The Agent contract mints a distinct reply id: message correlation must
      // use `assistant_message_id`, while SSE/Stop address the `reply_id`.
      const replyId = this.next('reply');
      const receipt: Receipt = {
        conversation_id: this.conversationId,
        turn_id: this.next('turn'),
        user_message_id: userId,
        reply_id: replyId,
        assistant_message_id: assistantId,
        duplicate: false,
      };
      const parts = (body?.parts ?? []) as ChatMessageView['parts'];
      const nextMessages = [...this.messages];
      if (kind === 'send') {
        nextMessages.push(view({ message_id: userId, role: 'user', parts, parent_id: parentId }));
      } else if (kind === 'edit') {
        nextMessages.push(view({ message_id: userId, role: 'user', parts, parent_id: parentId }));
      }
      nextMessages.push(view({
        message_id: assistantId,
        role: 'assistant',
        parent_id: userId,
        status: 'pending',
        reply_id: replyId,
        version: 1,
      }));
      this.messages = nextMessages;
      this.defaultHeadId = assistantId;
      this.bump();
      this.receipts.set(key, { fingerprint, receipt });
      if (this.failAdmissions > 0) {
        this.failAdmissions -= 1;
        throw new TypeError('network down');
      }
      if (this.postCommitGate !== null) await this.postCommitGate.promise;
      return json(receipt, 201);
    }

    const replyMatch = /^\/chat\/replies\/([^/]+)\/(stop|stream)$/.exec(path);
    if (method === 'POST' && replyMatch !== null && replyMatch[2] === 'stop') {
      this.stopRequestedBeforeAbort = this.stream === null ? null : !this.stream.aborted;
      if (this.stopGate !== null) await this.stopGate.promise;
      if (this.stopError !== null) return json(this.stopError.body, this.stopError.status);
      const replyId = decodeURIComponent(replyMatch[1]!);
      const target = this.messageByReply(replyId);
      if (target === undefined) return json({ error: 'not_found' }, 404);
      const cancelled: ChatMessageView = {
        ...target,
        status: 'cancelled',
        error_code: 'stopped',
        terminal_at: '2026-12-22T11:00:05.000Z',
        version: target.version + 1,
      };
      this.setMessage(cancelled);
      this.bump();
      return json({
        reply_id: replyId,
        conversation_id: this.conversationId,
        status: 'cancelled',
        terminal: true,
        cancelled: true,
        message: cancelled,
      });
    }
    if (method === 'GET' && replyMatch !== null && replyMatch[2] === 'stream') {
      const replyId = decodeURIComponent(replyMatch[1]!);
      const target = this.messageByReply(replyId);
      if (target === undefined) return json({ error: 'not_found' }, 404);
      let controller!: ReadableStreamDefaultController<Uint8Array>;
      const stream = new ReadableStream<Uint8Array>({
        start(next) { controller = next; },
      });
      const state: StreamState = {
        replyId,
        controller,
        signal: init?.signal ?? null,
        aborted: false,
        closed: false,
      };
      this.stream = state;
      this.streamRequests += 1;
      if (init?.signal) {
        const signal = init.signal;
        if (signal.aborted) state.aborted = true;
        else {
          signal.addEventListener('abort', () => {
            if (this.stream === state) state.aborted = true;
          }, { once: true });
        }
      }
      controller.enqueue(new TextEncoder().encode(
        `event: snapshot\ndata: ${JSON.stringify({ reply_id: replyId, conversation_id: this.conversationId, message: target })}\n\n`,
      ));
      return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }
    return json({ error: 'not_found' }, 404);
  };
}

function clientsFor(server: FakeServer) {
  const config = {
    baseUrl: 'http://agent.test',
    clientVersion: 28,
    getAuthToken: async () => 'token',
    fetch: server.fetch,
  };
  return {
    messages: new ChatMessagesClient(config),
    actions: new AgentActionsClient(config),
    images: new ChatImageService(config),
    serviceAllow: new AllowServiceExecutor(),
  };
}

function BranchMessage() {
  const role = useAuiState((state) => state.message.role);
  return (
    <MessagePrimitive.Root data-gate-role={role}>
      {role === 'assistant' ? (
        <BranchPickerPrimitive.Root>
          <BranchPickerPrimitive.Previous data-gate="prev">Prev</BranchPickerPrimitive.Previous>
          <BranchPickerPrimitive.Next data-gate="next">Next</BranchPickerPrimitive.Next>
        </BranchPickerPrimitive.Root>
      ) : null}
    </MessagePrimitive.Root>
  );
}

interface HarnessProps {
  readonly server: FakeServer;
  readonly onResult: (result: UseStylistConversationResult) => void;
  readonly onMissingThread?: () => void;
}

function Harness({ server, onResult, onMissingThread }: HarnessProps) {
  const clients = useMemo(() => clientsFor(server), [server]);
  const conversation = useStylistConversation({
    threadId: THREAD,
    isDraft: false,
    clients,
    imageInputAvailable: false,
    attachmentAdapter: null,
    suggestions: [],
    ...(onMissingThread === undefined ? {} : { onMissingThread }),
  });
  onResult(conversation);
  return (
    <AssistantRuntimeProvider runtime={conversation.runtime}>
      <ThreadPrimitive.Root>
        <ThreadPrimitive.Viewport>
          <ThreadPrimitive.Messages>{() => <BranchMessage />}</ThreadPrimitive.Messages>
        </ThreadPrimitive.Viewport>
      </ThreadPrimitive.Root>
    </AssistantRuntimeProvider>
  );
}

function DraftHarness({
  server,
  threadId,
  onResult,
  onAdmitted,
  isDraft = true,
}: HarnessProps & { readonly threadId: string; readonly onAdmitted: () => void; readonly isDraft?: boolean }) {
  const clients = useMemo(() => clientsFor(server), [server]);
  const conversation = useStylistConversation({
    threadId,
    isDraft,
    clients,
    imageInputAvailable: false,
    attachmentAdapter: null,
    suggestions: [],
    onAdmitted,
  });
  onResult(conversation);
  return (
    <AssistantRuntimeProvider runtime={conversation.runtime}>
      <ThreadPrimitive.Root>
        <ThreadPrimitive.Viewport>
          <ThreadPrimitive.Messages>{() => <BranchMessage />}</ThreadPrimitive.Messages>
        </ThreadPrimitive.Viewport>
      </ThreadPrimitive.Root>
    </AssistantRuntimeProvider>
  );
}

function boot(server: FakeServer, onMissingThread?: () => void) {
  let latest: UseStylistConversationResult | null = null;
  const rendered = render(
    <Harness
      server={server}
      onResult={(result) => { latest = result; }}
      {...(onMissingThread === undefined ? {} : { onMissingThread })}
    />,
  );
  const conversation = (): UseStylistConversationResult => {
    if (latest === null) throw new Error('the conversation hook did not render');
    return latest;
  };
  return { rendered, conversation };
}

function initialState(): FakeServer {
  const server = new FakeServer();
  server.messages = [
    textView('u1', 'user', 'Initial question'),
    textView('a1', 'assistant', 'First answer', { parent_id: 'u1', reply_id: 'r1', version: 2 }),
    textView('a2', 'assistant', 'Second answer', { parent_id: 'u1', reply_id: 'r2', version: 2 }),
  ];
  server.defaultHeadId = 'a2';
  return server;
}

const ASSISTANT_ROOT_SELECTOR = '[data-slot="aui_assistant-message-root"]';

interface ThreadActions {
  readonly allow: ReturnType<typeof vi.fn>;
  readonly deny: ReturnType<typeof vi.fn>;
  readonly reportUnknown: ReturnType<typeof vi.fn>;
  readonly recordSubmitted: ReturnType<typeof vi.fn>;
}

interface RealThreadHarnessProps {
  readonly server: FakeServer;
  readonly threadId: string;
  readonly isDraft: boolean;
  readonly actions: ThreadActions;
  readonly serviceExecute: ReturnType<typeof vi.fn>;
  readonly onResult: (result: UseStylistConversationResult) => void;
  readonly onAdmitted?: () => void;
  readonly onMissingThread?: () => void;
}

/**
 * The real #580 product path: the production SessionThread (with its assistant
 * message root, working indicator and action bar) over the real
 * useStylistConversation hook and the real pinned useExternalStoreRuntime.
 */
function RealThreadHarness({
  server,
  threadId,
  isDraft,
  actions,
  serviceExecute,
  onResult,
  onAdmitted,
  onMissingThread,
}: RealThreadHarnessProps) {
  const clients = useMemo(() => clientsFor(server), [server]);
  const conversation = useStylistConversation({
    threadId,
    isDraft,
    clients,
    imageInputAvailable: false,
    attachmentAdapter: null,
    suggestions: [],
    ...(onAdmitted === undefined ? {} : { onAdmitted }),
    ...(onMissingThread === undefined ? {} : { onMissingThread }),
  });
  onResult(conversation);
  const actionContext = useMemo<StylistActionContextValue>(() => ({
    conversationId: threadId,
    actions: actions as unknown as AgentActionsClient,
    serviceAllow: { execute: serviceExecute } as unknown as AllowServiceExecutor,
    refreshHistory: conversation.refreshHistory,
    actionableMessageIds: conversation.actionableMessageIds,
  }), [
    actions,
    conversation.actionableMessageIds,
    conversation.refreshHistory,
    serviceExecute,
    threadId,
  ]);
  return (
    <AssistantRuntimeProvider runtime={conversation.runtime}>
      <StylistActionContext.Provider value={actionContext}>
        <StylistRunTruthContext.Provider value="live">
          <SessionThread
            autoFocus={false}
            components={{
              AssistantMessage: SessionAssistantMessage,
              TaskGroup: StylistTaskGroup,
            }}
          />
        </StylistRunTruthContext.Provider>
      </StylistActionContext.Provider>
    </AssistantRuntimeProvider>
  );
}

interface BootThreadOptions {
  readonly isDraft?: boolean;
  readonly threadId?: string;
  readonly onAdmitted?: () => void;
  readonly onMissingThread?: () => void;
}

function bootThread(server: FakeServer, options: BootThreadOptions = {}) {
  const threadId = options.threadId ?? THREAD;
  const actions: ThreadActions = {
    allow: vi.fn(),
    deny: vi.fn(),
    reportUnknown: vi.fn(),
    recordSubmitted: vi.fn(),
  };
  const serviceExecute = vi.fn();
  let latest: UseStylistConversationResult | null = null;
  const rendered = render(
    <RealThreadHarness
      server={server}
      threadId={threadId}
      isDraft={options.isDraft ?? false}
      actions={actions}
      serviceExecute={serviceExecute}
      onResult={(result) => { latest = result; }}
      {...(options.onAdmitted === undefined ? {} : { onAdmitted: options.onAdmitted })}
      {...(options.onMissingThread === undefined ? {} : { onMissingThread: options.onMissingThread })}
    />,
  );
  const conversation = (): UseStylistConversationResult => {
    if (latest === null) throw new Error('the conversation hook did not render');
    return latest;
  };
  return {
    rendered,
    conversation,
    actions,
    serviceExecute,
    container: rendered.container,
    threadId,
  };
}

function assistantRoots(container: ParentNode): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(ASSISTANT_ROOT_SELECTOR));
}

/** The one assistant root that is not part of the pre-send conversation. */
function newAssistantRoot(
  container: ParentNode,
  initialRoots: ReadonlySet<Element>,
): HTMLElement | undefined {
  return assistantRoots(container).find((root) => !initialRoots.has(root));
}

function optimisticUserIdOf(conversation: UseStylistConversationResult): string | undefined {
  return conversation.runtime.thread.getState().messages
    .find((message) => message.id.startsWith('optimistic:'))?.id;
}

function expectedAssistantViewId(requestKey: string): string {
  return `optimistic-assistant:${requestKey}`;
}

function latestTurn(server: FakeServer): { user: ChatMessageView; assistant: ChatMessageView } {
  const assistant = server.messages.at(-1);
  const user = server.messages.at(-2);
  if (assistant === undefined || user === undefined) throw new Error('the accepted turn is missing');
  return { user, assistant };
}

async function sendComposerMessage(
  getConversation: () => UseStylistConversationResult,
  text: string,
): Promise<void> {
  getConversation().runtime.thread.composer.setText(text);
  await act(async () => {
    getConversation().runtime.thread.composer.send();
    await Promise.resolve();
  });
}

function postRequestKey(server: FakeServer): string {
  const call = server.calls.find((entry) => entry.method === 'POST'
    && entry.path === `/chat/threads/${server.conversationId}/messages`
    && entry.key !== null);
  if (call?.key === null || call?.key === undefined) throw new Error('the admission POST key was not observed');
  return call.key;
}

interface AssistantRootTracker {
  readonly added: string[];
  readonly removed: string[];
  flush: () => void;
  disconnect: () => void;
}

/** Observes assistant-root DOM insertions/removals, not just the latest id. */
function trackAssistantRoots(container: Element): AssistantRootTracker {
  const added: string[] = [];
  const removed: string[] = [];
  const rootsIn = (node: Node): HTMLElement[] => {
    if (!(node instanceof Element)) return [];
    const found: HTMLElement[] = [];
    if (node.matches(ASSISTANT_ROOT_SELECTOR)) found.push(node as HTMLElement);
    for (const root of node.querySelectorAll<HTMLElement>(ASSISTANT_ROOT_SELECTOR)) found.push(root);
    return found;
  };
  const process = (records: readonly MutationRecord[]): void => {
    for (const record of records) {
      for (const node of record.addedNodes) {
        for (const root of rootsIn(node)) added.push(root.getAttribute('data-message-id') ?? '');
      }
      for (const node of record.removedNodes) {
        for (const root of rootsIn(node)) removed.push(root.getAttribute('data-message-id') ?? '');
      }
    }
  };
  const observer = new MutationObserver(process);
  observer.observe(container, { childList: true, subtree: true });
  return {
    added,
    removed,
    flush: () => process(observer.takeRecords()),
    disconnect: () => observer.disconnect(),
  };
}

function installMatchMedia(): void {
  if (typeof window.matchMedia === 'function') return;
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: (query: string): MediaQueryList => ({
      matches: true,
      media: query,
      onchange: null,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
      addListener: () => undefined,
      removeListener: () => undefined,
      dispatchEvent: () => false,
    }) as unknown as MediaQueryList,
  });
}

beforeEach(() => {
  installMatchMedia();
  resetWidthPolicyForTests();
  localStorage.clear();
  useChatCapabilityStore.setState({ taskActivityEnabled: false });
  useChatSessionStore.getState().resetInMemory();
  useChatSessionStore.getState().activateSubject('anywear-chat:v5:issuer:subject');
});

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
  localStorage.clear();
});

describe('#559 conversation host over the real pinned runtime', () => {
  it('reloads from page 1 when 409 snapshot_changed discards the mixed pages', async () => {
    const server = new FakeServer();
    server.pageSize = 2;
    server.messages = [
      textView('u1', 'user', 'Hello'),
      textView('a1', 'assistant', 'Old snapshot answer', { parent_id: 'u1', reply_id: 'r1' }),
      textView('u2', 'user', 'More', { parent_id: 'a1' }),
      textView('a2', 'assistant', 'Old tail', { parent_id: 'u2', reply_id: 'r2' }),
    ];
    server.defaultHeadId = 'a2';
    server.snapshotChangeAtCursor = 'page:2';
    server.snapshotReplacement = [
      textView('u1', 'user', 'Hello'),
      textView('a1', 'assistant', 'New accepted snapshot', { parent_id: 'u1', reply_id: 'r1' }),
    ];
    const { conversation } = boot(server);
    await waitFor(() => expect(conversation().loaded).toBe(true));
    await waitFor(() => expect(conversation().runtime.thread.getState().messages.map((entry) => entry.id))
      .toEqual(['u1', 'a1']));
    const state = conversation().runtime.thread.getState().messages;
    expect(JSON.stringify(state)).toContain('New accepted snapshot');
    expect(JSON.stringify(state)).not.toContain('Old snapshot answer');
    expect(JSON.stringify(state)).not.toContain('Old tail');
    const historyCalls = server.calls.filter((call) => call.method === 'GET' && call.path.endsWith('/history'));
    expect(historyCalls.length).toBeGreaterThanOrEqual(3);
  });

  it('never stitches a page whose view_checkpoint_id differs, even without a 409', async () => {
    const server = new FakeServer();
    server.pageSize = 2;
    server.messages = [
      textView('u1', 'user', 'Hello'),
      textView('a1', 'assistant', 'First page', { parent_id: 'u1', reply_id: 'r1' }),
      textView('u2', 'user', 'Second page', { parent_id: 'a1' }),
      textView('a2', 'assistant', 'Second page answer', { parent_id: 'u2', reply_id: 'r2' }),
    ];
    server.defaultHeadId = 'a2';
    server.mismatchAtCursor = 'page:2';
    const { conversation } = boot(server);
    await waitFor(() => expect(conversation().loaded).toBe(true));
    await waitFor(() => expect(conversation().runtime.thread.getState().messages.map((entry) => entry.id))
      .toEqual(['u1', 'a1', 'u2', 'a2']));
    // Two page-1 reads happened: the first attempted snapshot was discarded.
    const firstPageReads = server.calls.filter((call) => call.method === 'GET'
      && call.path.endsWith('/history') && !call.path.includes('undefined'));
    expect(firstPageReads.length).toBeGreaterThanOrEqual(4);
  });

  it('renders the ephemeral delta/tool overlay, reloads accepted history on reconnect, and completes only on done', async () => {
    const server = new FakeServer();
    server.messages = [
      textView('u1', 'user', 'Hello'),
      textView('a1', 'assistant', 'Committed', { parent_id: 'u1', status: 'running', reply_id: 'r1', version: 1 }),
    ];
    server.defaultHeadId = 'a1';
    const { conversation } = boot(server);
    await waitFor(() => expect(conversation().loaded).toBe(true));
    await waitFor(() => expect(server.stream).not.toBeNull());
    expect(conversation().isRunning).toBe(true);
    expect(conversation().runtime.thread.getState().messages.map((entry) => entry.id)).toEqual(['u1', 'a1']);

    act(() => {
      server.delta('r1', ' streaming');
      server.tool('r1', 'start', 'query_wardrobe');
    });
    await waitFor(() => {
      const content = conversation().runtime.thread.getState().messages.at(-1)?.content ?? [];
      expect(content.some((part) => part.type === 'text' && part.text.includes('streaming'))).toBe(true);
      expect(content.some((part) => part.type === 'tool-call' && part.toolName === 'query_wardrobe')).toBe(true);
    });
    expect(conversation().runtime.thread.getState().messages.at(-1)?.status).toEqual({ type: 'running' });

    // Reconnect re-reads the accepted snapshot and drops every ephemeral bit.
    const streamsBefore = server.streamRequests;
    act(() => { conversation().reconnect(); });
    await waitFor(() => expect(server.streamRequests).toBeGreaterThan(streamsBefore));
    await waitFor(() => {
      const content = conversation().runtime.thread.getState().messages.at(-1)?.content ?? [];
      expect(content).toEqual([{ type: 'text', text: 'Committed' }]);
    });

    // A status event is a committed reply-control change; the accepted terminal
    // content is only painted after the post-`done` history re-read.
    const readsBeforeDone = server.calls.filter((call) => call.method === 'GET' && call.path.endsWith('/history')).length;
    act(() => { server.completeReply('complete'); });
    await waitFor(() => expect(conversation().isRunning).toBe(false));
    await waitFor(() => expect(server.calls.filter((call) => call.method === 'GET'
      && call.path.endsWith('/history')).length).toBeGreaterThan(readsBeforeDone));
    expect(conversation().runtime.thread.getState().messages.at(-1)?.status).toEqual({ type: 'complete', reason: 'stop' });
    expect(conversation().runtime.thread.getState().messages.at(-1)?.content)
      .toEqual([{ type: 'text', text: 'Committed' }]);
  });

  it('keeps ephemeral text/tool arrival order and task start title/description before accepted settlement', async () => {
    const server = new FakeServer();
    server.messages = [
      textView('u1', 'user', 'Hello'),
      view({
        message_id: 'a1',
        role: 'assistant',
        parent_id: 'u1',
        status: 'running',
        reply_id: 'r1',
        version: 1,
        parts: [],
      }),
    ];
    server.defaultHeadId = 'a1';
    const { conversation } = boot(server);
    await waitFor(() => expect(server.stream).not.toBeNull());
    const content = () => conversation().runtime.thread.getState().messages.at(-1)?.content as readonly Record<string, unknown>[] | undefined;

    act(() => {
      server.delta('r1', 'Before tool.');
      server.tool('r1', 'start', 'task', 'call-task', null, {
        subagent_type: 'wardrobe_scout',
        description: 'Find wardrobe facts',
      });
    });
    await waitFor(() => expect(content()?.map((part) => part.type)).toEqual(['text', 'tool-call']));
    expect(content()?.[0]).toEqual({ type: 'text', text: 'Before tool.' });
    expect(content()?.[1]).toMatchObject({
      type: 'tool-call',
      toolName: 'task',
      toolCallId: 'call-task',
      args: {
        title: 'Find wardrobe facts',
        task_id: 'call-task',
        subagent_type: 'wardrobe_scout',
      },
    });

    act(() => {
      server.delta('r1', ' After tool.');
      server.tool('r1', 'start', 'query_wardrobe', 'call-weather', null);
    });
    await waitFor(() => expect(content()?.map((part) => part.type))
      .toEqual(['text', 'tool-call', 'text', 'tool-call']));
    expect(content()?.[2]).toEqual({ type: 'text', text: ' After tool.' });
    expect(content()?.[3]).toMatchObject({ type: 'tool-call', toolName: 'query_wardrobe' });

    const target = server.messages.at(-1);
    if (target === undefined) throw new Error('the running reply was not found');
    server.setMessage({
      ...target,
      parts: [
        { type: 'text', text: 'Before tool. After tool.' },
        {
          type: 'task_card',
          task_id: 'call-task',
          title: 'Find wardrobe facts',
          subagent_type: 'wardrobe_scout',
          state: 'done',
          children: [{ role: 'assistant', text: 'Two coats.', state: 'done' }],
        },
      ],
    });
    act(() => { server.completeReply(); });
    await waitFor(() => expect(conversation().isRunning).toBe(false));
    await waitFor(() => expect(content()?.map((part) => part.type)).toEqual(['text', 'tool-call']));
    expect(content()?.[1]).toMatchObject({
      type: 'tool-call',
      toolName: 'task',
      args: {
        title: 'Find wardrobe facts',
        task_id: 'call-task',
        subagent_type: 'wardrobe_scout',
      },
    });
  });

  it('consumes live O7 task_activity only with capability, dedupes/orders it, and replaces it with the accepted artifact', async () => {
    useChatCapabilityStore.setState({ taskActivityEnabled: true });
    const first = '00000000-0000-4000-8000-000000000001';
    const second = '00000000-0000-4000-8000-000000000002';
    const server = new FakeServer();
    server.messages = [
      textView('u1', 'user', 'What should I wear?'),
      textView('a1', 'assistant', '', { parent_id: 'u1', reply_id: 'r1', status: 'running' }),
    ];
    server.defaultHeadId = 'a1';
    const { conversation } = boot(server);
    await waitFor(() => expect(conversation().isRunning).toBe(true));
    const content = () => conversation().runtime.thread.getState().messages.at(-1)?.content as
      | readonly Record<string, unknown>[]
      | undefined;
    act(() => {
      server.tool('r1', 'start', 'task', 'call-task', null, {
        subagent_type: 'wardrobe_scout', description: 'Find wardrobe facts',
      });
      server.taskActivity('r1', {
        task_id: 'call-task', activity_id: first, tool_name: 'query_wardrobe', state: 'running', order: 1,
      });
      server.taskActivity('r1', {
        task_id: 'call-task', activity_id: second, tool_name: 'get_weather', state: 'running', order: 2,
      });
    });
    await waitFor(() => expect(content()?.map((part) => part.type)).toEqual(['tool-call']));
    expect(content()?.[0]).toMatchObject({
      toolName: 'task',
      args: {
        title: 'Find wardrobe facts',
        tool_activity: {
          version: 1,
          entries: [
            { activity_id: first, tool_name: 'query_wardrobe', state: 'running' },
            { activity_id: second, tool_name: 'get_weather', state: 'running' },
          ],
          truncated: false,
        },
      },
    });
    act(() => {
      server.taskActivity('r1', {
        task_id: 'call-task', activity_id: first, tool_name: 'query_wardrobe', state: 'done', order: 1,
      });
      server.taskActivity('r1', {
        task_id: 'call-task', activity_id: second, tool_name: 'get_weather', state: 'failed', order: 2,
      });
      // A late duplicate running event cannot regress a terminal row.
      server.taskActivity('r1', {
        task_id: 'call-task', activity_id: first, tool_name: 'query_wardrobe', state: 'running', order: 1,
      });
    });
    await waitFor(() => expect(content()?.[0]).toMatchObject({
      args: {
        tool_activity: {
          entries: [
            { activity_id: first, tool_name: 'query_wardrobe', state: 'done' },
            { activity_id: second, tool_name: 'get_weather', state: 'failed' },
          ],
        },
      },
    }));

    const target = server.messages.find((message) => message.message_id === 'a1')!;
    server.messages = server.messages.map((message) => (
      message.message_id === 'a1'
        ? {
            ...target,
            status: 'complete',
            terminal_at: '2026-12-27T12:00:01.000Z',
            parts: [{
              type: 'task_card',
              task_id: 'call-task',
              title: 'Find wardrobe facts',
              subagent_type: 'wardrobe_scout',
              state: 'done',
              children: [{ role: 'assistant', text: 'Two coats.', state: 'done' }],
              tool_activity: {
                version: 1,
                entries: [
                  { activity_id: first, tool_name: 'query_wardrobe', state: 'done' },
                  { activity_id: second, tool_name: 'get_weather', state: 'failed' },
                ],
                truncated: false,
              },
            }],
          }
        : message
    ));
    act(() => { server.completeReply(); });
    await waitFor(() => expect(conversation().isRunning).toBe(false));
    await waitFor(() => expect(content()?.[0]).toMatchObject({
      toolName: 'task',
      args: {
        task_id: 'call-task',
        tool_activity: {
          version: 1,
          entries: [
            { activity_id: first, tool_name: 'query_wardrobe', state: 'done' },
            { activity_id: second, tool_name: 'get_weather', state: 'failed' },
          ],
          truncated: false,
        },
      },
    }));
    expect(content()).toHaveLength(1);
  });

  it('ignores live O7 task_activity when the task_activity capability is absent and caps live rows per task', async () => {
    const activity = (index: number) => ({
      task_id: 'call-task',
      activity_id: `00000000-0000-4000-8000-${index.toString(16).padStart(12, '0')}`,
      tool_name: 'query_wardrobe',
      state: 'running',
      order: index,
    });
    const runningServer = (): FakeServer => {
      const server = new FakeServer();
      server.messages = [
        textView('u1', 'user', 'What should I wear?'),
        textView('a1', 'assistant', '', { parent_id: 'u1', reply_id: 'r1', status: 'running' }),
      ];
      server.defaultHeadId = 'a1';
      return server;
    };
    const server = runningServer();
    const missing = boot(server);
    await waitFor(() => expect(missing.conversation().isRunning).toBe(true));
    act(() => {
      server.tool('r1', 'start', 'task', 'call-task', null, {});
      server.taskActivity('r1', activity(1));
    });
    await waitFor(() => expect(missing.conversation().runtime.thread.getState().messages.at(-1)?.content)
      .toHaveLength(1));
    const withoutCapability = missing.conversation().runtime.thread.getState().messages.at(-1)?.content[0] as
      | Record<string, unknown>
      | undefined;
    expect((withoutCapability?.args as Record<string, unknown>).tool_activity).toBeUndefined();
    missing.rendered.unmount();
    cleanup();

    useChatCapabilityStore.setState({ taskActivityEnabled: true });
    const cappedServer = runningServer();
    const capped = boot(cappedServer);
    await waitFor(() => expect(capped.conversation().isRunning).toBe(true));
    act(() => {
      cappedServer.tool('r1', 'start', 'task', 'call-task', null, {});
      for (let index = 1; index <= 18; index += 1) cappedServer.taskActivity('r1', activity(index));
    });
    await waitFor(() => expect(capped.conversation().runtime.thread.getState().messages.at(-1)?.content)
      .toHaveLength(1));
    const withCapability = capped.conversation().runtime.thread.getState().messages.at(-1)?.content[0] as
      | Record<string, unknown>
      | undefined;
    const rows = (withCapability?.args as Record<string, unknown>).tool_activity as
      | { entries: readonly Record<string, unknown>[] }
      | undefined;
    expect(rows?.entries).toHaveLength(16);
    expect(rows?.entries[0]).toMatchObject({ activity_id: activity(1).activity_id, state: 'running' });
    expect(rows?.entries[15]).toMatchObject({ activity_id: activity(16).activity_id, state: 'running' });
  });

  it('drops live O7 rows when the stream ends without done and loads the accepted snapshot', async () => {
    useChatCapabilityStore.setState({ taskActivityEnabled: true });
    const server = new FakeServer();
    server.messages = [
      textView('u1', 'user', 'Question'),
      textView('a1', 'assistant', '', { parent_id: 'u1', reply_id: 'r1', status: 'running', version: 2 }),
    ];
    server.defaultHeadId = 'a1';
    const { rendered, conversation } = boot(server);
    await waitFor(() => expect(server.stream).not.toBeNull());
    act(() => {
      server.tool('r1', 'start', 'task', 'call-task', null, { subagent_type: 'wardrobe_scout' });
      server.taskActivity('r1', {
        task_id: 'call-task', activity_id: '00000000-0000-4000-8000-000000000001',
        tool_name: 'query_wardrobe', state: 'running', order: 1,
      });
    });
    await waitFor(() => expect(conversation().runtime.thread.getState().messages.at(-1)?.content[0]).toMatchObject({
      toolName: 'task',
      args: { tool_activity: { entries: [{ state: 'running' }] } },
    }));
    const stream = server.stream;
    if (stream === null) throw new Error('stream missing');
    act(() => {
      stream.closed = true;
      stream.controller.close();
    });
    await waitFor(() => expect(conversation().runtime.thread.getState().messages.at(-1)?.content).toEqual([]));
    expect(JSON.stringify(conversation().runtime.thread.getState().messages)).not.toContain('query_wardrobe');
    rendered.unmount();
  });

  it('shows an optimistic echo then replaces it without duplication on the admission receipt', async () => {
    const server = new FakeServer();
    server.postGate = deferred();
    const { conversation } = boot(server);
    await waitFor(() => expect(conversation().loaded).toBe(true));

    conversation().runtime.thread.composer.setText('Fresh question');
    await act(async () => {
      conversation().runtime.thread.composer.send();
      await Promise.resolve();
    });
    await waitFor(() => expect(server.calls.some((call) => call.method === 'POST' && call.key !== null)).toBe(true));
    const optimistic = conversation().runtime.thread.getState().messages;
    const optimisticUserId = optimistic.find((entry) => entry.id.startsWith('optimistic:'))?.id;
    expect(optimisticUserId).toBeDefined();
    expect(optimistic.some((entry) => entry.role === 'user' && entry.content
      .some((part) => part.type === 'text' && part.text === 'Fresh question'))).toBe(true);
    expect(conversation().isRunning).toBe(true);
    expect(optimistic.at(-1)?.role).toBe('assistant');

    await act(async () => {
      server.postGate?.resolve();
      await Promise.resolve();
    });
    await waitFor(() => expect(server.stream).not.toBeNull());
    const after = conversation().runtime.thread.getState().messages;
    expect(after.filter((entry) => entry.role === 'user')).toHaveLength(1);
    expect(after.find((entry) => entry.role === 'user')?.id).toBe(optimisticUserId);
    expect(after.at(-1)?.role).toBe('assistant');
    expect(after.at(-1)?.status).toEqual({ type: 'running' });
    expect(server.calls.filter((call) => call.method === 'POST').every((call) => call.key !== null)).toBe(true);
  });

  it('persists the request key across a lost admission response and reuses it only for the same explicit intent', async () => {
    const server = new FakeServer();
    const { conversation } = boot(server);
    await waitFor(() => expect(conversation().loaded).toBe(true));

    server.failAdmissions = 3;
    conversation().runtime.thread.composer.setText('Lost question');
    await act(async () => {
      conversation().runtime.thread.composer.send();
      await Promise.resolve();
    });
    await waitFor(() => expect(conversation().failure.kind).toBe('disconnected'), { timeout: 5000 });
    const postsAfterFailure = server.calls.filter((call) => call.method === 'POST');
    expect(postsAfterFailure.length).toBe(3);
    const failedKey = postsAfterFailure[0]?.key;
    expect(failedKey).not.toBeNull();
    expect(postsAfterFailure.every((call) => call.key === failedKey)).toBe(true);
    // The key survives in the per-subject store even though no response arrived.
    const stored = JSON.stringify(localStorage);
    expect(stored).toContain(failedKey as string);
    expect(conversation().runtime.thread.getState().messages.some((entry) => entry.id.startsWith('optimistic:'))).toBe(false);

    // The owner explicitly sends the same text again: same fingerprint, same key.
    await waitFor(() => expect(conversation().runtime.thread.composer.getState().text).toBe('Lost question'));
    await act(async () => {
      conversation().runtime.thread.composer.send();
      await Promise.resolve();
    });
    await waitFor(() => expect(server.stream).not.toBeNull());
    const postsAfterRetry = server.calls.filter((call) => call.method === 'POST');
    expect(postsAfterRetry.length).toBe(4);
    expect(postsAfterRetry[3]?.key).toBe(failedKey);
    const after = conversation().runtime.thread.getState().messages;
    expect(after.filter((entry) => entry.role === 'user')).toHaveLength(1);
    expect(after.at(-1)?.status).toEqual({ type: 'running' });

    // A genuinely new intent gets a fresh key.
    conversation().runtime.thread.composer.setText('A different question');
    await act(async () => {
      conversation().runtime.thread.composer.send();
      await Promise.resolve();
    });
    await waitFor(() => expect(server.calls.filter((call) => call.method === 'POST').length).toBeGreaterThanOrEqual(5));
    const newest = server.calls.filter((call) => call.method === 'POST').at(-1);
    expect(newest?.key).not.toBeNull();
    expect(newest?.key).not.toBe(failedKey);
  });

  it('a rejected send removes the echo, shows the typed failure and restores the composer draft', async () => {
    const server = new FakeServer();
    server.postError = { status: 409, body: { error: 'reply_active', reply_id: 'r1', status: 'running' } };
    const { conversation } = boot(server);
    await waitFor(() => expect(conversation().loaded).toBe(true));
    conversation().runtime.thread.composer.setText('Keep this draft');
    await act(async () => {
      conversation().runtime.thread.composer.send();
      await Promise.resolve();
    });
    await waitFor(() => expect(conversation().failure.kind).toBe('reply_active'));
    await waitFor(() => expect(conversation().runtime.thread.composer.getState().text).toBe('Keep this draft'));
    const messages = conversation().runtime.thread.getState().messages;
    expect(messages.some((entry) => entry.id.startsWith('optimistic:'))).toBe(false);
    expect(messages.some((entry) => entry.content.some((part) => part.type === 'text' && part.text === 'Keep this draft')))
      .toBe(false);
  });

  it('keeps the optimistic user view id while handlers and parent links use accepted ids', async () => {
    const server = new FakeServer();
    server.messages = [
      textView('u1', 'user', 'Existing question'),
      textView('a1', 'assistant', 'Existing answer', { parent_id: 'u1', reply_id: 'r1', version: 2 }),
    ];
    server.defaultHeadId = 'a1';
    const { conversation } = boot(server);
    await waitFor(() => expect(conversation().loaded).toBe(true));
    conversation().runtime.thread.composer.setText('Carry the same view id');
    await act(async () => {
      conversation().runtime.thread.composer.send();
      await Promise.resolve();
    });
    await waitFor(() => expect(server.stream).not.toBeNull());
    const optimisticUserId = conversation().runtime.thread.getState().messages
      .find((message) => message.id.startsWith('optimistic:'))?.id;
    if (optimisticUserId === undefined) throw new Error('the optimistic user id was not observed');
    const acceptedUser = server.messages.at(-2);
    const acceptedAssistant = server.messages.at(-1);
    if (acceptedUser === undefined || acceptedAssistant === undefined) throw new Error('the accepted turn is missing');
    expect(acceptedUser.message_id).not.toBe(optimisticUserId);
    const assistantViewId = conversation().runtime.thread.getState().messages.at(-1)?.id;
    if (assistantViewId === undefined) throw new Error('the assistant view id was not observed');
    expect(assistantViewId).toBe(expectedAssistantViewId(postRequestKey(server)));
    expect(assistantViewId).not.toBe(acceptedAssistant.message_id);

    // The view repository keeps the optimistic user id as the stable branch
    // parent for the accepted assistant, while the accepted assistant keeps its
    // own deterministic view id (and handlers still see accepted ids).
    const exportedAssistant = conversation().runtime.thread.export().messages
      .find((item) => item.message.id === assistantViewId);
    expect(exportedAssistant?.parentId).toBe(optimisticUserId);
    expect(conversation().actionableMessageIds.has(acceptedUser.message_id)).toBe(true);
    expect(conversation().actionableMessageIds.has(optimisticUserId)).toBe(false);

    await act(async () => {
      server.completeReply();
      await Promise.resolve();
    });
    await waitFor(() => expect(conversation().isRunning).toBe(false));
    const settledViewIds = ['u1', 'a1', optimisticUserId, assistantViewId];
    await waitFor(() => expect(conversation().runtime.thread.getState().messages.map((message) => message.id))
      .toEqual(settledViewIds));

    // A later accepted snapshot replacement keeps the same view id and parent
    // links, without duplicating the user message under its server id.
    const reads = server.historyReads;
    conversation().refreshHistory();
    await waitFor(() => expect(server.historyReads).toBeGreaterThan(reads));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(conversation().runtime.thread.getState().messages.map((message) => message.id))
      .toEqual(settledViewIds);

    // Runtime Reload receives the same aliased user view id; the handler must
    // target the accepted user id on the wire.
    const streamRequestsBeforeReload = server.streamRequests;
    await act(async () => {
      conversation().runtime.thread.startRun({ parentId: optimisticUserId, sourceId: optimisticUserId });
      await Promise.resolve();
    });
    await waitFor(() => expect(server.calls.some((call) => call.method === 'POST'
      && call.path.endsWith(`/messages/${acceptedUser.message_id}/reload`))).toBe(true));
    await waitFor(() => expect(server.streamRequests).toBeGreaterThan(streamRequestsBeforeReload));
    await act(async () => {
      server.completeReply();
      await Promise.resolve();
    });
    await waitFor(() => expect(conversation().isRunning).toBe(false));

    // Runtime Edit receives the aliased view id. The handler must target the
    // accepted user id on the wire.
    const streamRequestsBeforeEdit = server.streamRequests;
    await act(async () => {
      conversation().runtime.thread.append({
        role: 'user',
        content: [{ type: 'text', text: 'Edited through the alias' }],
        parentId: null,
        sourceId: optimisticUserId,
        runConfig: undefined,
        createdAt: new Date(),
        metadata: { custom: {} },
      });
      await Promise.resolve();
    });
    await waitFor(() => expect(server.calls.some((call) => call.method === 'POST'
      && call.path.endsWith(`/messages/${acceptedUser.message_id}/edit`))).toBe(true));
    await waitFor(() => expect(server.streamRequests).toBeGreaterThan(streamRequestsBeforeEdit));
    await act(async () => {
      server.completeReply();
      await Promise.resolve();
    });
    await waitFor(() => expect(conversation().isRunning).toBe(false));
    expect(conversation().failure.kind).toBe('none');
  });

  it('keeps the newer accepted turn selected when the post-send read is superseded on an existing thread', async () => {
    const server = new FakeServer();
    server.messages = [
      textView('u1', 'user', 'Existing question'),
      textView('a1', 'assistant', 'Existing answer', { parent_id: 'u1', reply_id: 'r1', version: 2 }),
    ];
    server.defaultHeadId = 'a1';
    const { conversation } = boot(server);
    await waitFor(() => expect(conversation().loaded).toBe(true));
    expect(conversation().runtime.thread.getState().messages.map((message) => message.id)).toEqual(['u1', 'a1']);
    expect(server.historyReads).toBe(1);

    const gate = deferred();
    server.historyGate = gate;
    conversation().runtime.thread.composer.setText('New accepted follow-up');
    await act(async () => {
      conversation().runtime.thread.composer.send();
      await Promise.resolve();
    });
    // 2 = the initial read; the post-send accepted read is now held.
    await waitFor(() => expect(server.historyReads).toBe(2));
    conversation().refreshHistory();
    await waitFor(() => expect(server.historyReads).toBe(3));
    const acceptedIds = server.messages.map((message) => message.message_id);
    const newHead = server.defaultHeadId;
    expect(acceptedIds).toHaveLength(4);
    expect(newHead).not.toBe('a1');
    const during = conversation().runtime.thread.getState().messages;
    const optimisticUserId = during.find((message) => message.id.startsWith('optimistic:'))?.id;
    expect(optimisticUserId).toBeDefined();
    expect(during.at(-1)?.role).toBe('assistant');
    const sentUserId = server.messages.at(-2)?.message_id;
    const sentAssistantId = server.messages.at(-1)?.message_id;
    const assistantViewId = expectedAssistantViewId(postRequestKey(server));
    const expectedViewIds = acceptedIds.map((id) => (
      id === sentUserId ? optimisticUserId : id === sentAssistantId ? assistantViewId : id
    ));

    // Both reads now resume. The stale post-send read resolves false after a
    // newer read took over; it must not reset selectedHeadId back to a1.
    gate.resolve();
    await waitFor(() => expect(conversation().runtime.thread.getState().messages.map((message) => message.id))
      .toEqual(expectedViewIds));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(conversation().runtime.thread.getState().messages.map((message) => message.id)).toEqual(expectedViewIds);
    expect(conversation().runtime.thread.getState().messages.at(-1)?.id).toBe(assistantViewId);
    expect(newHead).toBe(sentAssistantId);
    expect(conversation().failure.kind).toBe('none');
    expect(conversation().isRunning).toBe(true);
    expect(conversation().runtime.thread.getState().messages.filter((message) => message.role === 'user').at(-1)?.id)
      .toBe(optimisticUserId);
  });

  it('a genuine post-send accepted-read failure still removes the optimistic echo and restores the prior accepted branch', async () => {
    const server = new FakeServer();
    server.messages = [
      textView('u1', 'user', 'Existing question'),
      textView('a1', 'assistant', 'Existing answer', { parent_id: 'u1', reply_id: 'r1', version: 2 }),
    ];
    server.defaultHeadId = 'a1';
    const { conversation } = boot(server);
    await waitFor(() => expect(conversation().loaded).toBe(true));
    const gate = deferred();
    server.historyGate = gate;
    conversation().runtime.thread.composer.setText('Uncertain follow-up');
    await act(async () => {
      conversation().runtime.thread.composer.send();
      await Promise.resolve();
    });
    await waitFor(() => expect(server.historyReads).toBe(2));

    gate.reject(new TypeError('network down'));
    await waitFor(() => expect(conversation().failure.kind).not.toBe('none'));
    expect(conversation().runtime.thread.getState().messages.map((message) => message.id)).toEqual(['u1', 'a1']);
    expect(conversation().isRunning).toBe(false);
    expect(conversation().runtime.thread.getState().messages
      .some((message) => message.id.startsWith('optimistic:'))).toBe(false);
    expect(conversation().failure.kind).toBe('disconnected');
  });

  it('rehydrates the same active draft conversation UUID and pending request key after reload and replays one conversation only on explicit resend', async () => {
    const SUBJECT_KEY = 'anywear-chat:v5:issuer:subject';
    useChatLayerStore.getState().reset();
    useChatLayerStore.getState().selectDraft();
    const draftId = useChatLayerStore.getState().draftThreadId;
    if (draftId === null) throw new Error('draft id was not minted');
    expect(useChatLayerStore.getState().selection).toEqual({ kind: 'draft', id: draftId });
    expect(useChatSessionStore.getState().draftThreadId).toBe(draftId);

    const server = new FakeServer();
    server.conversationId = draftId;
    let latest: UseStylistConversationResult | null = null;
    const admit = () => { useChatLayerStore.getState().admitDraft(draftId); };
    const first = render(
      <DraftHarness
        server={server}
        threadId={draftId}
        onResult={(result) => { latest = result; }}
        onAdmitted={admit}
      />,
    );
    const conversation = (): UseStylistConversationResult => {
      if (latest === null) throw new Error('the draft conversation did not render');
      return latest;
    };
    await waitFor(() => expect(conversation().loaded).toBe(true));
    expect(server.calls.some((call) => call.method === 'GET')).toBe(false);

    server.failAdmissions = 3;
    conversation().runtime.thread.composer.setText('Lost first draft message');
    await act(async () => {
      conversation().runtime.thread.composer.send();
      await Promise.resolve();
    });
    await waitFor(() => expect(conversation().failure.kind).toBe('disconnected'), { timeout: 5000 });
    const failedPosts = server.calls.filter((call) => call.method === 'POST');
    expect(failedPosts.length).toBe(3);
    const failedKey = failedPosts[0]?.key;
    expect(failedKey).not.toBeNull();
    expect(failedPosts.every((call) => call.key === failedKey)).toBe(true);
    expect(failedPosts.every((call) => call.path === `/chat/threads/${draftId}/messages`)).toBe(true);
    // The server admitted the first attempt, but every response was lost.
    expect(server.messages.filter((message) => message.role === 'user')).toHaveLength(1);
    expect(JSON.parse(localStorage.getItem(SUBJECT_KEY) ?? '{}')).toMatchObject({ draftThreadId: draftId });
    const pending = JSON.parse(localStorage.getItem(requestKeyStorageKey(SUBJECT_KEY)) ?? '{}') as {
      intents?: { request_key?: string; conversation_id?: string }[];
    };
    expect(pending.intents?.some((entry) => entry.request_key === failedKey
      && entry.conversation_id === draftId)).toBe(true);
    expect(localStorage.getItem(SUBJECT_KEY)).not.toContain('Lost first draft message');
    expect(localStorage.getItem(requestKeyStorageKey(SUBJECT_KEY))).not.toContain('Lost first draft message');

    // Reload: unmount and drop both in-memory stores, then rehydrate from the
    // per-subject record only. The active draft UUID must be the same one.
    first.unmount();
    useChatLayerStore.getState().reset();
    useChatSessionStore.getState().resetInMemory();
    useChatSessionStore.getState().activateSubject(SUBJECT_KEY);
    expect(useChatSessionStore.getState().draftThreadId).toBe(draftId);
    expect(useChatLayerStore.getState().selection).toBeNull();
    useChatLayerStore.getState().selectDraft(useChatSessionStore.getState().draftThreadId ?? undefined);
    expect(useChatLayerStore.getState().selection).toEqual({ kind: 'draft', id: draftId });

    // Remount the draft at the restored conversation id. Reload must not send.
    const postsBeforeMount = server.calls.filter((call) => call.method === 'POST').length;
    latest = null;
    const second = render(
      <DraftHarness
        server={server}
        threadId={draftId}
        onResult={(result) => { latest = result; }}
        onAdmitted={admit}
      />,
    );
    await waitFor(() => expect(conversation().loaded).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(server.calls.filter((call) => call.method === 'POST').length).toBe(postsBeforeMount);
    expect(conversation().runtime.thread.getState().messages).toHaveLength(0);
    expect(server.calls.some((call) => call.method === 'GET' && call.path.endsWith('/history'))).toBe(false);

    // The explicit resend types the same intent again: same conversation id,
    // same Idempotency-Key, and the duplicate receipt creates no new turn.
    conversation().runtime.thread.composer.setText('Lost first draft message');
    await act(async () => {
      conversation().runtime.thread.composer.send();
      await Promise.resolve();
    });
    await waitFor(() => expect(server.stream).not.toBeNull());
    const allPosts = server.calls.filter((call) => call.method === 'POST');
    expect(allPosts.length).toBe(4);
    expect(allPosts[3]?.key).toBe(failedKey);
    expect(allPosts[3]?.path).toBe(`/chat/threads/${draftId}/messages`);
    expect(server.messages.filter((message) => message.role === 'user')).toHaveLength(1);

    // onAdmitted → admitDraft transitions the identity to the now-list-backed
    // thread and removes the active draft record, not the selected thread.
    await waitFor(() => {
      expect(useChatLayerStore.getState().selection).toEqual({ kind: 'thread', id: draftId });
    });
    expect(useChatLayerStore.getState().draftThreadId).toBeNull();
    expect(useChatSessionStore.getState()).toMatchObject({
      selectedThreadId: draftId,
      draftThreadId: null,
    });
    expect(JSON.parse(localStorage.getItem(SUBJECT_KEY) ?? '{}')).toMatchObject({
      selectedThreadId: draftId,
      draftThreadId: null,
    });
    await waitFor(() => {
      expect(conversation().runtime.thread.getState().messages.filter((message) => message.role === 'user')).toHaveLength(1);
    });
    await waitFor(() => {
      expect(conversation().runtime.thread.getState().messages.some((message) => message.role === 'assistant')).toBe(true);
    });
    second.unmount();
  });

  it('persists the admitted list-backed thread at the receipt before history resolves, and keeps it when that read fails', async () => {
    useChatLayerStore.getState().reset();
    useChatLayerStore.getState().selectDraft();
    const draftId = useChatLayerStore.getState().draftThreadId;
    if (draftId === null) throw new Error('draft id was not minted');
    const server = new FakeServer();
    server.conversationId = draftId;
    const gate = deferred();
    server.historyGate = gate;
    let latest: UseStylistConversationResult | null = null;
    const admit = () => { useChatLayerStore.getState().admitDraft(draftId); };
    const rendered = render(
      <DraftHarness
        server={server}
        threadId={draftId}
        onResult={(result) => { latest = result; }}
        onAdmitted={admit}
      />,
    );
    const conversation = (): UseStylistConversationResult => {
      if (latest === null) throw new Error('the draft conversation did not render');
      return latest;
    };
    await waitFor(() => expect(conversation().loaded).toBe(true));
    conversation().runtime.thread.composer.setText('Receipt before history');
    await act(async () => {
      conversation().runtime.thread.composer.send();
      await Promise.resolve();
    });
    await waitFor(() => expect(server.historyReads).toBe(1));

    // At the receipt — with the accepted read still pending — the draft is
    // already the persisted list-backed thread.
    expect(useChatLayerStore.getState().selection).toEqual({ kind: 'thread', id: draftId });
    expect(useChatLayerStore.getState().draftThreadId).toBeNull();
    expect(useChatSessionStore.getState()).toMatchObject({ selectedThreadId: draftId, draftThreadId: null });
    expect(JSON.parse(localStorage.getItem('anywear-chat:v5:issuer:subject') ?? '{}')).toMatchObject({
      selectedThreadId: draftId,
      draftThreadId: null,
    });

    gate.reject(new TypeError('network down'));
    await waitFor(() => expect(conversation().failure.kind).not.toBe('none'));
    expect(useChatLayerStore.getState().selection).toEqual({ kind: 'thread', id: draftId });
    expect(useChatSessionStore.getState()).toMatchObject({ selectedThreadId: draftId, draftThreadId: null });
    const firstPosts = server.calls.filter((call) => call.method === 'POST' && call.path.endsWith('/messages'));
    expect(firstPosts).toHaveLength(1);
    expect(firstPosts[0]?.path).toBe(`/chat/threads/${draftId}/messages`);

    // A reload lands on the persisted thread (isDraft=false), not the old draft.
    rendered.unmount();
    useChatLayerStore.getState().reset();
    useChatSessionStore.getState().resetInMemory();
    useChatSessionStore.getState().activateSubject('anywear-chat:v5:issuer:subject');
    expect(useChatSessionStore.getState()).toMatchObject({ selectedThreadId: draftId, draftThreadId: null });
    server.historyGate = null;
    latest = null;
    const reloaded = render(
      <DraftHarness
        server={server}
        threadId={draftId}
        isDraft={false}
        onResult={(result) => { latest = result; }}
        onAdmitted={admit}
      />,
    );
    await waitFor(() => expect(conversation().runtime.thread.getState().messages
      .some((message) => message.role === 'user')).toBe(true));
    expect(server.historyReads).toBeGreaterThanOrEqual(2);
    expect(server.calls.some((call) => call.method === 'GET'
      && call.path === `/chat/threads/${draftId}/history`)).toBe(true);
    expect(server.calls.filter((call) => call.method === 'POST' && call.path.endsWith('/messages'))).toHaveLength(1);
    reloaded.unmount();
  });

  it('keeps the admitted thread persisted when the first accepted history read is superseded', async () => {
    useChatLayerStore.getState().reset();
    useChatLayerStore.getState().selectDraft();
    const draftId = useChatLayerStore.getState().draftThreadId;
    if (draftId === null) throw new Error('draft id was not minted');
    const server = new FakeServer();
    server.conversationId = draftId;
    const gate = deferred();
    server.historyGate = gate;
    let latest: UseStylistConversationResult | null = null;
    const renderDraft = render(
      <DraftHarness
        server={server}
        threadId={draftId}
        onResult={(result) => { latest = result; }}
        onAdmitted={() => { useChatLayerStore.getState().admitDraft(draftId); }}
      />,
    );
    const conversation = (): UseStylistConversationResult => {
      if (latest === null) throw new Error('the draft conversation did not render');
      return latest;
    };
    await waitFor(() => expect(conversation().loaded).toBe(true));
    conversation().runtime.thread.composer.setText('Superseded read question');
    await act(async () => {
      conversation().runtime.thread.composer.send();
      await Promise.resolve();
    });
    await waitFor(() => expect(server.historyReads).toBe(1));
    expect(useChatSessionStore.getState()).toMatchObject({ selectedThreadId: draftId, draftThreadId: null });
    const acceptedIds = server.messages.map((message) => message.message_id);
    expect(acceptedIds).toHaveLength(2);
    const optimisticUserId = conversation().runtime.thread.getState().messages
      .find((message) => message.id.startsWith('optimistic:'))?.id;
    expect(optimisticUserId).toBeDefined();
    const assistantViewId = expectedAssistantViewId(postRequestKey(server));
    const expectedViewIds = [optimisticUserId, assistantViewId];

    // A newer accepted read supersedes the one handleNew started, while the
    // old read is still held. Thread identity is already persisted.
    conversation().refreshHistory();
    await waitFor(() => expect(server.historyReads).toBeGreaterThanOrEqual(2));
    gate.resolve();
    await waitFor(() => expect(conversation().runtime.thread.getState().messages.map((message) => message.id))
      .toEqual(expectedViewIds));
    expect(useChatLayerStore.getState().selection).toEqual({ kind: 'thread', id: draftId });
    expect(useChatSessionStore.getState()).toMatchObject({ selectedThreadId: draftId, draftThreadId: null });
    expect(server.calls.filter((call) => call.method === 'POST' && call.path.endsWith('/messages'))).toHaveLength(1);
    renderDraft.unmount();
  });

  it('switches accepted sibling branches locally while idle, then Reload targets the accepted user message', async () => {
    const server = initialState();
    const { rendered, conversation } = boot(server);
    await waitFor(() => expect(conversation().loaded).toBe(true));
    expect(conversation().runtime.thread.getState().messages.map((entry) => entry.id)).toEqual(['u1', 'a2']);
    const postsBeforeSwitch = server.calls.filter((call) => call.method === 'POST').length;

    fireEvent.click(rendered.container.querySelector('[data-gate-role="assistant"] [data-gate="prev"]')!);
    await waitFor(() => expect(conversation().runtime.thread.getState().messages.map((entry) => entry.id))
      .toEqual(['u1', 'a1']));
    expect(server.calls.filter((call) => call.method === 'POST').length).toBe(postsBeforeSwitch);
    // Local selection survives a rebuilt repository and is never a server write.
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(conversation().runtime.thread.getState().messages.map((entry) => entry.id)).toEqual(['u1', 'a1']);

    await act(async () => {
      conversation().runtime.thread.startRun({ parentId: 'u1', sourceId: 'a1' });
      await Promise.resolve();
    });
    await waitFor(() => expect(server.stream).not.toBeNull());
    const reloadCall = server.calls.find((call) => call.method === 'POST' && call.path.endsWith('/u1/reload'));
    expect(reloadCall).toBeDefined();
    expect(reloadCall?.body).toBeNull();
    expect(reloadCall?.key).not.toBeNull();
    const visible = conversation().runtime.thread.getState().messages.map((entry) => entry.id);
    expect(visible).toHaveLength(2);
    expect(visible[0]).toBe('u1');
    expect(visible[1]).not.toBe('a1');
    expect(visible[1]).not.toBe('a2');
    const exported = conversation().runtime.thread.export().messages.map((entry) => entry.message.id);
    expect(exported).toEqual(expect.arrayContaining(['a1', 'a2']));
    expect(exported).toContain(visible[1]);
  });

  it('a Reload while a reply is running is refused with reply_active and leaves the prior repository intact', async () => {
    const server = initialState();
    server.messages = [
      textView('u1', 'user', 'Question'),
      textView('a1', 'assistant', 'Working', { parent_id: 'u1', reply_id: 'r1', status: 'running', version: 2 }),
    ];
    server.defaultHeadId = 'a1';
    const { conversation } = boot(server);
    await waitFor(() => expect(conversation().loaded).toBe(true));
    await waitFor(() => expect(server.stream).not.toBeNull());
    const beforeIds = conversation().runtime.thread.export().messages.map((entry) => entry.message.id);
    const beforeVisible = conversation().runtime.thread.getState().messages.map((entry) => entry.id);
    server.postError = { status: 409, body: { error: 'reply_active', reply_id: 'r1', status: 'running' } };
    await act(async () => {
      conversation().runtime.thread.startRun({ parentId: 'u1', sourceId: 'a1' });
      await Promise.resolve();
    });
    await waitFor(() => expect(conversation().failure.kind).toBe('reply_active'));
    expect(conversation().runtime.thread.getState().messages.map((entry) => entry.id)).toEqual(beforeVisible);
    expect(conversation().runtime.thread.export().messages.map((entry) => entry.message.id)).toEqual(beforeIds);
    expect(conversation().isRunning).toBe(true);
  });

  it('Stop POSTs before the local fetch is aborted, reports success only after the terminal receipt, and never calls Service', async () => {
    const server = new FakeServer();
    server.messages = [
      textView('u1', 'user', 'Question'),
      view({
        message_id: 'a1',
        role: 'assistant',
        parent_id: 'u1',
        reply_id: 'r1',
        status: 'running',
        version: 2,
        parts: [
          { type: 'text', text: 'Partial answer' },
          {
            type: 'tool_call',
            tool_call_id: 'partial-call',
            name: 'query_wardrobe',
            args: { tag: 'rain' },
            args_truncated: false,
          },
        ],
      }),
    ];
    server.defaultHeadId = 'a1';
    server.stopGate = deferred();
    const { conversation } = boot(server);
    await waitFor(() => expect(server.stream).not.toBeNull());
    expect(conversation().isRunning).toBe(true);

    act(() => { conversation().runtime.thread.cancelRun(); });
    await waitFor(() => expect(server.calls.some((call) => call.method === 'POST' && call.path.endsWith('/stop'))).toBe(true));
    expect(server.stopRequestedBeforeAbort).toBe(true);
    expect(server.stream?.aborted).toBe(false);
    expect(conversation().isRunning).toBe(true);
    expect(conversation().stopState).toBe('stopping');
    expect(conversation().runtime.thread.getState().messages.at(-1)?.content)
      .toEqual(expect.arrayContaining([
        { type: 'text', text: 'Partial answer' },
        expect.objectContaining({ type: 'tool-call', toolName: 'query_wardrobe' }),
      ]));

    await act(async () => {
      server.stopGate?.resolve();
      await Promise.resolve();
    });
    await waitFor(() => expect(conversation().isRunning).toBe(false));
    await waitFor(() => expect(server.stream?.aborted).toBe(true));
    expect(conversation().runtime.thread.getState().messages.at(-1)?.status)
      .toEqual({ type: 'incomplete', reason: 'cancelled' });
    expect(conversation().runtime.thread.getState().messages.at(-1)?.content)
      .toEqual(expect.arrayContaining([
        { type: 'text', text: 'Partial answer' },
        expect.objectContaining({ type: 'tool-call', toolName: 'query_wardrobe' }),
      ]));
    expect(server.calls.some((call) => call.path.includes('/vto/') || call.path.includes('/wardrobe/'))).toBe(false);
  });

  it('Stop clears live O7 task activity only when the accepted cancelled snapshot replaces ephemeral state', async () => {
    useChatCapabilityStore.setState({ taskActivityEnabled: true });
    const server = new FakeServer();
    server.messages = [
      textView('u1', 'user', 'Question'),
      textView('a1', 'assistant', '', { parent_id: 'u1', reply_id: 'r1', status: 'running', version: 2 }),
    ];
    server.defaultHeadId = 'a1';
    server.stopGate = deferred();
    const { conversation } = boot(server);
    await waitFor(() => expect(server.stream).not.toBeNull());
    act(() => {
      server.tool('r1', 'start', 'task', 'call-task', null, { subagent_type: 'wardrobe_scout' });
      server.taskActivity('r1', {
        task_id: 'call-task', activity_id: '00000000-0000-4000-8000-000000000001',
        tool_name: 'query_wardrobe', state: 'running', order: 1,
      });
    });
    await waitFor(() => expect(conversation().runtime.thread.getState().messages.at(-1)?.content[0]).toMatchObject({
      toolName: 'task',
      args: { tool_activity: { entries: [{ state: 'running' }] } },
    }));

    act(() => { conversation().runtime.thread.cancelRun(); });
    await waitFor(() => expect(server.calls.some((call) => call.path.endsWith('/stop'))).toBe(true));
    expect(conversation().stopState).toBe('stopping');

    await act(async () => {
      server.stopGate?.resolve();
      await Promise.resolve();
    });
    await waitFor(() => expect(conversation().isRunning).toBe(false));
    expect(conversation().runtime.thread.getState().messages.at(-1)?.status)
      .toEqual({ type: 'incomplete', reason: 'cancelled' });
    expect(conversation().runtime.thread.getState().messages.at(-1)?.content).toEqual([]);
    expect(JSON.stringify(conversation().runtime.thread.getState().messages))
      .not.toContain('query_wardrobe');
  });

  it('queues Stop during a gated admission and POSTs it to the reply id from the receipt', async () => {
    const server = new FakeServer();
    server.postGate = deferred();
    const { conversation } = boot(server);
    await waitFor(() => expect(conversation().loaded).toBe(true));
    conversation().runtime.thread.composer.setText('Stop before receipt');
    await act(async () => {
      conversation().runtime.thread.composer.send();
      await Promise.resolve();
    });
    await waitFor(() => expect(server.calls.some((call) => call.method === 'POST' && call.key !== null)).toBe(true));
    expect(conversation().isRunning).toBe(true);

    act(() => { conversation().runtime.thread.cancelRun(); });
    await waitFor(() => expect(conversation().stopState).toBe('stopping'));
    expect(server.calls.some((call) => call.method === 'POST' && call.path.endsWith('/stop'))).toBe(false);
    expect(server.stream).toBeNull();

    await act(async () => {
      server.postGate?.resolve();
      await Promise.resolve();
    });
    await waitFor(() => expect(server.calls.some((call) => call.method === 'POST' && call.path.endsWith('/stop'))).toBe(true));
    const assistant = server.messages.at(-1);
    if (assistant === undefined || assistant.reply_id === null) throw new Error('the admitted reply was not found');
    const stopCalls = server.calls.filter((call) => call.method === 'POST' && call.path.endsWith('/stop'));
    expect(stopCalls).toHaveLength(1);
    expect(stopCalls[0]?.path).toBe(`/chat/replies/${assistant.reply_id}/stop`);
    await waitFor(() => expect(conversation().isRunning).toBe(false));
    await waitFor(() => expect(conversation().stopState).toBe('idle'));
    const tail = conversation().runtime.thread.getState().messages.at(-1);
    expect(tail?.role).toBe('assistant');
    expect(tail?.status).toEqual({ type: 'incomplete', reason: 'cancelled' });
    expect(server.streamRequests).toBe(0);
  });

  it('clears a queued Stop when the admission fails and never sends Stop for nothing', async () => {
    const server = new FakeServer();
    server.postGate = deferred();
    server.postError = { status: 400, body: { error: 'invalid_request' } };
    const { conversation } = boot(server);
    await waitFor(() => expect(conversation().loaded).toBe(true));
    conversation().runtime.thread.composer.setText('Refused while stopping');
    await act(async () => {
      conversation().runtime.thread.composer.send();
      await Promise.resolve();
    });
    await waitFor(() => expect(server.calls.some((call) => call.method === 'POST' && call.key !== null)).toBe(true));
    act(() => { conversation().runtime.thread.cancelRun(); });
    await waitFor(() => expect(conversation().stopState).toBe('stopping'));
    expect(server.calls.some((call) => call.method === 'POST' && call.path.endsWith('/stop'))).toBe(false);

    await act(async () => {
      server.postGate?.resolve();
      await Promise.resolve();
    });
    await waitFor(() => expect(conversation().failure.kind).toBe('invalid'));
    expect(conversation().isRunning).toBe(false);
    expect(conversation().stopState).toBe('idle');
    expect(server.calls.some((call) => call.method === 'POST' && call.path.endsWith('/stop'))).toBe(false);
    expect(conversation().runtime.thread.getState().messages).toEqual([]);
  });

  it('Edits the accepted user message sourceId into a new sibling branch, retaining the old branch', async () => {
    const server = initialState();
    const { conversation } = boot(server);
    await waitFor(() => expect(conversation().loaded).toBe(true));
    await act(async () => {
      conversation().runtime.thread.append({
        role: 'user',
        content: [{ type: 'text', text: 'Edited question' }],
        parentId: null,
        sourceId: 'u1',
        runConfig: undefined,
        createdAt: new Date(),
        metadata: { custom: {} },
      });
      await Promise.resolve();
    });
    await waitFor(() => expect(server.stream).not.toBeNull());
    const editCall = server.calls.find((call) => call.method === 'POST' && call.path.endsWith('/u1/edit'));
    expect(editCall).toBeDefined();
    expect((editCall?.body as { parts: unknown[] }).parts).toEqual([{ type: 'text', text: 'Edited question' }]);
    expect(editCall?.key).not.toBeNull();
    const exported = conversation().runtime.thread.export().messages.map((entry) => entry.message.id);
    expect(exported).toEqual(expect.arrayContaining(['u1', 'a1', 'a2']));
    const state = conversation().runtime.thread.getState().messages;
    expect(state[0]?.role).toBe('user');
    expect(state[0]?.id).not.toBe('u1');
    expect(state[1]?.status).toEqual({ type: 'running' });
  });

  it('exposes no selection submission path and safely drops a retired selection part from accepted history', async () => {
    const server = initialState();
    const retiredType = ['selection', 'choice'].join('_');
    server.messages = server.messages.map((message) => (
      message.message_id === 'u1'
        ? {
            ...message,
            parts: [{
              type: retiredType,
              kind: 'vto.start',
              payload: { outfit_id: 'outfit-1' },
            }] as unknown as ChatMessageView['parts'],
          }
        : message
    ));
    const { conversation } = boot(server);
    await waitFor(() => expect(conversation().loaded).toBe(true));
    const visible = conversation().runtime.thread.getState().messages;
    expect(visible[0]?.role).toBe('user');
    expect(visible[0]?.content).toEqual([]);
    const result = conversation() as unknown as Record<string, unknown>;
    expect(Object.keys(result).filter((key) => /selection/i.test(key))).toEqual([]);
    expect(result[['send', 'Selection', 'Choice'].join('')]).toBeUndefined();
    expect(server.calls.some((call) => call.path.includes('/selection'))).toBe(false);
  });

  it('only offers the accepted default branch as actionable for cards', async () => {
    const server = initialState();
    // The accepted default is a2; a1 is a historical sibling.
    const actionPart = (actionId: string): ChatMessageView['parts'][number] => ({
      type: 'action',
      action_id: actionId,
      kind: 'vto.start',
      state: 'open',
      disclosed_cost: { credits: 1, label: 'one daily AI credit' },
      summary: 'Try the saved outfit.',
      legacy: false,
      effect_id: null,
    });
    server.messages = [
      textView('u1', 'user', 'Question'),
      view({
        message_id: 'a1', role: 'assistant', parent_id: 'u1', parts: [actionPart('act-history')],
        reply_id: 'r1', version: 2,
      }),
      view({
        message_id: 'a2', role: 'assistant', parent_id: 'u1', parts: [actionPart('act-default')],
        reply_id: 'r2', version: 2,
      }),
    ];
    server.defaultHeadId = 'a2';
    const { conversation } = boot(server);
    await waitFor(() => expect(conversation().loaded).toBe(true));
    expect([...conversation().actionableMessageIds].sort()).toEqual(['a2', 'u1']);
    expect(conversation().actionableMessageIds.has('a1')).toBe(false);
  });

  it('treats an unknown, foreign or deleted history handle as the flat not-found and reports the conversation missing', async () => {
    const server = new FakeServer();
    server.historyNotFound = true;
    const onMissing = vi.fn();
    const { conversation } = boot(server, onMissing);
    await waitFor(() => expect(onMissing).toHaveBeenCalledTimes(1));
    expect(conversation().runtime.thread.getState().messages).toEqual([]);
    expect(conversation().failure).toEqual({ kind: 'none' });
  });

  it('reports the initial existing-thread history read as loading until the accepted snapshot arrives', async () => {
    const server = initialState();
    const gate = deferred();
    server.historyGate = gate;
    const { conversation } = boot(server);
    await waitFor(() => expect(server.historyReads).toBe(1));
    expect(conversation().loaded).toBe(false);
    expect(conversation().runtime.thread.getState().isLoading).toBe(true);
    expect(conversation().runtime.thread.getState().messages).toEqual([]);

    gate.resolve();
    await waitFor(() => expect(conversation().loaded).toBe(true));
    expect(conversation().runtime.thread.getState().isLoading).toBe(false);
    expect(conversation().runtime.thread.getState().messages.map((message) => message.id).slice(0, 2))
      .toEqual(['u1', 'a2']);
  });

  it('surfaces failed and expired accepted replies through the reply-failure banner state', async () => {
    for (const status of ['failed', 'expired'] as const) {
      const server = new FakeServer();
      server.messages = [
        textView('u1', 'user', 'Question'),
        view({
          message_id: 'a1',
          role: 'assistant',
          parent_id: 'u1',
          status,
          parts: [{ type: 'text', text: 'Partial answer before failure' }],
          reply_id: 'r1',
          version: 2,
        }),
      ];
      server.defaultHeadId = 'a1';
      const { rendered, conversation } = boot(server);
      await waitFor(() => expect(conversation().loaded).toBe(true));
      expect(conversation().failure).toEqual({ kind: 'failed' });
      expect(conversation().runtime.thread.getState().messages.at(-1)?.status)
        .toEqual({ type: 'incomplete', reason: 'error' });
      expect(conversation().runtime.thread.getState().isSendDisabled).toBe(false);
      rendered.unmount();
    }
  });

  it('recomputes the failed-reply banner for the selected branch without false failure on a complete sibling', async () => {
    const server = initialState();
    server.messages = server.messages.map((message) => (
      message.message_id === 'a2' ? { ...message, status: 'failed' as const } : message
    ));
    const { rendered, conversation } = boot(server);
    await waitFor(() => expect(conversation().loaded).toBe(true));
    expect(conversation().runtime.thread.getState().messages.map((message) => message.id))
      .toEqual(['u1', 'a2']);
    expect(conversation().failure).toEqual({ kind: 'failed' });
    expect(conversation().runtime.thread.getState().isSendDisabled).toBe(false);

    fireEvent.click(rendered.container.querySelector('[data-gate-role="assistant"] [data-gate="prev"]')!);
    await waitFor(() => expect(conversation().runtime.thread.getState().messages.map((message) => message.id))
      .toEqual(['u1', 'a1']));
    expect(conversation().runtime.thread.getState().messages.at(-1)?.status)
      .toEqual({ type: 'complete', reason: 'stop' });
    expect(conversation().failure).toEqual({ kind: 'none' });
    expect(conversation().runtime.thread.getState().isSendDisabled).toBe(false);

    fireEvent.click(rendered.container.querySelector('[data-gate-role="assistant"] [data-gate="next"]')!);
    await waitFor(() => expect(conversation().runtime.thread.getState().messages.map((message) => message.id))
      .toEqual(['u1', 'a2']));
    expect(conversation().failure).toEqual({ kind: 'failed' });
    expect(conversation().runtime.thread.getState().isSendDisabled).toBe(false);
  });

  it('disables send for a hard client-version refusal while ordinary send failures remain retryable', async () => {
    const server = initialState();
    const { conversation } = boot(server);
    await waitFor(() => expect(conversation().loaded).toBe(true));
    server.postError = {
      status: 400,
      body: {
        error: 'CLIENT_VERSION_UNSUPPORTED',
        minimum_client_version: 29,
        received_client_version: 28,
      },
    };
    conversation().runtime.thread.composer.setText('Blocked by the version floor');
    await act(async () => {
      conversation().runtime.thread.composer.send();
      await Promise.resolve();
    });
    await waitFor(() => expect(conversation().failure).toMatchObject({ kind: 'refusal' }));
    expect(conversation().runtime.thread.getState().isSendDisabled).toBe(true);

    server.postError = { status: 400, body: { error: 'invalid_request' } };
    conversation().clearFailure();
    await waitFor(() => expect(conversation().runtime.thread.getState().isSendDisabled).toBe(false));
    conversation().runtime.thread.composer.setText('Ordinary retry');
    await act(async () => {
      conversation().runtime.thread.composer.send();
      await Promise.resolve();
    });
    await waitFor(() => expect(conversation().failure).toMatchObject({ kind: 'invalid' }));
    expect(conversation().runtime.thread.getState().isSendDisabled).toBe(false);
  });
});

describe('#580 assistant view identity through the admission handoff', () => {
  it('keeps one assistant root and its view id from working placeholder through accepted streaming in a new draft', async () => {
    await runSlowHandoffContinuity(true);
  });

  it('keeps one assistant root and its view id from working placeholder through accepted streaming in an existing conversation', async () => {
    await runSlowHandoffContinuity(false);
  });

  it('mounts the directly complete accepted reply once in a new draft', async () => {
    await runDirectCompleteHandoff(true);
  });

  it('mounts the directly complete accepted reply once in an existing conversation', async () => {
    await runDirectCompleteHandoff(false);
  });

  it('removes the projected working assistant on an admission refusal, restores the draft and sends no Stop', async () => {
    const server = initialState();
    const { conversation, container } = bootThread(server);
    await waitFor(() => expect(conversation().loaded).toBe(true));
    const initialRoots = new Set(assistantRoots(container));
    const postGate = deferred();
    server.postGate = postGate;
    server.postError = { status: 400, body: { error: 'invalid_request' } };
    await sendComposerMessage(conversation, 'Keep this draft');
    await waitFor(() => expect(server.calls.some((call) => call.method === 'POST' && call.key !== null)).toBe(true));
    await waitFor(() => expect(newAssistantRoot(container, initialRoots)).toBeTruthy());
    const root = newAssistantRoot(container, initialRoots)!;
    const requestKey = postRequestKey(server);
    const expectedViewId = expectedAssistantViewId(requestKey);
    expect(root.getAttribute('data-message-id')).toBe(expectedViewId);
    expect(root.querySelector('[data-slot="aui_assistant-message-indicator"]')).not.toBeNull();

    await act(async () => {
      postGate.resolve();
      await Promise.resolve();
    });
    await waitFor(() => expect(conversation().failure.kind).toBe('invalid'));
    await waitFor(() => expect(conversation().runtime.thread.composer.getState().text).toBe('Keep this draft'));
    expect(newAssistantRoot(container, initialRoots)).toBeUndefined();
    expect(assistantRoots(container)).toHaveLength(initialRoots.size);
    expect(optimisticUserIdOf(conversation())).toBeUndefined();
    expect(conversation().runtime.thread.getState().messages
      .some((message) => message.id === expectedViewId)).toBe(false);
    expect(conversation().runtime.thread.getState().messages.map((message) => message.id)).toEqual(['u1', 'a2']);
    expect(conversation().isRunning).toBe(false);
    expect(conversation().runtime.thread.getState().isLoading).toBe(false);
    expect(server.calls.filter((call) => call.method === 'POST')).toHaveLength(1);
    expect(server.calls.some((call) => call.path.endsWith('/stop'))).toBe(false);
    expect(conversation().runtime.thread.export().messages.some((item) => item.message.id === expectedViewId)).toBe(false);
  });

  it('removes the projected working assistant after an admission transport failure and preserves the request key', async () => {
    const server = initialState();
    const { conversation, container } = bootThread(server);
    await waitFor(() => expect(conversation().loaded).toBe(true));
    const initialRoots = new Set(assistantRoots(container));
    server.failAdmissions = 3;
    await sendComposerMessage(conversation, 'Lost admission');
    await waitFor(() => expect(newAssistantRoot(container, initialRoots)).toBeTruthy());
    const root = newAssistantRoot(container, initialRoots)!;
    const key = postRequestKey(server);
    expect(root.getAttribute('data-message-id')).toBe(expectedAssistantViewId(key));
    await waitFor(() => expect(conversation().failure.kind).toBe('disconnected'), { timeout: 5000 });
    await waitFor(() => expect(conversation().runtime.thread.composer.getState().text).toBe('Lost admission'));
    const posts = server.calls.filter((call) => call.method === 'POST');
    expect(posts).toHaveLength(3);
    expect(posts.every((call) => call.key === key)).toBe(true);
    expect(newAssistantRoot(container, initialRoots)).toBeUndefined();
    expect(assistantRoots(container)).toHaveLength(initialRoots.size);
    expect(optimisticUserIdOf(conversation())).toBeUndefined();
    expect(conversation().isRunning).toBe(false);
    expect(server.calls.some((call) => call.path.endsWith('/stop'))).toBe(false);
    expect(JSON.stringify(localStorage)).toContain(key);
  });

  it('keeps an accepted action card enabled after the view alias with accepted-id source and actionable ids', async () => {
    const server = initialState();
    const { conversation, container, actions, serviceExecute } = bootThread(server);
    await waitFor(() => expect(conversation().loaded).toBe(true));
    const postCommitGate = deferred();
    server.postCommitGate = postCommitGate;
    await sendComposerMessage(conversation, 'Try an outfit');
    await waitFor(() => expect(server.messages.length).toBe(5));
    const requestKey = postRequestKey(server);
    const expectedViewId = expectedAssistantViewId(requestKey);
    const { assistant: acceptedAssistant } = latestTurn(server);
    const actionId = '55555555-5555-4555-8555-555555555555';
    server.setMessage({
      ...acceptedAssistant,
      parts: [
        { type: 'text', text: 'Try this outfit.' },
        {
          type: 'action',
          action_id: actionId,
          kind: 'vto.start',
          state: 'open',
          disclosed_cost: { credits: 1, label: 'one daily AI credit' },
          summary: 'Try on the outfit.',
          legacy: false,
          effect_id: null,
        },
      ],
    });
    server.bump();
    await act(async () => {
      postCommitGate.resolve();
      await Promise.resolve();
    });
    await waitFor(() => expect(server.stream).not.toBeNull());
    await act(async () => {
      server.completeReply();
      await Promise.resolve();
    });
    await waitFor(() => expect(conversation().isRunning).toBe(false), { timeout: 5000 });
    await waitFor(() => expect(container.querySelector('[data-slot="stylist-action-card"]')).not.toBeNull());

    const card = container.querySelector('[data-slot="stylist-action-card"]');
    expect(card?.getAttribute('data-action-id')).toBe(actionId);
    const allow = Array.from(container.querySelectorAll('button'))
      .find((button) => button.textContent?.trim() === 'Allow');
    const deny = Array.from(container.querySelectorAll('button'))
      .find((button) => button.textContent?.trim() === 'Deny');
    expect(allow).toBeDefined();
    expect(deny).toBeDefined();
    expect(allow).not.toBeDisabled();
    expect(deny).not.toBeDisabled();
    const message = conversation().runtime.thread.getState().messages.at(-1);
    expect(message?.id).toBe(expectedViewId);
    const actionPart = message?.content.find((part) => part.type === 'tool-call'
      && part.toolName === 'anywear.action') as { args?: Record<string, unknown> } | undefined;
    expect(actionPart?.args?.source_message_id).toBe(acceptedAssistant.message_id);
    expect(actionPart?.args?.source_message_id).not.toBe(expectedViewId);
    expect(conversation().actionableMessageIds.has(acceptedAssistant.message_id)).toBe(true);
    expect(conversation().actionableMessageIds.has(expectedViewId)).toBe(false);
    expect(conversation().actionableMessageIds.has('a1')).toBe(false);
    expect(actions.allow).not.toHaveBeenCalled();
    expect(actions.deny).not.toHaveBeenCalled();
    expect(actions.recordSubmitted).not.toHaveBeenCalled();
    expect(serviceExecute).not.toHaveBeenCalled();

    const reads = server.historyReads;
    act(() => { conversation().refreshHistory(); });
    await waitFor(() => expect(server.historyReads).toBe(reads + 1));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(container.querySelector('[data-slot="stylist-action-card"]')?.getAttribute('data-action-id')).toBe(actionId);
    expect(allow?.isConnected).toBe(true);
    expect(allow).not.toBeDisabled();
    expect(actions.allow).not.toHaveBeenCalled();
    expect(actions.deny).not.toHaveBeenCalled();
    expect(serviceExecute).not.toHaveBeenCalled();
  });

  it('excludes the pending placeholder from export/copy and exports the stable view id until a full reload', async () => {
    const server = initialState();
    const first = bootThread(server);
    await waitFor(() => expect(first.conversation().loaded).toBe(true));
    const initialRoots = new Set(assistantRoots(first.container));
    const postCommitGate = deferred();
    server.postCommitGate = postCommitGate;
    await sendComposerMessage(first.conversation, 'Export question');
    await waitFor(() => expect(server.messages.length).toBe(5));
    const requestKey = postRequestKey(server);
    const expectedViewId = expectedAssistantViewId(requestKey);
    const { user: acceptedUser, assistant: acceptedAssistant } = latestTurn(server);
    await waitFor(() => expect(newAssistantRoot(first.container, initialRoots)).toBeTruthy());
    const root = newAssistantRoot(first.container, initialRoots)!;
    expect(root.getAttribute('data-message-id')).toBe(expectedViewId);

    // Pending window: visible placeholder is flagged optimistic, so export
    // excludes it and the assistant action bar (Copy/Export) is hidden.
    const pendingVisible = first.conversation().runtime.thread.getState().messages.at(-1);
    expect(pendingVisible?.id).toBe(expectedViewId);
    expect(pendingVisible?.metadata.isOptimistic).toBe(true);
    const pendingExport = first.conversation().runtime.thread.export().messages;
    expect(pendingExport.some((item) => item.message.id === expectedViewId)).toBe(false);
    expect(pendingExport.some((item) => item.message.metadata.isOptimistic)).toBe(false);
    expect(first.container.querySelector('.aui-assistant-action-bar-root')).toBeNull();

    await act(async () => {
      postCommitGate.resolve();
      await Promise.resolve();
    });
    await waitFor(() => expect(server.stream).not.toBeNull());
    await act(async () => {
      server.completeReply('complete', null, 'Exported answer');
      await Promise.resolve();
    });
    await waitFor(() => expect(first.conversation().isRunning).toBe(false), { timeout: 5000 });
    await waitFor(() => expect(root.textContent).toContain('Exported answer'));
    expect(newAssistantRoot(first.container, initialRoots)).toBe(root);
    expect(root.getAttribute('data-message-id')).toBe(expectedViewId);
    const settledExport = first.conversation().runtime.thread.export().messages;
    const exportedAssistant = settledExport.find((item) => item.message.id === expectedViewId);
    expect(exportedAssistant).toBeDefined();
    expect(exportedAssistant?.message.metadata.isOptimistic).not.toBe(true);
    expect(JSON.stringify(exportedAssistant?.message.content)).toContain('Exported answer');
    expect(settledExport.some((item) => item.message.id === acceptedAssistant.message_id)).toBe(false);
    expect(settledExport.some((item) => item.message.id === acceptedUser.message_id)).toBe(false);
    expect(first.container.querySelector('.aui-assistant-action-bar-root')).not.toBeNull();
    expect(Array.from(first.container.querySelectorAll('button'))
      .some((button) => button.textContent?.trim() === 'Copy')).toBe(true);

    // A full page reload is a fresh mount under accepted server ids: no POST,
    // no alias, and the accepted ids are rendered/exported again.
    const postsBeforeReload = server.calls.filter((call) => call.method === 'POST').length;
    first.rendered.unmount();
    const second = bootThread(server);
    await waitFor(() => expect(second.conversation().loaded).toBe(true));
    await waitFor(() => expect(second.conversation().runtime.thread.getState().messages.at(-1)?.id)
      .toBe(acceptedAssistant.message_id));
    expect(second.conversation().runtime.thread.getState().messages.map((message) => message.id))
      .toEqual(['u1', 'a2', acceptedUser.message_id, acceptedAssistant.message_id]);
    expect(assistantRoots(second.container).some((assistantRoot) =>
      assistantRoot.getAttribute('data-message-id') === acceptedAssistant.message_id)).toBe(true);
    expect(assistantRoots(second.container).some((assistantRoot) =>
      assistantRoot.getAttribute('data-message-id') === expectedViewId)).toBe(false);
    const reloadedExport = second.conversation().runtime.thread.export().messages.map((item) => item.message.id);
    expect(reloadedExport).toEqual(expect.arrayContaining([acceptedUser.message_id, acceptedAssistant.message_id]));
    expect(reloadedExport).not.toContain(expectedViewId);
    expect(server.calls.filter((call) => call.method === 'POST').length).toBe(postsBeforeReload);
    expect(second.conversation().runtime.thread.getState().messages
      .some((message) => message.id.startsWith('optimistic'))).toBe(false);
  });

  it('keeps two consecutive turns on distinct stable view ids and sends the accepted assistant as parent_id', async () => {
    const server = initialState();
    const { conversation, container } = bootThread(server);
    await waitFor(() => expect(conversation().loaded).toBe(true));
    const initialRoots = new Set(assistantRoots(container));

    await sendComposerMessage(conversation, 'First new question');
    await waitFor(() => expect(server.stream).not.toBeNull());
    const key1 = postRequestKey(server);
    const viewId1 = expectedAssistantViewId(key1);
    const turn1 = latestTurn(server);
    await act(async () => {
      server.completeReply('complete', null, 'First answer');
      await Promise.resolve();
    });
    await waitFor(() => expect(conversation().isRunning).toBe(false), { timeout: 5000 });
    const root1 = newAssistantRoot(container, initialRoots);
    expect(root1?.getAttribute('data-message-id')).toBe(viewId1);
    const rootsAfterFirst = new Set(assistantRoots(container));

    const secondGate = deferred();
    server.postCommitGate = secondGate;
    await sendComposerMessage(conversation, 'Second new question');
    await waitFor(() => expect(server.messages.length).toBe(7));
    const keys = server.calls
      .filter((call) => call.method === 'POST' && call.key !== null
        && call.path === `/chat/threads/${THREAD}/messages`)
      .map((call) => call.key as string);
    const key2 = keys.at(-1);
    if (key2 === undefined) throw new Error('the second admission key was not observed');
    expect(key2).not.toBe(key1);
    const viewId2 = expectedAssistantViewId(key2);
    expect(viewId2).not.toBe(viewId1);
    const secondPost = server.calls.filter((call) => call.method === 'POST'
      && call.path === `/chat/threads/${THREAD}/messages`).at(-1);
    expect((secondPost?.body as { parent_id?: string | null } | null)?.parent_id)
      .toBe(turn1.assistant.message_id);
    await waitFor(() => expect(assistantRoots(container)).toHaveLength(rootsAfterFirst.size + 1));
    const root2 = assistantRoots(container).find((root) => !rootsAfterFirst.has(root));
    expect(root2).toBeDefined();
    expect(root2?.getAttribute('data-message-id')).toBe(viewId2);
    expect(newAssistantRoot(container, initialRoots)).toBe(root1);
    expect(root1?.isConnected).toBe(true);

    await act(async () => {
      secondGate.resolve();
      await Promise.resolve();
    });
    await waitFor(() => expect(server.streamRequests).toBeGreaterThanOrEqual(2));
    const turn2 = latestTurn(server);
    await act(async () => {
      server.completeReply('complete', null, 'Second answer');
      await Promise.resolve();
    });
    await waitFor(() => expect(conversation().isRunning).toBe(false), { timeout: 5000 });
    await waitFor(() => expect(root2?.textContent).toContain('Second answer'));
    expect(newAssistantRoot(container, initialRoots)).toBe(root1);
    expect(root1?.getAttribute('data-message-id')).toBe(viewId1);
    expect(root2?.getAttribute('data-message-id')).toBe(viewId2);
    const stateMessages = conversation().runtime.thread.getState().messages;
    expect(stateMessages.map((message) => message.id)).toEqual([
      'u1',
      'a2',
      `optimistic:${key1}`,
      viewId1,
      `optimistic:${key2}`,
      viewId2,
    ]);
    const exported = conversation().runtime.thread.export().messages;
    const exportedSecond = exported.find((item) => item.message.id === viewId2);
    expect(exportedSecond?.parentId).toBe(`optimistic:${key2}`);
    const exportedSecondUser = exported.find((item) => item.message.id === `optimistic:${key2}`);
    expect(exportedSecondUser?.parentId).toBe(viewId1);
    expect(exported.some((item) => item.message.id === turn1.assistant.message_id)).toBe(false);
    expect(exported.some((item) => item.message.id === turn2.assistant.message_id)).toBe(false);
    expect(conversation().actionableMessageIds.has(turn1.assistant.message_id)).toBe(true);
    expect(conversation().actionableMessageIds.has(turn2.assistant.message_id)).toBe(true);
  });

  it('maps failed and expired accepted replies through the same view alias', async () => {
    for (const status of ['failed', 'expired'] as const) {
      const server = initialState();
      const { conversation, container, rendered } = bootThread(server);
      await waitFor(() => expect(conversation().loaded).toBe(true));
      const initialRoots = new Set(assistantRoots(container));
      const postCommitGate = deferred();
      server.postCommitGate = postCommitGate;
      await sendComposerMessage(conversation, `${status} question`);
      await waitFor(() => expect(server.messages.length).toBe(5));
      const requestKey = postRequestKey(server);
      const expectedViewId = expectedAssistantViewId(requestKey);
      await waitFor(() => expect(newAssistantRoot(container, initialRoots)).toBeTruthy());
      const root = newAssistantRoot(container, initialRoots)!;
      expect(root.getAttribute('data-message-id')).toBe(expectedViewId);
      const { assistant: acceptedAssistant } = latestTurn(server);
      server.setMessage({
        ...acceptedAssistant,
        status,
        parts: [{ type: 'text', text: `${status} partial answer` }],
        error_code: status === 'expired' ? 'expired' : null,
      });
      server.bump();
      await act(async () => {
        postCommitGate.resolve();
        await Promise.resolve();
      });
      await waitFor(() => expect(conversation().failure.kind).toBe('failed'), { timeout: 5000 });
      await waitFor(() => expect(newAssistantRoot(container, initialRoots)?.textContent)
        .toContain(`${status} partial answer`));
      const afterRoot = newAssistantRoot(container, initialRoots);
      expect(afterRoot, `the ${status} accepted reply replaced the assistant root`).toBe(root);
      expect(afterRoot?.getAttribute('data-message-id')).toBe(expectedViewId);
      expect(conversation().isRunning).toBe(false);
      expect(root.querySelector('[data-slot="aui_assistant-message-indicator"]')).toBeNull();
      expect(conversation().runtime.thread.getState().messages.at(-1)?.status)
        .toEqual({ type: 'incomplete', reason: 'error' });
      expect(conversation().actionableMessageIds.has(acceptedAssistant.message_id)).toBe(true);
      act(() => { conversation().clearFailure(); });
      await waitFor(() => expect(conversation().failure.kind).toBe('none'));
      expect(newAssistantRoot(container, initialRoots)).toBe(root);
      rendered.unmount();
    }
  });

  it('matches the pinned runtime placeholder for pre-history Stop rollback and draft restoration', async () => {
    // Control: the pinned runtime minting its own optimistic placeholder.
    let nativeRuntime: AssistantRuntime | null = null;
    const nativeCancel = vi.fn();
    const native = render(
      <NativePlaceholderProbe
        text="Stop before receipt"
        onRuntime={(runtime) => { nativeRuntime = runtime; }}
        onCancel={nativeCancel}
      />,
    );
    await waitFor(() => expect(nativeRuntime?.thread.getState().messages.at(-1)?.role).toBe('assistant'));
    const nativeVisible = nativeRuntime!.thread.getState().messages;
    expect(nativeVisible.at(-1)?.metadata.isOptimistic).toBe(true);
    expect(nativeRuntime!.thread.export().messages
      .some((item) => item.message.metadata.isOptimistic)).toBe(false);
    act(() => { nativeRuntime!.thread.cancelRun(); });
    expect(nativeCancel).toHaveBeenCalledTimes(1);
    expect(nativeRuntime!.thread.getState().messages).toEqual([]);
    expect(nativeRuntime!.thread.composer.getState().text).toBe('Stop before receipt');
    const nativeExport = nativeRuntime!.thread.export().messages;
    expect(nativeExport.some((item) => item.message.metadata.isOptimistic)).toBe(false);
    native.unmount();

    // Flagged host placeholder through the real hook and production thread.
    const server = new FakeServer();
    const onAdmitted = vi.fn();
    const { conversation, container, serviceExecute } = bootThread(server, { isDraft: true, onAdmitted });
    await waitFor(() => expect(conversation().loaded).toBe(true));
    const postCommitGate = deferred();
    server.postCommitGate = postCommitGate;
    await sendComposerMessage(conversation, 'Stop before receipt');
    await waitFor(() => expect(server.messages.length).toBe(2));
    await waitFor(() => expect(assistantRoots(container)).toHaveLength(1));
    const root = assistantRoots(container)[0]!;
    const requestKey = postRequestKey(server);
    const expectedViewId = expectedAssistantViewId(requestKey);
    expect(root.getAttribute('data-message-id')).toBe(expectedViewId);
    const { assistant: acceptedAssistant } = latestTurn(server);
    expect(acceptedAssistant.reply_id).not.toBe(acceptedAssistant.message_id);
    const pendingVisible = conversation().runtime.thread.getState().messages.at(-1);
    expect(pendingVisible?.metadata.isOptimistic).toBe(true);
    expect(conversation().runtime.thread.export().messages
      .some((item) => item.message.id === expectedViewId)).toBe(false);
    expect(conversation().runtime.thread.export().messages
      .some((item) => item.message.metadata.isOptimistic)).toBe(false);

    act(() => { conversation().runtime.thread.cancelRun(); });
    await waitFor(() => expect(conversation().stopState).toBe('stopping'));
    expect(conversation().runtime.thread.getState().messages).toEqual([]);
    expect(conversation().runtime.thread.composer.getState().text).toBe('Stop before receipt');
    expect(server.calls.some((call) => call.method === 'POST' && call.path.endsWith('/stop'))).toBe(false);

    // The receipt then posts one Stop to the admitted reply's real reply id.
    await act(async () => {
      postCommitGate.resolve();
      await Promise.resolve();
    });
    await waitFor(() => expect(server.calls.some((call) => call.method === 'POST'
      && call.path.endsWith('/stop'))).toBe(true));
    const stopCalls = server.calls.filter((call) => call.method === 'POST' && call.path.endsWith('/stop'));
    expect(stopCalls).toHaveLength(1);
    expect(stopCalls[0]?.path).toBe(`/chat/replies/${acceptedAssistant.reply_id}/stop`);
    await waitFor(() => expect(conversation().isRunning).toBe(false), { timeout: 5000 });
    await waitFor(() => expect(conversation().stopState).toBe('idle'));
    const finalRoot = assistantRoots(container)[0];
    expect(finalRoot?.getAttribute('data-message-id')).toBe(expectedViewId);
    expect(conversation().runtime.thread.getState().messages.at(-1)?.status)
      .toEqual({ type: 'incomplete', reason: 'cancelled' });
    expect(conversation().runtime.thread.getState().messages.map((message) => message.id))
      .toEqual([`optimistic:${requestKey}`, expectedViewId]);
    expect(conversation().actionableMessageIds.has(acceptedAssistant.message_id)).toBe(true);
    expect(serviceExecute).not.toHaveBeenCalled();
  });

  it('keeps a Stop POST failure retryable without cancelling a Service effect', async () => {
    const server = new FakeServer();
    server.messages = [
      textView('u1', 'user', 'Question'),
      textView('a1', 'assistant', 'Partial answer', {
        parent_id: 'u1',
        status: 'running',
        reply_id: 'r1',
        version: 2,
      }),
    ];
    server.defaultHeadId = 'a1';
    const { conversation, serviceExecute } = bootThread(server);
    await waitFor(() => expect(server.stream).not.toBeNull());
    server.stopError = { status: 503, body: { error: 'unavailable' } };
    act(() => { conversation().runtime.thread.cancelRun(); });
    await waitFor(() => expect(conversation().stopState).toBe('failed'));
    expect(conversation().failure.kind).not.toBe('none');
    expect(server.calls.filter((call) => call.method === 'POST' && call.path.endsWith('/stop'))).toHaveLength(1);
    server.stopError = null;
    act(() => { conversation().runtime.thread.cancelRun(); });
    await waitFor(() => expect(conversation().isRunning).toBe(false), { timeout: 5000 });
    await waitFor(() => expect(conversation().stopState).toBe('idle'));
    const stopCalls = server.calls.filter((call) => call.method === 'POST' && call.path.endsWith('/stop'));
    expect(stopCalls).toHaveLength(2);
    expect(conversation().runtime.thread.getState().messages.at(-1)?.status)
      .toEqual({ type: 'incomplete', reason: 'cancelled' });
    expect(serviceExecute).not.toHaveBeenCalled();
  });

  it('fences a refresh begun before send so it cannot publish while admission is pending', async () => {
    const server = initialState();
    const { conversation, container } = bootThread(server);
    await waitFor(() => expect(conversation().loaded).toBe(true));
    const initialRoots = new Set(assistantRoots(container));
    const staleGate = deferred();
    server.historyGates.push(staleGate);
    act(() => { conversation().refreshHistory(); });
    await waitFor(() => expect(server.historyReads).toBe(2));
    const postGate = deferred();
    server.postGate = postGate;
    await sendComposerMessage(conversation, 'Fenced refresh question');
    await waitFor(() => expect(server.calls.some((call) => call.method === 'POST' && call.key !== null)).toBe(true));
    await waitFor(() => expect(newAssistantRoot(container, initialRoots)).toBeTruthy());
    const root = newAssistantRoot(container, initialRoots)!;
    const requestKey = postRequestKey(server);
    const expectedViewId = expectedAssistantViewId(requestKey);
    await act(async () => {
      staleGate.resolve();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(optimisticUserIdOf(conversation())).toBe(`optimistic:${requestKey}`);
    expect(newAssistantRoot(container, initialRoots)).toBe(root);
    expect(root.getAttribute('data-message-id')).toBe(expectedViewId);
    expect(conversation().isRunning).toBe(true);
    expect(conversation().runtime.thread.getState().isLoading).toBe(false);
    expect(conversation().runtime.thread.getState().messages.map((message) => message.id))
      .toEqual(['u1', 'a2', `optimistic:${requestKey}`, expectedViewId]);

    await act(async () => {
      postGate.resolve();
      await Promise.resolve();
    });
    await waitFor(() => expect(server.stream).not.toBeNull());
    await act(async () => {
      server.completeReply('complete', null, 'Fenced final');
      await Promise.resolve();
    });
    await waitFor(() => expect(conversation().isRunning).toBe(false), { timeout: 5000 });
    expect(newAssistantRoot(container, initialRoots)).toBe(root);
  });

  it('defers a post-staging reconnect read while the post-receipt admission read owns the state', async () => {
    const server = initialState();
    const { conversation, container } = bootThread(server);
    await waitFor(() => expect(conversation().loaded).toBe(true));
    const initialRoots = new Set(assistantRoots(container));
    const postCommitGate = deferred();
    server.postCommitGate = postCommitGate;
    await sendComposerMessage(conversation, 'Reconnect during admission');
    await waitFor(() => expect(server.messages.length).toBe(5));
    await waitFor(() => expect(newAssistantRoot(container, initialRoots)).toBeTruthy());
    const root = newAssistantRoot(container, initialRoots)!;
    const requestKey = postRequestKey(server);
    const expectedViewId = expectedAssistantViewId(requestKey);
    const reconnectGate = deferred();
    server.historyGates.push(reconnectGate);
    const readsBeforeReconnect = server.historyReads;
    act(() => { conversation().reconnect(); });
    await waitFor(() => expect(server.historyReads).toBe(readsBeforeReconnect + 1));
    expect(conversation().runtime.thread.getState().isLoading).toBe(true);
    expect(optimisticUserIdOf(conversation())).toBe(`optimistic:${requestKey}`);
    expect(newAssistantRoot(container, initialRoots)).toBe(root);

    await act(async () => {
      postCommitGate.resolve();
      await Promise.resolve();
    });
    await waitFor(() => expect(server.stream).not.toBeNull());
    await waitFor(() => expect(conversation().runtime.thread.getState().isLoading).toBe(false));
    expect(newAssistantRoot(container, initialRoots)).toBe(root);
    expect(root.getAttribute('data-message-id')).toBe(expectedViewId);

    const readsBeforeDrain = server.historyReads;
    await act(async () => {
      reconnectGate.resolve();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(server.historyReads).toBe(readsBeforeDrain);
    expect(newAssistantRoot(container, initialRoots)).toBe(root);
    expect(conversation().isRunning).toBe(true);
    expect(conversation().runtime.thread.getState().messages.at(-1)?.id).toBe(expectedViewId);
    await act(async () => {
      server.completeReply('complete', null, 'Reconnect final');
      await Promise.resolve();
    });
    await waitFor(() => expect(conversation().isRunning).toBe(false), { timeout: 5000 });
    expect(conversation().runtime.thread.getState().isSendDisabled).toBe(false);
    expect(conversation().runtime.thread.getState().isLoading).toBe(false);
    expect(newAssistantRoot(container, initialRoots)).toBe(root);
  });

  it('never lets a pre-receipt read publish after the receipt while Stop is held', async () => {
    const server = initialState();
    const { conversation, container } = bootThread(server);
    await waitFor(() => expect(conversation().loaded).toBe(true));
    const initialRoots = new Set(assistantRoots(container));
    const staleGate = deferred();
    server.historyGates.push(staleGate);
    const readsBeforeStale = server.historyReads;
    act(() => { conversation().refreshHistory(); });
    await waitFor(() => expect(server.historyReads).toBe(readsBeforeStale + 1));
    const postCommitGate = deferred();
    server.postCommitGate = postCommitGate;
    const stopGate = deferred();
    server.stopGate = stopGate;
    await sendComposerMessage(conversation, 'Stale read stop');
    await waitFor(() => expect(server.messages.length).toBe(5));
    await waitFor(() => expect(newAssistantRoot(container, initialRoots)).toBeTruthy());
    const requestKey = postRequestKey(server);
    const expectedViewId = expectedAssistantViewId(requestKey);
    const { user: acceptedUser, assistant: acceptedAssistant } = latestTurn(server);

    act(() => { conversation().runtime.thread.cancelRun(); });
    await waitFor(() => expect(conversation().stopState).toBe('stopping'));
    await waitFor(() => expect(conversation().runtime.thread.composer.getState().text).toBe('Stale read stop'));
    expect(newAssistantRoot(container, initialRoots)).toBeUndefined();

    await act(async () => {
      postCommitGate.resolve();
      await Promise.resolve();
    });
    await waitFor(() => expect(server.calls.some((call) => call.method === 'POST'
      && call.path.endsWith('/stop'))).toBe(true));
    const stopCall = server.calls.find((call) => call.method === 'POST' && call.path.endsWith('/stop'));
    expect(stopCall?.path).toBe(`/chat/replies/${acceptedAssistant.reply_id}/stop`);
    expect(acceptedAssistant.reply_id).not.toBe(acceptedAssistant.message_id);

    // The stale read resolves with current server data while the Stop POST is
    // held; it began before the receipt and must not publish.
    await act(async () => {
      staleGate.resolve();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    const visibleIds = conversation().runtime.thread.getState().messages.map((message) => message.id);
    expect(visibleIds).not.toContain(acceptedAssistant.message_id);
    expect(visibleIds).not.toContain(acceptedUser.message_id);
    expect(conversation().isRunning).toBe(true);
    expect(conversation().stopState).toBe('stopping');
    expect(conversation().runtime.thread.composer.getState().text).toBe('Stale read stop');

    await act(async () => {
      stopGate.resolve();
      await Promise.resolve();
    });
    await waitFor(() => expect(conversation().isRunning).toBe(false), { timeout: 5000 });
    await waitFor(() => expect(conversation().stopState).toBe('idle'));
    await waitFor(() => expect(newAssistantRoot(container, initialRoots)?.getAttribute('data-message-id'))
      .toBe(expectedViewId));
    const finalMessages = conversation().runtime.thread.getState().messages;
    expect(finalMessages.at(-1)?.status).toEqual({ type: 'incomplete', reason: 'cancelled' });
    expect(finalMessages.some((message) => message.id === acceptedAssistant.message_id)).toBe(false);
    expect(finalMessages.some((message) => message.id === acceptedUser.message_id)).toBe(false);
    expect(server.calls.filter((call) => call.method === 'POST' && call.path.endsWith('/stop'))).toHaveLength(1);
  });

  it('keeps an existing-conversation 404 terminal under the fence and leaves the draft 404 path unchanged', async () => {
    const server = initialState();
    const onMissing = vi.fn();
    const { conversation, container } = bootThread(server, { onMissingThread: onMissing });
    await waitFor(() => expect(conversation().loaded).toBe(true));
    const initialRoots = new Set(assistantRoots(container));
    const postGate = deferred();
    server.postGate = postGate;
    await sendComposerMessage(conversation, 'Missing under fence');
    await waitFor(() => expect(server.calls.some((call) => call.method === 'POST' && call.key !== null)).toBe(true));
    await waitFor(() => expect(newAssistantRoot(container, initialRoots)).toBeTruthy());
    server.historyNotFound = true;
    act(() => { conversation().refreshHistory(); });
    await waitFor(() => expect(onMissing).toHaveBeenCalledTimes(1));
    expect(conversation().runtime.thread.getState().isLoading).toBe(false);
    expect(conversation().isRunning).toBe(false);
    expect(optimisticUserIdOf(conversation())).toBeUndefined();
    expect(newAssistantRoot(container, initialRoots)).toBeUndefined();
    server.postError = { status: 400, body: { error: 'invalid_request' } };
    await act(async () => {
      postGate.resolve();
      await Promise.resolve();
    });
    await waitFor(() => expect(conversation().failure.kind).toBe('invalid'));
    expect(onMissing).toHaveBeenCalledTimes(1);

    // Draft 404 keeps its existing behavior: no missing-thread callback and
    // the draft clears to the empty loaded state.
    const draftServer = new FakeServer();
    draftServer.historyNotFound = true;
    const draftMissing = vi.fn();
    const draft = bootThread(draftServer, { isDraft: true, onMissingThread: draftMissing });
    await waitFor(() => expect(draft.conversation().loaded).toBe(true));
    act(() => { draft.conversation().refreshHistory(); });
    await waitFor(() => expect(draftServer.historyReads).toBe(1));
    await waitFor(() => expect(draft.conversation().runtime.thread.getState().isLoading).toBe(false));
    expect(draftMissing).not.toHaveBeenCalled();
    expect(draft.conversation().runtime.thread.getState().messages).toEqual([]);
    expect(draft.conversation().runtime.thread.getState().isSendDisabled).toBe(false);
  });

  it('coalesces deferred existing-thread revalidation and runs it after an admission refusal', async () => {
    const server = initialState();
    const { conversation, container, serviceExecute } = bootThread(server);
    await waitFor(() => expect(conversation().loaded).toBe(true));
    const initialRoots = new Set(assistantRoots(container));
    const acceptedRoot = assistantRoots(container)[0]!;
    const postGate = deferred();
    server.postGate = postGate;
    server.postError = { status: 400, body: { error: 'invalid_request' } };
    await sendComposerMessage(conversation, 'Deferred refresh on refusal');
    await waitFor(() => expect(server.calls.some((call) => call.method === 'POST' && call.key !== null)).toBe(true));
    await waitFor(() => expect(newAssistantRoot(container, initialRoots)).toBeTruthy());
    const root = newAssistantRoot(container, initialRoots)!;
    const requestKey = postRequestKey(server);
    const expectedViewId = expectedAssistantViewId(requestKey);
    const readsBefore = server.historyReads;
    const gateOne = deferred();
    const gateTwo = deferred();
    server.historyGates.push(gateOne, gateTwo);
    act(() => {
      conversation().refreshHistory();
      conversation().refreshHistory();
    });
    await waitFor(() => expect(server.historyReads).toBe(readsBefore + 2));
    await act(async () => {
      gateOne.resolve();
      gateTwo.resolve();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(optimisticUserIdOf(conversation())).toBe(`optimistic:${requestKey}`);
    expect(newAssistantRoot(container, initialRoots)).toBe(root);
    expect(root.getAttribute('data-message-id')).toBe(expectedViewId);
    expect(conversation().isRunning).toBe(true);
    const postsBefore = server.calls.filter((call) => call.method === 'POST').length;

    await act(async () => {
      postGate.resolve();
      await Promise.resolve();
    });
    await waitFor(() => expect(conversation().failure.kind).toBe('invalid'));
    await waitFor(() => expect(server.historyReads).toBe(readsBefore + 3));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(server.historyReads).toBe(readsBefore + 3);
    expect(server.calls.filter((call) => call.method === 'POST').length).toBe(postsBefore);
    expect(server.calls.some((call) => call.path.endsWith('/stop'))).toBe(false);
    await waitFor(() => expect(conversation().runtime.thread.getState().isLoading).toBe(false));
    expect(conversation().runtime.thread.getState().isSendDisabled).toBe(false);
    expect(conversation().runtime.thread.composer.getState().text).toBe('Deferred refresh on refusal');
    expect(conversation().runtime.thread.getState().messages.map((message) => message.id))
      .toEqual(['u1', 'a2']);
    expect(optimisticUserIdOf(conversation())).toBeUndefined();
    expect(newAssistantRoot(container, initialRoots)).toBeUndefined();
    expect(conversation().actionableMessageIds.has('u1')).toBe(true);
    expect(conversation().actionableMessageIds.has('a2')).toBe(true);
    expect(conversation().actionableMessageIds.has('a1')).toBe(false);
    expect(acceptedRoot.isConnected).toBe(true);
    expect(serviceExecute).not.toHaveBeenCalled();
  });

  it('never renames already-rendered accepted rows on a duplicate lost-ACK receipt with a queued pre-history Stop', async () => {
    const server = new FakeServer();
    server.messages = [
      textView('u0', 'user', 'Initial question'),
      textView('a0', 'assistant', 'Initial answer', {
        parent_id: 'u0',
        reply_id: 'r0',
        version: 2,
      }),
    ];
    server.defaultHeadId = 'a0';
    const first = bootThread(server);
    await waitFor(() => expect(first.conversation().loaded).toBe(true));

    // The first send commits on the server but every response is lost.
    server.failAdmissions = 3;
    await sendComposerMessage(first.conversation, 'Lost ACK question');
    await waitFor(() => expect(first.conversation().failure.kind).toBe('disconnected'), { timeout: 5000 });
    const failedPosts = server.calls.filter((call) => call.method === 'POST'
      && call.path === `/chat/threads/${THREAD}/messages`);
    expect(failedPosts).toHaveLength(3);
    const requestKey = failedPosts[0]?.key;
    if (requestKey === null || requestKey === undefined) throw new Error('the lost-ACK request key is missing');
    expect(failedPosts.every((call) => call.key === requestKey)).toBe(true);
    const committed = latestTurn(server);
    expect(committed.user.message_id).not.toBe('u0');
    expect(committed.assistant.message_id).not.toBe('a0');
    expect(committed.assistant.reply_id).not.toBe(committed.assistant.message_id);

    // A full reload renders the accepted turn under its accepted ids: a failed
    // reply is not a completed-memory checkpoint, so the same explicit send
    // still resolves its parent to a0 and reuses the persisted request key.
    server.setMessage({
      ...committed.assistant,
      status: 'failed',
      error_code: 'failed',
      parts: [{ type: 'text', text: 'Failed accepted reply' }],
    });
    server.bump();
    first.rendered.unmount();
    const { conversation, container, serviceExecute } = bootThread(server);
    await waitFor(() => expect(conversation().loaded).toBe(true));
    await waitFor(() => expect(conversation().runtime.thread.getState().messages.map((message) => message.id))
      .toEqual(['u0', 'a0', committed.user.message_id, committed.assistant.message_id]));
    expect(conversation().runtime.thread.getState().messages
      .some((message) => message.id.startsWith('optimistic'))).toBe(false);
    expect(container.querySelector(
      `[data-slot="aui_assistant-message-root"][data-message-id="${committed.assistant.message_id}"]`,
    )).not.toBeNull();

    const postCommitGate = deferred();
    server.postCommitGate = postCommitGate;
    await sendComposerMessage(conversation, 'Lost ACK question');
    await waitFor(() => expect(server.calls.filter((call) => call.method === 'POST'
      && call.path === `/chat/threads/${THREAD}/messages`)).toHaveLength(4));
    const resendPost = server.calls.filter((call) => call.method === 'POST'
      && call.path === `/chat/threads/${THREAD}/messages`).at(-1);
    expect(resendPost?.key).toBe(requestKey);
    const optimisticUserId = `optimistic:${requestKey}`;
    const assistantViewId = expectedAssistantViewId(requestKey);
    await waitFor(() => expect(conversation().runtime.thread.getState().messages.some((message) =>
      message.id === assistantViewId)).toBe(true));

    // All ids stay unique; the accepted assistant is still its own accepted
    // row and the flagged placeholder is only a distinct temporary view row.
    const duringIds = conversation().runtime.thread.getState().messages.map((message) => message.id);
    expect(new Set(duringIds).size).toBe(duringIds.length);
    expect(duringIds).toEqual(['u0', 'a0', optimisticUserId, assistantViewId]);
    expect(committed.assistant.message_id).not.toBe(assistantViewId);
    const duringExport = conversation().runtime.thread.export().messages;
    const duringExportIds = duringExport.map((item) => item.message.id);
    expect(new Set(duringExportIds).size).toBe(duringExportIds.length);
    expect(duringExportIds).toEqual(expect.arrayContaining([
      'u0',
      'a0',
      committed.user.message_id,
      committed.assistant.message_id,
      optimisticUserId,
    ]));
    expect(duringExportIds).not.toContain(assistantViewId);
    const exportedAcceptedAssistant = duringExport.find((item) =>
      item.message.id === committed.assistant.message_id);
    expect(JSON.stringify(exportedAcceptedAssistant?.message.content)).toContain('Failed accepted reply');
    expect(duringExport.some((item) => item.message.metadata.isOptimistic === true)).toBe(false);

    // Stop is queued before the receipt (the accepted failed reply is not an
    // active reply). The pinned runtime rolls the optimistic pair back, so the
    // already-accepted turn renders again under its accepted ids while the
    // duplicate receipt is still held.
    act(() => { conversation().runtime.thread.cancelRun(); });
    await waitFor(() => expect(conversation().stopState).toBe('stopping'));
    await waitFor(() => expect(conversation().runtime.thread.composer.getState().text)
      .toBe('Lost ACK question'));
    expect(server.calls.some((call) => call.method === 'POST' && call.path.endsWith('/stop'))).toBe(false);
    expect(conversation().runtime.thread.getState().messages.map((message) => message.id))
      .toEqual(['u0', 'a0', committed.user.message_id, committed.assistant.message_id]);
    const intermediateRoot = container.querySelector(
      `[data-slot="aui_assistant-message-root"][data-message-id="${committed.assistant.message_id}"]`,
    );
    expect(intermediateRoot).not.toBeNull();
    expect(container.querySelector(
      `[data-slot="aui_assistant-message-root"][data-message-id="${assistantViewId}"]`,
    )).toBeNull();

    await act(async () => {
      postCommitGate.resolve();
      await Promise.resolve();
    });
    await waitFor(() => expect(server.calls.filter((call) => call.method === 'POST'
      && call.path.endsWith('/stop'))).toHaveLength(1));
    const stopCall = server.calls.find((call) => call.method === 'POST' && call.path.endsWith('/stop'));
    expect(stopCall?.path).toBe(`/chat/replies/${committed.assistant.reply_id}/stop`);
    await waitFor(() => expect(conversation().isRunning).toBe(false), { timeout: 5000 });
    await waitFor(() => expect(conversation().stopState).toBe('idle'));

    // No alias was recorded for the already-rendered accepted pair: the rows
    // keep their accepted ids/nodes and the temporary placeholder retires.
    const finalIds = conversation().runtime.thread.getState().messages.map((message) => message.id);
    expect(finalIds).toEqual(['u0', 'a0', committed.user.message_id, committed.assistant.message_id]);
    expect(new Set(finalIds).size).toBe(finalIds.length);
    expect(conversation().runtime.thread.getState().messages.some((message) =>
      message.id.startsWith('optimistic'))).toBe(false);
    expect(conversation().runtime.thread.getState().messages.at(-1)?.status)
      .toEqual({ type: 'incomplete', reason: 'cancelled' });
    expect(container.querySelector(
      `[data-slot="aui_assistant-message-root"][data-message-id="${committed.assistant.message_id}"]`,
    )).toBe(intermediateRoot);
    expect(container.querySelector(
      `[data-slot="aui_assistant-message-root"][data-message-id="${assistantViewId}"]`,
    )).toBeNull();
    const exportedIds = conversation().runtime.thread.export().messages.map((item) => item.message.id);
    expect(exportedIds).toEqual(expect.arrayContaining([
      'u0',
      'a0',
      committed.user.message_id,
      committed.assistant.message_id,
    ]));
    expect(exportedIds.some((id) => id.startsWith('optimistic'))).toBe(false);
    expect(conversation().actionableMessageIds.has(committed.assistant.message_id)).toBe(true);
    expect(serviceExecute).not.toHaveBeenCalled();
  });

  it('reloads from the assistant view id while targeting the accepted user message', async () => {
    const server = initialState();
    const { conversation } = bootThread(server);
    await waitFor(() => expect(conversation().loaded).toBe(true));
    await sendComposerMessage(conversation, 'Reload via assistant view');
    await waitFor(() => expect(server.stream).not.toBeNull());
    const requestKey = postRequestKey(server);
    const assistantViewId = expectedAssistantViewId(requestKey);
    const turn = latestTurn(server);
    await act(async () => {
      server.completeReply('complete', null, 'Reload source answer');
      await Promise.resolve();
    });
    await waitFor(() => expect(conversation().isRunning).toBe(false), { timeout: 5000 });
    await waitFor(() => expect(conversation().runtime.thread.getState().messages.at(-1)?.id)
      .toBe(assistantViewId));

    const streamsBeforeReload = server.streamRequests;
    await act(async () => {
      conversation().runtime.thread.startRun({ parentId: assistantViewId, sourceId: assistantViewId });
      await Promise.resolve();
    });
    await waitFor(() => expect(server.calls.some((call) => call.method === 'POST'
      && call.path.endsWith(`/messages/${turn.user.message_id}/reload`))).toBe(true));
    await waitFor(() => expect(server.streamRequests).toBeGreaterThan(streamsBeforeReload));
    expect(server.calls.some((call) => call.path.endsWith(`/messages/${assistantViewId}/reload`))).toBe(false);
    await act(async () => {
      server.completeReply('complete', null, 'Reloaded answer');
      await Promise.resolve();
    });
    await waitFor(() => expect(conversation().isRunning).toBe(false), { timeout: 5000 });
    expect(conversation().failure.kind).toBe('none');
  });

  it('evicts the flagged host placeholder off-branch when the pinned runtime switches branches', async () => {
    let runtime: AssistantRuntime | null = null;
    const { rerender } = render(
      <FlaggedBranchProbe
        headId="optimistic-assistant:probe"
        onRuntime={(next) => { runtime = next; }}
      />,
    );
    await waitFor(() => expect(runtime?.thread.getState().messages.map((message) => message.id))
      .toEqual(['u1', 'optimistic-assistant:probe']));
    expect(runtime!.thread.getState().messages.at(-1)?.metadata.isOptimistic).toBe(true);
    expect(runtime!.thread.export().messages.some((item) =>
      item.message.metadata.isOptimistic === true)).toBe(false);
    // Moving the host head off the optimistic branch (the repository path the
    // official branch switch uses) evicts the flagged placeholder.
    rerender(
      <FlaggedBranchProbe
        headId="a1"
        onRuntime={(next) => { runtime = next; }}
      />,
    );
    await waitFor(() => expect(runtime!.thread.getState().messages.map((message) => message.id))
      .toEqual(['u1', 'a1']));
    expect(runtime!.thread.export().messages.map((item) => item.message.id)).toEqual(['u1', 'a1']);
    expect(runtime!.thread.getState().messages.some((message) =>
      message.id === 'optimistic-assistant:probe')).toBe(false);
  });
});

function NativePlaceholderProbe({
  text,
  onRuntime,
  onCancel,
}: {
  readonly text: string;
  readonly onRuntime: (runtime: AssistantRuntime) => void;
  readonly onCancel: () => void;
}) {
  const items = useMemo(() => [{
    message: {
      id: 'optimistic:probe',
      role: 'user',
      content: [{ type: 'text', text }],
      createdAt: new Date('2026-12-22T11:00:00.000Z'),
      metadata: { custom: { anywear: { status: 'complete', errorCode: null, replyId: null } } },
    } satisfies ThreadMessageLike,
    parentId: null,
  }], [text]);
  const adapter = useMemo<ExternalStoreAdapter>(() => ({
    messageRepository: ExportedMessageRepository.fromBranchableArray(items, {
      headId: 'optimistic:probe',
    }),
    isRunning: true,
    setMessages: () => undefined,
    onCancel: async () => { onCancel(); },
    onNew: async () => undefined,
  }), [items, onCancel]);
  const runtime = useExternalStoreRuntime(adapter);
  onRuntime(runtime);
  return null;
}

function FlaggedBranchProbe({
  headId,
  onRuntime,
}: {
  readonly headId: string;
  readonly onRuntime: (runtime: AssistantRuntime) => void;
}) {
  const items = useMemo(() => [
    ...toBranchableItems([
      textView('u1', 'user', 'Question'),
      textView('a1', 'assistant', 'Answer', { parent_id: 'u1', reply_id: 'r1', version: 2 }),
    ]),
    {
      message: {
        id: 'optimistic-assistant:probe',
        role: 'assistant',
        content: [],
        status: { type: 'running' },
        metadata: {
          isOptimistic: true,
          custom: { anywear: { status: 'pending', errorCode: null, replyId: null } },
        },
      } satisfies ThreadMessageLike,
      parentId: 'u1',
    },
  ], []);
  const adapter = useMemo<ExternalStoreAdapter>(() => ({
    messageRepository: ExportedMessageRepository.fromBranchableArray(items, {
      headId,
    }),
    isRunning: false,
    setMessages: () => undefined,
    onNew: async () => undefined,
  }), [headId, items]);
  const runtime = useExternalStoreRuntime(adapter);
  onRuntime(runtime);
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <ThreadPrimitive.Root>
        <ThreadPrimitive.Viewport>
          <ThreadPrimitive.Messages>{() => <BranchMessage />}</ThreadPrimitive.Messages>
        </ThreadPrimitive.Viewport>
      </ThreadPrimitive.Root>
    </AssistantRuntimeProvider>
  );
}

async function runSlowHandoffContinuity(isDraft: boolean): Promise<void> {
  const server = isDraft ? new FakeServer() : initialState();
  const onAdmitted = vi.fn();
  const { conversation, container } = bootThread(server, {
    isDraft,
    ...(isDraft ? { onAdmitted } : {}),
  });
  await waitFor(() => expect(conversation().loaded).toBe(true));
  const initialRoots = new Set(assistantRoots(container));
  const tracker = trackAssistantRoots(container);
  const postCommitGate = deferred();
  const historyGate = deferred();
  server.postCommitGate = postCommitGate;
  server.historyGate = historyGate;
  const initialMessages = server.messages.length;

  await sendComposerMessage(conversation, 'Fresh question');
  await waitFor(() => expect(server.messages.length).toBe(initialMessages + 2));
  await waitFor(() => expect(assistantRoots(container)).toHaveLength(initialRoots.size + 1));
  const root = newAssistantRoot(container, initialRoots);
  if (root === undefined) throw new Error('the working assistant root was not rendered');
  const requestKey = postRequestKey(server);
  const optimisticUserId = `optimistic:${requestKey}`;
  const expectedViewId = expectedAssistantViewId(requestKey);
  const placeholderId = root.getAttribute('data-message-id');
  expect(placeholderId).toBeTruthy();
  expect(root.querySelector('[data-slot="aui_assistant-message-indicator"]')?.getAttribute('aria-label'))
    .toBe('Assistant is working');
  const { user: acceptedUser, assistant: acceptedAssistant } = latestTurn(server);
  expect(acceptedAssistant.reply_id).not.toBe(acceptedAssistant.message_id);
  expect(acceptedAssistant.reply_id).not.toBe(placeholderId);
  expect(optimisticUserIdOf(conversation())).toBe(optimisticUserId);
  expect(conversation().isRunning).toBe(true);

  // The server committed the turn, but the client has not received the receipt.
  const readsBeforeReceipt = server.historyReads;
  await act(async () => {
    postCommitGate.resolve();
    await Promise.resolve();
  });
  await waitFor(() => expect(server.historyReads).toBe(readsBeforeReceipt + 1));
  expect(onAdmitted).toHaveBeenCalledTimes(isDraft ? 1 : 0);
  expect(newAssistantRoot(container, initialRoots)).toBe(root);
  expect(root.getAttribute('data-message-id')).toBe(placeholderId);
  expect(root.querySelector('[data-slot="aui_assistant-message-indicator"]')).not.toBeNull();

  await act(async () => {
    historyGate.resolve();
    await Promise.resolve();
  });
  await waitFor(() => expect(server.stream).not.toBeNull());
  await waitFor(() => expect(conversation().actionableMessageIds.has(acceptedAssistant.message_id)).toBe(true));
  const afterRoot = newAssistantRoot(container, initialRoots);
  const afterId = afterRoot?.getAttribute('data-message-id') ?? null;
  // #580 red baseline: the stock runtime-owned placeholder is replaced by the
  // accepted assistant root, changing the element and the message id.
  expect(
    afterRoot,
    `the assistant root was replaced at the optimistic-to-accepted handoff (${placeholderId} -> ${afterId})`,
  ).toBe(root);
  expect(afterId).toBe(placeholderId);
  expect(root.isConnected).toBe(true);
  expect(placeholderId).toBe(expectedViewId);
  expect(placeholderId).not.toBe(acceptedAssistant.message_id);
  expect(conversation().runtime.thread.getState().messages.at(-1)?.id).toBe(expectedViewId);
  expect(root.querySelector('[data-slot="aui_assistant-message-indicator"]')).not.toBeNull();
  tracker.flush();
  expect(tracker.removed).toEqual([]);
  expect(tracker.added).toEqual([expectedViewId]);

  const replyId = acceptedAssistant.reply_id;
  if (replyId === null) throw new Error('the accepted reply id is missing');
  await act(async () => {
    server.delta(replyId, 'Streamed answer');
    await Promise.resolve();
  });
  await waitFor(() => expect(root.textContent).toContain('Streamed answer'));
  expect(newAssistantRoot(container, initialRoots)).toBe(root);
  expect(root.getAttribute('data-message-id')).toBe(expectedViewId);
  expect(root.querySelector('[data-slot="aui_assistant-message-indicator"]')).not.toBeNull();

  // The terminal accepted read is gated: streamed text stays until the
  // accepted snapshot replaces it in the same commit.
  const terminalGate = deferred();
  server.historyGate = terminalGate;
  const readsBeforeTerminal = server.historyReads;
  act(() => { server.completeReply('complete', null, 'Final answer'); });
  await waitFor(() => expect(server.historyReads).toBe(readsBeforeTerminal + 1));
  expect(root.textContent).toContain('Streamed answer');
  expect(root.textContent).not.toContain('Final answer');
  expect(root.querySelector('[data-slot="aui_assistant-message-indicator"]')).not.toBeNull();
  await act(async () => {
    terminalGate.resolve();
    await Promise.resolve();
  });
  await waitFor(() => expect(conversation().isRunning).toBe(false), { timeout: 5000 });
  await waitFor(() => expect(root.textContent).toContain('Final answer'));
  expect(root.textContent?.split('Final answer')).toHaveLength(2);
  expect(root.textContent).not.toContain('Streamed answer');
  expect(root.querySelector('[data-slot="aui_assistant-message-indicator"]')).toBeNull();
  expect(newAssistantRoot(container, initialRoots)).toBe(root);
  expect(root.getAttribute('data-message-id')).toBe(expectedViewId);
  expect(assistantRoots(container)).toHaveLength(initialRoots.size + 1);
  tracker.flush();
  expect(tracker.removed).toEqual([]);
  expect(tracker.added).toEqual([expectedViewId]);

  // Accepted ids remain the domain authority; view ids stay presentation-only.
  expect(conversation().actionableMessageIds.has(acceptedUser.message_id)).toBe(true);
  expect(conversation().actionableMessageIds.has(acceptedAssistant.message_id)).toBe(true);
  expect(conversation().actionableMessageIds.has(optimisticUserId)).toBe(false);
  expect(conversation().actionableMessageIds.has(expectedViewId)).toBe(false);
  const stateMessages = conversation().runtime.thread.getState().messages;
  expect(stateMessages.at(-1)?.id).toBe(expectedViewId);
  expect(stateMessages.at(-1)?.metadata.isOptimistic).not.toBe(true);
  expect(stateMessages.map((message) => message.id)).toEqual(
    isDraft ? [optimisticUserId, expectedViewId] : ['u1', 'a2', optimisticUserId, expectedViewId],
  );
  const exported = conversation().runtime.thread.export().messages;
  const exportedAssistant = exported.find((item) => item.message.id === expectedViewId);
  expect(exportedAssistant).toBeDefined();
  expect(exportedAssistant?.message.metadata.isOptimistic).not.toBe(true);
  expect(JSON.stringify(exportedAssistant?.message.content)).toContain('Final answer');
  expect(exported.some((item) => item.message.id === acceptedAssistant.message_id)).toBe(false);
  expect(exported.some((item) => item.message.id === optimisticUserId)).toBe(true);
  expect(exported.some((item) => item.message.id === acceptedUser.message_id)).toBe(false);
  expect(server.calls.some((call) => call.method === 'POST' && call.path.endsWith('/stop'))).toBe(false);

  tracker.disconnect();
}

async function runDirectCompleteHandoff(isDraft: boolean): Promise<void> {
  const server = isDraft ? new FakeServer() : initialState();
  const onAdmitted = vi.fn();
  const { conversation, container } = bootThread(server, {
    isDraft,
    ...(isDraft ? { onAdmitted } : {}),
  });
  await waitFor(() => expect(conversation().loaded).toBe(true));
  const initialRoots = new Set(assistantRoots(container));
  const tracker = trackAssistantRoots(container);
  const postCommitGate = deferred();
  server.postCommitGate = postCommitGate;
  const initialMessages = server.messages.length;

  await sendComposerMessage(conversation, 'Direct question');
  await waitFor(() => expect(server.messages.length).toBe(initialMessages + 2));
  await waitFor(() => expect(assistantRoots(container)).toHaveLength(initialRoots.size + 1));
  const root = newAssistantRoot(container, initialRoots);
  if (root === undefined) throw new Error('the working assistant root was not rendered');
  const requestKey = postRequestKey(server);
  const expectedViewId = expectedAssistantViewId(requestKey);
  const placeholderId = root.getAttribute('data-message-id');
  const { assistant: acceptedAssistant } = latestTurn(server);
  // The reply is already complete before the receipt is acknowledged.
  server.setMessage({
    ...acceptedAssistant,
    status: 'complete',
    parts: [{ type: 'text', text: 'Direct final answer' }],
    terminal_at: '2026-12-22T11:00:05.000Z',
    version: acceptedAssistant.version + 1,
  });
  server.bump();

  await act(async () => {
    postCommitGate.resolve();
    await Promise.resolve();
  });
  await waitFor(() => expect(conversation().isRunning).toBe(false), { timeout: 5000 });
  await waitFor(() => expect(newAssistantRoot(container, initialRoots)?.textContent)
    .toContain('Direct final answer'));
  const afterRoot = newAssistantRoot(container, initialRoots);
  const afterId = afterRoot?.getAttribute('data-message-id') ?? null;
  expect(
    afterRoot,
    `the directly complete assistant root was replaced (${placeholderId} -> ${afterId})`,
  ).toBe(root);
  expect(afterId).toBe(placeholderId);
  expect(placeholderId).toBe(expectedViewId);
  expect(root.querySelector('[data-slot="aui_assistant-message-indicator"]')).toBeNull();
  expect(root.textContent?.split('Direct final answer')).toHaveLength(2);
  expect(assistantRoots(container)).toHaveLength(initialRoots.size + 1);
  expect(server.streamRequests).toBe(0);
  tracker.flush();
  expect(tracker.removed).toEqual([]);
  expect(tracker.added).toEqual([expectedViewId]);

  expect(conversation().actionableMessageIds.has(acceptedAssistant.message_id)).toBe(true);
  expect(conversation().actionableMessageIds.has(expectedViewId)).toBe(false);
  const stateMessages = conversation().runtime.thread.getState().messages;
  expect(stateMessages.at(-1)?.id).toBe(expectedViewId);
  expect(stateMessages.at(-1)?.metadata.isOptimistic).not.toBe(true);
  expect(conversation().runtime.thread.getState().messages.at(-1)?.status)
    .toEqual({ type: 'complete', reason: 'stop' });
  const exported = conversation().runtime.thread.export().messages;
  const exportedAssistant = exported.find((item) => item.message.id === expectedViewId);
  expect(exportedAssistant?.message.metadata.isOptimistic).not.toBe(true);
  expect(JSON.stringify(exportedAssistant?.message.content)).toContain('Direct final answer');
  expect(exported.some((item) => item.message.id === acceptedAssistant.message_id)).toBe(false);
  expect(onAdmitted).toHaveBeenCalledTimes(isDraft ? 1 : 0);

  tracker.disconnect();
}
