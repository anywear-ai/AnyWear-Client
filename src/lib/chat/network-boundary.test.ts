// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';

import { ChatMessagesClient } from './chat-session-api';
import { chatBaseUrl } from './chat-access';

// The #559 chat surface's network boundary, exercised rather than described:
// every accepted-checkpoint request goes to the configured origin, with the
// bearer and the compiled Client version, and no old AG-UI/run/approval,
// `/chat/actions/**` or v7 `GET /chat/threads/{id}/messages` route is called.

const THREAD = '11111111-1111-4111-8111-111111111111';
const REPLY = '22222222-2222-4222-8222-222222222222';
const MESSAGE = '33333333-3333-4333-8333-333333333333';

const messageView = {
  message_id: MESSAGE,
  parent_id: null,
  role: 'assistant',
  status: 'complete',
  parts: [{ type: 'text', text: 'Done' }],
  version: 2,
  reply_id: REPLY,
  created_at: '2026-12-22T11:00:00.000Z',
  terminal_at: '2026-12-22T11:00:01.000Z',
  error_code: null,
};

describe('the chat message surface has one accepted-checkpoint network boundary', () => {
  it('uses /history, admissions, the fetch SSE reply stream and /stop, and no retired route', async () => {
    const urls: string[] = [];
    const methods: string[] = [];
    const versions: Array<string | null> = [];
    const authorization: Array<string | null> = [];
    const encoder = new TextEncoder();
    const client = new ChatMessagesClient({
      baseUrl: chatBaseUrl(),
      clientVersion: 28,
      getAuthToken: async () => 'token',
      fetch: async (url, init) => {
        urls.push(url);
        methods.push(init.method ?? 'GET');
        versions.push(new Headers(init.headers).get('x-anywear-client-version'));
        authorization.push(new Headers(init.headers).get('authorization'));
        if (url.includes('/stream')) {
          return new Response(new ReadableStream({
            start(controller) {
              controller.enqueue(encoder.encode(`event: snapshot\ndata: ${JSON.stringify({
                reply_id: REPLY, conversation_id: THREAD, message: messageView,
              })}\n\n`));
              controller.enqueue(encoder.encode(`event: done\ndata: ${JSON.stringify({
                reply_id: REPLY, conversation_id: THREAD, status: 'complete', terminal: true, view_checkpoint_id: 'cp-2',
              })}\n\n`));
              controller.close();
            },
          }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
        }
        if (url.includes('/history?')) {
          return new Response(JSON.stringify({
            conversation_id: THREAD,
            view_checkpoint_id: 'cp-1',
            default_head_id: MESSAGE,
            messages: [messageView],
            next_cursor: null,
          }), { status: 200, headers: { 'content-type': 'application/json' } });
        }
        if (url.endsWith('/stop')) {
          return new Response(JSON.stringify({
            reply_id: REPLY,
            conversation_id: THREAD,
            status: 'cancelled',
            terminal: true,
            cancelled: true,
            message: { ...messageView, status: 'cancelled' },
          }), { status: 200, headers: { 'content-type': 'application/json' } });
        }
        return new Response(JSON.stringify({
          conversation_id: THREAD,
          turn_id: 'turn-1',
          user_message_id: MESSAGE,
          reply_id: REPLY,
          assistant_message_id: MESSAGE,
          duplicate: false,
        }), { status: 201, headers: { 'content-type': 'application/json' } });
      },
    });

    const page = await client.listHistoryPage(THREAD);
    expect(page.messages).toHaveLength(1);
    await client.postMessage(THREAD, { parentId: null, parts: [{ type: 'text', text: 'hello' }] }, 'key');
    await client.editMessage(THREAD, MESSAGE, [{ type: 'text', text: 'edited' }], 'key-edit');
    await client.reloadMessage(THREAD, MESSAGE, 'key-reload');
    await client.stopReply(REPLY);
    const seen: string[] = [];
    expect(await client.streamReply(REPLY, {
      onSnapshot: (view) => seen.push(view.message.message_id),
      onStatus: () => undefined,
      onDelta: () => undefined,
      onTool: () => undefined,
      onDone: (event) => seen.push(event.view_checkpoint_id),
    })).toBe('done');
    expect(seen).toEqual([MESSAGE, 'cp-2']);

    const origin = new URL(chatBaseUrl()).origin;
    for (const url of urls) expect(new URL(url).origin).toBe(origin);
    expect(versions.every((version) => version === '28')).toBe(true);
    expect(authorization.every((header) => header === 'Bearer token')).toBe(true);
    expect(urls.some((url) => /\/chat\/runs|\/chat\/approvals|(^|\/)chat\?/.test(url))).toBe(false);
    expect(urls.some((url) => url.includes('/chat/actions/'))).toBe(false);
    expect(urls.some((url) => url.includes('/tree'))).toBe(false);
    // v7 GET /messages history is removed; only POST admissions target /messages.
    expect(urls.some((url) => url.includes('/messages?') || url.includes('/messages?limit'))).toBe(false);
    expect(methods).toContain('POST');
    expect(urls.some((url) => url.includes(`/chat/threads/${THREAD}/history?limit=100`))).toBe(true);
  });
});
