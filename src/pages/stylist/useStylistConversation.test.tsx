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
  MessagePrimitive,
  ThreadPrimitive,
  useAuiState,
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
import {
  useStylistConversation,
  type UseStylistConversationResult,
} from './useStylistConversation';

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
  postGate: ReturnType<typeof deferred> | null = null;
  stopGate: ReturnType<typeof deferred> | null = null;
  postError: { status: number; body: unknown } | null = null;
  stopRequestedBeforeAbort: boolean | null = null;
  pageSize = 100;
  snapshotChangeAtCursor: string | null = null;
  snapshotReplacement: ChatMessageView[] | null = null;
  mismatchAtCursor: string | null = null;
  historyNotFound = false;
  historyGate: ReturnType<typeof deferred<void>> | null = null;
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
  completeReply(status: 'complete' | 'failed' = 'complete', errorCode: string | null = null): void {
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
      if (this.historyGate !== null) await this.historyGate.promise;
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
      const replyId = assistantId;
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
      return json(receipt, 201);
    }

    const replyMatch = /^\/chat\/replies\/([^/]+)\/(stop|stream)$/.exec(path);
    if (method === 'POST' && replyMatch !== null && replyMatch[2] === 'stop') {
      this.stopRequestedBeforeAbort = this.stream === null ? null : !this.stream.aborted;
      if (this.stopGate !== null) await this.stopGate.promise;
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

beforeEach(() => {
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

    // The view repository keeps the optimistic user id as the stable branch
    // parent for the accepted assistant (and still exposes accepted ids to
    // handlers such as action-card actionability).
    const exportedAssistant = conversation().runtime.thread.export().messages
      .find((item) => item.message.id === acceptedAssistant.message_id);
    expect(exportedAssistant?.parentId).toBe(optimisticUserId);
    expect(conversation().actionableMessageIds.has(acceptedUser.message_id)).toBe(true);
    expect(conversation().actionableMessageIds.has(optimisticUserId)).toBe(false);

    await act(async () => {
      server.completeReply();
      await Promise.resolve();
    });
    await waitFor(() => expect(conversation().isRunning).toBe(false));
    const settledViewIds = ['u1', 'a1', optimisticUserId, acceptedAssistant.message_id];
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
    const expectedViewIds = acceptedIds.map((id) => id === sentUserId ? optimisticUserId : id);

    // Both reads now resume. The stale post-send read resolves false after a
    // newer read took over; it must not reset selectedHeadId back to a1.
    gate.resolve();
    await waitFor(() => expect(conversation().runtime.thread.getState().messages.map((message) => message.id))
      .toEqual(expectedViewIds));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(conversation().runtime.thread.getState().messages.map((message) => message.id)).toEqual(expectedViewIds);
    expect(conversation().runtime.thread.getState().messages.at(-1)?.id).toBe(newHead);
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
    const expectedViewIds = acceptedIds.map((id, index) => (
      server.messages[index]?.role === 'user' ? optimisticUserId : id
    ));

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

  it('Change selection sends a NEW user message with a visible selection_choice under the card message, never a revision', async () => {
    const server = initialState();
    const { conversation } = boot(server);
    await waitFor(() => expect(conversation().loaded).toBe(true));
    const garment = '77777777-7777-4777-8777-777777777777';
    await act(async () => {
      await conversation().sendSelectionChoice({ mode: 'items', wearable_item_ids: [garment] }, 'a2');
    });
    await waitFor(() => expect(server.stream).not.toBeNull());
    const posts = server.calls.filter((call) => call.method === 'POST' && call.path === `/chat/threads/${THREAD}/messages`);
    expect(posts).toHaveLength(1);
    expect(posts[0]?.key).not.toBeNull();
    expect(posts[0]?.body).toEqual({
      parent_id: 'a2',
      parts: [{
        type: 'selection_choice',
        kind: 'vto.start',
        payload: { wearable_item_ids: [garment] },
      }],
    });
    expect(server.calls.some((call) => call.path.includes('/selection'))).toBe(false);
    const visible = conversation().runtime.thread.getState().messages;
    expect(visible.map((entry) => entry.id).slice(0, 2)).toEqual(['u1', 'a2']);
    expect(visible.at(-2)?.role).toBe('user');
    expect(visible.at(-2)?.id).not.toBe('u1');
    expect(visible.some((entry) => entry.role === 'user'
      && entry.content.some((part) => part.type === 'data' && part.name === 'anywear.selection-choice')))
      .toBe(true);
    expect(visible.at(-1)?.status).toEqual({ type: 'running' });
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
