import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchAuthSession, signOut } from 'aws-amplify/auth';

import {
  ChatTransportError,
  RETRIES_EXHAUSTED,
  SseFrameBuffer,
  chatTurnRequest,
  connectChatStream,
  isTerminalChatStatus,
  readRunEventsPage,
  runEventsRequest,
  type ChatStreamEvent,
} from './sse';
import { CLIENT_VERSION } from '../client-version';
import { useAuthStore } from '../../store/authStore';
import { useClientVersionRefusalStore } from '../../store/clientVersionRefusalStore';

vi.mock('aws-amplify/auth', () => ({
  fetchAuthSession: vi.fn(),
  signOut: vi.fn(),
}));

const encoder = new TextEncoder();

function eventStream(chunks: string[]): Response {
  return new Response(new ReadableStream({
    start(controller) {
      chunks.forEach((chunk) => controller.enqueue(encoder.encode(chunk)));
      controller.close();
    },
  }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

/** A stream that stays open until the request's signal aborts. */
function silentStream(signals: AbortSignal[]): typeof fetch {
  return (async (_input: RequestInfo | URL, options?: RequestInit) => {
    const signal = options?.signal as AbortSignal;
    signals.push(signal);
    return new Response(new ReadableStream({
      start(controller) {
        signal.addEventListener('abort', () => {
          try {
            controller.error(new DOMException('Aborted', 'AbortError'));
          } catch {
            // The stream may already be closed.
          }
        });
      },
    }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }) as typeof fetch;
}

/** Runs one connection to completion, collecting every event. */
async function collect(openRequest: (signal: AbortSignal) => Promise<Response>): Promise<ChatStreamEvent[]> {
  const events: ChatStreamEvent[] = [];
  const connection = connectChatStream(openRequest, (event) => events.push(event), {
    initialRetryMs: 1,
    maxRetryMs: 1,
  });
  try {
    await vi.waitFor(() => expect(events.some((event) => event.type === 'done')).toBe(true));
  } finally {
    connection.close();
  }
  return events;
}

describe('SseFrameBuffer', () => {
  it('reassembles a frame split across chunks and reads the id', () => {
    const buffer = new SseFrameBuffer();
    expect(buffer.push('id: 7\ndata: {"type":"te')).toEqual([]);
    expect(buffer.push('xt-start","id":"a"}\n\n')).toEqual([
      { id: 7, data: '{"type":"text-start","id":"a"}' },
    ]);
  });

  it('handles a CRLF split across chunks and joins multi-line data', () => {
    const buffer = new SseFrameBuffer();
    expect(buffer.push('id: 3\r')).toEqual([]);
    expect(buffer.push('\ndata: {"type":\r\n')).toEqual([]);
    expect(buffer.push('data: "text-start"}\r\n\r\n')).toEqual([
      { id: 3, data: '{"type":\n"text-start"}' },
    ]);
  });

  it('trims one leading space after data: and id:', () => {
    const buffer = new SseFrameBuffer();
    expect(buffer.push('id:  12 \ndata:  {"type":"finish"}\n\n')).toEqual([
      { id: 12, data: ' {"type":"finish"}' },
    ]);
  });

  it('keeps a trailing frame that ends at EOF', () => {
    const buffer = new SseFrameBuffer();
    expect(buffer.push('id: 4\ndata: [DONE]\n\n', true)).toEqual([{ id: 4, data: '[DONE]' }]);
  });

  it('ignores comments and frames that carry no data', () => {
    const buffer = new SseFrameBuffer();
    expect(buffer.push(': keepalive\n\nevent: heartbeat\n\n')).toEqual([]);
  });
});

describe('connectChatStream', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    useClientVersionRefusalStore.setState({ refusal: null });
    useAuthStore.setState({ isAuthenticated: true, isSigningOut: false, logoutError: null });
    vi.mocked(fetchAuthSession).mockResolvedValue({
      tokens: { accessToken: { toString: () => 'access-token' } },
    } as Awaited<ReturnType<typeof fetchAuthSession>>);
  });

  it('parses frames split across chunks and reports the id it read', async () => {
    const events = await collect(() => Promise.resolve(eventStream([
      'id: 7\ndata: {"type":"te',
      'xt-start","id":"a"}\n\n',
      'data: [DONE]\n\n',
    ])));

    expect(events.filter((event) => event.type === 'frame')).toEqual([
      { type: 'frame', frame: { id: 7, data: '{"type":"text-start","id":"a"}' } },
    ]);
    expect(events.map((event) => event.type)).toEqual(['open', 'frame', 'done', 'closed']);
  });

  it('suppresses the heartbeat frame and passes only chunk frames', async () => {
    const events = await collect(() => Promise.resolve(eventStream([
      'event: heartbeat\ndata: {"type":"data-heartbeat","data":{},"transient":true}\n\n',
      'id: 2\ndata: {"type":"text-start","id":"a"}\n\n',
      'data: [DONE]\n\n',
    ])));

    const frames = events.filter((event) => event.type === 'frame');
    expect(frames).toHaveLength(1);
    expect(frames[0]).toMatchObject({ frame: { id: 2 } });
    expect(events.some((event) => event.type === 'done')).toBe(true);
  });

  it('closes the connection on [DONE] without reconnecting', async () => {
    vi.useFakeTimers();
    try {
      const fetchMock = vi.fn().mockResolvedValue(eventStream(['data: [DONE]\n\n']));
      vi.stubGlobal('fetch', fetchMock);
      const events: ChatStreamEvent[] = [];
      connectChatStream(runEventsRequest('run-1', 0), (event) => events.push(event), {
        initialRetryMs: 1,
        maxRetryMs: 1,
      });

      await vi.waitFor(() => expect(events.some((event) => event.type === 'closed')).toBe(true));
      await vi.advanceTimersByTimeAsync(50);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(events.some((event) => event.type === 'reconnecting')).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('aborts a silent stream after the idle window and reconnects', async () => {
    vi.useFakeTimers();
    try {
      const signals: AbortSignal[] = [];
      const fetchMock = vi.fn(silentStream(signals));
      vi.stubGlobal('fetch', fetchMock);
      const events: ChatStreamEvent[] = [];
      connectChatStream(runEventsRequest('run-2', 0), (event) => events.push(event), {
        idleTimeoutMs: 45_000,
        initialRetryMs: 1,
        maxRetryMs: 1,
      });

      await vi.advanceTimersByTimeAsync(0);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(44_999);
      expect(signals[0].aborted).toBe(false);

      await vi.advanceTimersByTimeAsync(2);
      expect(signals[0].aborted).toBe(true);
      await vi.advanceTimersByTimeAsync(2);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(events.some((event) => event.type === 'reconnecting')).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reports the spent reconnect budget as a typed error', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 502 })));
    const events: ChatStreamEvent[] = [];
    const connection = connectChatStream(runEventsRequest('run-3', 0), (event) => events.push(event), {
      initialRetryMs: 1,
      maxRetryMs: 1,
      maxAttempts: 2,
    });

    try {
      await vi.waitFor(() => expect(events.filter((event) => event.type === 'error')).toHaveLength(1));
      const error = events.find((event) => event.type === 'error');
      expect(error).toMatchObject({ error: { code: RETRIES_EXHAUSTED, status: null } });
    } finally {
      connection.close();
    }
  });

  it('builds an authenticated turn request with the event-stream accept header', async () => {
    const fetchMock = vi.fn().mockResolvedValue(eventStream(['data: [DONE]\n\n']));
    vi.stubGlobal('fetch', fetchMock);

    await chatTurnRequest({
      messages: [{ id: 'turn-1', role: 'user', parts: [{ type: 'text', text: 'hello' }] }],
      id: 'turn-1',
      conversationId: 'conv-1',
    })(new AbortController().signal);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://localhost:3000/chat');
    expect(init.method).toBe('POST');
    const headers = init.headers as Headers;
    expect(headers.get('Accept')).toBe('text/event-stream');
    expect(headers.get('Authorization')).toBe('Bearer access-token');
    expect(headers.get('X-AnyWear-Client-Version')).toBe(String(CLIENT_VERSION));
    expect(JSON.parse(String(init.body))).toEqual({
      messages: [{ id: 'turn-1', role: 'user', parts: [{ type: 'text', text: 'hello' }] }],
      id: 'turn-1',
      conversationId: 'conv-1',
    });
  });

  it('builds the replay request at the cursor it was handed', async () => {
    const fetchMock = vi.fn().mockResolvedValue(eventStream(['data: [DONE]\n\n']));
    vi.stubGlobal('fetch', fetchMock);

    await runEventsRequest('run-9', 42)(new AbortController().signal);

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://localhost:3000/chat/runs/run-9/events?after_seq=42');
    expect((init.headers as Headers).get('Accept')).toBe('text/event-stream');
    expect((init.headers as Headers).get('Authorization')).toBe('Bearer access-token');
  });

  it('latches the agent’s flat client-version refusal instead of retrying', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    const fetchMock = vi.fn().mockResolvedValue(new Response(
      JSON.stringify({
        error: 'CLIENT_VERSION_UNSUPPORTED',
        minimum_client_version: 15,
        received_client_version: 13,
      }),
      { status: 400, headers: { 'content-type': 'application/json' } },
    ));
    vi.stubGlobal('fetch', fetchMock);

    const error = await chatTurnRequest({ messages: [], id: 'r', conversationId: 'c' })(
      new AbortController().signal,
    ).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(ChatTransportError);
    expect(error).toMatchObject({ status: 400, code: 'CLIENT_VERSION_UNSUPPORTED' });
    expect(useClientVersionRefusalStore.getState().refusal).toEqual({
      minimumClientVersion: 15,
      receivedClientVersion: 13,
      detailsReported: true,
    });
    expect(useAuthStore.getState().isAuthenticated).toBe(true);
  });

  it('clears the session and lands on /login for a 401', async () => {
    const location = { href: 'http://localhost/wardrobe' };
    Object.defineProperty(window, 'location', { configurable: true, writable: true, value: location });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(
      JSON.stringify({ error: 'unauthorized' }),
      { status: 401, headers: { 'content-type': 'application/json' } },
    )));
    vi.mocked(signOut).mockResolvedValue(undefined);

    const error = await runEventsRequest('run-1', 0)(new AbortController().signal)
      .catch((caught: unknown) => caught);

    expect(error).toMatchObject({ status: 401, code: 'unauthorized' });
    expect(signOut).toHaveBeenCalledTimes(1);
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
    expect(location.href).toBe('/login');
  });
});

describe('readRunEventsPage', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    useAuthStore.setState({ isAuthenticated: true, isSigningOut: false, logoutError: null });
    vi.mocked(fetchAuthSession).mockResolvedValue({
      tokens: { accessToken: { toString: () => 'access-token' } },
    } as Awaited<ReturnType<typeof fetchAuthSession>>);
  });

  it('parses only the four terminal fields and never the audit events', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      run_id: 'run-7',
      status: 'failed',
      terminal: true,
      last_seq: 31,
      events: [
        { seq: 1, kind: 'run_status', payload: { status: 'running' } },
        { seq: 31, kind: 'text-delta', payload: { type: 'text-delta', id: 'a', delta: 'x' } },
      ],
    }), { status: 200, headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchMock);

    const page = await readRunEventsPage('run-7', 30);

    expect(page).toEqual({ runId: 'run-7', status: 'failed', terminal: true, lastSeq: 31 });
    expect(JSON.stringify(page)).not.toContain('run_status');
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://localhost:3000/chat/runs/run-7/events?after_seq=30');
    expect((init.headers as Headers).get('Accept')).toBe('application/json');
  });

  it('fails closed on a body that is not a run page', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('not json', { status: 200 })));

    await expect(readRunEventsPage('run-7', 0)).rejects.toMatchObject({ code: 'invalid_response' });
  });

  it('treats a configuration 503 as terminal and a gateway 502 as retryable', () => {
    expect(isTerminalChatStatus(503)).toBe(true);
    expect(isTerminalChatStatus(409)).toBe(true);
    expect(isTerminalChatStatus(422)).toBe(true);
    expect(isTerminalChatStatus(502)).toBe(false);
    expect(isTerminalChatStatus(null)).toBe(false);
  });
});
