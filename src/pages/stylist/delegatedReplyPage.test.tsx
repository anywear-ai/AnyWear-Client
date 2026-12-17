// @vitest-environment jsdom
//
// #509: the parked reload of a delegated reply through the real `/stylist`
// page. The page wires the official Thread -> app-owned TaskGroup slot and the
// original-child gate context; a reloaded parked snapshot must show the one
// root reply with the task card, and Allow must resume the same durable reply
// with the original approval id in a single resume[] entry.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { fetchAuthSession, signOut } from 'aws-amplify/auth';

vi.mock('aws-amplify/auth', () => ({ fetchAuthSession: vi.fn(), signOut: vi.fn() }));

import StylistPage from './StylistPage';
import { useChatStore } from '../../store/chatStore';
import { useAuthStore } from '../../store/authStore';

const THREAD = '11111111-1111-4111-8111-111111111111';
const RUN = '22222222-2222-4222-8222-222222222222';

function seq(at: number, body: Record<string, unknown>): Record<string, unknown> {
  return { ...body, metadata: { anywear: { seq: at } } };
}

function sse(events: readonly Record<string, unknown>[]): Response {
  return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''), {
    status: 200, headers: { 'content-type': 'text/event-stream' },
  });
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
}

const GATE = {
  id: 'approval-1',
  reason: 'tool_call',
  message: 'approval required for start_vto',
  toolCallId: 'tc-gate',
  expiresAt: '2030-01-01T00:00:00.000Z',
  responseSchema: { type: 'object', properties: { approved: { type: 'boolean' } }, required: ['approved'] },
};

/** The Agent's parked snapshot carries the root task call and the gated child call only. */
const PARKED_SNAPSHOT = [
  { id: 'u1', role: 'user', content: 'show me my clothes' },
  {
    id: 'm1', role: 'assistant', content: 'Let me check your wardrobe.',
    toolCalls: [{ id: 'tc-task', type: 'function', function: { name: 'task', arguments: '{"subagent_type":"wardrobe_scout"}' } }],
  },
  {
    id: 'cm1', role: 'assistant', subagentRunId: 'child-1', content: '',
    toolCalls: [{ id: 'tc-gate', type: 'function', function: { name: 'start_vto', arguments: '{"item":"coat"}' } }],
  },
];

/** The journal's replay of the same park: the root task call, the child linkage, snapshot and interrupt. */
function parkedJournal(): Response {
  return sse([
    seq(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` }),
    seq(2, { type: 'TOOL_CALL_START', toolCallId: 'tc-task', toolCallName: 'task', parentMessageId: 'm1' }),
    seq(3, { type: 'TOOL_CALL_ARGS', toolCallId: 'tc-task', delta: '{"subagent_type":"wardrobe_scout"}' }),
    seq(4, { type: 'TOOL_CALL_END', toolCallId: 'tc-task' }),
    seq(5, {
      type: 'SUBAGENT_STARTED', subagentRunId: 'child-1', name: 'wardrobe_scout',
      parentToolCallId: 'tc-task', parentMessageId: 'm1',
    }),
    seq(6, {
      type: 'TOOL_CALL_START', toolCallId: 'tc-gate', toolCallName: 'start_vto',
      parentMessageId: 'cm1', subagentRunId: 'child-1',
    }),
    seq(7, { type: 'TOOL_CALL_ARGS', toolCallId: 'tc-gate', delta: '{"item":"coat"}', subagentRunId: 'child-1' }),
    seq(8, { type: 'TOOL_CALL_END', toolCallId: 'tc-gate', subagentRunId: 'child-1' }),
    seq(9, { type: 'MESSAGES_SNAPSHOT', messages: PARKED_SNAPSHOT }),
    seq(10, {
      type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#1`,
      outcome: { type: 'interrupt', interrupts: [GATE] },
    }),
  ]);
}

/** The resumed attempt: re-announces the same child, settles its gate and finishes the root reply. */
function resumedStream(): Response {
  return sse([
    seq(20, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#2` }),
    seq(21, {
      type: 'SUBAGENT_STARTED', subagentRunId: 'child-1', name: 'wardrobe_scout',
      parentToolCallId: 'tc-task', parentMessageId: 'm1',
    }),
    seq(22, {
      type: 'TOOL_CALL_RESULT', toolCallId: 'tc-gate', content: '{"started":true}',
      role: 'tool', messageId: 'tc-gate:result', subagentRunId: 'child-1',
    }),
    seq(23, {
      type: 'TEXT_MESSAGE_START', messageId: 'cm2', role: 'assistant', subagentRunId: 'child-1',
    }),
    seq(24, {
      type: 'TEXT_MESSAGE_CONTENT', messageId: 'cm2', delta: 'The virtual try-on is ready.',
      subagentRunId: 'child-1',
    }),
    seq(25, { type: 'TEXT_MESSAGE_END', messageId: 'cm2', subagentRunId: 'child-1' }),
    seq(26, { type: 'SUBAGENT_FINISHED', subagentRunId: 'child-1' }),
    seq(27, {
      type: 'TOOL_CALL_RESULT', toolCallId: 'tc-task', content: 'null',
      role: 'tool', messageId: 'tc-task:result',
    }),
    seq(28, { type: 'TEXT_MESSAGE_START', messageId: 'm2', role: 'assistant' }),
    seq(29, {
      type: 'TEXT_MESSAGE_CONTENT', messageId: 'm2', delta: 'Wear the coat with the boots.',
    }),
    seq(30, { type: 'TEXT_MESSAGE_END', messageId: 'm2' }),
    seq(31, { type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#2`, outcome: { type: 'success' } }),
  ]);
}

interface Call { readonly url: string; readonly init?: RequestInit }

function installParkedFetch(): { calls: Call[]; posts: Record<string, any>[] } {
  const calls: Call[] = [];
  const posts: Record<string, any>[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    if (init?.method === 'POST' && url.endsWith('/chat')) {
      posts.push(JSON.parse(String(init.body)));
      return resumedStream();
    }
    if (url.endsWith('/chat/capabilities')) {
      return json({ image_input: { available: false }, image_output: { max_images_per_message: 4 } });
    }
    if (url.includes('/chat/threads/')) {
      // One canonical row for the current ordinary run marks it as not a
      // replacement; the row itself is excluded as the current run.
      return json({
        thread_id: THREAD,
        messages: [{
          run_id: RUN,
          message: { id: `history:${RUN}:0`, role: 'assistant', content: 'placeholder' },
        }],
        next_cursor: null,
      });
    }
    if (url.includes('/chat/runs/')) {
      if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) return parkedJournal();
      return json({ run_id: RUN, status: 'waiting_approval', terminal: false, last_seq: 10, events: [] });
    }
    if (url.endsWith('/chat/approvals')) {
      return json({
        approvals: [{
          id: 'approval-1', run_id: RUN, tool_name: 'start_vto', args_hash: 'h',
          expires_at: GATE.expiresAt,
        }],
      });
    }
    throw new Error(`unexpected request: ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  return { calls, posts };
}

beforeEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
  useChatStore.setState({ thinkingVisible: true, threadId: THREAD, durableRunId: RUN, turnId: 'turn-1' });
  useAuthStore.setState({ isAuthenticated: true, isSigningOut: false, logoutError: null });
  vi.mocked(fetchAuthSession).mockResolvedValue({
    tokens: { accessToken: { toString: () => 'access-token' } },
  } as never);
  vi.mocked(signOut).mockResolvedValue(undefined);
});

afterEach(() => cleanup());

const card = () => document.querySelector<HTMLElement>('[data-slot="task-card"]')!;
const headerButton = () => card().querySelector<HTMLButtonElement>('button[aria-expanded]')!;

describe('/stylist parked delegated reload (#509)', () => {
  it('rebuilds the parked task card inside the one root reply and resumes the same reply with the original gate id', async () => {
    const { calls, posts } = installParkedFetch();
    render(<StylistPage />);

    // The reloaded parked reply: one assistant message, TaskGroup slot wired
    // through the real page, card Waiting with the official Allow/Deny.
    await waitFor(() => expect(card()).not.toBeNull());
    const roots = () => Array.from(document.querySelectorAll<HTMLElement>('[data-slot="aui_assistant-message-root"]'));
    expect(roots()).toHaveLength(1);
    const root = roots()[0]!;
    expect(root.querySelector('[data-slot="stylist-task-group"]')).not.toBeNull();
    expect(root).toHaveTextContent('Let me check your wardrobe.');
    expect(card()).toHaveAttribute('data-state', 'waiting');
    expect(within(headerButton()).getByText('Waiting for your approval', { exact: true })).toBeInTheDocument();
    expect(headerButton()).toHaveAttribute('aria-expanded', 'false');
    expect(document.querySelector('[data-slot="task-card-transcript"]')).toBeNull();
    expect(screen.getByRole('button', { name: 'Allow' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Deny' })).toBeInTheDocument();

    // The read-only trace has no duplicate of the gate.
    fireEvent.click(headerButton());
    const trace = document.querySelector<HTMLElement>('[data-slot="task-card-transcript"]')!;
    expect(trace).not.toBeNull();
    expect(within(trace).queryByRole('button', { name: 'Allow' })).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Allow' })).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'Allow' }));
    await waitFor(() => expect(posts).toHaveLength(1));

    // The existing resume[] path: ONE entry, the original approval id.
    expect(posts[0].resume).toEqual([
      { interruptId: 'approval-1', status: 'resolved', payload: { approved: true } },
    ]);
    expect(posts[0].threadId).toBe(THREAD);

    await waitFor(() => expect(card()).toHaveAttribute('data-state', 'done'));
    expect(within(headerButton()).getByText('Done', { exact: true })).toBeInTheDocument();
    expect(roots()).toHaveLength(1);
    expect(roots()[0]).toHaveTextContent('Wear the coat with the boots.');
    expect(roots()[0]).toHaveTextContent('Let me check your wardrobe.');
    expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull();
    // The resumed child text stayed inside the task card, never a sibling.
    expect(document.body.textContent).toContain('The virtual try-on is ready.');
    expect(roots()).toHaveLength(1);
    expect(document.querySelectorAll('.aui-assistant-action-bar-root')).toHaveLength(1);
    expect(calls.some((call) => call.url.includes('/chat/runs/'))).toBe(true);
  });
});
