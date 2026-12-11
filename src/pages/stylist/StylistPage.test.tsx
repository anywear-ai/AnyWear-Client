// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { fetchAuthSession, signOut } from 'aws-amplify/auth';

import StylistPage from './StylistPage';
import { useChatStore } from '../../store/chatStore';
import { useAuthStore } from '../../store/authStore';
import { useClientVersionRefusalStore } from '../../store/clientVersionRefusalStore';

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

/** A stream the test feeds frame by frame, so a streaming state is observable. */
function controllableStream() {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const response = new Response(new ReadableStream({
    start(next) {
      controller = next;
    },
  }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  return {
    response,
    push: (value: string) => controller.enqueue(encoder.encode(value)),
    close: () => controller.close(),
  };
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
  approvals?: () => Response;
  decide?: (url: string) => Response;
}

function mockFetch(routes: Routes) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    if (method === 'POST' && url.endsWith('/chat')) {
      return routes.chat?.(JSON.parse(String(init?.body))) ?? sse(DONE);
    }
    if (method === 'POST' && url.includes('/chat/approvals/')) return routes.decide?.(url) ?? json(202, {});
    if (method === 'GET' && url.includes('/chat/runs/')) return routes.events?.(url, init) ?? sse(DONE);
    if (method === 'GET' && url.endsWith('/chat/approvals')) return routes.approvals?.() ?? json(200, { approvals: [] });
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
});

afterEach(cleanup);

describe('StylistPage', () => {
  it('renders the empty surface without sending anything', () => {
    const fetchMock = mockFetch({});

    render(<StylistPage />);

    expect(screen.getByRole('heading', { name: 'Stylist' })).toBeInTheDocument();
    expect(screen.getByText('Ask your AI stylist for an outfit...')).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Chat message' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends a turn with Enter, streams the reply, and unlocks the composer on [DONE]', async () => {
    const stream = controllableStream();
    mockFetch({ chat: () => stream.response });

    render(<StylistPage />);
    sendTurn('a rainy date');

    await act(async () => {
      await waitFor(() => expect(screen.getByText('a rainy date', { selector: 'p' })).toBeInTheDocument());
    });
    const send = screen.getByRole('button', { name: 'Send' });
    await waitFor(() => expect(send).toBeDisabled());

    await act(async () => {
      stream.push(frame(1, START));
      stream.push(HEARTBEAT);
      stream.push(frame(2, { type: 'reasoning-start', id: 'run-1:1' }));
      stream.push(frame(3, { type: 'reasoning-delta', id: 'run-1:1', delta: 'It is raining.' }));
      stream.push(frame(4, { type: 'reasoning-end', id: 'run-1:1' }));
      stream.push(frame(5, { type: 'text-start', id: 'run-1:0' }));
      stream.push(frame(6, { type: 'text-delta', id: 'run-1:0', delta: 'Wear the coat.' }));
      stream.push(frame(7, { type: 'text-end', id: 'run-1:0' }));
      stream.push(frame(8, { type: 'finish', finishReason: 'stop', messageMetadata: { status: 'succeeded' } }));
      stream.push(DONE);
      stream.close();
    });

    await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled());
    expect(screen.getByText('Wear the coat.')).toBeInTheDocument();
    // The reasoning is received and rendered, because the preference defaults to visible.
    expect(screen.getByText('It is raining.')).toBeInTheDocument();
    expect(screen.getByText('💭 Reasoning')).toBeInTheDocument();
    // The heartbeat frame never became visible content.
    expect(screen.queryByText(/data-heartbeat/)).toBeNull();

    const assistant = document.querySelector('[data-run-id]');
    expect(assistant).toHaveAttribute('data-run-id', 'run-1');
    const live = within(assistant as HTMLElement).getByRole('status');
    expect(live).toHaveTextContent('New reply: Wear the coat.');
  });

  it('shows the streaming cursor at the end of an open text part and removes it when the part ends', async () => {
    const stream = controllableStream();
    mockFetch({ chat: () => stream.response });

    render(<StylistPage />);
    sendTurn('a rainy date');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled());

    await act(async () => {
      stream.push(frame(1, START));
      stream.push(frame(2, { type: 'text-start', id: 'run-1:0' }));
      stream.push(frame(3, { type: 'text-delta', id: 'run-1:0', delta: 'Wear the' }));
    });
    await waitFor(() => expect(document.querySelector('[data-chat-cursor]')).not.toBeNull());
    expect(document.querySelector('[data-chat-cursor]')).toHaveAttribute('aria-hidden', 'true');

    await act(async () => {
      stream.push(frame(4, { type: 'text-end', id: 'run-1:0' }));
      stream.push(frame(5, { type: 'finish', finishReason: 'stop', messageMetadata: { status: 'succeeded' } }));
      stream.push(DONE);
      stream.close();
    });
    await waitFor(() => expect(document.querySelector('[data-chat-cursor]')).toBeNull());
  });

  it('shows the degraded marker and reloads the answer from zero', async () => {
    const fetchMock = mockFetch({
      chat: () => sse(
        frame(1, START),
        frame(2, { type: 'data-heartbeat', data: {}, transient: true }),
        frame(3, { type: 'data-heartbeat', data: {}, transient: true }),
        frame(4, { type: 'data-heartbeat', data: {}, transient: true }),
        frame(5, { type: 'text-start', id: 'run-1:0' }),
        frame(6, { type: 'text-delta', id: 'run-1:0', delta: 'partial' }),
        frame(7, { type: 'finish', finishReason: 'stop', messageMetadata: { status: 'succeeded' } }),
        DONE,
      ),
      events: () => sse(
        frame(1, START),
        frame(2, { type: 'text-start', id: 'run-1:0' }),
        frame(3, { type: 'text-delta', id: 'run-1:0', delta: 'rebuilt' }),
        frame(4, { type: 'finish', finishReason: 'stop', messageMetadata: { status: 'succeeded' } }),
        DONE,
      ),
    });

    render(<StylistPage />);
    sendTurn('hello');

    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Reload this answer' }).length).toBeGreaterThan(0));

    fireEvent.click(screen.getAllByRole('button', { name: 'Reload this answer' })[0]);
    await waitFor(() => expect(screen.getByText('rebuilt')).toBeInTheDocument());

    const reloadCall = fetchMock.mock.calls.find((call) => String(call[0]).includes('after_seq=0'));
    expect(reloadCall).toBeTruthy();
    expect((reloadCall?.[1] as RequestInit).headers as Headers).toBeTruthy();
    expect(((reloadCall?.[1] as RequestInit).headers as Headers).get('Accept')).toBe('text/event-stream');
  });

  const replyWith = (status: string) => mockFetch({
    chat: () => sse(
      frame(1, START),
      frame(2, { type: 'text-start', id: 'run-1:0' }),
      frame(3, { type: 'text-delta', id: 'run-1:0', delta: 'answer' }),
      frame(4, { type: 'finish', finishReason: 'stop', messageMetadata: { status } }),
      DONE,
    ),
  });

  it('presents a succeeded answer with no failure marker', async () => {
    replyWith('succeeded');
    render(<StylistPage />);
    sendTurn('one');

    await waitFor(() => expect(screen.getByText('answer')).toBeInTheDocument());
    expect(screen.queryByText(/This reply finished with tool errors/)).toBeNull();
    expect(screen.queryByText(/This reply failed/)).toBeNull();
  });

  it('presents a partial answer as done with tool errors', async () => {
    replyWith('succeeded_with_tool_errors');
    render(<StylistPage />);
    sendTurn('two');

    await waitFor(() => expect(screen.getByText(
      'This reply finished with tool errors. Some results may be missing.',
    )).toBeInTheDocument());
    expect(screen.queryByText(/This reply failed/)).toBeNull();
  });

  it('presents a failed run as a failure with a new-turn Retry', async () => {
    mockFetch({
      chat: () => sse(
        frame(1, START),
        frame(2, { type: 'error', errorText: 'the model fell over' }),
        frame(3, { type: 'finish', finishReason: 'stop', messageMetadata: { status: 'failed' } }),
        DONE,
      ),
    });
    render(<StylistPage />);
    sendTurn('three');

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('The reply failed.'));
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(screen.getByText('This reply failed: the model fell over')).toBeInTheDocument();
  });
  it('renders one card per tool call with success, failure and unknown states', async () => {
    mockFetch({
      chat: () => sse(
        frame(1, START),
        frame(2, { type: 'data-subagent', data: { specialist: 'stylist', namespace: 'stylist:0', state: 'started' } }),
        frame(3, { type: 'tool-input-start', toolCallId: 'call-ok', toolName: 'query_wardrobe' }),
        frame(4, { type: 'tool-input-available', toolCallId: 'call-ok', toolName: 'query_wardrobe', input: { color: 'red' } }),
        frame(5, { type: 'tool-output-available', toolCallId: 'call-ok', output: { items: 1 } }),
        frame(6, { type: 'tool-input-start', toolCallId: 'call-fail', toolName: 'get_weather' }),
        frame(7, { type: 'tool-output-error', toolCallId: 'call-fail', errorText: 'no weather' }),
        frame(8, { type: 'tool-input-start', toolCallId: 'call-unknown', toolName: 'generate_vto' }),
        frame(9, { type: 'tool-approval-request', approvalId: 'approval-1', toolCallId: 'call-unknown' }),
        frame(10, { type: 'tool-output-error', toolCallId: 'call-unknown', errorText: 'provider failed' }),
        frame(11, { type: 'finish', finishReason: 'stop', messageMetadata: { status: 'succeeded_with_tool_errors' } }),
        DONE,
      ),
    });

    render(<StylistPage />);
    sendTurn('a look');

    await waitFor(() => expect(screen.getByText('Result unknown — check before acting')).toBeInTheDocument());

    expect(document.querySelectorAll('[data-tool-call-id]')).toHaveLength(3);
    expect(screen.getByText('Done')).toBeInTheDocument();
    expect(screen.getByText('Failed: no weather')).toBeInTheDocument();
    expect(screen.getByText('generate_vto')).toBeInTheDocument();
    expect(screen.getByText(/"color": "red"/)).toBeInTheDocument();
    expect(document.querySelector('[data-subagent-namespace="stylist:0"]')).toBeInTheDocument();
  });

  it('asks for one decision, settles the card, and announces the change', async () => {
    const fetchMock = mockFetch({
      chat: () => sse(
        frame(1, START),
        frame(2, { type: 'tool-input-start', toolCallId: 'call-1', toolName: 'generate_vto' }),
        frame(3, { type: 'tool-input-available', toolCallId: 'call-1', toolName: 'generate_vto', input: { item: 'coat' } }),
        frame(4, { type: 'tool-approval-request', approvalId: 'approval-1', toolCallId: 'call-1' }),
        frame(5, { type: 'finish', finishReason: 'stop', messageMetadata: { status: 'waiting_approval' } }),
        DONE,
      ),
      decide: () => json(202, { status: 'accepted' }),
      events: () => sse(
        frame(1, START),
        frame(6, { type: 'tool-output-available', toolCallId: 'call-1', output: {} }),
        frame(7, { type: 'finish', finishReason: 'stop', messageMetadata: { status: 'succeeded' } }),
        DONE,
      ),
    });

    render(<StylistPage />);
    sendTurn('make it');

    await waitFor(() => expect(document.querySelector('[data-approval-id]')).toBeInTheDocument());
    expect(document.querySelectorAll('[data-approval-id]')).toHaveLength(1);

    const approve = screen.getByRole('button', { name: 'Approve' });
    const deny = screen.getByRole('button', { name: 'Deny' });
    for (const action of [approve, deny]) {
      expect(action).toHaveClass('h-11');
      expect(action.className).toContain('focus-visible:ring-2');
      expect(action.className).toContain('focus-visible:ring-indigo-600');
      action.focus();
      expect(action).toHaveFocus();
    }

    fireEvent.click(approve);

    await waitFor(() => expect(screen.getByText('Approved, waiting for the result')).toBeInTheDocument());
    const card = document.querySelector('[data-approval-id]') as HTMLElement;
    expect(within(card).getByRole('status')).toHaveTextContent(
      'Approval approved for generate_vto. Waiting for the result.',
    );
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Deny' })).toBeNull();

    const decisions = fetchMock.mock.calls.filter((call) => String(call[0]).includes('/chat/approvals/'));
    expect(decisions).toHaveLength(1);
  });

  it('sends one request while a decision is in flight and keeps both actions disabled', async () => {
    let resolveDecision!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      resolveDecision = resolve;
    });
    const fetchMock = mockFetch({
      chat: () => sse(
        frame(1, START),
        frame(2, { type: 'tool-input-start', toolCallId: 'call-1', toolName: 'generate_vto' }),
        frame(3, { type: 'tool-approval-request', approvalId: 'approval-1', toolCallId: 'call-1' }),
        frame(4, { type: 'finish', finishReason: 'stop', messageMetadata: { status: 'waiting_approval' } }),
        DONE,
      ),
      decide: () => pending as unknown as Response,
      events: (_url, init) => {
        if ((init?.headers as Headers).get('Accept') === 'application/json') {
          return json(200, { run_id: 'run-1', status: 'succeeded', terminal: true, last_seq: 6 });
        }
        return sse(
          frame(1, START),
          frame(5, { type: 'tool-output-available', toolCallId: 'call-1', output: {} }),
          frame(6, { type: 'finish', finishReason: 'stop', messageMetadata: { status: 'succeeded' } }),
          DONE,
        );
      },
    });

    render(<StylistPage />);
    sendTurn('make it');
    await waitFor(() => expect(document.querySelector('[data-approval-id]')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Deny' })).toBeDisabled());
    fireEvent.click(screen.getByRole('button', { name: 'Deny' }));

    expect(fetchMock.mock.calls.filter((call) => String(call[0]).includes('/chat/approvals/'))).toHaveLength(1);

    await act(async () => {
      resolveDecision(json(202, { status: 'accepted' }));
      await pending;
    });
  });

  it('states a refusal with no retry action', async () => {
    mockFetch({
      chat: () => json(400, {
        error: 'CLIENT_VERSION_UNSUPPORTED',
        minimum_client_version: 15,
        received_client_version: 13,
      }),
    });

    render(<StylistPage />);
    sendTurn('hello');

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(
      'This version of the app can no longer use the stylist.',
    ));
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(useClientVersionRefusalStore.getState().refusal).toMatchObject({
      minimumClientVersion: 15,
      receivedClientVersion: 13,
    });
  });

  it('states a run conflict and reattaches to the run it names', async () => {
    const fetchMock = mockFetch({
      chat: () => json(409, { error: 'run_active', run_id: 'run-2', status: 'running' }),
      events: () => sse(
        frame(1, { ...START, messageId: 'run-2', messageMetadata: { runId: 'run-2', conversationId: 'conv-1' } }),
        frame(2, { type: 'text-start', id: 'run-2:0' }),
        frame(3, { type: 'text-delta', id: 'run-2:0', delta: 'existing answer' }),
        frame(4, { type: 'finish', finishReason: 'stop', messageMetadata: { status: 'succeeded' } }),
        DONE,
      ),
    });

    render(<StylistPage />);
    sendTurn('hello');

    await waitFor(() => expect(screen.getByRole('button', { name: 'Reattach' })).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Reattach' }));

    await waitFor(() => expect(screen.getByText('existing answer')).toBeInTheDocument());
    const eventReads = fetchMock.mock.calls
      .map((call) => String(call[0]))
      .filter((url) => url.includes('/chat/runs/'));
    expect(eventReads).toEqual(['http://localhost:3000/chat/runs/run-2/events?after_seq=0']);
  });

  it('keeps the composer keyboard reachable and carries the shared focus ring', () => {
    mockFetch({});
    render(<StylistPage />);

    const composer = screen.getByRole('textbox', { name: 'Chat message' });
    composer.focus();
    expect(composer).toHaveFocus();
    expect(composer.className).toContain('focus-visible:ring-2');
    expect(composer.className).toContain('focus-visible:ring-indigo-600');

    const send = screen.getByRole('button', { name: 'Send' });
    expect(send).toHaveClass('h-11');
    expect(send.className).toContain('focus-visible:ring-2');
  });

  it('names the specialist waiting on a child-run approval card', async () => {
    mockFetch({
      chat: () => sse(
        frame(1, START),
        frame(2, { type: 'data-subagent', data: { specialist: 'wardrobe_scout', namespace: 'wardrobe_scout', state: 'started' } }),
        frame(3, { type: 'tool-input-start', toolCallId: 'call-child', toolName: 'query_wardrobe' }),
        frame(4, { type: 'tool-input-available', toolCallId: 'call-child', toolName: 'query_wardrobe', input: { query: 'rain coat' } }),
        frame(5, { type: 'tool-approval-request', approvalId: 'approval-child', toolCallId: 'call-child' }),
        frame(6, { type: 'finish', finishReason: 'stop', messageMetadata: { status: 'waiting_approval' } }),
        DONE,
      ),
    });

    render(<StylistPage />);
    sendTurn('what should I wear');

    await waitFor(() => expect(document.querySelector('[data-approval-id="approval-child"]')).toBeInTheDocument());
    const card = document.querySelector('[data-approval-id="approval-child"]') as HTMLElement;
    expect(card).toHaveTextContent('Waiting on wardrobe_scout.');
    // The attribution also reaches the tool part it belongs to.
    expect(document.querySelector('[data-tool-call-id="call-child"]')).toHaveTextContent('From wardrobe_scout.');
    expect(document.querySelector('[data-subagent-namespace="wardrobe_scout"]')).toHaveTextContent('wardrobe_scout');
  });

  it('parks the composer on an approval with the park statement and no request', async () => {
    const fetchMock = mockFetch({ chat: () => sse(...PARKED_APPROVAL, DONE) });

    render(<StylistPage />);
    sendTurn('make it');

    await waitFor(() => expect(document.querySelector('[data-approval-id]')).toBeInTheDocument());

    // Fails at the base revision: the page's own `busy` list leaves `Send`
    // enabled while the run machine refuses the send.
    const send = screen.getByRole('button', { name: 'Send' });
    expect(send).toBeDisabled();

    // Fails at the base revision too: the approval park stated nothing.
    const parkBanner = screen.getAllByRole('status')
      .find((region) => region.textContent?.includes('A tool call in this reply needs your approval'));
    expect(parkBanner).toHaveTextContent(
      'A tool call in this reply needs your approval; press Approve or Deny on the card to continue.',
    );

    // Regression guards: these pass at both revisions, because the transcript's
    // predicate is the base `busy` unchanged. They guard it against the widened
    // composer answer leaking into the transcript; they are not the proof.
    expect(document.querySelector('.animate-bounce')).toBeNull();
    const assistant = document.querySelector('[data-run-id]') as HTMLElement;
    for (const liveRegion of within(assistant).getAllByRole('status')) {
      expect(liveRegion).not.toHaveTextContent('The stylist is replying.');
    }

    // A press at the park starts no turn: no request, and the draft stays.
    const callsAtPark = fetchMock.mock.calls.length;
    const composer = screen.getByRole('textbox', { name: 'Chat message' });
    fireEvent.change(composer, { target: { value: 'draft reply' } });
    fireEvent.keyDown(composer, { key: 'Enter' });
    await act(async () => {
      await Promise.resolve();
    });

    expect(fetchMock.mock.calls.length).toBe(callsAtPark);
    const chatPosts = fetchMock.mock.calls.filter(([input, init]) => (
      (init as RequestInit | undefined)?.method === 'POST' && String(input).endsWith('/chat')
    ));
    expect(chatPosts).toHaveLength(1);
    expect(composer).toHaveValue('draft reply');
  });

  it('wakes a parked grant by re-posting the same id and conversation', async () => {
    const bodies: Array<{ id: string; conversationId: string }> = [];
    const fetchMock = mockFetch({
      chat: (body) => {
        bodies.push(body);
        if (bodies.length === 1) {
          return sse(
            frame(1, { ...START, messageMetadata: { runId: 'run-1', conversationId: 'conv-1', attempt: 0, status: 'awaiting_grant' } }),
            frame(2, { type: 'data-grant-required', data: { reason: 'authorization_required', tool: 'generate_vto' } }),
            frame(3, { type: 'finish', finishReason: 'stop', messageMetadata: { status: 'awaiting_grant' } }),
            DONE,
          );
        }
        return sse(
          frame(1, START),
          frame(4, { type: 'text-delta', id: 'run-1:0', delta: 'resumed answer' }),
          frame(5, { type: 'finish', finishReason: 'stop', messageMetadata: { status: 'succeeded' } }),
          DONE,
        );
      },
    });

    render(<StylistPage />);
    sendTurn('try that on');

    await waitFor(() => expect(screen.getByRole('button', { name: 'Continue this conversation' })).toBeInTheDocument());
    expect(screen.getByText('This conversation is waiting for you to sign in again.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send' })).toBeDisabled();
    expect(bodies).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'Continue this conversation' }));

    await waitFor(() => expect(screen.getByText('resumed answer')).toBeInTheDocument());
    // One wake request, carrying the parked identity, and no events read.
    expect(bodies).toHaveLength(2);
    expect(bodies[1].id).toBe(bodies[0].id);
    expect(bodies[1].conversationId).toBe(bodies[0].conversationId);
    const eventReads = fetchMock.mock.calls
      .map((call) => String(call[0]))
      .filter((url) => url.includes('/chat/runs/'));
    expect(eventReads).toEqual([]);
  });

  it('states a 503 as retryable, creates no answer, and resends once', async () => {
    let reads = 0;
    const fetchMock = mockFetch({
      chat: () => {
        reads += 1;
        return reads === 1
          ? json(503, { error: 'model_not_configured' })
          : sse(
            frame(1, START),
            frame(2, { type: 'text-delta', id: 'run-1:0', delta: 'here is your outfit' }),
            frame(3, { type: 'finish', finishReason: 'stop', messageMetadata: { status: 'succeeded' } }),
            DONE,
          );
      },
    });

    render(<StylistPage />);
    sendTurn('hello');

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('The stylist is not available right now.'));
    expect(screen.queryByRole('article')).toBeNull();
    const retry = screen.getByRole('button', { name: 'Retry' });

    fireEvent.click(retry);
    await waitFor(() => expect(screen.getByText('here is your outfit')).toBeInTheDocument());

    const posts = fetchMock.mock.calls.filter((call) => (call[1] as RequestInit | undefined)?.method === 'POST');
    expect(posts).toHaveLength(2);
  });

  it('a rebuilt surface does not re-offer a decided approval', async () => {
    // A reload keeps the run pointer and the replay carries the request and the
    // tool's own result, so the fold can settle the card without any memory of
    // the decision.
    useChatStore.setState({
      runId: 'run-1',
      requestId: 'request-1',
      conversationId: 'conv-1',
      lastAppliedSeq: 0,
      pendingApprovalIds: [],
    });
    const fetchMock = mockFetch({
      events: () => sse(
        ...PARKED_APPROVAL,
        frame(6, { type: 'tool-output-available', toolCallId: 'call-1', output: { image: 'vto.png' } }),
        frame(7, { type: 'finish', finishReason: 'stop', messageMetadata: { status: 'succeeded' } }),
        DONE,
      ),
    });

    render(<StylistPage />);

    await waitFor(() => expect(document.querySelector('[data-approval-id]')).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Deny' })).toBeNull();
    expect(screen.getByText('No longer available')).toBeInTheDocument();
    expect(fetchMock.mock.calls.filter((call) => String(call[0]).includes('/chat/approvals/'))).toHaveLength(0);
  });

  it('a reload after a decision keeps the card settled', async () => {
    const fetchMock = mockFetch({
      chat: () => sse(...PARKED_APPROVAL, DONE),
      decide: () => json(202, { status: 'accepted' }),
      // Both the post-decision tail and the reload's cold replay read this route.
      events: () => sse(...PARKED_APPROVAL, DONE),
    });

    const first = render(<StylistPage />);
    sendTurn('make it');

    await waitFor(() => expect(document.querySelector('[data-approval-id]')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(screen.getByText('Approved, waiting for the result')).toBeInTheDocument());

    first.unmount();
    render(<StylistPage />);

    await waitFor(() => expect(document.querySelector('[data-approval-id]')).toBeInTheDocument());
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Deny' })).toBeNull();
    expect(screen.getByText('Approved, waiting for the result')).toBeInTheDocument();

    // The record is written by the decision itself — nothing is hand-seeded — and
    // it is what the remount rendered.
    expect(useChatStore.getState().decidedApprovals).toEqual({ 'approval-1': 'approved' });
    expect(fetchMock.mock.calls.filter((call) => String(call[0]).includes('/chat/approvals/'))).toHaveLength(1);
  });

  it('a genuinely pending approval is still actionable after a reload', async () => {
    useChatStore.setState({
      runId: 'run-1',
      requestId: 'request-1',
      conversationId: 'conv-1',
      lastAppliedSeq: 0,
      pendingApprovalIds: [],
    });
    let decisions = 0;
    const fetchMock = mockFetch({
      events: () => sse(...PARKED_APPROVAL, DONE),
      decide: () => {
        decisions += 1;
        return json(202, { status: 'accepted' });
      },
    });

    render(<StylistPage />);

    await waitFor(() => expect(document.querySelector('[data-approval-id]')).toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Approve' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Deny' })).toBeEnabled();

    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    await waitFor(() => expect(screen.getByText('Approved, waiting for the result')).toBeInTheDocument());

    expect(decisions).toBe(1);
    expect(fetchMock.mock.calls.filter((call) => String(call[0]).includes('/chat/approvals/'))).toHaveLength(1);
  });

  it('a rebuilt card with no stored outcome and no tool result is offered once more', async () => {
    useChatStore.setState({
      runId: 'run-1',
      requestId: 'request-1',
      conversationId: 'conv-1',
      lastAppliedSeq: 0,
      pendingApprovalIds: [],
    });
    let decisions = 0;
    const fetchMock = mockFetch({
      events: (url, init) => {
        if ((init?.headers as Headers).get('Accept') === 'application/json') {
          return json(200, {
            run_id: 'run-1',
            status: 'running',
            terminal: false,
            last_seq: 8,
          });
        }
        if (String(url).includes('after_seq=0')) {
          // The reload's cold replay: the request only, no decision and no output.
          return sse(...PARKED_APPROVAL, DONE);
        }
        expect(String(url)).toContain('/chat/runs/run-1/events?after_seq=5');
        return sse(
          frame(6, { type: 'tool-output-available', toolCallId: 'call-1', output: { image: 'vto.png' } }),
          frame(7, { type: 'text-start', id: 'run-1:1' }),
          frame(8, { type: 'text-delta', id: 'run-1:1', delta: 'Here is the look you approved.' }),
          frame(9, { type: 'text-end', id: 'run-1:1' }),
          frame(10, { type: 'finish', finishReason: 'stop', messageMetadata: { status: 'succeeded' } }),
          DONE,
        );
      },
      decide: () => {
        decisions += 1;
        return json(409, { error: 'approval_already_decided' });
      },
    });

    render(<StylistPage />);

    await waitFor(() => expect(document.querySelector('[data-approval-id]')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));

    // One press, one request; the decision the server already held still reaches
    // the settled card and the reply it released, and the composer comes back.
    await waitFor(() => expect(screen.getByText('Here is the look you approved.')).toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send' })).toBeEnabled());
    expect(decisions).toBe(1);
    expect(fetchMock.mock.calls.filter((call) => String(call[0]).includes('/chat/approvals/'))).toHaveLength(1);
    expect(screen.getByText('No longer available')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(screen.queryByText('Reading the reply for this run.')).toBeNull();
  });
});
