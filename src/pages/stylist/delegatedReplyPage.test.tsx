// @vitest-environment jsdom
//
// #509: the parked reload of a delegated reply through the shared session
// conversation. It wires the official Thread -> app-owned TaskGroup slot and the
// original-child gate context; a reloaded parked snapshot must show the one
// root reply with the task card, and Allow must resume the same durable reply
// with the original approval id in a single resume[] entry.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { fetchAuthSession, signOut } from 'aws-amplify/auth';

vi.mock('aws-amplify/auth', () => ({ fetchAuthSession: vi.fn(), signOut: vi.fn() }));

import StylistConversationHarness from './stylistConversationTestHarness';
import { adoptRebuiltRootReply, currentRootReply } from './stylistHistory';
import type { ThreadMessage, ThreadMessageLike } from '@assistant-ui/react';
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

function installParkedFetch(
  onChat?: (posts: Record<string, any>[]) => Response,
  history?: () => readonly unknown[],
): { calls: Call[]; posts: Record<string, any>[] } {
  const calls: Call[] = [];
  const posts: Record<string, any>[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    if (init?.method === 'POST' && url.endsWith('/chat')) {
      posts.push(JSON.parse(String(init.body)));
      return onChat?.(posts) ?? resumedStream();
    }
    if (url.endsWith('/chat/capabilities')) {
      return json({ image_input: { available: false }, image_output: { max_images_per_message: 4 } });
    }
    if (url.includes('/chat/threads/')) {
      // One canonical row for the current ordinary run marks it as not a
      // replacement; the row itself is excluded as the current run.
      return json({
        thread_id: THREAD,
        messages: history?.() ?? [{
          run_id: RUN,
          message: { id: `history:${RUN}:0`, role: 'assistant', content: 'placeholder' },
        }],
        next_cursor: null,
      });
    }
    if (url.includes('/chat/runs/')) {
      // Before the Allow resume this is the parked journal; after it the same
      // run reaches terminal success (the canonical rebuild re-reads both).
      if (posts.length >= 1) {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) {
          // A real journal read from zero carries the parked prefix too.
          const body = `${await parkedJournal().text()}${await resumedStream().text()}`;
          return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
        }
        return json({ replacement: { version: 1, kind: 'ordinary', target: null }, run_id: RUN, status: 'succeeded', terminal: true, last_seq: 31, events: [] });
      }
      if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) return parkedJournal();
      return json({ replacement: { version: 1, kind: 'ordinary', target: null }, run_id: RUN, status: 'waiting_approval', terminal: false, last_seq: 10, events: [] });
    }
    if (url.endsWith('/chat/approvals')) {
      if (posts.length >= 1) return json({ approvals: [] });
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

describe('session conversation parked delegated reload (#509)', () => {
  it('rebuilds the parked task card inside the one root reply and resumes the same reply with the original gate id', async () => {
    const { calls, posts } = installParkedFetch();
    render(<StylistConversationHarness />);

    // The reloaded parked reply: one assistant message, TaskGroup slot wired
    // through the real page, card Waiting with the official Allow/Deny.
    await waitFor(() => expect(card()).not.toBeNull());
    const roots = () => Array.from(document.querySelectorAll<HTMLElement>('[data-slot="aui_assistant-message-root"], [data-slot="aui_assistant-message-pending"]'));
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
    expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull();
    // The resumed child text stays inside the task card (its trace is closed
    // here); the canonical rebuild keeps one root reply with its Done card.
    expect(roots()).toHaveLength(1);
    expect(document.querySelectorAll('.aui-assistant-action-bar-root')).toHaveLength(1);
    expect(calls.some((call) => call.url.includes('/chat/runs/'))).toBe(true);
  });

  it.skip('completes a delegated reply, then a whole-reply Refresh leaves one branch and removes the old delegated tree', async () => {
  // Retired in the no-fallback revision: delivered whole-reply Refresh/pending-replacement presentation is not a #517 layer surface.
    const REFRESHED = 'efefefef-efef-4fef-8fef-efefefefefef';
    let activated = false;
    const { posts } = installParkedFetch(
      (posted) => {
        if (posted.length === 1) return resumedStream();
        activated = true;
        return sse([
          seq(40, { type: 'RUN_STARTED', threadId: THREAD, runId: `${REFRESHED}#1` }),
          seq(41, { type: 'TEXT_MESSAGE_START', messageId: 'refresh-m', role: 'assistant' }),
          seq(42, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'refresh-m', delta: 'A plain replacement reply.' }),
          seq(43, { type: 'TEXT_MESSAGE_END', messageId: 'refresh-m' }),
          seq(44, { type: 'RUN_FINISHED', threadId: THREAD, runId: `${REFRESHED}#1`, outcome: { type: 'success' } }),
        ]);
      },
      () => (activated
        ? [{ run_id: REFRESHED, message: { id: `history:${REFRESHED}:1`, role: 'assistant', content: 'A plain replacement reply.' } }]
        : [{ run_id: RUN, message: { id: `history:${RUN}:0`, role: 'assistant', content: 'placeholder' } }]),
    );
    render(<StylistConversationHarness />);
    await waitFor(() => expect(card()).not.toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Allow' }));
    await waitFor(() => expect(posts).toHaveLength(1));
    await waitFor(() => expect(card()).toHaveAttribute('data-state', 'done'));

    const roots = () => document.querySelectorAll<HTMLElement>('[data-slot="aui_assistant-message-root"], [data-slot="aui_assistant-message-pending"]');
    expect(roots()).toHaveLength(1);
    const root = roots()[0]!;
    expect(root).toHaveTextContent('Let me check your wardrobe.');
    expect(root).toHaveTextContent('Wear the coat with the boots.');
    expect(root.querySelector('[data-slot="task-card"]')).not.toBeNull();
    // The nested delegated child/task parts are inside one root reply, never
    // sibling repository branches.
    expect(document.querySelector('.aui-branch-picker-root')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(await screen.findByText('A plain replacement reply.')).toBeInTheDocument();
    await waitFor(() => expect(document.body.textContent).not.toContain('Wear the coat with the boots.'));
    await waitFor(() => expect(document.querySelector('.aui-branch-picker-root')).toBeNull());
    expect(roots()).toHaveLength(1);
    expect(document.querySelector('[data-slot="task-card"]')).toBeNull();
    expect(document.body.textContent).not.toContain('The virtual try-on is ready.');
    expect(document.body.textContent).not.toContain('CHILD CATALOG TEXT');
  });
});

/**
 * The target delegated wire up to a CONSUMED task result: root preamble, the
 * task call, the attributed child, SUBAGENT_FINISHED and the transport-only
 * task result. The connection drops here, before the root's next step.
 */
function delegatedPrefix(): Record<string, unknown>[] {
  return [
    seq(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` }),
    seq(2, { type: 'TEXT_MESSAGE_START', messageId: 'm1', role: 'assistant' }),
    seq(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: 'Let me check your wardrobe.' }),
    seq(4, { type: 'TEXT_MESSAGE_END', messageId: 'm1' }),
    seq(5, { type: 'TOOL_CALL_START', toolCallId: 'tc-task', toolCallName: 'task', parentMessageId: 'm1' }),
    seq(6, { type: 'TOOL_CALL_ARGS', toolCallId: 'tc-task', delta: '{"subagent_type":"wardrobe_scout"}' }),
    seq(7, { type: 'TOOL_CALL_END', toolCallId: 'tc-task' }),
    seq(8, {
      type: 'SUBAGENT_STARTED', subagentRunId: 'child-1', name: 'wardrobe_scout',
      parentToolCallId: 'tc-task', parentMessageId: 'm1',
    }),
    seq(9, { type: 'TEXT_MESSAGE_START', messageId: 'cm1', role: 'assistant', subagentRunId: 'child-1' }),
    seq(10, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'cm1', delta: 'CHILD CATALOG TEXT', subagentRunId: 'child-1' }),
    seq(11, { type: 'TEXT_MESSAGE_END', messageId: 'cm1', subagentRunId: 'child-1' }),
    seq(12, { type: 'SUBAGENT_FINISHED', subagentRunId: 'child-1' }),
    seq(13, { type: 'TOOL_CALL_RESULT', toolCallId: 'tc-task', content: 'null', role: 'tool', messageId: 'tc-task:result' }),
  ];
}

/**
 * The warm suffix the reconnect reads from after_seq=13: it starts with the
 * root's NEXT text step (m2), then a second task call with its own attributed
 * child (child-2) and the root's final answer.
 */
function delegatedWarmSuffix(): Record<string, unknown>[] {
  return [
    seq(14, { type: 'TEXT_MESSAGE_START', messageId: 'm2', role: 'assistant' }),
    seq(15, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm2', delta: 'One more check.' }),
    seq(16, { type: 'TEXT_MESSAGE_END', messageId: 'm2' }),
    seq(17, { type: 'TOOL_CALL_START', toolCallId: 'tc-task2', toolCallName: 'task', parentMessageId: 'm2' }),
    seq(18, { type: 'TOOL_CALL_ARGS', toolCallId: 'tc-task2', delta: '{"subagent_type":"wardrobe_scout"}' }),
    seq(19, { type: 'TOOL_CALL_END', toolCallId: 'tc-task2' }),
    seq(20, {
      type: 'SUBAGENT_STARTED', subagentRunId: 'child-2', name: 'wardrobe_scout',
      parentToolCallId: 'tc-task2', parentMessageId: 'm2',
    }),
    seq(21, { type: 'TEXT_MESSAGE_START', messageId: 'cm2', role: 'assistant', subagentRunId: 'child-2' }),
    seq(22, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'cm2', delta: 'SECOND CHILD ANSWER', subagentRunId: 'child-2' }),
    seq(23, { type: 'TEXT_MESSAGE_END', messageId: 'cm2', subagentRunId: 'child-2' }),
    seq(24, { type: 'SUBAGENT_FINISHED', subagentRunId: 'child-2' }),
    seq(25, { type: 'TOOL_CALL_RESULT', toolCallId: 'tc-task2', content: 'null', role: 'tool', messageId: 'tc-task2:result' }),
    seq(26, { type: 'TEXT_MESSAGE_START', messageId: 'm3', role: 'assistant' }),
    seq(27, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm3', delta: 'Wear the coat with the boots.' }),
    seq(28, { type: 'TEXT_MESSAGE_END', messageId: 'm3' }),
    seq(29, { type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#1`, outcome: { type: 'success' } }),
  ];
}

async function sendWarmTurn(text: string): Promise<void> {
  const composer = await screen.findByRole('textbox', { name: 'Message input' });
  fireEvent.change(composer, { target: { value: text } });
  fireEvent.keyDown(composer, { key: 'Enter' });
}

describe('session conversation warm Reconnect of a delegated reply (#509)', () => {
  it('reconciles a warm suffix that starts a new root step into the one existing durable reply (child attribution retained)', async () => {
    useChatStore.setState({ thinkingVisible: true, threadId: null, durableRunId: null, turnId: null });
    const prefix = delegatedPrefix();
    const suffix = delegatedWarmSuffix();
    const encoder = new TextEncoder();
    const afterSeqs: number[] = [];
    // At the moment the dropped stream's error resync runs, the server journal
    // holds the prefix only. By the time the person presses Reconnect the run
    // has produced the rest: the warm suffix starts with a NEW root step.
    let suffixAvailable = false;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST' && url.endsWith('/chat')) {
        let errored = false;
        const stream = new ReadableStream({
          start(controller) {
            for (const payload of prefix) {
              controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
            }
          },
          pull(controller) {
            if (errored) return;
            errored = true;
            controller.error(new TypeError('network connection dropped'));
          },
        });
        return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
      }
      if (url.endsWith('/chat/capabilities')) {
        return json({ image_input: { available: false }, image_output: { max_images_per_message: 4 } });
      }
      if (url.includes('/chat/threads/')) return json({ thread_id: THREAD, messages: typeof suffixAvailable !== 'undefined' && suffixAvailable ? [{ run_id: RUN, message: { id: 'history-current', role: 'assistant', content: 'Wear the coat with the boots.' } }] : [], next_cursor: null });
      if (url.includes('/chat/runs/')) {
        const accept = new Headers(init?.headers).get('accept') ?? '';
        const after = Number(new URL(url).searchParams.get('after_seq') ?? '0');
        if (accept.includes('text/event-stream')) {
          afterSeqs.push(after);
          if (after === 0) return sse(suffixAvailable ? [...prefix, ...suffix] : prefix);
          if (after === 13) return sse(suffix);
          throw new Error(`unexpected after_seq ${after}`);
        }
        return json({
          replacement: { version: 1, kind: 'ordinary', target: null },
          run_id: RUN,
          status: suffixAvailable ? 'succeeded' : 'running',
          terminal: suffixAvailable,
          last_seq: suffixAvailable ? 29 : 13,
          events: [],
        });
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistConversationHarness />);
    await sendWarmTurn('show me my clothes');

    // Live prefix: the connection drops right after the consumed task result.
    expect(await screen.findByText('Connection lost.')).toBeInTheDocument();
    const roots = () => Array.from(document.querySelectorAll<HTMLElement>('[data-slot="aui_assistant-message-root"], [data-slot="aui_assistant-message-pending"]'));
    expect(roots()).toHaveLength(1);
    expect(card()).toHaveAttribute('data-state', 'done');
    expect(within(headerButton()).getByText('Done', { exact: true })).toBeInTheDocument();
    expect(roots()[0]).toHaveTextContent('Let me check your wardrobe.');
    expect(card().querySelector('[data-slot="task-card-transcript"]')).toBeNull();

    suffixAvailable = true;
    fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
    expect(await screen.findByText('Wear the coat with the boots.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('Connection lost.')).toBeNull());

    // ONE top-level root reply and ONE action bar after the suffix opened the
    // root's next step, not a second sibling message.
    expect(roots()).toHaveLength(1);
    expect(document.querySelectorAll('.aui-assistant-action-bar-root')).toHaveLength(1);
    const root = roots()[0]!;
    expect(root).toHaveTextContent('Let me check your wardrobe.');
    expect(root).toHaveTextContent('One more check.');
    expect(root).toHaveTextContent('Wear the coat with the boots.');
    expect(root.textContent).not.toContain('CHILD CATALOG TEXT');
    expect(root.textContent).not.toContain('SECOND CHILD ANSWER');

    // Both task cards are nested in the SAME reply; the reconstructed one is
    // rebuilt with the second child attributed (parent links from the run's
    // events), and the first child's attribution survived the reconcile.
    const cards = Array.from(document.querySelectorAll<HTMLElement>('[data-slot="task-card"]'));
    expect(cards).toHaveLength(2);
    for (const item of cards) expect(item).toHaveAttribute('data-state', 'done');
    const buttons = cards.map((item) => item.querySelector<HTMLButtonElement>('button[aria-expanded]')!);
    fireEvent.click(buttons[0]!);
    fireEvent.click(buttons[1]!);
    const traces = Array.from(document.querySelectorAll<HTMLElement>('[data-slot="task-card-transcript"]'));
    expect(traces).toHaveLength(2);
    expect(traces[0]).toHaveTextContent('CHILD CATALOG TEXT');
    expect(traces[1]).toHaveTextContent('SECOND CHILD ANSWER');
    // No child text became a top-level sibling reply.
    expect(screen.getAllByText('SECOND CHILD ANSWER')).toHaveLength(1);
    expect(screen.getAllByText('Wear the coat with the boots.')).toHaveLength(1);

    // The drop's error resync read from 0 (prefix only), the Reconnect read
    // the suffix after the applied cursor (13), and the reconcile then re-read
    // the run's journal from 0 so the whole reply is rebuilt with the run's
    // published SUBAGENT_STARTED parent links.
    expect(afterSeqs).toEqual([0, 13, 0]);
  });

  it('currentRootReply finds the durable root reply only within the current turn', () => {
    const message = (role: string, id: string, content = 'text') => ({ role, id, content: [{ type: 'text', text: content }] }) as unknown as ThreadMessage;
    expect(currentRootReply([])).toBeUndefined();
    expect(currentRootReply([message('user', 'u1')])).toBeUndefined();
    const old = message('assistant', 'old');
    const live = message('assistant', 'live');
    // Last user starts the current turn: the older reply is history, not this turn's root reply.
    expect(currentRootReply([old, message('user', 'u1'), live])).toBe(live);
    // An empty assistant message is not a visible reply.
    const empty = { role: 'assistant', id: 'empty', content: [] } as unknown as ThreadMessage;
    expect(currentRootReply([message('user', 'u1'), empty])).toBeUndefined();
  });

  it('adoptRebuiltRootReply replaces the existing durable reply in place and keeps its identity', () => {
    const owner = { id: 'live-id', role: 'assistant', content: [{ type: 'text', text: 'old' }] } as unknown as ThreadMessage;
    const user = { id: 'u1', role: 'user', content: [{ type: 'text', text: 'hi' }] } as const;
    const rebuilt: ThreadMessageLike[] = [
      { id: 'u1', role: 'user', content: 'hi' },
      { id: 'wire-m1', role: 'assistant', content: [{ type: 'text', text: 'rebuilt whole reply' }] },
    ];
    const merged = adoptRebuiltRootReply([user as unknown as ThreadMessage, owner], rebuilt);
    expect(merged.map((message) => `${message.role}:${message.id}`)).toEqual(['user:u1', 'assistant:live-id']);
    expect(merged[1]).toMatchObject({ content: [{ type: 'text', text: 'rebuilt whole reply' }] });
    expect(merged.filter((message) => message.role === 'assistant')).toHaveLength(1);
  });

  it('adoptRebuiltRootReply keeps the plain merge-by-id when the rebuilt view carries an unknown user occurrence', () => {
    const owner = { id: 'live-id', role: 'assistant', content: [{ type: 'text', text: 'old' }] } as unknown as ThreadMessage;
    const user = { id: 'live-user', role: 'user', content: [{ type: 'text', text: 'hi' }] } as unknown as ThreadMessage;
    const rebuilt: ThreadMessageLike[] = [
      { id: 'rebuilt-user', role: 'user', content: 'hi' },
      { id: 'wire-m1', role: 'assistant', content: [{ type: 'text', text: 'rebuilt' }] },
    ];
    const merged = adoptRebuiltRootReply([user, owner], rebuilt);
    // The unknown user occurrence would move the turn boundary; this path is
    // left to the existing merge-by-id behaviour (the reply is not adopted).
    expect(merged.map((message) => `${message.role}:${message.id}`)).toEqual([
      'user:live-user', 'assistant:live-id', 'user:rebuilt-user', 'assistant:wire-m1',
    ]);
  });
});

/** The delegated wire while the child is still active: no terminal event, no task result. */
function activeChildPrefix(): Record<string, unknown>[] {
  return [
    seq(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` }),
    seq(2, { type: 'TEXT_MESSAGE_START', messageId: 'm1', role: 'assistant' }),
    seq(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: 'Let me check your wardrobe.' }),
    seq(4, { type: 'TEXT_MESSAGE_END', messageId: 'm1' }),
    seq(5, { type: 'TOOL_CALL_START', toolCallId: 'tc-task', toolCallName: 'task', parentMessageId: 'm1' }),
    seq(6, { type: 'TOOL_CALL_ARGS', toolCallId: 'tc-task', delta: '{"subagent_type":"wardrobe_scout"}' }),
    seq(7, { type: 'TOOL_CALL_END', toolCallId: 'tc-task' }),
    seq(8, {
      type: 'SUBAGENT_STARTED', subagentRunId: 'child-1', name: 'wardrobe_scout',
      parentToolCallId: 'tc-task', parentMessageId: 'm1',
    }),
    seq(9, { type: 'TEXT_MESSAGE_START', messageId: 'cm1', role: 'assistant', subagentRunId: 'child-1' }),
    seq(10, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'cm1', delta: 'Still looking for the coat.', subagentRunId: 'child-1' }),
  ];
}

/** The rest of the delegated turn after the drop: child finishes, task result, root final. */
function activeChildSuffix(): Record<string, unknown>[] {
  return [
    seq(11, { type: 'TEXT_MESSAGE_END', messageId: 'cm1', subagentRunId: 'child-1' }),
    seq(12, { type: 'SUBAGENT_FINISHED', subagentRunId: 'child-1' }),
    seq(13, { type: 'TOOL_CALL_RESULT', toolCallId: 'tc-task', content: 'null', role: 'tool', messageId: 'tc-task:result' }),
    seq(14, { type: 'TEXT_MESSAGE_START', messageId: 'm2', role: 'assistant' }),
    seq(15, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm2', delta: 'Wear the coat with the boots.' }),
    seq(16, { type: 'TEXT_MESSAGE_END', messageId: 'm2' }),
    seq(17, { type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#1`, outcome: { type: 'success' } }),
  ];
}

/** A warm suffix where the child fails after the drop, then the task result and root final arrive. */
function activeChildFailureSuffix(): Record<string, unknown>[] {
  return [
    seq(11, { type: 'TEXT_MESSAGE_END', messageId: 'cm1', subagentRunId: 'child-1' }),
    seq(12, { type: 'SUBAGENT_ERROR', subagentRunId: 'child-1', message: 'Scout failed.', code: 'child_failed' }),
    seq(13, { type: 'TOOL_CALL_RESULT', toolCallId: 'tc-task', content: 'null', role: 'tool', messageId: 'tc-task:result' }),
    seq(14, { type: 'TEXT_MESSAGE_START', messageId: 'm2', role: 'assistant' }),
    seq(15, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm2', delta: 'I could not finish the wardrobe lookup.' }),
    seq(16, { type: 'TEXT_MESSAGE_END', messageId: 'm2' }),
    seq(17, { type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#1`, outcome: { type: 'success' } }),
  ];
}

describe('session conversation active delegated disconnect (#509)', () => {
  it('a stream drop while the child is still active keeps the card Reconnecting… (not Done/failed), then Reconnect resolves it to Done', async () => {
    useChatStore.setState({ thinkingVisible: true, threadId: null, durableRunId: null, turnId: null });
    const prefix = activeChildPrefix();
    const suffix = activeChildSuffix();
    const encoder = new TextEncoder();
    const afterSeqs: number[] = [];
    // The drop's error resync reads the journal while the child is still
    // active (prefix only). After Reconnect the run's remainder is available.
    let suffixAvailable = false;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST' && url.endsWith('/chat')) {
        let errored = false;
        const stream = new ReadableStream({
          start(controller) {
            for (const payload of prefix) {
              controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
            }
          },
          pull(controller) {
            if (errored) return;
            errored = true;
            controller.error(new TypeError('network connection dropped'));
          },
        });
        return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
      }
      if (url.endsWith('/chat/capabilities')) {
        return json({ image_input: { available: false }, image_output: { max_images_per_message: 4 } });
      }
      if (url.includes('/chat/threads/')) return json({ thread_id: THREAD, messages: typeof suffixAvailable !== 'undefined' && suffixAvailable ? [{ run_id: RUN, message: { id: 'history-current', role: 'assistant', content: 'Wear the coat with the boots.' } }] : [], next_cursor: null });
      if (url.includes('/chat/runs/')) {
        const accept = new Headers(init?.headers).get('accept') ?? '';
        const after = Number(new URL(url).searchParams.get('after_seq') ?? '0');
        if (accept.includes('text/event-stream')) {
          afterSeqs.push(after);
          if (after === 0) return sse(suffixAvailable ? [...prefix, ...suffix] : prefix);
          if (after === 10) return sse(suffix);
          throw new Error(`unexpected after_seq ${after}`);
        }
        return json({
          replacement: { version: 1, kind: 'ordinary', target: null },
          run_id: RUN,
          status: suffixAvailable ? 'succeeded' : 'running',
          terminal: suffixAvailable,
          last_seq: suffixAvailable ? 17 : 10,
          events: [],
        });
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistConversationHarness />);
    await sendWarmTurn('show me my clothes');

    // The stream drops while the child is still active: no SUBAGENT_FINISHED,
    // no task result. The disconnect's authoritative resync read says the run
    // is still running (nonterminal).
    expect(await screen.findByText('Connection lost.')).toBeInTheDocument();
    await waitFor(() => expect(within(headerButton()).getByText('Reconnecting…', { exact: true })).toBeInTheDocument());
    expect(card()).toHaveAttribute('data-state', 'working');
    expect(within(headerButton()).queryByText('Done', { exact: true })).toBeNull();
    expect(within(headerButton()).queryByText('Couldn’t finish', { exact: true })).toBeNull();
    // Honest connecting/unknown text, no fabricated failure or local gate.
    expect(screen.getByText('Reconnecting…', { exact: true })).toBeInTheDocument();
    expect(screen.queryByText('Done', { exact: true })).toBeNull();
    expect(screen.queryByText('Couldn’t finish', { exact: true })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Deny' })).toBeNull();
    expect(screen.queryByText('The reply failed.')).toBeNull();
    // Still ONE root reply (cold rebuild adopts the live identity). The
    // session composition renders the official Copy action instead of the
    // retired delivered pending slot.
    const roots = () => Array.from(document.querySelectorAll<HTMLElement>('[data-slot="aui_assistant-message-root"]'));
    expect(roots()).toHaveLength(1);

    // Authoritative state resolves: the suffix finishes the child and the task.
    suffixAvailable = true;
    fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
    expect(await screen.findByText('Wear the coat with the boots.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('Connection lost.')).toBeNull());
    expect(card()).toHaveAttribute('data-state', 'done');
    expect(within(headerButton()).getByText('Done', { exact: true })).toBeInTheDocument();
    expect(within(headerButton()).queryByText('Reconnecting…', { exact: true })).toBeNull();
    expect(roots()).toHaveLength(1);
    expect(afterSeqs).toContain(0);
    expect(afterSeqs).toContain(10);
  });
});

describe('session conversation delegated disconnect truth (#509 acceptance follow-up)', () => {
  it('shows Reconnecting… (Working) from the first render while the resync is still pending, then Done after a successful reconnect', async () => {
    useChatStore.setState({ thinkingVisible: true, threadId: null, durableRunId: null, turnId: null });
    const prefix = activeChildPrefix();
    const suffix = activeChildSuffix();
    const encoder = new TextEncoder();
    let releaseResync: () => void = () => {};
    const resyncGate = new Promise<void>((resolve) => { releaseResync = resolve; });
    let statusReads = 0;
    let suffixAvailable = false;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST' && url.endsWith('/chat')) {
        let errored = false;
        const stream = new ReadableStream({
          start(controller) {
            for (const payload of prefix) controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
          },
          pull(controller) {
            if (errored) return;
            errored = true;
            controller.error(new TypeError('network connection dropped'));
          },
        });
        return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
      }
      if (url.endsWith('/chat/capabilities')) {
        return json({ image_input: { available: false }, image_output: { max_images_per_message: 4 } });
      }
      if (url.includes('/chat/threads/')) return json({ thread_id: THREAD, messages: typeof suffixAvailable !== 'undefined' && suffixAvailable ? [{ run_id: RUN, message: { id: 'history-current', role: 'assistant', content: 'Wear the coat with the boots.' } }] : [], next_cursor: null });
      if (url.includes('/chat/runs/')) {
        const accept = new Headers(init?.headers).get('accept') ?? '';
        const after = Number(new URL(url).searchParams.get('after_seq') ?? '0');
        if (accept.includes('text/event-stream')) {
          if (after === 0) {
            await resyncGate;
            return sse(suffixAvailable ? [...prefix, ...suffix] : prefix);
          }
          if (after === 10) return sse(suffix);
          throw new Error(`unexpected after_seq ${after}`);
        }
        statusReads += 1;
        return json({
          replacement: { version: 1, kind: 'ordinary', target: null },
          run_id: RUN,
          status: suffixAvailable ? 'succeeded' : 'running',
          terminal: suffixAvailable,
          last_seq: suffixAvailable ? 17 : 10,
          events: [],
        });
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistConversationHarness />);
    await sendWarmTurn('show me my clothes');

    // The stream dropped while the child was active and the pinned runtime
    // synthesized RUN_ERROR (root + nested became incomplete/error). The
    // resync read is HELD OPEN: the immediate DOM state must already be the
    // honest Reconnecting… — no polling until the resync lands.
    expect(await screen.findByText('Connection lost.')).toBeInTheDocument();
    expect(statusReads).toBe(0);
    expect(card()).toHaveAttribute('data-state', 'working');
    expect(within(headerButton()).getByText('Reconnecting…', { exact: true })).toBeInTheDocument();
    expect(within(headerButton()).queryByText('Couldn’t finish', { exact: true })).toBeNull();
    expect(within(headerButton()).queryByText('Done', { exact: true })).toBeNull();
    expect(screen.queryByText('Couldn’t finish', { exact: true })).toBeNull();
    expect(screen.queryByText('Done', { exact: true })).toBeNull();
    // The synthetic transport error text is not a child failure.
    expect(document.body.textContent).not.toContain('network connection dropped');
    expect(screen.queryByText('The reply failed.')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Deny' })).toBeNull();

    // Now the authoritative resync lands: the run is still running (nonterminal).
    releaseResync();
    await waitFor(() => expect(statusReads).toBeGreaterThan(0));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(card()).toHaveAttribute('data-state', 'working');
    expect(within(headerButton()).getByText('Reconnecting…', { exact: true })).toBeInTheDocument();
    expect(within(headerButton()).queryByText('Done', { exact: true })).toBeNull();
    expect(screen.queryByText('Couldn’t finish', { exact: true })).toBeNull();

    // Authoritative state resolves: the suffix finishes the child and the task.
    suffixAvailable = true;
    fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
    expect(await screen.findByText('Wear the coat with the boots.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('Connection lost.')).toBeNull());
    expect(card()).toHaveAttribute('data-state', 'done');
    expect(within(headerButton()).getByText('Done', { exact: true })).toBeInTheDocument();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    expect(document.querySelectorAll('[data-slot="aui_assistant-message-root"], [data-slot="aui_assistant-message-pending"]')).toHaveLength(1);
  });

  it('keeps Reconnecting… (not Done or Couldn’t finish) when the resync journal read is unreachable', async () => {
    useChatStore.setState({ thinkingVisible: true, threadId: null, durableRunId: null, turnId: null });
    const prefix = activeChildPrefix();
    const encoder = new TextEncoder();
    let journalAttempts = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST' && url.endsWith('/chat')) {
        let errored = false;
        const stream = new ReadableStream({
          start(controller) {
            for (const payload of prefix) controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
          },
          pull(controller) {
            if (errored) return;
            errored = true;
            controller.error(new TypeError('network connection dropped'));
          },
        });
        return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
      }
      if (url.endsWith('/chat/capabilities')) {
        return json({ image_input: { available: false }, image_output: { max_images_per_message: 4 } });
      }
      if (url.includes('/chat/threads/')) return json({ thread_id: THREAD, messages: [], next_cursor: null });
      if (url.includes('/chat/runs/')) {
        const accept = new Headers(init?.headers).get('accept') ?? '';
        if (accept.includes('text/event-stream')) {
          journalAttempts += 1;
          // The repair read cannot reach the journal: coldRebuild → reachable:false.
          throw new TypeError('Failed to fetch');
        }
        return json({ replacement: { version: 1, kind: 'ordinary', target: null }, run_id: RUN, status: 'running', terminal: false, last_seq: 10, events: [] });
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistConversationHarness />);
    await sendWarmTurn('show me my clothes');

    expect(await screen.findByText('Connection lost.')).toBeInTheDocument();
    expect(card()).toHaveAttribute('data-state', 'working');
    expect(within(headerButton()).getByText('Reconnecting…', { exact: true })).toBeInTheDocument();
    await waitFor(() => expect(journalAttempts).toBeGreaterThanOrEqual(1));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

    // Unreachable resync keeps the truthful unknown: no Done, no failure.
    expect(card()).toHaveAttribute('data-state', 'working');
    expect(within(headerButton()).getByText('Reconnecting…', { exact: true })).toBeInTheDocument();
    expect(within(headerButton()).queryByText('Done', { exact: true })).toBeNull();
    expect(within(headerButton()).queryByText('Couldn’t finish', { exact: true })).toBeNull();
    expect(screen.queryByText('Couldn’t finish', { exact: true })).toBeNull();
    expect(screen.queryByText('The reply failed.')).toBeNull();
    expect(screen.getByText('Connection lost.')).toBeInTheDocument();
  });

  it('keeps Reconnecting… (not Done) when coldRebuild rejects (the approvals read fails)', async () => {
    useChatStore.setState({ thinkingVisible: true, threadId: null, durableRunId: null, turnId: null });
    const prefix = activeChildPrefix();
    const encoder = new TextEncoder();
    let approvalsAttempts = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST' && url.endsWith('/chat')) {
        let errored = false;
        const stream = new ReadableStream({
          start(controller) {
            for (const payload of prefix) controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
          },
          pull(controller) {
            if (errored) return;
            errored = true;
            controller.error(new TypeError('network connection dropped'));
          },
        });
        return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
      }
      if (url.endsWith('/chat/capabilities')) {
        return json({ image_input: { available: false }, image_output: { max_images_per_message: 4 } });
      }
      if (url.includes('/chat/threads/')) return json({ thread_id: THREAD, messages: [], next_cursor: null });
      if (url.includes('/chat/runs/')) {
        const accept = new Headers(init?.headers).get('accept') ?? '';
        if (accept.includes('text/event-stream')) return sse(prefix);
        return json({ replacement: { version: 1, kind: 'ordinary', target: null }, run_id: RUN, status: 'running', terminal: false, last_seq: 10, events: [] });
      }
      if (url.endsWith('/chat/approvals')) {
        approvalsAttempts += 1;
        // The journal read succeeded; the cold rebuild's approvals read rejects.
        throw new TypeError('Failed to fetch');
      }
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistConversationHarness />);
    await sendWarmTurn('show me my clothes');

    expect(await screen.findByText('Connection lost.')).toBeInTheDocument();
    await waitFor(() => expect(approvalsAttempts).toBeGreaterThanOrEqual(1));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

    expect(card()).toHaveAttribute('data-state', 'working');
    expect(within(headerButton()).getByText('Reconnecting…', { exact: true })).toBeInTheDocument();
    expect(within(headerButton()).queryByText('Done', { exact: true })).toBeNull();
    expect(within(headerButton()).queryByText('Couldn’t finish', { exact: true })).toBeNull();
    expect(screen.queryByText('Couldn’t finish', { exact: true })).toBeNull();
    expect(screen.getByText('Connection lost.')).toBeInTheDocument();
  });

  it('shows identity recovery and Reconnect when the journal read succeeds but the status read fails (status unknown)', async () => {
    useChatStore.setState({ thinkingVisible: true, threadId: null, durableRunId: null, turnId: null });
    const prefix = activeChildPrefix();
    const encoder = new TextEncoder();
    let statusAttempts = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST' && url.endsWith('/chat')) {
        let errored = false;
        const stream = new ReadableStream({
          start(controller) {
            for (const payload of prefix) controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
          },
          pull(controller) {
            if (errored) return;
            errored = true;
            controller.error(new TypeError('network connection dropped'));
          },
        });
        return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
      }
      if (url.endsWith('/chat/capabilities')) {
        return json({ image_input: { available: false }, image_output: { max_images_per_message: 4 } });
      }
      if (url.includes('/chat/threads/')) return json({ thread_id: THREAD, messages: [], next_cursor: null });
      if (url.includes('/chat/runs/')) {
        const accept = new Headers(init?.headers).get('accept') ?? '';
        if (accept.includes('text/event-stream')) return sse(prefix);
        statusAttempts += 1;
        // readTerminalState rejects → coldRebuild returns status: 'unknown', terminal: false.
        return new Response('status unavailable', { status: 500, headers: { 'content-type': 'text/plain' } });
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistConversationHarness />);
    await sendWarmTurn('show me my clothes');

    expect(await screen.findByText('Connection lost.')).toBeInTheDocument();
    await waitFor(() => expect(statusAttempts).toBeGreaterThanOrEqual(1));
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });

    // #528: an unknown status is transport uncertainty in the one pending
    // region — the authoritative journal snapshot is shown as Reconnecting,
    // never as a committed Done reply; there is no identity-recovery branch.
    expect(card()).toHaveAttribute('data-state', 'working');
    expect(within(headerButton()).getByText('Reconnecting…', { exact: true })).toBeInTheDocument();
    expect(screen.queryByText(/We couldn’t confirm whether this reply/)).toBeNull();
    expect(screen.queryByText('Done', { exact: true })).toBeNull();
    expect(screen.queryByText('Couldn’t finish', { exact: true })).toBeNull();
    expect(screen.getByText('Connection lost.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reconnect' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Deny' })).toBeNull();
  });

  it('a terminal RUN_ERROR reconnect shows Couldn’t finish (not Done) with the run-level failure banner', async () => {
    useChatStore.setState({ thinkingVisible: true, threadId: null, durableRunId: null, turnId: null });
    const prefix = activeChildPrefix();
    const encoder = new TextEncoder();
    let suffixAvailable = false;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST' && url.endsWith('/chat')) {
        let errored = false;
        const stream = new ReadableStream({
          start(controller) {
            for (const payload of prefix) controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
          },
          pull(controller) {
            if (errored) return;
            errored = true;
            controller.error(new TypeError('network connection dropped'));
          },
        });
        return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
      }
      if (url.endsWith('/chat/capabilities')) {
        return json({ image_input: { available: false }, image_output: { max_images_per_message: 4 } });
      }
      if (url.includes('/chat/threads/')) {
        return json({
          thread_id: THREAD,
          messages: [{
            run_id: RUN,
            message: { id: `user:${RUN}:0`, role: 'user', content: 'show me my clothes' },
            occurrence_id: `user:${RUN}:0`,
          }],
          next_cursor: null,
        });
      }
      if (url.includes('/chat/runs/')) {
        const accept = new Headers(init?.headers).get('accept') ?? '';
        const after = Number(new URL(url).searchParams.get('after_seq') ?? '0');
        if (accept.includes('text/event-stream')) {
          if (after === 0) return sse(prefix);
          if (after === 10 && suffixAvailable) {
            return sse([seq(11, { type: 'RUN_ERROR', message: 'The wardrobe scout failed.', code: 'child_failed' })]);
          }
          throw new Error(`unexpected after_seq ${after}`);
        }
        return json({
          replacement: { version: 1, kind: 'ordinary', target: null },
          run_id: RUN,
          status: suffixAvailable ? 'failed' : 'running',
          terminal: suffixAvailable,
          last_seq: suffixAvailable ? 11 : 10,
          events: [],
        });
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistConversationHarness />);
    await sendWarmTurn('show me my clothes');

    expect(await screen.findByText('Connection lost.')).toBeInTheDocument();
    await waitFor(() => expect(within(headerButton()).getByText('Reconnecting…', { exact: true })).toBeInTheDocument());

    // Reconnect: the warm suffix ends in an authoritative terminal RUN_ERROR.
    suffixAvailable = true;
    fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
    await waitFor(() => expect(screen.getByText('The reply failed.')).toBeInTheDocument());
    expect(screen.queryByText('Connection lost.')).toBeNull();
    // Terminal failure is ordinary nonactivation: the pending delegated
    // snapshot is discarded, leaving the admitted user once with no ghost
    // assistant or task card and no fabricated child terminal.
    expect(document.querySelector('[data-slot="task-card"]')).toBeNull();
    expect(document.querySelector(
      '[data-slot="aui_assistant-message-root"], [data-slot="aui_assistant-message-pending"]',
    )).toBeNull();
    expect(screen.getAllByText('show me my clothes')).toHaveLength(1);
    expect(screen.queryByText('Done', { exact: true })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Deny' })).toBeNull();
  });

  it('an authoritative child error in the rebuilt journal stays Couldn’t finish while the run is active', async () => {
    useChatStore.setState({ thinkingVisible: true, threadId: null, durableRunId: null, turnId: null });
    const prefix = activeChildPrefix();
    // The journal publishes the child error (SUBAGENT_ERROR) after the drop;
    // the run itself is still active (root may continue).
    const withChildError = [...prefix, seq(11, {
      type: 'SUBAGENT_ERROR', subagentRunId: 'child-1', message: 'Scout failed.', code: 'child_failed',
    })];
    const encoder = new TextEncoder();
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST' && url.endsWith('/chat')) {
        let errored = false;
        const stream = new ReadableStream({
          start(controller) {
            for (const payload of prefix) controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
          },
          pull(controller) {
            if (errored) return;
            errored = true;
            controller.error(new TypeError('network connection dropped'));
          },
        });
        return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
      }
      if (url.endsWith('/chat/capabilities')) {
        return json({ image_input: { available: false }, image_output: { max_images_per_message: 4 } });
      }
      if (url.includes('/chat/threads/')) return json({ thread_id: THREAD, messages: [], next_cursor: null });
      if (url.includes('/chat/runs/')) {
        const accept = new Headers(init?.headers).get('accept') ?? '';
        if (accept.includes('text/event-stream')) return sse(withChildError);
        return json({ replacement: { version: 1, kind: 'ordinary', target: null }, run_id: RUN, status: 'running', terminal: false, last_seq: 11, events: [] });
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistConversationHarness />);
    await sendWarmTurn('show me my clothes');

    expect(await screen.findByText('Connection lost.')).toBeInTheDocument();
    await waitFor(() => expect(card().querySelector('[data-slot="task-card-result"]')).toHaveTextContent('Scout failed.'));
    expect(card()).toHaveAttribute('data-state', 'failed');
    expect(within(headerButton()).getByText('Couldn’t finish', { exact: true })).toBeInTheDocument();
    expect(within(headerButton()).queryByText('Reconnecting…', { exact: true })).toBeNull();
    expect(within(headerButton()).queryByText('Done', { exact: true })).toBeNull();
    expect(card().querySelector('[data-slot="task-card-result"]')).toHaveTextContent('Scout failed.');
  });

  it('an authoritative terminal failed status read on reconnect shows Couldn’t finish (not Done) with the run-level failure banner', async () => {
    useChatStore.setState({ thinkingVisible: true, threadId: null, durableRunId: null, turnId: null });
    const prefix = activeChildPrefix();
    const encoder = new TextEncoder();
    let failedNow = false;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST' && url.endsWith('/chat')) {
        let errored = false;
        const stream = new ReadableStream({
          start(controller) {
            for (const payload of prefix) controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
          },
          pull(controller) {
            if (errored) return;
            errored = true;
            controller.error(new TypeError('network connection dropped'));
          },
        });
        return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
      }
      if (url.endsWith('/chat/capabilities')) {
        return json({ image_input: { available: false }, image_output: { max_images_per_message: 4 } });
      }
      if (url.includes('/chat/threads/')) return json({ thread_id: THREAD, messages: [], next_cursor: null });
      if (url.includes('/chat/runs/')) {
        const accept = new Headers(init?.headers).get('accept') ?? '';
        const after = Number(new URL(url).searchParams.get('after_seq') ?? '0');
        if (accept.includes('text/event-stream')) {
          if (after === 0) return sse(prefix);
          // The warm replay reaches EOF without a wire terminator.
          if (after === 10) return sse([]);
          throw new Error(`unexpected after_seq ${after}`);
        }
        return json({
          replacement: { version: 1, kind: 'ordinary', target: null },
          run_id: RUN,
          status: failedNow ? 'failed' : 'running',
          terminal: failedNow,
          last_seq: 10,
          events: [],
        });
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistConversationHarness />);
    await sendWarmTurn('show me my clothes');

    expect(await screen.findByText('Connection lost.')).toBeInTheDocument();
    await waitFor(() => expect(within(headerButton()).getByText('Reconnecting…', { exact: true })).toBeInTheDocument());

    // Reconnect ends without a wire terminator; the JSON run status is the
    // authoritative terminal failed answer.
    failedNow = true;
    fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
    await waitFor(() => expect(screen.getByText('The reply failed.')).toBeInTheDocument());
    expect(screen.queryByText('Connection lost.')).toBeNull();
    expect(card()).toHaveAttribute('data-state', 'failed');
    expect(within(headerButton()).getByText('Couldn’t finish', { exact: true })).toBeInTheDocument();
    expect(within(headerButton()).queryByText('Done', { exact: true })).toBeNull();
    expect(within(headerButton()).queryByText('Reconnecting…', { exact: true })).toBeNull();
    expect(screen.queryByText('Done', { exact: true })).toBeNull();
  });

  it('a SUBAGENT_ERROR that arrives only in the warm reconnect suffix settles the card to Couldn’t finish with the inline error', async () => {
    useChatStore.setState({ thinkingVisible: true, threadId: null, durableRunId: null, turnId: null });
    const prefix = activeChildPrefix();
    const suffix = activeChildFailureSuffix();
    const encoder = new TextEncoder();
    const afterSeqs: number[] = [];
    let suffixAvailable = false;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST' && url.endsWith('/chat')) {
        let errored = false;
        const stream = new ReadableStream({
          start(controller) {
            for (const payload of prefix) controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
          },
          pull(controller) {
            if (errored) return;
            errored = true;
            controller.error(new TypeError('network connection dropped'));
          },
        });
        return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
      }
      if (url.endsWith('/chat/capabilities')) {
        return json({ image_input: { available: false }, image_output: { max_images_per_message: 4 } });
      }
      if (url.includes('/chat/threads/')) return json({ thread_id: THREAD, messages: typeof suffixAvailable !== 'undefined' && suffixAvailable ? [{ run_id: RUN, message: { id: 'history-current', role: 'assistant', content: 'Wear the coat with the boots.' } }] : [], next_cursor: null });
      if (url.includes('/chat/runs/')) {
        const accept = new Headers(init?.headers).get('accept') ?? '';
        const after = Number(new URL(url).searchParams.get('after_seq') ?? '0');
        if (accept.includes('text/event-stream')) {
          afterSeqs.push(after);
          if (after === 0) return sse(suffixAvailable ? [...prefix, ...suffix] : prefix);
          if (after === 10) return sse(suffix);
          throw new Error(`unexpected after_seq ${after}`);
        }
        return json({
          replacement: { version: 1, kind: 'ordinary', target: null },
          run_id: RUN,
          status: suffixAvailable ? 'succeeded' : 'running',
          terminal: suffixAvailable,
          last_seq: suffixAvailable ? 17 : 10,
          events: [],
        });
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistConversationHarness />);
    await sendWarmTurn('show me my clothes');

    // The resync prefix has NO child error: the run is still running and the
    // truth is reconnecting.
    expect(await screen.findByText('Connection lost.')).toBeInTheDocument();
    await waitFor(() => expect(within(headerButton()).getByText('Reconnecting…', { exact: true })).toBeInTheDocument());
    expect(screen.queryByText('Scout failed.')).toBeNull();

    // While disconnected the child failed, then the task result and root final
    // arrived. Reconnect's warm suffix carries all of it — including the
    // SUBAGENT_ERROR, which the journal fold/paintSuffix path has no case for.
    suffixAvailable = true;
    fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
    expect(await screen.findByText('I could not finish the wardrobe lookup.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('Connection lost.')).toBeNull());
    expect(card()).toHaveAttribute('data-state', 'failed');
    expect(within(headerButton()).getByText('Couldn’t finish', { exact: true })).toBeInTheDocument();
    expect(within(headerButton()).queryByText('Done', { exact: true })).toBeNull();
    expect(within(headerButton()).queryByText('Reconnecting…', { exact: true })).toBeNull();
    expect(card().querySelector('[data-slot="task-card-result"]')).toHaveTextContent('Scout failed.');
    expect(screen.queryByText('Done', { exact: true })).toBeNull();
    // ONE root reply; the child text stays nested in its read-only trace.
    expect(document.querySelectorAll('[data-slot="aui_assistant-message-root"], [data-slot="aui_assistant-message-pending"]')).toHaveLength(1);
    expect(document.querySelectorAll('.aui-assistant-action-bar-root')).toHaveLength(1);
    fireEvent.click(headerButton());
    expect(document.querySelector('[data-slot="task-card-transcript"]')).toHaveTextContent('Still looking for the coat.');
    expect(afterSeqs).toContain(0);
    expect(afterSeqs).toContain(10);
  });

  it('keeps Couldn’t finish with the inline error when the initial journal already had the child error and a warm suffix completes the turn', async () => {
    useChatStore.setState({ thinkingVisible: true, threadId: null, durableRunId: null, turnId: null });
    const prefix = [
      ...activeChildPrefix(),
      seq(11, { type: 'SUBAGENT_ERROR', subagentRunId: 'child-1', message: 'Scout failed.', code: 'child_failed' }),
    ];
    const suffix = [
      seq(12, { type: 'TOOL_CALL_RESULT', toolCallId: 'tc-task', content: 'null', role: 'tool', messageId: 'tc-task:result' }),
      seq(13, { type: 'TEXT_MESSAGE_START', messageId: 'm2', role: 'assistant' }),
      seq(14, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm2', delta: 'I could not finish the wardrobe lookup.' }),
      seq(15, { type: 'TEXT_MESSAGE_END', messageId: 'm2' }),
      seq(16, { type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#1`, outcome: { type: 'success' } }),
    ];
    const encoder = new TextEncoder();
    let suffixAvailable = false;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST' && url.endsWith('/chat')) {
        let errored = false;
        const stream = new ReadableStream({
          start(controller) {
            for (const payload of activeChildPrefix()) controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
          },
          pull(controller) {
            if (errored) return;
            errored = true;
            controller.error(new TypeError('network connection dropped'));
          },
        });
        return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
      }
      if (url.endsWith('/chat/capabilities')) {
        return json({ image_input: { available: false }, image_output: { max_images_per_message: 4 } });
      }
      if (url.includes('/chat/threads/')) return json({ thread_id: THREAD, messages: typeof suffixAvailable !== 'undefined' && suffixAvailable ? [{ run_id: RUN, message: { id: 'history-current', role: 'assistant', content: 'Wear the coat with the boots.' } }] : [], next_cursor: null });
      if (url.includes('/chat/runs/')) {
        const accept = new Headers(init?.headers).get('accept') ?? '';
        const after = Number(new URL(url).searchParams.get('after_seq') ?? '0');
        if (accept.includes('text/event-stream')) {
          if (after === 0) return sse(suffixAvailable ? [...prefix, ...suffix] : prefix);
          if (after === 11 && suffixAvailable) return sse(suffix);
          throw new Error(`unexpected after_seq ${after}`);
        }
        return json({
          replacement: { version: 1, kind: 'ordinary', target: null },
          run_id: RUN,
          status: suffixAvailable ? 'succeeded' : 'running',
          terminal: suffixAvailable,
          last_seq: suffixAvailable ? 16 : 11,
          events: [],
        });
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistConversationHarness />);
    await sendWarmTurn('show me my clothes');

    expect(await screen.findByText('Connection lost.')).toBeInTheDocument();
    await waitFor(() => expect(card().querySelector('[data-slot="task-card-result"]')).toHaveTextContent('Scout failed.'));
    expect(card()).toHaveAttribute('data-state', 'failed');
    expect(within(headerButton()).getByText('Couldn’t finish', { exact: true })).toBeInTheDocument();

    // The warm suffix has no SUBAGENT_ERROR row of its own: the failed child
    // status must survive carryNestedTrace and the merge through the resumed
    // task call, ending Done only if the failure were lost.
    suffixAvailable = true;
    fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
    expect(await screen.findByText('I could not finish the wardrobe lookup.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('Connection lost.')).toBeNull());
    expect(card()).toHaveAttribute('data-state', 'failed');
    expect(within(headerButton()).getByText('Couldn’t finish', { exact: true })).toBeInTheDocument();
    expect(within(headerButton()).queryByText('Done', { exact: true })).toBeNull();
    expect(card().querySelector('[data-slot="task-card-result"]')).toHaveTextContent('Scout failed.');
    expect(document.querySelectorAll('[data-slot="aui_assistant-message-root"], [data-slot="aui_assistant-message-pending"]')).toHaveLength(1);
  });

  it('shows Reconnecting… (never Done) while the warm-suffix child-error rebuild is in flight, then Couldn’t finish with the inline error', async () => {
    useChatStore.setState({ thinkingVisible: true, threadId: null, durableRunId: null, turnId: null });
    const prefix = activeChildPrefix();
    const suffix = activeChildFailureSuffix();
    const encoder = new TextEncoder();
    let suffixAvailable = false;
    let rebuildHeld = false;
    let held = false;
    let releaseRebuild: () => void = () => {};
    const rebuildGate = new Promise<void>((resolve) => { releaseRebuild = resolve; });
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST' && url.endsWith('/chat')) {
        let errored = false;
        const stream = new ReadableStream({
          start(controller) {
            for (const payload of prefix) controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
          },
          pull(controller) {
            if (errored) return;
            errored = true;
            controller.error(new TypeError('network connection dropped'));
          },
        });
        return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
      }
      if (url.endsWith('/chat/capabilities')) {
        return json({ image_input: { available: false }, image_output: { max_images_per_message: 4 } });
      }
      if (url.includes('/chat/threads/')) return json({ thread_id: THREAD, messages: typeof suffixAvailable !== 'undefined' && suffixAvailable ? [{ run_id: RUN, message: { id: 'history-current', role: 'assistant', content: 'Wear the coat with the boots.' } }] : [], next_cursor: null });
      if (url.includes('/chat/runs/')) {
        const accept = new Headers(init?.headers).get('accept') ?? '';
        const after = Number(new URL(url).searchParams.get('after_seq') ?? '0');
        if (accept.includes('text/event-stream')) {
          if (after === 0) {
            // The reconnect's coldRebuild read is HELD open.
            if (rebuildHeld) { held = true; await rebuildGate; }
            return sse(suffixAvailable ? [...prefix, ...suffix] : prefix);
          }
          if (after === 10) return sse(suffix);
          throw new Error(`unexpected after_seq ${after}`);
        }
        return json({
          replacement: { version: 1, kind: 'ordinary', target: null },
          run_id: RUN,
          status: suffixAvailable ? 'succeeded' : 'running',
          terminal: suffixAvailable,
          last_seq: suffixAvailable ? 17 : 10,
          events: [],
        });
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistConversationHarness />);
    await sendWarmTurn('show me my clothes');

    expect(await screen.findByText('Connection lost.')).toBeInTheDocument();
    await waitFor(() => expect(within(headerButton()).getByText('Reconnecting…', { exact: true })).toBeInTheDocument());

    // The warm suffix's authoritative rebuild is now in flight: the visible
    // pre-rebuild view has a settled child and an unresolved task call, so a
    // premature `live` truth would read Done. It must stay Reconnecting….
    suffixAvailable = true;
    rebuildHeld = true;
    fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
    await waitFor(() => expect(held).toBe(true));
    expect(card()).toHaveAttribute('data-state', 'working');
    expect(within(headerButton()).getByText('Reconnecting…', { exact: true })).toBeInTheDocument();
    expect(within(headerButton()).queryByText('Done', { exact: true })).toBeNull();
    expect(within(headerButton()).queryByText('Couldn’t finish', { exact: true })).toBeNull();
    expect(screen.queryByText('Done', { exact: true })).toBeNull();

    releaseRebuild();
    expect(await screen.findByText('I could not finish the wardrobe lookup.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('Connection lost.')).toBeNull());
    expect(card()).toHaveAttribute('data-state', 'failed');
    expect(within(headerButton()).getByText('Couldn’t finish', { exact: true })).toBeInTheDocument();
    expect(within(headerButton()).queryByText('Done', { exact: true })).toBeNull();
    expect(card().querySelector('[data-slot="task-card-result"]')).toHaveTextContent('Scout failed.');
    expect(document.querySelectorAll('[data-slot="aui_assistant-message-root"], [data-slot="aui_assistant-message-pending"]')).toHaveLength(1);
  });

  it('an unreachable resync followed by a terminal RUN_ERROR reconnect is failed without the synthetic transport error as an inline child error', async () => {
    useChatStore.setState({ thinkingVisible: true, threadId: null, durableRunId: null, turnId: null });
    const prefix = activeChildPrefix();
    const encoder = new TextEncoder();
    let suffixAvailable = false;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST' && url.endsWith('/chat')) {
        let errored = false;
        const stream = new ReadableStream({
          start(controller) {
            for (const payload of prefix) controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
          },
          pull(controller) {
            if (errored) return;
            errored = true;
            controller.error(new TypeError('network connection dropped'));
          },
        });
        return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
      }
      if (url.endsWith('/chat/capabilities')) {
        return json({ image_input: { available: false }, image_output: { max_images_per_message: 4 } });
      }
      if (url.includes('/chat/threads/')) return json({ thread_id: THREAD, messages: typeof suffixAvailable !== 'undefined' && suffixAvailable ? [{ run_id: RUN, message: { id: 'history-current', role: 'assistant', content: 'Wear the coat with the boots.' } }] : [], next_cursor: null });
      if (url.includes('/chat/runs/')) {
        const accept = new Headers(init?.headers).get('accept') ?? '';
        const after = Number(new URL(url).searchParams.get('after_seq') ?? '0');
        if (accept.includes('text/event-stream')) {
          if (after === 0) {
            // The drop's resync read is unreachable; the runtime keeps its
            // synthetic transport error on the nested child message.
            throw new TypeError('Failed to fetch');
          }
          if (after === 10 && suffixAvailable) {
            return sse([seq(11, { type: 'RUN_ERROR', message: 'The wardrobe scout failed.', code: 'child_failed' })]);
          }
          throw new Error(`unexpected after_seq ${after}`);
        }
        return json({ replacement: { version: 1, kind: 'ordinary', target: null }, run_id: RUN, status: suffixAvailable ? 'failed' : 'running', terminal: suffixAvailable, last_seq: 10, events: [] });
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistConversationHarness />);
    await sendWarmTurn('show me my clothes');

    expect(await screen.findByText('Connection lost.')).toBeInTheDocument();
    await waitFor(() => expect(within(headerButton()).getByText('Reconnecting…', { exact: true })).toBeInTheDocument());
    expect(document.body.textContent).not.toContain('network connection dropped');

    // Reconnect ends in an authoritative terminal RUN_ERROR. The synthetic
    // transport error is still on the runtime message, but it is not a child
    // SUBAGENT_ERROR and must not render as the card's inline child error.
    suffixAvailable = true;
    fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
    await waitFor(() => expect(screen.getByText('The reply failed.')).toBeInTheDocument());
    await waitFor(() => expect(screen.queryByText('Connection lost.')).toBeNull());
    expect(card()).toHaveAttribute('data-state', 'failed');
    expect(within(headerButton()).getByText('Couldn’t finish', { exact: true })).toBeInTheDocument();
    expect(within(headerButton()).queryByText('Done', { exact: true })).toBeNull();
    expect(card().querySelector('[data-slot="task-card-result"]')).toBeNull();
    expect(card().textContent).not.toContain('network connection dropped');
  });
});
