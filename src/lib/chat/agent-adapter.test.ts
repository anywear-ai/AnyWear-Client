// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
  AnyWearChatAgent,
  classifyRefusal,
  DEFAULT_DRAIN_IDLE_MS,
  dedupeBySeq,
  eventsPath,
  interruptsInJournal,
  mergeJournal,
  messagesInJournal,
  parseApprovalsPage,
  parseJournalPage,
  seqOfEvent,
  type JournalEvent,
} from './agent-adapter';
import { foldJournalMessages } from './journal-page';

// The app-owned adapter is the framework-free seam: it authenticates, announces
// the Client version, latches the two terminal answers and reads the journal.
// Every test below drives the real class over an injected transport, so no test
// asserts the adapter's source text.

const BASE = 'https://api.example.test';
const THREAD = '11111111-1111-4111-8111-111111111111';
const RUN = '22222222-2222-4222-8222-222222222222';

function sseResponse(events: readonly unknown[]): Response {
  const body = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('');
  return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/** One applied event carries its journal position in `metadata.anywear.seq`. */
function withSeq(event: Record<string, unknown>, seq: number): Record<string, unknown> {
  return { ...event, metadata: { ...(event.metadata as object ?? {}), anywear: { seq } } };
}

/** A complete run with one text message and no snapshot. */
function successEvents(): Record<string, unknown>[] {
  return [
    withSeq({ type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` }, 1),
    withSeq({ type: 'TEXT_MESSAGE_START', messageId: 'm1', role: 'assistant' }, 2),
    withSeq({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: 'Hello' }, 3),
    withSeq({ type: 'TEXT_MESSAGE_END', messageId: 'm1' }, 4),
    withSeq({ type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#1`, outcome: { type: 'success' } }, 5),
  ];
}

/** The official Path A tool-approval gate (S1 wire schema). */
function approvalGate(id = 'approval-1', toolCallId = 'call-1'): Record<string, unknown> {
  return {
    id,
    reason: 'tool_call',
    toolCallId,
    message: 'approval required for start_vto',
    expiresAt: '2030-01-01T00:00:00.000Z',
    responseSchema: {
      type: 'object',
      properties: { approved: { type: 'boolean' }, reason: { type: 'string' } },
      required: ['approved'],
    },
  };
}

const parkedMessages = [{
  id: 'snapshot-1',
  role: 'assistant',
  content: 'Hello',
  toolCalls: [{ id: 'call-1', type: 'function', function: { name: 'start_vto', arguments: '{}' } }],
}];
const parkedInterrupts = [approvalGate()];

function parkedEvents(): Record<string, unknown>[] {
  return [
    ...successEvents().slice(0, -1),
    withSeq({ type: 'STATE_SNAPSHOT', snapshot: {} }, 5),
    withSeq({ type: 'MESSAGES_SNAPSHOT', messages: parkedMessages }, 6),
    withSeq({
      type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#1`,
      outcome: { type: 'interrupt', interrupts: parkedInterrupts },
    }, 7),
  ];
}

function resumedEvents(): Record<string, unknown>[] {
  return [
    ...parkedEvents(),
    withSeq({ type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#2` }, 8),
    withSeq({ type: 'TEXT_MESSAGE_START', messageId: 'm2', role: 'assistant' }, 9),
    withSeq({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'm2', delta: 'A coat.' }, 10),
    withSeq({ type: 'TEXT_MESSAGE_END', messageId: 'm2' }, 11),
    withSeq({ type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#2`, outcome: { type: 'success' } }, 12),
  ];
}

interface Harness {
  readonly agent: AnyWearChatAgent;
  readonly calls: Array<{ readonly url: string; readonly init: RequestInit }>;
}

function harness(options: {
  readonly transport?: (url: string, init: RequestInit) => Promise<Response>;
  readonly durableRunId?: string | null;
  readonly turnId?: string | null;
} = {}): Harness {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const agent = new AnyWearChatAgent({
    baseUrl: BASE,
    clientVersion: 21,
    getAuthToken: async () => 'token-abc',
    getDurableRunId: () => options.durableRunId ?? null,
    getThreadId: () => THREAD,
    getTurnId: () => options.turnId ?? 'turn-1',
    fetch: async (url, init) => {
      calls.push({ url, init });
      if (options.transport !== undefined) return options.transport(url, init);
      return sseResponse(successEvents());
    },
  });
  return { agent, calls };
}

function headersOf(init: RequestInit): Headers {
  return new Headers(init.headers);
}

/** The run row's authoritative status for one journal fixture (D22). */
function statusOf(events: readonly Record<string, unknown>[]): { status: string; terminal: boolean; lastSeq: number } {
  const last = events.at(-1);
  const lastSeq = (last?.metadata as { anywear?: { seq?: number } } | undefined)?.anywear?.seq ?? 0;
  if (last?.type === 'RUN_FINISHED' && (last.outcome as { type?: string } | undefined)?.type === 'interrupt') {
    return { status: 'waiting_approval', terminal: false, lastSeq };
  }
  if (last?.type === 'RUN_ERROR') return { status: 'failed', terminal: true, lastSeq };
  if (last?.type === 'RUN_FINISHED') return { status: 'succeeded', terminal: true, lastSeq };
  return { status: 'running', terminal: false, lastSeq };
}

function journalHarness(events: readonly unknown[]): Harness {
  const state = statusOf(events as readonly Record<string, unknown>[]);
  return harness({
    durableRunId: RUN,
    transport: async (url, init) => {
      if (url.includes('/events')) {
        if (headersOf(init).get('accept') === 'application/json') {
          return jsonResponse({ run_id: RUN, ...state, events: [] });
        }
        return sseResponse(events);
      }
      return jsonResponse({ approvals: [] });
    },
  });
}

function expectOnlyReplayAndApprovals(calls: Harness['calls']): void {
  // D22: the cold rebuild always reads the authoritative run status (the JSON
  // events path) in addition to the SSE replay and the pending approvals read.
  expect(calls).toHaveLength(3);
  expect(calls[0].url).toBe(`${BASE}${eventsPath(RUN, 0)}`);
  expect(headersOf(calls[0].init).get('accept')).toBe('text/event-stream');
  expect(calls[1].url).toBe(`${BASE}/chat/approvals`);
  expect(calls[2].url).toContain(`${BASE}/chat/runs/${RUN}/events?after_seq=`);
  expect(headersOf(calls[2].init).get('accept')).toBe('application/json');
}

describe('AnyWearChatAgent — the request it sends', () => {
  it('authenticates every request and announces the Client version', async () => {
    const { agent, calls } = harness();
    await agent.runAgent({});

    expect(calls[0].url).toBe(`${BASE}/chat`);
    const headers = headersOf(calls[0].init);
    expect(headers.get('authorization')).toBe('Bearer token-abc');
    expect(headers.get('X-AnyWear-Client-Version')).toBe('21');
  });

  it('carries the conversation thread and the turn key in forwardedProps.turnId', async () => {
    const { agent, calls } = harness({ turnId: 'turn-9' });
    await agent.runAgent({});

    const body = JSON.parse(String(calls[0].init.body)) as {
      threadId: string;
      runId: string;
      forwardedProps: { turnId: string };
    };
    expect(body.threadId).toBe(THREAD);
    expect(body.forwardedProps.turnId).toBe('turn-9');
    expect(body.runId).toEqual(expect.any(String));
  });

  it('mints a turn key for each ordinary new run, never on resume, and keeps the Edit/Retry key across that admission', async () => {
    let turnId: string | null = null;
    let minted = 0;
    const bodies: Array<{ forwardedProps?: { turnId?: string }; resume?: unknown[] }> = [];
    const agent = new AnyWearChatAgent({
      baseUrl: BASE,
      clientVersion: 21,
      getAuthToken: async () => 'token',
      getDurableRunId: () => null,
      getThreadId: () => THREAD,
      getTurnId: () => turnId,
      startTurn: () => {
        minted += 1;
        turnId = `turn-${minted}`;
      },
      fetch: async (_url, init) => {
        bodies.push(JSON.parse(String(init.body)));
        return sseResponse(successEvents());
      },
    });
    expect(turnId).toBeNull();

    await agent.runAgent({});
    expect(turnId).toBe('turn-1');
    expect(bodies[0].forwardedProps?.turnId).toBe('turn-1');

    // A resume continues the same run, so the official composer's resume path
    // must not mint another key.
    await agent.runAgent({ resume: [{ interruptId: 'approval-1', status: 'resolved', payload: { approved: true } }] });
    expect(turnId).toBe('turn-1');
    expect(bodies[1].resume).toHaveLength(1);
    expect(bodies[1].forwardedProps?.turnId).toBe('turn-1');

    // D21/D22: an ordinary new run mints its own key.
    await agent.runAgent({});
    expect(turnId).toBe('turn-2');
    expect(bodies[2].forwardedProps?.turnId).toBe('turn-2');

    // #528: an Edit/Retry admission carries the fresh key the page minted at
    // confirmation; the adapter must not mint another one for that same
    // admission, so a transport retry of the staged command dedups.
    turnId = 'turn-edit';
    agent.setRunCommand({
      kind: 'retry',
      retryTarget: { version: 1, targetAssistantId: 'history:run-1:1' },
    });
    const before = minted;
    await agent.runAgent({});
    expect(minted).toBe(before);
    expect(bodies[3].forwardedProps?.turnId).toBe('turn-edit');
  });
});

describe('AnyWearChatAgent — the two terminal latches', () => {
  it('latches the run a 409 run_active names', async () => {
    const { agent } = harness({
      transport: async () => jsonResponse({ error: 'run_active', run_id: 'run-7', status: 'running' }, 409),
    });

    await expect(agent.runAgent({})).rejects.toThrow();
    expect(agent.latch).toEqual({ kind: 'conflict', runId: 'run-7', status: 'running' });
    agent.clearLatch();
    expect(agent.latch).toEqual({ kind: 'idle' });
  });

  it('recognises the refusal the agent emits at the top level', async () => {
    const { agent } = harness({
      transport: async () => jsonResponse({
        error: 'CLIENT_VERSION_UNSUPPORTED',
        minimum_client_version: 21,
        received_client_version: 20,
      }, 400),
    });

    await expect(agent.runAgent({})).rejects.toThrow();
    expect(agent.latch).toEqual({
      kind: 'refusal',
      refusal: { minimumClientVersion: 21, receivedClientVersion: 20, detailsReported: true },
    });
  });

  it('recognises the same refusal where AnyWear-Service nests it under details', () => {
    // One parser, both placements: the two producers cannot drift into two
    // Client behaviours.
    const flat = classifyRefusal(400, {
      error: 'CLIENT_VERSION_UNSUPPORTED',
      minimum_client_version: 21,
      received_client_version: null,
    });
    const nested = classifyRefusal(400, {
      error: 'CLIENT_VERSION_UNSUPPORTED',
      details: { minimum_client_version: 21, received_client_version: null },
    });
    expect(flat).toEqual(nested);
    expect(flat).toEqual({
      kind: 'refusal',
      refusal: { minimumClientVersion: 21, receivedClientVersion: null, detailsReported: true },
    });
  });

  it('does not latch an ordinary failure', async () => {
    const { agent } = harness({
      transport: async () => jsonResponse({ error: 'invalid_request' }, 422),
    });
    await expect(agent.runAgent({})).rejects.toThrow();
    expect(agent.latch).toEqual({ kind: 'idle' });
  });
});

describe('AnyWearChatAgent — the journal', () => {
  it('advances the warm cursor only by the positions it applied', async () => {
    const { agent } = harness();
    expect(agent.appliedSeq).toBe(0);

    await agent.runAgent({});

    expect(agent.appliedSeq).toBe(5);
    // A replayed event never moves the cursor backwards and never repeats work.
    expect(agent.noteApplied({ metadata: { anywear: { seq: 3 } } })).toBe(false);
    expect(agent.appliedSeq).toBe(5);
  });

  it('remembers the wire message whose text the live stream painted', async () => {
    // The runtime materializes no part for an empty text buffer, so a reattach
    // needs to know which wire message the live stream actually painted (#473).
    const { agent } = harness();
    expect(agent.liveTextMessageId).toBeUndefined();

    await agent.runAgent({});

    expect(agent.liveTextMessageId).toBe('m1');
    agent.reset();
    expect(agent.liveTextMessageId).toBeUndefined();
  });

  it('records no painted text for a start whose only delta is empty', async () => {
    const { agent } = harness({
      transport: async () => sseResponse([
        withSeq({ type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` }, 1),
        withSeq({ type: 'TEXT_MESSAGE_START', messageId: 'm2', role: 'assistant' }, 2),
        withSeq({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'm2', delta: '' }, 3),
        withSeq({ type: 'TEXT_MESSAGE_END', messageId: 'm2' }, 4),
        withSeq({ type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#1`, outcome: { type: 'success' } }, 5),
      ]),
    });

    await agent.runAgent({});

    expect(agent.liveTextMessageId).toBeUndefined();
  });

  it('records no painted text for a whitespace-only delta', async () => {
    // The Agent forwards whitespace-only deltas verbatim, and the runtime paints
    // no part until the buffer trims non-empty, so such a delta names no bubble.
    const { agent } = harness({
      transport: async () => sseResponse([
        withSeq({ type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` }, 1),
        withSeq({ type: 'TEXT_MESSAGE_START', messageId: 'm2', role: 'assistant' }, 2),
        withSeq({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'm2', delta: ' ' }, 3),
        withSeq({ type: 'TEXT_MESSAGE_END', messageId: 'm2' }, 4),
        withSeq({ type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#1`, outcome: { type: 'success' } }, 5),
      ]),
    });

    await agent.runAgent({});

    expect(agent.liveTextMessageId).toBeUndefined();
  });

  it('forgets the painted message when a new attempt starts', async () => {
    let call = 0;
    const { agent } = harness({
      transport: async () => sseResponse(call++ === 0 ? successEvents() : [
        withSeq({ type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#2` }, 6),
        withSeq({ type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#2`, outcome: { type: 'success' } }, 7),
      ]),
    });
    await agent.runAgent({});
    expect(agent.liveTextMessageId).toBe('m1');

    await agent.runAgent({});

    expect(agent.liveTextMessageId).toBeUndefined();
  });

  it('reattaches over the journal SSE stream from the position it applied', async () => {
    // A committed tail the surface has not seen: only these are returned.
    const suffix = [
      withSeq({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: ' tail' }, 6),
      withSeq({ type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#1`, outcome: { type: 'success' } }, 7),
    ];
    const { agent, calls } = harness({
      durableRunId: RUN,
      transport: async (url) => {
        if (url.includes('/events')) return sseResponse(suffix);
        return sseResponse(successEvents());
      },
    });
    await agent.runAgent({});
    expect(agent.appliedSeq).toBe(5);

    const warm = await agent.warmReattach();

    const read = calls[calls.length - 1];
    expect(read.url).toBe(`${BASE}${eventsPath(RUN, 5)}`);
    expect(read.url).toContain('after_seq=5');
    // The read is the streaming form the design specifies, not the JSON page.
    expect(new Headers(read.init.headers).get('accept')).toBe('text/event-stream');
    // Exactly the suffix: nothing the surface already applied is applied again.
    expect(warm.events.map((event) => event.seq)).toEqual([6, 7]);
    expect(warm.terminated).toBe(true);
    expect(agent.appliedSeq).toBe(5);
    agent.adoptCursor(7);
    agent.adoptCursor(6);
    expect(agent.appliedSeq).toBe(7);
  });

  it('restores a saved warm cursor for a whole-reply Refresh rollback', () => {
    const { agent } = harness();
    agent.adoptCursor(7);
    agent.restoreCursor(3);
    expect(agent.appliedSeq).toBe(3);
    agent.restoreCursor(-1);
    expect(agent.appliedSeq).toBe(0);
  });

  it('returns the committed rows on clean EOF without acknowledging them or requesting JSON', async () => {
    const { agent, calls } = harness({ durableRunId: RUN, transport: async () => sseResponse([
      withSeq({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: ' tail' }, 6),
    ]) });
    agent.adoptCursor(5);
    const read = await agent.warmReattach();
    expect(read.terminated).toBe(false);
    expect(read.events.map(({ seq }) => seq)).toEqual([6]);
    expect(agent.appliedSeq).toBe(5);
    expect(calls).toHaveLength(1);
    expect(new Headers(calls[0].init.headers).get('accept')).toBe('text/event-stream');
  });

  it('does not acknowledge an incomplete read when a socket drops after a frame', async () => {
    const frame = withSeq({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: ' tail' }, 6);
    const body = new ReadableStream({
      start(controller) { controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(frame)}\n\n`)); },
      pull(controller) { controller.error(new TypeError('dropped')); },
    });
    const { agent } = harness({ durableRunId: RUN, transport: async () => new Response(body) });
    agent.adoptCursor(5);
    await expect(agent.warmReattach()).rejects.toThrow('dropped');
    expect(agent.appliedSeq).toBe(5);
  });

  it('ignores the transport keepalive and a replayed row inside one read', async () => {
    const body = [
      `: anywear-keepalive\n\n`,
      `data: ${JSON.stringify(withSeq({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: 'a' }, 1))}\n\n`,
      `: anywear-keepalive\n\n`,
      `data: ${JSON.stringify(withSeq({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: 'a' }, 1))}\n\n`,
      `data: ${JSON.stringify(withSeq({ type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#1`, outcome: { type: 'success' } }, 2))}\n\n`,
    ].join('');
    const { agent } = harness({
      durableRunId: RUN,
      transport: async () => new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } }),
    });

    const warm = await agent.warmReattach();
    expect(warm.events.map((event) => event.seq)).toEqual([1, 2]);
  });

  it('tails a live run: a frame after the drain window is still collected', async () => {
    // The agent's events read is replay-then-tail. The warm path must follow the
    // tail to the terminator, so a frame that arrives well after the cold drain
    // window (250 ms) is still collected instead of the read settling early.
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        const frame = (event: Record<string, unknown>): void => {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
        };
        frame(withSeq({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: 'committed' }, 6));
        // A quiet window longer than DEFAULT_DRAIN_IDLE_MS, with a keepalive in
        // it: the tail is alive, so the read must not settle.
        setTimeout(() => {
          controller.enqueue(encoder.encode(': anywear-keepalive\n\n'));
        }, 100);
        setTimeout(() => {
          frame(withSeq({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: ' tailed' }, 7));
          frame(withSeq({ type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#1`, outcome: { type: 'success' } }, 8));
          controller.close();
        }, DEFAULT_DRAIN_IDLE_MS + 200);
      },
    });
    const { agent } = harness({
      durableRunId: RUN,
      transport: async (url) => (url.includes('/events')
        ? new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } })
        : sseResponse(successEvents())),
    });

    const warm = await agent.warmReattach();

    expect(warm.events.map((event) => event.seq)).toEqual([6, 7, 8]);
    expect(warm.terminated).toBe(true);
    expect(agent.appliedSeq).toBe(0);
  });

  it('stops a warm reattach at the park even if the journal already holds a resume', async () => {
    const { agent } = journalHarness(resumedEvents());
    const warm = await agent.warmReattach();
    expect(warm.events.map((event) => event.payload)).toEqual(parkedEvents());
    expect(warm.terminated).toBe(true);
  });

  it('reports termination from the last applied event when reading past interrupts', async () => {
    const parked = journalHarness(parkedEvents());
    const live = journalHarness(resumedEvents().slice(0, -1));
    const options = { continuePastInterrupts: true };
    expect((await parked.agent.readJournalStream(RUN, 0, options)).terminated).toBe(true);
    expect((await live.agent.readJournalStream(RUN, 0, options)).terminated).toBe(false);
  });

  it('rebuilds every attempt after a resume without repeating the snapshot or its card', async () => {
    const journal = resumedEvents();
    const { agent, calls } = journalHarness(journal);
    const rebuilt = await agent.coldRebuild();
    expect(rebuilt.events.map((event) => event.payload)).toEqual(journal);
    expect(rebuilt.messages).toEqual([
      { id: 'm1', role: 'assistant', content: 'Hello' },
      { id: 'm2', role: 'assistant', content: 'A coat.' },
    ]);
    expect(rebuilt.interrupts).toEqual([]);
    expect(rebuilt.status).toBe('succeeded');
    expectOnlyReplayAndApprovals(calls);
  });

  it('uses the snapshot and interrupts while the journal still ends at the park', async () => {
    const { agent, calls } = journalHarness(parkedEvents());
    const rebuilt = await agent.coldRebuild();
    expect(rebuilt.messages).toEqual(messagesInJournal(rebuilt.events));
    expect(rebuilt.messages).toEqual(parkedMessages);
    expect(rebuilt.interrupts).toEqual(parkedInterrupts);
    expect(rebuilt.status).toBe('waiting_approval');
    expectOnlyReplayAndApprovals(calls);
  });

  it('replays the complete journal for a cold rebuild after the warm cursor advanced', async () => {
    const { agent, calls } = journalHarness(parkedEvents());
    agent.adoptCursor(7);

    const rebuilt = await agent.coldRebuild();

    expect(rebuilt.events.map((event) => event.seq)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(rebuilt.messages).toEqual(parkedMessages);
    expect(rebuilt.interrupts).toEqual(parkedInterrupts);
    expect(rebuilt.lastSeq).toBe(7);
    expectOnlyReplayAndApprovals(calls);
  });

  it('restores only the latest parked turn and its interrupts when a resume parks again', async () => {
    const messages = [{
      id: 'snapshot-2',
      role: 'assistant',
      content: 'A coat.',
      toolCalls: [{ id: 'call-2', type: 'function', function: { name: 'start_vto', arguments: '{}' } }],
    }];
    const interrupts = [approvalGate('approval-2', 'call-2')];
    const { agent, calls } = journalHarness([
      ...resumedEvents().slice(0, -1),
      withSeq({ type: 'STATE_SNAPSHOT', snapshot: {} }, 12),
      withSeq({ type: 'MESSAGES_SNAPSHOT', messages }, 13),
      withSeq({
        type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#2`,
        outcome: { type: 'interrupt', interrupts },
      }, 14),
    ]);
    const rebuilt = await agent.coldRebuild();
    expect(rebuilt.messages).toEqual(messages);
    expect(rebuilt.interrupts).toEqual(interrupts);
    expectOnlyReplayAndApprovals(calls);
  });

  it('paints the committed text of a live resume without a stale card or JSON read', async () => {
    const { agent, calls } = journalHarness(resumedEvents().slice(0, -1));
    const rebuilt = await agent.coldRebuild();
    expect(rebuilt.messages).toEqual([
      { id: 'm1', role: 'assistant', content: 'Hello' },
      { id: 'm2', role: 'assistant', content: 'A coat.' },
    ]);
    expect(rebuilt.interrupts).toEqual([]);
    expect(rebuilt.status).toBe('running');
    expectOnlyReplayAndApprovals(calls);
  });

  it('keeps partial text and still reads the authoritative status on RUN_ERROR', async () => {
    const { agent, calls } = journalHarness([
      ...successEvents().slice(0, 3),
      withSeq({ type: 'RUN_ERROR', message: 'Interrupted' }, 4),
    ]);
    const rebuilt = await agent.coldRebuild();
    expect(rebuilt.messages).toEqual([{ id: 'm1', role: 'assistant', content: 'Hello' }]);
    expect(rebuilt.status).toBe('failed');
    expectOnlyReplayAndApprovals(calls);
  });

  it('rebuilds cold over the SSE stream from zero, with the approvals read', async () => {
    const journal = [1, 2, 3].map((seq) => withSeq(
      { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: 'x' },
      seq,
    ));
    const { agent, calls } = harness({
      durableRunId: RUN,
      transport: async (url, init) => {
        if (url.includes('/events')) {
          if (headersOf(init).get('accept') === 'application/json') {
            return jsonResponse({ run_id: RUN, status: 'running', terminal: false, last_seq: 3, events: [] });
          }
          // Keep the tail open until the cold read's idle window expires.
          return new Response(new ReadableStream({
            start(controller) {
              const encoder = new TextEncoder();
              for (const row of journal) controller.enqueue(encoder.encode(`data: ${JSON.stringify(row)}\n\n`));
              init.signal?.addEventListener('abort', () => controller.close(), { once: true });
            },
          }), { headers: { 'Content-Type': 'text/event-stream' } });
        }
        return jsonResponse({
          approvals: [{
            id: 'approval-1',
            run_id: RUN,
            child_run_id: null,
            specialist: 'wardrobe_scout',
            tool_name: 'generate_vto',
            args_hash: 'hash',
            expires_at: '2030-01-01T00:00:00.000Z',
          }],
        });
      },
    });

    const duringBuild = await agent.coldRebuild(RUN);

    expect(calls).toHaveLength(3);
    expect(calls[0].url).toBe(`${BASE}${eventsPath(RUN, 0)}`);
    expect(new Headers(calls[0].init.headers).get('accept')).toBe('text/event-stream');
    expect(calls[0].init.signal?.aborted).toBe(true);
    expect(calls[1].url).toBe(`${BASE}/chat/approvals`);
    expect(calls[2].url).toBe(`${BASE}${eventsPath(RUN, 3)}`);
    expect(headersOf(calls[2].init).get('accept')).toBe('application/json');
    expect(duringBuild.events.map((event) => event.seq)).toEqual([1, 2, 3]);
    expect(duringBuild.messages).toEqual([{ id: 'm1', role: 'assistant', content: 'xxx' }]);
    expect(duringBuild.approvals.map((approval) => approval.id)).toEqual(['approval-1']);
    expect(duringBuild.reachable).toBe(true);
    expect(duringBuild.lastSeq).toBe(3);
    // A replay with no terminator asks the JSON page for the terminal state; this
    // one had none, so it did.
    expect(calls.some((call) => call.url.includes('/events') && new Headers(call.init.headers).get('accept') === 'application/json'))
      .toBe(true);
  });

  it('always asks the JSON page for the authoritative run status (D22)', async () => {
    const noTerminator = harness({
      durableRunId: RUN,
      transport: async (url, init) => {
        const accept = new Headers(init.headers).get('accept');
        if (url.includes('/events')) {
          if (accept === 'application/json') {
            return jsonResponse({ run_id: RUN, status: 'failed', terminal: true, last_seq: 1, events: [] });
          }
          // A run the sweeper expired: the stream closes with no terminator.
          return sseResponse([withSeq({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: 'x' }, 1)]);
        }
        return jsonResponse({ approvals: [] });
      },
    });
    const expired = await noTerminator.agent.coldRebuild(RUN);
    expect(noTerminator.calls).toHaveLength(3);
    expect(expired.messages).toEqual([{ id: 'm1', role: 'assistant', content: 'x' }]);
    expect(expired.status).toBe('failed');
    expect(expired.terminal).toBe(true);
    expect(noTerminator.calls.some((call) => new Headers(call.init.headers).get('accept') === 'application/json'))
      .toBe(true);

    const terminated = journalHarness(successEvents());
    const done = await terminated.agent.coldRebuild(RUN);
    expectOnlyReplayAndApprovals(terminated.calls);
    expect(done.messages).toEqual(foldJournalMessages(done.events));
    expect(done.messages).toEqual([{ id: 'm1', role: 'assistant', content: 'Hello' }]);
    expect(done.status).toBe('succeeded');
    expect(done.terminal).toBe(true);
  });

  it('reports an unreadable journal instead of throwing', async () => {
    const { agent } = harness({
      durableRunId: RUN,
      transport: async () => jsonResponse({ error: 'not_found' }, 404),
    });

    const rebuild = await agent.coldRebuild(RUN);
    expect(rebuild.reachable).toBe(false);
    expect(rebuild.events).toEqual([]);
    expect(rebuild.messages).toEqual([]);
  });

  it('reports an unreadable journal when no run pointer exists at all', async () => {
    const { agent, calls } = harness();
    const rebuild = await agent.coldRebuild();
    expect(rebuild.reachable).toBe(false);
    expect(rebuild.runId).toBe('');
    expect(rebuild.messages).toEqual([]);
    expect(calls).toHaveLength(0);
  });

  it('reads the messages snapshot and the interrupting finish a cold client needs', () => {
    const events: JournalEvent[] = [
      { seq: 1, kind: 'MESSAGES_SNAPSHOT', payload: { type: 'MESSAGES_SNAPSHOT', messages: [{ id: 'a1', role: 'assistant' }] } as JournalEvent['payload'] },
      {
        seq: 2,
        kind: 'RUN_FINISHED',
        payload: {
          type: 'RUN_FINISHED',
          outcome: { type: 'interrupt', interrupts: [{ id: 'approval-1' }, { id: 'approval-2' }] },
        } as JournalEvent['payload'],
      },
    ];

    expect(messagesInJournal(events)).toEqual([{ id: 'a1', role: 'assistant' }]);
    expect(interruptsInJournal(events).map((interrupt) => interrupt.id)).toEqual(['approval-1', 'approval-2']);
  });

  it('ignores an interrupting finish with no interrupts array', () => {
    const events: JournalEvent[] = [
      { seq: 1, kind: 'RUN_FINISHED', payload: { type: 'RUN_FINISHED', outcome: { type: 'success' } } as JournalEvent['payload'] },
    ];
    expect(interruptsInJournal(events)).toEqual([]);
  });
});

describe('journal parsing', () => {
  it('reads the position from metadata.anywear.seq and nowhere else', () => {
    expect(seqOfEvent({ metadata: { anywear: { seq: 4 } } })).toBe(4);
    expect(seqOfEvent({ metadata: { anywear: { seq: -1 } } })).toBeUndefined();
    expect(seqOfEvent({ metadata: { anywear: { seq: 1.5 } } })).toBeUndefined();
    expect(seqOfEvent({ id: '4' })).toBeUndefined();
    expect(seqOfEvent(null)).toBeUndefined();
  });

  it('keeps the first occurrence of a duplicated position', () => {
    const first: JournalEvent = { seq: 7, kind: 'A', payload: {} as JournalEvent['payload'] };
    const second: JournalEvent = { seq: 7, kind: 'B', payload: {} as JournalEvent['payload'] };
    expect(dedupeBySeq([first, second])).toEqual([first]);
  });

  it('merges pages into one ordered, deduplicated list', () => {
    const one: JournalEvent = { seq: 1, kind: 'A', payload: {} as JournalEvent['payload'] };
    const three: JournalEvent = { seq: 3, kind: 'C', payload: {} as JournalEvent['payload'] };
    const two: JournalEvent = { seq: 2, kind: 'B', payload: {} as JournalEvent['payload'] };
    expect(mergeJournal([three, one], [two, one]).map((event) => event.seq)).toEqual([1, 2, 3]);
  });

  it('drops a row with no position and keeps the run state', () => {
    const page = parseJournalPage('run-1', {
      run_id: 'run-1',
      status: 'waiting_approval',
      terminal: false,
      last_seq: 9,
      events: [
        { seq: 2, kind: 'RUN_STARTED', payload: { type: 'RUN_STARTED' } },
        { kind: 'RUN_STARTED', payload: { type: 'RUN_STARTED' } },
        { seq: 3, payload: null },
      ],
    });
    expect(page.events.map((event) => event.seq)).toEqual([2]);
    expect(page.lastSeq).toBe(9);
    expect(page.status).toBe('waiting_approval');
  });

  it('parses the approvals page and drops an entry with no id', () => {
    expect(parseApprovalsPage({
      approvals: [
        { id: 'approval-1', run_id: 'run-1', tool_name: 'generate_vto' },
        { run_id: 'run-2' },
      ],
    })).toEqual([{
      id: 'approval-1',
      runId: 'run-1',
      childRunId: null,
      specialist: null,
      toolName: 'generate_vto',
      argsHash: '',
      expiresAt: '',
    }]);
    expect(parseApprovalsPage(null)).toEqual([]);
  });
});

describe('AnyWearChatAgent — reset', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('forgets the cursor and the latch for a new conversation', async () => {
    const { agent } = harness();
    await agent.runAgent({});
    agent.reset();
    expect(agent.appliedSeq).toBe(0);
    expect(agent.latch).toEqual({ kind: 'idle' });
  });
});

describe('AnyWearChatAgent — durable Stop cancel command', () => {
  it('POSTs /chat/runs/{runId}/cancel with the shared authenticated transport and no body, then parses the reconciled result', async () => {
    const { agent, calls } = harness({
      transport: async () => jsonResponse({
        run_id: RUN,
        status: 'cancelled',
        terminal: true,
        outcome: 'cancelled',
        stop_reason: 'client_cancel',
        error_code: null,
        last_seq: 17,
      }),
    });
    await expect(agent.cancelRun(RUN)).resolves.toEqual({
      runId: RUN,
      status: 'cancelled',
      terminal: true,
      outcome: 'cancelled',
      stopReason: 'client_cancel',
      errorCode: null,
      lastSeq: 17,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`${BASE}/chat/runs/${RUN}/cancel`);
    expect(calls[0].init.method).toBe('POST');
    expect(calls[0].init.body).toBeUndefined();
    const headers = headersOf(calls[0].init);
    expect(headers.get('authorization')).toBe('Bearer token-abc');
    expect(headers.get('X-AnyWear-Client-Version')).toBe('21');
  });

  it('rejects a non-200 or malformed 200 so the caller treats the Stop as unconfirmed, never as cancelled', async () => {
    const unavailable = harness({ transport: async () => jsonResponse({ error: 'temporary_failure' }, 503) });
    await expect(unavailable.agent.cancelRun(RUN)).rejects.toThrow('status 503');

    for (const status of [201, 202, 204]) {
      const otherSuccess = harness({
        transport: async () => status === 204
          ? new Response(null, { status })
          : jsonResponse({ run_id: RUN, status: 'cancelled', terminal: true, outcome: 'cancelled' }, status),
      });
      await expect(otherSuccess.agent.cancelRun(RUN)).rejects.toThrow(`status ${status}`);
    }

    const malformed = harness({
      transport: async () => jsonResponse({ run_id: RUN, status: 'cancelled', terminal: true }),
    });
    await expect(malformed.agent.cancelRun(RUN)).rejects.toThrow('not recognised');
  });
});
