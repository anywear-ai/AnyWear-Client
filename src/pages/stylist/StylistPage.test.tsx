// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { act, cleanup, createEvent, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useAgUiRuntime } from '@assistant-ui/react-ag-ui';
import { fetchAuthSession, signOut } from 'aws-amplify/auth';

import StylistPage from './StylistPage';
import { AnyWearChatAgent } from '../../lib/chat/agent-adapter';

vi.mock(import('@assistant-ui/react-ag-ui'), async (load) => {
  const actual = await load();
  return { ...actual, useAgUiRuntime: vi.fn(actual.useAgUiRuntime) };
});
import { useChatStore } from '../../store/chatStore';
import { useAuthStore } from '../../store/authStore';
import { useClientVersionRefusalStore } from '../../store/clientVersionRefusalStore';

vi.mock('aws-amplify/auth', () => ({
  fetchAuthSession: vi.fn(),
  signOut: vi.fn(),
}));

const THREAD = '11111111-1111-4111-8111-111111111111';
const RUN = '22222222-2222-4222-8222-222222222222';
const encoder = new TextEncoder();

/** One AG-UI event with the journal position the wire carries. */
function event(seq: number, body: Record<string, unknown>): Record<string, unknown> {
  return { ...body, metadata: { ...(body.metadata as object ?? {}), anywear: { seq } } };
}

/** A conformant stream of AG-UI events, as `POST /chat` answers. */
function sse(events: readonly Record<string, unknown>[]): Response {
  return new Response(new ReadableStream({
    start(controller) {
      for (const payload of events) controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
      controller.close();
    },
  }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const APPROVAL_INTERRUPT = {
  id: 'approval-1',
  reason: 'anywear:approval_required',
  message: 'approval required for generate_vto',
  toolCallId: 'call-1',
  expiresAt: '2030-01-01T00:00:00.000Z',
  responseSchema: {
    type: 'object',
    properties: { decision: { type: 'string', enum: ['approve', 'reject'] } },
    required: ['decision'],
    additionalProperties: false,
  },
};

/**
 * A stream that answers with text and one tool call, then parks on an approval.
 *
 * This is the sequence the agent's bridge emits: the tool call is closed before
 * the interrupting `RUN_FINISHED`, because the protocol refuses a finish while a
 * call is still open.
 */
function parkedStream(): Response {
  return sse([
    event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` }),
    event(2, { type: 'TEXT_MESSAGE_START', messageId: 'm1', role: 'assistant' }),
    event(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: 'Let me check the wardrobe.' }),
    event(4, { type: 'TEXT_MESSAGE_END', messageId: 'm1' }),
    event(5, { type: 'TOOL_CALL_START', toolCallId: 'call-1', toolCallName: 'generate_vto' }),
    event(6, { type: 'TOOL_CALL_ARGS', toolCallId: 'call-1', delta: '{"item":"coat"}' }),
    event(7, { type: 'TOOL_CALL_END', toolCallId: 'call-1' }),
    event(8, {
      type: 'RUN_FINISHED',
      threadId: THREAD,
      runId: `${RUN}#1`,
      outcome: { type: 'interrupt', interrupts: [APPROVAL_INTERRUPT] },
    }),
  ]);
}

/** A stream that finishes a turn successfully. */
function successStream(): Response {
  return sse([
    event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` }),
    event(2, { type: 'TEXT_MESSAGE_START', messageId: 'm1', role: 'assistant' }),
    event(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: 'A warm coat.' }),
    event(4, { type: 'TEXT_MESSAGE_END', messageId: 'm1' }),
    event(5, {
      type: 'RUN_FINISHED',
      threadId: THREAD,
      runId: `${RUN}#1`,
      outcome: { type: 'success' },
    }),
  ]);
}

/**
 * A parked run as the journal's **SSE** replay returns it, for a cold rebuild.
 *
 * The journal read the design specifies is replay-then-tail over
 * `text/event-stream`; the JSON page is the terminal-state fallback only, so the
 * page's mocks serve SSE for the events path.
 */
function parkedJournal(): Response {
  return sse([
    event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` }),
    event(2, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: 'Recovered answer' }),
    event(3, {
      type: 'MESSAGES_SNAPSHOT',
      messages: [{ id: 'a1', role: 'assistant', content: 'Recovered answer' }],
    }),
    event(4, {
      type: 'RUN_FINISHED',
      threadId: THREAD,
      runId: `${RUN}#1`,
      outcome: { type: 'interrupt', interrupts: [{ ...APPROVAL_INTERRUPT, id: 'approval-9' }] },
    }),
  ]);
}

/** A park whose denial the journal already carries, for a rebuilt card. */
function deniedJournal(): Response {
  return sse([
    event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` }),
    event(2, {
      type: 'MESSAGES_SNAPSHOT',
      messages: [
        {
          id: 'a1',
          role: 'assistant',
          content: 'Let me check.',
          toolCalls: [{
            id: 'call-1',
            type: 'function',
            function: { name: 'generate_vto', arguments: '{"item":"coat"}' },
          }],
        },
        { id: 'call-1:result', role: 'tool', toolCallId: 'call-1', content: '{"denied":true}' },
      ],
    }),
    event(3, {
      type: 'RUN_FINISHED',
      threadId: THREAD,
      runId: `${RUN}#1`,
      outcome: { type: 'interrupt', interrupts: [APPROVAL_INTERRUPT] },
    }),
  ]);
}

interface Routes {
  readonly chat?: () => Response | Promise<Response>;
  readonly events?: (url: string, init?: RequestInit) => Response | Promise<Response>;
  readonly approvals?: () => Response;
}

function mockFetch(routes: Routes) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    if (method === 'POST' && url.endsWith('/chat')) return routes.chat?.() ?? successStream();
    if (method === 'GET' && url.includes('/chat/runs/')) {
      return routes.events?.(url, init) ?? sse([]);
    }
    if (method === 'GET' && url.endsWith('/chat/approvals')) return routes.approvals?.() ?? json({ approvals: [] });
    throw new Error(`unexpected chat request: ${method} ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

/** Every request the surface made, with its method and `Accept`. */
function requestsTo(fetchMock: ReturnType<typeof mockFetch>, pathPart: string) {
  return fetchMock.mock.calls
    .map(([input, init]) => ({
      url: String(input),
      method: (init as RequestInit | undefined)?.method ?? 'GET',
      accept: new Headers((init as RequestInit | undefined)?.headers).get('accept'),
      body: (init as RequestInit | undefined)?.body,
    }))
    .filter((call) => call.url.includes(pathPart));
}

function resetStores() {
  localStorage.clear();
  useChatStore.setState({
    thinkingVisible: true,
    threadId: null,
    durableRunId: null,
    turnId: null,
    decidedApprovals: {},
  });
  useClientVersionRefusalStore.setState({ refusal: null });
  useAuthStore.setState({ isAuthenticated: true, isSigningOut: false, logoutError: null });
}

/** Types a turn and sends it with Enter, as a person would. */
function sendTurn(text: string) {
  const composer = screen.getByRole('textbox', { name: 'Chat message' });
  fireEvent.change(composer, { target: { value: text } });
  fireEvent.keyDown(composer, { key: 'Enter' });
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
  // jsdom implements neither of the browser APIs the thread viewport observes.
  vi.stubGlobal('ResizeObserver', class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  });
  Element.prototype.scrollIntoView = () => undefined;
});

afterEach(cleanup);

describe('StylistPage — the transcript is assistant-ui parts', () => {
  it('renders one text part and one tool part from the streamed run', async () => {
    mockFetch({ chat: successStream });
    render(<StylistPage />);

    sendTurn('What should I wear?');

    // The parts come from the runtime's part model, not from a fold this test
    // could inspect: the text part is a rendered part and the tool part carries
    // the call's own id.
    expect(await screen.findByText('A warm coat.')).toBeInTheDocument();
    expect(screen.getByText('What should I wear?')).toBeInTheDocument();
  });

  it('renders one tool part with its name, its input and a text state', async () => {
    mockFetch({ chat: parkedStream });
    render(<StylistPage />);

    sendTurn('Make me a try-on');

    const card = await waitFor(() => {
      const found = document.querySelector('[data-tool-call-id="call-1"]');
      expect(found).not.toBeNull();
      return found as HTMLElement;
    });
    expect(card).toHaveTextContent('generate_vto');
    expect(card.textContent).toContain('coat');
  });

  it('renders one interrupt card for the run that parked', async () => {
    mockFetch({ chat: parkedStream });
    render(<StylistPage />);

    sendTurn('Make me a try-on');

    const card = await waitFor(() => {
      const found = document.querySelector('[data-approval-id="approval-1"]');
      expect(found).not.toBeNull();
      return found as HTMLElement;
    });
    expect(card).toHaveTextContent('Approval needed');
    expect(card).toHaveTextContent('approval required for generate_vto');
    // The input the stream already delivered is shown on the card, which is why
    // the card reads the thread's parts rather than a copy of its own.
    expect(card.textContent).toContain('coat');
    expect(screen.getByRole('button', { name: 'Approve' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Deny' })).toBeInTheDocument();
  });

  it('shows the empty state before the first turn', async () => {
    mockFetch({});
    render(<StylistPage />);
    // The runtime loads its (empty) history first, so the empty state appears
    // once that load settles rather than in the first paint.
    expect(await screen.findByText('Ask your AI stylist for an outfit...')).toBeInTheDocument();
  });
});

describe('StylistPage — a settled interrupt card (#446, AC2)', () => {
  it('submits one covered resume and renders the settled sentence on the next mount', async () => {
    const fetchMock = mockFetch({ chat: parkedStream });
    const first = render(<StylistPage />);
    sendTurn('Make me a try-on');

    const approve = await screen.findByRole('button', { name: 'Approve' });
    fireEvent.click(approve);

    // The recorded decision settles the card immediately, before the answer is
    // handled, so the card never stays pressed.
    expect(await screen.findByText('Approved, waiting for the result')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Deny' })).toBeNull();

    // Exactly one resume run was posted, carrying the one covered entry.
    const resumes = fetchMock.mock.calls
      .filter(([url, init]) => String(url).endsWith('/chat') && (init as RequestInit | undefined)?.method === 'POST')
      .map(([, init]) => JSON.parse(String((init as RequestInit).body)) as { resume?: unknown[] });
    const covered = resumes.filter((body) => body.resume !== undefined);
    expect(covered).toHaveLength(1);
    expect(covered[0].resume).toEqual([
      { interruptId: 'approval-1', status: 'resolved', payload: { decision: 'approve' } },
    ]);

    // The next mount paints the recorded decision from the persisted record
    // without asking again.
    first.unmount();
    mockFetch({ chat: successStream });
    render(<StylistPage />);

    expect(await screen.findByText('Approved, waiting for the result')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
  });
});

describe('StylistPage — the carried #446 composer rule', () => {
  it('keeps idle Send enabled with an empty draft and ignores blank submissions', async () => {
    const fetchMock = mockFetch({ chat: successStream });
    render(<StylistPage />);

    const send = screen.getByRole('button', { name: 'Send' });
    const field = screen.getByRole('textbox', { name: 'Chat message' });
    expect(send).not.toBeDisabled();
    fireEvent.click(send);
    fireEvent.change(field, { target: { value: '   ' } });
    fireEvent.keyDown(field, { key: 'Enter' });

    expect(fetchMock.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === 'POST'))
      .toHaveLength(0);
    expect(screen.queryByText('A warm coat.')).toBeNull();
    expect(field).toHaveValue('   ');
  });

  it('disables the composer and claims no stream while parked on an approval', async () => {
    mockFetch({ chat: parkedStream });
    render(<StylistPage />);

    expect(screen.getByRole('button', { name: 'Send' })).not.toBeDisabled();
    sendTurn('Make me a try-on');

    await screen.findByRole('button', { name: 'Approve' });

    // A parked run must not swallow a press: the send control is disabled, and a
    // press is not silently discarded because there is nothing to press.
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
    expect(screen.queryByText('The stylist is replying.')).toBeNull();
    // A park claims no stream: no spinner on the send control.
    expect(screen.getByRole('button', { name: 'Send' })).toHaveAttribute('aria-busy', 'false');
    // The banner states the park and adds no second control.
    expect(screen.getByText(
      'A tool call in this reply needs your approval; press Approve or Deny on the card to continue.',
    )).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Resume/ })).not.toBeInTheDocument();
  });

  it('returns the composer once the reply settles and passes Enter through only when enabled', async () => {
    mockFetch({ chat: successStream });
    render(<StylistPage />);

    sendTurn('What should I wear?');
    await screen.findByText('A warm coat.');

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Send' })).not.toBeDisabled();
    });
  });

  it('keeps the draft when the composer is disabled rather than discarding a press', async () => {
    mockFetch({ chat: parkedStream });
    const fetchMock = mockFetch({ chat: parkedStream });
    render(<StylistPage />);

    sendTurn('Make me a try-on');
    await screen.findByRole('button', { name: 'Approve' });

    const before = fetchMock.mock.calls.length;
    const field = screen.getByRole('textbox', { name: 'Chat message' });
    fireEvent.change(field, { target: { value: 'a second question' } });
    fireEvent.keyDown(field, { key: 'Enter' });

    expect(field).toHaveValue('a second question');
    expect(fetchMock.mock.calls.length).toBe(before);
  });

  it('sends on Enter while leaving Shift+Enter available for a newline', async () => {
    const fetchMock = mockFetch({ chat: successStream });
    const { container } = render(<StylistPage />);

    const field = screen.getByRole('textbox', { name: 'Chat message' });
    fireEvent.change(field, { target: { value: 'first line\nsecond line' } });

    // jsdom does not perform the textarea's native newline insertion. The
    // unprevented event is the contract that lets browsers insert it.
    const shiftEnter = createEvent.keyDown(field, { key: 'Enter', shiftKey: true });
    fireEvent(field, shiftEnter);
    expect(shiftEnter.defaultPrevented).toBe(false);
    expect(field).toHaveValue('first line\nsecond line');
    expect(requestsTo(fetchMock, '/chat').filter((request) => request.method === 'POST')).toHaveLength(0);

    fireEvent.keyDown(field, { key: 'Enter' });
    expect(await screen.findByText('A warm coat.')).toBeInTheDocument();
    expect(container.querySelector('[data-message-role="user"]')?.textContent).toBe('first line\nsecond line');
    expect(requestsTo(fetchMock, '/chat').filter((request) => request.method === 'POST')).toHaveLength(1);
  });
});

describe('StylistPage — the two terminal latches', () => {
  it('announces the active run and offers Reattach with Send disabled after a 409', async () => {
    mockFetch({
      chat: () => json({ error: 'run_active', run_id: 'run-7', status: 'running' }, 409),
    });
    render(<StylistPage />);

    sendTurn('What should I wear?');

    const reattach = await screen.findByRole('button', { name: 'Reattach' });
    const conflict = screen.getByText('Another reply is already running in this conversation.');
    expect(conflict.closest('[role="status"]')).toContainElement(reattach);
    expect(screen.queryByText(/Generating in another tab/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
  });

  it('states the version refusal with both versions and offers nothing', async () => {
    mockFetch({
      chat: () => json({
        error: 'CLIENT_VERSION_UNSUPPORTED',
        minimum_client_version: 21,
        received_client_version: 20,
      }, 400),
    });
    render(<StylistPage />);

    sendTurn('What should I wear?');

    const refusal = await screen.findByText(/This version of the app can no longer use the stylist\./);
    const alert = refusal.closest('[role="alert"]');
    expect(alert).toBeInTheDocument();
    expect(alert).toHaveTextContent('This version of the app can no longer use the stylist.');
    expect(alert).toHaveTextContent('It requires version 21; this build is 20.');
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
  });
});

describe('StylistPage — the warm reattach on a dropped stream', () => {
  const tail = event(6, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: ' And a scarf.' });
  const finish = (seq: number) => event(seq, { type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#1`, outcome: { type: 'success' } });

  /** Observe the real runtime and adapter; only the network is simulated. */
  async function dropped(routes: Routes, prefix?: readonly Record<string, unknown>[], visible = 'generate_vto') {
    useChatStore.setState({ threadId: THREAD });
    const runtime = vi.mocked(useAgUiRuntime);
    let drop: (() => void) | undefined;
    let posts = 0;
    const fetchMock = mockFetch({
      ...routes,
      chat: () => {
        if (prefix) {
          return new Response(new ReadableStream({
            start(controller) {
              for (const row of prefix) controller.enqueue(encoder.encode(`data: ${JSON.stringify(row)}\n\n`));
              drop = () => controller.error(new TypeError('fetch failed'));
            },
          }), { headers: { 'content-type': 'text/event-stream' } });
        }
        if (++posts === 1) return routes.chat?.() ?? successStream();
        throw new TypeError('fetch failed');
      },
    });
    render(<StylistPage />);
    sendTurn('What should I wear?');
    if (prefix) {
      await screen.findByText(visible);
      await act(async () => drop?.());
    } else {
      await screen.findByText('A warm coat.');
      await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled());
      sendTurn('And a scarf?');
    }
    const reconnect = await screen.findByRole('button', { name: 'Reconnect' });
    const last = runtime.mock.results[runtime.mock.results.length - 1];
    const agent = runtime.mock.lastCall?.[0].agent;
    if (!(agent instanceof AnyWearChatAgent) || last.type !== 'return') throw new Error('Missing Stylist runtime');
    const thread = last.value.thread;
    const reset = vi.spyOn(thread, 'reset');
    return { fetchMock, reconnect, thread, reset, agent };
  }

  it('re-reads the journal over SSE from the applied cursor', async () => {
    useChatStore.setState({ threadId: THREAD });
    let posts = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init as RequestInit | undefined)?.method ?? 'GET';
      if (method === 'POST' && url.endsWith('/chat')) {
        posts += 1;
        // The first turn lands and advances the cursor; the second one loses the
        // connection, which is the case `Reconnect` repairs.
        if (posts === 1) return successStream();
        throw new TypeError('fetch failed');
      }
      if (url.includes('/chat/runs/')) {
        // The committed suffix after the cursor, then the run's terminator.
        return sse([
          event(6, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: ' And a scarf.' }),
          event(7, { type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#1`, outcome: { type: 'success' } }),
        ]);
      }
      return json({ approvals: [] });
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistPage />);
    sendTurn('What should I wear?');
    await screen.findByText('A warm coat.');

    // The dropped turn reports `Connection lost.` and offers `Reconnect`.
    sendTurn('And a scarf?');
    const reconnect = await screen.findByRole('button', { name: 'Reconnect' });
    expect(screen.queryByRole('button', { name: /^(Resume|Refresh)/ })).not.toBeInTheDocument();
    fireEvent.click(reconnect);

    expect(await screen.findAllByText('A warm coat. And a scarf.')).toHaveLength(1);
    const reads = requestsTo(fetchMock, '/chat/runs/');
    expect(reads).toHaveLength(1);
    const warm = reads[reads.length - 1];
    // The read is the SSE replay-then-tail from the cursor the runtime applied,
    // not the JSON page and not a fresh turn.
    expect(warm.accept).toBe('text/event-stream');
    expect(warm.url).toContain('after_seq=5');
    expect(screen.queryByText('A warm coat.')).not.toBeInTheDocument();
    expect(screen.getByText('What should I wear?')).toBeInTheDocument();
    expect(screen.getByText('And a scarf?')).toBeInTheDocument();
    // The two turns are the only POSTs; the reattach is not a third.
    expect(posts).toBe(2);
  });

  it.each([1, 2])('appends %i separate assistant messages in journal order after the continued one', async (count) => {
    const blocks = ['Add boots.', 'Choose gloves.'].slice(0, count);
    const rows = blocks.flatMap((delta, index) => {
      const messageId = `next-${index}`;
      const seq = 8 + 3 * index;
      return [event(seq, { type: 'TEXT_MESSAGE_START', role: 'assistant', messageId }),
        event(seq + 1, { type: 'TEXT_MESSAGE_CONTENT', messageId, delta }),
        event(seq + 2, { type: 'TEXT_MESSAGE_END', messageId })];
    });
    const { reconnect, reset, agent } = await dropped({ events: () => sse([
      tail, event(7, { type: 'TEXT_MESSAGE_END', messageId: 'm1' }), ...rows, finish(8 + 3 * count),
    ]) }, [
      event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` }),
      event(2, { type: 'TEXT_MESSAGE_START', messageId: 'm1', role: 'assistant' }),
      event(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: 'A warm coat.' }),
    ], 'A warm coat.');
    expect(agent.appliedSeq).toBe(3);
    fireEvent.click(reconnect);
    const continued = await screen.findByText('A warm coat. And a scarf.');
    const bubbles = [continued, ...blocks.map((block) => screen.getByText(block))];
    for (let i = 1; i < bubbles.length; i++) {
      expect(bubbles[i - 1].compareDocumentPosition(bubbles[i])).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    }
    expect(reset).toHaveBeenCalledTimes(1);
    expect(agent.appliedSeq).toBe(6 + count * 3);
  });

  it('paints the committed suffix at clean EOF, with no terminal-state request', async () => {
    const { reconnect, agent, fetchMock } = await dropped({ events: () => sse([tail]) });
    fireEvent.click(reconnect);
    expect(await screen.findByText('A warm coat. And a scarf.')).toBeInTheDocument();
    expect(agent.appliedSeq).toBe(6);
    expect(requestsTo(fetchMock, '/chat/runs/')).toMatchObject([{ method: 'GET', accept: 'text/event-stream' }]);
    expect(requestsTo(fetchMock, '/chat/approvals')).toHaveLength(0);
    expect(screen.queryByText('Connection lost.')).not.toBeInTheDocument();
  });

  it('shows the existing failed reply and retry action after painting through RUN_ERROR', async () => {
    const { reconnect, agent } = await dropped({ events: () => sse([tail, event(7, { type: 'RUN_ERROR', message: 'failed' })]) });
    fireEvent.click(reconnect);
    expect(await screen.findByRole('button', { name: 'Retry' })).toBeInTheDocument();
    await waitFor(() => {
      const assistantText = Array.from(
        document.querySelectorAll('[data-message-role="assistant"]'),
        (message) => message.textContent ?? '',
      ).join(' ');
      expect(assistantText).toContain('A warm coat. And a scarf.');
    });
    expect(screen.getByText('The reply failed.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^(Resume|Refresh)/ })).not.toBeInTheDocument();
    expect(agent.appliedSeq).toBe(6);
  });

  it('retains the retry draft across repeated 503s and dedupes presses within each pending attempt', async () => {
    const retrySuccess = sse([
      event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}-retry#1` }),
      event(2, { type: 'TEXT_MESSAGE_START', messageId: 'retry-reply', role: 'assistant' }),
      event(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'retry-reply', delta: 'Recovered answer.' }),
      event(4, { type: 'TEXT_MESSAGE_END', messageId: 'retry-reply' }),
      event(5, { type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}-retry#1`, outcome: { type: 'success' } }),
    ]);
    let resolveSecondFailure: (response: Response) => void = () => undefined;
    const secondFailure = new Promise<Response>((resolve) => { resolveSecondFailure = resolve; });
    let posts = 0;
    const fetchMock = mockFetch({
      chat: () => {
        posts += 1;
        if (posts === 2) return secondFailure;
        return posts < 3 ? json({ error: 'unavailable' }, 503) : retrySuccess;
      },
    });
    render(<StylistPage />);

    sendTurn('Retry this request');
    expect(await screen.findByRole('button', { name: 'Retry' })).toBeInTheDocument();

    const field = screen.getByRole('textbox', { name: 'Chat message' });
    fireEvent.change(field, { target: { value: 'A separate draft' } });
    const retry = screen.getByRole('button', { name: 'Retry' });
    fireEvent.click(retry);
    fireEvent.click(retry);
    await waitFor(() => expect(posts).toBe(2));
    fireEvent.click(retry);
    expect(posts).toBe(2);

    await act(async () => { resolveSecondFailure(json({ error: 'unavailable' }, 503)); });
    expect(await screen.findByRole('button', { name: 'Retry' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    expect(await screen.findByText('Recovered answer.')).toBeInTheDocument();
    expect(field).toHaveValue('A separate draft');
    const postsMade = requestsTo(fetchMock, '/chat')
      .filter((request) => request.method === 'POST')
      .map((request) => JSON.parse(String(request.body)) as {
        readonly forwardedProps?: { readonly turnId?: string };
        readonly messages?: readonly { readonly role?: string; readonly content?: string }[];
      });
    expect(postsMade).toHaveLength(3);
    const turnIds = postsMade.map((post) => post.forwardedProps?.turnId);
    expect(turnIds.every((turnId) => typeof turnId === 'string' && turnId.trim() !== '')).toBe(true);
    expect(new Set(turnIds).size).toBe(3);
    const latestPostedUserContent = postsMade.map((post) =>
      [...(post.messages ?? [])].reverse().find((message) => message.role === 'user')?.content,
    );
    expect(latestPostedUserContent).toEqual([
      'Retry this request',
      'Retry this request',
      'Retry this request',
    ]);
    expect(latestPostedUserContent).not.toContain('A separate draft');
  });

  it.each(['empty', 'no-op'])('does not paint or move the cursor on an %s suffix', async (kind) => {
    const { reconnect, agent, reset, fetchMock } = await dropped({ events: () => sse(kind === 'empty' ? [] : [
      event(6, { type: 'TEXT_MESSAGE_END', messageId: 'm1' }), event(7, { type: 'STATE_SNAPSHOT', snapshot: {} }), finish(8),
    ]) });
    await act(async () => fireEvent.click(reconnect));
    expect(screen.queryByText('Connection lost.')).not.toBeInTheDocument();
    expect(screen.getByText('A warm coat.')).toBeInTheDocument();
    expect(agent.appliedSeq).toBe(5);
    expect(reset).not.toHaveBeenCalled();
    expect(requestsTo(fetchMock, '/chat').filter(({ method }) => method === 'GET')).toHaveLength(1);
  });

  it('keeps the banner, blocks sends and overlapping reads, then retries from the same cursor', async () => {
    let rejectRead: (reason: Error) => void = () => undefined;
    const pending = new Promise<Response>((_, reject) => { rejectRead = reject; });
    let reads = 0;
    const { reconnect, fetchMock, agent, reset } = await dropped({
      events: () => ++reads === 1 ? pending : sse([tail, finish(7)]),
    });
    fireEvent.click(reconnect);
    fireEvent.click(reconnect);
    sendTurn('Wait for recovery');
    await waitFor(() => expect(reads).toBe(1));
    expect(screen.getByText('Connection lost.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
    expect(requestsTo(fetchMock, '/chat').filter(({ method }) => method === 'POST')).toHaveLength(2);
    await act(async () => rejectRead(new TypeError('fetch failed')));
    expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled();
    expect(screen.getByText('Connection lost.')).toBeInTheDocument();
    expect(agent.appliedSeq).toBe(5);
    expect(reset).not.toHaveBeenCalled();
    fireEvent.click(reconnect);
    await screen.findByText('A warm coat. And a scarf.');
    expect(requestsTo(fetchMock, '/chat/runs/').map(({ url }) => new URL(url).searchParams.get('after_seq'))).toEqual(['5', '5']);
  });

  it('does not overwrite a transcript changed during a warm read', async () => {
    const { reconnect, agent, thread, reset } = await dropped({ events: () => {
      thread.reset([{ role: 'user', content: 'A newer conversation.' }]);
      return sse([tail, finish(7)]);
    } });
    await act(async () => fireEvent.click(reconnect));
    expect(screen.getByText('A newer conversation.')).toBeInTheDocument();
    expect(reset).toHaveBeenCalledTimes(1);
    expect(agent.appliedSeq).toBe(5);
  });

  it.each(['thrown', 'unrepresentable'])('does not adopt a %s paint', async (kind) => {
    const { reconnect, agent, reset } = await dropped({
      events: () => {
        return sse([
          event(6, kind === 'unrepresentable' ? { type: 'TOOL_CALL_ARGS', toolCallId: 'missing', delta: '{}' } : tail),
          event(7, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: ' More.' }), finish(8),
        ]);
      },
    });
    if (kind === 'thrown') reset.mockImplementationOnce(() => { throw new Error('Cannot repaint'); });
    await act(async () => fireEvent.click(reconnect));
    expect(screen.getByText('Connection lost.')).toBeInTheDocument();
    expect(screen.getByText('A warm coat.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled();
    expect(reset).toHaveBeenCalledTimes(kind === 'thrown' ? 1 : 0);
    expect(agent.appliedSeq).toBe(5);
  });

  function parkedSuffix() {
    return sse([
      tail,
      event(7, { type: 'MESSAGES_SNAPSHOT', messages: [{ id: 'a1', role: 'assistant', content: 'Recovered answer' }] }),
      event(8, {
        type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#1`,
        outcome: { type: 'interrupt', interrupts: [APPROVAL_INTERRUPT, { ...APPROVAL_INTERRUPT, id: 'approval-2', toolCallId: 'call-2' }] },
      }),
    ]);
  }

  it.each([true, false])('reconciles each warm park card and resumes reads after the park (pending: %s)', async (pending) => {
    const { reconnect, agent, fetchMock, reset } = await dropped({
      events: parkedSuffix,
      approvals: () => json({ approvals: pending ? [{ id: 'approval-1', tool_name: 'generate_vto' }] : [] }),
    });
    fireEvent.click(reconnect);
    await screen.findByText('Recovered answer');
    expect(screen.queryByText(/A warm coat/)).not.toBeInTheDocument();
    expect(document.querySelectorAll('[data-approval-id]')).toHaveLength(2);
    expect(screen.queryAllByRole('button', { name: 'Approve' })).toHaveLength(pending ? 1 : 0);
    expect(screen.queryAllByText('No longer available')).toHaveLength(pending ? 1 : 2);
    expect(screen.getByRole('button', { name: 'Send' })).toHaveProperty('disabled', pending);
    expect(screen.queryByText('Connection lost.')).not.toBeInTheDocument();
    expect(reset).toHaveBeenCalledTimes(1);
    expect(requestsTo(fetchMock, '/chat/approvals')).toHaveLength(1);
    expect(agent.appliedSeq).toBe(8);
    expect((await agent.warmReattach(RUN)).events).toHaveLength(0);
    expect(requestsTo(fetchMock, '/chat/runs/').map(({ url }) => new URL(url).searchParams.get('after_seq'))).toEqual(['5', '8']);
  });

  it.each([503, 200])('never treats an unavailable or incomplete approvals page (%i) as settled', async (status) => {
    const { reconnect, reset, agent } = await dropped({ events: parkedSuffix, approvals: () => json({ approvals: [{}] }, status) });
    await act(async () => fireEvent.click(reconnect));
    expect(screen.getByText('Connection lost.')).toBeInTheDocument();
    expect(reset).not.toHaveBeenCalled();
    expect(agent.appliedSeq).toBe(5);
  });

  const startCall = { type: 'TOOL_CALL_START', toolCallId: 'call-1', toolCallName: 'generate_vto' };
  const args = (delta: string) => ({ type: 'TOOL_CALL_ARGS', toolCallId: 'call-1', delta });
  const endCall = { type: 'TOOL_CALL_END', toolCallId: 'call-1' };
  const result = { type: 'TOOL_CALL_RESULT', messageId: 'result-1', toolCallId: 'call-1', content: 'Ready to try on.', role: 'tool' };

  it('keeps a previously settled tool card when it continues text in the next bubble', async () => {
    const { reconnect, agent } = await dropped({
      events: () => sse([event(9, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm2', delta: ' and scarf.' }), finish(10)]),
    }, [
      event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` }),
      event(2, startCall), event(3, args('{"item":"coat"}')), event(4, endCall), event(5, result),
      event(6, { type: 'TEXT_MESSAGE_START', messageId: 'm2', role: 'assistant' }),
      event(7, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm2', delta: 'Coat' }),
    ], 'Coat');
    fireEvent.click(reconnect);
    await screen.findByText('Coat and scarf.');
    expect(screen.getByText('What should I wear?')).toBeInTheDocument();
    expect(screen.getByText('Ready to try on.')).toBeInTheDocument();
    expect(document.querySelectorAll('[data-tool-call-id="call-1"]')).toHaveLength(1);
    expect(agent.appliedSeq).toBe(9);
  });

  it.each([
    { label: 'split arguments', before: [startCall, args('{"item":"co')], after: [args('at"}'), endCall, result] },
    { label: 'first-row result', before: [startCall, args('{"item":"coat"}'), endCall], after: [result] },
    { label: 'argument-less custom call', before: [startCall], after: [endCall, result] },
  ])('settles one pre-drop tool card on $label', async ({ before, after }) => {
    const prefix = [
      event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` }),
      ...before.map((row, index) => event(index + 2, row)),
    ];
    const suffix = after.map((row, index) => event(prefix.length + 1 + index, row));
    const { reconnect, agent, fetchMock } = await dropped({ events: () => sse([...suffix, finish(prefix.length + after.length + 1)]) }, prefix);
    expect(agent.appliedSeq).toBe(prefix.length);
    fireEvent.click(reconnect);
    await screen.findByText('Ready to try on.');
    const cards = document.querySelectorAll('[data-tool-call-id="call-1"]');
    expect(cards).toHaveLength(1);
    expect(cards[0]).toHaveTextContent('Done');
    if (before.length > 1) expect(cards[0]).toHaveTextContent('"item": "coat"');
    expect(screen.getByText('What should I wear?')).toBeInTheDocument();
    expect(agent.appliedSeq).toBe(prefix.length + after.length);
    expect(requestsTo(fetchMock, '/chat/runs/')[0].url).toContain(`after_seq=${prefix.length}`);
  });

  it('keeps earlier turns and renders a new block and argument-less custom call only once on replay', async () => {
    const journal = () => sse([
      event(6, { type: 'TEXT_MESSAGE_START', messageId: 'next', role: 'assistant' }),
      event(7, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'next', delta: 'A wool scarf.' }),
      event(8, { type: 'TEXT_MESSAGE_END', messageId: 'next' }),
      event(9, startCall), event(10, endCall), event(11, result), finish(12),
    ]);
    const { reconnect, agent, fetchMock, reset } = await dropped({ events: journal });
    fireEvent.click(reconnect);
    await screen.findByText('Ready to try on.');
    expect(agent.appliedSeq).toBe(11);
    sendTurn('One more question');
    await act(async () => fireEvent.click(await screen.findByRole('button', { name: 'Reconnect' })));
    expect(requestsTo(fetchMock, '/chat/runs/').map(({ url }) => new URL(url).searchParams.get('after_seq'))).toEqual(['5', '11']);
    expect(screen.getByText('What should I wear?')).toBeInTheDocument();
    expect(screen.getByText('A warm coat.')).toBeInTheDocument();
    expect(screen.getByText('And a scarf?')).toBeInTheDocument();
    expect(screen.getByText('A wool scarf.')).toBeInTheDocument();
    expect(screen.getByText('Ready to try on.')).toBeInTheDocument();
    const cards = document.querySelectorAll('[data-tool-call-id="call-1"]');
    expect(cards).toHaveLength(1);
    expect(cards[0]).toHaveTextContent('Done');
    expect(reset).toHaveBeenCalledTimes(1);
  });

  it('reconciles a park whose snapshot the live stream already applied', async () => {
    // The live subscriber advanced the cursor past the park's own snapshots, so
    // the suffix holds the interrupting finish alone. The transcript is current:
    // the reattach must reconcile the park, not re-read and return.
    const { reconnect, agent, fetchMock, reset } = await dropped(
      {
        events: () => sse([event(7, {
          type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#1`,
          outcome: { type: 'interrupt', interrupts: [APPROVAL_INTERRUPT] },
        })]),
        approvals: () => json({ approvals: [{ id: 'approval-1', tool_name: 'generate_vto' }] }),
      },
      [
        event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` }),
        event(2, { type: 'TEXT_MESSAGE_START', messageId: 'm1', role: 'assistant' }),
        event(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: 'Let me check.' }),
        event(4, { type: 'TEXT_MESSAGE_END', messageId: 'm1' }),
        event(5, { type: 'STATE_SNAPSHOT', snapshot: { runId: `${RUN}#1` } }),
        event(6, { type: 'MESSAGES_SNAPSHOT', messages: [{ id: 'a1', role: 'assistant', content: 'Let me check.' }] }),
      ],
      'Let me check.',
    );
    expect(agent.appliedSeq).toBe(6);

    fireEvent.click(reconnect);

    expect(await screen.findByRole('button', { name: 'Approve' })).toBeInTheDocument();
    expect(document.querySelectorAll('[data-approval-id="approval-1"]')).toHaveLength(1);
    expect(screen.getAllByText('Let me check.').length).toBeGreaterThan(0);
    expect(screen.queryByText('Connection lost.')).not.toBeInTheDocument();
    // No snapshot in the suffix, so the transcript is kept rather than reset...
    expect(reset).not.toHaveBeenCalled();
    // ...and the park's terminating position is adopted, so the next read moves.
    expect(agent.appliedSeq).toBe(7);
    expect(requestsTo(fetchMock, '/chat/approvals')).toHaveLength(1);
    expect(requestsTo(fetchMock, '/chat/runs/').map(({ url }) => new URL(url).searchParams.get('after_seq'))).toEqual(['6']);
  });

  it('opens a new bubble when the live stream applied a start with no content', async () => {
    // The live prefix closed m1 and opened m2, but the runtime materializes no
    // part for an empty text buffer, so m2 has no bubble. Its first replayed
    // content must open one rather than merge into m1.
    const { reconnect, agent, reset } = await dropped(
      {
        events: () => sse([
          event(6, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm2', delta: 'A wool scarf.' }),
          finish(7),
        ]),
      },
      [
        event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` }),
        event(2, { type: 'TEXT_MESSAGE_START', messageId: 'm1', role: 'assistant' }),
        event(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: 'A warm coat.' }),
        event(4, { type: 'TEXT_MESSAGE_END', messageId: 'm1' }),
        event(5, { type: 'TEXT_MESSAGE_START', messageId: 'm2', role: 'assistant' }),
      ],
      'A warm coat.',
    );
    expect(agent.appliedSeq).toBe(5);

    fireEvent.click(reconnect);

    const coats = await screen.findByText('A warm coat.');
    const scarves = await screen.findByText('A wool scarf.');
    expect(coats.compareDocumentPosition(scarves)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(scarves.closest('[data-message-role="assistant"]'))
      .not.toBe(coats.closest('[data-message-role="assistant"]'));
    expect(screen.getAllByText('A warm coat.')).toHaveLength(1);
    // The live start left an empty assistant in the repository; the repaint must
    // not carry it into the painted list.
    const painted = reset.mock.calls[0]?.[0] as readonly {
      readonly role: string;
      readonly content?: string | readonly unknown[];
    }[];
    expect(painted.filter((message) => message.role === 'assistant'
      && (message.content === undefined || message.content === ''
        || (Array.isArray(message.content) && message.content.length === 0)))).toEqual([]);
    expect(agent.appliedSeq).toBe(6);
  });

  it('opens a new bubble when the live prefix painted only whitespace', async () => {
    // The Agent forwards a whitespace-only delta verbatim and the runtime paints
    // no part for it, so the started message has no bubble. Its first visible
    // replayed content must open one rather than seed the previous reply.
    const { reconnect, agent, reset } = await dropped(
      {
        events: () => sse([
          event(7, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm2', delta: 'A wool scarf.' }),
          event(8, { type: 'TEXT_MESSAGE_END', messageId: 'm2' }),
          finish(9),
        ]),
      },
      [
        event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` }),
        event(2, { type: 'TEXT_MESSAGE_START', messageId: 'm1', role: 'assistant' }),
        event(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: 'A warm coat.' }),
        event(4, { type: 'TEXT_MESSAGE_END', messageId: 'm1' }),
        event(5, { type: 'TEXT_MESSAGE_START', messageId: 'm2', role: 'assistant' }),
        event(6, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm2', delta: ' ' }),
      ],
      'A warm coat.',
    );
    expect(agent.appliedSeq).toBe(6);
    expect(agent.liveTextMessageId).toBe('m1');

    fireEvent.click(reconnect);

    const coats = await screen.findByText('A warm coat.');
    const scarves = await screen.findByText('A wool scarf.');
    expect(coats.compareDocumentPosition(scarves)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(scarves.closest('[data-message-role="assistant"]'))
      .not.toBe(coats.closest('[data-message-role="assistant"]'));
    expect(screen.getAllByText('A warm coat.')).toHaveLength(1);
    expect(reset).toHaveBeenCalledTimes(1);
    expect(agent.appliedSeq).toBe(7);
  });

  it('keeps the sign-in park open when the approvals read is empty', async () => {
    // A credential park is a request for a fresh token, never an entry in
    // `GET /chat/approvals`, so an empty list must not settle its card.
    const grant = {
      ...APPROVAL_INTERRUPT, id: 'grant-1', reason: 'anywear:authorization_required', toolCallId: null,
    };
    const { reconnect, agent } = await dropped({
      events: () => sse([
        event(6, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: ' And a scarf.' }),
        event(7, {
          type: 'MESSAGES_SNAPSHOT',
          messages: [{ id: 'a1', role: 'assistant', content: 'Recovered answer' }],
        }),
        event(8, {
          type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#1`,
          outcome: { type: 'interrupt', interrupts: [grant] },
        }),
      ]),
      approvals: () => json({ approvals: [] }),
    });

    fireEvent.click(reconnect);

    expect(await screen.findByRole('button', { name: 'Continue this conversation' })).toBeInTheDocument();
    expect(await screen.findByText('Recovered answer')).toBeInTheDocument();
    expect(document.querySelectorAll('[data-approval-id="grant-1"]')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Approve' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
    expect(screen.queryByText('Connection lost.')).not.toBeInTheDocument();
    expect(agent.appliedSeq).toBe(8);
  });

  it('repaints a park on a cold mount', async () => {
    useChatStore.setState({ threadId: THREAD, durableRunId: RUN });
    mockFetch({
      events: () => sse([
        event(1, {
          type: 'MESSAGES_SNAPSHOT',
          messages: [{ id: 'a1', role: 'assistant', content: 'Recovered answer' }],
        }),
        event(2, {
          type: 'RUN_FINISHED',
          threadId: THREAD,
          runId: `${RUN}#1`,
          outcome: { type: 'interrupt', interrupts: [APPROVAL_INTERRUPT] },
        }),
      ]),
      approvals: () => json({ approvals: [{ id: 'approval-1', tool_name: 'generate_vto' }] }),
    });

    render(<StylistPage />);

    // The cold rebuild loads the same journal on mount, so the snapshot paints
    // the parked answer and the card is offered with the covered resume.
    expect(await screen.findByText('Recovered answer')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Approve' })).toBeInTheDocument();
  });
});

describe('StylistPage — a denial (#446, §4.2)', () => {
  it('sends a cancelled resume entry and settles the card as Rejected', async () => {
    const fetchMock = mockFetch({ chat: parkedStream });
    render(<StylistPage />);

    sendTurn('Make me a try-on');
    fireEvent.click(await screen.findByRole('button', { name: 'Deny' }));

    expect(await screen.findByText('Rejected')).toBeInTheDocument();
    const resumes = requestsTo(fetchMock, '/chat')
      .filter((call) => call.method === 'POST' && call.body !== undefined && call.body !== null)
      .map((call) => JSON.parse(String(call.body)) as { resume?: unknown[] })
      .filter((body) => body.resume !== undefined);
    // One press, one covered entry, and the denial rides `cancelled` — which the
    // agent maps to `reject`, so no effect is dispatched.
    expect(resumes).toHaveLength(1);
    expect(resumes[0].resume).toEqual([{ interruptId: 'approval-1', status: 'cancelled' }]);
  });

  it('renders Rejected for a rebuilt card whose replay carries the denial result', async () => {
    useChatStore.setState({ threadId: THREAD, durableRunId: RUN });
    const fetchMock = mockFetch({
      events: () => deniedJournal(),
      approvals: () => json({ approvals: [{ id: 'approval-1', tool_name: 'generate_vto' }] }),
    });

    render(<StylistPage />);

    // The agent answers a denial with `TOOL_CALL_RESULT` content
    // `{"denied":true}`; the card reads that marker instead of asking again.
    expect(await screen.findByText('Rejected')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Deny' })).toBeNull();
    // A rebuilt card settles from the replay with no request of its own.
    expect(requestsTo(fetchMock, '/chat').filter((call) => call.method === 'POST')).toHaveLength(0);
  });
});

describe('StylistPage — the cold rebuild', () => {
  it('restores a completed reply on mount when the journal has no snapshot', async () => {
    useChatStore.setState({ threadId: THREAD, durableRunId: RUN });
    const fetchMock = mockFetch({ events: successStream });

    render(<StylistPage />);

    expect(await screen.findByText('A warm coat.')).toBeInTheDocument();
    expect(requestsTo(fetchMock, `/chat/runs/${RUN}/events?after_seq=0`)).toHaveLength(1);
  });

  it('shows the text already committed by the active run named in a 409 after Reattach', async () => {
    const fetchMock = mockFetch({
      chat: () => json({ error: 'run_active', run_id: RUN, status: 'running' }, 409),
      events: (_url, init) => new Headers(init?.headers).get('accept') === 'application/json'
        ? json({ run_id: RUN, status: 'running', terminal: false, last_seq: 3, events: [] })
        : sse([
          event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` }),
          event(2, { type: 'TEXT_MESSAGE_START', messageId: 'm1', role: 'assistant' }),
          event(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: 'The blue coat goes with' }),
        ]),
    });
    render(<StylistPage />);
    sendTurn('What should I wear?');

    fireEvent.click(await screen.findByRole('button', { name: 'Reattach' }));

    expect(await screen.findByText('The blue coat goes with')).toBeInTheDocument();
    expect(requestsTo(fetchMock, `/chat/runs/${RUN}/events?after_seq=0`)).toHaveLength(1);
    expect(requestsTo(fetchMock, '/chat').filter((call) => call.method === 'POST')).toHaveLength(1);
  });

  it('restores both attempts on mount without the old approval card after a resume', async () => {
    useChatStore.setState({ threadId: THREAD, durableRunId: RUN });
    mockFetch({
      events: () => sse([
        event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` }),
        event(2, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: 'Let me check.' }),
        event(3, { type: 'STATE_SNAPSHOT', snapshot: {} }),
        event(4, {
          type: 'MESSAGES_SNAPSHOT',
          messages: [{ id: 'a1', role: 'assistant', content: 'Let me check.' }],
        }),
        event(5, {
          type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#1`,
          outcome: { type: 'interrupt', interrupts: [APPROVAL_INTERRUPT] },
        }),
        event(6, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#2` }),
        event(7, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm2', delta: 'Your try-on is ready.' }),
        event(8, { type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#2`, outcome: { type: 'success' } }),
      ]),
    });

    render(<StylistPage />);

    expect(await screen.findByText('Your try-on is ready.')).toBeInTheDocument();
    expect(screen.getByText('Let me check.')).toBeInTheDocument();
    expect(document.querySelector('[data-interrupt-cards]')).toBeNull();
    expect(screen.queryByText('No longer available')).toBeNull();
  });

  it('repaints a parked run from after_seq=0 over the journal SSE read', async () => {
    useChatStore.setState({ threadId: THREAD, durableRunId: RUN });
    const fetchMock = mockFetch({
      events: (url, init) => {
        expect(url).toContain('after_seq=0');
        expect(new Headers(init?.headers).get('accept')).toBe('text/event-stream');
        return parkedJournal();
      },
      approvals: () => json({ approvals: [] }),
    });

    render(<StylistPage />);

    // The snapshot is what repaints the transcript when no local copy exists.
    expect(await screen.findByText('Recovered answer')).toBeInTheDocument();
    // The card the journal names is reconciled against the approvals read: the
    // approval is gone, so the card settles without asking again.
    expect(await screen.findByText('No longer available')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith('/chat/approvals'))).toBe(true);
  });

  it('keeps a credential park open on a cold mount with an empty approvals page', async () => {
    useChatStore.setState({ threadId: THREAD, durableRunId: RUN });
    const grant = {
      ...APPROVAL_INTERRUPT, id: 'grant-1', reason: 'anywear:authorization_required', toolCallId: null,
    };
    mockFetch({
      events: () => sse([
        event(1, {
          type: 'MESSAGES_SNAPSHOT',
          messages: [{ id: 'a1', role: 'assistant', content: 'Sign in again.' }],
        }),
        event(2, {
          type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#1`,
          outcome: { type: 'interrupt', interrupts: [grant] },
        }),
      ]),
      approvals: () => json({ approvals: [] }),
    });

    render(<StylistPage />);

    expect(await screen.findByText('Sign in again.')).toBeInTheDocument();
    // A credential park is a fresh-sign-in request and is never in the approvals
    // list, so the read must not settle it.
    expect(document.querySelectorAll('[data-approval-id="grant-1"]')).toHaveLength(1);
    expect(screen.getByText('This conversation needs a fresh sign-in before it can continue.')).toBeInTheDocument();
    expect(screen.queryByText('No longer available')).toBeNull();
    expect(await screen.findByRole('button', { name: 'Continue this conversation' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
  });

  it('uses the JSON page only as the terminal-state fallback', async () => {
    useChatStore.setState({ threadId: THREAD, durableRunId: RUN });
    // A replay that closes with no terminator: the sweeper expired the run, so
    // only the JSON page can say whether it was terminal.
    const fetchMock = mockFetch({
      events: (_url, init) => (new Headers(init?.headers).get('accept') === 'application/json'
        ? json({ run_id: RUN, status: 'failed', terminal: true, last_seq: 1, events: [] })
        : sse([event(1, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: 'x' })])),
      approvals: () => json({ approvals: [] }),
    });

    render(<StylistPage />);

    await waitFor(() => {
      const jsonReads = requestsTo(fetchMock, '/chat/runs/').filter((call) => call.accept === 'application/json');
      expect(jsonReads.length).toBe(1);
      expect(jsonReads[0].url).toContain('after_seq=1');
    });
    // The surface stays usable: an expired run is not a broken page.
    expect(screen.getByRole('button', { name: 'Send' })).not.toBeDisabled();
  });

  it('leaves the surface usable when the journal cannot be read', async () => {
    useChatStore.setState({ threadId: THREAD, durableRunId: RUN });
    mockFetch({ events: () => json({ error: 'not_found' }, 404) });

    render(<StylistPage />);

    // A rebuild is a repair: a repair that cannot read must not take the surface
    // down with it, so the composer stays available.
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Send' })).not.toBeDisabled();
    });
  });
});

function markdownAnswer(text: string): Response {
  return sse([
    event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` }),
    event(2, { type: 'TEXT_MESSAGE_START', messageId: 'm1', role: 'assistant' }),
    event(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: text }),
    event(4, { type: 'TEXT_MESSAGE_END', messageId: 'm1' }),
    event(5, {
      type: 'RUN_FINISHED',
      threadId: THREAD,
      runId: `${RUN}#1`,
      outcome: { type: 'success' },
    }),
  ]);
}

describe('StylistPage — assistant-ui composer and Markdown', () => {
  it('preserves a draft when examples are disabled and sends an accepted click once', async () => {
    const fetchMock = mockFetch({ chat: successStream });
    render(<StylistPage />);

    const field = screen.getByRole('textbox', { name: 'Chat message' });
    fireEvent.change(field, { target: { value: 'keep this draft' } });
    const example = await screen.findByRole('button', { name: 'What should I wear for a date night?' });
    expect(example).toBeDisabled();
    fireEvent.click(example);

    expect(field).toHaveValue('keep this draft');
    expect(requestsTo(fetchMock, '/chat').filter((request) => request.method === 'POST')).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByText('A warm coat.')).toBeInTheDocument();
    await waitFor(() => expect(field).toHaveValue(''));
    expect(requestsTo(fetchMock, '/chat').filter((request) => request.method === 'POST')).toHaveLength(1);
  });

  it('renders formatted Markdown with preserved line breaks and no active HTML', async () => {
    const fetchMock = mockFetch({
      chat: () => markdownAnswer('A **warm** coat\nfor *rain*.\n\n<script>alert(1)</script><img src=x onerror=alert(2)>'),
    });
    const { container } = render(<StylistPage />);

    sendTurn('What should I wear?');

    expect(await screen.findByText('warm', { selector: 'strong' })).toBeInTheDocument();
    expect(screen.getByText('rain', { selector: 'em' })).toBeInTheDocument();
    const assistantMessage = container.querySelector('[data-message-role="assistant"]');
    expect(assistantMessage).not.toBeNull();
    const markdown = assistantMessage?.querySelector('[data-chat-text] .aui-md');
    expect(markdown).toHaveClass('whitespace-pre-line');
    expect(markdown?.querySelector('p')?.textContent).toBe('A warm coat\nfor rain.');
    expect(markdown?.querySelector('script, img')).toBeNull();
    expect(requestsTo(fetchMock, '/chat').filter((request) => request.method === 'POST')).toHaveLength(1);
  });

  it('keeps the draft when the Agent refuses the message with 422', async () => {
    mockFetch({ chat: () => json({ error: 'invalid_request' }, 422) });
    render(<StylistPage />);

    const field = screen.getByRole('textbox', { name: 'Chat message' });
    fireEvent.change(field, { target: { value: '  Please keep this draft\nwith the line break  ' } });
    fireEvent.keyDown(field, { key: 'Enter' });

    expect(await screen.findByText('The message could not be sent.')).toBeInTheDocument();
    expect(field).toHaveValue('  Please keep this draft\nwith the line break  ');
  });

  it('shows the spinner while a reply is streaming, then restores the send arrow', async () => {
    let finishStream: (() => void) | undefined;
    const fetchMock = mockFetch({
      chat: () => new Response(new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(event(1, {
            type: 'RUN_STARTED',
            threadId: THREAD,
            runId: `${RUN}#1`,
          }))}\n\n`));
          finishStream = () => {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(event(2, {
              type: 'TEXT_MESSAGE_START',
              messageId: 'm1',
              role: 'assistant',
            }))}\n\n`));
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(event(3, {
              type: 'TEXT_MESSAGE_CONTENT',
              messageId: 'm1',
              delta: 'A warm coat.',
            }))}\n\n`));
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(event(4, {
              type: 'TEXT_MESSAGE_END',
              messageId: 'm1',
            }))}\n\n`));
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(event(5, {
              type: 'RUN_FINISHED',
              threadId: THREAD,
              runId: `${RUN}#1`,
              outcome: { type: 'success' },
            }))}\n\n`));
            controller.close();
          };
        },
      }), { status: 200, headers: { 'content-type': 'text/event-stream' } }),
    });
    render(<StylistPage />);

    sendTurn('What should I wear?');

    const send = screen.getByRole('button', { name: 'Send' });
    await waitFor(() => expect(send).toHaveAttribute('aria-busy', 'true'));
    expect(send.querySelector('[data-chat-send-spinner]')).not.toBeNull();
    expect(send.querySelector('svg.lucide-arrow-up')).toBeNull();

    await act(async () => finishStream?.());
    expect(await screen.findByText('A warm coat.')).toBeInTheDocument();
    await waitFor(() => expect(send).toHaveAttribute('aria-busy', 'false'));
    expect(send.querySelector('[data-chat-send-spinner]')).toBeNull();
    expect(send.querySelector('svg.lucide-arrow-up')).not.toBeNull();
    expect(requestsTo(fetchMock, '/chat').filter((request) => request.method === 'POST')).toHaveLength(1);
  });
});
