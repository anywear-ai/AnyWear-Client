import { describe, expect, it, vi } from 'vitest';

import {
  ChatMessagesClient,
  ChatSessionClient,
  ChatSessionError,
  parseAdmissionReceipt,
  parseMessagePage,
  parseMessageView,
  parseReplyView,
  parseThreadSummary,
  isTerminalAssistantStatus,
  conversationsEnabledFromCapabilities,
} from './chat-session-api';

const THREAD = '11111111-1111-4111-8111-111111111111';
const MESSAGE = '33333333-3333-4333-8333-333333333333';
const OUTFIT = '44444444-4444-4444-8444-444444444444';
const ACTION = '55555555-5555-4555-8555-555555555555';
const GENERATION = '66666666-6666-4666-8666-666666666666';
const SUMMARY = {
  thread_id: THREAD,
  title: 'A rainy weekend outfit',
  title_source: 'auto',
  title_version: 3,
  created_at: '2026-12-22T10:00:00.000Z',
  last_activity_at: '2026-12-22T11:00:00.000Z',
  default_head_id: MESSAGE,
  latest_reply: { assistant_message_id: MESSAGE, status: 'running', terminal: false },
};

const ACTION_PART = {
  type: 'action',
  version: 1,
  action_id: ACTION,
  kind: 'vto.start',
  request: { outfit_id: OUTFIT },
  selection: { mode: 'outfit', outfit_id: OUTFIT, outfit_name: 'Weekend Casual' },
  credit_cost: 1,
  created_at: '2026-12-22T11:00:00.000Z',
} as const;

const ACTION_STATE = {
  type: 'action_state',
  version: 1,
  action_id: ACTION,
  state: 'submitted',
  effect_id: GENERATION,
} as const;

const MESSAGE_VIEW = {
  message_id: MESSAGE,
  parent_id: null,
  role: 'assistant',
  status: 'complete',
  parts: [
    { type: 'text', text: 'Hello' },
    { type: 'image', image_id: '44444444-4444-4444-8444-444444444444', mime_type: 'image/webp', width: 1024, height: 1024, alt: null },
    { type: 'task_card', task_id: 'task-1', title: 'Wardrobe scout', state: 'done', children: [] },
    ACTION_PART,
    ACTION_STATE,
    { type: 'action', action_id: ACTION, approval_id: GENERATION, kind: 'vto.start' },
    { type: 'unknown-from-a-later-version', whatever: true },
  ],
  version: 4,
  created_at: '2026-12-22T11:00:00.000Z',
  terminal_at: '2026-12-22T11:00:01.000Z',
  error_code: null,
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function messagesClient(fetchImpl: (url: string, init: RequestInit) => Promise<Response>) {
  return new ChatMessagesClient({
    baseUrl: 'http://agent.test/',
    clientVersion: 27,
    getAuthToken: async () => 'token',
    fetch: fetchImpl,
  });
}

describe('#554 v8 message DTO parsing', () => {
  it('parses a ThreadSummary whose latest_reply has no duplicate reply_id', () => {
    const withOldField = {
      ...SUMMARY,
      latest_reply: { ...SUMMARY.latest_reply, reply_id: 'legacy-reply-id' },
    };
    const parsed = parseThreadSummary(withOldField);
    expect(parsed).toMatchObject({
      thread_id: THREAD,
      title: 'A rainy weekend outfit',
      default_head_id: MESSAGE,
      latest_reply: { assistant_message_id: MESSAGE, status: 'running', terminal: false },
    });
    expect(parsed?.latest_reply).not.toHaveProperty('reply_id');
    expect(parseThreadSummary({ thread_id: THREAD })).toBeNull();
    const noReply = parseThreadSummary({ ...SUMMARY, latest_reply: null });
    expect(noReply?.latest_reply).toBeNull();
    expect(parseThreadSummary({ ...SUMMARY, latest_reply: { assistant_message_id: MESSAGE } })?.latest_reply).toBeNull();
    expect(parseThreadSummary({ ...SUMMARY, latest_reply: { ...SUMMARY.latest_reply, terminal: undefined } })?.latest_reply).toBeNull();
    expect(parseThreadSummary({ ...SUMMARY, latest_reply: { ...SUMMARY.latest_reply, terminal: 'true' } })?.latest_reply).toBeNull();
    expect(parseThreadSummary({ ...SUMMARY, title: null })?.title).toBe('New chat');
  });

  it('parses MessageView without reply_id and parses v1 action/action_state plus inert v7 actions', () => {
    const parsed = parseMessageView({ ...MESSAGE_VIEW, reply_id: 'legacy-reply-id' });
    expect(parsed).not.toBeNull();
    expect(parsed?.version).toBe(4);
    expect(parsed).not.toHaveProperty('reply_id');
    expect(parsed?.parts.map((part) => part.type)).toEqual([
      'text',
      'image',
      'task_card',
      'action',
      'action_state',
      'legacy_action',
    ]);
    expect(parsed?.parts[3]).toEqual(ACTION_PART);
    expect(parsed?.parts[4]).toEqual(ACTION_STATE);
    expect(parsed?.parts[5]).toEqual({ type: 'legacy_action', action_id: ACTION, kind: 'vto.start' });
    expect(parsed?.parts[5]).not.toHaveProperty('approval_id');
    expect(parseMessageView({ ...MESSAGE_VIEW, role: 'system' })).toBeNull();
    expect(parseMessageView({ ...MESSAGE_VIEW, version: undefined })).toBeNull();
  });

  it.each([
    ['no version', { ...ACTION_PART, version: undefined }],
    ['v2', { ...ACTION_PART, version: 2 }],
    ['old approval-only', { type: 'action', action_id: ACTION, approval_id: GENERATION, kind: 'vto.start' }],
  ])('never treats %s as a clickable v1 action', (_label, part) => {
    const parsed = parseMessageView({ ...MESSAGE_VIEW, parts: [part] });
    expect(parsed?.parts.some((entry) => entry.type === 'action')).toBe(false);
  });

  it.each([
    ['approval_id added', { ...ACTION_PART, approval_id: GENERATION }],
    ['expires_at added', { ...ACTION_PART, expires_at: '2099-01-01T00:00:00.000Z' }],
    ['wrong cost', { ...ACTION_PART, credit_cost: 2 }],
    ['both request alternatives', { ...ACTION_PART, request: { outfit_id: OUTFIT, wearable_item_ids: [OUTFIT] } }],
    ['empty wearable list', {
      ...ACTION_PART,
      request: { wearable_item_ids: [] },
      selection: { mode: 'items', items: [], count: 0 },
    }],
    ['mismatched outfit selection', {
      ...ACTION_PART,
      selection: { mode: 'outfit', outfit_id: GENERATION, outfit_name: 'Other' },
    }],
    ['wardrobe with VTO cost', { ...ACTION_PART, kind: 'wardrobe.add_item' }],
  ])('rejects an invalid v1 action part: %s', (_label, part) => {
    const parsed = parseMessageView({ ...MESSAGE_VIEW, parts: [part] });
    expect(parsed?.parts).toEqual([]);
  });

  it.each([
    ['declined with effect', { ...ACTION_STATE, state: 'declined', effect_id: GENERATION }],
    ['submitted without effect', { ...ACTION_STATE, state: 'submitted', effect_id: null }],
    ['wrong version', { ...ACTION_STATE, version: 2 }],
    ['unknown state', { ...ACTION_STATE, state: 'cancelled' }],
    ['missing action id', { ...ACTION_STATE, action_id: undefined }],
  ])('ignores invalid action_state: %s', (_label, part) => {
    const parsed = parseMessageView({ ...MESSAGE_VIEW, parts: [part] });
    expect(parsed?.parts).toEqual([]);
  });

  it('parses a full message page with its snapshot cursor', () => {
    const page = parseMessagePage({
      thread_id: THREAD,
      snapshot_seq: '9',
      default_head_id: MESSAGE,
      messages: [MESSAGE_VIEW, { nope: true }],
      next_cursor: 'cursor-2',
    });
    expect(page.thread_id).toBe(THREAD);
    expect(page.snapshot_seq).toBe('9');
    expect(page.default_head_id).toBe(MESSAGE);
    expect(page.messages).toHaveLength(1);
    expect(page.next_cursor).toBe('cursor-2');
    expect(() => parseMessagePage({})).toThrow();
  });

  it('parses a ReplyView and AdmissionReceipt with no duplicate reply identity', () => {
    const reply = parseReplyView({ conversation_id: THREAD, message: MESSAGE_VIEW });
    expect(reply?.message.message_id).toBe(MESSAGE);
    expect(reply).not.toHaveProperty('reply_id');
    expect(parseReplyView({ reply_id: MESSAGE, message: MESSAGE_VIEW })).toBeNull();
    const receipt = parseAdmissionReceipt({
      conversation_id: THREAD,
      user_message_id: MESSAGE,
      assistant_message_id: MESSAGE,
      duplicate: false,
    });
    expect(receipt).toEqual({
      conversation_id: THREAD,
      user_message_id: MESSAGE,
      assistant_message_id: MESSAGE,
      duplicate: false,
    });
    expect(receipt).not.toHaveProperty('reply_id');
    expect(parseAdmissionReceipt({
      conversation_id: THREAD,
      user_message_id: null,
      assistant_message_id: MESSAGE,
      duplicate: true,
      reply_id: 'legacy',
    })).not.toHaveProperty('reply_id');
    expect(() => parseAdmissionReceipt({ duplicate: false })).toThrow();
  });

  it('classifies the six assistant statuses as terminal or not', () => {
    for (const status of ['pending', 'running']) expect(isTerminalAssistantStatus(status)).toBe(false);
    for (const status of ['complete', 'failed', 'cancelled', 'expired']) expect(isTerminalAssistantStatus(status)).toBe(true);
  });
});

describe('#554 v8 message and reply REST requests', () => {
  it('pages messages with bearer + client 27 and the cursor', async () => {
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      expect(url).toContain(`/chat/threads/${THREAD}/messages?limit=100&after=cursor-1`);
      const headers = new Headers(init.headers);
      expect(headers.get('Authorization')).toBe('Bearer token');
      expect(headers.get('X-AnyWear-Client-Version')).toBe('27');
      return jsonResponse({ thread_id: THREAD, snapshot_seq: '9', default_head_id: null, messages: [], next_cursor: null });
    });
    const page = await messagesClient(fetchImpl).listMessagePage(THREAD, { after: 'cursor-1' });
    expect(page.snapshot_seq).toBe('9');
  });

  it('sends POST messages with the explicit parent, parts and Idempotency-Key', async () => {
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      expect(url).toBe(`http://agent.test/chat/threads/${THREAD}/messages`);
      expect(init.method).toBe('POST');
      const headers = new Headers(init.headers);
      expect(headers.get('Idempotency-Key')).toBe('key-1');
      expect(headers.get('X-AnyWear-Client-Version')).toBe('27');
      expect(JSON.parse(String(init.body))).toEqual({
        parent_id: MESSAGE,
        parts: [{ type: 'text', text: 'hello' }],
      });
      return jsonResponse({
        conversation_id: THREAD,
        user_message_id: MESSAGE,
        assistant_message_id: MESSAGE,
        duplicate: false,
      }, 201);
    });
    const receipt = await messagesClient(fetchImpl).postMessage(
      THREAD,
      { parentId: MESSAGE, parts: [{ type: 'text', text: 'hello' }] },
      'key-1',
    );
    expect(receipt.assistant_message_id).toBe(MESSAGE);
    expect(receipt).not.toHaveProperty('reply_id');
  });

  it('routes edit by sourceId with parts and reload with an empty body, both with a new key', async () => {
    const calls: Array<{ url: string; body: unknown; key: string | null }> = [];
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      calls.push({
        url,
        body: JSON.parse(String(init.body)),
        key: new Headers(init.headers).get('Idempotency-Key'),
      });
      return jsonResponse({
        conversation_id: THREAD,
        user_message_id: MESSAGE,
        assistant_message_id: MESSAGE,
        duplicate: false,
      });
    });
    const client = messagesClient(fetchImpl);
    await client.editMessage(THREAD, MESSAGE, [{ type: 'text', text: 'edited' }], 'key-edit');
    await client.reloadMessage(THREAD, MESSAGE, 'key-reload');
    expect(calls[0]).toEqual({
      url: `http://agent.test/chat/threads/${THREAD}/messages/${MESSAGE}/edit`,
      body: { parts: [{ type: 'text', text: 'edited' }] },
      key: 'key-edit',
    });
    expect(calls[1]).toEqual({
      url: `http://agent.test/chat/threads/${THREAD}/messages/${MESSAGE}/reload`,
      body: {},
      key: 'key-reload',
    });
  });

  it('posts Stop and reads a ReplyView whose reply alias is the assistant message_id', async () => {
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      expect(url).toBe(`http://agent.test/chat/replies/${MESSAGE}/stop`);
      expect(init.method).toBe('POST');
      return jsonResponse({
        conversation_id: THREAD,
        message: { ...MESSAGE_VIEW, status: 'cancelled', error_code: 'stopped' },
      });
    });
    const view = await messagesClient(fetchImpl).stopReply(MESSAGE);
    expect(view.message.message_id).toBe(MESSAGE);
    expect(view.message.status).toBe('cancelled');
    expect(view).not.toHaveProperty('reply_id');
  });

  it('reads GET reply as the ReplyView alias of assistant message_id', async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      expect(url).toBe(`http://agent.test/chat/replies/${MESSAGE}`);
      return jsonResponse({ conversation_id: THREAD, message: MESSAGE_VIEW });
    });
    const view = await messagesClient(fetchImpl).getReply(MESSAGE);
    expect(view.message.message_id).toBe(MESSAGE);
    expect(view).not.toHaveProperty('reply_id');
  });

  it('reads bare MessageView SSE snapshot/update/done frames through fetch and reports terminal', async () => {
    const encoder = new TextEncoder();
    const snapshot = { ...MESSAGE_VIEW, status: 'running', version: 5, terminal_at: null };
    const update = { ...MESSAGE_VIEW, status: 'running', version: 6, parts: [{ type: 'text', text: 'working' }] };
    const done = { ...MESSAGE_VIEW, status: 'complete', version: 7 };
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      expect(url).toBe(`http://agent.test/chat/replies/${MESSAGE}/stream`);
      expect(new Headers(init.headers).get('Accept')).toBe('text/event-stream');
      return new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode(`event: snapshot\ndata: ${JSON.stringify(snapshot)}\n\n`));
          controller.enqueue(encoder.encode(`event: update\ndata: ${JSON.stringify(update)}\n\n`));
          controller.enqueue(encoder.encode(`: keepalive\n\nevent: done\ndata: ${JSON.stringify(done)}\n\n`));
          controller.close();
        },
      }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
    });
    const seen: Array<{ messageId: string; version: number }> = [];
    const outcome = await messagesClient(fetchImpl).streamReply(MESSAGE, {
      onView: (view) => seen.push({ messageId: view.message_id, version: view.version }),
    });
    expect(outcome).toBe('terminal');
    expect(seen).toEqual([
      { messageId: MESSAGE, version: 5 },
      { messageId: MESSAGE, version: 6 },
      { messageId: MESSAGE, version: 7 },
    ]);
    expect(JSON.stringify(seen)).not.toContain('reply_id');
  });

  it('does not accept the retired ReplyView-wrapped SSE frame as a MessageView', async () => {
    const encoder = new TextEncoder();
    const wrapped = { conversation_id: THREAD, message: { ...MESSAGE_VIEW, version: 5 } };
    const fetchImpl = vi.fn(async () => new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(`event: snapshot\ndata: ${JSON.stringify(wrapped)}\n\n`));
        controller.close();
      },
    }), { status: 200, headers: { 'content-type': 'text/event-stream' } }));
    const onView = vi.fn();
    await messagesClient(fetchImpl).streamReply(MESSAGE, { onView });
    expect(onView).not.toHaveBeenCalled();
  });

  it('posts Agent-only action_state with action_id/state/effect_id and returns MessageView', async () => {
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      expect(url).toBe(`http://agent.test/chat/threads/${THREAD}/messages/${MESSAGE}/action-state`);
      expect(init.method).toBe('POST');
      const headers = new Headers(init.headers);
      expect(headers.get('Authorization')).toBe('Bearer token');
      expect(headers.get('X-AnyWear-Client-Version')).toBe('27');
      expect(JSON.parse(String(init.body))).toEqual({
        action_id: ACTION,
        state: 'declined',
        effect_id: null,
      });
      return jsonResponse({
        ...MESSAGE_VIEW,
        version: 5,
        parts: [ACTION_PART, { ...ACTION_STATE, state: 'declined', effect_id: null }],
      });
    });
    const view = await messagesClient(fetchImpl).postActionState(THREAD, MESSAGE, {
      actionId: ACTION,
      state: 'declined',
      effectId: null,
    });
    expect(view.version).toBe(5);
    expect(view.message_id).toBe(MESSAGE);
    expect(view.parts.find((part) => part.type === 'action_state')).toMatchObject({
      action_id: ACTION,
      state: 'declined',
      effect_id: null,
    });
  });

  it('surfaces typed action_state conflict and missing-message outcomes', async () => {
    const conflict = messagesClient(async () => jsonResponse({ error: 'action_state_conflict' }, 409));
    await expect(conflict.postActionState(THREAD, MESSAGE, {
      actionId: ACTION,
      state: 'declined',
      effectId: null,
    })).rejects.toMatchObject({ status: 409, code: 'action_state_conflict' });
    const missing = messagesClient(async () => jsonResponse({ error: 'not_found' }, 404));
    await expect(missing.postActionState(THREAD, MESSAGE, {
      actionId: ACTION,
      state: 'submitted',
      effectId: GENERATION,
    })).rejects.toMatchObject({ status: 404, code: 'not_found' });
  });

  it('surfaces a typed ChatSessionError with status, error code and body', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ error: 'reply_active', status: 'running' }, 409));
    await expect(messagesClient(fetchImpl).postMessage(
      THREAD,
      { parentId: null, parts: [{ type: 'text', text: 'x' }] },
      'key',
    )).rejects.toMatchObject({
      name: 'ChatSessionError',
      status: 409,
      code: 'reply_active',
    });
    await expect(messagesClient(fetchImpl).postMessage(
      THREAD,
      { parentId: null, parts: [{ type: 'text', text: 'x' }] },
      'key',
    )).rejects.toBeInstanceOf(ChatSessionError);
  });
});

describe('the conversations capability gate', () => {
  it('is enabled only for version 2 with enabled === true', () => {
    expect(conversationsEnabledFromCapabilities({ conversations: { version: 2, enabled: true } })).toBe(true);
    expect(conversationsEnabledFromCapabilities({ conversations: { version: 2, enabled: false } })).toBe(false);
    expect(conversationsEnabledFromCapabilities({ conversations: { version: 1, enabled: true } })).toBe(false);
    expect(conversationsEnabledFromCapabilities({ conversations: { enabled: true } })).toBe(false);
    expect(conversationsEnabledFromCapabilities({ image_input: { available: true } })).toBe(false);
    expect(conversationsEnabledFromCapabilities(null)).toBe(false);
  });
});

describe('ChatSessionClient thread requests', () => {
  it('reads the keyset list with bearer + client 27 and the after cursor', async () => {
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      void init;
      expect(url).toContain('/chat/threads?limit=50&after=cursor-1');
      return jsonResponse({ threads: [SUMMARY], next_cursor: null });
    });
    const client = new ChatSessionClient({
      baseUrl: 'http://agent.test',
      clientVersion: 27,
      getAuthToken: async () => 'token',
      fetch: fetchImpl,
    });
    const page = await client.listThreads({ after: 'cursor-1' });
    expect(page.threads[0]?.thread_id).toBe(THREAD);
    const headers = new Headers(fetchImpl.mock.calls[0]?.[1].headers);
    expect(headers.get('Authorization')).toBe('Bearer token');
    expect(headers.get('X-AnyWear-Client-Version')).toBe('27');
  });

  it('calls onUnauthorized before raising a 401', async () => {
    const onUnauthorized = vi.fn(async () => undefined);
    const client = new ChatSessionClient({
      baseUrl: 'http://agent.test',
      clientVersion: 27,
      getAuthToken: async () => 'token',
      fetch: async () => jsonResponse({ error: 'unauthorized' }, 401),
      onUnauthorized,
    });
    await expect(client.listThreads()).rejects.toMatchObject({ status: 401 });
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });
});
