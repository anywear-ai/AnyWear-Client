// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';

import { ChatMessagesClient } from './chat-session-api';
import { chatBaseUrl } from './chat-access';

// The #554 chat surface's network boundary, exercised rather than described:
// every message request goes to the configured origin, with the bearer and the
// compiled Client version, and no old AG-UI/run/approval route is ever called.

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

describe('the chat message surface has one network boundary', () => {
  it('uses REST history/admission + the fetch SSE reply stream, and no retired route', async () => {
    const urls: string[] = [];
    const methods: string[] = [];
    const versions: Array<string | null> = [];
    const authorization: Array<string | null> = [];
    const encoder = new TextEncoder();
    const client = new ChatMessagesClient({
      baseUrl: chatBaseUrl(),
      clientVersion: 26,
      getAuthToken: async () => 'token',
      fetch: async (url, init) => {
        urls.push(url);
        methods.push(init.method ?? 'GET');
        versions.push(new Headers(init.headers).get('x-anywear-client-version'));
        authorization.push(new Headers(init.headers).get('authorization'));
        if (url.includes('/stream')) {
          return new Response(new ReadableStream({
            start(controller) {
              controller.enqueue(encoder.encode(`event: done\ndata: ${JSON.stringify({
                reply_id: REPLY,
                conversation_id: THREAD,
                message: messageView,
              })}\n\n`));
              controller.close();
            },
          }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
        }
        if (url.includes('/messages?')) {
          return new Response(JSON.stringify({
            thread_id: THREAD,
            snapshot_seq: '1',
            default_head_id: MESSAGE,
            messages: [messageView],
            next_cursor: null,
          }), { status: 200, headers: { 'content-type': 'application/json' } });
        }
        if (url.endsWith('/stop')) {
          return new Response(JSON.stringify({ reply_id: REPLY, conversation_id: THREAD, message: messageView }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({
          conversation_id: THREAD,
          user_message_id: MESSAGE,
          reply_id: REPLY,
          assistant_message_id: MESSAGE,
          duplicate: false,
        }), { status: 201, headers: { 'content-type': 'application/json' } });
      },
    });

    const page = await client.listMessagePage(THREAD);
    expect(page.messages).toHaveLength(1);
    await client.postMessage(THREAD, { parentId: null, parts: [{ type: 'text', text: 'hello' }] }, 'key');
    await client.editMessage(THREAD, MESSAGE, [{ type: 'text', text: 'edited' }], 'key-edit');
    await client.reloadMessage(THREAD, MESSAGE, 'key-reload');
    await client.stopReply(REPLY);
    const seen: string[] = [];
    expect(await client.streamReply(REPLY, { onView: (view) => seen.push(view.message.message_id) })).toBe('terminal');
    expect(seen).toEqual([MESSAGE]);

    const origin = new URL(chatBaseUrl()).origin;
    for (const url of urls) expect(new URL(url).origin).toBe(origin);
    expect(versions.every((version) => version === '26')).toBe(true);
    expect(authorization.every((header) => header === 'Bearer token')).toBe(true);
    expect(urls.some((url) => /\/chat\/runs|\/chat\/approvals|(^|\/)chat\?/.test(url))).toBe(false);
    expect(urls.some((url) => url.endsWith('/tree'))).toBe(false);
    expect(methods).toContain('POST');
  });
});
