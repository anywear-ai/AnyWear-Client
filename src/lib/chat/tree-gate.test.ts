import { describe, expect, it, vi } from 'vitest';

import clientVersion from '../../../client-version.json';
import { CLIENT_VERSION, CLIENT_VERSION_HEADER } from '../client-version';
import { ChatSessionClient } from './chat-session-api';

const THREAD = '11111111-1111-4111-8111-111111111111';
const SUMMARY = {
  thread_id: THREAD,
  title: 'Conversation',
  title_source: 'auto',
  title_version: 1,
  created_at: '2026-12-25T00:00:00.000Z',
  last_activity_at: '2026-12-25T00:00:00.000Z',
  latest_run: null,
};
const CLEANUP = { state: 'complete', retryable: false, next_retry_at: null };

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

describe('TREE-GATE-01 Client side', () => {
  it('raises the single next client version to 25 with the #549 native_thread_tree floor', () => {
    expect(clientVersion).toEqual({ schema_version: 1, client_version: 25 });
    expect(CLIENT_VERSION).toBe(25);
    expect(CLIENT_VERSION_HEADER).toBe('X-AnyWear-Client-Version');
  });

  it('sends the version header on every conversation-session stateful read and write', async () => {
    const headers: Headers[] = [];
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      headers.push(new Headers(init.headers));
      if (url.includes('/capabilities')) {
        return json({
          conversations: { version: 1, enabled: true },
          native_thread_tree: { version: 1, min_client_version: 25 },
        });
      }
      if (url.includes('/deletions/') && url.endsWith('/retry')) {
        return json({ deletion: { thread_id: THREAD, deleted_at: '2026-12-25T00:00:00.000Z', cleanup: CLEANUP } });
      }
      if (url.includes('/deletions')) return json({ deletions: [], next_cursor: null });
      if (url.includes('/chat/threads?') || url.includes('/chat/threads?')) {
        return json({ threads: [SUMMARY], next_cursor: null });
      }
      if (init.method === 'DELETE') {
        return json({
          thread_id: THREAD, deleted: true, deleted_at: '2026-12-25T00:00:00.000Z',
          outcome: 'deleted', cleanup: CLEANUP,
        });
      }
      if (init.method === 'PATCH') return json({ thread: SUMMARY });
      return json({ thread: SUMMARY });
    });
    const client = new ChatSessionClient({
      baseUrl: 'http://agent.test',
      clientVersion: CLIENT_VERSION,
      getAuthToken: async () => 'token',
      fetch: fetchImpl,
    });

    await client.listThreads();
    await client.getThread(THREAD);
    await client.renameThread(THREAD, 'Renamed', 1);
    await client.deleteThread(THREAD);
    await client.listDeletions();
    await client.retryDeletion(THREAD);
    await client.capabilities();

    expect(headers).toHaveLength(7);
    for (const sent of headers) {
      expect(sent.get(CLIENT_VERSION_HEADER)).toBe('25');
      expect(sent.get('authorization')).toBe('Bearer token');
    }
  });
});
