// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { fetchAuthSession, signOut } from 'aws-amplify/auth';

vi.mock('aws-amplify/auth', () => ({ fetchAuthSession: vi.fn(), signOut: vi.fn() }));

// #529: the picker reads the owner-scoped Service options through the existing
// generated hooks. These tests replace only those two reads with fixtures.
const vtoApi = vi.hoisted(() => ({
  outfits: [] as unknown[],
  wardrobe: [] as unknown[],
  archived: [] as unknown[],
}));

vi.mock('@/api/endpoints/outfits/outfits', () => ({
  useGetOutfits: () => ({
    data: { outfits: vtoApi.outfits },
    isLoading: false,
    isError: false,
    isFetching: false,
    refetch: vi.fn(),
  }),
}));

vi.mock('@/api/endpoints/wardrobe/wardrobe', () => ({
  useGetWardrobe: (params?: { archive_status?: string }) => ({
    data: params?.archive_status === 'archived' ? vtoApi.archived : vtoApi.wardrobe,
    isLoading: false,
    isError: false,
    isFetching: false,
    refetch: vi.fn(),
  }),
}));

import StylistConversationHarness from './stylistConversationTestHarness';
import { useChatStore } from '../../store/chatStore';
import { useAuthStore } from '../../store/authStore';
import { clearChatImageUrlCache } from '../../lib/chat/image-url-cache';
import { PENDING_REPLACEMENT_NOTICE } from '../../components/stylist/VerifiedAssistantMessage';
import { lastStylistRuntime } from './stylistRuntimeTestHook';

const THREAD = '11111111-1111-4111-8111-111111111111';
const RUN = '22222222-2222-4222-8222-222222222222';
const encoder = new TextEncoder();
// #528 Option B: the canonical GET projects the current run's admitted user
// occurrence (message.id = occurrence_id = user:<runId>:<index>, text-only).
let lastSentText: string | null = null;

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

const CAPABILITIES = {
  image_input: {
    available: true,
    types: ['image/jpeg', 'image/png', 'image/webp'],
    max_bytes: 10485760,
    min_side_px: 64,
    max_side_px: 8192,
    max_pixels: 50000000,
    max_images_per_message: 4,
    vision_model_configured: true,
  },
  image_output: { max_images_per_message: 4 },
};

/** Swappable capability body for the #529 capability-gate cases. */
let testCapabilities: unknown = CAPABILITIES;

/** The two auxiliary reads every cold mount now makes (#500). */
function auxiliaryRead(url: string, init?: RequestInit): Response | null {
  if ((init?.method ?? 'GET') !== 'GET') return null;
  if (url.endsWith('/chat/capabilities')) return json(testCapabilities);
  if (url.includes('/chat/threads/')) {
    // Canonical GET projects every admitted user occurrence (Option B) and the
    // run's committed root steps.
    const durableRunId = useChatStore.getState().durableRunId;
    return json({
      thread_id: THREAD,
      messages: durableRunId === null
        ? []
        : [
          ...(lastSentText === null ? [] : [{
            run_id: durableRunId,
            message: { id: `user:${durableRunId}:0`, role: 'user', content: lastSentText },
            occurrence_id: `user:${durableRunId}:0`,
          }]),
          {
            run_id: durableRunId,
            message: { id: `history:${durableRunId}:0`, role: 'assistant', content: 'Committed step.' },
          },
        ],
      next_cursor: null,
    });
  }
  return null;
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
  readonly runId?: string;
  readonly status?: string;
  readonly terminal?: boolean;
  readonly approvals?: unknown[];
  readonly messages?: readonly unknown[];
  readonly replacement?: unknown;
}

/** Answers the three cold-rebuild reads; anything else is unexpected. */
function coldFetch(routes: ColdRoutes = {}) {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/chat/threads/')) {
      return json({
        thread_id: THREAD,
        messages: routes.messages ?? [
          ...(lastSentText === null ? [] : [{
            run_id: routes.runId ?? RUN,
            message: {
              id: `user:${routes.runId ?? RUN}:0`,
              role: 'user',
              content: lastSentText,
            },
            occurrence_id: `user:${routes.runId ?? RUN}:0`,
          }]),
          {
            run_id: RUN,
            message: { id: `history:${RUN}:0`, role: 'assistant', content: 'Committed step.' },
          },
        ],
        next_cursor: null,
      });
    }
    const auxiliary = auxiliaryRead(url, init);
    if (auxiliary !== null) return auxiliary;
    const accept = new Headers(init?.headers).get('accept') ?? '';
    if (url.includes('/chat/runs/')) {
      if (accept.includes('text/event-stream')) return routes.journal?.() ?? parkedJournal();
      return json({
        run_id: routes.runId ?? RUN,
        status: routes.status ?? 'waiting_approval',
        terminal: routes.terminal ?? false,
        last_seq: 3,
        events: [],
        replacement: routes.replacement ?? { version: 1, kind: 'ordinary', target: null },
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
  lastSentText = text;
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
  lastSentText = null;
  testCapabilities = CAPABILITIES;
  vtoApi.outfits = [];
  vtoApi.wardrobe = [];
  vtoApi.archived = [];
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
    render(<StylistConversationHarness />);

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

    render(<StylistConversationHarness />);
    await sendTurn('What should I wear?');

    await waitFor(() => expect(screen.getByText('A warm coat.')).toBeInTheDocument());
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

    render(<StylistConversationHarness />);
    await sendTurn('What should I wear?');

    await waitFor(() => expect(screen.getByText('Wear a warm coat.')).toBeInTheDocument());
    const root = document.querySelector('[data-slot="aui_assistant-message-root"][data-role="assistant"] [data-slot="reasoning-root"]');
    expect(root).not.toBeNull();
    expect(root).toHaveTextContent('Reasoning');
    const trigger = root?.querySelector<HTMLElement>('[data-slot="reasoning-trigger"]');
    expect(trigger).not.toBeNull();
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    // The official Reasoning disclosure is collapsed by default; opening it
    // reveals the reasoning text owned by the official ReasoningContent.
    fireEvent.click(trigger!);
    await waitFor(() => expect(screen.getByText('Checking the weather first.')).toBeInTheDocument());
    expect(root?.querySelector('[data-slot="reasoning-content"]')).toHaveTextContent('Checking the weather first.');
  });

  it('hides reasoning when showThinking is false while keeping the final reply', async () => {
    useChatStore.setState({ thinkingVisible: false });
    vi.stubGlobal('fetch', vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => (
      init?.method === 'POST' ? reasoningStream() : sse([])
    )));

    render(<StylistConversationHarness />);
    await sendTurn('What should I wear?');

    await waitFor(() => expect(screen.getByText('Wear a warm coat.')).toBeInTheDocument());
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

    render(<StylistConversationHarness />);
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
    await waitFor(() => expect(screen.getByText('Done.')).toBeInTheDocument());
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

    render(<StylistConversationHarness />);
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

    render(<StylistConversationHarness />);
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

    render(<StylistConversationHarness />);

    await waitFor(() => expect(screen.getByText('Wear a warm coat.')).toBeInTheDocument());
    const root = document.querySelector('[data-slot="aui_assistant-message-root"][data-role="assistant"] [data-slot="reasoning-root"]');
    expect(root).not.toBeNull();
    expect(root).toHaveTextContent('Reasoning');
    fireEvent.click(root!.querySelector<HTMLElement>('[data-slot="reasoning-trigger"]')!);
    await waitFor(() => expect(screen.getByText('Checking the weather first.')).toBeInTheDocument());
  });

  it('hides cold-journal reasoning when showThinking is false', async () => {
    seedRun();
    useChatStore.setState({ thinkingVisible: false });
    vi.stubGlobal('fetch', coldFetch({
      journal: reasoningJournal, status: 'waiting_approval', terminal: false, approvals: [],
    }));

    render(<StylistConversationHarness />);

    await waitFor(() => expect(screen.getByText('Wear a warm coat.')).toBeInTheDocument());
    expect(document.querySelector('[data-slot="reasoning-root"]')).toBeNull();
    expect(screen.queryByText('Checking the weather first.')).toBeNull();
    expect(screen.queryByText('Reasoning')).toBeNull();
  });

  it('attaches Client-side interrupt metadata for a pending gate and renders the official ToolFallback', async () => {
    seedRun();
    const fetchMock = coldFetch();
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistConversationHarness />);

    await waitFor(() => expect(screen.getByRole('button', { name: 'Allow' })).toBeInTheDocument());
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

    render(<StylistConversationHarness />);

    await waitFor(() => expect(screen.getByText('Let me check.')).toBeInTheDocument());
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Deny' })).toBeNull();
  });

  it('does not show a gate when the authoritative run status is not waiting_approval', async () => {
    seedRun();
    vi.stubGlobal('fetch', coldFetch({
      status: 'succeeded',
      terminal: true,
      // An ordinary run is active in canonical GET once its committed root
      // steps exist; GET is the membership authority (#508).
      messages: [{
        run_id: RUN,
        message: { id: `history:${RUN}:1`, role: 'assistant', content: 'Let me check.' },
      }],
    }));

    render(<StylistConversationHarness />);

    await waitFor(() => expect(screen.getByText('Let me check.')).toBeInTheDocument());
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull();
  });

  it('keeps the composer available and shows the retry banner when the authoritative reads fail', async () => {
    seedRun();
    vi.stubGlobal('fetch', vi.fn(async () => json({ error: 'unavailable' }, 500)));

    render(<StylistConversationHarness />);

    await waitFor(() => expect(screen.getByRole('textbox', { name: 'Message input' })).toBeInTheDocument());
    await waitFor(() => expect(screen.getByText('Connection lost.')).toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Reconnect' })).toBeInTheDocument();
  });

  it.skip('cold-loads a validated replacement as one pending slot at the target, with the old tail withheld only from view', async () => {
  // Retired in the no-fallback revision: delivered whole-reply Refresh/pending-replacement presentation is not a #517 layer surface.
    const REPLACING = '88888888-8888-4888-8888-888888888888';
    const TAIL = '99999999-9999-4999-8999-999999999999';
    const replacementGate = {
      ...gate(3),
      id: 'approval-replacement',
      toolCallId: 'call-replacement',
      message: 'approval required for start_vto',
    };
    useChatStore.setState({
      thinkingVisible: true,
      threadId: THREAD,
      durableRunId: REPLACING,
      turnId: 'turn-2',
    });
    const oldEntries = [
      { run_id: 'run-before', message: { id: 'u-before', role: 'user', content: 'Earlier question' } },
      { run_id: 'run-before', message: { id: 'history:run-before:0', role: 'assistant', content: 'Earlier reply.' } },
      { run_id: RUN, message: { id: 'u-parent', role: 'user', content: 'Question for the old reply' } },
      { run_id: RUN, message: { id: `history:${RUN}:1`, role: 'assistant', content: 'Old reply.' } },
      { run_id: TAIL, message: { id: 'u-tail', role: 'user', content: 'Old tail question' } },
      { run_id: TAIL, message: { id: 'history:tail:0', role: 'assistant', content: 'Old tail reply.' } },
    ];
    const canonicalSnapshot = structuredClone(oldEntries);
    const cold = coldFetch({
      runId: REPLACING,
      messages: oldEntries,
      replacement: {
        version: 1,
        kind: 'replacement',
        target: {
          anchor: `history:${RUN}:1`,
          reply_run_id: RUN,
          withhold_through_reply_run_id: TAIL,
        },
      },
      approvals: [{ ...approval('approval-replacement'), run_id: REPLACING }],
      journal: () => sse([
        event(10, { type: 'RUN_STARTED', threadId: THREAD, runId: `${REPLACING}#1` }),
        event(11, {
          type: 'MESSAGES_SNAPSHOT',
          messages: [
            { id: 'u-parent', role: 'user', content: 'Question for the old reply' },
            {
              id: 'replacement-draft', role: 'assistant', content: 'Replacement draft.',
              toolCalls: [{
                id: 'call-replacement', type: 'function',
                function: { name: 'start_vto', arguments: '{}' },
              }],
            },
          ],
        }),
        event(12, {
          type: 'RUN_FINISHED', threadId: THREAD, runId: `${REPLACING}#1`,
          outcome: { type: 'interrupt', interrupts: [wireGate(replacementGate)] },
        }),
      ]),
    });
    let cancelPosts = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST' && url.endsWith(`/chat/runs/${REPLACING}/cancel`)) {
        cancelPosts += 1;
        return json({
          run_id: REPLACING,
          status: 'cancelled',
          terminal: true,
          outcome: 'cancelled',
          stop_reason: 'client_cancel',
          error_code: null,
          last_seq: 99,
        });
      }
      return cold(input, init);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistConversationHarness />);

    await waitFor(() => expect(screen.getByText('Updating this reply — not applied yet.')).toBeInTheDocument());
    expect(screen.getByText('Replacement draft.')).toBeInTheDocument();
    expect(screen.getByText('Earlier reply.')).toBeInTheDocument();
    expect(screen.getByText('Question for the old reply')).toBeInTheDocument();
    expect(screen.queryByText('Old reply.')).toBeNull();
    expect(screen.queryByText('Old tail question')).toBeNull();
    expect(screen.queryByText('Old tail reply.')).toBeNull();
    expect(screen.getByText(PENDING_REPLACEMENT_NOTICE)).toBeInTheDocument();
    const pendingSlots = document.querySelectorAll('[data-slot="aui_assistant-message-pending"]');
    expect(pendingSlots).toHaveLength(1);
    const pendingSlot = pendingSlots[0] as HTMLElement;
    const committedRoots = document.querySelectorAll('[data-slot="aui_assistant-message-root"]');
    expect(committedRoots).toHaveLength(1);
    expect(committedRoots[0]).toHaveTextContent('Earlier reply.');
    expect(within(pendingSlot).queryByRole('button', { name: 'Refresh' })).toBeNull();
    expect(within(pendingSlot).queryByRole('button', { name: 'Copy' })).toBeNull();
    expect(pendingSlot.querySelector('[data-slot="aui_assistant-message-footer"]')).toBeNull();
    expect(pendingSlot.querySelector('.aui-branch-picker-root')).toBeNull();
    expect(pendingSlot.querySelector('.aui-assistant-action-bar-root')).toBeNull();
    expect(within(pendingSlot).getByRole('button', { name: 'Allow' })).toBeInTheDocument();
    expect(within(pendingSlot).getByRole('button', { name: 'Deny' })).toBeInTheDocument();
    // The projection is view-only; the canonical read and server data are
    // untouched and the transient descriptor is never persisted.
    expect(oldEntries).toEqual(canonicalSnapshot);
    expect(JSON.stringify(localStorage)).not.toContain('withhold_through_reply_run_id');
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);

    // A known replacement Deny is a durable cancel, never an approved:false
    // official resume. The canonical old branch returns once cancelled.
    fireEvent.click(screen.getByRole('button', { name: 'Deny' }));
    await waitFor(() => expect(cancelPosts).toBe(1));
    expect(fetchMock.mock.calls
      .filter(([, init]) => init?.method === 'POST')
      .map(([input]) => String(input))).toEqual([
        `http://localhost:3000/chat/runs/${REPLACING}/cancel`,
      ]);
    await waitFor(() => expect(screen.getByText('Old reply.')).toBeInTheDocument());
    expect(screen.getByText('Old tail reply.')).toBeInTheDocument();
    expect(screen.getByText('Old tail question')).toBeInTheDocument();
    expect(screen.queryByText('Replacement draft.')).toBeNull();
    expect(document.querySelector('[data-slot="aui_assistant-message-pending"]')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull();
    expect(screen.queryByText('The reply failed.')).toBeNull();
    expect(useChatStore.getState().durableRunId).toBeNull();
  });

  it.skip('keeps a validated cold replacement identity when resync status read fails, and Reconnect restores its gate', async () => {
  // Retired in the no-fallback revision: delivered whole-reply Refresh/pending-replacement presentation is not a #517 layer surface.
    const REPLACING = '7a7a7a7a-7a7a-4a7a-8a7a-7a7a7a7a7a7a';
    const replacementGate = {
      ...gate(4),
      id: 'approval-resync',
      toolCallId: 'call-resync',
      message: 'approval required for start_vto',
    };
    useChatStore.setState({
      thinkingVisible: true,
      threadId: THREAD,
      durableRunId: REPLACING,
      turnId: 'turn-2',
    });
    const oldEntries = [
      { run_id: RUN, message: { id: 'u-resync', role: 'user', content: 'Original question' } },
      { run_id: RUN, message: { id: `history:${RUN}:1`, role: 'assistant', content: 'Old target.' } },
      { run_id: RUN, message: { id: `history:${RUN}:2`, role: 'assistant', content: 'Old tail.' } },
    ];
    let statusFails = false;
    const cold = coldFetch({
      runId: REPLACING,
      messages: oldEntries,
      replacement: {
        version: 1,
        kind: 'replacement',
        target: {
          anchor: `history:${RUN}:1`,
          reply_run_id: RUN,
          withhold_through_reply_run_id: RUN,
        },
      },
      approvals: [{ ...approval('approval-resync'), run_id: REPLACING }],
      journal: () => sse([
        event(10, { type: 'RUN_STARTED', threadId: THREAD, runId: `${REPLACING}#1` }),
        event(11, {
          type: 'MESSAGES_SNAPSHOT',
          messages: [
            { id: 'u-resync', role: 'user', content: 'Original question' },
            {
              id: 'replacement-draft', role: 'assistant', content: 'Resync replacement draft.',
              toolCalls: [{
                id: 'call-resync', type: 'function',
                function: { name: 'start_vto', arguments: '{}' },
              }],
            },
          ],
        }),
        event(12, {
          type: 'RUN_FINISHED', threadId: THREAD, runId: `${REPLACING}#1`,
          outcome: { type: 'interrupt', interrupts: [wireGate(replacementGate)] },
        }),
      ]),
    });
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST' && url.endsWith('/chat')) {
        return json({ error: 'temporary_failure' }, 500);
      }
      if (
        statusFails
        && url.includes('/chat/runs/')
        && !new Headers(init?.headers).get('accept')?.includes('text/event-stream')
      ) {
        return json({ error: 'status_unavailable' }, 503);
      }
      return cold(input, init);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistConversationHarness />);
    await waitFor(() => expect(screen.getByText('Resync replacement draft.')).toBeInTheDocument());
    expect(screen.getByText('Updating this reply — not applied yet.')).toBeInTheDocument();
    expect(screen.queryByText('Old target.')).toBeNull();
    const allow = await screen.findByRole('button', { name: 'Allow' });
    statusFails = true;
    fireEvent.click(allow);

    await waitFor(() => expect(screen.getByText('Connection lost.')).toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Reconnect' })).toBeInTheDocument();
    expect(screen.getByText('Updating this reply — not applied yet.')).toBeInTheDocument();
    expect(document.querySelectorAll('[data-slot="aui_assistant-message-pending"]')).toHaveLength(1);
    expect(screen.getByText('Resync replacement draft.')).toBeInTheDocument();
    expect(screen.queryByText('Old target.')).toBeNull();
    expect(screen.queryByText('Old tail.')).toBeNull();
    expect(screen.queryByText('Waiting for approval — this reply is not finished yet.')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull();

    statusFails = false;
    fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Allow' })).toBeInTheDocument());
    await waitFor(() => expect(screen.queryByText('Connection lost.')).toBeNull());
    expect(screen.getByText('Updating this reply — not applied yet.')).toBeInTheDocument();
    expect(screen.queryByText('Old target.')).toBeNull();
    expect(screen.queryByText('Old tail.')).toBeNull();
  });

  it.skip('shows explicit identity recovery and Reconnect on first-load status failure, then retries to the pending view', async () => {
  // Retired in the no-fallback revision: delivered whole-reply Refresh/pending-replacement presentation is not a #517 layer surface.
    seedRun();
    let statusFails = true;
    const cold = coldFetch({
      messages: [
        { run_id: RUN, message: { id: `history:${RUN}:1`, role: 'assistant', content: 'Canonical first reply.' } },
        { run_id: RUN, message: { id: `history:${RUN}:2`, role: 'assistant', content: 'Canonical first tail.' } },
      ],
    });
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (
        statusFails
        && url.includes('/chat/runs/')
        && !new Headers(init?.headers).get('accept')?.includes('text/event-stream')
      ) {
        return json({ error: 'status_unavailable' }, 503);
      }
      return cold(input, init);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistConversationHarness />);
    await waitFor(() => expect(screen.getByText('Canonical first reply.')).toBeInTheDocument());
    expect(screen.getByText('Canonical first tail.')).toBeInTheDocument();
    expect(await screen.findByText(
      'We couldn’t confirm whether this reply is a new reply or an update. The saved conversation is shown unchanged.',
    )).toBeInTheDocument();
    expect(screen.getByText('Connection lost.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reconnect' })).toBeInTheDocument();
    expect(screen.queryByText('Let me check.')).toBeNull();
    expect(document.querySelector('[data-slot="aui_assistant-message-pending"]')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Deny' })).toBeNull();
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);

    statusFails = false;
    fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Allow' })).toBeInTheDocument());
    await waitFor(() => expect(screen.queryByText('Connection lost.')).toBeNull());
    expect(screen.getByText('Waiting for approval — this reply is not finished yet.')).toBeInTheDocument();
    expect(document.querySelectorAll('[data-slot="aui_assistant-message-pending"]')).toHaveLength(1);
    expect(screen.getByText('Let me check.')).toBeInTheDocument();
  });

  it('renders canonical history plus the one pending region even when a replacement descriptor names a branch (#528)', async () => {
    seedRun();
    const fetchMock = coldFetch({
      messages: [{
        run_id: 'prior-run',
        message: { id: 'history:prior:1', role: 'assistant', content: 'Canonical committed reply.' },
      }],
      replacement: {
        version: 1,
        kind: 'replacement',
        target: {
          anchor: `history:${RUN}:99`,
          reply_run_id: RUN,
          withhold_through_reply_run_id: RUN,
        },
      },
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistConversationHarness />);

    // #528: one linear transcript. No descriptor withholds or restores a
    // branch; canonical GET is shown as-is plus the one pending region/gate.
    await waitFor(() => expect(screen.getByText('Canonical committed reply.')).toBeInTheDocument());
    await waitFor(() => expect(screen.getByText('Let me check.')).toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Allow' })).toBeInTheDocument();
    expect(screen.queryByText(/We couldn’t confirm whether this reply/)).toBeNull();
    expect(document.querySelector('.aui-branch-picker-root')).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
    expect(screen.getByText('Canonical committed reply.')).toBeInTheDocument();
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
      const auxiliary = auxiliaryRead(url, init);
      if (auxiliary !== null) return auxiliary;
      if (url.includes('/chat/runs/')) {
        if (posts >= 2) {
          if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) {
            return successStream(20, 'Welcome back.');
          }
          return json({ replacement: { version: 1, kind: 'ordinary', target: null }, run_id: RUN, status: 'succeeded', terminal: true, last_seq: 24, events: [] });
        }
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) {
          return parkedJournal([], [GRANT]);
        }
        return json({ replacement: { version: 1, kind: 'ordinary', target: null }, run_id: RUN, status: 'awaiting_grant', terminal: false, last_seq: 3, events: [] });
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistConversationHarness />);
    const button = await screen.findByRole('button', { name: 'Continue this conversation' });
    expect(screen.getByText('This conversation is waiting for you to sign in again.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Deny' })).toBeNull();
    expect(screen.queryByText(/on the card/)).toBeNull();

    fireEvent.click(button);
    await waitFor(() => expect(posts).toBe(1));
    const body = JSON.parse(String(fetchMock.mock.calls.find(([, init]) => init?.method === 'POST')![1]?.body));
    expect(body.resume).toEqual([{ interruptId: 'grant-1', status: 'resolved', payload: {} }]);
    await waitFor(() => expect(screen.getByText('Welcome back.')).toBeInTheDocument());
  });

  it('does not attach or submit an expired credential grant', async () => {
    seedRun();
    const expiredGrant = { ...GRANT, expiresAt: '2000-01-01T00:00:00.000Z' };
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST') throw new Error('an expired grant must not be submitted');
      const url = String(input);
      const auxiliary = auxiliaryRead(url, init);
      if (auxiliary !== null) return auxiliary;
      if (url.includes('/chat/runs/')) {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) {
          return parkedJournal([], [expiredGrant]);
        }
        return json({ replacement: { version: 1, kind: 'ordinary', target: null }, run_id: RUN, status: 'awaiting_grant', terminal: false, last_seq: 3, events: [] });
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistConversationHarness />);
    await waitFor(() => expect(screen.getByText('Let me check.')).toBeInTheDocument());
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
      const auxiliary = auxiliaryRead(url, init);
      if (auxiliary !== null) return auxiliary;
      if (url.includes('/chat/runs/')) {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) return parkedJournal([gate()], undefined, 20);
        return json({ replacement: { version: 1, kind: 'ordinary', target: null }, run_id: RUN, status: 'waiting_approval', terminal: false, last_seq: 22, events: [] });
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [approval()] });
      throw new Error(`unexpected ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistConversationHarness />);
    await sendTurn('Try that coat on.');
    fireEvent.click(await screen.findByRole('button', { name: 'Allow' }));
    await waitFor(() => expect(posts).toBe(2));

    // The optimistic clear is discarded: the authoritative read still names the
    // pending gate, so the official Allow/Deny controls return.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Allow' })).toBeInTheDocument());
    await waitFor(() => expect(screen.getByText('The reply failed.')).toBeInTheDocument());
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
      const auxiliary = auxiliaryRead(url, init);
      if (auxiliary !== null) return auxiliary;
      if (url.includes('/chat/runs/')) {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) {
          journalReads += 1;
          // After the ambiguous POST the authoritative journal is the applied,
          // settled run: the old pending gate and its snapshot are gone.
          return posts >= 2 ? successStream(20, 'The coat is on its way.') : parkedJournal();
        }
        statusReads += 1;
        return posts >= 2
          ? json({ replacement: { version: 1, kind: 'ordinary', target: null }, run_id: RUN, status: 'succeeded', terminal: true, last_seq: 24, events: [] })
          : json({ replacement: { version: 1, kind: 'ordinary', target: null }, run_id: RUN, status: 'waiting_approval', terminal: false, last_seq: 3, events: [] });
      }
      if (url.endsWith('/chat/approvals')) {
        approvalsReads += 1;
        // Pending-only: after the applied approval there is nothing pending.
        return json({ approvals: posts >= 2 ? [] : [approval()] });
      }
      throw new Error(`unexpected ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistConversationHarness />);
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
    await waitFor(() => expect(screen.getByText('The coat is on its way.')).toBeInTheDocument());
    await waitFor(() => expect(statusReads).toBeGreaterThanOrEqual(1));
    expect(journalReads).toBeGreaterThanOrEqual(1);
    expect(approvalsReads).toBeGreaterThanOrEqual(1);
    await waitFor(() => expect(screen.getByText('Connection lost.')).toBeInTheDocument());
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
      const auxiliary = auxiliaryRead(url, init);
      if (auxiliary !== null) return auxiliary;
      if (url.includes('/chat/runs/')) {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) {
          return parkedJournal([gate()]);
        }
        return json({ replacement: { version: 1, kind: 'ordinary', target: null }, run_id: RUN, status: 'waiting_approval', terminal: false, last_seq: 3, events: [] });
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [approval()] });
      throw new Error(`unexpected ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    const initialThread = useChatStore.getState().threadId;

    render(<StylistConversationHarness />);
    await sendTurn('Try that coat on.');

    const reattach = await screen.findByRole('button', { name: 'Reattach' });
    expect(screen.getByText('Another reply is already running in this conversation.')).toBeInTheDocument();
    fireEvent.click(reattach);

    await waitFor(() => expect(screen.getByRole('button', { name: 'Allow' })).toBeInTheDocument());
    await waitFor(() => expect(screen.getByText('Let me check.')).toBeInTheDocument());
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
      const auxiliary = auxiliaryRead(url, init);
      if (auxiliary !== null) return auxiliary;
      if (readingAfterDecision) readsAfterDecision += 1;
      if (url.includes('/chat/runs/')) {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) {
          return parkedJournal([gate()], undefined, 20);
        }
        return json({ replacement: { version: 1, kind: 'ordinary', target: null }, run_id: RUN, status: 'waiting_approval', terminal: false, last_seq: 22, events: [] });
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [approval()] });
      throw new Error(`unexpected ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistConversationHarness />);
    await sendTurn('Try that coat on.');
    fireEvent.click(await screen.findByRole('button', { name: 'Allow' }));
    await waitFor(() => expect(posts).toBe(2));

    // The 409 names the run that owns the conversation. The optimistic gate
    // clear is not trusted: the authoritative reads must restore the gate while
    // the conflict banner offers Reattach.
    await waitFor(() => expect(screen.getByText('Another reply is already running in this conversation.')).toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Reattach' })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Allow' })).toBeInTheDocument());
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
      const auxiliary = auxiliaryRead(url, init);
      if (auxiliary !== null) return auxiliary;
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
          return json({ replacement: { version: 1, kind: 'ordinary', target: null }, run_id: RUN, status: 'running', terminal: false, last_seq: 32, events: [] });
        }
        return json({ replacement: { version: 1, kind: 'ordinary', target: null }, run_id: RUN, status: 'waiting_approval', terminal: false, last_seq: 32, events: [] });
      }
      if (url.endsWith('/chat/approvals')) {
        return json({ approvals: phase === 'running' ? [] : [approval()] });
      }
      throw new Error(`unexpected ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistConversationHarness />);
    const allow = await screen.findByRole('button', { name: 'Allow' });
    fireEvent.click(allow);
    await waitFor(() => expect(posts).toBe(1));

    // The 504 is a disconnected failure and its immediate resync paints the
    // still-running authoritative state: no gate until a later warm read sees
    // the parked journal.
    await waitFor(() => expect(screen.getByText('Connection lost.')).toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Reconnect' })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull());

    phase = 'parked';
    fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));

    await waitFor(() => expect(screen.getByRole('button', { name: 'Allow' })).toBeInTheDocument());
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
      const auxiliary = auxiliaryRead(url, init);
      if (auxiliary !== null) return auxiliary;
      if (url.includes('/chat/runs/')) {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) {
          return parkedJournal([gate()]);
        }
        return json({ replacement: { version: 1, kind: 'ordinary', target: null }, run_id: RUN, status: 'waiting_approval', terminal: false, last_seq: 3, events: [] });
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [approval()] });
      throw new Error(`unexpected ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistConversationHarness />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Allow' })).toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Deny' })).toBeInTheDocument();

    // Time crosses the wire gate's expiresAt. The official runtime rejects the
    // submission locally; the Client then re-reads the authoritative state and
    // repaints without a usable gate (local history filters the expired gate).
    attempted = true;
    vi.setSystemTime(new Date('2031-01-01T00:00:00.000Z'));
    fireEvent.click(screen.getByRole('button', { name: 'Allow' }));

    await waitFor(() => expect(screen.getByText('The reply failed.')).toBeInTheDocument());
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

    render(<StylistConversationHarness />);
    await sendTurn('Hello');

    await waitFor(() => expect(screen.getByText('The stylist is not available right now.')).toBeInTheDocument());
    const retry = screen.getByRole('button', { name: 'Try again' });
    fireEvent.click(retry);
    await waitFor(() => expect(screen.queryByText('The stylist is not available right now.')).toBeNull());
  });
});

describe('StylistPage — chat images (#500)', () => {
  const CHAT_IMAGE = '33333333-3333-4333-8333-333333333333';
  const WARDROBE_IMAGE = '66666666-6666-4666-8666-666666666666';
  const CDN = 'https://cdn.anywear.test';
  const CHAT_DISPLAY = `${CDN}/chat-display.webp`;
  const WARDROBE_DISPLAY = `${CDN}/wardrobe-display.webp`;
  const S3_URL = 'https://bucket.anywear.test/s3';

  function stubImageDecoding() {
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 800, height: 600, close: () => undefined })));
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true,
      writable: true,
      value: vi.fn(() => 'blob:preview-image'),
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true,
      writable: true,
      value: vi.fn(),
    });
  }

  function chatImageFetch(options: {
    readonly capabilityAvailable?: boolean;
    readonly chatReply?: (body: unknown) => Response;
    readonly canonicalMessages?: () => readonly unknown[];
  } = {}) {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    let lastChatBody: { messages?: Array<{ role?: string }> } | undefined;
    const capability = options.capabilityAvailable === false
      ? { ...CAPABILITIES, image_input: { ...CAPABILITIES.image_input, available: false, vision_model_configured: false } }
      : CAPABILITIES;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, init });
      if (init?.method === 'POST') {
        if (url === S3_URL) return new Response(null, { status: 204 });
        if (url.endsWith('/images/upload-url')) {
          return json({
            reservationId: '44444444-4444-4444-8444-444444444444',
            expiresAt: '2030-01-01T00:00:00.000Z',
            upload: { url: S3_URL, fields: { key: 'chat-attachments/u/res.jpg', policy: 'p' } },
          });
        }
        if (url.endsWith('/images/upload')) {
          return json({ imageId: CHAT_IMAGE, contentType: 'image/jpeg', byteSize: 2048 });
        }
        if (url.endsWith('/images/urls')) {
          const ids = (JSON.parse(String(init.body)) as { imageIds: string[] }).imageIds;
          return json({
            items: ids.map((imageId) => {
              if (imageId === CHAT_IMAGE) return { imageId, status: 'ok', urls: { original: `${CDN}/chat-original.jpg`, display: CHAT_DISPLAY } };
              if (imageId === WARDROBE_IMAGE) return { imageId, status: 'ok', urls: { original: `${CDN}/wardrobe-original.jpg`, display: WARDROBE_DISPLAY } };
              return { imageId, status: 'unavailable' };
            }),
          });
        }
        if (url.endsWith('/chat')) {
          const body = JSON.parse(String(init.body)) as { messages?: Array<{ role?: string }> };
          lastChatBody = body;
          return options.chatReply?.(body) ?? successStream(1, 'Added.');
        }
        throw new Error(`unexpected POST ${url}`);
      }
      if (url.endsWith('/chat/capabilities')) return json(capability);
      if (url.includes('/chat/threads/')) {
        const rows = [...(options.canonicalMessages?.() ?? [])];
        const lastUser = [...(lastChatBody?.messages ?? [])].reverse().find((message) => message.role === 'user');
        if (lastUser !== undefined && !rows.some((row) => {
          const entry = row as { run_id?: unknown; message?: { role?: unknown } };
          return entry.run_id === RUN && entry.message?.role === 'user';
        })) {
          rows.unshift({ run_id: RUN, message: { ...lastUser, id: `user:${RUN}:0` }, occurrence_id: `user:${RUN}:0` } as never);
        }
        return json({ thread_id: THREAD, messages: rows, next_cursor: null });
      }
      if (url.includes('/chat/runs/') && options.canonicalMessages !== undefined) {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) return sse([]);
        return json({ replacement: { version: 1, kind: 'ordinary', target: null }, run_id: RUN, status: 'succeeded', terminal: true, last_seq: 30, events: [] });
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected GET ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    return { fetchMock, calls };
  }

  async function pickImage(name = 'coat.jpg', type = 'image/jpeg') {
    const addAttachment = await screen.findByRole('button', { name: 'Add Attachment' });
    fireEvent.click(addAttachment);
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File([new ArrayBuffer(2048)], name, { type });
    fireEvent.change(input, { target: { files: [file] } });
    return file;
  }

  it('attaches a JPEG through the official composer, uploads it, and sends the AG-UI ImagePart with metadata.anywear.imageId', async () => {
    stubImageDecoding();
    const { calls } = chatImageFetch();
    render(<StylistConversationHarness />);

    await pickImage();
    await waitFor(() => expect(screen.getByRole('button', { name: /Preview coat\.jpg/ })).toBeInTheDocument());
    expect(calls.some((call) => call.url.includes('/images/upload-url'))).toBe(false);

    await sendTurn('Add this coat to my wardrobe.');
    await waitFor(() => expect(screen.getByText('Added.')).toBeInTheDocument());

    const chatCall = calls.find((call) => call.url.endsWith('/chat') && call.init?.method === 'POST')!;
    const body = JSON.parse(String(chatCall.init?.body));
    const lastUser = [...body.messages].reverse().find((message: { role: string }) => message.role === 'user');
    expect(Array.isArray(lastUser.content)).toBe(true);
    const imagePart = lastUser.content.find((part: { type: string }) => part.type === 'image');
    expect(imagePart.source).toEqual({ type: 'url', value: CHAT_DISPLAY, mimeType: 'image/jpeg' });
    expect(imagePart.metadata.anywear.imageId).toBe(CHAT_IMAGE);
    expect(JSON.stringify(body)).not.toMatch(/base64|data:image/);

    const uploadUrlCall = calls.find((call) => call.url.endsWith('/images/upload-url'))!;
    expect(new Headers(uploadUrlCall.init?.headers).get('authorization')).toBe('Bearer access-token');
    expect(new Headers(uploadUrlCall.init?.headers).get('x-anywear-client-version')).toBeTruthy();
    const s3Call = calls.find((call) => call.url === S3_URL)!;
    expect(new Headers(s3Call.init?.headers).get('authorization')).toBeNull();
    expect((s3Call.init?.body as FormData).get('key')).toBe('chat-attachments/u/res.jpg');
    expect((s3Call.init?.body as FormData).get('file')).toBeInstanceOf(File);
    const confirmCall = calls.find((call) => call.url.endsWith('/images/upload'))!;
    expect(new Headers(confirmCall.init?.headers).get('idempotency-key')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Preview coat\.jpg/ }));
    const preview = await screen.findByAltText('Preview of coat.jpg');
    expect(preview.getAttribute('src')).toBe(CHAT_DISPLAY);
  });

  it('shows inline errors for an unsupported type and never uploads the rejected file', async () => {
    stubImageDecoding();
    const { calls } = chatImageFetch();
    render(<StylistConversationHarness />);

    await pickImage('anim.gif', 'image/gif');

    await waitFor(() => expect(screen.getByText(/not accepted|Unsupported image type\. Attach a JPEG, PNG or WebP image\./)).toBeInTheDocument());
    expect(calls.some((call) => call.url.includes('/images/'))).toBe(false);
    expect(screen.queryByRole('button', { name: /Preview anim\.gif/ })).toBeNull();
    expect(screen.getByRole('textbox', { name: 'Message input' })).not.toBeDisabled();
  });

  it('names the quota message when upload-url answers 409 image_quota_exceeded and keeps the draft editable', async () => {
    stubImageDecoding();
    const { calls } = chatImageFetch();
    const original = globalThis.fetch;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/images/upload-url')) return json({ error: 'image_quota_exceeded' }, 409);
      return original(input, init);
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<StylistConversationHarness />);

    await pickImage();
    await screen.findByRole('button', { name: /Preview coat\.jpg/ });
    await sendTurn('Try adding this.');
    await waitFor(() => expect(screen.getByText(/You have reached the chat image limit \(200 images or 2 GiB\)/)).toBeInTheDocument());
    // A failed attachment blocks the official Send control until Retry/Remove.
    const retry = await screen.findByRole('button', { name: 'Retry' });
    const composer = screen.getByRole('textbox', { name: 'Message input' });
    expect(composer).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Send message' })).toBeDisabled();
    expect(calls.some((call) => call.url.endsWith('/chat') && call.init?.method === 'POST')).toBe(false);

    // Retry re-adds the same file as a pending attachment, which re-enables Send.
    fireEvent.click(retry);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull());
    fireEvent.change(composer, { target: { value: 'Try adding this again.' } });
    expect(await screen.findByRole('button', { name: 'Send message' })).toBeEnabled();
  });

  it('keeps text chat working with no attachment control and an explanation when capabilities say image input is unavailable', async () => {
    const { fetchMock } = chatImageFetch({ capabilityAvailable: false });
    render(<StylistConversationHarness />);

    await waitFor(() => expect(screen.getByText(/Image attachments are unavailable: this deployment does not have image input configured\. Text chat still works\./)).toBeInTheDocument());
    const addAttachment = screen.queryByRole('button', { name: 'Add Attachment' });
    expect(addAttachment).not.toBeNull();
    expect(addAttachment).toBeDisabled();

    await sendTurn('Hello without an image.');
    await waitFor(() => expect(screen.getByText('Added.')).toBeInTheDocument());
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/images/'))).toBe(false);
  });

  function addGateParkStream(): Response {
    return sse([
      event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` }),
      event(2, { type: 'TEXT_MESSAGE_START', messageId: 'a1', role: 'assistant' }),
      event(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'a1', delta: 'I can add that coat.' }),
      event(4, { type: 'TEXT_MESSAGE_END', messageId: 'a1' }),
      event(5, { type: 'TOOL_CALL_START', toolCallId: 'call-add', toolCallName: 'add_wardrobe_item' }),
      event(6, { type: 'TOOL_CALL_ARGS', toolCallId: 'call-add', delta: JSON.stringify({ imageId: CHAT_IMAGE }) }),
      event(7, { type: 'TOOL_CALL_END', toolCallId: 'call-add' }),
      event(8, {
        type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#1`,
        outcome: {
          type: 'interrupt',
          interrupts: [{
            id: 'approval-add', reason: 'tool_call', message: 'approval required for add_wardrobe_item',
            toolCallId: 'call-add', expiresAt: '2030-01-01T00:00:00.000Z',
            responseSchema: {
              type: 'object', properties: { approved: { type: 'boolean' } }, required: ['approved'],
            },
          }],
        },
      }),
    ]);
  }

  function addedStream(): Response {
    return sse([
      event(20, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#2` }),
      event(21, { type: 'TEXT_MESSAGE_START', messageId: 'a2', role: 'assistant' }),
      event(22, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'a2', delta: 'Added to your wardrobe.' }),
      event(23, { type: 'TEXT_MESSAGE_END', messageId: 'a2' }),
      event(24, {
        type: 'ACTIVITY_SNAPSHOT', messageId: 'a2:image', activityType: 'anywear.image', replace: true,
        content: { version: 1, images: [{ imageId: WARDROBE_IMAGE, itemId: 'item-new', name: 'New Wool Coat' }] },
      }),
      event(25, { type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#2`, outcome: { type: 'success' } }),
    ]);
  }

  it('renders the official ToolFallback Allow/Deny for add_wardrobe_item and after Allow shows the new wardrobe image beside the intact user attachment', async () => {
    stubImageDecoding();
    let posts = 0;
    const { calls } = chatImageFetch({
      chatReply: () => { posts += 1; return posts === 1 ? addGateParkStream() : addedStream(); },
      canonicalMessages: () => (posts >= 2
        ? [
          { run_id: RUN, message: { id: `history:${RUN}:1`, role: 'assistant', content: 'Added to your wardrobe.' } },
          {
            run_id: RUN,
            message: {
              id: `history:${RUN}:1:image`,
              role: 'activity',
              activityType: 'anywear.image',
              content: { version: 1, images: [{ imageId: WARDROBE_IMAGE, itemId: 'item-new', name: 'New Wool Coat' }] },
            },
          },
        ]
        : []),
    });
    render(<StylistConversationHarness />);

    await pickImage();
    await screen.findByRole('button', { name: /Preview coat\.jpg/ });
    await sendTurn('Add this coat to my wardrobe.');

    await waitFor(() => expect(screen.getByRole('button', { name: 'Allow' })).toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Deny' })).toBeInTheDocument();
    expect(screen.getByText('approval required for add_wardrobe_item')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Preview coat\.jpg/ })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Allow' }));
    await waitFor(() => expect(document.querySelector('[data-slot="aui_assistant-message-pending"]')).toBeNull());
    await waitFor(() => expect(screen.getByText('Added to your wardrobe.')).toBeInTheDocument());
    await waitFor(() => expect(screen.getByText('New Wool Coat')).toBeInTheDocument());
    const images = [...document.querySelectorAll('[data-slot="aui_assistant-message-root"] img')];
    expect(images.some((image) => image.getAttribute('src') === WARDROBE_DISPLAY)).toBe(true);
    // The user's original chat attachment is still painted with its own signed URL.
    expect(screen.getByRole('button', { name: /Preview coat\.jpg/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Preview coat\.jpg/ }));
    expect((await screen.findByAltText('Preview of coat.jpg')).getAttribute('src')).toBe(CHAT_DISPLAY);
    expect(calls.some((call) => call.url.endsWith('/images/urls')
      && JSON.parse(String(call.init?.body)).imageIds.includes(WARDROBE_IMAGE))).toBe(true);

    const postBodies = calls
      .filter((call) => call.url.endsWith('/chat') && call.init?.method === 'POST')
      .map((call) => JSON.parse(String(call.init?.body)));
    expect(postBodies[1].resume).toEqual([
      { interruptId: 'approval-add', status: 'resolved', payload: { approved: true } },
    ]);
    expect(postBodies[1].forwardedProps.turnId).toBe(postBodies[0].forwardedProps.turnId);
    expect(postBodies[0].messages.some((message: { role: string }) => message.role === 'tool')).toBe(false);
  });

  it('sends the official {approved:false} resume on Deny, creates no wardrobe image, and keeps the user attachment', async () => {
    stubImageDecoding();
    let posts = 0;
    const { calls } = chatImageFetch({
      chatReply: () => {
        posts += 1;
        return posts === 1 ? addGateParkStream() : successStream(20, 'Understood, I will not add it.');
      },
      canonicalMessages: () => (posts >= 2
        ? [{ run_id: RUN, message: { id: `history:${RUN}:1`, role: 'assistant', content: 'Understood, I will not add it.' } }]
        : []),
    });
    render(<StylistConversationHarness />);

    await pickImage();
    await screen.findByRole('button', { name: /Preview coat\.jpg/ });
    await sendTurn('Add this coat to my wardrobe.');

    fireEvent.click(await screen.findByRole('button', { name: 'Deny' }));
    await waitFor(() => expect(document.querySelector('[data-slot="aui_assistant-message-pending"]')).toBeNull());
    await waitFor(() => expect(screen.getByText('Understood, I will not add it.')).toBeInTheDocument());

    const postBodies = calls
      .filter((call) => call.url.endsWith('/chat') && call.init?.method === 'POST')
      .map((call) => JSON.parse(String(call.init?.body)));
    expect(postBodies[1].resume).toEqual([
      { interruptId: 'approval-add', status: 'resolved', payload: { approved: false } },
    ]);
    expect(postBodies[1].resume[0].status).not.toBe('cancelled');
    expect(calls.some((call) => call.url.endsWith('/images/urls')
      && (JSON.parse(String(call.init?.body)).imageIds as string[]).includes(WARDROBE_IMAGE))).toBe(false);
    expect(document.querySelector('[data-slot="aui_assistant-message-root"] img')).toBeNull();
    expect(screen.getByRole('button', { name: /Preview coat\.jpg/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull();
  });
  it('hydrates the admitted user message of a live park MESSAGES_SNAPSHOT before the official snapshot import, so the bubble keeps a usable image URL', async () => {
    stubImageDecoding();
    let snapshotUserId = '';
    chatImageFetch({
      chatReply: (body) => {
        const messages = (body as { messages: Array<{ role: string; id: string }> }).messages;
        const lastUser = [...messages].reverse().find((message) => message.role === 'user')!;
        snapshotUserId = lastUser.id;
        return sse([
          event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` }),
          event(2, {
            type: 'MESSAGES_SNAPSHOT',
            messages: [
              {
                id: snapshotUserId,
                role: 'user',
                content: [
                  { type: 'text', text: 'Add this coat to my wardrobe.' },
                  {
                    type: 'image',
                    source: { type: 'url', value: `anywear-image:${CHAT_IMAGE}`, mimeType: 'image/jpeg' },
                    metadata: { anywear: { imageId: CHAT_IMAGE } },
                  },
                ],
              },
              {
                id: 'a1',
                role: 'assistant',
                content: 'I can add that coat.',
                toolCalls: [{ id: 'call-add', type: 'function', function: { name: 'add_wardrobe_item', arguments: JSON.stringify({ imageId: CHAT_IMAGE }) } }],
              },
            ],
          }),
          event(3, {
            type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#1`,
            outcome: {
              type: 'interrupt',
              interrupts: [{
                id: 'approval-add', reason: 'tool_call', message: 'approval required for add_wardrobe_item',
                toolCallId: 'call-add', expiresAt: '2030-01-01T00:00:00.000Z',
                responseSchema: { type: 'object', properties: { approved: { type: 'boolean' } }, required: ['approved'] },
              }],
            },
          }),
        ]);
      },
    });
    render(<StylistConversationHarness />);
    await pickImage();
    await screen.findByRole('button', { name: /Preview coat\.jpg/ });
    await sendTurn('Add this coat to my wardrobe.');

    await waitFor(() => expect(screen.getByRole('button', { name: 'Allow' })).toBeInTheDocument());
    // The snapshot replaced the optimistic message in place by its wire id (no duplicate bubble).
    expect(document.querySelectorAll('[data-slot="aui_user-message-root"]')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: /Preview (coat\.jpg|image)/ }));
    const dialogImage = await screen.findByAltText(/Preview of (coat\.jpg|image)/);
    expect(dialogImage.getAttribute('src')).toBe(CHAT_DISPLAY);
    expect(dialogImage.getAttribute('src')).not.toContain('anywear-image:');
  });

  it('restores the composer text and uploaded attachment after an admission 422 image_unavailable refusal, shows the image reason and lets the draft be sent again', async () => {
    stubImageDecoding();
    let posts = 0;
    const { calls } = chatImageFetch({
      chatReply: () => {
        posts += 1;
        return posts === 1
          ? json({ error: 'image_unavailable', detail: 'one or more image references are unavailable' }, 422)
          : successStream(20, 'Added.');
      },
    });
    render(<StylistConversationHarness />);
    await pickImage();
    await screen.findByRole('button', { name: /Preview coat\.jpg/ });
    await sendTurn('Add this coat.');

    await waitFor(() => expect(screen.getByText('The message could not be sent. Image unavailable.')).toBeInTheDocument());
    // The official composer restored the whole draft, not just the text.
    expect(screen.getByRole('textbox', { name: 'Message input' })).toHaveValue('Add this coat.');
    const composerRoot = document.querySelector('.aui-composer-root');
    expect(composerRoot?.querySelector('[aria-label="Preview coat.jpg"]')).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Send message' })).toBeEnabled();
    expect(posts).toBe(1);

    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await waitFor(() => expect(screen.getByText('Added.')).toBeInTheDocument());
    expect(posts).toBe(2);
    const chatBodies = calls
      .filter((call) => call.url.endsWith('/chat') && call.init?.method === 'POST')
      .map((call) => JSON.parse(String(call.init?.body)));
    const resentUser = [...chatBodies[1].messages].reverse().find((message: { role: string }) => message.role === 'user');
    expect(resentUser.content.find((part: { type: string }) => part.type === 'text')?.text).toBe('Add this coat.');
    expect(resentUser.content.find((part: { type: string }) => part.type === 'image')?.metadata.anywear.imageId).toBe(CHAT_IMAGE);
    // The stale refusal banner cleared once the retried run started.
    expect(screen.queryByText('The message could not be sent. Image unavailable.')).toBeNull();
  });

  it.each([
    ['image_reference_invalid', 'The message could not be sent. The image reference is invalid.'],
    ['image_input_unavailable', 'The message could not be sent. Image input is unavailable: the vision model is not configured. Text chat still works.'],
  ] as const)('names %s in the banner and restores the text draft', async (code, message) => {
    chatImageFetch({ chatReply: () => json({ error: code, detail: 'refused by the Agent' }, 422) });
    render(<StylistConversationHarness />);
    await sendTurn('Hello with an image.');
    await waitFor(() => expect(screen.getByText(message)).toBeInTheDocument());
    expect(screen.getByRole('textbox', { name: 'Message input' })).toHaveValue('Hello with an image.');
    expect(screen.getByRole('button', { name: 'Send message' })).toBeEnabled();
  });

  it('restores a text draft and names the image service when admission answers 503 image_service_unavailable', async () => {
    chatImageFetch({ chatReply: () => json({ error: 'image_service_unavailable', detail: 'unavailable' }, 503) });
    render(<StylistConversationHarness />);
    await sendTurn('Please look at this.');
    await waitFor(() => expect(screen.getByText('Image unavailable: the image service is unavailable right now. Your draft is still here; try sending again.')).toBeInTheDocument());
    expect(screen.getByRole('textbox', { name: 'Message input' })).toHaveValue('Please look at this.');
    expect(screen.getByRole('button', { name: 'Send message' })).toBeEnabled();
  });
});

describe('StylistPage — conversation-wide image history reload (#500)', () => {
  const CHAT_IMAGE = '33333333-3333-4333-8333-333333333333';
  const WARDROBE_IMAGE = '66666666-6666-4666-8666-666666666666';
  const CDN = 'https://cdn.anywear.test';
  const CHAT_DISPLAY = `${CDN}/chat-display.webp`;
  const WARDROBE_DISPLAY = `${CDN}/wardrobe-display.webp`;

  function historyImageFetch(options: {
    readonly pages: (url: string, init?: RequestInit) => Response;
    readonly journal: () => Response;
    readonly status: string;
    readonly approvals?: unknown[];
  }) {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, init });
      if (init?.method === 'POST' && url.endsWith('/images/urls')) {
        const ids = (JSON.parse(String(init.body)) as { imageIds: string[] }).imageIds;
        return json({
          items: ids.map((imageId) => {
            if (imageId === CHAT_IMAGE) return { imageId, status: 'ok', urls: { original: `${CDN}/chat-original.jpg`, display: CHAT_DISPLAY } };
            if (imageId === WARDROBE_IMAGE) return { imageId, status: 'ok', urls: { original: `${CDN}/wardrobe-original.jpg`, display: WARDROBE_DISPLAY } };
            return { imageId, status: 'unavailable' };
          }),
        });
      }
      if (url.endsWith('/chat/capabilities')) return json(CAPABILITIES);
      if (url.includes('/chat/threads/')) return options.pages(url, init);
      if (url.includes('/chat/runs/')) {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) return options.journal();
        return json({ replacement: { version: 1, kind: 'ordinary', target: null }, run_id: RUN, status: options.status, terminal: false, last_seq: 9, events: [] });
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: options.approvals ?? [] });
      throw new Error(`unexpected ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    return { fetchMock, calls };
  }

  function imageUserMessage(id: string, text: string, imageId: string) {
    return {
      id,
      role: 'user',
      content: [
        { type: 'text', text },
        { type: 'image', source: { type: 'url', value: `anywear-image:${imageId}`, mimeType: 'image/jpeg' }, metadata: { anywear: { imageId } } },
      ],
    };
  }

  function historyImageActivity(id: string, imageId: string, name: string) {
    return { id, role: 'activity', activityType: 'anywear.image', content: { version: 1, images: [{ imageId, itemId: `item-${imageId}`, name }] } };
  }

  it('pages the conversation history, excludes the current run, prepends prior runs, re-signs on reload and never persists a signed URL', async () => {
    seedRun();
    clearChatImageUrlCache();
    const historyUrls: string[] = [];
    const pages = (url: string) => {
      historyUrls.push(url);
      if (url.includes('after=cursor-1')) {
        return json({
          thread_id: THREAD,
          messages: [
            // A duplicate across the page boundary is deduped by (run_id, message.id).
            { run_id: 'run-1', message: { id: 'history:r1:0', role: 'assistant', content: 'Here is your coat.' } },
            { run_id: 'run-0', message: { id: 'history:r0:0', role: 'assistant', content: 'Old reply.' } },
          ],
          next_cursor: null,
        });
      }
      return json({
        thread_id: THREAD,
        messages: [
          { run_id: 'run-1', message: imageUserMessage('u1', 'Show my coat', CHAT_IMAGE) },
          { run_id: 'run-1', message: { id: 'history:r1:0', role: 'assistant', content: 'Here is your coat.' } },
          { run_id: 'run-1', message: historyImageActivity('history:r1:0:image', WARDROBE_IMAGE, 'Wool Coat') },
          // This run is the current durableRunId: it must come from the journal, not history.
          { run_id: RUN, message: { id: `history:${RUN}:0`, role: 'assistant', content: 'SHOULD NOT SHOW' } },
        ],
        next_cursor: 'cursor-1',
      });
    };
    const { calls } = historyImageFetch({
      pages,
      status: 'succeeded',
      journal: () => sse([
        event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` }),
        event(2, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm-current', delta: 'Current reply.' }),
        event(3, { type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#1`, outcome: { type: 'success' } }),
      ]),
    });

    render(<StylistConversationHarness />);

    await waitFor(() => expect(screen.getByText('Current reply.')).toBeInTheDocument());
    expect(screen.getByText('Show my coat')).toBeInTheDocument();
    expect(screen.getByText('Here is your coat.')).toBeInTheDocument();
    expect(screen.getByText('Old reply.')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText('Wool Coat')).toBeInTheDocument());
    expect(screen.getByText('Wool Coat')).toBeInTheDocument();
    expect(screen.queryByText('SHOULD NOT SHOW')).toBeNull();
    expect(historyUrls.filter((url) => url.includes('/chat/threads/')).length).toBe(2);
    expect(historyUrls[1]).toContain('after=cursor-1');

    const text = document.body.textContent ?? '';
    expect(text.indexOf('Show my coat')).toBeLessThan(text.indexOf('Here is your coat.'));
    expect(text.indexOf('Here is your coat.')).toBeLessThan(text.indexOf('Old reply.'));
    expect(text.indexOf('Old reply.')).toBeLessThan(text.indexOf('Current reply.'));

    // The prior user image hydrated to its signed display URL through the official preview.
    fireEvent.click(screen.getByRole('button', { name: 'Preview image' }));
    expect((await screen.findByAltText('Preview of image')).getAttribute('src')).toBe(CHAT_DISPLAY);
    expect(document.querySelector('[data-slot="anywear-image-item"] img')?.getAttribute('src')).toBe(WARDROBE_DISPLAY);
    expect(calls.some((call) => call.url.endsWith('/images/urls')
      && JSON.parse(String(call.init?.body)).imageIds.includes(CHAT_IMAGE)
      && JSON.parse(String(call.init?.body)).imageIds.includes(WARDROBE_IMAGE))).toBe(true);

    // Signed display URLs live only in memory; the persisted chat pointer holds none.
    expect(JSON.stringify(localStorage)).not.toContain(CDN);
    expect(localStorage.getItem('anywear-chat')).not.toContain('https://');

    // Route re-entry (a fresh mount) re-signs through /images/urls and restores the same sender order.
    cleanup();
    clearChatImageUrlCache();
    const callsBeforeReload = calls.length;
    render(<StylistConversationHarness />);
    await waitFor(() => expect(screen.getByText('Current reply.')).toBeInTheDocument());
    await waitFor(() => expect(screen.getByText('Wool Coat')).toBeInTheDocument());
    expect(screen.getByText('Show my coat')).toBeInTheDocument();
    expect(screen.getByText('Old reply.')).toBeInTheDocument();
    expect(calls.slice(callsBeforeReload).some((call) => call.url.endsWith('/images/urls'))).toBe(true);
    expect(historyUrls.filter((url) => url.includes('/chat/threads/')).length).toBe(4);
  });

  it('shows prior runs from history plus the current parked snapshot with its user image, activity and approval gate', async () => {
    seedRun();
    clearChatImageUrlCache();
    const parkSnapshot = sse([
      event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` }),
      event(2, {
        type: 'MESSAGES_SNAPSHOT',
        messages: [
          imageUserMessage('u2', 'Add my coat', CHAT_IMAGE),
          {
            id: 'a1', role: 'assistant', content: 'I can add it.',
            toolCalls: [{ id: 'call-add', type: 'function', function: { name: 'add_wardrobe_item', arguments: JSON.stringify({ imageId: CHAT_IMAGE }) } }],
          },
          historyImageActivity('a1:image', WARDROBE_IMAGE, 'Wool Coat'),
        ],
      }),
      event(3, {
        type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#1`,
        outcome: {
          type: 'interrupt',
          interrupts: [{
            id: 'approval-add', reason: 'tool_call', message: 'approval required for add_wardrobe_item',
            toolCallId: 'call-add', expiresAt: '2030-01-01T00:00:00.000Z',
          }],
        },
      }),
    ]);
    const { calls } = historyImageFetch({
      pages: () => json({
        thread_id: THREAD,
        messages: [
          { run_id: 'run-1', message: { id: 'history:r1:0', role: 'assistant', content: 'Earlier reply.' } },
          {
            run_id: RUN,
            message: imageUserMessage('u2', 'Add my coat', CHAT_IMAGE),
            occurrence_id: `user:${RUN}:0`,
          },
          { run_id: RUN, message: { id: `history:${RUN}:0`, role: 'assistant', content: 'SHOULD NOT SHOW' } },
        ],
        next_cursor: null,
      }),
      journal: () => parkSnapshot,
      status: 'waiting_approval',
      approvals: [{ id: 'approval-add', run_id: RUN, tool_name: 'add_wardrobe_item', args_hash: 'h', expires_at: '2030-01-01T00:00:00.000Z' }],
    });

    render(<StylistConversationHarness />);

    await waitFor(() => expect(screen.getByText('Earlier reply.')).toBeInTheDocument());
    expect(screen.getByText('I can add it.')).toBeInTheDocument();
    expect(screen.getByText('Add my coat')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Allow' })).toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Deny' })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText('Wool Coat')).toBeInTheDocument());
    expect(document.querySelector('[data-slot="anywear-image-item"] img')?.getAttribute('src')).toBe(WARDROBE_DISPLAY);
    expect(screen.getByRole('button', { name: 'Preview image' })).toBeInTheDocument();
    expect(screen.queryByText('SHOULD NOT SHOW')).toBeNull();
    expect(calls.some((call) => call.url.includes('/chat/threads/'))).toBe(true);
    expect(calls.some((call) => call.url.endsWith('/chat/approvals'))).toBe(true);
    expect(calls.some((call) => call.url.endsWith('/chat') && call.init?.method === 'POST')).toBe(false);
  });
});

describe('StylistPage — user-image unavailable state and image warm reattach (#500 round 2)', () => {
  const CHAT_IMAGE = '33333333-3333-4333-8333-333333333333';
  const WARDROBE_IMAGE = '66666666-6666-4666-8666-666666666666';
  const CDN = 'https://cdn.anywear.test';
  const CHAT_DISPLAY = `${CDN}/chat-display.webp`;
  const WARDROBE_DISPLAY = `${CDN}/wardrobe-display.webp`;

  function imageUserMessage(id: string, text: string, imageId: string) {
    return {
      id,
      role: 'user',
      content: [
        { type: 'text', text },
        { type: 'image', source: { type: 'url', value: `anywear-image:${imageId}`, mimeType: 'image/jpeg' }, metadata: { anywear: { imageId } } },
      ],
    };
  }

  function imageActivity(id: string, imageId: string, name: string) {
    return { id, role: 'activity', activityType: 'anywear.image', content: { version: 1, images: [{ imageId, itemId: `item-${imageId}`, name }] } };
  }

  it('shows the explicit Image unavailable placeholder with Retry for an unsignable user image after reload, and resolves only that image', async () => {
    seedRun();
    clearChatImageUrlCache();
    let chatImageAvailable = false;
    const urlCalls: string[][] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST' && url.endsWith('/images/urls')) {
        const ids = (JSON.parse(String(init.body)) as { imageIds: string[] }).imageIds;
        urlCalls.push(ids);
        return json({
          items: ids.map((imageId) => {
            if (imageId === CHAT_IMAGE) {
              return chatImageAvailable
                ? { imageId, status: 'ok', urls: { original: CHAT_DISPLAY, display: CHAT_DISPLAY } }
                : { imageId, status: 'unavailable' };
            }
            if (imageId === WARDROBE_IMAGE) {
              return { imageId, status: 'ok', urls: { original: WARDROBE_DISPLAY, display: WARDROBE_DISPLAY } };
            }
            return { imageId, status: 'unavailable' };
          }),
        });
      }
      if (url.endsWith('/chat/capabilities')) return json(CAPABILITIES);
      if (url.includes('/chat/threads/')) {
        return json({
          thread_id: THREAD,
          messages: [
            { run_id: 'run-prior', message: imageUserMessage('u1', 'Show my coat', CHAT_IMAGE) },
            { run_id: 'run-prior', message: { id: 'history:prior:0', role: 'assistant', content: 'Here is your coat.' } },
            { run_id: 'run-prior', message: imageActivity('history:prior:0:image', WARDROBE_IMAGE, 'Wool Coat') },
            { run_id: RUN, message: { id: `history:${RUN}:1`, role: 'assistant', content: 'Current reply.' } },
          ],
          next_cursor: null,
        });
      }
      if (url.includes('/chat/runs/')) {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) {
          return sse([
            event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` }),
            event(2, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm-current', delta: 'Current reply.' }),
            event(3, { type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#1`, outcome: { type: 'success' } }),
          ]);
        }
        return json({ replacement: { version: 1, kind: 'ordinary', target: null }, run_id: RUN, status: 'succeeded', terminal: true, last_seq: 3, events: [] });
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<StylistConversationHarness />);

    await waitFor(() => expect(screen.getByText('Current reply.')).toBeInTheDocument());
    await waitFor(() => expect(screen.getByText('Wool Coat')).toBeInTheDocument());
    await waitFor(() => expect(screen.getByText('Image unavailable')).toBeInTheDocument());

    const userRoot = document.querySelector('[data-slot="aui_user-message-root"]');
    expect(userRoot?.textContent).toContain('Show my coat');
    expect(userRoot?.textContent).toContain('Image unavailable');
    // The unresolved user attachment is gone; no broken attachment <img> remains in the bubble.
    expect(userRoot?.querySelector('img')).toBeNull();
    // The other, signable image is still painted from fresh signed URLs.
    expect(document.querySelector('[data-slot="anywear-image-item"] img')?.getAttribute('src')).toBe(WARDROBE_DISPLAY);
    expect(screen.getAllByRole('button', { name: 'Retry' })).toHaveLength(1);
    const retry = screen.getByRole('button', { name: 'Retry' });
    const callsBeforeRetry = urlCalls.length;

    chatImageAvailable = true;
    fireEvent.click(retry);

    await waitFor(() => expect(
      document.querySelector('[data-slot="aui_user-message-root"] [data-slot="anywear-user-image"] img')?.getAttribute('src'),
    ).toBe(CHAT_DISPLAY));
    expect(screen.queryByText('Image unavailable')).toBeNull();
    expect(screen.getByText('Show my coat')).toBeInTheDocument();
    expect(screen.getByText('Wool Coat')).toBeInTheDocument();
    expect(urlCalls.length).toBeGreaterThan(callsBeforeRetry);
    // Retry re-requests POST /images/urls for only that user imageId.
    expect(urlCalls[urlCalls.length - 1]).toEqual([CHAT_IMAGE]);
    expect(JSON.stringify(localStorage)).not.toContain(CDN);
  });

  it('cold-rebuilds on a warm suffix with image rows, merges without duplicates or loss, and does not refetch thread history', async () => {
    clearChatImageUrlCache();
    useChatStore.setState({ thinkingVisible: true, threadId: THREAD, durableRunId: null, turnId: 'turn-1' });
    let phase: 'prefix' | 'full' = 'prefix';
    let historyCalls = 0;
    const afterSeqCalls: number[] = [];
    let capturedUser: { id: string; role: string } | undefined;

    const journalPrefix = () => [
      event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` }),
      event(2, {
        type: 'CUSTOM', name: 'anywear.user_message',
        value: {
          message: {
            id: capturedUser!.id,
            role: 'user',
            content: [
              { type: 'text', text: 'Add this coat.' },
              { type: 'image', source: { type: 'url', value: `anywear-image:${CHAT_IMAGE}`, mimeType: 'image/jpeg' }, metadata: { anywear: { imageId: CHAT_IMAGE } } },
            ],
          },
        },
      }),
      event(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'a1', delta: 'Here is your coat.' }),
    ];
    const warmSuffix = () => [
      event(4, {
        type: 'ACTIVITY_SNAPSHOT', messageId: 'a1:image', activityType: 'anywear.image', replace: true,
        content: { version: 1, images: [{ imageId: WARDROBE_IMAGE, itemId: 'item-w', name: 'Wool Coat' }] },
      }),
      event(5, { type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#1`, outcome: { type: 'success' } }),
    ];

    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') {
        if (url.endsWith('/images/urls')) {
          const ids = (JSON.parse(String(init.body)) as { imageIds: string[] }).imageIds;
          return json({
            items: ids.map((imageId) => {
              if (imageId === CHAT_IMAGE) return { imageId, status: 'ok', urls: { original: CHAT_DISPLAY, display: CHAT_DISPLAY } };
              if (imageId === WARDROBE_IMAGE) return { imageId, status: 'ok', urls: { original: WARDROBE_DISPLAY, display: WARDROBE_DISPLAY } };
              return { imageId, status: 'unavailable' };
            }),
          });
        }
        if (url.endsWith('/chat')) {
          const body = JSON.parse(String(init.body)) as { messages: Array<{ role: string; id: string }> };
          capturedUser = [...body.messages].reverse().find((message) => message.role === 'user');
          const encoder = new TextEncoder();
          let errored = false;
          const stream = new ReadableStream({
            start(controller) {
              controller.enqueue(encoder.encode(`data: ${JSON.stringify(event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` }))}\n\n`));
            },
            pull(controller) {
              if (errored) return;
              errored = true;
              controller.error(new TypeError('network connection dropped'));
            },
          });          return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
        }
        throw new Error(`unexpected POST ${url}`);
      }
      if (url.endsWith('/chat/capabilities')) return json(CAPABILITIES);
      if (url.includes('/chat/threads/')) {
        historyCalls += 1;
        return json({
          thread_id: THREAD,
          messages: [
            {
              run_id: RUN,
              message: {
                id: capturedUser!.id,
                role: 'user',
                content: [
                  { type: 'text', text: 'Add this coat.' },
                  {
                    type: 'image',
                    source: { type: 'url', value: `anywear-image:${CHAT_IMAGE}`, mimeType: 'image/jpeg' },
                    metadata: { anywear: { imageId: CHAT_IMAGE } },
                  },
                ],
              },
              occurrence_id: `user:${RUN}:0`,
            },
            ...(phase === 'full'
              ? [{ run_id: RUN, message: { id: `history:${RUN}:1`, role: 'assistant', content: 'Here is your coat.' } }]
              : []),
          ],
          next_cursor: null,
        });
      }
      if (url.includes('/chat/runs/')) {
        const accept = new Headers(init?.headers).get('accept') ?? '';
        if (accept.includes('text/event-stream')) {
          const after = Number(new URL(url).searchParams.get('after_seq') ?? '0');
          afterSeqCalls.push(after);
          if (after === 0) return sse(phase === 'full' ? [...journalPrefix(), ...warmSuffix()] : journalPrefix());
          if (after === 3) {
            phase = 'full';
            return sse(warmSuffix());
          }
          throw new Error(`unexpected after_seq ${after}`);
        }
        return json({
          replacement: { version: 1, kind: 'ordinary', target: null },
          run_id: RUN,
          status: phase === 'full' ? 'succeeded' : 'running',
          terminal: phase === 'full',
          last_seq: phase === 'full' ? 5 : 3,
          events: [],
        });
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<StylistConversationHarness />);

    // The saved conversation reads the thread history once on this cold mount.
    await waitFor(() => expect(historyCalls).toBe(1));
    await sendTurn('Add this coat.');

    await waitFor(() => expect(screen.getByText('Connection lost.')).toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole('button', { name: /Preview image/ })).toBeInTheDocument());
    expect(screen.getByText('Here is your coat.')).toBeInTheDocument();
    expect(afterSeqCalls).toEqual([0]);

    fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));

    await waitFor(() => expect(screen.getByText('Wool Coat')).toBeInTheDocument());
    expect(screen.queryByText('Connection lost.')).toBeNull();
    expect(screen.getByText('Here is your coat.')).toBeInTheDocument();
    expect(screen.getByText('Add this coat.')).toBeInTheDocument();
    expect(document.querySelectorAll('[data-slot="aui_user-message-root"]')).toHaveLength(1);
    // The runtime's failed-attempt bubble stays; the committed reply is not duplicated.
    expect(screen.getAllByText('Here is your coat.')).toHaveLength(1);
    expect(document.querySelectorAll('[data-slot="anywear-image-item"]')).toHaveLength(1);
    expect(document.querySelector('[data-slot="anywear-image-item"] img')?.getAttribute('src')).toBe(WARDROBE_DISPLAY);
    expect(screen.getByRole('button', { name: /Preview image/ })).toBeInTheDocument();
    expect(screen.queryByText('Image unavailable')).toBeNull();
    const text = document.body.textContent ?? '';
    expect(text.indexOf('Add this coat.')).toBeLessThan(text.indexOf('Here is your coat.'));
    expect(text.indexOf('Here is your coat.')).toBeLessThan(text.indexOf('Wool Coat'));

    // #528: every applyRead/terminal reconciliation rebuilds from the full
    // canonical history read; the thread may therefore be read more than once.
    expect(afterSeqCalls).toContain(3);
    expect(afterSeqCalls.filter((after) => after === 0).length).toBeGreaterThanOrEqual(2);
    expect(historyCalls).toBeGreaterThanOrEqual(2);
    expect(fetchMock.mock.calls.filter(([url]) => String(url).includes('/chat/threads/')).length)
      .toBeGreaterThanOrEqual(2);
  });
});

describe('StylistPage — live parked snapshot with an unresolved user image (#500 round 3)', () => {
  const CHAT_IMAGE = '33333333-3333-4333-8333-333333333333';
  const WARDROBE_IMAGE = '66666666-6666-4666-8666-666666666666';
  const CDN = 'https://cdn.anywear.test';
  const CHAT_DISPLAY = `${CDN}/chat-display.webp`;
  const WARDROBE_DISPLAY = `${CDN}/wardrobe-display.webp`;

  it('replaces an uncached, unsignable snapshot user image with Image unavailable + Retry before paint and re-signs on Retry', async () => {
    clearChatImageUrlCache();
    let chatAvailable = false;
    let sentUser: { id: string; role: string; content: unknown } | null = null;
    const urlCalls: string[][] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') {
        if (url.endsWith('/images/urls')) {
          const ids = (JSON.parse(String(init.body)) as { imageIds: string[] }).imageIds;
          urlCalls.push(ids);
          return json({
            items: ids.map((imageId) => {
              if (imageId === CHAT_IMAGE) {
                return chatAvailable
                  ? { imageId, status: 'ok', urls: { original: CHAT_DISPLAY, display: CHAT_DISPLAY } }
                  : { imageId, status: 'unavailable' };
              }
              if (imageId === WARDROBE_IMAGE) {
                return { imageId, status: 'ok', urls: { original: WARDROBE_DISPLAY, display: WARDROBE_DISPLAY } };
              }
              return { imageId, status: 'unavailable' };
            }),
          });
        }
        if (url.endsWith('/chat')) {
          const body = JSON.parse(String(init.body)) as { messages: Array<{ role: string; id: string }> };
          const user = [...body.messages].reverse().find((message) => message.role === 'user')!;
          sentUser = {
            id: user.id,
            role: 'user',
            content: [
              { type: 'text', text: 'Show my coat.' },
              {
                type: 'image',
                source: { type: 'url', value: `anywear-image:${CHAT_IMAGE}`, mimeType: 'image/jpeg' },
                metadata: { anywear: { imageId: CHAT_IMAGE } },
              },
            ],
          };
          return sse([
            event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` }),
            event(2, {
              type: 'MESSAGES_SNAPSHOT',
              messages: [
                {
                  id: user.id,
                  role: 'user',
                  content: [
                    { type: 'text', text: 'Show my coat.' },
                    {
                      type: 'image',
                      source: { type: 'url', value: `anywear-image:${CHAT_IMAGE}`, mimeType: 'image/jpeg' },
                      metadata: { anywear: { imageId: CHAT_IMAGE } },
                    },
                  ],
                },
                {
                  id: 'a1',
                  role: 'assistant',
                  content: 'Here is your coat.',
                  toolCalls: [{ id: 'call-add', type: 'function', function: { name: 'add_wardrobe_item', arguments: JSON.stringify({ imageId: CHAT_IMAGE }) } }],
                },
                {
                  id: 'a1:image',
                  role: 'activity',
                  activityType: 'anywear.image',
                  content: { version: 1, images: [{ imageId: WARDROBE_IMAGE, itemId: 'item-w', name: 'Other Wardrobe Item' }] },
                },
              ],
            }),
            event(3, {
              type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#1`,
              outcome: {
                type: 'interrupt',
                interrupts: [{
                  id: 'approval-add', reason: 'tool_call', message: 'approval required for add_wardrobe_item',
                  toolCallId: 'call-add', expiresAt: '2030-01-01T00:00:00.000Z',
                  responseSchema: { type: 'object', properties: { approved: { type: 'boolean' } }, required: ['approved'] },
                }],
              },
            }),
          ]);
        }
        throw new Error(`unexpected POST ${url}`);
      }
      if (url.endsWith('/chat/capabilities')) return json(CAPABILITIES);
      if (url.includes('/chat/threads/')) {
        return json({
          thread_id: THREAD,
          messages: sentUser === null ? [] : [{ run_id: RUN, message: sentUser, occurrence_id: `user:${RUN}:0` }],
          next_cursor: null,
        });
      }
      if (url.includes('/chat/runs/')) {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) {
          return sse([
            event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` }),
            event(2, {
              type: 'MESSAGES_SNAPSHOT',
              messages: [
                sentUser,
                {
                  id: 'a1',
                  role: 'assistant',
                  content: 'Here is your coat.',
                  toolCalls: [{ id: 'call-add', type: 'function', function: { name: 'add_wardrobe_item', arguments: JSON.stringify({ imageId: CHAT_IMAGE }) } }],
                },
                {
                  id: 'a1:image',
                  role: 'activity',
                  activityType: 'anywear.image',
                  content: { version: 1, images: [{ imageId: WARDROBE_IMAGE, itemId: 'item-w', name: 'Other Wardrobe Item' }] },
                },
              ],
            }),
            event(3, {
              type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#1`,
              outcome: {
                type: 'interrupt',
                interrupts: [{
                  id: 'approval-add', reason: 'tool_call', message: 'approval required for add_wardrobe_item',
                  toolCallId: 'call-add', expiresAt: '2030-01-01T00:00:00.000Z',
                  responseSchema: { type: 'object', properties: { approved: { type: 'boolean' } }, required: ['approved'] },
                }],
              },
            }),
          ]);
        }
        return json({ replacement: { version: 1, kind: 'ordinary', target: null }, run_id: RUN, status: 'waiting_approval', terminal: false, last_seq: 3, events: [] });
      }
      if (url.endsWith('/chat/approvals')) {
        return json({ approvals: [{ id: 'approval-add', run_id: RUN, tool_name: 'add_wardrobe_item', args_hash: 'h', expires_at: '2030-01-01T00:00:00.000Z' }] });
      }
      throw new Error(`unexpected GET ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<StylistConversationHarness />);

    await sendTurn('Show my coat.');

    // Live park: the gate arrives through the official ToolFallback seam.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Allow' })).toBeInTheDocument());
    // With an empty URL cache and signing unavailable the snapshot user image is
    // reconciled into the explicit placeholder (not a broken attachment tile).
    await waitFor(() => expect(screen.getByText('Image unavailable')).toBeInTheDocument());
    const userRoot = document.querySelector('[data-slot="aui_user-message-root"]');
    expect(userRoot?.textContent).toContain('Show my coat.');
    expect(userRoot?.textContent).toContain('Image unavailable');
    expect(userRoot?.querySelector('img')).toBeNull();
    const retry = screen.getByRole('button', { name: 'Retry' });
    expect(screen.getAllByRole('button', { name: 'Retry' })).toHaveLength(1);

    // Text and the other (signable) activity image stay intact.
    expect(screen.getByText('Here is your coat.')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText('Other Wardrobe Item')).toBeInTheDocument());
    expect(document.querySelector('[data-slot="anywear-image-item"] img')?.getAttribute('src')).toBe(WARDROBE_DISPLAY);
    // #528: the canonical read re-hydrates the Option B user image occurrence
    // through the Service; the answer was unavailable, so no signed URL exists
    // and the explicit placeholder is shown until Retry re-signs it.
    expect(urlCalls.flat()).toContain(CHAT_IMAGE);
    expect(document.querySelector('[data-slot="anywear-user-image"] img')).toBeNull();
    expect(screen.getByText('Here is your coat.')).toBeInTheDocument();

    chatAvailable = true;
    fireEvent.click(retry);

    await waitFor(() => expect(
      document.querySelector('[data-slot="aui_user-message-root"] [data-slot="anywear-user-image"] img')?.getAttribute('src'),
    ).toBe(CHAT_DISPLAY));
    expect(screen.queryByText('Image unavailable')).toBeNull();
    expect(screen.getByText('Show my coat.')).toBeInTheDocument();
    expect(screen.getByText('Here is your coat.')).toBeInTheDocument();
    expect(screen.getByText('Other Wardrobe Item')).toBeInTheDocument();
    expect(document.querySelector('[data-slot="anywear-image-item"] img')?.getAttribute('src')).toBe(WARDROBE_DISPLAY);
    // Retry re-requests only the one unresolved user imageId.
    expect(urlCalls[urlCalls.length - 1]).toEqual([CHAT_IMAGE]);
    expect(JSON.stringify(localStorage)).not.toContain(CDN);
  });
});

describe('StylistPage — ordinary pending terminal-success recovery (I+B acceptance)', () => {
  it.skip('keeps a live ordinary pending success retryable across canonical failures and clears it only after canonical success', async () => {
  // Retired in the no-fallback revision: delivered whole-reply Refresh/pending-replacement presentation is not a #517 layer surface.
    let posts = 0;
    let resumed = false;
    let canonicalReads = 0;
    let canonicalFailuresRemaining = 0;
    const journalAfterSeqs: number[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST' && url.endsWith('/chat')) {
        posts += 1;
        if (posts === 1) return parkStream();
        resumed = true;
        canonicalFailuresRemaining = 2;
        return successStream(20, 'Done.');
      }
      if (url.endsWith('/chat/capabilities')) return json(CAPABILITIES);
      if (url.includes('/chat/threads/')) {
        canonicalReads += 1;
        if (canonicalFailuresRemaining > 0) {
          canonicalFailuresRemaining -= 1;
          return json({ error: 'unavailable' }, 503);
        }
        return json({
          thread_id: THREAD,
          messages: resumed
            ? [{ run_id: RUN, message: { id: `history:${RUN}:1`, role: 'assistant', content: 'Done.' } }]
            : [],
          next_cursor: null,
        });
      }
      if (url.includes('/chat/runs/')) {
        const accept = new Headers(init?.headers).get('accept') ?? '';
        const after = Number(new URL(url).searchParams.get('after_seq') ?? '0');
        if (accept.includes('text/event-stream')) {
          journalAfterSeqs.push(after);
          if (after === 0) return resumed ? successStream(20, 'Done.') : parkStream();
          return sse([]);
        }
        return json({
          replacement: { version: 1, kind: 'ordinary', target: null },
          run_id: RUN,
          status: resumed ? 'succeeded' : 'waiting_approval',
          terminal: resumed,
          last_seq: resumed ? 24 : 5,
          events: [],
        });
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected request ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistConversationHarness />);
    await sendTurn('Try that coat on.');
    fireEvent.click(await screen.findByRole('button', { name: 'Allow' }));
    await waitFor(() => expect(posts).toBe(2));

    await waitFor(() => expect(screen.getByText('Connection lost.')).toBeInTheDocument());
    expect(screen.getByText('Done.')).toBeInTheDocument();
    expect(document.querySelector('[data-slot="aui_assistant-message-pending"]')).not.toBeNull();
    expect(screen.queryByRole('button', { name: 'Copy' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Reconnect' })).toBeInTheDocument();
    expect(canonicalReads).toBe(1);

    // The first Reconnect replays no unread wire events because the live
    // success already advanced the cursor. Its terminal JSON status and the
    // canonical read still determine the outcome: this second 503 must leave
    // the pending slot, disconnected banner and Reconnect available.
    fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
    await waitFor(() => expect(canonicalReads).toBe(2));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.getByText('Connection lost.')).toBeInTheDocument();
    expect(screen.getByText('Done.')).toBeInTheDocument();
    expect(document.querySelector('[data-slot="aui_assistant-message-pending"]')).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Reconnect' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Copy' })).toBeNull();
    expect(journalAfterSeqs).toContain(24);

    // Only the third authoritative canonical read/import succeeds and clears
    // the pending classification and failed transport banner.
    fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
    await waitFor(() => expect(
      document.querySelector('[data-slot="aui_assistant-message-pending"]'),
    ).toBeNull());
    await waitFor(() => expect(screen.getByText('Done.')).toBeInTheDocument());
    await waitFor(() => expect(screen.queryByText('Connection lost.')).toBeNull());
    expect(screen.queryByRole('button', { name: 'Reconnect' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Copy' })).toBeInTheDocument();
    expect(document.querySelectorAll('[data-slot="aui_assistant-message-root"][data-role="assistant"]'))
      .toHaveLength(1);
    expect(canonicalReads).toBe(3);
    expect(useChatStore.getState().durableRunId).toBe(RUN);
  });

  it.skip('recovers a cold-reopened ordinary pending success after canonical failures and clears it on authoritative import', async () => {
  // Retired in the no-fallback revision: delivered whole-reply Refresh/pending-replacement presentation is not a #517 layer surface.
    seedRun();
    const prefix = [
      event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` }),
      event(2, {
        type: 'CUSTOM',
        name: 'anywear.user_message',
        value: {
          message: { id: 'cold-user', role: 'user', content: 'Reloaded pending question.' },
        },
      }),
      event(3, { type: 'TEXT_MESSAGE_START', messageId: 'cold-reply', role: 'assistant' }),
      event(4, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'cold-reply', delta: 'Cold pending answer.' }),
    ];
    const suffix = [
      event(5, { type: 'TEXT_MESSAGE_END', messageId: 'cold-reply' }),
      event(6, {
        type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#1`, outcome: { type: 'success' },
      }),
    ];
    let terminal = false;
    let canonicalReads = 0;
    let canonicalFailuresRemaining = 0;
    let releaseWarm: (() => void) | null = null;
    const warmGate = new Promise<void>((resolve) => { releaseWarm = resolve; });
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') throw new Error('a cold reopen must not POST');
      if (url.endsWith('/chat/capabilities')) return json(CAPABILITIES);
      if (url.includes('/chat/threads/')) {
        canonicalReads += 1;
        if (terminal && canonicalFailuresRemaining > 0) {
          canonicalFailuresRemaining -= 1;
          return json({ error: 'unavailable' }, 503);
        }
        return json({
          thread_id: THREAD,
          messages: terminal
            ? [{
              run_id: RUN,
              message: { id: `history:${RUN}:1`, role: 'assistant', content: 'Cold pending answer.' },
            }]
            : [],
          next_cursor: null,
        });
      }
      if (url.includes('/chat/runs/')) {
        const accept = new Headers(init?.headers).get('accept') ?? '';
        const after = Number(new URL(url).searchParams.get('after_seq') ?? '0');
        if (accept.includes('text/event-stream')) {
          if (after === 0) return sse(terminal ? [...prefix, ...suffix] : prefix);
          if (after === 4) {
            if (!terminal) {
              terminal = true;
              canonicalFailuresRemaining = 2;
              await warmGate;
            }
            return sse(suffix);
          }
          return sse([]);
        }
        return json({
          replacement: { version: 1, kind: 'ordinary', target: null },
          run_id: RUN,
          status: terminal ? 'succeeded' : 'running',
          terminal,
          last_seq: terminal ? 6 : 4,
          events: [],
        });
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected request ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistConversationHarness />);
    await waitFor(() => expect(
      document.querySelector('[data-slot="aui_assistant-message-pending"]'),
    ).not.toBeNull());
    expect(screen.getByText('Cold pending answer.')).toBeInTheDocument();
    expect(screen.getByText('Reloaded pending question.')).toBeInTheDocument();
    expect(screen.queryByText('Connection lost.')).toBeNull();
    expect(canonicalReads).toBe(1);

    releaseWarm!();
    await waitFor(() => expect(screen.getByText('Connection lost.')).toBeInTheDocument());
    expect(screen.getByText('Cold pending answer.')).toBeInTheDocument();
    expect(document.querySelector('[data-slot="aui_assistant-message-pending"]')).not.toBeNull();
    expect(screen.queryByRole('button', { name: 'Copy' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Reconnect' })).toBeInTheDocument();
    expect(canonicalReads).toBe(2);

    // Reconnect with the terminal cursor already applied must still consult
    // the authoritative terminal status and retry canonical import. A second
    // failed canonical read leaves the pending slot, banner and retry action
    // in place instead of clearing the failure or resetting the generic view.
    fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
    await waitFor(() => expect(canonicalReads).toBe(3));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.getByText('Connection lost.')).toBeInTheDocument();
    expect(screen.getByText('Cold pending answer.')).toBeInTheDocument();
    expect(document.querySelector('[data-slot="aui_assistant-message-pending"]')).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Reconnect' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Copy' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
    await waitFor(() => expect(
      document.querySelector('[data-slot="aui_assistant-message-pending"]'),
    ).toBeNull());
    await waitFor(() => expect(screen.getByText('Cold pending answer.')).toBeInTheDocument());
    await waitFor(() => expect(screen.queryByText('Connection lost.')).toBeNull());
    expect(screen.queryByRole('button', { name: 'Reconnect' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Copy' })).toBeInTheDocument();
    expect(screen.getAllByText('Cold pending answer.')).toHaveLength(1);
    expect(screen.getAllByText('Reloaded pending question.')).toHaveLength(1);
    expect(document.querySelectorAll('[data-slot="aui_assistant-message-root"][data-role="assistant"]'))
      .toHaveLength(1);
    expect(canonicalReads).toBe(4);
  });

  it.skip('keeps a cold-reopened RUN_ERROR recovery retryable until canonical cleanup confirms the failure', async () => {
  // Retired in the no-fallback revision: delivered whole-reply Refresh/pending-replacement presentation is not a #517 layer surface.
    seedRun();
    const prefix = [
      event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` }),
      event(2, {
        type: 'CUSTOM',
        name: 'anywear.user_message',
        value: {
          message: { id: 'run-error-user', role: 'user', content: 'Retry this question.' },
        },
      }),
      event(3, { type: 'TEXT_MESSAGE_START', messageId: 'run-error-reply', role: 'assistant' }),
      event(4, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'run-error-reply', delta: 'Partial failed answer.' }),
    ];
    const terminal = [
      event(5, {
        type: 'RUN_ERROR',
        code: 'model_error',
        message: 'provider failed: stream connection fetch reset',
      }),
    ];
    let terminalNow = false;
    let canonicalReads = 0;
    let canonicalFailuresRemaining = 0;
    let releaseWarm: (() => void) | null = null;
    const warmGate = new Promise<void>((resolve) => { releaseWarm = resolve; });
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') throw new Error('a cold reopen must not POST');
      if (url.endsWith('/chat/capabilities')) return json(CAPABILITIES);
      if (url.includes('/chat/threads/')) {
        canonicalReads += 1;
        if (terminalNow && canonicalFailuresRemaining > 0) {
          canonicalFailuresRemaining -= 1;
          return json({ error: 'unavailable' }, 503);
        }
        return json({ thread_id: THREAD, messages: [], next_cursor: null });
      }
      if (url.includes('/chat/runs/')) {
        const accept = new Headers(init?.headers).get('accept') ?? '';
        const after = Number(new URL(url).searchParams.get('after_seq') ?? '0');
        if (accept.includes('text/event-stream')) {
          if (after === 0) return sse(terminalNow ? [...prefix, ...terminal] : prefix);
          if (after === 4) {
            if (!terminalNow) {
              terminalNow = true;
              canonicalFailuresRemaining = 1;
              await warmGate;
            }
            return sse(terminal);
          }
          return sse([]);
        }
        return json({
          replacement: { version: 1, kind: 'ordinary', target: null },
          run_id: RUN,
          status: terminalNow ? 'failed' : 'running',
          terminal: terminalNow,
          last_seq: terminalNow ? 5 : 4,
          events: [],
        });
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected request ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistConversationHarness />);
    await waitFor(() => expect(
      document.querySelector('[data-slot="aui_assistant-message-pending"]'),
    ).not.toBeNull());
    expect(screen.getByText('Partial failed answer.')).toBeInTheDocument();
    expect(screen.getByText('Retry this question.')).toBeInTheDocument();
    expect(screen.queryByText('Connection lost.')).toBeNull();
    expect(canonicalReads).toBe(1);

    releaseWarm!();
    // RUN_ERROR plus a failed canonical cleanup is read uncertainty, not the
    // authoritative failed banner: keep the pending slot and Reconnect usable.
    await waitFor(() => expect(screen.getByText('Connection lost.')).toBeInTheDocument());
    expect(screen.getByText('Partial failed answer.')).toBeInTheDocument();
    expect(document.querySelector('[data-slot="aui_assistant-message-pending"]')).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Reconnect' })).toBeInTheDocument();
    expect(screen.queryByText('The reply failed.')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(canonicalReads).toBe(2);

    // Reconnect retries the pending terminal cleanup from the retained
    // recovery owner. Only a successful canonical read promotes the failed
    // outcome, removes the pending slot and drops its partial assistant text.
    fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
    await waitFor(() => expect(canonicalReads).toBe(3));
    await waitFor(() => expect(
      document.querySelector('[data-slot="aui_assistant-message-pending"]'),
    ).toBeNull());
    await waitFor(() => expect(screen.getByText('The reply failed.')).toBeInTheDocument());
    await waitFor(() => expect(screen.queryByText('Connection lost.')).toBeNull());
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reconnect' })).toBeNull();
    expect(screen.queryByText('Partial failed answer.')).toBeNull();
    expect(screen.getAllByText('Retry this question.')).toHaveLength(1);
    expect(document.querySelectorAll('[data-slot="aui_assistant-message-root"][data-role="assistant"]'))
      .toHaveLength(0);
  });
});

describe('StylistPage — #529 explicit try-on selection revision', () => {
  const SELECTION_CAPABILITIES = {
    ...CAPABILITIES,
    try_on_selection: { version: 1, min_client_version: 24 },
  };
  const VTO_OUTFIT_1 = 'a1111111-1111-4111-8111-111111111111';
  const VTO_OUTFIT_2 = 'b2222222-2222-4222-8222-222222222222';
  const VTO_ITEM_1 = 'c1111111-1111-4111-8111-111111111111';
  const VTO_ITEM_2 = 'c2222222-2222-4222-8222-222222222222';
  const FUTURE = '2030-01-01T00:00:00.000Z';
  const WEEKEND_MEMBERS = [
    { id: VTO_ITEM_1, name: 'White Shirt' },
    { id: VTO_ITEM_2, name: 'Blue Jeans' },
  ];
  const EVENING_MEMBERS = [{ id: VTO_ITEM_1, name: 'White Shirt' }];

  interface VtoGate {
    readonly id: string;
    readonly toolCallId: string;
    readonly message: string;
    readonly args: Record<string, unknown>;
    readonly expiresAt?: string;
    readonly toolName?: string;
  }

  interface VtoServerState {
    gate: VtoGate;
    siblings: readonly VtoGate[];
  }

  function outfitMessage(name: string, members: readonly string[]): string {
    const count = members.length;
    return `Try on saved Outfit "${name}" — ${count} ${count === 1 ? 'garment' : 'garments'}: ${members.join(', ')}. `
      + 'One daily AI credit is the estimated cost when you choose Allow. '
      + 'The virtual try-on starts only when you choose Allow. '
      + 'Nothing is generated or charged without your approval.';
  }

  function garmentsMessage(members: readonly string[]): string {
    const count = members.length;
    return `Try on ${count} selected ${count === 1 ? 'garment' : 'garments'}: ${members.join(', ')}. `
      + 'After you choose Allow, the existing Service reuses a matching saved Outfit if one exists; '
      + 'otherwise it creates and saves a new Outfit, then starts one try-on generation. '
      + 'One daily AI credit is the estimated cost when you choose Allow. '
      + 'The virtual try-on starts only when you choose Allow. '
      + 'Nothing is generated or charged without your approval.';
  }

  function vtoGate(overrides: Partial<VtoGate> = {}): VtoGate {
    return {
      id: 'approval-vto-1',
      toolCallId: 'call-vto',
      message: outfitMessage('Weekend Casual', WEEKEND_MEMBERS.map((member) => member.name)),
      args: { outfit_id: VTO_OUTFIT_1 },
      expiresAt: FUTURE,
      ...overrides,
    };
  }

  function wardrobeItem(id: string, name: string) {
    return {
      id,
      ownerId: 'owner',
      name,
      images: [{ imageId: `image-${id}`, url: 'https://example.test/image' }],
      category: 'Top',
      taggingStatus: 'ready',
      taggingStateVersion: 1,
      taggingErrorCode: null,
      taggingErrorMessage: null,
      weatherTags: null,
      styleAttributes: null,
      isPublic: false,
      imageEmbedding: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      archivedAt: null,
    };
  }

  function outfitOption(
    id: string,
    name: string,
    members: readonly { readonly id: string; readonly name: string }[],
  ) {
    return {
      id,
      userId: 'owner',
      name,
      createdAt: '2026-01-01T00:00:00.000Z',
      wearableItems: members.map((member) => ({
        id: member.id,
        name: member.name,
        category: 'Top',
        images: [{ imageId: `image-${member.id}`, url: 'https://example.test/image' }],
        archivedAt: null,
      })),
    };
  }

  function configureVtoOptions(): void {
    vtoApi.outfits = [
      outfitOption(VTO_OUTFIT_1, 'Weekend Casual', WEEKEND_MEMBERS),
      outfitOption(VTO_OUTFIT_2, 'Evening Look', EVENING_MEMBERS),
    ];
    vtoApi.wardrobe = [
      wardrobeItem(VTO_ITEM_1, 'White Shirt'),
      wardrobeItem(VTO_ITEM_2, 'Blue Jeans'),
    ];
    vtoApi.archived = [];
  }

  function vtoSignalGate(gate: VtoGate): Record<string, unknown> {
    return {
      id: gate.id,
      reason: 'tool_call',
      message: gate.message,
      toolCallId: gate.toolCallId,
      expiresAt: gate.expiresAt ?? FUTURE,
      responseSchema: {
        type: 'object',
        properties: { approved: { type: 'boolean' }, reason: { type: 'string' } },
        required: ['approved'],
      },
    };
  }

  function vtoJournal(state: VtoServerState): Response {
    const all = [state.gate, ...state.siblings];
    return sse([
      event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` }),
      event(2, {
        type: 'MESSAGES_SNAPSHOT',
        messages: [
          { id: 'u-vto', role: 'user', content: 'Try on my Weekend Casual outfit.' },
          {
            id: 'a-vto',
            role: 'assistant',
            content: 'Let me check your selection.',
            toolCalls: all.map((gate) => ({
              id: gate.toolCallId,
              type: 'function',
              function: { name: gate.toolName ?? 'start_vto', arguments: JSON.stringify(gate.args) },
            })),
          },
        ],
      }),
      event(3, {
        type: 'RUN_FINISHED',
        threadId: THREAD,
        runId: `${RUN}#1`,
        outcome: { type: 'interrupt', interrupts: all.map(vtoSignalGate) },
      }),
    ]);
  }

  function vtoColdFetch(
    state: VtoServerState,
    revision?: (body: Record<string, unknown>) => Response | Promise<Response>,
  ) {
    return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      if (method === 'POST' && url.includes('/selection')) {
        if (revision === undefined) throw new Error('unexpected selection revision');
        return revision(JSON.parse(String(init?.body)) as Record<string, unknown>);
      }
      const auxiliary = auxiliaryRead(url, init);
      if (auxiliary !== null) return auxiliary;
      const accept = new Headers(init?.headers).get('accept') ?? '';
      if (url.includes('/chat/runs/')) {
        if (accept.includes('text/event-stream')) return vtoJournal(state);
        return json({
          replacement: { version: 1, kind: 'ordinary', target: null },
          run_id: RUN,
          status: 'waiting_approval',
          terminal: false,
          last_seq: 3,
          events: [],
        });
      }
      if (url.endsWith('/chat/approvals')) {
        return json({
          approvals: [state.gate, ...state.siblings].map((gate) => approval(gate.id)),
        });
      }
      throw new Error(`unexpected request: ${method} ${url}`);
    });
  }

  function revisionSummary(
    gate: VtoGate,
    kind: 'outfit' | 'garments',
    name: string | null,
    items: readonly { readonly id: string; readonly name: string }[],
  ) {
    return {
      kind,
      outfit_name: kind === 'outfit' ? name : null,
      outfit_display_name: kind === 'outfit' ? name : null,
      items: items.map((item) => ({
        id: item.id,
        name: item.name,
        display_name: item.name,
        category: 'Top',
        archived: false,
        has_image: true,
      })),
      item_count: items.length,
      reuse: kind === 'outfit' ? 'saved_outfit' : 'existing_or_new_outfit',
      credit_cost: 'one daily AI credit',
      message: gate.message,
    };
  }

  function revisionResponse(gate: VtoGate, summary: unknown): Response {
    return json({
      approval_id: gate.id,
      tool_call_id: gate.toolCallId,
      summary,
      credit_cost: 'one daily AI credit',
      expires_at: gate.expiresAt ?? FUTURE,
      last_seq: 5,
    });
  }

  const summaryGroups = () => screen.queryAllByRole('group', { name: 'Try-on selection summary' });

  it('shows the app-owned summary for a current explicit gate and nothing for a legacy {} gate', async () => {
    seedRun();
    testCapabilities = SELECTION_CAPABILITIES;
    configureVtoOptions();
    const explicit = vtoGate();
    vi.stubGlobal('fetch', vtoColdFetch({ gate: explicit, siblings: [] }));
    render(<StylistConversationHarness />);

    const summary = await screen.findByRole('group', { name: 'Try-on selection summary' });
    expect(within(summary).getByText(explicit.message)).toBeInTheDocument();
    expect(within(summary).getByText('Waiting for your decision')).toBeInTheDocument();
    expect(within(summary).getByText(/one daily AI credit/i)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Change selection' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Allow' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Deny' })).toBeInTheDocument();

    cleanup();
    vi.stubGlobal('fetch', vtoColdFetch({
      gate: vtoGate({ id: 'approval-legacy', message: 'approval required for start_vto', args: {} }),
      siblings: [],
    }));
    render(<StylistConversationHarness />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Allow' })).toBeInTheDocument());
    expect(summaryGroups()).toHaveLength(0);
    expect(screen.queryByRole('button', { name: 'Change selection' })).toBeNull();
  });

  const closedCapabilities: Array<[string, unknown]> = [
    ['missing', CAPABILITIES],
    ['wrong-version', { ...CAPABILITIES, try_on_selection: { version: 2, min_client_version: 24 } }],
    ['below-minimum', { ...CAPABILITIES, try_on_selection: { version: 1, min_client_version: 25 } }],
    ['malformed', { ...CAPABILITIES, try_on_selection: { version: 1, min_client_version: '24' } }],
  ];
  it.each(closedCapabilities)(
    'fails closed for a %s try_on_selection capability while official Allow/Deny stays usable',
    async (_label, capabilities) => {
      seedRun();
      testCapabilities = capabilities;
      configureVtoOptions();
      vi.stubGlobal('fetch', vtoColdFetch({ gate: vtoGate(), siblings: [] }));
      render(<StylistConversationHarness />);
      await waitFor(() => expect(screen.getByRole('button', { name: 'Allow' })).toBeInTheDocument());
      expect(screen.getByRole('button', { name: 'Deny' })).toBeInTheDocument();
      expect(summaryGroups()).toHaveLength(0);
      expect(screen.queryByRole('button', { name: 'Change selection' })).toBeNull();
    },
  );

  it('re-reads the current projection after 200, repaints only the new gate, and creates no turn or branch', async () => {
    seedRun();
    testCapabilities = SELECTION_CAPABILITIES;
    configureVtoOptions();
    const gate1 = vtoGate();
    const gate2 = vtoGate({
      id: 'approval-vto-2',
      message: outfitMessage('Evening Look', ['White Shirt']),
    });
    const state: VtoServerState = { gate: gate1, siblings: [] };
    const revisionBodies: unknown[] = [];
    const fetchMock = vtoColdFetch(state, (body) => {
      revisionBodies.push(body);
      state.gate = gate2;
      return revisionResponse(gate2, revisionSummary(gate2, 'outfit', 'Evening Look', EVENING_MEMBERS));
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<StylistConversationHarness />);

    const summary = await screen.findByRole('group', { name: 'Try-on selection summary' });
    expect(within(summary).getByText(gate1.message)).toBeInTheDocument();
    const runtime = lastStylistRuntime();
    expect(runtime).not.toBeNull();
    const before = runtime!.thread.getState().messages.map((message) => message.id);
    const eventReads = () => fetchMock.mock.calls.filter(([input, init]) => (
      String(input).includes('/chat/runs/')
      && (new Headers(init?.headers).get('accept') ?? '').includes('text/event-stream')
    )).length;
    const eventReadsBefore = eventReads();

    fireEvent.click(screen.getByRole('button', { name: 'Change selection' }));
    const dialog = await screen.findByRole('group', { name: 'Change try-on selection' });
    fireEvent.click(within(dialog).getByRole('radio', { name: 'Evening Look, 1 garment' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Update selection' }));

    await waitFor(() => expect(revisionBodies).toHaveLength(1));
    expect(revisionBodies[0]).toEqual({ mode: 'outfit', outfit_id: VTO_OUTFIT_2 });
    await waitFor(() => {
      expect(summaryGroups()).toHaveLength(1);
      expect(summaryGroups()[0]).toHaveTextContent(gate2.message);
    });
    const refreshed = summaryGroups()[0]!;
    expect(refreshed).toHaveAttribute('data-vto-approval-id', 'approval-vto-2');
    await waitFor(() => expect(refreshed).toHaveFocus());
    expect(screen.queryByText(gate1.message)).toBeNull();
    expect(screen.queryByRole('group', { name: 'Change try-on selection' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Allow' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Deny' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: /Style Prompt|base photo|room/i })).toBeNull();
    expect(screen.queryByText(/Style Prompt/)).toBeNull();
    expect(document.querySelector('[data-slot="stylist-vto-selection-status"]'))
      .toHaveTextContent('Selection updated. Review the new try-on summary, then choose Allow or Deny.');

    const after = runtime!.thread.getState().messages.map((message) => message.id);
    expect(after).toEqual(before);
    expect(runtime!.thread.getState().messages.filter((message) => message.role === 'user'))
      .toHaveLength(0);
    expect(document.querySelectorAll('[data-slot="aui_assistant-message-root"][data-role="assistant"]'))
      .toHaveLength(1);
    expect(document.querySelector('.aui-branch-picker-root')).toBeNull();
    expect(document.querySelector('[data-slot="aui_branch-picker-root"]')).toBeNull();
    expect(runtime!.unstable_getPendingInterrupts().map((interrupt) => interrupt.id))
      .toEqual(['approval-vto-2']);
    expect(fetchMock.mock.calls.filter(([input, init]) => (
      String(input).endsWith('/chat') && init?.method === 'POST'
    ))).toHaveLength(0);
    expect(eventReads()).toBeGreaterThan(eventReadsBefore);
    expect(fetchMock.mock.calls.filter(([input, init]) => (
      String(input).includes('/chat/threads/') && (init?.method ?? 'GET') !== 'GET'
    ))).toHaveLength(0);
  });

  it('reconciles a 409 by re-reading the projection and accepting only the server winner', async () => {
    seedRun();
    testCapabilities = SELECTION_CAPABILITIES;
    configureVtoOptions();
    const gate1 = vtoGate();
    const winner = vtoGate({
      id: 'approval-vto-winner',
      message: outfitMessage('Evening Look', ['White Shirt']),
    });
    const state: VtoServerState = { gate: gate1, siblings: [] };
    const fetchMock = vtoColdFetch(state, () => {
      state.gate = winner;
      return json({ error: 'selection_conflict', reason: 'approval_superseded' }, 409);
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<StylistConversationHarness />);
    await screen.findByRole('group', { name: 'Try-on selection summary' });

    fireEvent.click(screen.getByRole('button', { name: 'Change selection' }));
    const dialog = await screen.findByRole('group', { name: 'Change try-on selection' });
    fireEvent.click(within(dialog).getByRole('radio', { name: 'Evening Look, 1 garment' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Update selection' }));

    await waitFor(() => {
      expect(summaryGroups()).toHaveLength(1);
      expect(summaryGroups()[0]).toHaveTextContent(winner.message);
    });
    await waitFor(() => expect(summaryGroups()[0]).toHaveFocus());
    expect(screen.queryByText(gate1.message)).toBeNull();
    expect(screen.queryByRole('group', { name: 'Change try-on selection' })).toBeNull();
    expect(document.querySelector('[data-slot="stylist-vto-selection-status"]'))
      .toHaveTextContent('This try-on proposal changed. The latest proposal is shown.');
    const runtime = lastStylistRuntime();
    expect(runtime!.unstable_getPendingInterrupts().map((interrupt) => interrupt.id))
      .toEqual(['approval-vto-winner']);
    expect(screen.getByRole('button', { name: 'Allow' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Deny' })).toBeEnabled();
  });

  it('reconciles a lost revision response by re-reading and showing only the server state', async () => {
    seedRun();
    testCapabilities = SELECTION_CAPABILITIES;
    configureVtoOptions();
    const gate1 = vtoGate();
    const winner = vtoGate({
      id: 'approval-vto-3',
      message: garmentsMessage(['Blue Jeans', 'White Shirt']),
      args: { wearable_item_ids: [VTO_ITEM_2, VTO_ITEM_1] },
    });
    const state: VtoServerState = { gate: gate1, siblings: [] };
    const fetchMock = vtoColdFetch(state, () => {
      state.gate = winner;
      throw new TypeError('network dropped');
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<StylistConversationHarness />);
    await screen.findByRole('group', { name: 'Try-on selection summary' });

    fireEvent.click(screen.getByRole('button', { name: 'Change selection' }));
    const dialog = await screen.findByRole('group', { name: 'Change try-on selection' });
    fireEvent.click(within(dialog).getByRole('tab', { name: 'Garments' }));
    fireEvent.click(await within(dialog).findByRole('checkbox', { name: 'White Shirt' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Update selection' }));

    await waitFor(() => {
      expect(summaryGroups()).toHaveLength(1);
      expect(summaryGroups()[0]).toHaveTextContent(winner.message);
    });
    await waitFor(() => expect(summaryGroups()[0]).toHaveFocus());
    expect(screen.queryByText(gate1.message)).toBeNull();
    expect(screen.queryByRole('group', { name: 'Change try-on selection' })).toBeNull();
    expect(document.querySelector('[data-slot="stylist-vto-selection-status"]'))
      .toHaveTextContent('We couldn’t confirm the change. The latest try-on proposal is shown.');
    const runtime = lastStylistRuntime();
    expect(runtime!.unstable_getPendingInterrupts().map((interrupt) => interrupt.id))
      .toEqual(['approval-vto-3']);
    // The lost response never decided anything: the official generic receipt
    // is absent and the new gate still offers Allow/Deny + Change selection.
    expect(screen.queryByText('Approved by user')).toBeNull();
    expect(screen.getByRole('button', { name: 'Allow' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Change selection' })).toBeEnabled();
  });

  it('cold reload shows only the current gate while a same-run sibling gate stays untouched', async () => {
    seedRun();
    testCapabilities = SELECTION_CAPABILITIES;
    configureVtoOptions();
    const current = vtoGate({
      id: 'approval-vto-current',
      message: outfitMessage('Evening Look', ['White Shirt']),
    });
    const sibling: VtoGate = {
      id: 'approval-vto-sibling',
      toolCallId: 'call-vto-sibling',
      toolName: 'add_wardrobe_item',
      args: { imageId: 'image-1' },
      message: 'approval required for add_wardrobe_item',
    };
    vi.stubGlobal('fetch', vtoColdFetch({ gate: current, siblings: [sibling] }));
    render(<StylistConversationHarness />);

    await waitFor(() => expect(summaryGroups()).toHaveLength(1));
    expect(summaryGroups()[0]).toHaveTextContent(current.message);
    expect(screen.queryByText(vtoGate().message)).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Allow' })).toHaveLength(2);
    expect(screen.getAllByRole('button', { name: 'Deny' })).toHaveLength(2);
    expect(screen.getAllByRole('button', { name: 'Change selection' })).toHaveLength(1);
    expect(screen.getByText(sibling.message)).toBeInTheDocument();
    const runtime = lastStylistRuntime();
    const parts = runtime!.thread.getState().messages.flatMap((message) => (
      message.role === 'assistant' ? message.content : []
    ));
    const siblingPart = parts.find((part) => (
      part.type === 'tool-call' && part.toolCallId === 'call-vto-sibling'
    ));
    expect(siblingPart?.type === 'tool-call' ? siblingPart.approval?.id : undefined)
      .toBe('approval-vto-sibling');
    const currentPart = parts.find((part) => (
      part.type === 'tool-call' && part.toolCallId === 'call-vto'
    ));
    expect(currentPart?.type === 'tool-call' ? currentPart.approval?.id : undefined)
      .toBe('approval-vto-current');
  });

  it('gives an expired gate no live summary, picker or official decision control', async () => {
    seedRun();
    testCapabilities = SELECTION_CAPABILITIES;
    vi.stubGlobal('fetch', vtoColdFetch({
      gate: vtoGate({ expiresAt: '2000-01-01T00:00:00.000Z' }),
      siblings: [],
    }));
    render(<StylistConversationHarness />);
    await waitFor(() => expect(screen.getByText('Let me check your selection.')).toBeInTheDocument());
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(summaryGroups()).toHaveLength(0);
    expect(screen.queryByRole('button', { name: 'Change selection' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Deny' })).toBeNull();
  });

  it('re-reads the current projection at expiry so the mounted gate loses official Allow/Deny too', async () => {
    seedRun();
    testCapabilities = SELECTION_CAPABILITIES;
    configureVtoOptions();
    const expiring = vtoGate({ expiresAt: new Date(Date.now() + 300).toISOString() });
    const fetchMock = vtoColdFetch({ gate: expiring, siblings: [] });
    vi.stubGlobal('fetch', fetchMock);
    render(<StylistConversationHarness />);

    await waitFor(() => expect(screen.getByRole('button', { name: 'Allow' })).toBeInTheDocument());
    expect(summaryGroups()).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Change selection' })).toBeInTheDocument();
    const eventReads = () => fetchMock.mock.calls.filter(([input, init]) => (
      String(input).includes('/chat/runs/')
      && (new Headers(init?.headers).get('accept') ?? '').includes('text/event-stream')
    )).length;
    const readsBefore = eventReads();

    // The expiry timer asks the authoritative journal again; local history
    // filters the expired interrupt, so the official controls leave as well.
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull(), {
      timeout: 4000,
    });
    expect(screen.queryByRole('button', { name: 'Deny' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Change selection' })).toBeNull();
    expect(summaryGroups()).toHaveLength(0);
    expect(eventReads()).toBeGreaterThan(readsBefore);
    expect(screen.getByText('Let me check your selection.')).toBeInTheDocument();
  });
});
