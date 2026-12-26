// @vitest-environment jsdom
//
// Deferred-I/O tests against the REAL pinned `useExternalStoreRuntime` and
// `ExportedMessageRepository.fromBranchableArray`: no runtime mock, no fake
// repository. Only the HTTP boundary is scripted (a tiny in-memory Agent +
// Service that speaks the §3/§5 wire shapes).
import { useMemo } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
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
import { ServiceActionsClient, type ActionView } from '../../lib/chat/actions-api';
import { ChatImageService } from '../../lib/chat/image-service';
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

/** A tiny scripted Agent + Service over the real wire shapes. */
class FakeServer {
  messages: ChatMessageView[] = [];
  defaultHeadId: string | null = null;
  calls: Array<{ path: string; method: string; body: unknown; key: string | null }> = [];
  stream: {
    replyId: string;
    controller: ReadableStreamDefaultController<Uint8Array>;
    signal: AbortSignal | null;
    aborted: boolean;
  } | null = null;
  postGate: ReturnType<typeof deferred> | null = null;
  stopGate: ReturnType<typeof deferred> | null = null;
  postError: { status: number; body: unknown } | null = null;
  stopRequestedBeforeAbort: boolean | null = null;
  actionViews = new Map<string, ActionView>();
  actionGetFailures = new Set<string>();
  private sequence = 0;

  next(prefix: string): string {
    this.sequence += 1;
    return `${prefix}-${this.sequence}`;
  }

  message(id: string): ChatMessageView | undefined {
    return this.messages.find((entry) => entry.message_id === id);
  }

  setMessage(next: ChatMessageView): void {
    this.messages = this.messages.map((entry) => (entry.message_id === next.message_id ? next : entry));
  }

  push(next: ChatMessageView): void {
    this.setMessage(next);
    if (this.stream === null) throw new Error('no open reply stream');
    const replyId = next.reply_id ?? '';
    this.stream.controller.enqueue(new TextEncoder().encode(
      `event: update\ndata: ${JSON.stringify({ reply_id: replyId, conversation_id: THREAD, message: next })}\n\n`,
    ));
  }

  fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input));
    const path = url.pathname;
    const method = init?.method ?? 'GET';
    const headers = new Headers(init?.headers);
    const rawBody = typeof init?.body === 'string' && init.body !== '' ? init.body : null;
    const body = rawBody === null ? null : JSON.parse(rawBody) as Record<string, unknown>;
    this.calls.push({ path, method, body, key: headers.get('Idempotency-Key') });

    if (method === 'GET' && path === `/chat/threads/${THREAD}/messages`) {
      return json({
        thread_id: THREAD,
        snapshot_seq: '10',
        default_head_id: this.defaultHeadId,
        messages: this.messages,
        next_cursor: null,
      });
    }
    if (method === 'POST' && path === `/chat/threads/${THREAD}/messages`) {
      if (this.postGate !== null) await this.postGate.promise;
      if (this.postError !== null) return json(this.postError.body, this.postError.status);
      const userId = this.next('user');
      const assistantId = this.next('assistant');
      const replyId = this.next('reply');
      const parts = (body?.parts ?? []) as ChatMessageView['parts'];
      const parentId = (body?.parent_id ?? null) as string | null;
      this.messages = [
        ...this.messages,
        view({ message_id: userId, role: 'user', parts, parent_id: parentId }),
        view({
          message_id: assistantId,
          role: 'assistant',
          parent_id: userId,
          status: 'pending',
          reply_id: replyId,
        }),
      ];
      this.defaultHeadId = assistantId;
      return json({
        conversation_id: THREAD,
        user_message_id: userId,
        reply_id: replyId,
        assistant_message_id: assistantId,
        duplicate: false,
      }, 201);
    }
    const editMatch = /^\/chat\/threads\/[^/]+\/messages\/([^/]+)\/(edit|reload)$/.exec(path);
    if (method === 'POST' && editMatch !== null) {
      if (this.postError !== null) return json(this.postError.body, this.postError.status);
      const source = this.message(decodeURIComponent(editMatch[1]!));
      if (source === undefined) return json({ error: 'not_found' }, 404);
      const parentId = source.parent_id;
      if (editMatch[2] === 'reload') {
        const assistantId = this.next('assistant');
        const replyId = this.next('reply');
        this.messages = [
          ...this.messages,
          view({
            message_id: assistantId,
            role: 'assistant',
            parent_id: parentId,
            status: 'pending',
            reply_id: replyId,
          }),
        ];
        this.defaultHeadId = assistantId;
        return json({
          conversation_id: THREAD,
          user_message_id: null,
          reply_id: replyId,
          assistant_message_id: assistantId,
          duplicate: false,
        }, 201);
      }
      const userId = this.next('user');
      const assistantId = this.next('assistant');
      const replyId = this.next('reply');
      this.messages = [
        ...this.messages,
        view({ message_id: userId, role: 'user', parent_id: parentId, parts: (body?.parts ?? []) as ChatMessageView['parts'] }),
        view({
          message_id: assistantId,
          role: 'assistant',
          parent_id: userId,
          status: 'pending',
          reply_id: replyId,
        }),
      ];
      this.defaultHeadId = assistantId;
      return json({
        conversation_id: THREAD,
        user_message_id: userId,
        reply_id: replyId,
        assistant_message_id: assistantId,
        duplicate: false,
      }, 201);
    }
    const replyMatch = /^\/chat\/replies\/([^/]+)\/(stop|stream)$/.exec(path);
    if (method === 'POST' && replyMatch !== null && replyMatch[2] === 'stop') {
      this.stopRequestedBeforeAbort = this.stream === null ? null : !this.stream.aborted;
      if (this.stopGate !== null) await this.stopGate.promise;
      const replyId = decodeURIComponent(replyMatch[1]!);
      const target = this.messages.find((entry) => entry.reply_id === replyId);
      if (target === undefined) return json({ error: 'not_found' }, 404);
      const cancelled: ChatMessageView = {
        ...target,
        status: 'cancelled',
        error_code: 'stopped',
        terminal_at: '2026-12-22T11:00:05.000Z',
        version: target.version + 1,
      };
      this.setMessage(cancelled);
      return json({ reply_id: replyId, conversation_id: THREAD, message: cancelled });
    }
    if (method === 'GET' && replyMatch !== null && replyMatch[2] === 'stream') {
      const replyId = decodeURIComponent(replyMatch[1]!);
      let controller!: ReadableStreamDefaultController<Uint8Array>;
      const stream = new ReadableStream<Uint8Array>({
        start(next) { controller = next; },
      });
      this.stream = { replyId, controller, signal: init?.signal ?? null, aborted: false };
      if (init?.signal) {
        init.signal.addEventListener('abort', () => {
          if (this.stream !== null) this.stream.aborted = true;
        }, { once: true });
      }
      return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    }
    if (method === 'GET' && path.startsWith('/chat/actions/')) {
      const actionId = decodeURIComponent(path.split('/')[3] ?? '');
      if (this.actionGetFailures.has(actionId)) {
        return json({ error: 'action_service_unavailable' }, 500);
      }
      const actionView = this.actionViews.get(actionId);
      return actionView === undefined ? json({ error: 'not_found' }, 404) : json(actionView);
    }
    if (method === 'POST' && /^\/chat\/actions\/[^/]+\/activate$/.test(path)) {
      const actionId = decodeURIComponent(path.split('/')[3] ?? '');
      const current = this.actionViews.get(actionId);
      if (current === undefined) return json({ error: 'not_found' }, 404);
      const proposed: ActionView = { ...current, status: 'proposed' };
      this.actionViews.set(actionId, proposed);
      return json(proposed);
    }
    if (method === 'POST' && path === '/chat/actions/open-summaries') {
      return json({
        open: [...this.actionViews.values()]
          .filter((entry) => entry.status === 'proposed')
          .map((entry) => ({
            conversation_id: THREAD,
            action_id: entry.action_id,
            approval_id: entry.approval_id,
            kind: entry.kind,
            expires_at: entry.expires_at,
          })),
      });
    }
    return json({ error: 'not_found' }, 404);
  };
}

function clientsFor(server: FakeServer) {
  const config = {
    baseUrl: 'http://agent.test',
    clientVersion: 26,
    getAuthToken: async () => 'token',
    fetch: server.fetch,
  };
  return {
    messages: new ChatMessagesClient(config),
    actions: new ServiceActionsClient(config),
    images: new ChatImageService(config),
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
}

function Harness({ server, onResult }: HarnessProps) {
  const clients = useMemo(() => clientsFor(server), [server]);
  const conversation = useStylistConversation({
    threadId: THREAD,
    isDraft: false,
    clients,
    imageInputAvailable: false,
    attachmentAdapter: null,
    suggestions: [],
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

function boot(server: FakeServer) {
  let latest: UseStylistConversationResult | null = null;
  const rendered = render(
    <Harness server={server} onResult={(result) => { latest = result; }} />,
  );
  const conversation = (): UseStylistConversationResult => {
    if (latest === null) throw new Error('the conversation hook did not render');
    return latest;
  };
  return { rendered, conversation };
}

const initialState = (): FakeServer => {
  const server = new FakeServer();
  server.messages = [
    textView('u1', 'user', 'Initial question'),
    textView('a1', 'assistant', 'First answer', { parent_id: 'u1', reply_id: 'r1', version: 2 }),
    textView('a2', 'assistant', 'Second answer', { parent_id: 'u1', reply_id: 'r2', version: 2 }),
  ];
  server.defaultHeadId = 'a1';
  return server;
};

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
});

describe('#554 conversation host over the real pinned runtime', () => {
  it('loads every page, applies newer SSE snapshots and ignores a stale version', async () => {
    const server = new FakeServer();
    server.messages = [
      textView('u1', 'user', 'Hello'),
      textView('a1', 'assistant', '', { parent_id: 'u1', status: 'running', reply_id: 'r1', version: 1 }),
    ];
    server.defaultHeadId = 'a1';
    const { conversation } = boot(server);
    await waitFor(() => expect(conversation().loaded).toBe(true));
    await waitFor(() => expect(server.stream).not.toBeNull());
    expect(conversation().isRunning).toBe(true);
    expect(conversation().runtime.thread.getState().messages.map((entry) => entry.id)).toEqual(['u1', 'a1']);

    act(() => { server.push(textView('a1', 'assistant', 'Working text', {
      parent_id: 'u1', status: 'running', reply_id: 'r1', version: 2,
    })); });
    await waitFor(() => expect(conversation().runtime.thread.getState().messages.at(-1)?.content)
      .toEqual([{ type: 'text', text: 'Working text' }]));

    // A delayed out-of-order snapshot with a lower version must be ignored.
    act(() => { server.push(textView('a1', 'assistant', 'STALE', {
      parent_id: 'u1', status: 'running', reply_id: 'r1', version: 1,
    })); });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(conversation().runtime.thread.getState().messages.at(-1)?.content)
      .toEqual([{ type: 'text', text: 'Working text' }]);

    const readsBeforeDone = server.calls.filter((call) => call.method === 'GET' && call.path.endsWith('/messages')).length;
    act(() => { server.push(textView('a1', 'assistant', 'Done', {
      parent_id: 'u1', status: 'complete', reply_id: 'r1', version: 3,
      terminal_at: '2026-12-22T11:00:03.000Z',
    })); });
    await waitFor(() => expect(conversation().isRunning).toBe(false));
    await waitFor(() => expect(server.calls.filter((call) => call.method === 'GET' && call.path.endsWith('/messages')).length)
      .toBeGreaterThan(readsBeforeDone));
    expect(conversation().runtime.thread.getState().messages.at(-1)?.status).toEqual({ type: 'complete', reason: 'stop' });
  });

  it('shows an optimistic echo, adds the runtime placeholder, then replaces it without duplication on the receipt', async () => {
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
    expect(optimistic.some((entry) => entry.id.startsWith('optimistic:'))).toBe(true);
    expect(optimistic.some((entry) => entry.role === 'user' && entry.content
      .some((part) => part.type === 'text' && part.text === 'Fresh question'))).toBe(true);
    expect(conversation().isRunning).toBe(true);
    expect(optimistic.at(-1)?.role).toBe('assistant');

    await act(async () => {
      server.postGate?.resolve();
      await Promise.resolve();
    });
    await waitFor(() => expect(server.stream).not.toBeNull());
    await waitFor(() => expect(conversation().runtime.thread.getState().messages
      .some((entry) => entry.id.startsWith('optimistic:'))).toBe(false));
    const after = conversation().runtime.thread.getState().messages;
    expect(after.filter((entry) => entry.role === 'user')).toHaveLength(1);
    expect(after.filter((entry) => entry.role === 'user' && entry.content
      .some((part) => part.type === 'text' && part.text === 'Fresh question'))).toHaveLength(1);
    expect(after.at(-1)?.role).toBe('assistant');
    expect(after.at(-1)?.status).toEqual({ type: 'running' });
    expect(server.calls.filter((call) => call.method === 'POST').every((call) => call.key !== null)).toBe(true);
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

  it('switches branches locally while idle, then a successful Reload uses sourceId and resets to the new server default head', async () => {
    const server = initialState();
    const { rendered, conversation } = boot(server);
    await waitFor(() => expect(conversation().loaded).toBe(true));
    expect(conversation().runtime.thread.getState().messages.map((entry) => entry.id)).toEqual(['u1', 'a1']);
    const postsBeforeSwitch = server.calls.filter((call) => call.method === 'POST').length;

    fireEvent.click(rendered.container.querySelector('[data-gate-role="assistant"] [data-gate="next"]')!);
    await waitFor(() => expect(conversation().runtime.thread.getState().messages.map((entry) => entry.id))
      .toEqual(['u1', 'a2']));
    expect(server.calls.filter((call) => call.method === 'POST').length).toBe(postsBeforeSwitch);
    // The locally selected head survives the rebuilt repository.
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(conversation().runtime.thread.getState().messages.map((entry) => entry.id)).toEqual(['u1', 'a2']);

    await act(async () => {
      conversation().runtime.thread.startRun({ parentId: 'u1', sourceId: 'a2' });
      await Promise.resolve();
    });
    await waitFor(() => expect(server.stream).not.toBeNull());
    const reloadCall = server.calls.find((call) => call.method === 'POST' && call.path.endsWith('/a2/reload'));
    expect(reloadCall).toBeDefined();
    const visible = conversation().runtime.thread.getState().messages.map((entry) => entry.id);
    expect(visible).toHaveLength(2);
    expect(visible[0]).toBe('u1');
    expect(visible[1]).not.toBe('a1');
    expect(visible[1]).not.toBe('a2');
    // Old branches remain in the exported repository (not only the visible path).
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

  it('Stop POSTs before the local fetch is aborted; isRunning stays true until the server terminal view', async () => {
    const server = new FakeServer();
    server.messages = [
      textView('u1', 'user', 'Question'),
      textView('a1', 'assistant', 'Partial', { parent_id: 'u1', reply_id: 'r1', status: 'running', version: 2 }),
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

    await act(async () => {
      server.stopGate?.resolve();
      await Promise.resolve();
    });
    await waitFor(() => expect(conversation().isRunning).toBe(false));
    await waitFor(() => expect(server.stream?.aborted).toBe(true));
    expect(conversation().runtime.thread.getState().messages.at(-1)?.status)
      .toEqual({ type: 'incomplete', reason: 'cancelled' });
    expect(server.calls.findIndex((call) => call.method === 'POST' && call.path.endsWith('/stop')))
      .toBeLessThan(server.calls.findIndex((call) => call.method === 'GET' && call.path.endsWith('/messages') && server.calls.indexOf(call) > 1));
  });

  it('Edits through the runtime onEdit sourceId into a new sibling branch, retaining the old branch', async () => {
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
    const exported = conversation().runtime.thread.export().messages.map((entry) => entry.message.id);
    expect(exported).toEqual(expect.arrayContaining(['u1', 'a1', 'a2']));
    const state = conversation().runtime.thread.getState().messages;
    expect(state[0]?.role).toBe('user');
    expect(state[0]?.id).not.toBe('u1');
    expect(state[1]?.status).toEqual({ type: 'running' });
  });

  it('repairs only the highest-gate_seq registered action on an owner history read, with the message id', async () => {
    const server = initialState();
    const actionPart = (actionId: string, approvalId: string): ChatMessageView['parts'][number] => ({
      type: 'action', action_id: actionId, approval_id: approvalId, kind: 'vto.start',
    });
    server.messages = [
      textView('u1', 'user', 'Question'),
      view({
        message_id: 'a1',
        role: 'assistant',
        parent_id: 'u1',
        parts: [actionPart('act-low', 'app-low')],
        reply_id: 'r1',
      }),
      view({
        message_id: 'a2',
        role: 'assistant',
        parent_id: 'u1',
        parts: [actionPart('act-high', 'app-high')],
        reply_id: 'r2',
      }),
    ];
    server.defaultHeadId = 'a1';
    const actionBase = (actionId: string, approvalId: string, gateSeq: number): ActionView => ({
      action_id: actionId,
      approval_id: approvalId,
      kind: 'vto.start',
      status: 'registered',
      gate_seq: gateSeq,
      selection: { mode: 'outfit', outfit_id: 'outfit-1', outfit_name: 'Weekend' },
      credit_cost: 1,
      created_at: '2026-12-22T11:00:00.000Z',
      expires_at: '2026-12-23T11:00:00.000Z',
      decided_at: null,
      terminal_at: null,
      receipt: null,
      refund: null,
      error_code: null,
    });
    server.actionViews.set('act-low', actionBase('act-low', 'app-low', 3));
    server.actionViews.set('act-high', actionBase('act-high', 'app-high', 8));
    const { conversation } = boot(server);
    await waitFor(() => expect(conversation().loaded).toBe(true));
    await waitFor(() => expect(server.calls.some((call) => call.method === 'POST' && call.path.endsWith('/activate'))).toBe(true));
    const activations = server.calls.filter((call) => call.method === 'POST' && call.path.endsWith('/activate'));
    expect(activations).toHaveLength(1);
    expect(activations[0]?.path).toBe('/chat/actions/act-high/activate');
    expect(activations[0]?.body).toEqual({ approval_id: 'app-high', source_message_id: 'a2' });
    expect(server.actionViews.get('act-low')?.status).toBe('registered');
    expect(server.actionViews.get('act-high')?.status).toBe('proposed');
  });

  it('activates nothing when ANY referenced ActionView read fails, then repairs after a later history read resolves', async () => {
    const server = initialState();
    const actionPart = (actionId: string, approvalId: string): ChatMessageView['parts'][number] => ({
      type: 'action', action_id: actionId, approval_id: approvalId, kind: 'vto.start',
    });
    server.messages = [
      textView('u1', 'user', 'Question'),
      view({
        message_id: 'a1',
        role: 'assistant',
        parent_id: 'u1',
        parts: [actionPart('act-low', 'app-low')],
        reply_id: 'r1',
      }),
      view({
        message_id: 'a2',
        role: 'assistant',
        parent_id: 'u1',
        parts: [actionPart('act-high', 'app-high')],
        reply_id: 'r2',
      }),
    ];
    server.defaultHeadId = 'a1';
    const registered = (actionId: string, approvalId: string, gateSeq: number): ActionView => ({
      action_id: actionId,
      approval_id: approvalId,
      kind: 'vto.start',
      status: 'registered',
      gate_seq: gateSeq,
      selection: { mode: 'outfit', outfit_id: 'outfit-1', outfit_name: 'Weekend' },
      credit_cost: 1,
      created_at: '2026-12-22T11:00:00.000Z',
      expires_at: '2026-12-23T11:00:00.000Z',
      decided_at: null,
      terminal_at: null,
      receipt: null,
      refund: null,
      error_code: null,
    });
    server.actionViews.set('act-low', registered('act-low', 'app-low', 3));
    server.actionViews.set('act-high', registered('act-high', 'app-high', 8));
    // The higher registered reference is unreadable this pass; the lower read succeeds.
    server.actionGetFailures.add('act-high');
    const { conversation } = boot(server);
    await waitFor(() => expect(conversation().loaded).toBe(true));
    await waitFor(() => expect(server.calls.some((call) => call.method === 'GET' && call.path === '/chat/actions/act-high')).toBe(true));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(server.calls.some((call) => call.method === 'GET' && call.path === '/chat/actions/act-low')).toBe(true);
    expect(server.calls.filter((call) => call.method === 'POST' && call.path.endsWith('/activate'))).toHaveLength(0);
    expect(server.actionViews.get('act-low')?.status).toBe('registered');
    expect(server.actionViews.get('act-high')?.status).toBe('registered');

    // A later owner history read retries the whole conversation check.
    server.actionGetFailures.delete('act-high');
    await act(async () => {
      conversation().reconnect();
      await Promise.resolve();
    });
    await waitFor(() => expect(server.calls.some((call) => call.method === 'POST' && call.path.endsWith('/activate'))).toBe(true));
    const activations = server.calls.filter((call) => call.method === 'POST' && call.path.endsWith('/activate'));
    expect(activations).toHaveLength(1);
    expect(activations[0]?.path).toBe('/chat/actions/act-high/activate');
    expect(activations[0]?.body).toEqual({ approval_id: 'app-high', source_message_id: 'a2' });
    expect(server.actionViews.get('act-low')?.status).toBe('registered');
    expect(server.actionViews.get('act-high')?.status).toBe('proposed');
  });

  it('Change selection sends a NEW user message with a visible selection_choice under the card message, never a revision', async () => {
    const server = initialState();
    const { conversation } = boot(server);
    await waitFor(() => expect(conversation().loaded).toBe(true));
    const garment = '77777777-7777-4777-8777-777777777777';
    await act(async () => {
      await conversation().sendSelectionChoice({ mode: 'items', wearable_item_ids: [garment] }, 'a1');
    });
    await waitFor(() => expect(server.stream).not.toBeNull());
    const posts = server.calls.filter((call) => call.method === 'POST' && call.path === `/chat/threads/${THREAD}/messages`);
    expect(posts).toHaveLength(1);
    expect(posts[0]?.key).not.toBeNull();
    expect(posts[0]?.body).toEqual({
      parent_id: 'a1',
      parts: [{
        type: 'selection_choice',
        kind: 'vto.start',
        payload: { wearable_item_ids: [garment] },
      }],
    });
    expect(server.calls.some((call) => call.path.includes('/selection'))).toBe(false);
    const visible = conversation().runtime.thread.getState().messages;
    // The new user message is parented under the card's assistant message, so
    // its path includes the old u1 → a1 ancestors and then the new pair.
    expect(visible.map((entry) => entry.id).slice(0, 2)).toEqual(['u1', 'a1']);
    expect(visible.at(-2)?.role).toBe('user');
    expect(visible.at(-2)?.id).not.toBe('u1');
    expect(visible.some((entry) => entry.role === 'user'
      && entry.content.some((part) => part.type === 'data' && part.name === 'anywear.selection-choice')))
      .toBe(true);
    expect(visible.at(-1)?.status).toEqual({ type: 'running' });
  });
});
