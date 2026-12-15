// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { fetchAuthSession, signOut } from 'aws-amplify/auth';

vi.mock('aws-amplify/auth', () => ({ fetchAuthSession: vi.fn(), signOut: vi.fn() }));

import StylistPage from './StylistPage';
import { useChatStore } from '../../store/chatStore';
import { useAuthStore } from '../../store/authStore';

const THREAD = '11111111-1111-4111-8111-111111111111';
const RUN = '22222222-2222-4222-8222-222222222222';
const encoder = new TextEncoder();

function event(seq: number, body: Record<string, unknown>): Record<string, unknown> {
  return { ...body, metadata: { anywear: { seq } } };
}

function sse(events: readonly Record<string, unknown>[]): Response {
  return new Response(new ReadableStream({
    start(controller) {
      for (const payload of events) controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
      controller.close();
    },
  }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

interface Gate {
  readonly id: string;
  readonly toolCallId: string;
  readonly message: string;
}

function gate(index = 1): Gate {
  return {
    id: `approval-${index}`,
    toolCallId: `call-${index}`,
    message: `approval required for start_vto`,
  };
}

/** The official AG-UI tool-approval interrupt (Path A, S1 seam-safe schema). */
function wireGate(g: Gate): Record<string, unknown> {
  return {
    id: g.id,
    reason: 'tool_call',
    message: g.message,
    toolCallId: g.toolCallId,
    expiresAt: '2030-01-01T00:00:00.000Z',
    responseSchema: {
      type: 'object',
      properties: { approved: { type: 'boolean' }, reason: { type: 'string' } },
      required: ['approved'],
    },
  };
}

function parkStream(gates: readonly Gate[] = [gate()]): Response {
  const events: Record<string, unknown>[] = [
    event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` }),
    event(2, { type: 'TEXT_MESSAGE_START', messageId: 'm1', role: 'assistant' }),
    event(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: 'Let me check.' }),
    event(4, { type: 'TEXT_MESSAGE_END', messageId: 'm1' }),
  ];
  let seq = 5;
  for (const g of gates) {
    events.push(
      event(seq++, { type: 'TOOL_CALL_START', toolCallId: g.toolCallId, toolCallName: 'start_vto' }),
      event(seq++, { type: 'TOOL_CALL_ARGS', toolCallId: g.toolCallId, delta: '{"item":"coat"}' }),
      event(seq++, { type: 'TOOL_CALL_END', toolCallId: g.toolCallId }),
    );
  }
  events.push(event(seq, {
    type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#1`,
    outcome: { type: 'interrupt', interrupts: gates.map(wireGate) },
  }));
  return sse(events);
}

function successStream(startSeq = 1, text = 'A warm coat.'): Response {
  return sse([
    event(startSeq, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#2` }),
    event(startSeq + 1, { type: 'TEXT_MESSAGE_START', messageId: 'm2', role: 'assistant' }),
    event(startSeq + 2, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm2', delta: text }),
    event(startSeq + 3, { type: 'TEXT_MESSAGE_END', messageId: 'm2' }),
    event(startSeq + 4, { type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#2`, outcome: { type: 'success' } }),
  ]);
}

/** A reply that streams an AG-UI reasoning message before its text. */
function reasoningStream(): Response {
  return sse([
    event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#3` }),
    event(2, { type: 'REASONING_START', messageId: 'reason-1' }),
    event(3, { type: 'REASONING_MESSAGE_START', messageId: 'reason-1', role: 'reasoning' }),
    event(4, { type: 'REASONING_MESSAGE_CONTENT', messageId: 'reason-1', delta: 'Checking the weather first.' }),
    event(5, { type: 'REASONING_MESSAGE_END', messageId: 'reason-1' }),
    event(6, { type: 'REASONING_END', messageId: 'reason-1' }),
    event(7, { type: 'TEXT_MESSAGE_START', messageId: 'm-answer', role: 'assistant' }),
    event(8, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm-answer', delta: 'Wear a warm coat.' }),
    event(9, { type: 'TEXT_MESSAGE_END', messageId: 'm-answer' }),
    event(10, {
      type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#3`, outcome: { type: 'success' },
    }),
  ]);
}

const GRANT = {
  id: 'grant-1',
  reason: 'anywear:authorization_required',
  message: 'sign in again',
  expiresAt: '2030-01-01T00:00:00.000Z',
};

function parkedJournal(
  gates: readonly Gate[] = [gate()],
  interrupts: readonly Record<string, unknown>[] = gates.map(wireGate),
  startSeq = 1,
): Response {
  return sse([
    event(startSeq, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` }),
    event(startSeq + 1, {
      type: 'MESSAGES_SNAPSHOT',
      messages: [
        { id: 'u1', role: 'user', content: 'Try that coat on.' },
        {
          id: 'a1', role: 'assistant', content: 'Let me check.',
          toolCalls: gates.map((g) => ({
            id: g.toolCallId, type: 'function', function: { name: 'start_vto', arguments: '{"item":"coat"}' },
          })),
        },
      ],
    }),
    event(startSeq + 2, {
      type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#1`,
      outcome: { type: 'interrupt', interrupts },
    }),
  ]);
}

/** A settled journal snapshot that carries an AG-UI reasoning message. */
function reasoningJournal(): Response {
  return sse([
    event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` }),
    event(2, {
      type: 'MESSAGES_SNAPSHOT',
      messages: [
        { id: 'u1', role: 'user', content: 'What should I wear?' },
        { id: 'r1', role: 'reasoning', content: 'Checking the weather first.' },
        { id: 'a1', role: 'assistant', content: 'Wear a warm coat.' },
      ],
    }),
    // A parked snapshot owns the full local history (including its reasoning
    // message); the non-parked fold only reconstructs text/tool rows.
    event(3, { type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#1`, outcome: { type: 'interrupt', interrupts: [] } }),
  ]);
}

function approval(id = 'approval-1') {
  return { id, run_id: RUN, tool_name: 'start_vto', args_hash: 'hash', expires_at: '2030-01-01T00:00:00.000Z' };
}

interface ColdRoutes {
  readonly journal?: () => Response;
  readonly status?: string;
  readonly terminal?: boolean;
  readonly approvals?: unknown[];
}

/** Answers the three cold-rebuild reads; anything else is unexpected. */
function coldFetch(routes: ColdRoutes = {}) {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const accept = new Headers(init?.headers).get('accept') ?? '';
    if (url.includes('/chat/runs/')) {
      if (accept.includes('text/event-stream')) return routes.journal?.() ?? parkedJournal();
      return json({
        run_id: RUN,
        status: routes.status ?? 'waiting_approval',
        terminal: routes.terminal ?? false,
        last_seq: 3,
        events: [],
      });
    }
    if (url.endsWith('/chat/approvals')) return json({ approvals: routes.approvals ?? [approval()] });
    throw new Error(`unexpected request: ${url}`);
  });
}

function seedRun() {
  useChatStore.setState({ thinkingVisible: true, threadId: THREAD, durableRunId: RUN, turnId: 'turn-1' });
}

async function sendTurn(text: string) {
  const composer = await screen.findByRole('textbox', { name: 'Message input' });
  fireEvent.change(composer, { target: { value: text } });
  fireEvent.keyDown(composer, { key: 'Enter' });
  return composer;
}

beforeEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
  useChatStore.setState({ thinkingVisible: true, threadId: null, durableRunId: null, turnId: null });
  useAuthStore.setState({ isAuthenticated: true, isSigningOut: false, logoutError: null });
  vi.mocked(fetchAuthSession).mockResolvedValue({
    tokens: { accessToken: { toString: () => 'access-token' } },
  } as never);
  vi.mocked(signOut).mockResolvedValue(undefined);
});
afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

describe('StylistPage — the official Thread', () => {
  it('mounts the official welcome, three suggestions and the composer with no autofocus', async () => {
    render(<StylistPage />);

    const composer = await screen.findByRole('textbox', { name: 'Message input' });
    expect(screen.getByText('How can I help you today?')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /What should I wear for a date night/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Find me a casual weekend outfit/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /I need something warm for a rainy day/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send message' })).toBeInTheDocument();
    expect(composer).not.toHaveFocus();
  });

  it('sends with the official composer and renders the streamed reply through official message slots', async () => {
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => (
      init?.method === 'POST' ? successStream() : sse([])
    ));
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistPage />);
    await sendTurn('What should I wear?');

    expect(await screen.findByText('A warm coat.')).toBeInTheDocument();
    expect(screen.getByText('What should I wear?')).toBeInTheDocument();
    expect(document.querySelector('[data-slot="aui_user-message-root"][data-role="user"]')).not.toBeNull();
    expect(document.querySelector('[data-slot="aui_assistant-message-root"][data-role="assistant"]')).not.toBeNull();

    const post = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST')!;
    const body = JSON.parse(String(post[1]?.body));
    expect(body.forwardedProps.turnId).toBeTruthy();
    // The app-owned chat store now knows the durable run named by RUN_STARTED.
    expect(useChatStore.getState().durableRunId).toBe(RUN);
  });

  it('renders the official Reasoning component for reasoning parts when showThinking is true', async () => {
    useChatStore.setState({ thinkingVisible: true });
    vi.stubGlobal('fetch', vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => (
      init?.method === 'POST' ? reasoningStream() : sse([])
    )));

    render(<StylistPage />);
    await sendTurn('What should I wear?');

    expect(await screen.findByText('Wear a warm coat.')).toBeInTheDocument();
    const root = document.querySelector('[data-slot="aui_assistant-message-root"][data-role="assistant"] [data-slot="reasoning-root"]');
    expect(root).not.toBeNull();
    expect(root).toHaveTextContent('Reasoning');
    const trigger = root?.querySelector<HTMLElement>('[data-slot="reasoning-trigger"]');
    expect(trigger).not.toBeNull();
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    // The official Reasoning disclosure is collapsed by default; opening it
    // reveals the reasoning text owned by the official ReasoningContent.
    fireEvent.click(trigger!);
    expect(await screen.findByText('Checking the weather first.')).toBeInTheDocument();
    expect(root?.querySelector('[data-slot="reasoning-content"]')).toHaveTextContent('Checking the weather first.');
  });

  it('hides reasoning when showThinking is false while keeping the final reply', async () => {
    useChatStore.setState({ thinkingVisible: false });
    vi.stubGlobal('fetch', vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => (
      init?.method === 'POST' ? reasoningStream() : sse([])
    )));

    render(<StylistPage />);
    await sendTurn('What should I wear?');

    expect(await screen.findByText('Wear a warm coat.')).toBeInTheDocument();
    expect(document.querySelector('[data-slot="reasoning-root"]')).toBeNull();
    expect(document.querySelector('[data-slot="reasoning-trigger"]')).toBeNull();
    expect(screen.queryByText('Checking the weather first.')).toBeNull();
    expect(screen.queryByText('Reasoning')).toBeNull();
  });

  it('sends the official {approved:true} resume and reuses the turnId (Path A)', async () => {
    let posts = 0;
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST') {
        posts += 1;
        return posts === 1 ? parkStream() : successStream(20, 'Done.');
      }
      throw new Error('unexpected GET');
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistPage />);
    await sendTurn('Try that coat on.');

    const allow = await screen.findByRole('button', { name: 'Allow' });
    expect(screen.getByRole('button', { name: 'Deny' })).toBeInTheDocument();
    expect(screen.getByText('approval required for start_vto')).toBeInTheDocument();
    expect(document.querySelector('[data-approval-id]')).toBeNull();
    expect(screen.queryByText(/Approved, waiting for the result/)).toBeNull();

    fireEvent.click(allow);
    await waitFor(() => expect(posts).toBe(2));
    const bodies = fetchMock.mock.calls
      .filter(([, init]) => init?.method === 'POST')
      .map(([, init]) => JSON.parse(String(init?.body)));
    expect(bodies[1].resume).toEqual([
      { interruptId: 'approval-1', status: 'resolved', payload: { approved: true } },
    ]);
    expect(bodies[1].forwardedProps.turnId).toBe(bodies[0].forwardedProps.turnId);
    expect(await screen.findByText('Done.')).toBeInTheDocument();
  });

  it('sends the official {approved:false} resolved resume for a denial (never cancelled)', async () => {
    let posts = 0;
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST') {
        posts += 1;
        return posts === 1 ? parkStream() : successStream(20, 'Understood.');
      }
      throw new Error('unexpected GET');
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistPage />);
    await sendTurn('Try that coat on.');

    fireEvent.click(await screen.findByRole('button', { name: 'Deny' }));
    await waitFor(() => expect(posts).toBe(2));
    const body = JSON.parse(String(fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')[1][1]?.body));
    expect(body.resume).toEqual([
      { interruptId: 'approval-1', status: 'resolved', payload: { approved: false } },
    ]);
    expect(body.resume[0].status).not.toBe('cancelled');
  });

  it('waits for every gate in the batch before submitting one covered resume', async () => {
    let posts = 0;
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST') {
        posts += 1;
        return posts === 1 ? parkStream([gate(1), gate(2)]) : successStream(20, 'Both done.');
      }
      throw new Error('unexpected GET');
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistPage />);
    await sendTurn('Try that on.');

    const allows = await screen.findAllByRole('button', { name: 'Allow' });
    expect(allows).toHaveLength(2);
    fireEvent.click(allows[0]);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(posts).toBe(1);

    fireEvent.click(allows[1]);
    await waitFor(() => expect(posts).toBe(2));
    const body = JSON.parse(String(fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')[1][1]?.body));
    expect(body.resume).toEqual([
      { interruptId: 'approval-1', status: 'resolved', payload: { approved: true } },
      { interruptId: 'approval-2', status: 'resolved', payload: { approved: true } },
    ]);
  });
});

describe('StylistPage — authoritative cold rebuild (D22)', () => {
  it('renders the official Reasoning component for a cold journal when showThinking is true', async () => {
    seedRun();
    useChatStore.setState({ thinkingVisible: true });
    vi.stubGlobal('fetch', coldFetch({
      journal: reasoningJournal, status: 'waiting_approval', terminal: false, approvals: [],
    }));

    render(<StylistPage />);

    expect(await screen.findByText('Wear a warm coat.')).toBeInTheDocument();
    const root = document.querySelector('[data-slot="aui_assistant-message-root"][data-role="assistant"] [data-slot="reasoning-root"]');
    expect(root).not.toBeNull();
    expect(root).toHaveTextContent('Reasoning');
    fireEvent.click(root!.querySelector<HTMLElement>('[data-slot="reasoning-trigger"]')!);
    expect(await screen.findByText('Checking the weather first.')).toBeInTheDocument();
  });

  it('hides cold-journal reasoning when showThinking is false', async () => {
    seedRun();
    useChatStore.setState({ thinkingVisible: false });
    vi.stubGlobal('fetch', coldFetch({
      journal: reasoningJournal, status: 'waiting_approval', terminal: false, approvals: [],
    }));

    render(<StylistPage />);

    expect(await screen.findByText('Wear a warm coat.')).toBeInTheDocument();
    expect(document.querySelector('[data-slot="reasoning-root"]')).toBeNull();
    expect(screen.queryByText('Checking the weather first.')).toBeNull();
    expect(screen.queryByText('Reasoning')).toBeNull();
  });

  it('attaches Client-side interrupt metadata for a pending gate and renders the official ToolFallback', async () => {
    seedRun();
    const fetchMock = coldFetch();
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistPage />);

    expect(await screen.findByRole('button', { name: 'Allow' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Deny' })).toBeInTheDocument();
    expect(screen.getByText('approval required for start_vto')).toBeInTheDocument();
    // The three authoritative reads: SSE replay, pending approvals, run status.
    const urls = fetchMock.mock.calls.map(([input]) => String(input));
    expect(urls.filter((url) => url.includes('text/event-stream'))).toHaveLength(0);
    const calls = fetchMock.mock.calls.map(([input, init]) => ({
      url: String(input),
      accept: new Headers(init?.headers).get('accept'),
    }));
    expect(calls.some((c) => c.url.includes('/chat/runs/') && c.accept === 'text/event-stream')).toBe(true);
    expect(calls.some((c) => c.url.endsWith('/chat/approvals'))).toBe(true);
    expect(calls.some((c) => c.url.includes('/chat/runs/') && c.accept === 'application/json')).toBe(true);
  });

  it('does not show a gate when the pending-only approvals read no longer lists it', async () => {
    seedRun();
    vi.stubGlobal('fetch', coldFetch({ approvals: [] }));

    render(<StylistPage />);

    expect(await screen.findByText('Let me check.')).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Deny' })).toBeNull();
  });

  it('does not show a gate when the authoritative run status is not waiting_approval', async () => {
    seedRun();
    vi.stubGlobal('fetch', coldFetch({ status: 'succeeded', terminal: true }));

    render(<StylistPage />);

    expect(await screen.findByText('Let me check.')).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull();
  });

  it('keeps the official history intact when the authoritative read fails', async () => {
    seedRun();
    vi.stubGlobal('fetch', vi.fn(async () => json({ error: 'unavailable' }, 500)));

    render(<StylistPage />);

    expect(await screen.findByRole('textbox', { name: 'Message input' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('StylistPage — credential park (Path A keeps the app banner)', () => {
  it('shows the Continue banner with no approval controls and submits an empty-object resume', async () => {
    seedRun();
    let posts = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST') {
        posts += 1;
        return successStream(20, 'Welcome back.');
      }
      const url = String(input);
      if (url.includes('/chat/runs/')) {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) {
          return parkedJournal([], [GRANT]);
        }
        return json({ run_id: RUN, status: 'awaiting_grant', terminal: false, last_seq: 3, events: [] });
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistPage />);
    const button = await screen.findByRole('button', { name: 'Continue this conversation' });
    expect(screen.getByText('This conversation is waiting for you to sign in again.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Deny' })).toBeNull();
    expect(screen.queryByText(/on the card/)).toBeNull();

    fireEvent.click(button);
    await waitFor(() => expect(posts).toBe(1));
    const body = JSON.parse(String(fetchMock.mock.calls.find(([, init]) => init?.method === 'POST')![1]?.body));
    expect(body.resume).toEqual([{ interruptId: 'grant-1', status: 'resolved', payload: {} }]);
    expect(await screen.findByText('Welcome back.')).toBeInTheDocument();
  });

  it('does not attach or submit an expired credential grant', async () => {
    seedRun();
    const expiredGrant = { ...GRANT, expiresAt: '2000-01-01T00:00:00.000Z' };
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST') throw new Error('an expired grant must not be submitted');
      const url = String(input);
      if (url.includes('/chat/runs/')) {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) {
          return parkedJournal([], [expiredGrant]);
        }
        return json({ run_id: RUN, status: 'awaiting_grant', terminal: false, last_seq: 3, events: [] });
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistPage />);
    expect(await screen.findByText('Let me check.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Continue this conversation' })).toBeNull();
    expect(screen.queryByText('This conversation is waiting for you to sign in again.')).toBeNull();
    expect(screen.getByRole('textbox', { name: 'Message input' })).not.toBeDisabled();
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(0);
  });
});

describe('StylistPage — authoritative reset after failures', () => {
  it('re-reads the journal, run status and pending approvals after an approval resume failure and repaints the gate', async () => {
    let posts = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST') {
        posts += 1;
        if (posts === 1) return parkStream();
        return json({ error: 'temporary_failure' }, 500);
      }
      const url = String(input);
      if (url.includes('/chat/runs/')) {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) return parkedJournal([gate()], undefined, 20);
        return json({ run_id: RUN, status: 'waiting_approval', terminal: false, last_seq: 22, events: [] });
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [approval()] });
      throw new Error(`unexpected ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistPage />);
    await sendTurn('Try that coat on.');
    fireEvent.click(await screen.findByRole('button', { name: 'Allow' }));
    await waitFor(() => expect(posts).toBe(2));

    // The optimistic clear is discarded: the authoritative read still names the
    // pending gate, so the official Allow/Deny controls return.
    expect(await screen.findByRole('button', { name: 'Allow' })).toBeInTheDocument();
    expect(await screen.findByText('The reply failed.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Approve|Deny on the card/ })).toBeNull();
  });

  it('re-reads and repaints an applied approval when the resume response is lost in transport (lost ACK)', async () => {
    let posts = 0;
    let journalReads = 0;
    let statusReads = 0;
    let approvalsReads = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST') {
        posts += 1;
        if (posts === 1) return parkStream();
        // The server may already have applied the approval, but the response
        // never reaches this client: the fetch itself rejects.
        throw new TypeError('Failed to fetch');
      }
      const url = String(input);
      if (url.includes('/chat/runs/')) {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) {
          journalReads += 1;
          // After the ambiguous POST the authoritative journal is the applied,
          // settled run: the old pending gate and its snapshot are gone.
          return posts >= 2 ? successStream(20, 'The coat is on its way.') : parkedJournal();
        }
        statusReads += 1;
        return posts >= 2
          ? json({ run_id: RUN, status: 'succeeded', terminal: true, last_seq: 24, events: [] })
          : json({ run_id: RUN, status: 'waiting_approval', terminal: false, last_seq: 3, events: [] });
      }
      if (url.endsWith('/chat/approvals')) {
        approvalsReads += 1;
        // Pending-only: after the applied approval there is nothing pending.
        return json({ approvals: posts >= 2 ? [] : [approval()] });
      }
      throw new Error(`unexpected ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistPage />);
    await sendTurn('Try that coat on.');
    fireEvent.click(await screen.findByRole('button', { name: 'Allow' }));
    await waitFor(() => expect(posts).toBe(2));

    const bodies = fetchMock.mock.calls
      .filter(([, init]) => init?.method === 'POST')
      .map(([, init]) => JSON.parse(String(init?.body)));
    expect(bodies[1].resume).toEqual([
      { interruptId: 'approval-1', status: 'resolved', payload: { approved: true } },
    ]);

    // The ambiguous outcome is repaired from the authoritative reads, not from
    // an optimistic Allowed/Denied receipt or the stale gate it replaced.
    expect(await screen.findByText('The coat is on its way.')).toBeInTheDocument();
    await waitFor(() => expect(statusReads).toBeGreaterThanOrEqual(1));
    expect(journalReads).toBeGreaterThanOrEqual(1);
    expect(approvalsReads).toBeGreaterThanOrEqual(1);
    expect(await screen.findByText('Connection lost.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reconnect' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Deny' })).toBeNull();
    expect(screen.queryByText('Allowed')).toBeNull();
    expect(screen.queryByText('Denied')).toBeNull();
    expect(screen.queryByText(
      'A tool call in this reply needs your approval; choose Allow or Deny on the tool call to continue.',
    )).toBeNull();
  });

  it('shows Reattach for a 409 and repaints from the named run journal', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST') {
        return json({ error: 'run_active', run_id: RUN, status: 'running' }, 409);
      }
      const url = String(input);
      if (url.includes('/chat/runs/')) {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) {
          return parkedJournal([gate()]);
        }
        return json({ run_id: RUN, status: 'waiting_approval', terminal: false, last_seq: 3, events: [] });
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [approval()] });
      throw new Error(`unexpected ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    const initialThread = useChatStore.getState().threadId;

    render(<StylistPage />);
    await sendTurn('Try that coat on.');

    const reattach = await screen.findByRole('button', { name: 'Reattach' });
    expect(screen.getByText('Another reply is already running in this conversation.')).toBeInTheDocument();
    fireEvent.click(reattach);

    expect(await screen.findByRole('button', { name: 'Allow' })).toBeInTheDocument();
    expect(await screen.findByText('Let me check.')).toBeInTheDocument();
    expect(useChatStore.getState().durableRunId).toBe(RUN);
    expect(useChatStore.getState().threadId).not.toBe(initialThread === null ? '' : null);
  });

  it('re-reads and repaints the official gate after a 409 on the approval resume', async () => {
    let posts = 0;
    let readsAfterDecision = 0;
    let readingAfterDecision = false;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST') {
        posts += 1;
        if (posts === 1) return parkStream();
        readingAfterDecision = true;
        return json({ error: 'run_active', run_id: RUN, status: 'running' }, 409);
      }
      const url = String(input);
      if (readingAfterDecision) readsAfterDecision += 1;
      if (url.includes('/chat/runs/')) {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) {
          return parkedJournal([gate()], undefined, 20);
        }
        return json({ run_id: RUN, status: 'waiting_approval', terminal: false, last_seq: 22, events: [] });
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [approval()] });
      throw new Error(`unexpected ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistPage />);
    await sendTurn('Try that coat on.');
    fireEvent.click(await screen.findByRole('button', { name: 'Allow' }));
    await waitFor(() => expect(posts).toBe(2));

    // The 409 names the run that owns the conversation. The optimistic gate
    // clear is not trusted: the authoritative reads must restore the gate while
    // the conflict banner offers Reattach.
    expect(await screen.findByText('Another reply is already running in this conversation.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reattach' })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Allow' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Deny' })).toBeInTheDocument();
    expect(screen.queryByText('Allowed')).toBeNull();
    expect(screen.queryByText('Denied')).toBeNull();
    expect(readsAfterDecision).toBeGreaterThanOrEqual(3);

    const readsBeforeReattach = readsAfterDecision;
    fireEvent.click(screen.getByRole('button', { name: 'Reattach' }));
    await waitFor(() => expect(
      screen.queryByText('Another reply is already running in this conversation.'),
    ).toBeNull());
    expect(readsAfterDecision).toBeGreaterThanOrEqual(readsBeforeReattach + 2);
    expect(screen.getByRole('button', { name: 'Allow' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Deny' })).toBeInTheDocument();
    expect(screen.queryByText('Allowed')).toBeNull();
  });

  it('restores the official gate through Reconnect after a dropped resume and a running resync', async () => {
    seedRun();
    let phase: 'waiting' | 'running' | 'parked' = 'waiting';
    let posts = 0;
    let readsAfterReconnect = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST') {
        posts += 1;
        // The gateway times out while the server may still own the run. The
        // authoritative state is momentarily "running" with no pending gate.
        phase = 'running';
        return json({ error: 'gateway_timeout' }, 504);
      }
      const url = String(input);
      if (phase === 'parked') readsAfterReconnect += 1;
      const accept = new Headers(init?.headers).get('accept') ?? '';
      if (url.includes('/chat/runs/')) {
        if (accept.includes('text/event-stream')) {
          const afterSeq = Number(new URL(url).searchParams.get('after_seq') ?? '0');
          if (phase === 'parked' && afterSeq >= 32) {
            // The warm read starts after the repainted cursor and finds the
            // newly parked attempt.
            return sse([event(33, {
              type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#1`,
              outcome: { type: 'interrupt', interrupts: [wireGate(gate())] },
            })]);
          }
          return parkedJournal([gate()], undefined, 30);
        }
        if (phase === 'running') {
          return json({ run_id: RUN, status: 'running', terminal: false, last_seq: 32, events: [] });
        }
        return json({ run_id: RUN, status: 'waiting_approval', terminal: false, last_seq: 32, events: [] });
      }
      if (url.endsWith('/chat/approvals')) {
        return json({ approvals: phase === 'running' ? [] : [approval()] });
      }
      throw new Error(`unexpected ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistPage />);
    const allow = await screen.findByRole('button', { name: 'Allow' });
    fireEvent.click(allow);
    await waitFor(() => expect(posts).toBe(1));

    // The 504 is a disconnected failure and its immediate resync paints the
    // still-running authoritative state: no gate until a later warm read sees
    // the parked journal.
    expect(await screen.findByText('Connection lost.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reconnect' })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull());

    phase = 'parked';
    fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));

    expect(await screen.findByRole('button', { name: 'Allow' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Deny' })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('Connection lost.')).toBeNull());
    expect(readsAfterReconnect).toBeGreaterThanOrEqual(4);
    expect(screen.queryByText('Allowed')).toBeNull();
    expect(screen.queryByText('Denied')).toBeNull();
  });

  it('re-reads and clears an expired approval gate instead of keeping usable Allow/Deny', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-15T00:00:00.000Z'));
    seedRun();
    let posts = 0;
    let readsAfterAttempt = 0;
    let attempted = false;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST') {
        posts += 1;
        throw new Error('an expired approval must not be submitted');
      }
      if (attempted) readsAfterAttempt += 1;
      const url = String(input);
      if (url.includes('/chat/runs/')) {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) {
          return parkedJournal([gate()]);
        }
        return json({ run_id: RUN, status: 'waiting_approval', terminal: false, last_seq: 3, events: [] });
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [approval()] });
      throw new Error(`unexpected ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistPage />);
    expect(await screen.findByRole('button', { name: 'Allow' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Deny' })).toBeInTheDocument();

    // Time crosses the wire gate's expiresAt. The official runtime rejects the
    // submission locally; the Client then re-reads the authoritative state and
    // repaints without a usable gate (local history filters the expired gate).
    attempted = true;
    vi.setSystemTime(new Date('2031-01-01T00:00:00.000Z'));
    fireEvent.click(screen.getByRole('button', { name: 'Allow' }));

    expect(await screen.findByText('The reply failed.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull());
    expect(screen.queryByRole('button', { name: 'Deny' })).toBeNull();
    expect(screen.queryByText('Allowed')).toBeNull();
    expect(screen.queryByText('Denied')).toBeNull();
    expect(posts).toBe(0);
    await waitFor(() => expect(readsAfterAttempt).toBeGreaterThanOrEqual(3));
    expect(screen.queryByText(
      'A tool call in this reply needs your approval; choose Allow or Deny on the tool call to continue.',
    )).toBeNull();
  });

  it('maps a 503 to the unavailable banner and Retry clears it', async () => {
    const fetchMock = vi.fn(async () => json({ error: 'not_configured' }, 503));
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistPage />);
    await sendTurn('Hello');

    expect(await screen.findByText('The stylist is not available right now.')).toBeInTheDocument();
    const retry = screen.getByRole('button', { name: 'Retry' });
    fireEvent.click(retry);
    await waitFor(() => expect(screen.queryByText('The stylist is not available right now.')).toBeNull());
  });
});
