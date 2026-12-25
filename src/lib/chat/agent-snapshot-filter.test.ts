import { describe, expect, it, vi } from 'vitest';

import { AnyWearChatAgent } from './agent-adapter';

const THREAD = '11111111-1111-4111-8111-111111111111';
const RUN = '22222222-2222-4222-8222-222222222222';
const encoder = new TextEncoder();

function sse(events: readonly Record<string, unknown>[]): Response {
  return new Response(new ReadableStream({
    start(controller) {
      for (const payload of events) controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
      controller.close();
    },
  }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

/** A run-scoped park projection: one assistant with the gated tool call only. */
const SNAPSHOT = {
  type: 'MESSAGES_SNAPSHOT',
  messages: [{
    id: '1b9550f3-1111-4111-8111-111111111111',
    role: 'assistant',
    content: '',
    toolCalls: [{
      id: 'call-1', type: 'function',
      function: { name: 'start_vto', arguments: '{"outfit_id":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"}' },
    }],
  }],
};

function runEvents(): Record<string, unknown>[] {
  return [
    { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` },
    { type: 'TEXT_MESSAGE_START', messageId: 'm1', role: 'assistant' },
    { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: 'Prior reply' },
    { type: 'TEXT_MESSAGE_END', messageId: 'm1' },
    SNAPSHOT,
    { type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#1`, outcome: { type: 'success' } },
  ];
}

function makeAgent(
  fetchImpl: (url: string, init: RequestInit) => Promise<Response>,
  onEvent?: (event: unknown) => void,
): AnyWearChatAgent {
  return new AnyWearChatAgent({
    baseUrl: 'http://localhost:3000',
    clientVersion: 25,
    getAuthToken: async () => 'token',
    getThreadId: () => THREAD,
    fetch: fetchImpl,
    ...(onEvent === undefined ? {} : { onEvent }),
  });
}

describe('a run-scoped park MESSAGES_SNAPSHOT never reaches the runtime subscriber', () => {
  it('runAgent drops only the snapshot: the runtime subscriber sees other events and callbacks', async () => {
    const observed: unknown[] = [];
    const agent = makeAgent(async (url) => {
      expect(url).toBe('http://localhost:3000/chat');
      return sse(runEvents());
    }, (event) => observed.push(event));

    const subscriber = {
      onEvent: vi.fn(),
      onMessagesSnapshotEvent: vi.fn(),
      onRunStartedEvent: vi.fn(),
      onTextMessageStartEvent: vi.fn(),
      onTextMessageContentEvent: vi.fn(),
      onTextMessageEndEvent: vi.fn(),
      onRunFinishedEvent: vi.fn(),
    };
    await agent.runAgent({}, subscriber);

    expect(subscriber.onMessagesSnapshotEvent).not.toHaveBeenCalled();
    expect(subscriber.onRunStartedEvent).toHaveBeenCalledTimes(1);
    expect(subscriber.onTextMessageStartEvent).toHaveBeenCalledTimes(1);
    expect(subscriber.onTextMessageContentEvent).toHaveBeenCalledTimes(1);
    expect(subscriber.onTextMessageEndEvent).toHaveBeenCalledTimes(1);
    expect(subscriber.onRunFinishedEvent).toHaveBeenCalledTimes(1);
    // The generic onEvent path also never hands the snapshot to the runtime
    // subscriber, while every other event is passed through.
    const seenBySubscriber = subscriber.onEvent.mock.calls.map(([params]) => params.event.type);
    expect(seenBySubscriber).not.toContain('MESSAGES_SNAPSHOT');
    expect(seenBySubscriber).toEqual(expect.arrayContaining([
      'RUN_STARTED', 'TEXT_MESSAGE_START', 'TEXT_MESSAGE_CONTENT', 'TEXT_MESSAGE_END', 'RUN_FINISHED',
    ]));
    // The agent-level observer (image hydration / page handlers) still observes
    // the wire event for bookkeeping; it is not the runtime's subscriber.
    expect(observed.some((event) => (event as { type?: string }).type === 'MESSAGES_SNAPSHOT')).toBe(true);
  });

  it('connectAgent drops only the snapshot from the stored-event replay', async () => {
    const observed: unknown[] = [];
    const agent = makeAgent(async (url) => {
      expect(url).toContain(`/chat/runs/${RUN}/events`);
      return sse(runEvents());
    }, (event) => observed.push(event));
    agent.setResumeState({ runId: RUN, status: 'waiting_approval', lastEventSeq: 0 });

    const subscriber = {
      onMessagesSnapshotEvent: vi.fn(),
      onRunStartedEvent: vi.fn(),
      onTextMessageContentEvent: vi.fn(),
      onRunFinishedEvent: vi.fn(),
    };
    await agent.connectAgent({}, subscriber);

    expect(subscriber.onMessagesSnapshotEvent).not.toHaveBeenCalled();
    expect(subscriber.onRunStartedEvent).toHaveBeenCalled();
    expect(subscriber.onTextMessageContentEvent).toHaveBeenCalled();
    expect(subscriber.onRunFinishedEvent).toHaveBeenCalled();
    expect(observed.some((event) => (event as { type?: string }).type === 'MESSAGES_SNAPSHOT')).toBe(true);
  });
});
