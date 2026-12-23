// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { fetchAuthSession, signOut } from 'aws-amplify/auth';

vi.mock('aws-amplify/auth', () => ({ fetchAuthSession: vi.fn(), signOut: vi.fn() }));

import StylistConversationHarness from './stylistConversationTestHarness';
import { useChatStore } from '../../store/chatStore';
import { useAuthStore } from '../../store/authStore';

// #528 blocked-state guards: the server advertises `operations.edit` and
// `operations.retry` true in every case here, so only the Client's own state
// (parked approval, parked grant, authoritative pending approval, and a
// Reconnect in flight) can hide the message actions. No refused action creates
// a run: the mock records every POST and none may happen.

const THREAD = '11111111-1111-4111-8111-111111111111';
const RUN = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CURRENT_RUN = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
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

const CAPABILITIES = {
  image_input: { available: false },
  image_output: { max_images_per_message: 4 },
};

const PRIOR = [
  {
    run_id: RUN,
    message: { id: `user:${RUN}:0`, role: 'user', content: 'Earlier question' },
    occurrence_id: `user:${RUN}:0`,
  },
  { run_id: RUN, message: { id: `history:${RUN}:1`, role: 'assistant', content: 'Earlier reply.' } },
];

const CURRENT_USER = {
  run_id: CURRENT_RUN,
  message: { id: `user:${CURRENT_RUN}:0`, role: 'user', content: 'Try that coat on.' },
  occurrence_id: `user:${CURRENT_RUN}:0`,
};

const GATE = {
  id: 'approval-1',
  reason: 'tool_call',
  message: 'approval required for start_vto',
  toolCallId: 'call-1',
  expiresAt: '2030-01-01T00:00:00.000Z',
  responseSchema: {
    type: 'object',
    properties: { approved: { type: 'boolean' }, reason: { type: 'string' } },
    required: ['approved'],
  },
};

const GRANT = {
  id: 'grant-1',
  reason: 'anywear:authorization_required',
  message: 'sign in again',
  expiresAt: '2030-01-01T00:00:00.000Z',
};

function approval(runId = CURRENT_RUN) {
  return {
    id: 'approval-1',
    run_id: runId,
    tool_name: 'start_vto',
    args_hash: 'hash',
    expires_at: '2030-01-01T00:00:00.000Z',
  };
}

function parkedJournal(interrupts: readonly Record<string, unknown>[]): Response {
  const toolCalls = interrupts
    .filter((interrupt) => interrupt.reason === 'tool_call')
    .map((interrupt) => ({
      id: interrupt.toolCallId,
      type: 'function',
      function: { name: 'start_vto', arguments: '{"item":"coat"}' },
    }));
  return sse([
    event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${CURRENT_RUN}#1` }),
    event(2, {
      type: 'MESSAGES_SNAPSHOT',
      messages: [
        { id: 'snapshot-user', role: 'user', content: 'Try that coat on.' },
        {
          id: 'a1', role: 'assistant', content: 'Let me check.',
          ...(toolCalls.length === 0 ? {} : { toolCalls }),
        },
      ],
    }),
    event(3, {
      type: 'RUN_FINISHED', threadId: THREAD, runId: `${CURRENT_RUN}#1`,
      outcome: { type: 'interrupt', interrupts },
    }),
  ]);
}

interface GuardState {
  interrupts: Record<string, unknown>[];
  approvals: unknown[];
  status: string;
  terminal: boolean;
  hangWarm: boolean;
  posts: number;
  postResponse?: () => Response | Promise<Response>;
}

function installGuards(state: GuardState) {
  const historyRevisions: string[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === 'POST') {
      state.posts += 1;
      if (state.postResponse !== undefined) return state.postResponse();
      throw new Error(`an unavailable action must not send: ${url}`);
    }
    if (url.endsWith('/chat/capabilities')) return json(CAPABILITIES);
    if (url.includes('/chat/threads/')) {
      historyRevisions.push('5');
      return json({
        thread_id: THREAD,
        transcript_revision: '5',
        operations: { send: true, edit: true, retry: true },
        messages: [...PRIOR, CURRENT_USER],
        next_cursor: null,
      });
    }
    if (url.includes('/chat/runs/')) {
      if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) {
        if (state.hangWarm) return new Promise<Response>(() => undefined);
        return parkedJournal(state.interrupts);
      }
      return json({
        replacement: { version: 1, kind: 'ordinary', target: null },
        run_id: CURRENT_RUN,
        status: state.status,
        terminal: state.terminal,
        last_seq: 3,
        events: [],
      });
    }
    if (url.endsWith('/chat/approvals')) return json({ approvals: state.approvals });
    throw new Error(`unexpected GET ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  return { fetchMock, historyRevisions };
}

function seedRun(): void {
  useChatStore.setState({
    thinkingVisible: true,
    threadId: THREAD,
    durableRunId: CURRENT_RUN,
    turnId: 'turn-1',
  });
}

/** Edit/Retry must be absent and no action may have sent a run. */
function expectActionsBlocked(state: GuardState): void {
  expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
  expect(document.querySelectorAll('.aui-user-action-edit')).toHaveLength(0);
  expect(document.querySelectorAll('.aui-branch-picker-root')).toHaveLength(0);
  expect(screen.queryByRole('button', { name: 'Refresh' })).toBeNull();
  expect(state.posts).toBe(0);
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

afterEach(() => cleanup());

describe('StylistPage — blocked-state Edit/Retry guards (#528)', () => {
  it('parked on a tool approval: Edit and Retry are absent although operations advertise them; no POST is made', async () => {
    seedRun();
    const state: GuardState = {
      interrupts: [GATE],
      approvals: [approval()],
      status: 'waiting_approval',
      terminal: false,
      hangWarm: false,
      posts: 0,
    };
    const { historyRevisions } = installGuards(state);
    render(<StylistConversationHarness />);

    expect(await screen.findByRole('button', { name: 'Allow' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Deny' })).toBeInTheDocument();
    expectActionsBlocked(state);
    expect(new Set(historyRevisions)).toEqual(new Set(['5']));
  });

  it('parked on a credential grant (awaiting_grant): Edit and Retry are absent and no POST is made', async () => {
    seedRun();
    const state: GuardState = {
      interrupts: [GRANT],
      approvals: [],
      status: 'awaiting_grant',
      terminal: false,
      hangWarm: false,
      posts: 0,
    };
    installGuards(state);
    render(<StylistConversationHarness />);

    expect(await screen.findByRole('button', { name: 'Continue this conversation' })).toBeInTheDocument();
    expect(screen.getByText('This conversation is waiting for you to sign in again.')).toBeInTheDocument();
    expectActionsBlocked(state);
  });

  it('while an approval decision is pending (the resume request is in flight): Edit and Retry are absent', async () => {
    seedRun();
    const state: GuardState = {
      interrupts: [GATE],
      approvals: [approval()],
      status: 'waiting_approval',
      terminal: false,
      hangWarm: false,
      posts: 0,
      postResponse: () => new Promise<Response>(() => undefined),
    };
    installGuards(state);
    render(<StylistConversationHarness />);

    fireEvent.click(await screen.findByRole('button', { name: 'Allow' }));
    await waitFor(() => expect(state.posts).toBe(1));
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(document.querySelectorAll('.aui-user-action-edit')).toHaveLength(0);
    expect(document.querySelectorAll('.aui-branch-picker-root')).toHaveLength(0);
    expect(screen.queryByRole('button', { name: 'Refresh' })).toBeNull();
    // Only the Allow decision's resume was sent; no extra run was created.
    expect(state.posts).toBe(1);
  });

  it('while a Reconnect warm replay is in flight (reconnecting): Edit and Retry are absent', async () => {
    seedRun();
    const state: GuardState = {
      interrupts: [GATE],
      approvals: [approval()],
      status: 'waiting_approval',
      terminal: false,
      hangWarm: false,
      posts: 0,
      postResponse: () => json({ error: 'gateway_timeout' }, 504),
    };
    installGuards(state);
    render(<StylistConversationHarness />);

    fireEvent.click(await screen.findByRole('button', { name: 'Allow' }));
    await waitFor(() => expect(state.posts).toBe(1));
    const reconnect = await screen.findByRole('button', { name: 'Reconnect' });

    // The warm replay hangs; the page is reconnecting until it answers.
    state.hangWarm = true;
    fireEvent.click(reconnect);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(document.querySelectorAll('.aui-user-action-edit')).toHaveLength(0);
    expect(document.querySelectorAll('.aui-branch-picker-root')).toHaveLength(0);
    expect(screen.queryByRole('button', { name: 'Refresh' })).toBeNull();
    // The failed Allow was the only POST; the reconnect attempt sent no run.
    expect(state.posts).toBe(1);
  });
});
