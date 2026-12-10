// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { fetchAuthSession, signOut } from 'aws-amplify/auth';

import { useAgentChat, type ChatAssistantMessage, type ChatMessage } from './useAgentChat';
import { useChatStore } from '../store/chatStore';
import { useAuthStore } from '../store/authStore';
import { useClientVersionRefusalStore } from '../store/clientVersionRefusalStore';
import { CLIENT_VERSION } from '../lib/client-version';

vi.mock('aws-amplify/auth', () => ({
  fetchAuthSession: vi.fn(),
  signOut: vi.fn(),
}));

const encoder = new TextEncoder();

const START = {
  type: 'start',
  messageId: 'run-1',
  messageMetadata: { runId: 'run-1', conversationId: 'conv-1', attempt: 0 },
};

function frame(seq: number, chunk: unknown): string {
  return `id: ${seq}\ndata: ${JSON.stringify(chunk)}\n\n`;
}

const DONE = 'data: [DONE]\n\n';
const HEARTBEAT = 'event: heartbeat\ndata: {"type":"data-heartbeat","data":{},"transient":true}\n\n';

/** The five frames of a run parked on `approval-1`; the fold's cursor lands on 5. */
const PARKED_APPROVAL = [
  frame(1, START),
  frame(2, { type: 'tool-input-start', toolCallId: 'call-1', toolName: 'generate_vto' }),
  frame(3, { type: 'tool-input-available', toolCallId: 'call-1', toolName: 'generate_vto', input: { item: 'coat' } }),
  frame(4, { type: 'tool-approval-request', approvalId: 'approval-1', toolCallId: 'call-1' }),
  frame(5, { type: 'finish', finishReason: 'stop', messageMetadata: { status: 'waiting_approval' } }),
];

function sse(...frames: string[]): Response {
  return new Response(new ReadableStream({
    start(controller) {
      frames.forEach((value) => controller.enqueue(encoder.encode(value)));
      controller.close();
    },
  }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

interface Routes {
  chat?: (body: { id: string; conversationId: string }) => Response;
  events?: (url: string, init?: RequestInit) => Response;
  /** `GET /chat/approvals`, the reconciliation read. */
  approvals?: () => Response;
  /** `POST /chat/approvals/{id}`, one decision. */
  decide?: (url: string) => Response;
}

/** A fetch double that routes the four chat calls and refuses anything else. */
function mockFetch(routes: Routes) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    if (method === 'POST' && url.endsWith('/chat')) {
      return routes.chat?.(JSON.parse(String(init?.body))) ?? sse(DONE);
    }
    if (method === 'POST' && url.includes('/chat/approvals/')) {
      return routes.decide?.(url) ?? json(202, { status: 'accepted' });
    }
    if (method === 'GET' && url.includes('/chat/runs/')) {
      return routes.events?.(url, init) ?? sse(DONE);
    }
    if (method === 'GET' && url.endsWith('/chat/approvals')) {
      return routes.approvals?.() ?? json(200, { approvals: [] });
    }
    throw new Error(`unexpected chat request: ${method} ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function resetStores() {
  localStorage.clear();
  useChatStore.setState({
    thinkingVisible: true,
    conversationId: null,
    runId: null,
    requestId: null,
    lastAppliedSeq: 0,
    pendingApprovalIds: [],
    decidedApprovals: {},
  });
  useClientVersionRefusalStore.setState({ refusal: null });
  useAuthStore.setState({ isAuthenticated: true, isSigningOut: false, logoutError: null });
}

function assistantOf(messages: readonly ChatMessage[]): ChatAssistantMessage | undefined {
  return messages.find((message): message is ChatAssistantMessage => message.role === 'assistant');
}

function toolsOf(assistant: ChatAssistantMessage | undefined) {
  return (assistant?.parts ?? []).flatMap((part) => (part.kind === 'tool' ? [part] : []));
}

beforeEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  resetStores();
  vi.mocked(fetchAuthSession).mockResolvedValue({
    tokens: { accessToken: { toString: () => 'access-token' } },
  } as Awaited<ReturnType<typeof fetchAuthSession>>);
  vi.mocked(signOut).mockResolvedValue(undefined);
});

afterEach(cleanup);

describe('useAgentChat — one full turn', () => {
  it('posts exactly one turn, streams it, and assembles the text in one part', async () => {
    const fetchMock = mockFetch({
      chat: () => sse(
        frame(1, START),
        frame(2, { type: 'start-step' }),
        frame(3, { type: 'text-start', id: 'run-1:0' }),
        HEARTBEAT,
        frame(4, { type: 'text-delta', id: 'run-1:0', delta: 'Look ' }),
        frame(5, { type: 'text-delta', id: 'run-1:0', delta: 'great.' }),
        frame(6, { type: 'text-end', id: 'run-1:0' }),
        frame(7, { type: 'finish', finishReason: 'stop', messageMetadata: { status: 'succeeded' } }),
        DONE,
      ),
    });

    const { result } = renderHook(() => useAgentChat());
    await act(async () => {
      await expect(result.current.send('Hi stylist')).resolves.toEqual({ ok: true });
    });

    await waitFor(() => expect(result.current.state.status).toBe('idle'));

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://localhost:3000/chat');
    expect(init.method).toBe('POST');
    const headers = init.headers as Headers;
    expect(headers.get('Authorization')).toBe('Bearer access-token');
    expect(headers.get('X-AnyWear-Client-Version')).toBe(String(CLIENT_VERSION));
    expect(headers.get('Accept')).toBe('text/event-stream');

    const body = JSON.parse(String(init.body)) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(['conversationId', 'id', 'messages']);
    expect(body.messages).toEqual([{
      id: body.id,
      role: 'user',
      parts: [{ type: 'text', text: 'Hi stylist' }],
    }]);
    expect(body.conversationId).toMatch(/^[0-9a-f-]{36}$/);

    const messages = result.current.messages;
    expect(messages[0]).toMatchObject({ role: 'user', text: 'Hi stylist' });
    const assistant = assistantOf(messages);
    expect(assistant?.parts).toEqual([
      { kind: 'text', id: 'run-1:0', text: 'Look great.', open: false },
    ]);
    // The heartbeat frame never became a part.
    expect(assistant?.degraded).toBe(false);
    expect(assistant?.status).toBe('succeeded');
    expect(assistant?.metadata).toMatchObject({ runId: 'run-1', conversationId: 'conv-1' });

    // The pointer is written with the parts, never derived from a count.
    expect(useChatStore.getState().lastAppliedSeq).toBe(7);
    expect(useChatStore.getState().runId).toBe('run-1');
    expect(useChatStore.getState().conversationId).toBe('conv-1');
  });

  it('reads the run event page when [DONE] arrives without a finish chunk', async () => {
    const fetchMock = mockFetch({
      chat: () => sse(
        frame(1, START),
        frame(2, { type: 'text-start', id: 'run-1:0' }),
        frame(3, { type: 'text-delta', id: 'run-1:0', delta: 'partial' }),
        DONE,
      ),
      events: () => json(200, {
        run_id: 'run-1',
        status: 'failed',
        terminal: true,
        last_seq: 4,
        events: [{ seq: 4, kind: 'run_status', payload: { status: 'failed' } }],
      }),
    });

    const { result } = renderHook(() => useAgentChat());
    await act(async () => {
      await result.current.send('hello');
    });

    await waitFor(() => expect(result.current.state.status).toBe('error'));
    const error = result.current.state.status === 'error' ? result.current.state.error : null;
    expect(error?.kind).toBe('failed');

    const eventsCall = fetchMock.mock.calls.find((call) => String(call[0]).includes('/chat/runs/run-1/events'));
    expect(eventsCall).toBeTruthy();
    // The terminal read names the cursor the fold holds, not the whole log.
    expect(String(eventsCall?.[0])).toBe('http://localhost:3000/chat/runs/run-1/events?after_seq=3');
    expect(String(eventsCall?.[0])).not.toContain('null');
  });

  it('leaves the run idle when [DONE] without finish reads a terminal success', async () => {
    mockFetch({
      chat: () => sse(frame(1, START), DONE),
      events: () => json(200, { run_id: 'run-1', status: 'succeeded', terminal: true, last_seq: 1 }),
    });

    const { result } = renderHook(() => useAgentChat());
    await act(async () => {
      await result.current.send('hello');
    });

    await waitFor(() => expect(result.current.state.status).toBe('idle'));
  });
});

describe('useAgentChat — replay and reconnection', () => {
  it('replays a persisted run pointer from zero and stores no answer text', async () => {
    useChatStore.setState({ runId: 'run-1', requestId: 'request-1', lastAppliedSeq: 8 });
    const fetchMock = mockFetch({
      events: () => sse(
        frame(1, START),
        frame(2, { type: 'text-start', id: 'run-1:0' }),
        frame(3, { type: 'text-delta', id: 'run-1:0', delta: 'rebuilt answer' }),
        frame(4, { type: 'finish', finishReason: 'stop', messageMetadata: { status: 'succeeded' } }),
        DONE,
      ),
    });

    const { result } = renderHook(() => useAgentChat());

    await waitFor(() => expect(result.current.state.status).toBe('idle'));
    const assistant = assistantOf(result.current.messages);
    expect(assistant?.parts).toEqual([
      { kind: 'text', id: 'run-1:0', text: 'rebuilt answer', open: false },
    ]);
    // The cold rebuild starts at zero and its text-start precedes the delta, so
    // no gap is reported.
    expect(assistant?.degraded).toBe(false);
    expect(useChatStore.getState().lastAppliedSeq).toBe(4);

    const [url] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://localhost:3000/chat/runs/run-1/events?after_seq=0');
    expect(String(localStorage.getItem('anywear-chat'))).not.toContain('rebuilt answer');
  });

  it('sends and reads nothing when the store holds no run pointer', async () => {
    const fetchMock = mockFetch({});

    renderHook(() => useAgentChat());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });

    expect(fetchMock).not.toHaveBeenCalled();
    expect(fetchMock.mock.calls.map((call) => String(call[0])).filter((url) => url.includes('null'))).toEqual([]);
  });

  it('reconnects from the cursor with no second POST and no duplicated part', async () => {
    let eventsCall = 0;
    const fetchMock = mockFetch({
      chat: () => sse(
        frame(1, START),
        frame(2, { type: 'text-start', id: 'run-1:0' }),
        frame(3, { type: 'text-delta', id: 'run-1:0', delta: 'Hello' }),
      ),
      events: () => {
        eventsCall += 1;
        return sse(
          frame(1, START),
          frame(2, { type: 'text-start', id: 'run-1:0' }),
          frame(3, { type: 'text-delta', id: 'run-1:0', delta: 'Hello' }),
          frame(4, { type: 'text-delta', id: 'run-1:0', delta: ' world' }),
          frame(5, { type: 'finish', finishReason: 'stop', messageMetadata: { status: 'succeeded' } }),
          DONE,
        );
      },
    });

    const { result } = renderHook(() => useAgentChat());
    await act(async () => {
      await result.current.send('hello');
    });
    await waitFor(() => expect(result.current.state.status).toBe('reconnecting'));

    await act(async () => {
      result.current.reconnect();
    });
    await waitFor(() => expect(result.current.state.status).toBe('idle'));

    const eventUrls = fetchMock.mock.calls
      .map((call) => String(call[0]))
      .filter((url) => url.includes('/chat/runs/'));
    expect(eventUrls).toEqual(['http://localhost:3000/chat/runs/run-1/events?after_seq=3']);
    const eventHeaders = fetchMock.mock.calls
      .filter((call) => String(call[0]).includes('/chat/runs/'))
      .map((call) => (call[1] as RequestInit).headers as Headers);
    expect(eventHeaders[0].get('Accept')).toBe('text/event-stream');

    expect(fetchMock.mock.calls.filter((call) => (call[1] as RequestInit | undefined)?.method === 'POST')).toHaveLength(1);

    const assistant = assistantOf(result.current.messages);
    expect(assistant?.parts).toEqual([
      { kind: 'text', id: 'run-1:0', text: 'Hello world', open: false },
    ]);
    expect(eventsCall).toBe(1);
  });

  it('is idempotent across an overlapping replay window', async () => {
    useChatStore.setState({ runId: 'run-1', requestId: 'request-1' });
    let read = 0;
    mockFetch({
      events: () => {
        read += 1;
        if (read === 1) {
          return sse(
            frame(1, START),
            frame(2, { type: 'text-start', id: 'run-1:0' }),
            frame(3, { type: 'text-delta', id: 'run-1:0', delta: 'a' }),
            frame(4, { type: 'text-delta', id: 'run-1:0', delta: 'b' }),
            frame(5, { type: 'text-end', id: 'run-1:0' }),
          );
        }
        return sse(
          frame(1, START),
          frame(2, { type: 'text-start', id: 'run-1:0' }),
          frame(3, { type: 'text-delta', id: 'run-1:0', delta: 'a' }),
          frame(4, { type: 'text-delta', id: 'run-1:0', delta: 'b' }),
          frame(5, { type: 'text-end', id: 'run-1:0' }),
          frame(6, { type: 'text-delta', id: 'run-1:0', delta: 'c' }),
          frame(7, { type: 'finish', finishReason: 'stop', messageMetadata: { status: 'succeeded' } }),
          DONE,
        );
      },
    });

    const { result } = renderHook(() => useAgentChat());
    await waitFor(() => expect(result.current.state.status).toBe('reconnecting'));

    await act(async () => {
      result.current.reconnect();
    });
    await waitFor(() => expect(result.current.state.status).toBe('idle'));

    const assistant = assistantOf(result.current.messages);
    expect(assistant?.parts).toEqual([
      { kind: 'text', id: 'run-1:0', text: 'abc', open: false },
    ]);
    expect(useChatStore.getState().lastAppliedSeq).toBe(7);
  });

  it('takes the cursor from the frame id, gaps included', async () => {
    useChatStore.setState({ runId: 'run-1' });
    mockFetch({
      events: () => sse(
        frame(3, START),
        frame(7, { type: 'text-start', id: 'run-1:0' }),
        frame(11, { type: 'text-delta', id: 'run-1:0', delta: 'hi' }),
        frame(12, { type: 'finish', finishReason: 'stop', messageMetadata: { status: 'succeeded' } }),
        DONE,
      ),
    });

    const { result } = renderHook(() => useAgentChat());
    await waitFor(() => expect(result.current.state.status).toBe('idle'));

    expect(useChatStore.getState().lastAppliedSeq).toBe(12);
  });

  it('retries a broken turn by reading the run, never by posting it again', async () => {
    const fetchMock = mockFetch({
      chat: () => sse(
        frame(1, START),
        frame(2, { type: 'text-start', id: 'run-1:0' }),
        frame(3, { type: 'text-delta', id: 'run-1:0', delta: 'Hello' }),
      ),
      events: () => sse(
        frame(4, { type: 'text-delta', id: 'run-1:0', delta: ' world' }),
        frame(5, { type: 'finish', finishReason: 'stop', messageMetadata: { status: 'succeeded' } }),
        DONE,
      ),
    });

    const { result } = renderHook(() => useAgentChat());
    await act(async () => {
      await result.current.send('hello');
    });
    await waitFor(() => expect(result.current.state.status).toBe('reconnecting'));

    // The reader's own backoff retry must read the committed events at the
    // cursor; a second turn request would open nothing, but it is not the
    // reconnect the design specifies.
    await waitFor(
      () => expect(fetchMock.mock.calls.some((call) => String(call[0]).includes('/chat/runs/run-1/events')))
        .toBe(true),
      { timeout: 5_000 },
    );
    await waitFor(() => expect(result.current.state.status).toBe('idle'), { timeout: 5_000 });

    const posts = fetchMock.mock.calls.filter((call) => (call[1] as RequestInit | undefined)?.method === 'POST');
    expect(posts).toHaveLength(1);
    const eventUrls = fetchMock.mock.calls
      .map((call) => String(call[0]))
      .filter((url) => url.includes('/chat/runs/'));
    expect(eventUrls).toEqual(['http://localhost:3000/chat/runs/run-1/events?after_seq=3']);
    expect(assistantOf(result.current.messages)?.parts).toEqual([
      { kind: 'text', id: 'run-1:0', text: 'Hello world', open: false },
    ]);
  });

  it('retries a terminally failed run as a new turn with its own request id', async () => {
    const bodies: { id: string; conversationId: string }[] = [];
    mockFetch({
      chat: (body) => {
        bodies.push(body);
        return sse(
          frame(1, START),
          frame(2, { type: 'text-delta', id: 'run-1:0', delta: 'partial' }),
          frame(3, { type: 'finish', finishReason: 'stop', messageMetadata: { status: 'failed' } }),
          DONE,
        );
      },
    });

    const { result } = renderHook(() => useAgentChat());
    await act(async () => {
      await result.current.send('hello');
    });
    await waitFor(() => expect(result.current.state.status).toBe('error'));
    const failed = result.current.state;
    expect(failed.status === 'error' && failed.error.kind).toBe('failed');

    await act(async () => {
      await result.current.retry();
    });
    await waitFor(() => expect(bodies).toHaveLength(2));

    // The agent answers a repeated `id` with the run it already has, so a retry
    // after a terminal failure must be a new turn: same conversation, new id.
    expect(bodies[1].conversationId).toBe(bodies[0].conversationId);
    expect(bodies[1].id).not.toBe(bodies[0].id);
  });
});

describe('useAgentChat — approvals', () => {
  const APPROVAL_START = [...PARKED_APPROVAL, DONE];

  it('sends one decision, settles the card, and reattaches hot', async () => {
    let approvalRequests = 0;
    const fetchMock = mockFetch({
      chat: () => sse(...APPROVAL_START),
      decide: () => {
        approvalRequests += 1;
        return json(202, { status: 'accepted', approval_id: 'approval-1' });
      },
      events: () => sse(
        frame(1, START),
        frame(6, { type: 'tool-output-available', toolCallId: 'call-1', output: { image: 'vto.png' } }),
        frame(7, { type: 'finish', finishReason: 'stop', messageMetadata: { status: 'succeeded' } }),
        DONE,
      ),
    });

    const { result } = renderHook(() => useAgentChat());
    await act(async () => {
      await result.current.send('make me a look');
    });
    await waitFor(() => expect(result.current.state).toEqual({
      status: 'awaiting_approval',
      reason: 'approval',
    }));
    expect(result.current.pendingApprovals).toEqual(['approval-1']);

    await act(async () => {
      await result.current.approve('approval-1', 'approve');
    });
    await waitFor(() => expect(result.current.state.status).toBe('idle'));

    const approvalCalls = fetchMock.mock.calls.filter((call) => String(call[0]).includes('/chat/approvals/'));
    expect(approvalCalls).toHaveLength(1);
    expect(String(approvalCalls[0][0])).toBe('http://localhost:3000/chat/approvals/approval-1');
    expect(JSON.parse(String((approvalCalls[0][1] as RequestInit).body))).toEqual({ decision: 'approve' });
    expect(approvalRequests).toBe(1);

    expect(result.current.approvalOutcomes['approval-1']).toBe('approved');
    expect(result.current.pendingApprovals).toEqual([]);

    const eventUrls = fetchMock.mock.calls
      .map((call) => String(call[0]))
      .filter((url) => url.includes('/chat/runs/'));
    expect(eventUrls).toEqual(['http://localhost:3000/chat/runs/run-1/events?after_seq=5']);
  });

  it('sends nothing for a second press while the first is in flight', async () => {
    let resolveApproval!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      resolveApproval = resolve;
    });
    const fetchMock = mockFetch({
      chat: () => sse(...APPROVAL_START),
      decide: () => pending as unknown as Response,
      events: () => sse(frame(1, START), DONE),
    });

    const { result } = renderHook(() => useAgentChat());
    await act(async () => {
      await result.current.send('make me a look');
    });
    await waitFor(() => expect(result.current.state.status).toBe('awaiting_approval'));

    await act(async () => {
      const first = result.current.approve('approval-1', 'approve');
      const second = result.current.approve('approval-1', 'approve');
      resolveApproval(json(202, { status: 'accepted' }));
      await Promise.all([first, second]);
    });

    const approvalCalls = fetchMock.mock.calls.filter((call) => String(call[0]).includes('/chat/approvals/'));
    expect(approvalCalls).toHaveLength(1);
  });

  it('settles the card as expired without reattaching', async () => {
    const fetchMock = mockFetch({
      chat: () => sse(...APPROVAL_START),
      decide: () => json(409, { error: 'approval_expired' }),
    });

    const { result } = renderHook(() => useAgentChat());
    await act(async () => {
      await result.current.send('make me a look');
    });
    await waitFor(() => expect(result.current.state.status).toBe('awaiting_approval'));

    await act(async () => {
      await result.current.approve('approval-1', 'reject');
    });

    expect(result.current.approvalOutcomes['approval-1']).toBe('expired');
    expect(result.current.state.status).toBe('idle');
    expect(fetchMock.mock.calls.filter((call) => String(call[0]).includes('/chat/runs/'))).toHaveLength(0);
  });
});

describe('useAgentChat — an already-decided approval', () => {
  it('an already-decided decision tails the run and shows the reply it released', async () => {
    const fetchMock = mockFetch({
      chat: () => sse(...PARKED_APPROVAL, DONE),
      decide: () => json(409, { error: 'approval_already_decided' }),
      events: (url, init) => {
        const accept = (init?.headers as Headers).get('Accept');
        // The probe asks the run's own page; the read that follows tails the same
        // cursor so the reply the decision released is painted without a gap.
        expect(url).toContain('/chat/runs/run-1/events?after_seq=5');
        if (accept === 'application/json') {
          return json(200, {
            run_id: 'run-1',
            status: 'running',
            terminal: false,
            last_seq: 7,
            events: [],
          });
        }
        expect(accept).toBe('text/event-stream');
        return sse(
          frame(6, { type: 'tool-output-available', toolCallId: 'call-1', output: { image: 'vto.png' } }),
          frame(7, { type: 'text-start', id: 'run-1:1' }),
          frame(8, { type: 'text-delta', id: 'run-1:1', delta: 'Your try-on is ready.' }),
          frame(9, { type: 'text-end', id: 'run-1:1' }),
          frame(10, { type: 'finish', finishReason: 'stop', messageMetadata: { status: 'succeeded' } }),
          DONE,
        );
      },
    });

    const { result } = renderHook(() => useAgentChat());
    await act(async () => {
      await result.current.send('make me a look');
    });
    await waitFor(() => expect(result.current.state).toEqual({
      status: 'awaiting_approval',
      reason: 'approval',
    }));

    await act(async () => {
      await result.current.approve('approval-1', 'approve');
    });
    await waitFor(() => expect(result.current.state.status).toBe('idle'));

    // Exactly one decision, one page probe and one event read — both reads at the
    // park's cursor, and nothing else.
    const decisions = fetchMock.mock.calls.filter((call) => String(call[0]).includes('/chat/approvals/'));
    expect(decisions).toHaveLength(1);
    const eventCalls = fetchMock.mock.calls.filter((call) => String(call[0]).includes('/chat/runs/'));
    const acceptOf = (call: unknown[]) => ((call[1] as RequestInit).headers as Headers).get('Accept');
    const probes = eventCalls.filter((call) => acceptOf(call as unknown[]) === 'application/json');
    const reads = eventCalls.filter((call) => acceptOf(call as unknown[]) === 'text/event-stream');
    expect(probes).toHaveLength(1);
    expect(reads).toHaveLength(1);
    expect(String(probes[0][0])).toBe('http://localhost:3000/chat/runs/run-1/events?after_seq=5');
    expect(String(reads[0][0])).toBe('http://localhost:3000/chat/runs/run-1/events?after_seq=5');

    expect(result.current.approvalOutcomes['approval-1']).toBe('already_decided');
    expect(useChatStore.getState().decidedApprovals['approval-1']).toBe('already_decided');
    expect(result.current.pendingApprovals).toEqual([]);

    const text = (assistantOf(result.current.messages)?.parts ?? [])
      .filter((part) => part.kind === 'text')
      .map((part) => part.text)
      .join('');
    expect(text).toBe('Your try-on is ready.');
  });

  it('an already-decided decision with nothing left returns to idle', async () => {
    const fetchMock = mockFetch({
      chat: () => sse(...PARKED_APPROVAL, DONE),
      decide: () => json(409, { error: 'approval_already_decided' }),
      events: (_url, init) => {
        expect((init?.headers as Headers).get('Accept')).toBe('application/json');
        // The run is still parked at this approval and its page has nothing after
        // the cursor: recording the decision is all that is left to do.
        return json(200, {
          run_id: 'run-1',
          status: 'waiting_approval',
          terminal: false,
          last_seq: 5,
        });
      },
    });

    const { result } = renderHook(() => useAgentChat());
    await act(async () => {
      await result.current.send('make me a look');
    });
    await waitFor(() => expect(result.current.state.status).toBe('awaiting_approval'));

    await act(async () => {
      await result.current.approve('approval-1', 'approve');
    });
    await waitFor(() => expect(result.current.state.status).toBe('idle'));

    expect(result.current.approvalOutcomes['approval-1']).toBe('already_decided');
    const eventCalls = fetchMock.mock.calls.filter((call) => String(call[0]).includes('/chat/runs/'));
    expect(eventCalls).toHaveLength(1);
    expect(((eventCalls[0][1] as RequestInit).headers as Headers).get('Accept')).toBe('application/json');
  });

  it('a missing approval settles without a read', async () => {
    const fetchMock = mockFetch({
      chat: () => sse(...PARKED_APPROVAL, DONE),
      decide: () => json(404, { error: 'not_found' }),
    });

    const { result } = renderHook(() => useAgentChat());
    await act(async () => {
      await result.current.send('make me a look');
    });
    await waitFor(() => expect(result.current.state.status).toBe('awaiting_approval'));

    await act(async () => {
      await result.current.approve('approval-1', 'approve');
    });

    expect(result.current.approvalOutcomes['approval-1']).toBe('not_found');
    expect(result.current.state.status).toBe('idle');
    expect(fetchMock.mock.calls.filter((call) => String(call[0]).includes('/chat/runs/'))).toHaveLength(0);
  });
});

describe('useAgentChat — failures', () => {
  it('reattaches to the run a 409 names, without a second POST', async () => {
    const fetchMock = mockFetch({
      chat: () => json(409, { error: 'run_active', run_id: 'run-2', status: 'waiting_approval' }),
      events: (url, init) => {
        if ((init?.headers as Headers).get('Accept') === 'application/json') {
          return json(200, { run_id: 'run-2', status: 'succeeded', terminal: true, last_seq: 11 });
        }
        expect(url).toContain('/chat/runs/run-2/events?after_seq=0');
        return sse(
          frame(9, { ...START, messageId: 'run-2', messageMetadata: { runId: 'run-2', conversationId: 'conv-1' } }),
          frame(10, { type: 'text-start', id: 'run-2:0' }),
          frame(11, { type: 'finish', finishReason: 'stop', messageMetadata: { status: 'succeeded' } }),
          DONE,
        );
      },
    });

    const { result } = renderHook(() => useAgentChat());
    await act(async () => {
      await expect(result.current.send('hello')).resolves.toEqual({ ok: false, reason: 'conflict' });
    });

    await waitFor(() => expect(result.current.state.status).toBe('attaching_active_run'));
    expect(useChatStore.getState().runId).toBe('run-2');

    await act(async () => {
      result.current.reattach();
    });
    await waitFor(() => expect(result.current.state.status).toBe('idle'));

    expect(fetchMock.mock.calls.filter((call) => (call[1] as RequestInit | undefined)?.method === 'POST')).toHaveLength(1);
  });

  it.each(['model_not_configured', 'service_not_configured', 'auth_not_configured'])(
    'treats a 503 %s as a retryable error with no assistant message',
    async (code) => {
      let attempt = 0;
      mockFetch({
        chat: () => {
          attempt += 1;
          if (attempt === 1) return json(503, { error: code });
          return sse(frame(1, START), frame(2, { type: 'finish', messageMetadata: { status: 'succeeded' } }), DONE);
        },
      });

      const { result } = renderHook(() => useAgentChat());
      await act(async () => {
        await expect(result.current.send('hello')).resolves.toEqual({ ok: false, reason: 'unavailable' });
      });

      expect(result.current.messages.filter((message) => message.role === 'assistant')).toEqual([]);
      expect(result.current.state.status).toBe('error');
      expect(result.current.state.status === 'error' ? result.current.state.error.kind : null).toBe('unavailable');

      await act(async () => {
        await expect(result.current.retry()).resolves.toEqual({ ok: true });
      });
      await waitFor(() => expect(result.current.state.status).toBe('idle'));
      expect(attempt).toBe(2);
    },
  );

  it('clears the session on a 401 and leaves no half assistant message', async () => {
    const location = { href: 'http://localhost/stylist' };
    Object.defineProperty(window, 'location', { configurable: true, writable: true, value: location });
    mockFetch({ chat: () => json(401, { error: 'unauthorized' }) });

    const { result } = renderHook(() => useAgentChat());
    await act(async () => {
      await expect(result.current.send('hello')).resolves.toEqual({ ok: false, reason: 'unauthorized' });
    });

    expect(signOut).toHaveBeenCalledTimes(1);
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
    expect(location.href).toBe('/login');
    expect(result.current.messages.filter((message) => message.role === 'assistant')).toEqual([]);
  });

  it('latches the agent’s flat refusal body', async () => {
    mockFetch({
      chat: () => json(400, {
        error: 'CLIENT_VERSION_UNSUPPORTED',
        minimum_client_version: 15,
        received_client_version: 13,
      }),
    });

    const { result } = renderHook(() => useAgentChat());
    await act(async () => {
      await expect(result.current.send('hello')).resolves.toEqual({ ok: false, reason: 'refusal' });
    });

    expect(useClientVersionRefusalStore.getState().refusal).toEqual({
      minimumClientVersion: 15,
      receivedClientVersion: 13,
      detailsReported: true,
    });
    expect(result.current.state.status === 'error' ? result.current.state.error.kind : null).toBe('refusal');
  });
});

describe('useAgentChat — a parked grant', () => {
  it('wakes a parked run from the persisted pointer alone, after a reload', async () => {
    // A reload leaves the pointer and nothing else: no turn, no parts.
    useChatStore.setState({
      runId: 'run-1',
      requestId: 'request-1',
      conversationId: 'conv-1',
      lastAppliedSeq: 2,
      pendingApprovalIds: [],
    });

    const requests: Array<{ id: string; conversationId: string; messages: unknown[] }> = [];
    const fetchMock = mockFetch({
      events: () => sse(
        frame(1, START),
        frame(2, { type: 'finish', finishReason: 'stop', messageMetadata: { status: 'awaiting_grant' } }),
        DONE,
      ),
      chat: (body) => {
        requests.push(body as unknown as { id: string; conversationId: string; messages: unknown[] });
        return sse(
          frame(1, START),
          frame(6, { type: 'text-delta', id: 'run-1:0', delta: 'resumed after reload' }),
          frame(7, { type: 'finish', finishReason: 'stop', messageMetadata: { status: 'succeeded' } }),
          DONE,
        );
      },
    });

    const { result } = renderHook(() => useAgentChat());
    await waitFor(() => expect(result.current.state).toEqual({
      status: 'awaiting_approval',
      reason: 'grant',
    }));

    const readsBefore = fetchMock.mock.calls.filter((call) => String(call[0]).includes('/chat/runs/')).length;

    await act(async () => {
      result.current.continueWithGrant();
    });
    await waitFor(() => expect(result.current.state.status).toBe('idle'));

    // One wake request, built from the persisted pointer.
    expect(requests).toHaveLength(1);
    expect(requests[0].id).toBe('request-1');
    expect(requests[0].conversationId).toBe('conv-1');
    expect(requests[0].messages).toHaveLength(1);

    // The wake response is the resumed stream: no events read follows it, and no
    // URL was built with a null identifier.
    const readsAfter = fetchMock.mock.calls.filter((call) => String(call[0]).includes('/chat/runs/'));
    expect(readsAfter).toHaveLength(readsBefore);
    expect(readsAfter.map((call) => String(call[0])).filter((url) => url.includes('null'))).toEqual([]);

    expect(assistantOf(result.current.messages)?.parts).toEqual([
      { kind: 'text', id: 'run-1:0', text: 'resumed after reload', open: false },
    ]);
  });

  it('wakes the run by re-posting the same id and conversation, with no events read', async () => {
    const requests: Array<{ id: string; conversationId: string }> = [];
    mockFetch({
      chat: (body) => {
        requests.push(body);
        if (requests.length === 1) {
          return sse(
            frame(1, START),
            frame(2, { type: 'finish', finishReason: 'stop', messageMetadata: { status: 'awaiting_grant' } }),
            DONE,
          );
        }
        return sse(
          frame(1, START),
          frame(3, { type: 'text-delta', id: 'run-1:0', delta: 'resumed' }),
          frame(4, { type: 'finish', finishReason: 'stop', messageMetadata: { status: 'succeeded' } }),
          DONE,
        );
      },
    });

    const { result } = renderHook(() => useAgentChat());
    await act(async () => {
      await result.current.send('try again');
    });
    await waitFor(() => expect(result.current.state).toEqual({
      status: 'awaiting_approval',
      reason: 'grant',
    }));
    expect(requests).toHaveLength(1);

    await act(async () => {
      result.current.continueWithGrant();
    });
    await waitFor(() => expect(result.current.state.status).toBe('idle'));

    // The wake is one request with the parked identity: the same request id and
    // the same conversation, which is the only POST that wakes the park.
    expect(requests).toHaveLength(2);
    expect(requests[1].id).toBe(requests[0].id);
    expect(requests[1].conversationId).toBe(requests[0].conversationId);

    // Its response is the resumed stream; no separate events read follows it.
    const eventReads = vi.mocked(fetch).mock.calls
      .filter((call) => String(call[0]).includes('/chat/runs/'));
    expect(eventReads).toHaveLength(0);
    expect(assistantOf(result.current.messages)?.parts).toEqual([
      { kind: 'text', id: 'run-1:0', text: 'resumed', open: false },
    ]);
  });
});

describe('useAgentChat — tool parts', () => {
  it('renders one part per tool call and distinguishes success, failure and unknown', async () => {
    mockFetch({
      chat: () => sse(
        frame(1, START),
        frame(2, { type: 'tool-input-start', toolCallId: 'call-ok', toolName: 'query_wardrobe' }),
        frame(3, { type: 'tool-input-available', toolCallId: 'call-ok', toolName: 'query_wardrobe', input: { color: 'red' } }),
        frame(4, { type: 'tool-output-available', toolCallId: 'call-ok', output: { items: 2 } }),
        frame(5, { type: 'tool-input-start', toolCallId: 'call-fail', toolName: 'get_weather' }),
        frame(6, { type: 'tool-output-error', toolCallId: 'call-fail', errorText: 'no weather' }),
        frame(7, { type: 'tool-input-start', toolCallId: 'call-unknown', toolName: 'generate_vto' }),
        frame(8, { type: 'tool-approval-request', approvalId: 'approval-9', toolCallId: 'call-unknown' }),
        frame(9, { type: 'tool-output-error', toolCallId: 'call-unknown', errorText: 'provider failed' }),
        frame(10, { type: 'finish', finishReason: 'stop', messageMetadata: { status: 'succeeded_with_tool_errors' } }),
        DONE,
      ),
    });

    const { result } = renderHook(() => useAgentChat());
    await act(async () => {
      await result.current.send('a look');
    });
    await waitFor(() => expect(result.current.state.status).toBe('idle'));

    const assistant = assistantOf(result.current.messages);
    const tools = toolsOf(assistant);
    expect(tools.map((part) => part.toolCallId)).toEqual(['call-ok', 'call-fail', 'call-unknown']);

    expect(tools[0]).toMatchObject({ outputSeen: true, errorText: null, outcomeUnknown: false });
    expect(tools[1]).toMatchObject({ errorText: 'no weather', outcomeUnknown: false });
    expect(tools[2]).toMatchObject({ errorText: 'provider failed', outcomeUnknown: true });
    expect(assistant?.partial).toBe(true);
  });

  it('attributes a tool part to the specialist whose child run is active', async () => {
    mockFetch({
      chat: () => sse(
        frame(1, START),
        frame(2, { type: 'data-subagent', data: { specialist: 'stylist', namespace: 'stylist:0', state: 'started' } }),
        frame(3, { type: 'tool-input-start', toolCallId: 'call-1', toolName: 'query_wardrobe' }),
        frame(4, { type: 'finish', finishReason: 'stop', messageMetadata: { status: 'succeeded' } }),
        DONE,
      ),
    });

    const { result } = renderHook(() => useAgentChat());
    await act(async () => {
      await result.current.send('a look');
    });
    await waitFor(() => expect(result.current.state.status).toBe('idle'));

    const assistant = assistantOf(result.current.messages);
    const tool = toolsOf(assistant)[0];
    expect(tool).toMatchObject({ specialist: 'stylist', namespace: 'stylist:0' });
  });
});

describe('useAgentChat — a replay that never parses', () => {
  it('stops with a bounded number of re-reads and reports the failure', async () => {
    vi.useFakeTimers();
    try {
      useChatStore.setState({ runId: 'run-1', requestId: 'request-1', conversationId: 'conv-1' });
      let reads = 0;
      mockFetch({
        events: () => {
          reads += 1;
          return sse(
            frame(1, START),
            'id: 2\ndata: not-json\n\n',
            'id: 3\ndata: {oops\n\n',
            'id: 4\ndata: nope\n\n',
          );
        },
      });

      const { result } = renderHook(() => useAgentChat());
      await act(async () => {
        await vi.advanceTimersByTimeAsync(120_000);
      });

      // Bounded: the storm spends its restarts and lands on a failure instead of
      // re-reading the same broken bytes forever.
      expect(result.current.state.status).toBe('error');
      const state = result.current.state;
      expect(state.status === 'error' && state.error.kind).toBe('transport');
      expect(reads).toBeGreaterThan(1);
      expect(reads).toBeLessThanOrEqual(15);
    } finally {
      vi.useRealTimers();
    }
  });
});
