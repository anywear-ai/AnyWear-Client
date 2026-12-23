// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { fetchAuthSession, signOut } from 'aws-amplify/auth';

vi.mock('aws-amplify/auth', () => ({ fetchAuthSession: vi.fn(), signOut: vi.fn() }));

import StylistConversationHarness from './stylistConversationTestHarness';
import { lastStylistRuntime } from './stylistRuntimeTestHook';
import { useChatStore } from '../../store/chatStore';
import { useAuthStore } from '../../store/authStore';

// #528 single-branch transcript — the fresh ≥3-cycle Deny/reload reproduction.
//
// Each cycle: an earlier text turn, then a no-pretool-text `start_vto` park,
// Deny, the resumed reply and a cold reload. The Agent boundary is a small
// stateful mock: canonical GET serves every admitted user occurrence and each
// completed reply; the journal fold supplies the current run's assistant rows.
// After settlement AND after reload the exported runtime repository (not just
// the DOM) must be one linear canonical chain.

const THREAD = '11111111-1111-4111-8111-111111111111';
const RUN_IDS = [
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
] as const;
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

function wireGate(n: number): Record<string, unknown> {
  return {
    id: `approval-${n}`,
    reason: 'tool_call',
    message: 'approval required for start_vto',
    toolCallId: `call-${n}`,
    expiresAt: '2030-01-01T00:00:00.000Z',
    responseSchema: {
      type: 'object',
      properties: { approved: { type: 'boolean' } },
      required: ['approved'],
    },
  };
}

/** No assistant text precedes the tool call: the park is text-less before start_vto. */
function parkEvents(runId: string, n: number): Record<string, unknown>[] {
  return [
    event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${runId}#1` }),
    event(2, { type: 'TOOL_CALL_START', toolCallId: `call-${n}`, toolCallName: 'start_vto' }),
    event(3, { type: 'TOOL_CALL_ARGS', toolCallId: `call-${n}`, delta: '{"item":"coat"}' }),
    event(4, { type: 'TOOL_CALL_END', toolCallId: `call-${n}` }),
    event(5, {
      type: 'RUN_FINISHED', threadId: THREAD, runId: `${runId}#1`,
      outcome: { type: 'interrupt', interrupts: [wireGate(n)] },
    }),
  ];
}

function resumedEvents(runId: string, n: number): Record<string, unknown>[] {
  return [
    event(20, { type: 'RUN_STARTED', threadId: THREAD, runId: `${runId}#2` }),
    event(21, {
      type: 'TOOL_CALL_RESULT', toolCallId: `call-${n}`, content: '{"ok":true}',
      role: 'tool', messageId: `call-${n}:result`,
    }),
    event(22, { type: 'TEXT_MESSAGE_START', messageId: `m-${n}`, role: 'assistant' }),
    event(23, { type: 'TEXT_MESSAGE_CONTENT', messageId: `m-${n}`, delta: `Reply ${n}.` }),
    event(24, { type: 'TEXT_MESSAGE_END', messageId: `m-${n}` }),
    event(25, {
      type: 'RUN_FINISHED', threadId: THREAD, runId: `${runId}#2`,
      outcome: { type: 'success' },
    }),
  ];
}

interface StoredRun {
  events: Record<string, unknown>[];
  status: string;
  terminal: boolean;
}

interface Server {
  entries: Array<Record<string, unknown>>;
  runs: Record<string, StoredRun>;
  cycle: number;
  revision: number;
  posts: Array<Record<string, any>>;
}

function installServer(state: Server) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === 'POST') {
      if (url.endsWith('/images/urls')) return json({ items: [] });
      if (!url.endsWith('/chat')) throw new Error(`unexpected POST ${url}`);
      const body = JSON.parse(String(init.body)) as Record<string, any>;
      state.posts.push(body);
      const resume = Array.isArray(body.resume) && body.resume.length > 0;
      if (resume) {
        const n = state.cycle;
        const runId = RUN_IDS[n - 1]!;
        const run = state.runs[runId]!;
        const resumed = resumedEvents(runId, n);
        run.events = [...run.events, ...resumed];
        run.status = 'succeeded';
        run.terminal = true;
        state.entries.push({
          run_id: runId,
          message: { id: `history:${runId}:0`, role: 'assistant', content: `Reply ${n}.` },
        });
        state.revision += 1;
        return sse(resumed);
      }
      state.cycle += 1;
      const n = state.cycle;
      const runId = RUN_IDS[n - 1]!;
      state.entries.push({
        run_id: runId,
        message: { id: `user:${runId}:0`, role: 'user', content: `Prompt ${n}` },
        occurrence_id: `user:${runId}:0`,
      });
      state.revision += 1;
      const parked = parkEvents(runId, n);
      state.runs[runId] = { events: parked, status: 'waiting_approval', terminal: false };
      return sse(parked);
    }
    if (url.endsWith('/chat/capabilities')) {
      return json({ image_input: { available: false }, image_output: { max_images_per_message: 4 } });
    }
    if (url.includes('/chat/threads/')) {
      return json({
        thread_id: THREAD,
        transcript_revision: String(state.revision),
        operations: { send: true, edit: true, retry: true },
        messages: state.entries,
        next_cursor: null,
      });
    }
    if (url.includes('/chat/runs/')) {
      const runId = /\/chat\/runs\/([^/]+)\//.exec(url)?.[1] ?? '';
      const run = state.runs[decodeURIComponent(runId)];
      if (run === undefined) return json({ error: 'not_found' }, 404);
      if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) {
        return sse(run.events);
      }
      return json({
        replacement: { version: 1, kind: 'ordinary', target: null },
        run_id: runId,
        status: run.status,
        terminal: run.terminal,
        last_seq: run.events.length,
        events: [],
      });
    }
    if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
    throw new Error(`unexpected GET ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

async function sendTurn(text: string): Promise<void> {
  const composer = await screen.findByRole('textbox', { name: 'Message input' });
  fireEvent.change(composer, { target: { value: text } });
  fireEvent.keyDown(composer, { key: 'Enter' });
}

/**
 * The whole exported repository is one rooted linear chain, and it is exactly
 * the active thread path; the DOM shows no branch picker or Refresh control.
 */
function expectOneLinearChain(roles: readonly string[]): void {
  const runtime = lastStylistRuntime();
  expect(runtime).not.toBeNull();
  const repository = runtime!.thread.export() as {
    readonly messages: ReadonlyArray<{
      readonly message: { readonly id: string; readonly role: string };
      readonly parentId: string | null;
    }>;
  };
  const nodes = repository.messages;
  const byParent = new Map<string | null, string[]>();
  for (const node of nodes) {
    const list = byParent.get(node.parentId) ?? [];
    list.push(node.message.id);
    byParent.set(node.parentId, list);
  }
  expect(byParent.get(null) ?? []).toHaveLength(1);
  for (const children of byParent.values()) expect(children.length).toBeLessThanOrEqual(1);
  const order: string[] = [];
  let cursor: string | null = null;
  for (let index = 0; index < nodes.length; index += 1) {
    const children: string[] = byParent.get(cursor) ?? [];
    expect(children).toHaveLength(1);
    const next = children[0]!;
    cursor = next;
    order.push(next);
  }
  expect(order).toHaveLength(nodes.length);
  expect(runtime!.thread.getState().messages.map((message) => message.id)).toEqual(order);
  expect(nodes.map((node) => node.message.role)).toEqual(roles);
  expect(document.querySelectorAll('.aui-branch-picker-root')).toHaveLength(0);
  expect(screen.queryByRole('button', { name: 'Refresh' })).toBeNull();
}

function seed(): void {
  useChatStore.setState({ thinkingVisible: true, threadId: THREAD, durableRunId: null, turnId: null });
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

describe('StylistPage — ≥3-cycle Deny/reload single-chain reproduction (#528)', () => {
  it('three Deny cycles keep every prompt and reply once in order and the whole repository is one chain after settlement and reload', async () => {
    seed();
    const state: Server = { entries: [], runs: {}, cycle: 0, revision: 0, posts: [] };
    installServer(state);
    render(<StylistConversationHarness />);

    for (let n = 1; n <= 3; n += 1) {
      await sendTurn(`Prompt ${n}`);
      const deny = await screen.findByRole('button', { name: 'Deny' });
      expect(screen.getByRole('button', { name: 'Allow' })).toBeInTheDocument();
      // Option B — live park: the admitted current prompt appears exactly once.
      expect(screen.getAllByText(`Prompt ${n}`)).toHaveLength(1);
      expect(document.querySelectorAll('.aui-branch-picker-root')).toHaveLength(0);
      expect(screen.queryByRole('button', { name: 'Refresh' })).toBeNull();

      fireEvent.click(deny);
      await waitFor(() => expect(screen.getByText(`Reply ${n}.`)).toBeInTheDocument());
      // Every earlier prompt/reply pair is once, in canonical order.
      for (let previous = 1; previous <= n; previous += 1) {
        expect(screen.getAllByText(`Prompt ${previous}`)).toHaveLength(1);
        expect(screen.getAllByText(`Reply ${previous}.`)).toHaveLength(1);
      }
      const roles = Array.from({ length: n }, () => ['user', 'assistant']).flat();
      expect(screen.getAllByText(/^Prompt \d$/).map((node) => node.textContent)).toEqual(
        Array.from({ length: n }, (_, index) => `Prompt ${index + 1}`),
      );
      expect(screen.getAllByText(/^Reply \d\.$/).map((node) => node.textContent)).toEqual(
        Array.from({ length: n }, (_, index) => `Reply ${index + 1}.`),
      );
      // Option B — settled: canonical user rows + journal assistant rows rebuild
      // the whole chain; the exported repository has no alternate root/sibling.
      expectOneLinearChain(roles);

      // Reload: a fresh mount rebuilds from canonical GET + the last run's
      // journal; the chain and the once-per-prompt order are unchanged.
      cleanup();
      render(<StylistConversationHarness />);
      await waitFor(() => expect(screen.getByText(`Reply ${n}.`)).toBeInTheDocument());
      for (let previous = 1; previous <= n; previous += 1) {
        expect(screen.getAllByText(`Prompt ${previous}`)).toHaveLength(1);
        expect(screen.getAllByText(`Reply ${previous}.`)).toHaveLength(1);
      }
      // Option B — reload (settled canonical history): still exactly once.
      expectOneLinearChain(roles);
      expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Deny' })).toBeNull();
    }
    // Three prompts, three replies, three Deny decisions: no extra POST was
    // ever sent and no dismissed gate came back as a run.
    expect(state.posts).toHaveLength(6);
    expect(state.posts.filter((post) => Array.isArray(post.resume))).toHaveLength(3);
    // New admissions carry the revision of their canonical read; a resume
    // never does (it continues the same run with the same turn key).
    expect(state.posts.map((post) => post.forwardedProps?.runConfig?.anywear?.expectedRevision))
      .toEqual(['0', undefined, '2', undefined, '4', undefined]);
  });

  it('reload-parked: a parked current run shows its canonical prompt once beside the one pending gate', async () => {
    const runId = RUN_IDS[0]!;
    const currentGate = wireGate(1);
    useChatStore.setState({ thinkingVisible: true, threadId: THREAD, durableRunId: runId, turnId: 'turn-1' });
    const entries = [
      {
        run_id: runId,
        message: { id: `user:${runId}:0`, role: 'user', content: 'Prompt 1' },
        occurrence_id: `user:${runId}:0`,
      },
    ];
    const snapshotJournal = sse([
      event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${runId}#1` }),
      event(2, {
        type: 'MESSAGES_SNAPSHOT',
        messages: [
          { id: 'snapshot-user', role: 'user', content: 'Prompt 1' },
          {
            id: 'gate-draft', role: 'assistant', content: '',
            toolCalls: [{ id: 'call-1', type: 'function', function: { name: 'start_vto', arguments: '{"item":"coat"}' } }],
          },
        ],
      }),
      event(3, {
        type: 'RUN_FINISHED', threadId: THREAD, runId: `${runId}#1`,
        outcome: { type: 'interrupt', interrupts: [currentGate] },
      }),
    ]);
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') throw new Error(`unexpected POST ${url}`);
      if (url.endsWith('/chat/capabilities')) {
        return json({ image_input: { available: false }, image_output: { max_images_per_message: 4 } });
      }
      if (url.includes('/chat/threads/')) {
        return json({
          thread_id: THREAD,
          transcript_revision: '1',
          operations: { send: false, edit: false, retry: false },
          messages: entries,
          next_cursor: null,
        });
      }
      if (url.includes('/chat/runs/')) {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) return snapshotJournal;
        return json({
          replacement: { version: 1, kind: 'ordinary', target: null },
          run_id: runId,
          status: 'waiting_approval',
          terminal: false,
          last_seq: 3,
          events: [],
        });
      }
      if (url.endsWith('/chat/approvals')) {
        return json({
          approvals: [{
            id: 'approval-1', run_id: runId, tool_name: 'start_vto', args_hash: 'hash',
            expires_at: '2030-01-01T00:00:00.000Z',
          }],
        });
      }
      throw new Error(`unexpected GET ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<StylistConversationHarness />);

    expect(await screen.findByRole('button', { name: 'Allow' })).toBeInTheDocument();
    // The snapshot's own user record is dropped; the single canonical Option B
    // user occurrence is the one visible prompt (reload-parked state).
    expect(screen.getAllByText('Prompt 1')).toHaveLength(1);
    expect(document.querySelectorAll('[data-slot="aui_user-message-root"]')).toHaveLength(1);
    expect(document.querySelectorAll('.aui-branch-picker-root')).toHaveLength(0);
    expect(screen.queryByRole('button', { name: 'Refresh' })).toBeNull();
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
  });

  it('warm reapply after a dropped stream: Reconnect replays the suffix and the prompt stays once', async () => {
    seed();
    const runId = RUN_IDS[0]!;
    let admitted = false;
    let completed = false;
    const allEvents = [
      event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${runId}#1` }),
      event(2, { type: 'TEXT_MESSAGE_START', messageId: 'm-1', role: 'assistant' }),
      event(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm-1', delta: 'Reply ' }),
      event(20, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm-1', delta: '1.' }),
      event(21, { type: 'TEXT_MESSAGE_END', messageId: 'm-1' }),
      event(22, {
        type: 'RUN_FINISHED', threadId: THREAD, runId: `${runId}#1`,
        outcome: { type: 'success' },
      }),
    ];
    const prefix = allEvents.slice(0, 3);
    const userEntry = {
      run_id: runId,
      message: { id: `user:${runId}:0`, role: 'user', content: 'Warm prompt' },
      occurrence_id: `user:${runId}:0`,
    };
    const entries = [
      userEntry,
      { run_id: runId, message: { id: `history:${runId}:0`, role: 'assistant', content: 'Reply 1.' } },
    ];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') {
        if (url.endsWith('/images/urls')) return json({ items: [] });
        if (!url.endsWith('/chat')) throw new Error(`unexpected POST ${url}`);
        admitted = true;
        // The live stream drops after its partial reply text.
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            for (const payload of prefix) {
              controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
            }
            setTimeout(() => controller.error(new TypeError('network connection dropped')), 20);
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
          transcript_revision: completed ? '2' : '1',
          operations: { send: true, edit: true, retry: true },
          messages: completed ? entries : admitted ? [userEntry] : [],
          next_cursor: null,
        });
      }
      if (url.includes('/chat/runs/')) {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) {
          return sse(completed ? allEvents : prefix);
        }
        return json({
          replacement: { version: 1, kind: 'ordinary', target: null },
          run_id: runId,
          status: completed ? 'succeeded' : 'running',
          terminal: completed,
          last_seq: completed ? 22 : 3,
          events: [],
        });
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected GET ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<StylistConversationHarness />);
    await sendTurn('Warm prompt');

    const reconnect = await screen.findByRole('button', { name: 'Reconnect' });
    // Option B — applyRead after the dropped stream (still pending): the
    // canonical user occurrence is the one prompt, the journal the partial.
    expect(screen.getAllByText('Warm prompt')).toHaveLength(1);
    completed = true;
    fireEvent.click(reconnect);
    await waitFor(() => expect(screen.getByText('Reply 1.')).toBeInTheDocument());
    // Option B — warm reapply: the replayed suffix settles into the same
    // single chain, the prompt and the reply are each once.
    expect(screen.getAllByText('Warm prompt')).toHaveLength(1);
    expect(screen.getAllByText('Reply 1.')).toHaveLength(1);
    expectOneLinearChain(['user', 'assistant']);
    expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull();
  });
});
