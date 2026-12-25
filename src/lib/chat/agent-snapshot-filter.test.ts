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

function openSseTail() {
  let controller: ReadableStreamDefaultController<Uint8Array> | undefined;
  let cancelled = false;
  const closed = false;
  const response = new Response(new ReadableStream<Uint8Array>({
    start(value) { controller = value; },
    cancel() { cancelled = true; },
  }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  return {
    response,
    push(events: readonly Record<string, unknown>[]) {
      for (const payload of events) {
        controller?.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
      }
    },
    keepalive() {
      controller?.enqueue(encoder.encode(': anywear-keepalive\n\n'));
    },
    get cancelled() { return cancelled; },
    get closed() { return closed; },
  };
}

function withSeq(
  events: ReadonlyArray<Record<string, unknown> & { readonly seq: number }>,
): Record<string, unknown>[] {
  return events.map((raw) => {
    const { seq, ...body } = raw;
    return { ...body, metadata: { anywear: { seq } } };
  });
}

function interruptGate(id: string): Record<string, unknown> {
  return {
    id, reason: 'tool_call', message: `${id} gate`, toolCallId: 'call-1',
    expiresAt: '2030-01-01T00:00:00.000Z',
  };
}

describe('stored-event replay on an open parked tail with a wire-only resume bound', () => {
  it('delivers the on-bound terminal and completes without waiting for the SSE stream to close', async () => {
    const wire = withSeq([
      { seq: 1, type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#0` },
      { seq: 2, type: 'TEXT_MESSAGE_START', messageId: 'm1', role: 'assistant' },
      { seq: 3, type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: 'Before approval' },
      { seq: 4, type: 'TEXT_MESSAGE_END', messageId: 'm1' },
      {
        seq: 5, type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#0`,
        outcome: { type: 'interrupt', interrupts: [interruptGate('approval-1')] },
      },
    ]);
    const stream = openSseTail();
    stream.push(wire);
    stream.keepalive();
    const agent = makeAgent(async () => stream.response);
    // Wire-only bound: the terminal's seq. A trailing audit row (seq 6) is not
    // part of the SSE wire events and must not delay the terminal.
    const wireBound = (wire.at(-1)!.metadata as { anywear: { seq: number } }).anywear.seq;
    expect(wireBound).toBe(5);
    agent.setResumeState({ runId: RUN, status: 'waiting_approval', lastEventSeq: wireBound });
    const observed: Array<Record<string, unknown>> = [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        agent.connectAgent({}, {
          onEvent: (params) => { observed.push(params.event as unknown as Record<string, unknown>); },
        }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('connect waited for the open SSE tail to close')), 1000);
        }),
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
    expect(observed.map((event) => event.type)).toEqual([
      'RUN_STARTED', 'TEXT_MESSAGE_START', 'TEXT_MESSAGE_CONTENT', 'TEXT_MESSAGE_END', 'RUN_FINISHED',
    ]);
    expect(observed.filter((event) => event.type === 'RUN_FINISHED')).toHaveLength(1);
    expect(JSON.stringify(observed.at(-1))).toContain('approval-1');
    expect(stream.cancelled).toBe(true);
    expect(stream.closed).toBe(false);
  });

  it('drops the superseded wire terminal, skips the audit gap and completes at the revised on-bound terminal on an open tail', async () => {
    const wire = withSeq([
      { seq: 1, type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#0` },
      { seq: 2, type: 'TEXT_MESSAGE_START', messageId: 'm1', role: 'assistant' },
      { seq: 3, type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: 'Before approval' },
      { seq: 4, type: 'TEXT_MESSAGE_END', messageId: 'm1' },
      {
        seq: 5, type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#0`,
        outcome: { type: 'interrupt', interrupts: [interruptGate('approval-1')] },
      },
      // seq 6 is an audit row (not in the SSE wire events)
      { seq: 7, type: 'STATE_SNAPSHOT', snapshot: { phase: 'waiting_approval' } },
      {
        seq: 8, type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#0`,
        outcome: { type: 'interrupt', interrupts: [interruptGate('approval-2')] },
      },
    ]);
    const stream = openSseTail();
    stream.push(wire);
    stream.keepalive();
    const agent = makeAgent(async () => stream.response);
    const wireBound = (wire.at(-1)!.metadata as { anywear: { seq: number } }).anywear.seq;
    expect(wireBound).toBe(8);
    agent.setResumeState({ runId: RUN, status: 'waiting_approval', lastEventSeq: wireBound });
    const observed: Array<Record<string, unknown>> = [];
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        agent.connectAgent({}, {
          onEvent: (params) => { observed.push(params.event as unknown as Record<string, unknown>); },
        }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('connect waited for the open revised SSE tail to close')), 1000);
        }),
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
    expect(observed.map((event) => event.type)).toEqual([
      'RUN_STARTED', 'TEXT_MESSAGE_START', 'TEXT_MESSAGE_CONTENT', 'TEXT_MESSAGE_END',
      'STATE_SNAPSHOT', 'RUN_FINISHED',
    ]);
    expect(observed.filter((event) => event.type === 'RUN_FINISHED')).toHaveLength(1);
    expect(JSON.stringify(observed.at(-1))).toContain('approval-2');
    expect(JSON.stringify(observed)).not.toContain('approval-1');
    expect(stream.cancelled).toBe(true);
    expect(stream.closed).toBe(false);
  });
});

describe('stored-event replay across a #529 selection revision', () => {
  const revisionEvents = (): Record<string, unknown>[] => {
    const events: Record<string, unknown>[] = [
      { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` },
      { type: 'TEXT_MESSAGE_START', messageId: 'm1', role: 'assistant' },
      { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: 'Before approval' },
      { type: 'TEXT_MESSAGE_END', messageId: 'm1' },
      {
        type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#1`,
        outcome: {
          type: 'interrupt',
          interrupts: [{
            id: 'approval-1', reason: 'tool_call', message: 'First gate', toolCallId: 'call-1',
            expiresAt: '2030-01-01T00:00:00.000Z',
          }],
        },
      },
      { type: 'STATE_SNAPSHOT', snapshot: { phase: 'waiting_approval' } },
      {
        type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#1`,
        outcome: {
          type: 'interrupt',
          interrupts: [{
            id: 'approval-2', reason: 'tool_call', message: 'Revised gate', toolCallId: 'call-1',
            expiresAt: '2030-01-01T00:00:00.000Z',
          }],
        },
      },
    ];
    return events.map((event, index) => ({
      ...event,
      metadata: { anywear: { seq: index + 1 } },
    }));
  };

  it('skips the superseded terminal and delivers the appended current terminal instead of failing validation', async () => {
    const agent = makeAgent(async () => sse(revisionEvents()));
    agent.setResumeState({ runId: RUN, status: 'waiting_approval', lastEventSeq: 7 });
    const observed: Array<Record<string, unknown>> = [];
    await agent.connectAgent({}, {
      onEvent: (params) => { observed.push(params.event as unknown as Record<string, unknown>); },
    });
    expect(observed.map((event) => event.type)).toEqual([
      'RUN_STARTED', 'TEXT_MESSAGE_START', 'TEXT_MESSAGE_CONTENT', 'TEXT_MESSAGE_END',
      'STATE_SNAPSHOT', 'RUN_FINISHED',
    ]);
    expect(observed.filter((event) => event.type === 'RUN_FINISHED')).toHaveLength(1);
    expect(JSON.stringify(observed.at(-1))).toContain('approval-2');
    expect(JSON.stringify(observed)).not.toContain('approval-1');
  });

  it('keeps the first-terminator behavior when the resume has no known last event sequence', async () => {
    const agent = makeAgent(async () => sse(revisionEvents()));
    agent.setResumeState({ runId: RUN, status: 'waiting_approval', lastEventSeq: 0 });
    const observed: Array<Record<string, unknown>> = [];
    await agent.connectAgent({}, {
      onEvent: (params) => { observed.push(params.event as unknown as Record<string, unknown>); },
    });
    expect(observed.filter((event) => event.type === 'RUN_FINISHED')).toHaveLength(1);
    expect(JSON.stringify(observed)).toContain('approval-1');
  });

  it('delivers a real earlier attempt terminal when a new RUN_STARTED follows it', async () => {
    const bodies: Record<string, unknown>[] = [
      { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#0` },
      { type: 'TEXT_MESSAGE_START', messageId: 'm1', role: 'assistant' },
      { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: 'First attempt' },
      { type: 'TEXT_MESSAGE_END', messageId: 'm1' },
      {
        type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#0`,
        outcome: {
          type: 'interrupt',
          interrupts: [{
            id: 'approval-1', reason: 'tool_call', message: 'Gate', toolCallId: 'call-1',
            expiresAt: '2030-01-01T00:00:00.000Z',
          }],
        },
      },
      { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` },
      { type: 'TEXT_MESSAGE_START', messageId: 'm2', role: 'assistant' },
      { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm2', delta: 'Second attempt' },
      { type: 'TEXT_MESSAGE_END', messageId: 'm2' },
      { type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#1`, outcome: { type: 'success' } },
    ];
    const events = bodies.map((event, index) => ({
      ...event,
      metadata: { anywear: { seq: index + 1 } },
    }));
    const agent = makeAgent(async () => sse(events));
    agent.setResumeState({ runId: RUN, status: 'running', lastEventSeq: 10 });
    const observed: Array<Record<string, unknown>> = [];
    await agent.connectAgent({}, {
      onEvent: (params) => { observed.push(params.event as unknown as Record<string, unknown>); },
    });
    const terminal = observed.filter((event) => event.type === 'RUN_FINISHED');
    expect(terminal).toHaveLength(2);
    expect(JSON.stringify(terminal[0])).toContain('approval-1');
    expect(JSON.stringify(terminal[1])).toContain('"type":"success"');
    expect(observed.map((event) => event.type)).toContain('RUN_STARTED');
    expect(observed.some((event) => event.type === 'TEXT_MESSAGE_CONTENT'
      && JSON.stringify(event).includes('Second attempt'))).toBe(true);
  });
});
