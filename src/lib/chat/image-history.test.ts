import { describe, expect, it, vi } from 'vitest';
import type { Message } from '@ag-ui/client';
import { fromAgUiMessages } from '@assistant-ui/react-ag-ui';

import { AnyWearChatAgent, dedupeBySeq } from './agent-adapter';
import {
  HistoryReadError,
  dedupeThreadHistoryEntries,
  historyEntriesExcludingRun,
  historyPath,
  hydrateMessageImages,
  hydrateSnapshotImageRefs,
  imageIdsInMessages,
  parseThreadHistoryPage,
  type ThreadHistoryEntry,
} from './history';
import { ImageUrlCache, chatImageUrlCache, clearChatImageUrlCache } from './image-url-cache';
import { applyJournalEvent, EMPTY_JOURNAL_MESSAGES, foldJournalMessages } from './journal-page';
import type { ChatImageUrlLookup } from './image-service';

const THREAD = '11111111-1111-4111-8111-111111111111';
const RUN = '22222222-2222-4222-8222-222222222222';
const RUN_2 = '55555555-5555-4555-8555-555555555555';
const CHAT_IMAGE = '33333333-3333-4333-8333-333333333333';
const WARDROBE_IMAGE = '66666666-6666-4666-8666-666666666666';
const DISPLAY = 'https://signed.test/image-display.webp';

const userMessage = {
  id: 'u1',
  role: 'user',
  content: [
    { type: 'text', text: 'Add this coat.' },
    {
      type: 'image',
      source: { type: 'url', value: `anywear-image:${CHAT_IMAGE}`, mimeType: 'image/jpeg' },
      metadata: { anywear: { imageId: CHAT_IMAGE } },
    },
  ],
};

const activityContent = {
  version: 1,
  images: [{ imageId: WARDROBE_IMAGE, itemId: 'item-1', name: 'Wool Coat' }],
};

const activityMessage = {
  id: 'a1:image',
  role: 'activity',
  activityType: 'anywear.image',
  content: activityContent,
};

const customRow = { payload: { type: 'CUSTOM', name: 'anywear.user_message', value: { message: userMessage } } };
const assistantTextRow = { payload: { type: 'TEXT_MESSAGE_CONTENT', messageId: 'a1', delta: 'Here it is.' } };
const activityRow = {
  payload: { type: 'ACTIVITY_SNAPSHOT', messageId: 'a1:image', activityType: 'anywear.image', content: activityContent, replace: true },
};

function okLookup(imageIds: readonly string[]): ChatImageUrlLookup {
  return new Map(imageIds.map((imageId) => [imageId, { status: 'ok' as const, url: DISPLAY }] as const));
}

describe('journal fold: image-bearing user messages and activities (#500)', () => {
  it('folds CUSTOM anywear.user_message into a user message with its image refs', () => {
    expect(foldJournalMessages([customRow])).toEqual([userMessage]);
  });

  it('dedupes a replayed user message by message id and keeps state identity when nothing changes', () => {
    const once = applyJournalEvent(EMPTY_JOURNAL_MESSAGES, customRow);
    expect(once.messages).toHaveLength(1);
    expect(applyJournalEvent(once, customRow)).toBe(once);
    const changed = applyJournalEvent(once, {
      payload: { type: 'CUSTOM', name: 'anywear.user_message', value: { message: { ...userMessage, content: 'changed' } } },
    });
    expect(changed.messages).toHaveLength(1);
    expect(changed.messages[0]).toEqual({ ...userMessage, content: 'changed' });
  });

  it('ignores other CUSTOM events and malformed user records', () => {
    const state = applyJournalEvent(EMPTY_JOURNAL_MESSAGES, customRow);
    for (const payload of [
      { type: 'CUSTOM', name: 'other', value: {} },
      { type: 'CUSTOM', name: 'anywear.user_message', value: { message: { id: 'u2', role: 'assistant', content: '' } } },
      { type: 'CUSTOM', name: 'anywear.user_message', value: null },
    ]) {
      expect(applyJournalEvent(state, { payload })).toBe(state);
    }
  });

  it('folds ACTIVITY_SNAPSHOT anywear.image after its owner and imports it as the named data part', () => {
    const messages = foldJournalMessages([customRow, assistantTextRow, activityRow]);
    expect(messages.map((message) => message.role)).toEqual(['user', 'assistant', 'activity']);
    expect(messages[2]).toEqual({ id: 'a1:image', role: 'activity', activityType: 'anywear.image', content: activityContent });

    const thread = fromAgUiMessages(messages);
    const user = thread.find((message) => message.role === 'user')!;
    expect(user.id).toBe('u1');
    expect(user.attachments?.[0]).toMatchObject({
      type: 'image',
      contentType: 'image/jpeg',
      content: [{
        type: 'image',
        image: `anywear-image:${CHAT_IMAGE}`,
        providerMetadata: { agui: { anywear: { imageId: CHAT_IMAGE } } },
      }],
    });
    const assistant = thread.find((message) => message.role === 'assistant')!;
    const data = (assistant.content as Array<{ type: string; name?: string; data?: unknown }>)
      .find((part) => part.type === 'data');
    expect(data?.name).toBe('agui-activity/anywear.image');
    expect(data?.data).toEqual(activityContent);
  });

  it('dedupes repeated activity snapshots by activity id (idempotent replay)', () => {
    const once = applyJournalEvent(EMPTY_JOURNAL_MESSAGES, assistantTextRow);
    const withActivity = applyJournalEvent(once, activityRow);
    expect(withActivity.messages).toHaveLength(2);
    expect(applyJournalEvent(withActivity, activityRow)).toBe(withActivity);
    const replaced = applyJournalEvent(withActivity, {
      payload: { ...activityRow.payload, content: { version: 1, images: [{ imageId: WARDROBE_IMAGE, name: 'Renamed' }] } },
    });
    expect(replaced.messages.filter((message) => message.role === 'activity')).toHaveLength(1);
    expect((replaced.messages[1] as { content: unknown }).content).toEqual({
      version: 1, images: [{ imageId: WARDROBE_IMAGE, name: 'Renamed' }],
    });
  });

  it('imports a parked MESSAGES_SNAPSHOT with the admitted UserMessage and its ActivityMessage as the same parts', () => {
    const snapshot: Message[] = [
      userMessage as unknown as Message,
      { id: 'a1', role: 'assistant', content: 'Here it is.' },
      activityMessage as unknown as Message,
    ];
    const thread = fromAgUiMessages(snapshot);
    expect(thread.map((message) => message.role)).toEqual(['user', 'assistant']);
    const [user, assistant] = thread;
    expect(user.attachments?.[0]).toMatchObject({ type: 'image' });
    const data = (assistant.content as Array<{ type: string; name?: string; data?: unknown }>)
      .find((part) => part.type === 'data');
    expect(data?.name).toBe('agui-activity/anywear.image');
    expect(data?.data).toEqual(activityContent);
  });
});

describe('image reference hydration', () => {
  it('resolves every referenced image once, rewrites user ImagePart sources, and keeps the imageId metadata', async () => {
    const cache = new ImageUrlCache(60_000, () => 1000);
    const resolve = vi.fn(async (ids: readonly string[]) => okLookup(ids));

    const hydrated = await hydrateMessageImages([userMessage as unknown as Message], resolve, cache);

    expect(resolve).toHaveBeenCalledWith([CHAT_IMAGE]);
    expect(imageIdsInMessages([userMessage as unknown as Message])).toEqual([CHAT_IMAGE]);
    const parts = (hydrated.messages[0] as { content: Array<Record<string, any>> }).content;
    expect(parts[1].source.value).toBe(DISPLAY);
    expect(parts[1].source.type).toBe('url');
    expect(parts[1].source.mimeType).toBe('image/jpeg');
    expect(parts[1].metadata).toEqual({ anywear: { imageId: CHAT_IMAGE } });
    expect(cache.get(CHAT_IMAGE)).toBe(DISPLAY);
    expect(hydrated.unavailable.size).toBe(0);
  });

  it('makes no image request for text-only messages', async () => {
    const resolve = vi.fn(async (ids: readonly string[]) => okLookup(ids));
    const textOnly = [{ id: 'u1', role: 'user', content: 'Just text.' }, { id: 'a1', role: 'assistant', content: 'Sure.' }];
    const hydrated = await hydrateMessageImages(textOnly as unknown as Message[], resolve, new ImageUrlCache());
    expect(resolve).not.toHaveBeenCalled();
    expect(hydrated.messages).toEqual(textOnly);
  });

  it('keeps the stable ref and reports an unavailable image when resolution says unavailable', async () => {
    const cache = new ImageUrlCache(60_000, () => 1000);
    const resolve = vi.fn(async (ids: readonly string[]) => new Map(ids.map((id) => [id, { status: 'unavailable' as const }] as const)));
    const hydrated = await hydrateMessageImages([userMessage as unknown as Message], resolve, cache);
    const part = (hydrated.messages[0] as { content: Array<Record<string, any>> }).content[1];
    expect(part.source.value).toBe(`anywear-image:${CHAT_IMAGE}`);
    expect(hydrated.unavailable.has(CHAT_IMAGE)).toBe(true);
    expect(cache.get(CHAT_IMAGE)).toBeUndefined();
  });

  it('reuses the memory-only cache for a repeat render and re-resolves after it is cleared', async () => {
    const cache = new ImageUrlCache(60_000, () => 1000);
    const resolve = vi.fn(async (ids: readonly string[]) => okLookup(ids));
    await hydrateMessageImages([userMessage as unknown as Message], resolve, cache);
    await hydrateMessageImages([userMessage as unknown as Message], resolve, cache);
    expect(resolve).toHaveBeenCalledTimes(1);
    cache.clear();
    await hydrateMessageImages([userMessage as unknown as Message], resolve, cache);
    expect(resolve).toHaveBeenCalledTimes(2);
  });

  it('collects user image refs and activity image refs for one batch', () => {
    expect(imageIdsInMessages([userMessage as unknown as Message, activityMessage as unknown as Message]))
      .toEqual([CHAT_IMAGE, WARDROBE_IMAGE]);
  });
});

describe('conversation-wide history parsing and paging', () => {
  const entry = (runId: string, message: Record<string, unknown>): Record<string, unknown> => ({ run_id: runId, message });

  it('parses a page, drops malformed entries and dedupes (run_id, message.id)', () => {
    const page = parseThreadHistoryPage({
      thread_id: THREAD,
      messages: [
        entry(RUN, { id: 'history:r1:0', role: 'assistant', content: 'one' }),
        entry(RUN, { id: 'history:r1:0', role: 'assistant', content: 'one' }),
        entry(RUN, { id: 'u1', role: 'user', content: 'Add this' }),
        { run_id: RUN, message: null },
        { message: { id: 'x', role: 'assistant', content: '' } },
      ],
      next_cursor: 'cursor-2',
    });
    expect(page.threadId).toBe(THREAD);
    expect(page.entries.map((item) => item.message.id)).toEqual(['history:r1:0', 'u1']);
    expect(page.nextCursor).toBe('cursor-2');
    expect(() => parseThreadHistoryPage(null)).toThrow();
  });

  it('drops the current durable run and keeps the other runs in order', () => {
    const entries: ThreadHistoryEntry[] = [
      { runId: RUN, message: { id: 'u1', role: 'user', content: 'one' } },
      { runId: RUN, message: { id: 'history:r1:0', role: 'assistant', content: 'reply' } },
      { runId: RUN_2, message: { id: 'u2', role: 'user', content: 'two' } },
      { runId: RUN_2, message: { id: 'history:r2:0', role: 'assistant', content: 'reply 2' } },
    ];
    const prior = historyEntriesExcludingRun(entries, RUN_2);
    expect(prior.map((item) => `${item.runId}:${item.message.id}`)).toEqual([`${RUN}:u1`, `${RUN}:history:r1:0`]);
    expect(dedupeThreadHistoryEntries([...entries, ...entries])).toHaveLength(4);
  });

  it('builds the paged history path with the opaque cursor and a bounded limit', () => {
    expect(historyPath(THREAD)).toBe(`/chat/threads/${THREAD}/messages?limit=100`);
    expect(historyPath(THREAD, 'opaque_cursor', 50)).toBe(`/chat/threads/${THREAD}/messages?limit=50&after=opaque_cursor`);
  });

  it('pages readThreadHistory until next_cursor is null and dedupes across pages', async () => {
    const urls: string[] = [];
    const pages: Record<string, unknown> = {
      [`/chat/threads/${THREAD}/messages?limit=100`]: {
        thread_id: THREAD,
        messages: [
          entry(RUN, { id: 'u1', role: 'user', content: 'one' }),
          entry(RUN, { id: 'history:r1:0', role: 'assistant', content: 'reply' }),
        ],
        next_cursor: 'cursor-2',
      },
      [`/chat/threads/${THREAD}/messages?limit=100&after=cursor-2`]: {
        thread_id: THREAD,
        messages: [
          entry(RUN, { id: 'history:r1:0', role: 'assistant', content: 'reply' }),
          entry(RUN_2, { id: 'u2', role: 'user', content: 'two' }),
          entry(RUN_2, { id: 'history:r2:0', role: 'assistant', content: 'reply 2' }),
        ],
        next_cursor: null,
      },
    };
    const agent = new AnyWearChatAgent({
      baseUrl: 'http://agent.test',
      clientVersion: 21,
      getAuthToken: async () => 'token',
      getDurableRunId: () => null,
      getThreadId: () => THREAD,
      getTurnId: () => null,
      fetch: async (url: string) => {
        urls.push(url);
        const path = url.slice('http://agent.test'.length);
        return new Response(JSON.stringify(pages[path]), { status: 200, headers: { 'content-type': 'application/json' } });
      },
    });

    const entries = (await agent.readThreadHistory(THREAD)).entries;

    expect(urls).toEqual([
      `http://agent.test/chat/threads/${THREAD}/messages?limit=100`,
      `http://agent.test/chat/threads/${THREAD}/messages?limit=100&after=cursor-2`,
    ]);
    expect(entries.map((item) => `${item.runId}:${item.message.id}`)).toEqual([
      `${RUN}:u1`, `${RUN}:history:r1:0`, `${RUN_2}:u2`, `${RUN_2}:history:r2:0`,
    ]);
  });

  it('surfaces the HTTP status and code of a failed history read', async () => {
    const agent = (status: number, body: unknown) => new AnyWearChatAgent({
      baseUrl: 'http://agent.test',
      clientVersion: 21,
      getAuthToken: async () => 'token',
      getDurableRunId: () => null,
      getThreadId: () => THREAD,
      getTurnId: () => null,
      fetch: async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }),
    });
    const notFound = await agent(404, { error: 'not_found' }).readThreadHistory(THREAD).catch((error: unknown) => error);
    expect(notFound).toBeInstanceOf(HistoryReadError);
    expect((notFound as HistoryReadError).status).toBe(404);
    const invalid = await agent(400, { error: 'invalid_cursor' }).readThreadHistory(THREAD).catch((error: unknown) => error);
    expect((invalid as HistoryReadError).code).toBe('invalid_cursor');
  });

  it('adopts a history page revision and operations only on the default read or an explicit commit', async () => {
    const page = (revision: string, send: boolean) => ({
      thread_id: THREAD,
      transcript_revision: revision,
      operations: { send, edit: true, retry: true },
      messages: [],
      next_cursor: null,
    });
    const pages = [page('7', true), page('9', false)];
    const agent = new AnyWearChatAgent({
      baseUrl: 'http://agent.test',
      clientVersion: 21,
      getAuthToken: async () => 'token',
      getDurableRunId: () => null,
      getThreadId: () => THREAD,
      getTurnId: () => null,
      fetch: async () => new Response(JSON.stringify(pages.shift()), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    });

    const committed = await agent.readThreadHistory(THREAD);
    expect(committed.transcriptRevision).toBe('7');
    expect(agent.transcriptRevision).toBe('7');
    expect(agent.operations?.send).toBe(true);

    // A gate-owning rebuild reads without adopting: a superseded page cannot
    // overwrite the committed revision/operations while it is in flight.
    const owned = await agent.readThreadHistory(THREAD, { adopt: false });
    expect(owned.transcriptRevision).toBe('9');
    expect(agent.transcriptRevision).toBe('7');
    expect(agent.operations?.send).toBe(true);

    agent.adoptHistoryState(owned);
    expect(agent.transcriptRevision).toBe('9');
    expect(agent.operations?.send).toBe(false);
  });
});

describe('sequence-cursor dedupe', () => {
  it('keeps the first row of each metadata.anywear.seq and drops replays', () => {
    const kept = dedupeBySeq([
      { seq: 1, kind: 'TEXT_MESSAGE_CONTENT', payload: {} as never },
      { seq: 1, kind: 'TEXT_MESSAGE_CONTENT', payload: {} as never },
      { seq: 2, kind: 'RUN_FINISHED', payload: {} as never },
    ]);
    expect(kept.map((row) => row.seq)).toEqual([1, 2]);
  });
});

describe('live snapshot image-ref hydration (#500)', () => {
  it('rewrites stable anywear-image:<id> user refs from the memory cache without mutating the input', () => {
    const cache = new ImageUrlCache(60_000, () => 1000);
    cache.set(CHAT_IMAGE, DISPLAY);
    const snapshot = [JSON.parse(JSON.stringify(userMessage)), { id: 'a1', role: 'assistant', content: 'reply' }];
    const hydrated = hydrateSnapshotImageRefs(snapshot, cache) as typeof snapshot;
    expect(hydrated).not.toBe(snapshot);
    expect(hydrated[0].content[1].source.value).toBe(DISPLAY);
    expect(hydrated[0].content[1].metadata).toEqual({ anywear: { imageId: CHAT_IMAGE } });
    expect(snapshot[0].content[1].source.value).toBe(`anywear-image:${CHAT_IMAGE}`);
    expect(hydrated[1]).toBe(snapshot[1]);
  });

  it('leaves an uncached ref intact and returns the same array when nothing changed', () => {
    const snapshot = [JSON.parse(JSON.stringify(userMessage))];
    const hydrated = hydrateSnapshotImageRefs(snapshot, new ImageUrlCache());
    expect(hydrated).toBe(snapshot);
    expect((hydrated[0] as typeof snapshot[number]).content[1].source.value).toBe(`anywear-image:${CHAT_IMAGE}`);
  });

  it('hydrates a live MESSAGES_SNAPSHOT in the agent subscriber BEFORE a later run subscriber (the runtime) sees it', async () => {
    clearChatImageUrlCache();
    chatImageUrlCache.set(CHAT_IMAGE, DISPLAY);
    const encoder = new TextEncoder();
    const events = [
      { type: 'RUN_STARTED', threadId: 'thread-1', runId: 'run-1#1' },
      { type: 'MESSAGES_SNAPSHOT', messages: [JSON.parse(JSON.stringify(userMessage))] },
      { type: 'RUN_FINISHED', threadId: 'thread-1', runId: 'run-1#1', outcome: { type: 'success' } },
    ].map((body, index) => ({ ...body, metadata: { anywear: { seq: index + 1 } } }));
    const agent = new AnyWearChatAgent({
      baseUrl: 'http://agent.test',
      clientVersion: 21,
      getAuthToken: async () => 'token',
      getDurableRunId: () => null,
      getThreadId: () => 'thread-1',
      getTurnId: () => null,
      fetch: async () => new Response(new ReadableStream({
        start(controller) {
          for (const payload of events) controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
          controller.close();
        },
      }), { status: 200, headers: { 'content-type': 'text/event-stream' } }),
    });
    let seenByRuntime: Array<{ content: Array<{ source?: { value?: string } }> }> = [];
    await agent.runAgent({}, {
      onMessagesSnapshotEvent: ({ event }) => {
        seenByRuntime = (event as { messages: typeof seenByRuntime }).messages;
      },
    });
    expect(seenByRuntime[0].content[1].source?.value).toBe(DISPLAY);
    expect(seenByRuntime[0].content[1].source?.value).not.toContain('anywear-image:');
    clearChatImageUrlCache();
  });
});
