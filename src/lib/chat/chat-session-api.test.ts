import { describe, expect, it, vi } from 'vitest';

import {
  ChatSessionClient,
  ChatSessionError,
  conversationsEnabledFromCapabilities,
  parseDeleteThreadResponse,
  parseDeletionListPage,
  parseThreadListPage,
  parseThreadSummary,
} from './chat-session-api';

const THREAD = '11111111-1111-4111-8111-111111111111';
const RUN = '22222222-2222-4222-8222-222222222222';

const SUMMARY = {
  thread_id: THREAD,
  title: 'A rainy weekend outfit',
  title_source: 'auto',
  title_version: 3,
  created_at: '2026-12-22T10:00:00.000Z',
  last_activity_at: '2026-12-22T11:00:00.000Z',
  latest_run: { run_id: RUN, status: 'waiting_approval', terminal: false },
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function client(fetchImpl: (url: string, init: RequestInit) => Promise<Response>) {
  return new ChatSessionClient({
    baseUrl: 'http://agent.test',
    clientVersion: 9,
    getAuthToken: async () => 'token',
    fetch: fetchImpl,
  });
}

describe('conversation-session DTO parsing', () => {
  it('parses a ThreadSummary and rejects an incomplete one', () => {
    expect(parseThreadSummary(SUMMARY)).toMatchObject({
      thread_id: THREAD,
      title: 'A rainy weekend outfit',
      title_source: 'auto',
      title_version: 3,
      latest_run: { run_id: RUN, status: 'waiting_approval', terminal: false },
    });
    expect(parseThreadSummary({ thread_id: THREAD })).toBeNull();
    expect(parseThreadSummary({ ...SUMMARY, latest_run: null })?.latest_run).toBeNull();
  });

  it('parses list pages and keeps the opaque cursor', () => {
    const page = parseThreadListPage({ threads: [SUMMARY, { nope: true }], next_cursor: 'abc' });
    expect(page.threads).toHaveLength(1);
    expect(page.next_cursor).toBe('abc');
    expect(parseThreadListPage({ threads: [] }).next_cursor).toBeNull();
    expect(() => parseThreadListPage({})).toThrow();
  });

  it('parses cleanup receipts and the delete response with no title/content', () => {
    const receipt = {
      thread_id: THREAD,
      deleted_at: '2026-12-22T12:00:00.000Z',
      cleanup: { state: 'failed', retryable: true, next_retry_at: '2026-12-22T12:05:00.000Z' },
    };
    const page = parseDeletionListPage({ deletions: [receipt, { thread_id: THREAD }], next_cursor: null });
    expect(page.deletions).toEqual([receipt]);
    const deleted = parseDeleteThreadResponse({
      thread_id: THREAD,
      deleted: true,
      deleted_at: receipt.deleted_at,
      outcome: 'already_deleted',
      cleanup: receipt.cleanup,
    });
    expect(deleted).toEqual({ ...receipt, deleted: true, outcome: 'already_deleted' });
    expect(() => parseDeleteThreadResponse({ deleted: false })).toThrow();
  });
});

describe('the conversations capability gate', () => {
  it('is enabled only for version 1 with enabled === true', () => {
    expect(conversationsEnabledFromCapabilities({ conversations: { version: 1, enabled: true } })).toBe(true);
    expect(conversationsEnabledFromCapabilities({ conversations: { version: 1, enabled: false } })).toBe(false);
    expect(conversationsEnabledFromCapabilities({ conversations: { version: 2, enabled: true } })).toBe(false);
    expect(conversationsEnabledFromCapabilities({ conversations: { enabled: true } })).toBe(false);
    expect(conversationsEnabledFromCapabilities({ conversations: { version: 1, enabled: 'true' } })).toBe(false);
    expect(conversationsEnabledFromCapabilities({ image_input: { available: true } })).toBe(false);
    expect(conversationsEnabledFromCapabilities(null)).toBe(false);
  });
});

describe('ChatSessionClient requests', () => {
  it('reads the keyset list with bearer + client version and the after cursor', async () => {
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      void init;
      expect(url).toContain('/chat/threads?limit=50&after=cursor-1');
      return jsonResponse({ threads: [SUMMARY], next_cursor: null });
    });
    const page = await client(fetchImpl).listThreads({ after: 'cursor-1' });
    expect(page.threads[0]?.thread_id).toBe(THREAD);
    const headers = new Headers(fetchImpl.mock.calls[0]?.[1].headers);
    expect(headers.get('Authorization')).toBe('Bearer token');
    expect(headers.get('X-AnyWear-Client-Version')).toBe('9');
  });

  it('sends PATCH with title + expected_title_version and surfaces 409 title_conflict thread', async () => {
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      void url;
      expect(init.method).toBe('PATCH');
      expect(JSON.parse(String(init.body))).toEqual({ title: 'New title', expected_title_version: 3 });
      return jsonResponse({
        error: 'title_conflict',
        thread: { ...SUMMARY, title: 'Other device title', title_version: 4 },
      }, 409);
    });
    await expect(client(fetchImpl).renameThread(THREAD, 'New title', 3)).rejects.toMatchObject({
      name: 'ChatSessionError',
      status: 409,
      code: 'title_conflict',
    });
    try {
      await client(fetchImpl).renameThread(THREAD, 'New title', 3);
    } catch (error) {
      expect(error).toBeInstanceOf(ChatSessionError);
      const conflictBody = (error as ChatSessionError).body as { thread?: unknown } | null;
      expect(parseThreadSummary(conflictBody?.thread)).toMatchObject({
        title: 'Other device title',
        title_version: 4,
      });
    }
  });

  it('returns the delete receipt and refuses a malformed 200 as not accepted', async () => {
    const ok = client(async () => jsonResponse({
      thread_id: THREAD,
      deleted: true,
      deleted_at: '2026-12-22T12:00:00.000Z',
      outcome: 'deleted',
      cleanup: { state: 'pending_cleanup', retryable: false, next_retry_at: '2026-12-22T12:00:05.000Z' },
    }));
    await expect(ok.deleteThread(THREAD)).resolves.toMatchObject({
      thread_id: THREAD,
      outcome: 'deleted',
      cleanup: { state: 'pending_cleanup' },
    });
    const malformed = client(async () => jsonResponse({ deleted: true }));
    await expect(malformed.deleteThread(THREAD)).rejects.toThrow();
  });

  it('retries a failed cleanup through POST /chat/deletions/{id}/retry and reads 404 cleanly', async () => {
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      if (new URL(url).pathname === '/chat/deletions') {
        return jsonResponse({ deletions: [], next_cursor: null });
      }
      if (url.endsWith(`/chat/deletions/${THREAD}/retry`)) {
        expect(init.method).toBe('POST');
        return jsonResponse({
          deletion: {
            thread_id: THREAD,
            deleted_at: '2026-12-22T12:00:00.000Z',
            cleanup: { state: 'pending_cleanup', retryable: false, next_retry_at: '2026-12-22T12:00:01.000Z' },
          },
        });
      }
      if (url.endsWith(`/chat/threads/${THREAD}`)) {
        return jsonResponse({ error: 'not_found' }, 404);
      }
      throw new Error(`unexpected ${url}`);
    });
    const api = client(fetchImpl);
    expect((await api.listDeletions()).deletions).toEqual([]);
    expect((await api.retryDeletion(THREAD)).cleanup.state).toBe('pending_cleanup');
    await expect(api.getThread(THREAD)).rejects.toMatchObject({ status: 404, code: 'not_found' });
  });

  it('invokes the confirmed-session-end handoff only for 401/403 session-route answers', async () => {
    const onUnauthorized = vi.fn();
    const refused = (status: number) => new ChatSessionClient({
      baseUrl: 'http://agent.test',
      clientVersion: 9,
      getAuthToken: async () => 'token',
      fetch: async () => jsonResponse({ error: 'not_found' }, status),
      onUnauthorized,
    });

    await expect(refused(401).listThreads()).rejects.toMatchObject({ status: 401 });
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
    await expect(refused(403).getThread(THREAD)).rejects.toMatchObject({ status: 403 });
    expect(onUnauthorized).toHaveBeenCalledTimes(2);

    // 5xx, 404 and validation refusals are ordinary errors, not a session end.
    await expect(refused(500).listThreads()).rejects.toMatchObject({ status: 500 });
    await expect(refused(404).getThread(THREAD)).rejects.toMatchObject({ status: 404 });
    await expect(refused(422).renameThread(THREAD, 'x', 1)).rejects.toMatchObject({ status: 422 });
    expect(onUnauthorized).toHaveBeenCalledTimes(2);

    // Mutations and cleanup receipts share the one handoff.
    await expect(refused(401).deleteThread(THREAD)).rejects.toMatchObject({ status: 401 });
    await expect(refused(403).listDeletions()).rejects.toMatchObject({ status: 403 });
    await expect(refused(401).retryDeletion(THREAD)).rejects.toMatchObject({ status: 401 });
    expect(onUnauthorized).toHaveBeenCalledTimes(5);
  });
});
