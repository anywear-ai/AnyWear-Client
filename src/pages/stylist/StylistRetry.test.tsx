// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { fetchAuthSession, signOut } from 'aws-amplify/auth';

vi.mock('aws-amplify/auth', () => ({ fetchAuthSession: vi.fn(), signOut: vi.fn() }));

import StylistConversationHarness from './stylistConversationTestHarness';
import { armStylistRevisionGate, lastStylistRuntime } from './stylistRuntimeTestHook';
import { retryDenyReplayEvents } from './stylistRetryDenyReplayFixture';
import { useChatStore } from '../../store/chatStore';
import { useAuthStore } from '../../store/authStore';

const THREAD = '11111111-1111-4111-8111-111111111111';
const RUN1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const RUN2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const RETRY_RUN = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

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

/**
 * One macrotask between frames, as a continuation replay arrives on the wire:
 * the interrupt's canonical settle can interleave with the next event.
 */
function chunkedSse(events: readonly Record<string, unknown>[]): Response {
  return new Response(new ReadableStream({
    async start(controller) {
      for (const payload of events) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      controller.close();
    },
  }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

/** A promise the test releases explicitly to hold one server read in flight. */
function deferred(): { readonly promise: Promise<void>; readonly resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((settle) => { resolve = settle; });
  return { promise, resolve };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function assistant(id: string, text: string) {
  return { id, role: 'assistant', content: text };
}

const PRIOR = [
  {
    run_id: RUN1,
    message: { id: `user:${RUN1}:0`, role: 'user', content: 'First question' },
    occurrence_id: `user:${RUN1}:0`,
  },
  { run_id: RUN1, message: assistant(`history:${RUN1}:1`, 'First reply.') },
  {
    run_id: RUN2,
    message: { id: `user:${RUN2}:0`, role: 'user', content: 'Second question' },
    occurrence_id: `user:${RUN2}:0`,
  },
  { run_id: RUN2, message: assistant(`history:${RUN2}:1`, 'Second reply.') },
];

const AFTER = [
  PRIOR[0],
  PRIOR[1],
  PRIOR[2],
  { run_id: RETRY_RUN, message: assistant(`history:${RETRY_RUN}:1`, 'Retried reply.') },
];

function retryStream(text = 'Retried reply.'): Response {
  return sse([
    event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RETRY_RUN}#1` }),
    event(2, { type: 'TEXT_MESSAGE_START', messageId: 'retry-message', role: 'assistant' }),
    event(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'retry-message', delta: text }),
    event(4, { type: 'TEXT_MESSAGE_END', messageId: 'retry-message' }),
    event(5, { type: 'RUN_FINISHED', threadId: THREAD, runId: `${RETRY_RUN}#1`, outcome: { type: 'success' } }),
  ]);
}

/** The parked `start_vto` gate the Retry candidate's journal ends on. */
const RETRY_GATE = {
  id: 'approval-retry',
  reason: 'tool_call',
  message: 'approval required for start_vto',
  toolCallId: 'call-retry',
  expiresAt: '2030-01-01T00:00:00.000Z',
  responseSchema: {
    type: 'object',
    properties: { approved: { type: 'boolean' } },
    required: ['approved'],
  },
};

/** The pending approvals read while the Retry candidate stays parked. */
const RETRY_APPROVAL = {
  id: 'approval-retry',
  run_id: RETRY_RUN,
  tool_name: 'start_vto',
  args_hash: 'hash',
  expires_at: '2030-01-01T00:00:00.000Z',
};

/**
 * #528: the real parked Retry candidate SSE carries the text/tool rows, then
 * the run-scoped MESSAGES_SNAPSHOT (the pinned controller imports it as the
 * whole repository), then the interrupting RUN_FINISHED with the gate.
 */
function parkedRetryEvents(): Record<string, unknown>[] {
  return [
    event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RETRY_RUN}#1` }),
    event(2, { type: 'TEXT_MESSAGE_START', messageId: 'retry-message', role: 'assistant' }),
    event(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'retry-message', delta: 'Retry candidate draft.' }),
    event(4, { type: 'TEXT_MESSAGE_END', messageId: 'retry-message' }),
    event(5, { type: 'TOOL_CALL_START', toolCallId: 'call-retry', toolCallName: 'start_vto', parentMessageId: 'retry-message' }),
    event(6, { type: 'TOOL_CALL_ARGS', toolCallId: 'call-retry', delta: '{}' }),
    event(7, { type: 'TOOL_CALL_END', toolCallId: 'call-retry' }),
    event(8, {
      type: 'MESSAGES_SNAPSHOT',
      messages: [{
        id: 'retry-message', role: 'assistant', content: '',
        toolCalls: [{ id: 'call-retry', type: 'function', function: { name: 'start_vto', arguments: '{}' } }],
      }],
    }),
    event(9, {
      type: 'RUN_FINISHED', threadId: THREAD, runId: `${RETRY_RUN}#1`,
      outcome: { type: 'interrupt', interrupts: [RETRY_GATE] },
    }),
  ];
}

/**
 * The real v2 Retry candidate descriptor: a `replacement` targeting the newest
 * old reply (`history:<run>:1` anchors the reply the new attempt replaces).
 */
const RETRY_REPLACEMENT = {
  version: 1,
  kind: 'replacement',
  target: {
    anchor: `history:${RUN2}:1`,
    reply_run_id: RUN2,
    withhold_through_reply_run_id: RUN2,
  },
};

interface RetryRunRead {
  readonly afterSeq: number;
  readonly accept: string;
}

interface RetryCtx {
  readonly getChatPosts: () => Array<Record<string, any>>;
  readonly getCancelUrls: () => string[];
  readonly getHistoryRevisions: () => string[];
  readonly getRunReads: () => RetryRunRead[];
}

function installRetryFetch(options: {
  readonly chatReply?: (body: Record<string, any>) => Response | Promise<Response>;
  /** The canonical history rows the threads read returns (default PRIOR / canonicalAfter). */
  readonly history?: () => readonly unknown[];
  readonly canonicalAfter?: () => readonly unknown[];
  readonly runStatus?: string;
  readonly terminal?: boolean;
  /** Whether the retry was committed canonically (default: any accepted POST). */
  readonly canonicalAccepted?: () => boolean;
  /** The server's stop reason for a confirmed cancel (default `client_cancel`). */
  readonly cancelStopReason?: string;
  /** The committed journal events the run-events read returns (SSE/JSON). */
  readonly journalEvents?: readonly Record<string, unknown>[];
  /** The pending rows the approvals read returns (default none). */
  readonly approvals?: readonly Record<string, unknown>[];
  /** The canonical transcript operations (blocked while a candidate is parked). */
  readonly operations?: { readonly send: boolean; readonly edit: boolean; readonly retry: boolean };
  /** The `replacement` descriptor the candidate run JSON reports (default the real Retry replacement). */
  readonly replacement?: Record<string, unknown>;
} = {}): RetryCtx {
  let accepted = false;
  const posts: Array<Record<string, any>> = [];
  const cancels: string[] = [];
  const revisions: string[] = [];
  const runReads: RetryRunRead[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === 'POST') {
      if (url.endsWith('/images/urls')) return json({ items: [] });
      if (url.endsWith('/chat')) {
        const body = JSON.parse(String(init.body)) as Record<string, any>;
        posts.push(body);
        if (options.runStatus === undefined) accepted = true;
        return options.chatReply?.(body) ?? retryStream();
      }
      const cancelMatch = /\/chat\/runs\/([^/]+)\/cancel$/.exec(url);
      if (cancelMatch !== null) {
        cancels.push(url);
        return json({
          run_id: decodeURIComponent(cancelMatch[1]!),
          status: 'cancelled',
          terminal: true,
          outcome: 'cancelled',
          stop_reason: options.cancelStopReason ?? 'client_cancel',
          error_code: null,
          last_seq: 9,
        });
      }
      throw new Error(`unexpected POST ${url}`);
    }
    if (url.endsWith('/chat/capabilities')) {
      return json({ image_input: { available: false }, image_output: { max_images_per_message: 4 } });
    }
    if (url.includes('/chat/threads/')) {
      const canonicalAccepted = options.canonicalAccepted === undefined
        ? accepted
        : options.canonicalAccepted();
      const revision = canonicalAccepted ? '6' : '5';
      revisions.push(revision);
      return json({
        thread_id: THREAD,
        transcript_revision: revision,
        operations: options.operations ?? { send: true, edit: true, retry: true },
        messages: options.history?.()
          ?? (canonicalAccepted ? (options.canonicalAfter?.() ?? AFTER) : PRIOR),
        next_cursor: null,
      });
    }
    if (url.includes('/chat/runs/')) {
      const accept = new Headers(init?.headers).get('accept') ?? '';
      runReads.push({ afterSeq: Number(new URL(url).searchParams.get('after_seq') ?? '0'), accept });
      if (accept.includes('text/event-stream')) {
        return sse(options.journalEvents ?? []);
      }
      return json({
        replacement: options.replacement ?? RETRY_REPLACEMENT,
        run_id: RETRY_RUN,
        status: options.runStatus ?? 'succeeded',
        terminal: options.terminal ?? true,
        last_seq: options.journalEvents?.length ?? 5,
        events: [],
      });
    }
    if (url.endsWith('/chat/approvals')) return json({ approvals: options.approvals ?? [] });
    throw new Error(`unexpected GET ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  return {
    getChatPosts: () => posts,
    getCancelUrls: () => cancels,
    getHistoryRevisions: () => revisions,
    getRunReads: () => runReads,
  };
}

function seed(): void {
  useChatStore.setState({ thinkingVisible: true, threadId: THREAD, durableRunId: null, turnId: null });
}

/** #528: one canonical chain only — no alternate root, no off-path sibling. */
function expectSingleChain(ids: readonly string[]): void {
  const runtime = lastStylistRuntime();
  expect(runtime).not.toBeNull();
  const repository = runtime!.thread.export() as {
    readonly messages: ReadonlyArray<{ readonly message: { readonly id: string }; readonly parentId: string | null }>;
  };
  const nodes = repository.messages;
  const byParent = new Map<string | null, string[]>();
  for (const node of nodes) {
    const list = byParent.get(node.parentId) ?? [];
    list.push(node.message.id);
    byParent.set(node.parentId, list);
  }
  // Exactly one root and at most one child per node: the whole repository is a
  // single linear chain, not just the active path.
  expect(byParent.get(null) ?? []).toHaveLength(1);
  for (const children of byParent.values()) expect(children.length).toBeLessThanOrEqual(1);
  expect(nodes).toHaveLength(ids.length);
  // The chain order from the root equals the canonical projection.
  const order: string[] = [];
  let cursor: string | null = null;
  for (let index = 0; index < nodes.length; index += 1) {
    const children: string[] = byParent.get(cursor) ?? [];
    expect(children).toHaveLength(1);
    const next: string = children[0]!;
    cursor = next;
    order.push(next);
  }
  expect(order).toEqual(ids);
}

/**
 * A failed Retry candidate left no canonical trace: the old chain is back once,
 * the failure banner is shown, and the still-current transcript offers its
 * admissions again (the pending display owned by that Retry was released).
 */
async function expectOldChainRestoredAndUnlocked(context: RetryCtx): Promise<void> {
  await waitFor(() => expect(screen.getByText('The reply failed.')).toBeInTheDocument());
  await waitFor(() => expect(document.querySelectorAll(
    '[data-slot="aui_assistant-message-root"][data-role="assistant"]',
  )).toHaveLength(2));
  expect(screen.getAllByText('First reply.')).toHaveLength(1);
  expect(screen.getAllByText('Second reply.')).toHaveLength(1);
  expect(screen.queryByText('Retried reply.')).toBeNull();
  expect(screen.queryByText('Retry candidate partial.')).toBeNull();
  expect(screen.queryByText('Retry candidate draft.')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Deny' })).toBeNull();
  expect(document.querySelectorAll('[data-slot="aui_assistant-message-pending"]')).toHaveLength(0);
  expect(document.querySelectorAll('.aui-branch-picker-root')).toHaveLength(0);
  expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  expect(screen.getAllByRole('button', { name: 'Retry' })).toHaveLength(1);
  expect(screen.getByRole('button', { name: 'Retry' })).toBeEnabled();
  // The rollback also adopts the server's current `operations`: the canonical
  // user occurrence offers its Edit action again (hover reveals the autohidden
  // bar).
  const newestUser = screen.getByText('Second question').closest<HTMLElement>(
    '[data-slot="aui_user-message-root"]',
  );
  expect(newestUser).not.toBeNull();
  fireEvent.mouseEnter(newestUser!);
  expect(await within(newestUser!).findByRole('button', { name: 'Edit' })).toBeEnabled();
  expect(document.querySelectorAll('.aui-user-action-edit').length).toBeGreaterThan(0);
  expectSingleChain([`user:${RUN1}:0`, `history:${RUN1}:1`, `user:${RUN2}:0`, `history:${RUN2}:1`]);
  expect(new Set(context.getHistoryRevisions())).toEqual(new Set(['5']));
  expect(context.getCancelUrls()).toHaveLength(0);
  const composer = screen.getByRole('textbox', { name: 'Message input' });
  fireEvent.change(composer, { target: { value: 'A new message after the failed Retry' } });
  await waitFor(() => expect(screen.getByRole('button', { name: 'Send message' })).toBeEnabled());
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

describe('StylistPage — newest-leaf Retry (#528)', () => {
  it('offers Retry only on the newest committed assistant reply and sends retryTarget with the expected revision', async () => {
    seed();
    const context = installRetryFetch();
    render(<StylistConversationHarness />);
    await waitFor(() => expect(screen.getByText('Second reply.')).toBeInTheDocument());

    const roots = [...document.querySelectorAll<HTMLElement>('[data-slot="aui_assistant-message-root"]')];
    expect(roots).toHaveLength(2);
    // Older reply: hover reveals its action bar (Copy/More) but never Retry.
    fireEvent.mouseEnter(roots[0]!);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(within(roots[0]!).queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(within(roots[1]!).getAllByRole('button', { name: 'Retry' })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Retry' })).toHaveLength(1);
    for (const name of ['Refresh', 'Reload', 'Previous', 'Next']) {
      expect(screen.queryByRole('button', { name })).toBeNull();
    }

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(context.getChatPosts()).toHaveLength(1));
    const body = context.getChatPosts()[0]!;
    const anywear = body.forwardedProps.runConfig.anywear as Record<string, unknown>;
    expect(anywear.retryTarget).toEqual({ version: 1, targetAssistantId: `history:${RUN2}:1` });
    expect(anywear.expectedRevision).toBe('5');
    expect(anywear.reloadTarget).toBeUndefined();
    expect(typeof body.forwardedProps.turnId).toBe('string');
    // Retry carries no new user occurrence.
    const messages = body.messages as Array<{ role?: string }>;
    expect(messages.filter((message) => message.role === 'user')).toHaveLength(2);
    expect(messages[messages.length - 1]?.role).toBe('assistant');

    await waitFor(() => expect(screen.getByText('Retried reply.')).toBeInTheDocument());
    await waitFor(() => expect(screen.queryByText('Second reply.')).toBeNull());
    expect(screen.getAllByText('Retried reply.')).toHaveLength(1);
    expect(screen.getByText('First reply.')).toBeInTheDocument();
    expect(screen.getByText('First question')).toBeInTheDocument();
    expect(screen.getByText('Second question')).toBeInTheDocument();
    expectSingleChain([`user:${RUN1}:0`, `history:${RUN1}:1`, `user:${RUN2}:0`, `history:${RETRY_RUN}:1`]);

    // Reload agrees: the retried reply is canonical and appears in place once.
    cleanup();
    render(<StylistConversationHarness />);
    await waitFor(() => expect(screen.getByText('Retried reply.')).toBeInTheDocument());
    expect(screen.queryByText('Second reply.')).toBeNull();
    expect(screen.getAllByText('Retried reply.')).toHaveLength(1);
    expectSingleChain([`user:${RUN1}:0`, `history:${RUN1}:1`, `user:${RUN2}:0`, `history:${RETRY_RUN}:1`]);
    expect(context.getChatPosts()).toHaveLength(1);
  });

  it('restores the still-canonical old reply when the Retry candidate fails (no ghost, overlay cleared)', async () => {
    seed();
    const context = installRetryFetch({
      chatReply: () => sse([
        event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RETRY_RUN}#1` }),
        event(2, { type: 'TEXT_MESSAGE_START', messageId: 'retry-message', role: 'assistant' }),
        event(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'retry-message', delta: 'Retry candidate partial.' }),
        event(4, { type: 'RUN_ERROR', message: 'The stylist failed.', code: 'model_error' }),
      ]),
      runStatus: 'failed',
    });
    render(<StylistConversationHarness />);
    await waitFor(() => expect(screen.getByText('Second reply.')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(context.getChatPosts()).toHaveLength(1));
    await waitFor(() => expect(screen.getByText('The reply failed.')).toBeInTheDocument());

    // The old reply is still canonical: the candidate is gone, exactly once.
    expect(screen.getByText('Second reply.')).toBeInTheDocument();
    expect(screen.queryByText('Retry candidate partial.')).toBeNull();
    expect(screen.queryByText('Retried reply.')).toBeNull();
    const roots = document.querySelectorAll('[data-slot="aui_assistant-message-root"]');
    expect(roots).toHaveLength(2);
    expectSingleChain([`user:${RUN1}:0`, `history:${RUN1}:1`, `user:${RUN2}:0`, `history:${RUN2}:1`]);
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });

  it('hides Retry and Edit while a Retry admission is pending (pending-overlay guard)', async () => {
    seed();
    let release: ((response: Response) => void) | null = null;
    const pending = new Promise<Response>((resolve) => { release = resolve; });
    const context = installRetryFetch({ chatReply: () => pending });
    render(<StylistConversationHarness />);
    await waitFor(() => expect(screen.getByText('Second reply.')).toBeInTheDocument());

    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(context.getChatPosts()).toHaveLength(1));

    // While pending there is exactly one reply slot and no message action can
    // start another admission.
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull());
    const roots = document.querySelectorAll('[data-slot="aui_assistant-message-root"]');
    expect(roots.length).toBeLessThanOrEqual(3);
    expect(document.querySelectorAll('.aui-branch-picker-root')).toHaveLength(0);

    release!(retryStream());
    await waitFor(() => expect(screen.getByText('Retried reply.')).toBeInTheDocument());
    expect(screen.queryByText('Second reply.')).toBeNull();
    expect(context.getChatPosts()).toHaveLength(1);
    expectSingleChain([`user:${RUN1}:0`, `history:${RUN1}:1`, `user:${RUN2}:0`, `history:${RETRY_RUN}:1`]);
  });

  it('Stop during a live Retry candidate cancels it and restores the still-canonical old reply', async () => {
    seed();
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const payload of [
          event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RETRY_RUN}#1` }),
          event(2, { type: 'TEXT_MESSAGE_START', messageId: 'retry-message', role: 'assistant' }),
          event(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'retry-message', delta: 'Retry candidate partial.' }),
        ]) controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
      },
    });
    const context = installRetryFetch({
      chatReply: () => new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
      canonicalAccepted: () => false,
    });
    render(<StylistConversationHarness />);
    await waitFor(() => expect(screen.getByText('Second reply.')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(context.getChatPosts()).toHaveLength(1));
    await screen.findByText('Retry candidate partial.');
    fireEvent.click(await screen.findByRole('button', { name: 'Stop generating' }));
    await waitFor(() => expect(context.getCancelUrls()).toHaveLength(1));
    expect(context.getCancelUrls()[0]).toContain(`/chat/runs/${RETRY_RUN}/cancel`);

    // Confirmed cancellation is not a success: the candidate and its partial
    // output are gone, the old reply is canonical and the whole repository is
    // the one linear chain again.
    await waitFor(() => expect(screen.queryByText('Retry candidate partial.')).toBeNull());
    expect(screen.getByText('Second reply.')).toBeInTheDocument();
    expect(screen.queryByText('Retried reply.')).toBeNull();
    expect(context.getChatPosts()).toHaveLength(1);
    expectSingleChain([`user:${RUN1}:0`, `history:${RUN1}:1`, `user:${RUN2}:0`, `history:${RUN2}:1`]);
  });

  it('hides Edit and Retry while a Retry candidate is running, with no branch picker', async () => {
    seed();
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const payload of [
          event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RETRY_RUN}#1` }),
          event(2, { type: 'TEXT_MESSAGE_START', messageId: 'retry-message', role: 'assistant' }),
          event(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'retry-message', delta: 'Retry candidate partial.' }),
        ]) controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
      },
    });
    const context = installRetryFetch({
      chatReply: () => new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
      canonicalAccepted: () => false,
    });
    render(<StylistConversationHarness />);
    await waitFor(() => expect(screen.getByText('Second reply.')).toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(context.getChatPosts()).toHaveLength(1));
    await screen.findByText('Retry candidate partial.');
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull());
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(document.querySelectorAll('.aui-user-action-edit')).toHaveLength(0);
    expect(document.querySelectorAll('.aui-branch-picker-root')).toHaveLength(0);
  });

  it('hides Edit and Retry after a 409 run_active conflict', async () => {
    seed();
    const context = installRetryFetch({
      chatReply: () => json({ error: 'run_active', run_id: RETRY_RUN, status: 'running' }, 409),
      canonicalAccepted: () => false,
    });
    render(<StylistConversationHarness />);
    await waitFor(() => expect(screen.getByText('Second reply.')).toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(context.getChatPosts()).toHaveLength(1));
    expect(await screen.findByText('Another reply is already running in this conversation.'))
      .toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull());
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(screen.getByText('Second reply.')).toBeInTheDocument();
    expect(screen.queryByText('Retried reply.')).toBeNull();
  });

  it('Deny on a parked Retry candidate sends resume[] approved:false and the retry_denied cancellation restores the old canonical reply', async () => {
    seed();
    const parkedEvents = parkedRetryEvents();
    const operations = { send: true, edit: true, retry: true };
    const journal = [...parkedEvents];
    const approvals: Record<string, unknown>[] = [RETRY_APPROVAL];
    // The Agent's answer to approved:false on a Retry candidate: the
    // continuation SSE replays the parked candidate stream and ends in a
    // SECOND RUN_FINISHED for the same run (cancelled / retry_denied). The
    // pinned AG-UI validator rejects that terminator before event delivery, so
    // the cancellation is observable only through the candidate's status.
    const cancelledRetry = event(10, {
      type: 'RUN_FINISHED', threadId: THREAD, runId: `${RETRY_RUN}#1`,
      outcome: { type: 'cancelled', stopReason: 'retry_denied' },
    });
    const options = {
      chatReply: (body: Record<string, any>): Response | Promise<Response> => {
        if (Array.isArray(body.resume) && body.resume.length > 0) {
          // The denial committed the cancellation: canonical reads now report
          // the terminal cancelled run (operations open) and no pending gate.
          operations.send = true;
          operations.edit = true;
          operations.retry = true;
          options.runStatus = 'cancelled';
          options.terminal = true;
          approvals.length = 0;
          journal.push(cancelledRetry);
          return chunkedSse([...parkedEvents, cancelledRetry]);
        }
        // The admitted candidate is waiting on its gate: while parked the
        // authoritative canonical history page advertises blocked operations.
        operations.send = false;
        operations.edit = false;
        operations.retry = false;
        return sse(parkedEvents);
      },
      // The canonical rebuild after the park reads the same candidate journal
      // the live SSE delivered, plus the authoritative pending approval row.
      journalEvents: journal,
      approvals,
      runStatus: 'waiting_approval',
      terminal: false,
      canonicalAccepted: () => false,
      operations,
    };
    const context = installRetryFetch(options);
    render(<StylistConversationHarness />);
    await waitFor(() => expect(screen.getByText('Second reply.')).toBeInTheDocument());
    expect(context.getHistoryRevisions().at(-1)).toBe('5');

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(context.getChatPosts()).toHaveLength(1));
    // While parked, the run-scoped snapshot's candidate gate and BOTH old
    // canonical replies are visible: the canonical rebuild restores the
    // committed chain and appends only the one transient Retry candidate. The
    // summoned session thread classifies that candidate pending in
    // `pendingReplyDisplay` state (no separate root slot), so it is the third
    // assistant root beside the two canonical ones.
    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: 'Deny' })).toHaveLength(1);
      expect(screen.getAllByText('First reply.')).toHaveLength(1);
      expect(screen.getAllByText('Second reply.')).toHaveLength(1);
      expect(document.querySelectorAll('[data-slot="aui_assistant-message-root"][data-role="assistant"]'))
        .toHaveLength(3);
    });
    const deny = screen.getByRole('button', { name: 'Deny' });
    expect(deny).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Allow' })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Allow' })).toHaveLength(1);
    const assistantRoots = [...document.querySelectorAll<HTMLElement>(
      '[data-slot="aui_assistant-message-root"][data-role="assistant"]',
    )];
    expect(assistantRoots).toHaveLength(3);
    const [firstRoot, secondRoot, candidateRoot] = assistantRoots as [
      HTMLElement, HTMLElement, HTMLElement,
    ];
    expect(firstRoot).toHaveTextContent('First reply.');
    expect(secondRoot).toHaveTextContent('Second reply.');
    expect(candidateRoot).toHaveTextContent('start_vto');
    expect(candidateRoot.contains(deny)).toBe(true);
    // Both committed replies stay before the one candidate approval gate.
    for (const committedRoot of [firstRoot, secondRoot]) {
      expect(
        committedRoot.compareDocumentPosition(candidateRoot) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }
    // The pending-reply classification keeps admission actions unavailable:
    // no Retry or Edit is offered while the Retry candidate is parked.
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(document.querySelectorAll('.aui-user-action-edit')).toHaveLength(0);
    expect(document.querySelectorAll('.aui-branch-picker-root')).toHaveLength(0);

    fireEvent.click(deny);
    await waitFor(() => expect(context.getChatPosts()).toHaveLength(2));
    // The parked candidate is denied through the official server path: a
    // resume[] entry with approved:false, never a local success or a cancel.
    expect(context.getChatPosts()[1]?.resume).toEqual([
      { interruptId: 'approval-retry', status: 'resolved', payload: { approved: false } },
    ]);
    expect(context.getCancelUrls()).toHaveLength(0);

    // The server's terminal cancelled/retry_denied outcome is not success: the
    // old canonical reply returns once, the overlay and gate are gone, and the
    // transcript revision is unchanged. The parked page's blocked `operations`
    // and the validator's synthetic failure are reconciled from that
    // authoritative cancelled state, not shown as an error.
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Deny' })).toBeNull();
      expect(screen.getAllByRole('button', { name: 'Retry' })).toHaveLength(1);
      expect(screen.getAllByText('First reply.')).toHaveLength(1);
      expect(screen.getAllByText('Second reply.')).toHaveLength(1);
    });
    expect(screen.queryByText('The reply failed.')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reconnect' })).toBeNull();
    expect(screen.getAllByText('Second reply.')).toHaveLength(1);
    expect(screen.queryByText('Retried reply.')).toBeNull();
    expect(document.querySelectorAll('[data-slot="aui_assistant-message-pending"]')).toHaveLength(0);
    expect(document.querySelectorAll('[data-slot="aui_assistant-message-root"][data-role="assistant"]')).toHaveLength(2);
    expect(screen.getByText('First reply.')).toBeInTheDocument();
    expect(screen.getAllByText('Second question')).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Retry' })).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Retry' })).toBeEnabled();
    // The rollback adopted the fresh canonical operations: Edit is offered on
    // the canonical user occurrences again (hover reveals the autohidden bar),
    // and Send is back after typing.
    const newestUser = screen.getByText('Second question').closest<HTMLElement>(
      '[data-slot="aui_user-message-root"]',
    );
    expect(newestUser).not.toBeNull();
    fireEvent.mouseEnter(newestUser!);
    expect(await within(newestUser!).findByRole('button', { name: 'Edit' })).toBeEnabled();
    expect(document.querySelectorAll('.aui-user-action-edit').length).toBeGreaterThan(0);
    const composer = screen.getByRole('textbox', { name: 'Message input' });
    fireEvent.change(composer, { target: { value: 'A follow-up after the denied Retry' } });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send message' })).toBeEnabled());
    expectSingleChain([`user:${RUN1}:0`, `history:${RUN1}:1`, `user:${RUN2}:0`, `history:${RUN2}:1`]);
    expect(new Set(context.getHistoryRevisions())).toEqual(new Set(['5']));
    expect(screen.queryByRole('button', { name: 'Refresh' })).toBeNull();
    expect(document.querySelectorAll('.aui-branch-picker-root')).toHaveLength(0);
  });

  it('Deny on the real captured Retry replay admits the next Send without the latched pending interrupt', async () => {
    seed();
    const realReplay = retryDenyReplayEvents();
    const realParked = realReplay.slice(0, -1);
    const operations = { send: true, edit: true, retry: true };
    const journal = [...realParked];
    const approvals: Record<string, unknown>[] = [RETRY_APPROVAL];
    const FOLLOW_RUN = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    const followPrompt = 'Which boots go with it?';
    const followUpEvents = [
      event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${FOLLOW_RUN}#1` }),
      event(2, { type: 'TEXT_MESSAGE_START', messageId: 'followup-message', role: 'assistant' }),
      event(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'followup-message', delta: 'Follow-up reply.' }),
      event(4, { type: 'TEXT_MESSAGE_END', messageId: 'followup-message' }),
      event(5, { type: 'RUN_FINISHED', threadId: THREAD, runId: `${FOLLOW_RUN}#1`, outcome: { type: 'success' } }),
    ];
    const canonicalFollow = [
      ...PRIOR,
      {
        run_id: FOLLOW_RUN,
        message: { id: `user:${FOLLOW_RUN}:0`, role: 'user', content: followPrompt },
        occurrence_id: `user:${FOLLOW_RUN}:0`,
      },
      { run_id: FOLLOW_RUN, message: assistant(`history:${FOLLOW_RUN}:1`, 'Follow-up reply.') },
    ];
    let admissions = 0;
    let followAccepted = false;
    const options = {
      chatReply: (body: Record<string, any>): Response | Promise<Response> => {
        if (Array.isArray(body.resume) && body.resume.length > 0) {
          // Real chunked replay: 83 events, including the parked interrupt and
          // then the duplicate cancelled RUN_FINISHED the validator rejects.
          operations.send = true;
          operations.edit = true;
          operations.retry = true;
          options.runStatus = 'cancelled';
          options.terminal = true;
          approvals.length = 0;
          journal.length = 0;
          journal.push(...realReplay);
          return chunkedSse(realReplay);
        }
        admissions += 1;
        if (admissions === 1) {
          operations.send = false;
          operations.edit = false;
          operations.retry = false;
          return sse(realParked);
        }
        // The first Send after the Deny cleanup is an ordinary new turn.
        followAccepted = true;
        options.runStatus = 'succeeded';
        options.terminal = true;
        approvals.length = 0;
        journal.length = 0;
        journal.push(...followUpEvents);
        return sse(followUpEvents);
      },
      journalEvents: journal,
      approvals,
      runStatus: 'waiting_approval',
      terminal: false,
      canonicalAccepted: () => followAccepted,
      canonicalAfter: () => canonicalFollow,
      operations,
    };
    const context = installRetryFetch(options);
    render(<StylistConversationHarness />);
    await waitFor(() => expect(screen.getByText('Second reply.')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(context.getChatPosts()).toHaveLength(1));
    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: 'Deny' })).toHaveLength(1);
      expect(screen.getAllByText('First reply.')).toHaveLength(1);
      expect(screen.getAllByText('Second reply.')).toHaveLength(1);
    }, { timeout: 5000 });

    fireEvent.click(screen.getByRole('button', { name: 'Deny' }));
    await waitFor(() => expect(context.getChatPosts()).toHaveLength(2));
    // The real 83-event replay takes a few seconds in jsdom (one macrotask per
    // frame); the post-Deny cleanup wait needs the longer timeout.
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Deny' })).toBeNull();
      expect(screen.getAllByRole('button', { name: 'Retry' })).toHaveLength(1);
      expect(screen.getAllByText('First reply.')).toHaveLength(1);
      expect(screen.getAllByText('Second reply.')).toHaveLength(1);
      expect(document.querySelectorAll('[data-slot="aui_assistant-message-root"][data-role="assistant"]'))
        .toHaveLength(2);
    }, { timeout: 10000 });
    expect(screen.queryByText('The reply failed.')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Retry' })).toHaveLength(1);
    expect(screen.queryByText('Retried reply.')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull();
    expect(document.querySelectorAll('.aui-branch-picker-root')).toHaveLength(0);

    // Actually click Send: the follow-up must reach the server (third POST)
    // instead of throwing the pinned client's pending-interrupt validation error.
    const composer = screen.getByRole('textbox', { name: 'Message input' });
    fireEvent.change(composer, { target: { value: followPrompt } });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send message' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
    await waitFor(() => expect(context.getChatPosts()).toHaveLength(3), { timeout: 5000 });
    expect(context.getChatPosts()[2]?.resume).toBeUndefined();
    expect(context.getChatPosts()[2]?.forwardedProps.runConfig.anywear.expectedRevision).toBe('5');

    await waitFor(() => expect(screen.getByText('Follow-up reply.')).toBeInTheDocument(), { timeout: 5000 });
    expect(screen.queryByText('The reply failed.')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(screen.getByText(followPrompt)).toBeInTheDocument();
    expect(composer).toHaveValue('');
    expect(screen.getByRole('button', { name: 'Send message' })).toBeInTheDocument();
  }, 20000);

  it('Allow on a parked Retry candidate that fails restores the old replies and unlocks the composer', async () => {
    seed();
    const parkedEvents = parkedRetryEvents();
    const operations = { send: true, edit: true, retry: true };
    const journal = [...parkedEvents];
    const resumeEvents = [
      event(10, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RETRY_RUN}#2` }),
      event(11, { type: 'TEXT_MESSAGE_START', messageId: 'retry-message', role: 'assistant' }),
      event(12, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'retry-message', delta: 'Retry candidate partial.' }),
      event(13, { type: 'RUN_ERROR', message: 'The stylist failed.', code: 'model_error' }),
    ];
    const approvals: Record<string, unknown>[] = [RETRY_APPROVAL];
    const FOLLOW_RUN = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    const followPrompt = 'A new message after the failed Retry';
    const followUpEvents = [
      event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${FOLLOW_RUN}#1` }),
      event(2, { type: 'TEXT_MESSAGE_START', messageId: 'followup-message', role: 'assistant' }),
      event(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'followup-message', delta: 'Follow-up reply.' }),
      event(4, { type: 'TEXT_MESSAGE_END', messageId: 'followup-message' }),
      event(5, { type: 'RUN_FINISHED', threadId: THREAD, runId: `${FOLLOW_RUN}#1`, outcome: { type: 'success' } }),
    ];
    const canonicalFollow = [
      ...PRIOR,
      {
        run_id: FOLLOW_RUN,
        message: { id: `user:${FOLLOW_RUN}:0`, role: 'user', content: followPrompt },
        occurrence_id: `user:${FOLLOW_RUN}:0`,
      },
      { run_id: FOLLOW_RUN, message: assistant(`history:${FOLLOW_RUN}:1`, 'Follow-up reply.') },
    ];
    let admissions = 0;
    let followAccepted = false;
    const options = {
      chatReply: (body: Record<string, any>): Response | Promise<Response> => {
        if (Array.isArray(body.resume) && body.resume.length > 0) {
          // The resumed candidate failed terminally: the canonical page reports
          // the failed run and is no longer blocked.
          operations.send = true;
          operations.edit = true;
          operations.retry = true;
          options.runStatus = 'failed';
          options.terminal = true;
          approvals.length = 0;
          journal.push(...resumeEvents);
          return sse(resumeEvents);
        }
        admissions += 1;
        if (admissions === 1) {
          // The admitted candidate is waiting on its gate: while parked the
          // authoritative canonical history page advertises blocked operations.
          operations.send = false;
          operations.edit = false;
          operations.retry = false;
          return sse(parkedEvents);
        }
        // The first Send after the failed Retry rollback is an ordinary new turn.
        followAccepted = true;
        options.runStatus = 'succeeded';
        options.terminal = true;
        journal.length = 0;
        journal.push(...followUpEvents);
        return sse(followUpEvents);
      },
      journalEvents: journal,
      approvals,
      runStatus: 'waiting_approval',
      terminal: false,
      canonicalAccepted: () => followAccepted,
      canonicalAfter: () => canonicalFollow,
      operations,
    };
    const context = installRetryFetch(options);
    render(<StylistConversationHarness />);
    await waitFor(() => expect(screen.getByText('Second reply.')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(context.getChatPosts()).toHaveLength(1));
    // The canonical park state: both old replies beside the one candidate gate
    // on a third assistant root.
    await waitFor(() => {
      expect(screen.getAllByText('First reply.')).toHaveLength(1);
      expect(screen.getAllByText('Second reply.')).toHaveLength(1);
      expect(screen.getAllByRole('button', { name: 'Allow' })).toHaveLength(1);
      expect(document.querySelectorAll('[data-slot="aui_assistant-message-root"][data-role="assistant"]'))
        .toHaveLength(3);
    });

    fireEvent.click(screen.getByRole('button', { name: 'Allow' }));
    await waitFor(() => expect(context.getChatPosts()).toHaveLength(2));
    expect(context.getChatPosts()[1]?.resume).toEqual([
      { interruptId: 'approval-retry', status: 'resolved', payload: { approved: true } },
    ]);

    // The resumed candidate terminates in RUN_ERROR model_error. The
    // orchestrator rolls its snapshot back; the display owned by that Retry
    // must be released with it or the restored old replies stay locked.
    await expectOldChainRestoredAndUnlocked(context);
    // The genuine failure banner is still the rollback's required state.
    expect(screen.getByText('The reply failed.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    // Actually click Send: the follow-up must reach the server (third POST)
    // instead of throwing the pinned client's pending-interrupt validation error.
    const send = screen.getByRole('button', { name: 'Send message' });
    await waitFor(() => expect(send).toBeEnabled());
    fireEvent.click(send);
    await waitFor(() => expect(context.getChatPosts()).toHaveLength(3), { timeout: 5000 });
    expect(context.getChatPosts()[2]?.resume).toBeUndefined();
    expect(context.getChatPosts()[2]?.forwardedProps.runConfig.anywear.expectedRevision).toBe('5');
    await waitFor(() => expect(screen.getByText('Follow-up reply.')).toBeInTheDocument(), { timeout: 5000 });
  }, 20000);

  it('Reconnect on a dropped resumed Retry that ends in RUN_ERROR restores the old replies and unlocks the composer', async () => {
    seed();
    const parkedEvents = parkedRetryEvents();
    const resumeEvents = [
      event(10, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RETRY_RUN}#2` }),
      event(11, { type: 'TEXT_MESSAGE_START', messageId: 'retry-message', role: 'assistant' }),
      event(12, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'retry-message', delta: 'Retry candidate partial.' }),
    ];
    const journal = [...parkedEvents];
    const approvals: Record<string, unknown>[] = [RETRY_APPROVAL];
    const operations = { send: true, edit: true, retry: true };
    const droppedResume = (): Response => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const payload of resumeEvents) {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
          }
          setTimeout(() => controller.error(new TypeError('network connection dropped')), 20);
        },
      });
      return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    };
    const fetchOptions: {
      journalEvents: Record<string, unknown>[];
      approvals: Record<string, unknown>[];
      operations: { send: boolean; edit: boolean; retry: boolean };
      runStatus: string;
      terminal: boolean;
      chatReply: (body: Record<string, any>) => Response | Promise<Response>;
      canonicalAccepted: () => boolean;
    } = {
      journalEvents: journal,
      approvals,
      operations,
      runStatus: 'waiting_approval',
      terminal: false,
      chatReply: (body) => {
        if (Array.isArray(body.resume) && body.resume.length > 0) return droppedResume();
        // The admitted candidate is waiting on its gate: while parked the
        // authoritative canonical history page advertises blocked operations.
        operations.send = false;
        operations.edit = false;
        operations.retry = false;
        return sse(parkedEvents);
      },
      canonicalAccepted: () => false,
    };
    const context = installRetryFetch(fetchOptions);
    render(<StylistConversationHarness />);
    await waitFor(() => expect(screen.getByText('Second reply.')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(context.getChatPosts()).toHaveLength(1));
    await waitFor(() => {
      expect(screen.getAllByText('First reply.')).toHaveLength(1);
      expect(screen.getAllByText('Second reply.')).toHaveLength(1);
      expect(screen.getAllByRole('button', { name: 'Allow' })).toHaveLength(1);
      expect(document.querySelectorAll('[data-slot="aui_assistant-message-root"][data-role="assistant"]'))
        .toHaveLength(3);
    });

    fireEvent.click(screen.getByRole('button', { name: 'Allow' }));
    await waitFor(() => expect(context.getChatPosts()).toHaveLength(2));
    await waitFor(() => expect(screen.getByText('Connection lost.')).toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Reconnect' })).toBeInTheDocument();
    // The dropped stream did not roll back: the pending Retry still owns the
    // reply slot, so no new admission is offered before Reconnect.
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();

    // The server persisted the resumed attempt's terminal RUN_ERROR.
    journal.push(
      ...resumeEvents,
      event(13, { type: 'RUN_ERROR', message: 'The stylist failed.', code: 'model_error' }),
    );
    fetchOptions.runStatus = 'failed';
    fetchOptions.terminal = true;
    operations.send = true;
    operations.edit = true;
    operations.retry = true;
    approvals.length = 0;
    const readsBeforeReconnect = context.getRunReads().length;

    fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
    await expectOldChainRestoredAndUnlocked(context);
    // Reconnect (warmReattach) read the candidate's journal tail and found the
    // terminal RUN_ERROR, which is what rolled the pending Retry back.
    expect(context.getRunReads().slice(readsBeforeReconnect)
      .some((read) => read.accept.includes('text/event-stream'))).toBe(true);
  });


  it('keeps the rollback reconciliation gate when a pending-Retry reconnect failure returns', async () => {
    seed();
    const parkedEvents = parkedRetryEvents();
    const resumeEvents = [
      event(10, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RETRY_RUN}#2` }),
      event(11, { type: 'TEXT_MESSAGE_START', messageId: 'retry-message', role: 'assistant' }),
      event(12, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'retry-message', delta: 'Retry candidate partial.' }),
    ];
    const journal = [...parkedEvents];
    const approvals: Record<string, unknown>[] = [RETRY_APPROVAL];
    const operations = { send: true, edit: true, retry: true };
    const droppedResume = (): Response => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          for (const payload of resumeEvents) {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
          }
          setTimeout(() => controller.error(new TypeError('network connection dropped')), 20);
        },
      });
      return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    };
    let rollbackPage: readonly unknown[] = PRIOR;
    const fetchOptions: {
      journalEvents: Record<string, unknown>[];
      approvals: Record<string, unknown>[];
      operations: { send: boolean; edit: boolean; retry: boolean };
      runStatus: string;
      terminal: boolean;
      chatReply: (body: Record<string, any>) => Response | Promise<Response>;
      canonicalAccepted: () => boolean;
      history: () => readonly unknown[];
    } = {
      journalEvents: journal,
      approvals,
      operations,
      runStatus: 'waiting_approval',
      terminal: false,
      history: () => rollbackPage,
      chatReply: (body) => {
        if (Array.isArray(body.resume) && body.resume.length > 0) return droppedResume();
        operations.send = false;
        operations.edit = false;
        operations.retry = false;
        return sse(parkedEvents);
      },
      canonicalAccepted: () => false,
    };
    const context = installRetryFetch(fetchOptions);
    render(<StylistConversationHarness />);
    await waitFor(() => expect(screen.getByText('Second reply.')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(context.getChatPosts()).toHaveLength(1));
    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: 'Allow' })).toHaveLength(1);
      expect(document.querySelectorAll('[data-slot="aui_assistant-message-root"][data-role="assistant"]'))
        .toHaveLength(3);
    });

    fireEvent.click(screen.getByRole('button', { name: 'Allow' }));
    await waitFor(() => expect(context.getChatPosts()).toHaveLength(2));
    await waitFor(() => expect(screen.getByText('Connection lost.')).toBeInTheDocument());
    expect(screen.getByRole('button', { name: 'Reconnect' })).toBeInTheDocument();

    journal.push(
      ...resumeEvents,
      event(13, { type: 'RUN_ERROR', message: 'The stylist failed.', code: 'model_error' }),
    );
    fetchOptions.runStatus = 'failed';
    fetchOptions.terminal = true;
    operations.send = true;
    operations.edit = true;
    operations.retry = true;
    approvals.length = 0;

    // Hold the rollback reconciliation's authoritative status read and the
    // canonical history read its reload starts.
    let statusStarted = 0;
    let historyStarted = 0;
    const statusHold = deferred();
    const historyHold = deferred();
    const baseFetch = globalThis.fetch.bind(globalThis);
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const accept = new Headers(init?.headers).get('accept') ?? '';
      if (!accept.includes('text/event-stream')
        && url.includes(`/chat/runs/${RETRY_RUN}/events`)
        && new URL(url).searchParams.get('after_seq') === '0') {
        statusStarted += 1;
        await statusHold.promise;
      }
      if (url.includes(`/chat/threads/${THREAD}/messages`)) {
        historyStarted += 1;
        await historyHold.promise;
      }
      return baseFetch(input, init);
    }));

    fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
    await waitFor(() => expect(statusStarted).toBeGreaterThan(0));

    // The reconnect returned through the pending rollback: the reconciliation
    // owns the gate while its status read is held. No admission may slip in.
    const composer = screen.getByRole('textbox', { name: 'Message input' });
    fireEvent.change(composer, { target: { value: 'Blocked while reconnect rollback reconciliation is held' } });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send message' })).toBeDisabled());
    fireEvent.keyDown(composer, { key: 'Enter' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(context.getChatPosts()).toHaveLength(2);

    statusHold.resolve();
    await waitFor(() => expect(historyStarted).toBeGreaterThan(0));
    // Still the rollback reconciliation's gate through its canonical reload.
    expect(screen.getByRole('button', { name: 'Send message' })).toBeDisabled();

    // The canonical page now carries the reply the reload would install. Only
    // the owning reload may commit and release; the finally fallback must not
    // run a second generic reader against the same gate.
    rollbackPage = [
      ...PRIOR,
      {
        run_id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
        message: { id: 'history:recovered:1', role: 'assistant', content: 'Recovered canonical reply.' },
      },
    ];
    historyHold.resolve();
    await waitFor(() => expect(screen.getByText('Recovered canonical reply.')).toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send message' })).toBeEnabled());
    expect(context.getChatPosts()).toHaveLength(2);
  });
  it('fences new admissions while the cancelled-status rollback reconciliation holds its reads', async () => {
    seed();
    const parkedEvents = parkedRetryEvents();
    const operations = { send: true, edit: true, retry: true };
    const journal = [...parkedEvents];
    const approvals: Record<string, unknown>[] = [RETRY_APPROVAL];
    const cancelledRetry = event(10, {
      type: 'RUN_FINISHED', threadId: THREAD, runId: `${RETRY_RUN}#1`,
      outcome: { type: 'cancelled', stopReason: 'retry_denied' },
    });
    const options = {
      chatReply: (body: Record<string, any>): Response | Promise<Response> => {
        if (Array.isArray(body.resume) && body.resume.length > 0) {
          operations.send = true;
          operations.edit = true;
          operations.retry = true;
          options.runStatus = 'cancelled';
          options.terminal = true;
          approvals.length = 0;
          journal.push(cancelledRetry);
          return chunkedSse([...parkedEvents, cancelledRetry]);
        }
        operations.send = false;
        operations.edit = false;
        operations.retry = false;
        return sse(parkedEvents);
      },
      journalEvents: journal,
      approvals,
      runStatus: 'waiting_approval',
      terminal: false,
      canonicalAccepted: () => false,
      operations,
    };
    const context = installRetryFetch(options);
    render(<StylistConversationHarness />);
    await waitFor(() => expect(screen.getByText('Second reply.')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(context.getChatPosts()).toHaveLength(1));
    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: 'Allow' })).toHaveLength(1);
      expect(document.querySelectorAll('[data-slot="aui_assistant-message-root"][data-role="assistant"]'))
        .toHaveLength(3);
    });

    // Hold the reconciliation's own terminal-status read (the JSON read from
    // after_seq=0), then the canonical history read the cancelled branch starts.
    let statusStarted = 0;
    let historyStarted = 0;
    const statusHold = deferred();
    const historyHold = deferred();
    const baseFetch = globalThis.fetch.bind(globalThis);
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const accept = new Headers(init?.headers).get('accept') ?? '';
      if (!accept.includes('text/event-stream')
        && url.includes(`/chat/runs/${RETRY_RUN}/events`)
        && new URL(url).searchParams.get('after_seq') === '0') {
        statusStarted += 1;
        await statusHold.promise;
      }
      if (url.includes(`/chat/threads/${THREAD}/messages`)) {
        historyStarted += 1;
        await historyHold.promise;
      }
      return baseFetch(input, init);
    }));

    fireEvent.click(screen.getByRole('button', { name: 'Deny' }));
    await waitFor(() => expect(context.getChatPosts()).toHaveLength(2));
    // The rollback snapshot render restores the two old roots; the held status
    // read belongs to the rollback owner's reconciliation.
    await waitFor(() => {
      expect(document.querySelectorAll('[data-slot="aui_assistant-message-root"][data-role="assistant"]'))
        .toHaveLength(2);
      expect(statusStarted).toBeGreaterThan(0);
    });

    // The rollback render is behind a revision gate owned by the reconciliation:
    // Send is blocked even with text, no admission is dispatched, and the
    // message actions stay hidden until the read that adopts operations lands.
    const composer = screen.getByRole('textbox', { name: 'Message input' });
    fireEvent.change(composer, { target: { value: 'Blocked while the rollback reconciliation is held' } });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send message' })).toBeDisabled());
    fireEvent.keyDown(composer, { key: 'Enter' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(context.getChatPosts()).toHaveLength(2);
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(document.querySelectorAll('.aui-user-action-edit')).toHaveLength(0);

    statusHold.resolve();
    await waitFor(() => expect(historyStarted).toBeGreaterThan(0));
    // Still behind the confirmed-cancellation owner's newer revision gate.
    expect(screen.getByRole('button', { name: 'Send message' })).toBeDisabled();
    fireEvent.keyDown(composer, { key: 'Enter' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(context.getChatPosts()).toHaveLength(2);
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();

    historyHold.resolve();
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Retry' })).toHaveLength(1));
    expect(screen.queryByText('The reply failed.')).toBeNull();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeEnabled();
    expect(screen.getAllByText('First reply.')).toHaveLength(1);
    expect(screen.getAllByText('Second reply.')).toHaveLength(1);
    fireEvent.change(composer, { target: { value: 'A follow-up after reconciliation settles' } });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send message' })).toBeEnabled());
    expect(context.getChatPosts()).toHaveLength(2);
  });

  it('fences new admissions while the failed-status rollback reconciliation holds its reads', async () => {
    seed();
    const parkedEvents = parkedRetryEvents();
    const operations = { send: true, edit: true, retry: true };
    const journal = [...parkedEvents];
    const resumeEvents = [
      event(10, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RETRY_RUN}#2` }),
      event(11, { type: 'TEXT_MESSAGE_START', messageId: 'retry-message', role: 'assistant' }),
      event(12, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'retry-message', delta: 'Retry candidate partial.' }),
      event(13, { type: 'RUN_ERROR', message: 'The stylist failed.', code: 'model_error' }),
    ];
    const options = {
      chatReply: (body: Record<string, any>): Response | Promise<Response> => {
        if (Array.isArray(body.resume) && body.resume.length > 0) {
          operations.send = true;
          operations.edit = true;
          operations.retry = true;
          options.runStatus = 'failed';
          options.terminal = true;
          journal.push(...resumeEvents);
          return sse(resumeEvents);
        }
        operations.send = false;
        operations.edit = false;
        operations.retry = false;
        return sse(parkedEvents);
      },
      journalEvents: journal,
      approvals: [RETRY_APPROVAL],
      runStatus: 'waiting_approval',
      terminal: false,
      canonicalAccepted: () => false,
      operations,
    };
    const context = installRetryFetch(options);
    render(<StylistConversationHarness />);
    await waitFor(() => expect(screen.getByText('Second reply.')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(context.getChatPosts()).toHaveLength(1));
    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: 'Allow' })).toHaveLength(1);
      expect(document.querySelectorAll('[data-slot="aui_assistant-message-root"][data-role="assistant"]'))
        .toHaveLength(3);
    });

    let statusStarted = 0;
    let historyStarted = 0;
    const statusHold = deferred();
    const historyHold = deferred();
    const baseFetch = globalThis.fetch.bind(globalThis);
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const accept = new Headers(init?.headers).get('accept') ?? '';
      if (!accept.includes('text/event-stream')
        && url.includes(`/chat/runs/${RETRY_RUN}/events`)
        && new URL(url).searchParams.get('after_seq') === '0') {
        statusStarted += 1;
        await statusHold.promise;
      }
      if (url.includes(`/chat/threads/${THREAD}/messages`)) {
        historyStarted += 1;
        await historyHold.promise;
      }
      return baseFetch(input, init);
    }));

    fireEvent.click(screen.getByRole('button', { name: 'Allow' }));
    await waitFor(() => expect(context.getChatPosts()).toHaveLength(2));
    await waitFor(() => {
      expect(document.querySelectorAll('[data-slot="aui_assistant-message-root"][data-role="assistant"]'))
        .toHaveLength(2);
      expect(statusStarted).toBeGreaterThan(0);
    });

    // A genuine failure still owns the admission fence until its reconciliation
    // adopts the reopened canonical operations.
    const composer = screen.getByRole('textbox', { name: 'Message input' });
    fireEvent.change(composer, { target: { value: 'Blocked while the failed-status reconciliation is held' } });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send message' })).toBeDisabled());
    fireEvent.keyDown(composer, { key: 'Enter' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(context.getChatPosts()).toHaveLength(2);
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(document.querySelectorAll('.aui-user-action-edit')).toHaveLength(0);

    statusHold.resolve();
    await waitFor(() => expect(historyStarted).toBeGreaterThan(0));
    expect(screen.getByRole('button', { name: 'Send message' })).toBeDisabled();
    fireEvent.keyDown(composer, { key: 'Enter' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(context.getChatPosts()).toHaveLength(2);
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();

    historyHold.resolve();
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Retry' })).toHaveLength(1));
    expect(screen.getByText('The reply failed.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeEnabled();
    expect(screen.getAllByText('First reply.')).toHaveLength(1);
    expect(screen.getAllByText('Second reply.')).toHaveLength(1);
    const newestUser = screen.getByText('Second question').closest<HTMLElement>(
      '[data-slot="aui_user-message-root"]',
    );
    expect(newestUser).not.toBeNull();
    fireEvent.mouseEnter(newestUser!);
    expect(await within(newestUser!).findByRole('button', { name: 'Edit' })).toBeEnabled();
    fireEvent.change(composer, { target: { value: 'A follow-up after the failure reconciliation settles' } });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send message' })).toBeEnabled());
    expectSingleChain([`user:${RUN1}:0`, `history:${RUN1}:1`, `user:${RUN2}:0`, `history:${RUN2}:1`]);
    expect(new Set(context.getHistoryRevisions())).toEqual(new Set(['5']));
    expect(context.getCancelUrls()).toHaveLength(0);
    expect(context.getChatPosts()).toHaveLength(2);
  });

  it('drops a superseded rollback reconciliation after unmount without reloading canonical history', async () => {
    seed();
    const parkedEvents = parkedRetryEvents();
    const operations = { send: true, edit: true, retry: true };
    const journal = [...parkedEvents];
    const approvals: Record<string, unknown>[] = [RETRY_APPROVAL];
    const cancelledRetry = event(10, {
      type: 'RUN_FINISHED', threadId: THREAD, runId: `${RETRY_RUN}#1`,
      outcome: { type: 'cancelled', stopReason: 'retry_denied' },
    });
    const options = {
      chatReply: (body: Record<string, any>): Response | Promise<Response> => {
        if (Array.isArray(body.resume) && body.resume.length > 0) {
          operations.send = true;
          operations.edit = true;
          operations.retry = true;
          options.runStatus = 'cancelled';
          options.terminal = true;
          approvals.length = 0;
          journal.push(cancelledRetry);
          return chunkedSse([...parkedEvents, cancelledRetry]);
        }
        operations.send = false;
        operations.edit = false;
        operations.retry = false;
        return sse(parkedEvents);
      },
      journalEvents: journal,
      approvals,
      runStatus: 'waiting_approval',
      terminal: false,
      canonicalAccepted: () => false,
      operations,
    };
    const context = installRetryFetch(options);
    render(<StylistConversationHarness />);
    await waitFor(() => expect(screen.getByText('Second reply.')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(context.getChatPosts()).toHaveLength(1));
    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: 'Allow' })).toHaveLength(1);
      expect(document.querySelectorAll('[data-slot="aui_assistant-message-root"][data-role="assistant"]'))
        .toHaveLength(3);
    });

    let statusStarted = 0;
    let historyStarted = 0;
    const statusHold = deferred();
    const baseFetch = globalThis.fetch.bind(globalThis);
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const accept = new Headers(init?.headers).get('accept') ?? '';
      if (!accept.includes('text/event-stream')
        && url.includes(`/chat/runs/${RETRY_RUN}/events`)
        && new URL(url).searchParams.get('after_seq') === '0') {
        statusStarted += 1;
        await statusHold.promise;
      }
      if (url.includes(`/chat/threads/${THREAD}/messages`)) historyStarted += 1;
      return baseFetch(input, init);
    }));

    fireEvent.click(screen.getByRole('button', { name: 'Deny' }));
    await waitFor(() => expect(context.getChatPosts()).toHaveLength(2));
    await waitFor(() => expect(statusStarted).toBeGreaterThan(0));

    cleanup();
    statusHold.resolve();
    await new Promise((resolve) => setTimeout(resolve, 40));
    // Unmount set the revision-gate ref to 0: the stale read must not call the
    // confirmed-cancellation reload or adopt anything over a newer state.
    expect(historyStarted).toBe(0);
    expect(context.getChatPosts()).toHaveLength(2);
  });

  it('keeps the gate through image hydration of the rollback reload and commits the restored media only after it', async () => {
    seed();
    const parkedEvents = parkedRetryEvents();
    const operations = { send: true, edit: true, retry: true };
    const journal = [...parkedEvents];
    const approvals: Record<string, unknown>[] = [RETRY_APPROVAL];
    const cancelledRetry = event(10, {
      type: 'RUN_FINISHED', threadId: THREAD, runId: `${RETRY_RUN}#1`,
      outcome: { type: 'cancelled', stopReason: 'retry_denied' },
    });
    const IMAGE_ID = 'retry-history-image';
    const IMAGE_URL = 'https://cdn.example.test/retry-history-image.jpg';
    const imagePage = [
      {
        run_id: RUN1,
        message: {
          id: `user:${RUN1}:0`,
          role: 'user',
          content: [
            { type: 'text', text: 'First question' },
            {
              type: 'image',
              source: { type: 'url', value: `anywear-image:${IMAGE_ID}`, mimeType: 'image/jpeg' },
              metadata: { anywear: { imageId: IMAGE_ID } },
            },
          ],
        },
        occurrence_id: `user:${RUN1}:0`,
      },
      PRIOR[1],
      PRIOR[2],
      PRIOR[3],
    ];
    let historyPage: readonly unknown[] = PRIOR;
    const options = {
      chatReply: (body: Record<string, any>): Response | Promise<Response> => {
        if (Array.isArray(body.resume) && body.resume.length > 0) {
          operations.send = true;
          operations.edit = true;
          operations.retry = true;
          options.runStatus = 'cancelled';
          options.terminal = true;
          approvals.length = 0;
          journal.push(cancelledRetry);
          historyPage = imagePage;
          return chunkedSse([...parkedEvents, cancelledRetry]);
        }
        operations.send = false;
        operations.edit = false;
        operations.retry = false;
        return sse(parkedEvents);
      },
      journalEvents: journal,
      approvals,
      runStatus: 'waiting_approval',
      terminal: false,
      canonicalAccepted: () => false,
      operations,
      history: () => historyPage,
    };
    const context = installRetryFetch(options);
    render(<StylistConversationHarness />);
    await waitFor(() => expect(screen.getByText('Second reply.')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(context.getChatPosts()).toHaveLength(1));
    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: 'Allow' })).toHaveLength(1);
      expect(document.querySelectorAll('[data-slot="aui_assistant-message-root"][data-role="assistant"]'))
        .toHaveLength(3);
    });

    // Hold the /images/urls call the canonical reload's image hydration makes.
    let imagesStarted = 0;
    const imagesHold = deferred();
    const baseFetch = globalThis.fetch.bind(globalThis);
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST' && String(input).endsWith('/images/urls')) {
        imagesStarted += 1;
        await imagesHold.promise;
        return json({
          items: [{
            imageId: IMAGE_ID,
            status: 'ok',
            urls: { original: IMAGE_URL, display: IMAGE_URL },
          }],
        });
      }
      return baseFetch(input, init);
    }));

    fireEvent.click(screen.getByRole('button', { name: 'Deny' }));
    await waitFor(() => expect(context.getChatPosts()).toHaveLength(2));
    await waitFor(() => expect(imagesStarted).toBeGreaterThan(0));

    // The authoritative cancelled status was read and the rebuild is now
    // awaiting the image lookup: the reload still owns its revision gate.
    const composer = screen.getByRole('textbox', { name: 'Message input' });
    fireEvent.change(composer, { target: { value: 'Blocked while the restored media hydrates' } });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send message' })).toBeDisabled());
    fireEvent.keyDown(composer, { key: 'Enter' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(context.getChatPosts()).toHaveLength(2);
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(document.querySelectorAll('.aui-user-action-edit')).toHaveLength(0);
    expect(document.querySelector(
      '[data-slot="aui_user-message-root"] img',
    )).toBeNull();

    imagesHold.resolve();
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Retry' })).toHaveLength(1));
    // The replacement committed after hydration resolved: the old image is
    // restored and only now are Send/Edit/Retry available again.
    expect(await screen.findByRole('button', { name: 'Preview image' })).toBeInTheDocument();
    const firstRuntimeMessage = lastStylistRuntime()!.thread.getState().messages[0] as unknown as {
      readonly attachments?: ReadonlyArray<{
        readonly content?: ReadonlyArray<{ readonly image?: string }>;
      }>;
    };
    expect(firstRuntimeMessage.attachments?.[0]?.content?.[0]?.image).toBe(IMAGE_URL);
    expect(screen.queryByText('The reply failed.')).toBeNull();
    expect(screen.getAllByText('First reply.')).toHaveLength(1);
    expect(screen.getAllByText('Second reply.')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Retry' })).toBeEnabled();
    const newestUser = screen.getByText('Second question').closest<HTMLElement>(
      '[data-slot="aui_user-message-root"]',
    );
    expect(newestUser).not.toBeNull();
    fireEvent.mouseEnter(newestUser!);
    expect(await within(newestUser!).findByRole('button', { name: 'Edit' })).toBeEnabled();
    fireEvent.change(composer, { target: { value: 'A follow-up after media hydration' } });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send message' })).toBeEnabled());
    expect(context.getChatPosts()).toHaveLength(2);
    expect(context.getCancelUrls()).toHaveLength(0);
  });

  it('does not commit the rollback reload after unmount while its image build is outstanding', async () => {
    seed();
    const parkedEvents = parkedRetryEvents();
    const operations = { send: true, edit: true, retry: true };
    const journal = [...parkedEvents];
    const approvals: Record<string, unknown>[] = [RETRY_APPROVAL];
    const cancelledRetry = event(10, {
      type: 'RUN_FINISHED', threadId: THREAD, runId: `${RETRY_RUN}#1`,
      outcome: { type: 'cancelled', stopReason: 'retry_denied' },
    });
    const IMAGE_ID = 'retry-history-image-unmount';
    const IMAGE_URL = 'https://cdn.example.test/retry-history-image-unmount.jpg';
    const imagePage = [
      {
        run_id: RUN1,
        message: {
          id: `user:${RUN1}:0`,
          role: 'user',
          content: [
            { type: 'text', text: 'First question' },
            {
              type: 'image',
              source: { type: 'url', value: `anywear-image:${IMAGE_ID}`, mimeType: 'image/jpeg' },
              metadata: { anywear: { imageId: IMAGE_ID } },
            },
          ],
        },
        occurrence_id: `user:${RUN1}:0`,
      },
      PRIOR[1],
      PRIOR[2],
      PRIOR[3],
    ];
    let historyPage: readonly unknown[] = PRIOR;
    const options = {
      chatReply: (body: Record<string, any>): Response | Promise<Response> => {
        if (Array.isArray(body.resume) && body.resume.length > 0) {
          operations.send = true;
          operations.edit = true;
          operations.retry = true;
          options.runStatus = 'cancelled';
          options.terminal = true;
          approvals.length = 0;
          journal.push(cancelledRetry);
          historyPage = imagePage;
          return chunkedSse([...parkedEvents, cancelledRetry]);
        }
        operations.send = false;
        operations.edit = false;
        operations.retry = false;
        return sse(parkedEvents);
      },
      journalEvents: journal,
      approvals,
      runStatus: 'waiting_approval',
      terminal: false,
      canonicalAccepted: () => false,
      operations,
      history: () => historyPage,
    };
    const context = installRetryFetch(options);
    render(<StylistConversationHarness />);
    await waitFor(() => expect(screen.getByText('Second reply.')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(context.getChatPosts()).toHaveLength(1));
    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: 'Allow' })).toHaveLength(1);
      expect(document.querySelectorAll('[data-slot="aui_assistant-message-root"][data-role="assistant"]'))
        .toHaveLength(3);
    });

    let imagesStarted = 0;
    const imagesHold = deferred();
    const baseFetch = globalThis.fetch.bind(globalThis);
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST' && String(input).endsWith('/images/urls')) {
        imagesStarted += 1;
        await imagesHold.promise;
        return json({
          items: [{
            imageId: IMAGE_ID,
            status: 'ok',
            urls: { original: IMAGE_URL, display: IMAGE_URL },
          }],
        });
      }
      return baseFetch(input, init);
    }));

    fireEvent.click(screen.getByRole('button', { name: 'Deny' }));
    await waitFor(() => expect(context.getChatPosts()).toHaveLength(2));
    await waitFor(() => expect(imagesStarted).toBeGreaterThan(0));

    cleanup();
    imagesHold.resolve();
    await new Promise((resolve) => setTimeout(resolve, 40));
    // Unmount zeroed the owning token: the image build completion must not
    // adopt or replace the old runtime's chain.
    const firstMessage = lastStylistRuntime()!.thread.getState().messages[0] as unknown as {
      readonly attachments?: ReadonlyArray<unknown>;
    };
    expect(firstMessage.attachments).toHaveLength(0);
    expect(context.getChatPosts()).toHaveLength(2);
  });

  it('abandons a superseded rollback reload when a newer gate transition arms during its history read', async () => {
    seed();
    const parkedEvents = parkedRetryEvents();
    const operations = { send: true, edit: true, retry: true };
    const journal = [...parkedEvents];
    const approvals: Record<string, unknown>[] = [RETRY_APPROVAL];
    const cancelledRetry = event(10, {
      type: 'RUN_FINISHED', threadId: THREAD, runId: `${RETRY_RUN}#1`,
      outcome: { type: 'cancelled', stopReason: 'retry_denied' },
    });
    const stalePage = [
      PRIOR[0],
      PRIOR[1],
      PRIOR[2],
      { run_id: RUN2, message: assistant(`history:${RUN2}:1`, 'Stale reply.') },
    ];
    let historyPage: readonly unknown[] = PRIOR;
    const options = {
      chatReply: (body: Record<string, any>): Response | Promise<Response> => {
        if (Array.isArray(body.resume) && body.resume.length > 0) {
          operations.send = true;
          operations.edit = true;
          operations.retry = true;
          options.runStatus = 'cancelled';
          options.terminal = true;
          approvals.length = 0;
          journal.push(cancelledRetry);
          historyPage = stalePage;
          return chunkedSse([...parkedEvents, cancelledRetry]);
        }
        operations.send = false;
        operations.edit = false;
        operations.retry = false;
        return sse(parkedEvents);
      },
      journalEvents: journal,
      approvals,
      runStatus: 'waiting_approval',
      terminal: false,
      canonicalAccepted: () => false,
      operations,
      history: () => historyPage,
    };
    const context = installRetryFetch(options);
    render(<StylistConversationHarness />);
    await waitFor(() => expect(screen.getByText('Second reply.')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(context.getChatPosts()).toHaveLength(1));
    await waitFor(() => {
      expect(screen.getAllByRole('button', { name: 'Allow' })).toHaveLength(1);
      expect(document.querySelectorAll('[data-slot="aui_assistant-message-root"][data-role="assistant"]'))
        .toHaveLength(3);
    });

    // Hold the canonical history read the rollback's confirmed-cancellation
    // reload starts.
    let historyStarted = 0;
    const historyHold = deferred();
    const baseFetch = globalThis.fetch.bind(globalThis);
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes(`/chat/threads/${THREAD}/messages`)) {
        historyStarted += 1;
        await historyHold.promise;
      }
      return baseFetch(input, init);
    }));

    fireEvent.click(screen.getByRole('button', { name: 'Deny' }));
    await waitFor(() => expect(context.getChatPosts()).toHaveLength(2));
    await waitFor(() => expect(historyStarted).toBeGreaterThan(0));

    // A newer real gate transition (the page's armRevisionGate through the
    // harness observer) supersedes the held reload's token.
    expect(armStylistRevisionGate()).toBeGreaterThan(0);

    historyHold.resolve();
    await new Promise((resolve) => setTimeout(resolve, 30));
    // The stale reload could not adopt the marked page or clear the newer gate.
    expect(screen.queryByText('Stale reply.')).toBeNull();
    expect(screen.getByText('Second reply.')).toBeInTheDocument();
    const composer = screen.getByRole('textbox', { name: 'Message input' });
    fireEvent.change(composer, { target: { value: 'Blocked by the newer owner gate' } });
    expect(screen.getByRole('button', { name: 'Send message' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(document.querySelectorAll('.aui-user-action-edit')).toHaveLength(0);
    expect(context.getChatPosts()).toHaveLength(2);
  });

  it('successful Retry keeps the delegated task attribution and the authoritative child error on the in-place swap', async () => {
    seed();
    const events = [
      event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RETRY_RUN}#1` }),
      event(2, { type: 'TEXT_MESSAGE_START', messageId: 'retry-message', role: 'assistant' }),
      event(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'retry-message', delta: 'Let me check your wardrobe.' }),
      event(4, { type: 'TEXT_MESSAGE_END', messageId: 'retry-message' }),
      event(5, { type: 'TOOL_CALL_START', toolCallId: 'tc-retry-task', toolCallName: 'task', parentMessageId: 'retry-message' }),
      event(6, { type: 'TOOL_CALL_ARGS', toolCallId: 'tc-retry-task', delta: '{"subagent_type":"wardrobe_scout"}' }),
      event(7, { type: 'TOOL_CALL_END', toolCallId: 'tc-retry-task' }),
      event(8, {
        type: 'SUBAGENT_STARTED', subagentRunId: 'child-retry', name: 'wardrobe_scout',
        parentToolCallId: 'tc-retry-task', parentMessageId: 'retry-message',
      }),
      event(9, { type: 'TEXT_MESSAGE_START', messageId: 'child-retry-text', role: 'assistant', subagentRunId: 'child-retry' }),
      event(10, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'child-retry-text', delta: 'CHILD TRACE.', subagentRunId: 'child-retry' }),
      event(11, { type: 'TEXT_MESSAGE_END', messageId: 'child-retry-text', subagentRunId: 'child-retry' }),
      event(12, { type: 'SUBAGENT_ERROR', subagentRunId: 'child-retry', message: 'Scout failed.', code: 'child_failed' }),
      event(13, {
        type: 'TOOL_CALL_RESULT', toolCallId: 'tc-retry-task', content: 'null',
        role: 'tool', messageId: 'tc-retry-task:result',
      }),
      event(14, { type: 'TEXT_MESSAGE_START', messageId: 'retry-final', role: 'assistant' }),
      event(15, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'retry-final', delta: 'Retried delegated reply.' }),
      event(16, { type: 'TEXT_MESSAGE_END', messageId: 'retry-final' }),
      event(17, { type: 'RUN_FINISHED', threadId: THREAD, runId: `${RETRY_RUN}#1`, outcome: { type: 'success' } }),
    ];
    const context = installRetryFetch({
      chatReply: () => sse(events),
      journalEvents: events,
      canonicalAfter: () => [
        PRIOR[0], PRIOR[1], PRIOR[2],
        { run_id: RETRY_RUN, message: assistant(`history:${RETRY_RUN}:1`, 'Retried delegated reply.') },
      ],
    });
    render(<StylistConversationHarness />);
    await waitFor(() => expect(screen.getByText('Second reply.')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(context.getChatPosts()).toHaveLength(1));

    await waitFor(() => expect(screen.getByText('Retried delegated reply.')).toBeInTheDocument());
    expect(screen.queryByText('Second reply.')).toBeNull();

    const card = document.querySelector<HTMLElement>('[data-slot="task-card"]');
    expect(card).not.toBeNull();
    // #509 child attribution survived the retry activation: the task card is
    // nested in the one reply and names the subagent, never a sibling reply.
    expect(card!.textContent).toContain('Wardrobe scout');
    const header = card!.querySelector<HTMLElement>('button[aria-expanded]');
    expect(header?.textContent).toContain('Couldn’t finish');
    expect(card).toHaveAttribute('data-state', 'failed');
    expect(card!.querySelector('[data-slot="task-card-result"]')).toHaveTextContent('Scout failed.');
    expect(card!.textContent).not.toContain('CHILD TRACE.');
    // Two committed replies remain (the earlier turn and the retried reply);
    // the delegated task card is nested in the newest one only.
    expect(document.querySelectorAll('[data-slot="aui_assistant-message-root"][data-role="assistant"]')).toHaveLength(2);
    expect(document.querySelectorAll('[data-slot="task-card"]')).toHaveLength(1);
    fireEvent.click(header!);
    await waitFor(() => expect(document.querySelector('[data-slot="task-card-transcript"]')).not.toBeNull());
    expect(document.querySelector('[data-slot="task-card-transcript"]')!.textContent).toContain('CHILD TRACE.');

    // The whole repository is still one rooted linear chain: the nested child
    // is not an alternate root or an off-path sibling.
    const runtime = lastStylistRuntime();
    const repository = runtime!.thread.export() as {
      readonly messages: ReadonlyArray<{
        readonly message: { readonly id: string };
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
    expect(new Set(nodes.map((node) => node.message.id)).size).toBe(nodes.length);
  });
});
