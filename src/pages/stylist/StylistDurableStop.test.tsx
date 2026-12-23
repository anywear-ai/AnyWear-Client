// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { fetchAuthSession, signOut } from 'aws-amplify/auth';

vi.mock('aws-amplify/auth', () => ({ fetchAuthSession: vi.fn(), signOut: vi.fn() }));

import StylistConversationHarness from './stylistConversationTestHarness';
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

function replyStream(options: {
  readonly startSeq: number;
  readonly runId: string;
  readonly messageId: string;
  readonly text: string;
}): Response {
  return sse([
    event(options.startSeq, { type: 'RUN_STARTED', threadId: THREAD, runId: `${options.runId}#1` }),
    event(options.startSeq + 1, { type: 'TEXT_MESSAGE_START', messageId: options.messageId, role: 'assistant' }),
    event(options.startSeq + 2, { type: 'TEXT_MESSAGE_CONTENT', messageId: options.messageId, delta: options.text }),
    event(options.startSeq + 3, { type: 'TEXT_MESSAGE_END', messageId: options.messageId }),
    event(options.startSeq + 4, {
      type: 'RUN_FINISHED', threadId: THREAD, runId: `${options.runId}#1`, outcome: { type: 'success' },
    }),
  ]);
}

interface OpenStream {
  readonly response: Response;
  enqueue(payload: Record<string, unknown>): void;
  close(): void;
  fail(error: unknown): void;
}

/** A live-looking SSE response whose body the test controls event by event. */
function openSse(initial: readonly Record<string, unknown>[]): OpenStream {
  let controllerRef: ReadableStreamDefaultController<Uint8Array> | null = null;
  const response = new Response(new ReadableStream({
    start(controller) {
      controllerRef = controller;
      for (const payload of initial) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
      }
    },
  }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  return {
    response,
    enqueue(payload) {
      controllerRef?.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
    },
    close() {
      controllerRef?.close();
    },
    fail(error) {
      controllerRef?.error(error);
    },
  };
}

function cancelBody(
  runId: string,
  status: 'cancelled' | 'succeeded' | 'succeeded_with_tool_errors' | 'failed',
  outcome: 'cancelled' | 'already_cancelled' | 'already_terminal',
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    run_id: runId,
    status,
    terminal: true,
    outcome,
    stop_reason: status === 'cancelled' ? 'client_cancel' : null,
    error_code: status === 'failed' ? 'model_error' : null,
    last_seq: 99,
    ...extra,
  };
}

async function sendTurn(text: string) {
  const composer = await screen.findByRole('textbox', { name: 'Message input' });
  fireEvent.change(composer, { target: { value: text } });
  fireEvent.keyDown(composer, { key: 'Enter' });
  return composer;
}

interface OpenOrdinaryContext {
  readonly stream: OpenStream;
  readonly cancels: Array<{ url: string; init: RequestInit }>;
  readonly chatPosts: Array<{ url: string; body: Record<string, unknown> }>;
}

/**
 * Installs a fetch boundary with one truly running ordinary reply (RUN_STARTED
 * + partial text on an open SSE body) and the supplied cancel-command answer.
 */
function installOpenOrdinaryRun(
  cancel: (call: number, url: string, init: RequestInit) => Promise<Response> | Response,
  history: () => readonly unknown[] = () => [],
  runs?: (url: string, init?: RequestInit) => Response,
): OpenOrdinaryContext {
  const stream = openSse([
    event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` }),
    event(2, { type: 'TEXT_MESSAGE_START', messageId: 'm1', role: 'assistant' }),
    event(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: 'Partial answer.' }),
  ]);
  const cancels: Array<{ url: string; init: RequestInit }> = [];
  const chatPosts: Array<{ url: string; body: Record<string, unknown> }> = [];
  // #528 Option B: the canonical GET projects the admitted current-run user
  // occurrence (and the newest committed assistant rows the test supplies).
  const historyRows = (): readonly unknown[] => {
    const rows = [...history()];
    const body = chatPosts[chatPosts.length - 1]?.body;
    if (body === undefined) return rows;
    if (rows.some((row) => {
      const entry = row as { run_id?: unknown; message?: { role?: unknown } };
      return entry.run_id === RUN && entry.message?.role === 'user';
    })) return rows;
    const messages = Array.isArray(body.messages) ? body.messages as Array<Record<string, unknown>> : [];
    const user = [...messages].reverse().find((message) => message.role === 'user');
    if (user === undefined) return rows;
    const content = typeof user.content === 'string'
      ? user.content
      : (Array.isArray(user.content) ? user.content as Array<{ type?: unknown; text?: unknown }> : [])
        .filter((part) => part.type === 'text')
        .map((part) => String(part.text ?? ''))
        .join('');
    const id = `user:${RUN}:0`;
    const row = { run_id: RUN, message: { id, role: 'user', content }, occurrence_id: id };
    const at = rows.findIndex((entry) => (entry as { run_id?: unknown }).run_id === RUN);
    if (at >= 0) rows.splice(at, 0, row);
    else rows.push(row);
    return rows;
  };
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (init?.method === 'POST' && url.endsWith('/cancel')) {
      cancels.push({ url, init });
      return cancel(cancels.length, url, init);
    }
    if (init?.method === 'POST') {
      chatPosts.push({ url, body: JSON.parse(String(init.body)) });
      return stream.response;
    }
    if (url.endsWith('/chat/capabilities')) {
      return json({ image_input: { available: false }, image_output: { max_images_per_message: 4 } });
    }
    if (url.includes('/chat/threads/')) {
      return json({ thread_id: THREAD, messages: historyRows(), next_cursor: null });
    }
    if (url.includes('/chat/runs/')) {
      return runs === undefined
        ? json({ replacement: { version: 1, kind: 'ordinary', target: null }, run_id: RUN, status: 'running', terminal: false, last_seq: 3, events: [] })
        : runs(url, init);
    }
    if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
    throw new Error(`unexpected request: ${url}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  return { stream, cancels, chatPosts };
}

async function renderOpenOrdinaryRun(
  cancel: (call: number, url: string, init: RequestInit) => Promise<Response> | Response,
  history?: () => readonly unknown[],
  runs?: (url: string, init?: RequestInit) => Response,
): Promise<OpenOrdinaryContext> {
  useChatStore.setState({ thinkingVisible: true, threadId: THREAD, durableRunId: null, turnId: null });
  const context = installOpenOrdinaryRun(cancel, history, runs);
  render(<StylistConversationHarness />);
  await sendTurn('Hello stylist');
  expect(await screen.findByText('Partial answer.')).toBeInTheDocument();
  await screen.findByRole('button', { name: 'Stop generating' });
  return context;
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

describe('durable Stop — confirmed cancellation', () => {
  it('ordinary confirmed cancellation keeps the sent user once with no assistant reply, clears pointers and shows no error banner', async () => {
    useChatStore.setState({ thinkingVisible: true, threadId: THREAD, durableRunId: null, turnId: null });
    const stream = openSse([
      event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` }),
      event(2, { type: 'TEXT_MESSAGE_START', messageId: 'm1', role: 'assistant' }),
      event(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: 'Partial answer.' }),
    ]);
    const cancels: Array<{ url: string; init: RequestInit }> = [];
    let releaseCancel: (() => void) | null = null;
    const cancelGate = new Promise<void>((resolve) => { releaseCancel = resolve; });
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST' && url.endsWith('/cancel')) {
        cancels.push({ url, init });
        await cancelGate;
        return json(cancelBody(RUN, 'cancelled', 'cancelled'));
      }
      if (init?.method === 'POST') return stream.response;
      if (url.endsWith('/chat/capabilities')) return json({ image_input: { available: false }, image_output: { max_images_per_message: 4 } });
      if (url.includes('/chat/threads/')) {
        return json({
          thread_id: THREAD,
          messages: [{
            run_id: RUN,
            message: { id: `user:${RUN}:0`, role: 'user', content: 'Hello stylist' },
            occurrence_id: `user:${RUN}:0`,
          }],
          next_cursor: null,
        });
      }
      if (url.includes('/chat/runs/')) return json({ replacement: { version: 1, kind: 'ordinary', target: null }, run_id: RUN, status: 'running', terminal: false, last_seq: 3, events: [] });
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistConversationHarness />);
    await sendTurn('Hello stylist');
    expect(await screen.findByText('Partial answer.')).toBeInTheDocument();
    expect(useChatStore.getState().durableRunId).toBe(RUN);

    fireEvent.click(await screen.findByRole('button', { name: 'Stop generating' }));
    expect(await screen.findByText('Stopping…')).toBeInTheDocument();
    await waitFor(() => expect(cancels).toHaveLength(1));
    // The cancel request is the owner-scoped command with no body and with
    // the shared authenticated client-version transport.
    expect(cancels[0].url).toBe(`http://localhost:3000/chat/runs/${RUN}/cancel`);
    expect(cancels[0].init.method).toBe('POST');
    expect(cancels[0].init.body).toBeUndefined();
    const headers = new Headers(cancels[0].init.headers);
    expect(headers.get('Authorization')).toBe('Bearer access-token');
    expect(headers.get('X-AnyWear-Client-Version')).toBeTruthy();
    // While the command is in flight the stream/pending output stays live.
    expect(screen.getByText('Partial answer.')).toBeInTheDocument();
    expect(screen.queryByText('The reply failed.')).toBeNull();

    releaseCancel!();
    await waitFor(() => expect(screen.queryByText('Stopping…')).toBeNull());
    expect(screen.queryByText('Partial answer.')).toBeNull();
    expect(screen.getAllByText('Hello stylist')).toHaveLength(1);
    expect(document.querySelectorAll('[data-slot="aui_assistant-message-root"]')).toHaveLength(0);
    expect(document.querySelector('.aui-branch-picker-root')).toBeNull();
    expect(screen.queryByText('The reply failed.')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Try stopping again' })).toBeNull();
    expect(useChatStore.getState().durableRunId).toBeNull();
    expect(useChatStore.getState().turnId).toBeNull();
    expect(useChatStore.getState().threadId).toBe(THREAD);
    expect(screen.getByRole('textbox', { name: 'Message input' })).not.toBeDisabled();
  });

  it('holds a pre-durable-id pendingStop in memory, never cancels the previous run, and sends it once RUN_STARTED names the new run', async () => {
    useChatStore.setState({ thinkingVisible: true, threadId: THREAD, durableRunId: null, turnId: null });
    const RUN2 = '33333333-3333-4333-8333-333333333333';
    let chatPosts = 0;
    let releaseSecond: ((response: Response) => void) | null = null;
    const secondResponse = new Promise<Response>((resolve) => { releaseSecond = resolve; });
    const cancels: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST' && url.endsWith('/cancel')) {
        cancels.push(url);
        return json(cancelBody(url.includes(RUN2) ? RUN2 : RUN, 'cancelled', 'cancelled'));
      }
      if (init?.method === 'POST') {
        chatPosts += 1;
        if (chatPosts === 1) {
          return replyStream({ startSeq: 1, runId: RUN, messageId: 'm1', text: 'Previous reply.' });
        }
        return secondResponse;
      }
      if (url.endsWith('/chat/capabilities')) return json({ image_input: { available: false }, image_output: { max_images_per_message: 4 } });
      if (url.includes('/chat/threads/')) {
        const rows: unknown[] = [];
        if (chatPosts >= 1) {
          rows.push(
            { run_id: RUN, message: { id: `user:${RUN}:0`, role: 'user', content: 'First question' }, occurrence_id: `user:${RUN}:0` },
            { run_id: RUN, message: { id: `history:${RUN}:1`, role: 'assistant', content: 'Previous reply.' } },
          );
        }
        if (chatPosts >= 2) {
          rows.push({ run_id: RUN2, message: { id: `user:${RUN2}:0`, role: 'user', content: 'Second question' }, occurrence_id: `user:${RUN2}:0` });
        }
        return json({ thread_id: THREAD, messages: rows, next_cursor: null });
      }
      if (url.includes(`/chat/runs/${RUN}/`)) {
        return json({
          replacement: { version: 1, kind: 'ordinary', target: null },
          run_id: RUN,
          status: 'succeeded',
          terminal: true,
          last_seq: 5,
          events: [],
        });
      }
      if (url.includes('/chat/runs/')) return json({ replacement: { version: 1, kind: 'ordinary', target: null }, run_id: RUN2, status: 'running', terminal: false, last_seq: 1, events: [] });
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistConversationHarness />);
    await sendTurn('First question');
    await waitFor(() => expect(screen.getByText('Previous reply.')).toBeInTheDocument());
    expect(useChatStore.getState().durableRunId).toBe(RUN);

    await sendTurn('Second question');
    const stop = await screen.findByRole('button', { name: 'Stop generating' });
    expect(useChatStore.getState().durableRunId).toBe(RUN);
    fireEvent.click(stop);
    expect(await screen.findByText('Stopping…')).toBeInTheDocument();
    // The previous run's durable id is still persisted, but the pre-ID Stop is
    // held as a stream-scoped intent and never sent for that old run id.
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(cancels).toHaveLength(0);
    expect(screen.getByText('Previous reply.')).toBeInTheDocument();

    releaseSecond!(openSse([
      event(20, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN2}#1` }),
      event(21, { type: 'TEXT_MESSAGE_START', messageId: 'm2', role: 'assistant' }),
      event(22, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm2', delta: 'Second partial.' }),
    ]).response);
    await waitFor(() => expect(cancels).toHaveLength(1));
    expect(cancels[0]).toBe(`http://localhost:3000/chat/runs/${RUN2}/cancel`);
    await waitFor(() => expect(screen.queryByText('Stopping…')).toBeNull());
    expect(screen.queryByText('Second partial.')).toBeNull();
    expect(screen.getByText('Previous reply.')).toBeInTheDocument();
    expect(screen.getAllByText('Second question')).toHaveLength(1);
    expect(screen.queryByText('The reply failed.')).toBeNull();
    expect(useChatStore.getState().durableRunId).toBeNull();
    expect(useChatStore.getState().turnId).toBeNull();
  });
});

describe('durable Stop — cold-reopened lost-race success retains earlier replies', () => {
  it.skip('imports an already_terminal success prefix without dropping retained replies when text-only users are missing', async () => {
  // Retired in the no-fallback revision: delivered whole-reply Refresh/pending-replacement presentation is not a #517 layer surface.
    useChatStore.setState({ thinkingVisible: true, threadId: THREAD, durableRunId: null, turnId: null });
    const REPLACING = 'fafafafa-fafa-4afa-8afa-fafafafafafa';
    const CHAT_IMAGE = 'efefefef-efef-4fef-8fef-efefefefefef';
    let activated = false;
    const oldEntries = [
      {
        run_id: 'run-r0',
        message: {
          id: 'visible-image-user',
          role: 'user',
          content: [
            { type: 'text', text: 'Show my outfit' },
            {
              type: 'image',
              source: { type: 'url', value: `anywear-image:${CHAT_IMAGE}`, mimeType: 'image/jpeg' },
              metadata: { anywear: { imageId: CHAT_IMAGE } },
            },
          ],
        },
      },
      { run_id: 'run-r0', message: { id: 'history:r0:1', role: 'assistant', content: 'Earlier reply.' } },
      { run_id: 'run-r1', message: { id: 'history:r1:1', role: 'assistant', content: 'Target reply.' } },
      { run_id: 'run-r1', message: { id: 'history:r1:2', role: 'assistant', content: 'Target tail.' } },
    ];
    const stream = openSse([
      event(40, { type: 'RUN_STARTED', threadId: THREAD, runId: `${REPLACING}#1` }),
      event(41, { type: 'TEXT_MESSAGE_START', messageId: 'new-wire', role: 'assistant' }),
      event(42, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'new-wire', delta: 'Fresh reply.' }),
    ]);
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') {
        if (url.endsWith('/images/urls')) {
          const { imageIds } = JSON.parse(String(init.body)) as { imageIds: string[] };
          return json({
            items: imageIds.map((imageId) => ({
              imageId,
              status: 'ok',
              urls: {
                original: `https://cdn.anywear.test/${imageId}-original.jpg`,
                display: `https://cdn.anywear.test/${imageId}-display.webp`,
              },
            })),
          });
        }
        if (url.endsWith('/cancel')) {
          activated = true;
          return json(cancelBody(REPLACING, 'succeeded', 'already_terminal'));
        }
        if (url.endsWith('/chat')) return stream.response;
        throw new Error(`unexpected POST ${url}`);
      }
      if (url.endsWith('/chat/capabilities')) return json({ image_input: { available: false }, image_output: { max_images_per_message: 4 } });
      if (url.includes('/chat/threads/')) {
        return json({
          thread_id: THREAD,
          messages: activated
            ? [{ run_id: REPLACING, message: { id: `history:${REPLACING}:1`, role: 'assistant', content: 'Fresh reply.' } }]
            : oldEntries,
          next_cursor: null,
        });
      }
      if (url.includes('/chat/runs/')) {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) return sse([]);
        return json({ replacement: { version: 1, kind: 'ordinary', target: null }, run_id: REPLACING, status: 'running', terminal: false, last_seq: 42, events: [] });
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistConversationHarness />);
    expect(await screen.findByText('Earlier reply.')).toBeInTheDocument();
    // #509: both committed root steps of run-r1 are one visible reply.
    expect(document.body.textContent).toContain('Target reply.Target tail.');
    expect(screen.getByText('Show my outfit')).toBeInTheDocument();

    const roots = document.querySelectorAll('[data-slot="aui_assistant-message-root"]');
    expect(roots).toHaveLength(2);
    fireEvent.mouseEnter(roots[1]);
    fireEvent.click(within(roots[1] as HTMLElement).getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(useChatStore.getState().durableRunId).toBe(REPLACING));
    await screen.findByRole('button', { name: 'Stop generating' });
    fireEvent.click(screen.getByRole('button', { name: 'Stop generating' }));

    await waitFor(() => expect(document.querySelector('[data-slot="aui_assistant-message-pending"]')).toBeNull());
    expect(await screen.findByText('Fresh reply.')).toBeInTheDocument();
    await waitFor(() => expect(document.body.textContent).not.toContain('Target reply.'));
    await waitFor(() => expect(document.querySelector('.aui-branch-picker-root')).toBeNull());
    expect(screen.getByText('Earlier reply.')).toBeInTheDocument();
    expect(screen.getByText('Show my outfit')).toBeInTheDocument();
    expect(screen.queryByText('The reply failed.')).toBeNull();
    expect(useChatStore.getState().durableRunId).toBe(REPLACING);
  });
});

describe('durable Stop — official control capture', () => {
  it('captures a mouse click on the Stop button, including a nested SVG target, without aborting locally', async () => {
    let releaseCancel: (() => void) | null = null;
    const cancelGate = new Promise<void>((resolve) => { releaseCancel = resolve; });
    const context = await renderOpenOrdinaryRun(async () => {
      await cancelGate;
      return json(cancelBody(RUN, 'cancelled', 'cancelled'));
    });
    const stop = screen.getByRole('button', { name: 'Stop generating' });
    const icon = stop.querySelector('svg');
    expect(icon).not.toBeNull();
    fireEvent.click(icon!);

    expect(await screen.findByText('Stopping…')).toBeInTheDocument();
    await waitFor(() => expect(context.cancels).toHaveLength(1));
    // The official immediate abort did not run: the partial stream output and
    // Stop control are still present while the cancel command is in flight.
    expect(screen.getByText('Partial answer.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Stop generating' })).toBeInTheDocument();

    releaseCancel!();
    await waitFor(() => expect(screen.queryByText('Stopping…')).toBeNull());
  });

  for (const key of ['Enter', ' '] as const) {
    it(`captures keyboard ${key === ' ' ? 'Space' : key} on the Stop button`, async () => {
      const context = await renderOpenOrdinaryRun(() => json(cancelBody(RUN, 'cancelled', 'cancelled')));
      const stop = screen.getByRole('button', { name: 'Stop generating' });
      fireEvent.keyDown(stop, { key, code: key === ' ' ? 'Space' : 'Enter' });
      await waitFor(() => expect(context.cancels).toHaveLength(1));
      await waitFor(() => expect(screen.queryByText('Stopping…')).toBeNull());
      expect(screen.queryByText('Partial answer.')).toBeNull();
    });
  }

  it('dedupes repeated mouse, nested-SVG, keyboard and double-click Stop activations while stopping', async () => {
    let releaseCancel: (() => void) | null = null;
    const cancelGate = new Promise<void>((resolve) => { releaseCancel = resolve; });
    const context = await renderOpenOrdinaryRun(async () => {
      await cancelGate;
      return json(cancelBody(RUN, 'cancelled', 'cancelled'));
    });
    const stop = screen.getByRole('button', { name: 'Stop generating' });
    fireEvent.click(stop);
    expect(await screen.findByText('Stopping…')).toBeInTheDocument();
    fireEvent.click(stop);
    fireEvent.click(stop.querySelector('svg')!);
    fireEvent.keyDown(stop, { key: 'Enter' });
    fireEvent.click(stop, { detail: 2 });

    await waitFor(() => expect(context.cancels).toHaveLength(1));
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(context.cancels).toHaveLength(1);
    expect(screen.getByText('Partial answer.')).toBeInTheDocument();

    releaseCancel!();
    await waitFor(() => expect(screen.queryByText('Stopping…')).toBeNull());
  });

  it('never captures the submission-only Cancel sending state (no preventDefault, no StopRequestState)', async () => {
    useChatStore.setState({ thinkingVisible: true, threadId: null, durableRunId: null, turnId: null });
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/chat/capabilities')) {
        return json({ image_input: { available: false }, image_output: { max_images_per_message: 4 } });
      }
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    const { container } = render(<StylistConversationHarness />);
    await screen.findByRole('textbox', { name: 'Message input' });

    // A submission-only composer would render the same `.aui-composer-cancel`
    // class with the "Cancel sending" accessible name while no run is active.
    // The handler must leave that event untouched so the official
    // cancelSubmission path proceeds.
    const frame = container.querySelector('[data-slot="stylist-thread-frame"]') as HTMLElement;
    expect(frame).not.toBeNull();
    const cancelSending = document.createElement('button');
    cancelSending.type = 'button';
    cancelSending.className = 'aui-composer-cancel';
    cancelSending.setAttribute('aria-label', 'Cancel sending');
    cancelSending.textContent = 'Cancel sending';
    frame.appendChild(cancelSending);
    let clicked = false;
    let preventedAtTarget: boolean | null = null;
    cancelSending.addEventListener('click', (event) => {
      clicked = true;
      preventedAtTarget = event.defaultPrevented;
    });
    fireEvent.click(cancelSending);

    expect(clicked).toBe(true);
    expect(preventedAtTarget).toBe(false);
    expect(screen.queryByText('Stopping…')).toBeNull();
    expect(fetchMock.mock.calls.some(([input]) => String(input).endsWith('/cancel'))).toBe(false);
    cancelSending.remove();
  });
});

describe('durable Stop — submission-only Cancel sending stays official', () => {
  it('leaves the real image-submission Cancel sending control to the official cancelSubmission flow', async () => {
    const capabilities = {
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
    vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 800, height: 600, close: () => undefined })));
    Object.defineProperty(URL, 'createObjectURL', {
      configurable: true, writable: true, value: vi.fn(() => 'blob:preview-image'),
    });
    Object.defineProperty(URL, 'revokeObjectURL', {
      configurable: true, writable: true, value: vi.fn(),
    });
    useChatStore.setState({ thinkingVisible: true, threadId: null, durableRunId: null, turnId: null });
    const uploadGate = new Promise<Response>(() => undefined);
    let uploadUrlCalls = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/chat/capabilities')) return json(capabilities);
      if (init?.method === 'POST' && url.endsWith('/images/upload-url')) {
        uploadUrlCalls += 1;
        return uploadGate;
      }
      if (init?.method === 'POST') throw new Error(`a submission-only cancel must not POST ${url}`);
      if (url.includes('/chat/threads/')) return json({ thread_id: THREAD, messages: [], next_cursor: null });
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<StylistConversationHarness />);

    fireEvent.click(await screen.findByRole('button', { name: 'Add Attachment' }));
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, {
      target: { files: [new File([new ArrayBuffer(2048)], 'coat.jpg', { type: 'image/jpeg' })] },
    });
    expect(await screen.findByRole('button', { name: /Preview coat\.jpg/ })).toBeInTheDocument();
    await sendTurn('Remove this coat');

    const cancelSending = await screen.findByRole('button', { name: 'Cancel sending' });
    expect(cancelSending.classList.contains('aui-composer-cancel')).toBe(true);
    await waitFor(() => expect(uploadUrlCalls).toBe(1));
    expect(screen.queryByText('Stopping…')).toBeNull();

    fireEvent.click(cancelSending);
    // The official cancelSubmission runs: the submission-only control leaves
    // and no durable Stop state or cancel POST was created.
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Cancel sending' })).toBeNull());
    expect(screen.queryByText('Stopping…')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Try stopping again' })).toBeNull();
    expect(fetchMock.mock.calls.some(([input]) => String(input).endsWith('/cancel'))).toBe(false);
  });
});

describe('durable Stop — terminal races', () => {
  it('ordinary already_terminal success imports the canonical completed reply and never rolls it back', async () => {
    let activated = false;
    const context = await renderOpenOrdinaryRun(
      () => {
        activated = true;
        return json(cancelBody(RUN, 'succeeded', 'already_terminal'));
      },
      () => (activated
        ? [
          { run_id: RUN, message: { id: `user:${RUN}:0`, role: 'user', content: 'Hello stylist' }, occurrence_id: `user:${RUN}:0` },
          { run_id: RUN, message: { id: `history:${RUN}:1`, role: 'assistant', content: 'Final canonical reply.' } },
        ]
        : []),
      (_url, init) => {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) return sse([]);
        return json({
          replacement: { version: 1, kind: 'ordinary', target: null },
          run_id: RUN,
          status: 'succeeded',
          terminal: true,
          last_seq: 50,
          events: [],
        });
      },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Stop generating' }));
    expect(await screen.findByText('Final canonical reply.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('Partial answer.')).toBeNull());
    await waitFor(() => expect(document.querySelector('.aui-branch-picker-root')).toBeNull());
    expect(screen.getAllByText('Hello stylist')).toHaveLength(1);
    expect(screen.queryByText('The reply failed.')).toBeNull();
    expect(screen.queryByText('Stopping…')).toBeNull();
    expect(useChatStore.getState().durableRunId).toBe(RUN);
    expect(useChatStore.getState().turnId).not.toBeNull();
    expect(context.cancels).toHaveLength(1);

    // The original live stream can still finish its success; the canonical
    // reply stays imported and is not rolled back to any snapshot.
    context.stream.enqueue(event(49, {
      type: 'TEXT_MESSAGE_END', messageId: 'm1',
    }));
    context.stream.enqueue(event(50, {
      type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#1`, outcome: { type: 'success' },
    }));
    context.stream.close();
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(screen.getByText('Final canonical reply.')).toBeInTheDocument();
    expect(screen.queryByText('Partial answer.')).toBeNull();
    expect(document.querySelector('.aui-branch-picker-root')).toBeNull();
  });

  it.skip('replacement Refresh already_terminal success clears pending and imports the whole new reply from canonical GET', async () => {
  // Retired in the no-fallback revision: delivered whole-reply Refresh/pending-replacement presentation is not a #517 layer surface.
    useChatStore.setState({ thinkingVisible: true, threadId: THREAD, durableRunId: null, turnId: null });
    const REPLACING = '77777777-7777-4777-8777-777777777777';
    let chatPosts = 0;
    let activated = false;
    const stream = openSse([
      event(40, { type: 'RUN_STARTED', threadId: THREAD, runId: `${REPLACING}#1` }),
      event(41, { type: 'TEXT_MESSAGE_START', messageId: 'm2', role: 'assistant' }),
      event(42, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm2', delta: 'Pending replacement.' }),
    ]);
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST' && url.endsWith('/cancel')) {
        expect(url).toContain(REPLACING);
        activated = true;
        return json(cancelBody(REPLACING, 'succeeded', 'already_terminal'));
      }
      if (init?.method === 'POST') {
        chatPosts += 1;
        if (chatPosts === 1) {
          return replyStream({ startSeq: 1, runId: RUN, messageId: 'm1', text: 'Old reply.' });
        }
        return stream.response;
      }
      if (url.endsWith('/chat/capabilities')) return json({ image_input: { available: false }, image_output: { max_images_per_message: 4 } });
      if (url.includes('/chat/threads/')) {
        return json({
          thread_id: THREAD,
          messages: activated
            ? [{ run_id: REPLACING, message: { id: `history:${REPLACING}:1`, role: 'assistant', content: 'New reply.' } }]
            : [],
          next_cursor: null,
        });
      }
      if (url.includes('/chat/runs/')) {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) return sse([]);
        return json({ replacement: { version: 1, kind: 'ordinary', target: null }, run_id: RUN, status: 'succeeded', terminal: true, last_seq: 5, events: [] });
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistConversationHarness />);
    await sendTurn('What should I wear?');
    expect(await screen.findByText('Old reply.')).toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(chatPosts).toBe(2));
    expect(await screen.findByRole('button', { name: 'Stop generating' })).toBeInTheDocument();
    expect(screen.queryByText('Old reply.')).toBeNull();
    expect(document.querySelector('[data-slot="aui_assistant-message-pending"]')).not.toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Stop generating' }));
    await waitFor(() => expect(document.querySelector('[data-slot="aui_assistant-message-pending"]')).toBeNull());
    expect(await screen.findByText('New reply.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('Old reply.')).toBeNull());
    await waitFor(() => expect(document.querySelector('.aui-branch-picker-root')).toBeNull());
    expect(screen.queryByText('Pending replacement.')).toBeNull();
    expect(screen.queryByText('Stopping…')).toBeNull();
    expect(screen.queryByText('The reply failed.')).toBeNull();
    await waitFor(() => expect(screen.queryByText('Refreshing the reply...')).toBeNull());
    // Success keeps the activated run's pointers (unlike confirmed cancellation).
    expect(useChatStore.getState().durableRunId).toBe(REPLACING);
    expect(useChatStore.getState().turnId).not.toBeNull();

    stream.enqueue(event(49, { type: 'TEXT_MESSAGE_END', messageId: 'm2' }));
    stream.enqueue(event(50, {
      type: 'RUN_FINISHED', threadId: THREAD, runId: `${REPLACING}#1`, outcome: { type: 'success' },
    }));
    stream.close();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(screen.getByText('New reply.')).toBeInTheDocument();
    expect(screen.queryByText('Old reply.')).toBeNull();
    expect(document.querySelector('.aui-branch-picker-root')).toBeNull();
  });

  it.skip('replacement already_terminal failed takes the normal failed path: pending discarded, old branch restored, ordinary failed banner', async () => {
  // Retired in the no-fallback revision: delivered whole-reply Refresh/pending-replacement presentation is not a #517 layer surface.
    useChatStore.setState({ thinkingVisible: true, threadId: THREAD, durableRunId: null, turnId: null });
    const REPLACING = '88888888-8888-4888-8888-888888888888';
    let chatPosts = 0;
    const stream = openSse([
      event(40, { type: 'RUN_STARTED', threadId: THREAD, runId: `${REPLACING}#1` }),
      event(41, { type: 'TEXT_MESSAGE_START', messageId: 'm2', role: 'assistant' }),
      event(42, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm2', delta: 'Pending replacement.' }),
    ]);
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST' && url.endsWith('/cancel')) {
        return json(cancelBody(REPLACING, 'failed', 'already_terminal'));
      }
      if (init?.method === 'POST') {
        chatPosts += 1;
        if (chatPosts === 1) return replyStream({ startSeq: 1, runId: RUN, messageId: 'm1', text: 'Old reply.' });
        return stream.response;
      }
      if (url.endsWith('/chat/capabilities')) return json({ image_input: { available: false }, image_output: { max_images_per_message: 4 } });
      if (url.includes('/chat/threads/')) return json({ thread_id: THREAD, messages: [], next_cursor: null });
      if (url.includes('/chat/runs/')) {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) return sse([]);
        return json({ replacement: { version: 1, kind: 'ordinary', target: null }, run_id: RUN, status: 'succeeded', terminal: true, last_seq: 5, events: [] });
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistConversationHarness />);
    await sendTurn('What should I wear?');
    expect(await screen.findByText('Old reply.')).toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(chatPosts).toBe(2));
    await screen.findByRole('button', { name: 'Stop generating' });
    fireEvent.click(screen.getByRole('button', { name: 'Stop generating' }));

    expect(await screen.findByText('The reply failed.')).toBeInTheDocument();
    expect(screen.getByText('Old reply.')).toBeInTheDocument();
    expect(screen.queryByText('Pending replacement.')).toBeNull();
    await waitFor(() => expect(screen.queryByText('Refreshing the reply...')).toBeNull());
    expect(screen.queryByText('Stopping…')).toBeNull();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(useChatStore.getState().durableRunId).toBe(RUN);
  });

  it('ordinary already_terminal failed takes the existing failed banner and resync path', async () => {
    const context = await renderOpenOrdinaryRun(
      () => json(cancelBody(RUN, 'failed', 'already_terminal')),
      undefined,
      (_url, init) => {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) return sse([]);
        return json({ replacement: { version: 1, kind: 'ordinary', target: null }, run_id: RUN, status: 'failed', terminal: true, last_seq: 3, events: [] });
      },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Stop generating' }));

    expect(await screen.findByText('The reply failed.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(screen.queryByText('Stopping…')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Try stopping again' })).toBeNull();
    expect(context.cancels).toHaveLength(1);
    expect(useChatStore.getState().durableRunId).toBe(RUN);
  });
});

describe('durable Stop — unconfirmed cancel command', () => {
  it('a network failure leaves the stream/pending view intact, shows the non-destructive Retry Stop copy, and Try stopping again can confirm', async () => {
    const context = await renderOpenOrdinaryRun((call) => {
      if (call === 1) throw new TypeError('Failed to fetch');
      return json(cancelBody(RUN, 'cancelled', 'cancelled'));
    });
    fireEvent.click(screen.getByRole('button', { name: 'Stop generating' }));

    expect(await screen.findByText('Can’t confirm the stop yet; the reply may still be continuing.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try stopping again' })).toBeInTheDocument();
    expect(screen.queryByText('Stopping…')).toBeNull();
    expect(screen.getByText('Partial answer.')).toBeInTheDocument();
    expect(useChatStore.getState().durableRunId).toBe(RUN);
    expect(useChatStore.getState().turnId).not.toBeNull();
    expect(screen.queryByText('The reply failed.')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Try stopping again' }));
    await waitFor(() => expect(context.cancels).toHaveLength(2));
    await waitFor(() => expect(screen.queryByText('Can’t confirm the stop yet; the reply may still be continuing.')).toBeNull());
    expect(screen.queryByText('Partial answer.')).toBeNull();
    expect(screen.getAllByText('Hello stylist')).toHaveLength(1);
    expect(useChatStore.getState().durableRunId).toBeNull();
    expect(useChatStore.getState().turnId).toBeNull();
  });

  it('keeps the unconfirmed Retry Stop reachable after the stream drops and retries the same verified durable run', async () => {
    const context = await renderOpenOrdinaryRun((call) => {
      if (call === 1) return json({ error: 'temporary_failure' }, 503);
      return json(cancelBody(RUN, 'cancelled', 'cancelled'));
    });
    fireEvent.click(screen.getByRole('button', { name: 'Stop generating' }));
    expect(await screen.findByText('Can’t confirm the stop yet; the reply may still be continuing.')).toBeInTheDocument();

    context.stream.fail(new TypeError('network connection dropped'));
    expect(await screen.findByText('Connection lost.')).toBeInTheDocument();
    // The Stop state is still unconfirmed after the stream is gone: it must
    // remain reachable, and its retry uses the already verified durable id.
    expect(screen.getByText('Can’t confirm the stop yet; the reply may still be continuing.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try stopping again' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Stop generating' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Try stopping again' }));
    await waitFor(() => expect(context.cancels).toHaveLength(2));
    await waitFor(() => expect(screen.queryByText('Can’t confirm the stop yet; the reply may still be continuing.')).toBeNull());
    expect(screen.queryByText('Partial answer.')).toBeNull();
    expect(screen.getAllByText('Hello stylist')).toHaveLength(1);
    expect(screen.queryByText('Connection lost.')).toBeNull();
    expect(screen.queryByText('The reply failed.')).toBeNull();
    expect(useChatStore.getState().durableRunId).toBeNull();
    expect(useChatStore.getState().turnId).toBeNull();
  });

  it('a 5xx unconfirmed cancel is superseded by an authoritative terminal cancelled live event, performing cleanup exactly once', async () => {
    const context = await renderOpenOrdinaryRun(() => json({ error: 'service_unavailable' }, 503));
    fireEvent.click(screen.getByRole('button', { name: 'Stop generating' }));
    expect(await screen.findByText('Can’t confirm the stop yet; the reply may still be continuing.')).toBeInTheDocument();
    expect(screen.getByText('Partial answer.')).toBeInTheDocument();

    context.stream.enqueue(event(10, { type: 'TEXT_MESSAGE_END', messageId: 'm1' }));
    context.stream.enqueue(event(11, {
      type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#1`, outcome: { type: 'cancelled' },
    }));
    context.stream.close();

    await waitFor(() => expect(screen.queryByText('Partial answer.')).toBeNull());
    expect(screen.queryByText('Can’t confirm the stop yet; the reply may still be continuing.')).toBeNull();
    expect(screen.getAllByText('Hello stylist')).toHaveLength(1);
    expect(screen.queryByText('The reply failed.')).toBeNull();
    expect(useChatStore.getState().durableRunId).toBeNull();
    expect(useChatStore.getState().turnId).toBeNull();
    expect(context.cancels).toHaveLength(1);
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(screen.getAllByText('Hello stylist')).toHaveLength(1);
    expect(document.querySelectorAll('[data-slot="aui_assistant-message-root"]')).toHaveLength(0);
  });

  it('an unconfirmed cancel is superseded by authoritative live terminal success without clearing the successful run pointer', async () => {
    const context = await renderOpenOrdinaryRun(
      () => json({ error: 'gateway_timeout' }, 504),
      () => [{
        run_id: RUN,
        message: { id: `history:${RUN}:1`, role: 'assistant', content: 'Partial answer. Done.' },
      }],
      (_url, init) => {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) return sse([]);
        return json({
          replacement: { version: 1, kind: 'ordinary', target: null },
          run_id: RUN,
          status: 'succeeded',
          terminal: true,
          last_seq: 12,
          events: [],
        });
      },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Stop generating' }));
    expect(await screen.findByText('Can’t confirm the stop yet; the reply may still be continuing.')).toBeInTheDocument();

    context.stream.enqueue(event(10, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: ' Done.' }));
    context.stream.enqueue(event(11, { type: 'TEXT_MESSAGE_END', messageId: 'm1' }));
    context.stream.enqueue(event(12, {
      type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#1`, outcome: { type: 'success' },
    }));
    context.stream.close();

    // The page observes RUN_FINISHED from the pre-projection subscriber; the
    // pinned runtime may publish its final text one deferred notification
    // later. Wait for the authoritative rendered reply, not merely for the
    // Stop notice disappearing on an intermediate render.
    await waitFor(() => expect(screen.getByText('Partial answer. Done.')).toBeInTheDocument());
    await waitFor(() => expect(screen.queryByText('Can’t confirm the stop yet; the reply may still be continuing.')).toBeNull());
    expect(screen.queryByText('Stopping…')).toBeNull();
    expect(screen.queryByText('Partial answer.')).toBeNull();
    expect(screen.getByText('Partial answer. Done.')).toBeInTheDocument();
    expect(screen.queryByText('The reply failed.')).toBeNull();
    expect(useChatStore.getState().durableRunId).toBe(RUN);
    expect(useChatStore.getState().turnId).not.toBeNull();

    // Follow-up tick: the final content and successful-run pointer stay
    // settled (no stuck intermediate render or late rollback).
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(screen.getByText('Partial answer. Done.')).toBeInTheDocument();
    expect(screen.queryByText('Partial answer.')).toBeNull();
    expect(screen.queryByText('Can’t confirm the stop yet; the reply may still be continuing.')).toBeNull();
    expect(screen.queryByText('Stopping…')).toBeNull();
    expect(screen.queryByText('The reply failed.')).toBeNull();
    expect(useChatStore.getState().durableRunId).toBe(RUN);
  });

  it.skip('a lost cancel response for a pending replacement is superseded by live terminal cancelled: snapshot restored silently once and pointers cleared', async () => {
  // Retired in the no-fallback revision: delivered whole-reply Refresh/pending-replacement presentation is not a #517 layer surface.
    useChatStore.setState({ thinkingVisible: true, threadId: THREAD, durableRunId: null, turnId: null });
    const REPLACING = '99999999-9999-4999-8999-999999999999';
    let chatPosts = 0;
    const stream = openSse([
      event(40, { type: 'RUN_STARTED', threadId: THREAD, runId: `${REPLACING}#1` }),
      event(41, { type: 'TEXT_MESSAGE_START', messageId: 'm2', role: 'assistant' }),
      event(42, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm2', delta: 'Pending replacement.' }),
    ]);
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST' && url.endsWith('/cancel')) {
        return json({ error: 'gateway_timeout' }, 504);
      }
      if (init?.method === 'POST') {
        chatPosts += 1;
        if (chatPosts === 1) return replyStream({ startSeq: 1, runId: RUN, messageId: 'm1', text: 'Old reply.' });
        return stream.response;
      }
      if (url.endsWith('/chat/capabilities')) return json({ image_input: { available: false }, image_output: { max_images_per_message: 4 } });
      if (url.includes('/chat/threads/')) return json({ thread_id: THREAD, messages: [], next_cursor: null });
      if (url.includes('/chat/runs/')) {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) return sse([]);
        return json({ replacement: { version: 1, kind: 'ordinary', target: null }, run_id: RUN, status: 'succeeded', terminal: true, last_seq: 5, events: [] });
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistConversationHarness />);
    await sendTurn('What should I wear?');
    expect(await screen.findByText('Old reply.')).toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(chatPosts).toBe(2));
    await screen.findByRole('button', { name: 'Stop generating' });
    fireEvent.click(screen.getByRole('button', { name: 'Stop generating' }));
    expect(await screen.findByText('Can’t confirm the stop yet; the reply may still be continuing.')).toBeInTheDocument();
    expect(screen.queryByText('Old reply.')).toBeNull();
    expect(document.querySelector('[data-slot="aui_assistant-message-pending"]')).not.toBeNull();

    stream.enqueue(event(43, { type: 'TEXT_MESSAGE_END', messageId: 'm2' }));
    stream.enqueue(event(44, {
      type: 'RUN_FINISHED', threadId: THREAD, runId: `${REPLACING}#1`, outcome: { type: 'cancelled' },
    }));
    stream.close();

    await waitFor(() => expect(screen.queryByText('Can’t confirm the stop yet; the reply may still be continuing.')).toBeNull());
    await waitFor(() => expect(screen.queryByText('Refreshing the reply...')).toBeNull());
    expect(screen.getByText('Old reply.')).toBeInTheDocument();
    expect(screen.queryByText('Pending replacement.')).toBeNull();
    expect(screen.queryByText('The reply failed.')).toBeNull();
    expect(useChatStore.getState().durableRunId).toBeNull();
    expect(useChatStore.getState().turnId).toBeNull();
  });

  it('warm replay of a terminal cancelled run after an unconfirmed cancel triggers the same confirmed cleanup exactly once', async () => {
    let warm = false;
    const context = await renderOpenOrdinaryRun(
      () => json({ error: 'gateway_timeout' }, 504),
      undefined,
      (_url, init) => {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) {
          return warm
            ? sse([
              event(10, { type: 'TEXT_MESSAGE_END', messageId: 'm1' }),
              event(11, {
                type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#1`, outcome: { type: 'cancelled' },
              }),
            ])
            : sse([]);
        }
        return json({
          replacement: { version: 1, kind: 'ordinary', target: null },
          run_id: RUN,
          status: warm ? 'cancelled' : 'running',
          terminal: warm,
          last_seq: warm ? 11 : 3,
          events: [],
        });
      },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Stop generating' }));
    expect(await screen.findByText('Can’t confirm the stop yet; the reply may still be continuing.')).toBeInTheDocument();

    context.stream.fail(new TypeError('network connection dropped'));
    expect(await screen.findByText('Connection lost.')).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 30));
    warm = true;
    fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));

    await waitFor(() => expect(screen.queryByText('Partial answer.')).toBeNull());
    expect(screen.getAllByText('Hello stylist')).toHaveLength(1);
    expect(screen.queryByText('Connection lost.')).toBeNull();
    expect(screen.queryByText('The reply failed.')).toBeNull();
    expect(screen.queryByText('Can’t confirm the stop yet; the reply may still be continuing.')).toBeNull();
    expect(useChatStore.getState().durableRunId).toBeNull();
    expect(useChatStore.getState().turnId).toBeNull();
    expect(context.cancels).toHaveLength(1);
  });

  it('an events page / JSON run read of terminal cancelled after an unconfirmed cancel also triggers the same cleanup', async () => {
    let warm = false;
    const context = await renderOpenOrdinaryRun(
      () => json({ error: 'gateway_timeout' }, 504),
      undefined,
      (_url, init) => {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) return sse([]);
        return json({
          replacement: { version: 1, kind: 'ordinary', target: null },
          run_id: RUN,
          status: warm ? 'cancelled' : 'running',
          terminal: warm,
          last_seq: warm ? 11 : 3,
          events: [],
        });
      },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Stop generating' }));
    expect(await screen.findByText('Can’t confirm the stop yet; the reply may still be continuing.')).toBeInTheDocument();
    context.stream.fail(new TypeError('network connection dropped'));
    expect(await screen.findByText('Connection lost.')).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 30));
    warm = true;
    fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));

    await waitFor(() => expect(screen.queryByText('Partial answer.')).toBeNull());
    expect(screen.getAllByText('Hello stylist')).toHaveLength(1);
    expect(screen.queryByText('Connection lost.')).toBeNull();
    expect(screen.queryByText('The reply failed.')).toBeNull();
    expect(useChatStore.getState().durableRunId).toBeNull();
    expect(useChatStore.getState().turnId).toBeNull();
    expect(context.cancels).toHaveLength(1);
  });
});

describe('durable Stop — parked boundary', () => {
  it('a parked waiting_approval run has no Stop-generating control or new Stop UI and sends no cancel command', async () => {
    useChatStore.setState({ thinkingVisible: true, threadId: THREAD, durableRunId: null, turnId: null });
    let cancels = 0;
    const gate = {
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
    const parkedEvents = [
      event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` }),
      event(2, {
        type: 'MESSAGES_SNAPSHOT',
        messages: [
          { id: 'u1', role: 'user', content: 'Try that coat on.' },
          {
            id: 'a1', role: 'assistant', content: 'Let me check.',
            toolCalls: [{ id: 'call-1', type: 'function', function: { name: 'start_vto', arguments: '{"item":"coat"}' } }],
          },
        ],
      }),
      event(3, {
        type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#1`,
        outcome: { type: 'interrupt', interrupts: [gate] },
      }),
    ];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST' && url.endsWith('/cancel')) {
        cancels += 1;
        return json(cancelBody(RUN, 'cancelled', 'cancelled'));
      }
      if (init?.method === 'POST') return sse(parkedEvents);
      if (url.endsWith('/chat/capabilities')) return json({ image_input: { available: false }, image_output: { max_images_per_message: 4 } });
      if (url.includes('/chat/threads/')) {
        return json({
          thread_id: THREAD,
          messages: [{
            run_id: RUN,
            message: { id: `user:${RUN}:0`, role: 'user', content: 'Try that coat on.' },
            occurrence_id: `user:${RUN}:0`,
          }],
          next_cursor: null,
        });
      }
      if (url.includes('/chat/runs/')) {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) return sse(parkedEvents);
        return json({ replacement: { version: 1, kind: 'ordinary', target: null }, run_id: RUN, status: 'waiting_approval', terminal: false, last_seq: 3, events: [] });
      }
      if (url.endsWith('/chat/approvals')) {
        return json({
          approvals: [{
            id: 'approval-1', run_id: RUN, tool_name: 'start_vto', args_hash: 'hash',
            expires_at: '2030-01-01T00:00:00.000Z',
          }],
        });
      }
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistConversationHarness />);
    await sendTurn('Try that coat on.');
    expect(await screen.findByRole('button', { name: 'Allow' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Stop generating' })).toBeNull();
    expect(document.querySelector('button.aui-composer-cancel')).toBeNull();
    expect(screen.queryByText('Stopping…')).toBeNull();
    expect(screen.queryByText('Try stopping again')).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(cancels).toBe(0);
  });
});

describe('durable Stop — lost admission via 409 Reattach', () => {
  it('keeps the pre-ID pendingStop across a 409 run_active and issues it only after Reattach verifies the named run', async () => {
    useChatStore.setState({ thinkingVisible: true, threadId: THREAD, durableRunId: null, turnId: null });
    let releaseChat: ((response: Response) => void) | null = null;
    const chatGate = new Promise<Response>((resolve) => { releaseChat = resolve; });
    const cancels: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST' && url.endsWith('/cancel')) {
        cancels.push(url);
        return json(cancelBody(RUN, 'cancelled', 'cancelled'));
      }
      if (init?.method === 'POST') return chatGate;
      if (url.endsWith('/chat/capabilities')) return json({ image_input: { available: false }, image_output: { max_images_per_message: 4 } });
      if (url.includes('/chat/threads/')) return json({ thread_id: THREAD, messages: [], next_cursor: null });
      if (url.includes('/chat/runs/')) {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) {
          return sse([
            event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` }),
            event(2, { type: 'TEXT_MESSAGE_START', messageId: 'm9', role: 'assistant' }),
            event(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm9', delta: 'Active run partial.' }),
          ]);
        }
        return json({ replacement: { version: 1, kind: 'ordinary', target: null }, run_id: RUN, status: 'running', terminal: false, last_seq: 3, events: [] });
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistConversationHarness />);
    await sendTurn('Lost admission question');
    const stop = await screen.findByRole('button', { name: 'Stop generating' });
    fireEvent.click(stop);
    expect(await screen.findByText('Stopping…')).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(cancels).toHaveLength(0);

    releaseChat!(json({ error: 'run_active', run_id: RUN, status: 'running' }, 409));
    const reattach = await screen.findByRole('button', { name: 'Reattach' });
    expect(screen.getByText('Another reply is already running in this conversation.')).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 20));
    // A conflict names an active run but is not yet attached to it: the
    // pendingStop intent is not sent for that unknown id before Reattach.
    expect(cancels).toHaveLength(0);

    fireEvent.click(reattach);
    await waitFor(() => expect(cancels).toHaveLength(1));
    expect(cancels[0]).toBe(`http://localhost:3000/chat/runs/${RUN}/cancel`);
    await waitFor(() => expect(useChatStore.getState().durableRunId).toBeNull());
    expect(screen.queryByText('Active run partial.')).toBeNull();
    expect(screen.queryByText('The reply failed.')).toBeNull();
    expect(screen.queryByText('Another reply is already running in this conversation.')).toBeNull();
  });

  it('a lost admission after a previous reply uses canonical GET for the confirmed cancellation view, never trimming the previous assistant reply', async () => {
    const PREV = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    useChatStore.setState({ thinkingVisible: true, threadId: THREAD, durableRunId: null, turnId: null });
    let chatPosts = 0;
    let releaseConflict: ((response: Response) => void) | null = null;
    const conflictGate = new Promise<Response>((resolve) => { releaseConflict = resolve; });
    let canonical: unknown[] = [];
    const cancels: string[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST' && url.endsWith('/cancel')) {
        cancels.push(url);
        return json(cancelBody(RUN, 'cancelled', 'cancelled'));
      }
      if (init?.method === 'POST') {
        chatPosts += 1;
        if (chatPosts === 1) return replyStream({ startSeq: 1, runId: PREV, messageId: 'm1', text: 'Previous reply.' });
        return conflictGate;
      }
      if (url.endsWith('/chat/capabilities')) return json({ image_input: { available: false }, image_output: { max_images_per_message: 4 } });
      if (url.includes('/chat/threads/')) {
        const rows = [...canonical];
        if (chatPosts >= 1) {
          const hasUser = rows.some((row) => (
            (row as { run_id?: unknown }).run_id === PREV
            && (row as { message?: { role?: unknown } }).message?.role === 'user'
          ));
          if (!hasUser) {
            rows.unshift({
              run_id: PREV,
              message: { id: `user:${PREV}:0`, role: 'user', content: 'First question' },
              occurrence_id: `user:${PREV}:0`,
            } as never);
          }
          const hasAssistant = rows.some((row) => (
            (row as { run_id?: unknown }).run_id === PREV
            && (row as { message?: { role?: unknown } }).message?.role === 'assistant'
          ));
          if (!hasAssistant) {
            rows.push({
              run_id: PREV,
              message: { id: `history:${PREV}:1`, role: 'assistant', content: 'Previous reply.' },
            } as never);
          }
        }
        return json({ thread_id: THREAD, messages: rows, next_cursor: null });
      }
      if (url.includes(`/chat/runs/${PREV}/events`)) {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) return sse([]);
        return json({ replacement: { version: 1, kind: 'ordinary', target: null }, run_id: PREV, status: 'succeeded', terminal: true, last_seq: 5, events: [] });
      }
      if (url.includes(`/chat/runs/${RUN}/events`)) {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) {
          return sse([
            event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` }),
            event(2, { type: 'TEXT_MESSAGE_START', messageId: 'm9', role: 'assistant' }),
            event(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm9', delta: 'Active run partial.' }),
          ]);
        }
        return json({ replacement: { version: 1, kind: 'ordinary', target: null }, run_id: RUN, status: 'running', terminal: false, last_seq: 3, events: [] });
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistConversationHarness />);
    await sendTurn('First question');
    await waitFor(() => expect(screen.getByText('Previous reply.')).toBeInTheDocument());
    canonical = [{ run_id: PREV, message: { id: `history:${PREV}:1`, role: 'assistant', content: 'Previous reply.' } }];

    await sendTurn('Lost admission follow-up');
    await screen.findByRole('button', { name: 'Stop generating' });
    fireEvent.click(screen.getByRole('button', { name: 'Stop generating' }));
    expect(await screen.findByText('Stopping…')).toBeInTheDocument();
    releaseConflict!(json({ error: 'run_active', run_id: RUN, status: 'running' }, 409));
    fireEvent.click(await screen.findByRole('button', { name: 'Reattach' }));

    await waitFor(() => expect(cancels).toHaveLength(1));
    await waitFor(() => expect(useChatStore.getState().durableRunId).toBeNull());
    expect(screen.getByText('Previous reply.')).toBeInTheDocument();
    expect(screen.queryByText('Active run partial.')).toBeNull();
    expect(screen.queryByText('The reply failed.')).toBeNull();
  });
});

describe('durable Stop — cold reopen and canonical GET membership', () => {
  it('an ordinary cancelled cold reopen renders the canonical CUSTOM user row once, drops journal partial output and clears pointers without a failure banner', async () => {
    useChatStore.setState({ thinkingVisible: true, threadId: THREAD, durableRunId: RUN, turnId: 'stale-turn' });
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/chat/capabilities')) return json({ image_input: { available: false }, image_output: { max_images_per_message: 4 } });
      if (url.includes(`/chat/runs/${RUN}/events`)) {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) {
          return sse([
            event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` }),
            event(2, { type: 'TEXT_MESSAGE_START', messageId: 'm1', role: 'assistant' }),
            event(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: 'Partial assistant.' }),
            event(4, { type: 'TEXT_MESSAGE_END', messageId: 'm1' }),
            event(5, {
              type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#1`, outcome: { type: 'cancelled' },
            }),
          ]);
        }
        return json({ replacement: { version: 1, kind: 'ordinary', target: null }, run_id: RUN, status: 'cancelled', terminal: true, last_seq: 5, events: [] });
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      if (url.includes('/chat/threads/')) {
        return json({
          thread_id: THREAD,
          messages: [
            { run_id: 'prior-run', message: { id: 'history:prior:1', role: 'assistant', content: 'Earlier reply.' } },
            { run_id: RUN, message: { id: 'history:custom-u1', role: 'user', content: 'Show my saved coat' } },
          ],
          next_cursor: null,
        });
      }
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<StylistConversationHarness />);

    expect(await screen.findByText('Show my saved coat')).toBeInTheDocument();
    expect(screen.getByText('Earlier reply.')).toBeInTheDocument();
    expect(screen.queryByText('Partial assistant.')).toBeNull();
    expect(screen.queryByText('The reply failed.')).toBeNull();
    expect(useChatStore.getState().durableRunId).toBeNull();
    expect(useChatStore.getState().turnId).toBeNull();
    expect(useChatStore.getState().threadId).toBe(THREAD);
    expect(fetchMock.mock.calls.some(([input]) => String(input).endsWith(`/chat/runs/${RUN}/cancel`))).toBe(false);
  });

  it('an ordinary cancelled cold reopen does not fabricate a text-only user occurrence the public GET does not project', async () => {
    useChatStore.setState({ thinkingVisible: true, threadId: THREAD, durableRunId: RUN, turnId: 'stale-turn' });
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/chat/capabilities')) return json({ image_input: { available: false }, image_output: { max_images_per_message: 4 } });
      if (url.includes(`/chat/runs/${RUN}/events`)) {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) {
          return sse([
            event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` }),
            event(2, { type: 'TEXT_MESSAGE_START', messageId: 'm1', role: 'assistant' }),
            event(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: 'Partial assistant.' }),
            event(4, { type: 'TEXT_MESSAGE_END', messageId: 'm1' }),
            event(5, {
              type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#1`, outcome: { type: 'cancelled' },
            }),
          ]);
        }
        return json({ replacement: { version: 1, kind: 'ordinary', target: null }, run_id: RUN, status: 'cancelled', terminal: true, last_seq: 5, events: [] });
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      if (url.includes('/chat/threads/')) {
        return json({
          thread_id: THREAD,
          messages: [
            { run_id: 'prior-run', message: { id: 'history:prior:1', role: 'assistant', content: 'Earlier reply.' } },
          ],
          next_cursor: null,
        });
      }
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<StylistConversationHarness />);

    expect(await screen.findByText('Earlier reply.')).toBeInTheDocument();
    expect(screen.queryByText('Text-only cancelled question')).toBeNull();
    expect(screen.queryByText('Partial assistant.')).toBeNull();
    expect(screen.queryByText('The reply failed.')).toBeNull();
    expect(useChatStore.getState().durableRunId).toBeNull();
    expect(useChatStore.getState().turnId).toBeNull();
  });

  it('a replacement cancelled cold reopen discards isolated pending output, restores the canonical old branch and clears the pointer via terminal JSON', async () => {
    const REPLACING = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    useChatStore.setState({ thinkingVisible: true, threadId: THREAD, durableRunId: REPLACING, turnId: 'stale-turn' });
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/chat/capabilities')) return json({ image_input: { available: false }, image_output: { max_images_per_message: 4 } });
      if (url.includes(`/chat/runs/${REPLACING}/events`)) {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) {
          // No wire terminator: only the authoritative events page/GET says
          // this run is terminal cancelled (for example an expired sweeper).
          return sse([
            event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${REPLACING}#1` }),
            event(2, { type: 'TEXT_MESSAGE_START', messageId: 'm9', role: 'assistant' }),
            event(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm9', delta: 'Pending preamble.' }),
          ]);
        }
        return json({ replacement: { version: 1, kind: 'ordinary', target: null }, run_id: REPLACING, status: 'cancelled', terminal: true, last_seq: 3, events: [] });
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      if (url.includes('/chat/threads/')) {
        return json({
          thread_id: THREAD,
          messages: [
            { run_id: RUN, message: { id: `history:${RUN}:1`, role: 'assistant', content: 'Old reply.' } },
            { run_id: RUN, message: { id: `history:${RUN}:2`, role: 'assistant', content: 'Old tail.' } },
          ],
          next_cursor: null,
        });
      }
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<StylistConversationHarness />);

    expect(await screen.findByText('Old reply.')).toBeInTheDocument();
    expect(screen.getByText('Old tail.')).toBeInTheDocument();
    expect(screen.queryByText('Pending preamble.')).toBeNull();
    expect(screen.queryByText('The reply failed.')).toBeNull();
    expect(screen.queryByText('Refreshing the reply...')).toBeNull();
    expect(useChatStore.getState().durableRunId).toBeNull();
    expect(useChatStore.getState().turnId).toBeNull();
    expect(fetchMock.mock.calls.some(([input]) => String(input).endsWith(`/chat/runs/${REPLACING}/cancel`))).toBe(false);
  });

  it('reopen mid-pending then warm terminal cancelled rebuilds the canonical old branch without truncating it and clears the recovered pointer', async () => {
    const REPLACING = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    useChatStore.setState({ thinkingVisible: true, threadId: THREAD, durableRunId: REPLACING, turnId: 'stale-turn' });
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/chat/capabilities')) return json({ image_input: { available: false }, image_output: { max_images_per_message: 4 } });
      if (url.includes(`/chat/runs/${REPLACING}/events`)) {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) {
          const after = Number(new URL(url).searchParams.get('after_seq') ?? '0');
          if (after === 0) {
            return sse([
              event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${REPLACING}#1` }),
              event(2, { type: 'TEXT_MESSAGE_START', messageId: 'm9', role: 'assistant' }),
              event(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm9', delta: 'Pending preamble.' }),
            ]);
          }
          if (after === 3) {
            return sse([
              event(4, { type: 'TEXT_MESSAGE_END', messageId: 'm9' }),
              event(5, {
                type: 'RUN_FINISHED', threadId: THREAD, runId: `${REPLACING}#1`, outcome: { type: 'cancelled' },
              }),
            ]);
          }
          return sse([]);
        }
        return json({ replacement: { version: 1, kind: 'ordinary', target: null }, run_id: REPLACING, status: 'running', terminal: false, last_seq: 3, events: [] });
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      if (url.includes('/chat/threads/')) {
        return json({
          thread_id: THREAD,
          messages: [
            { run_id: RUN, message: { id: `history:${RUN}:1`, role: 'assistant', content: 'Old reply.' } },
            { run_id: RUN, message: { id: `history:${RUN}:2`, role: 'assistant', content: 'Old tail.' } },
          ],
          next_cursor: null,
        });
      }
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<StylistConversationHarness />);

    expect(await screen.findByText('Old reply.')).toBeInTheDocument();
    expect(await screen.findByText('Old tail.')).toBeInTheDocument();
    expect(screen.getByText('Old reply.')).toBeInTheDocument();
    expect(screen.queryByText('Pending preamble.')).toBeNull();
    expect(screen.queryByText('The reply failed.')).toBeNull();
    expect(useChatStore.getState().durableRunId).toBeNull();
    expect(useChatStore.getState().turnId).toBeNull();
    await waitFor(() => expect(screen.queryByText('Updating the conversation...')).toBeNull());
    expect(fetchMock.mock.calls.some(
      ([input, init]) => init?.method === 'POST' && String(input).endsWith('/cancel'),
    )).toBe(false);
  });

  it('a reopened ordinary active run that becomes terminal cancelled rebuilds the canonical CUSTOM user-only view without the journal partial', async () => {
    useChatStore.setState({ thinkingVisible: true, threadId: THREAD, durableRunId: RUN, turnId: 'stale-turn' });
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/chat/capabilities')) return json({ image_input: { available: false }, image_output: { max_images_per_message: 4 } });
      if (url.includes(`/chat/runs/${RUN}/events`)) {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) {
          const after = Number(new URL(url).searchParams.get('after_seq') ?? '0');
          if (after === 0) {
            return sse([
              event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` }),
              event(2, { type: 'TEXT_MESSAGE_START', messageId: 'm9', role: 'assistant' }),
              event(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm9', delta: 'Pending partial.' }),
            ]);
          }
          if (after === 3) {
            return sse([
              event(4, { type: 'TEXT_MESSAGE_END', messageId: 'm9' }),
              event(5, {
                type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#1`, outcome: { type: 'cancelled' },
              }),
            ]);
          }
          return sse([]);
        }
        return json({ replacement: { version: 1, kind: 'ordinary', target: null }, run_id: RUN, status: 'running', terminal: false, last_seq: 3, events: [] });
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      if (url.includes('/chat/threads/')) {
        return json({
          thread_id: THREAD,
          messages: [
            { run_id: 'prior-run', message: { id: 'history:prior:1', role: 'assistant', content: 'Earlier reply.' } },
            { run_id: RUN, message: { id: 'history:custom-u1', role: 'user', content: 'Show my saved coat' } },
          ],
          next_cursor: null,
        });
      }
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<StylistConversationHarness />);

    expect(await screen.findByText('Show my saved coat')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('Updating the conversation...')).toBeNull());
    expect(screen.getByText('Earlier reply.')).toBeInTheDocument();
    expect(screen.getByText('Show my saved coat')).toBeInTheDocument();
    expect(screen.queryByText('Pending partial.')).toBeNull();
    expect(screen.queryByText('The reply failed.')).toBeNull();
    expect(useChatStore.getState().durableRunId).toBeNull();
    expect(useChatStore.getState().turnId).toBeNull();
  });
});

describe('durable Stop — failed pre-ID admission', () => {
  it('discards a pendingStop when admission ends in transport failure before RUN_STARTED, so a later unrelated turn is never cancelled', async () => {
    useChatStore.setState({ thinkingVisible: true, threadId: THREAD, durableRunId: null, turnId: null });
    const NEXT_RUN = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    let rejectAdmission: ((reason?: unknown) => void) | null = null;
    const admission = new Promise<Response>((_resolve, reject) => { rejectAdmission = reject; });
    let chatPosts = 0;
    let cancels = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST' && url.endsWith('/cancel')) {
        cancels += 1;
        return json(cancelBody(NEXT_RUN, 'cancelled', 'cancelled'));
      }
      if (init?.method === 'POST') {
        chatPosts += 1;
        if (chatPosts === 1) return admission;
        return replyStream({ startSeq: 20, runId: NEXT_RUN, messageId: 'm2', text: 'Unrelated reply.' });
      }
      if (url.endsWith('/chat/capabilities')) return json({ image_input: { available: false }, image_output: { max_images_per_message: 4 } });
      if (url.includes('/chat/threads/')) {
        return json({
          thread_id: THREAD,
          messages: chatPosts >= 2
            ? [
              { run_id: NEXT_RUN, message: { id: `user:${NEXT_RUN}:0`, role: 'user', content: 'Next unrelated turn' }, occurrence_id: `user:${NEXT_RUN}:0` },
              { run_id: NEXT_RUN, message: { id: `history:${NEXT_RUN}:1`, role: 'assistant', content: 'Unrelated reply.' } },
            ]
            : [],
          next_cursor: null,
        });
      }
      if (url.includes('/chat/runs/')) return json({ replacement: { version: 1, kind: 'ordinary', target: null }, run_id: NEXT_RUN, status: chatPosts >= 2 ? 'succeeded' : 'running', terminal: chatPosts >= 2, last_seq: 25, events: [] });
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistConversationHarness />);
    await sendTurn('Question whose admission fails');
    fireEvent.click(await screen.findByRole('button', { name: 'Stop generating' }));
    expect(await screen.findByText('Stopping…')).toBeInTheDocument();
    rejectAdmission!(new TypeError('Failed to fetch'));
    expect(await screen.findByText('Connection lost.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('Stopping…')).toBeNull());
    expect(screen.queryByRole('button', { name: 'Try stopping again' })).toBeNull();
    expect(cancels).toBe(0);

    await sendTurn('Next unrelated turn');
    await waitFor(() => expect(screen.getByText('Unrelated reply.')).toBeInTheDocument());
    await waitFor(() => expect(useChatStore.getState().durableRunId).toBe(NEXT_RUN));
    expect(cancels).toBe(0);
    expect(fetchMock.mock.calls.some(
      ([input, init]) => init?.method === 'POST' && String(input).endsWith('/cancel'),
    )).toBe(false);
  });
});

describe('durable Stop — already_terminal success reconciliation retry', () => {
  it.skip('keeps the pending Refresh snapshot and committed success when canonical GET rejects, then Reconnect retries and imports the reply', async () => {
  // Retired in the no-fallback revision: delivered whole-reply Refresh/pending-replacement presentation is not a #517 layer surface.
    useChatStore.setState({ thinkingVisible: true, threadId: THREAD, durableRunId: null, turnId: null });
    const REPLACING = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    let chatPosts = 0;
    let activated = false;
    let rejectNextRead = false;
    let threadReads = 0;
    const stream = openSse([
      event(40, { type: 'RUN_STARTED', threadId: THREAD, runId: `${REPLACING}#1` }),
      event(41, { type: 'TEXT_MESSAGE_START', messageId: 'm2', role: 'assistant' }),
      event(42, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm2', delta: 'Pending replacement.' }),
    ]);
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST' && url.endsWith('/cancel')) {
        activated = true;
        rejectNextRead = true;
        return json(cancelBody(REPLACING, 'succeeded', 'already_terminal'));
      }
      if (init?.method === 'POST') {
        chatPosts += 1;
        if (chatPosts === 1) return replyStream({ startSeq: 1, runId: RUN, messageId: 'm1', text: 'Old reply.' });
        return stream.response;
      }
      if (url.endsWith('/chat/capabilities')) return json({ image_input: { available: false }, image_output: { max_images_per_message: 4 } });
      if (url.includes('/chat/threads/')) {
        threadReads += 1;
        if (rejectNextRead) {
          rejectNextRead = false;
          throw new TypeError('Failed to fetch');
        }
        return json({
          thread_id: THREAD,
          messages: activated
            ? [{ run_id: REPLACING, message: { id: `history:${REPLACING}:1`, role: 'assistant', content: 'New reply.' } }]
            : [],
          next_cursor: null,
        });
      }
      if (url.includes('/chat/runs/')) {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) return sse([]);
        return json({ replacement: { version: 1, kind: 'ordinary', target: null }, run_id: RUN, status: 'succeeded', terminal: true, last_seq: 5, events: [] });
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistConversationHarness />);
    await sendTurn('What should I wear?');
    expect(await screen.findByText('Old reply.')).toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(chatPosts).toBe(2));
    await screen.findByRole('button', { name: 'Stop generating' });
    fireEvent.click(screen.getByRole('button', { name: 'Stop generating' }));

    expect(await screen.findByText('Connection lost.')).toBeInTheDocument();
    // The pending Refresh slot and its rollback data are still intact after
    // the read rejection; no committed success was dropped or rolled back.
    expect(screen.queryByText('Old reply.')).toBeNull();
    expect(document.querySelector('[data-slot="aui_assistant-message-pending"]')).not.toBeNull();
    expect(screen.queryByText('New reply.')).toBeNull();
    expect(screen.queryByText('Refreshing the reply...')).toBeNull();
    expect(document.querySelector('[data-slot="aui_reply-refresh-pending"]')).toBeNull();
    expect(screen.getByText('Pending replacement.')).toBeInTheDocument();
    expect(useChatStore.getState().durableRunId).toBe(REPLACING);
    expect(threadReads).toBe(2);

    fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
    await waitFor(() => expect(document.querySelector('[data-slot="aui_assistant-message-pending"]')).toBeNull());
    expect(await screen.findByText('New reply.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('Old reply.')).toBeNull());
    await waitFor(() => expect(document.querySelector('.aui-branch-picker-root')).toBeNull());
    expect(screen.queryByText('Connection lost.')).toBeNull();
    expect(screen.queryByText('Pending replacement.')).toBeNull();
    expect(screen.queryByText('Refreshing the reply...')).toBeNull();
    expect(document.querySelector('[data-slot="aui_reply-refresh-pending"]')).toBeNull();
    expect(threadReads).toBe(3);
    expect(useChatStore.getState().durableRunId).toBe(REPLACING);
  });

  it('ordinary already_terminal success read rejection keeps the run and Reconnect retries the canonical import', async () => {
    let activated = false;
    let rejectRead = false;
    const context = await renderOpenOrdinaryRun(
      () => {
        activated = true;
        rejectRead = true;
        return json(cancelBody(RUN, 'succeeded', 'already_terminal'));
      },
      () => {
        if (rejectRead) {
          rejectRead = false;
          throw new TypeError('Failed to fetch');
        }
        return activated
          ? [{ run_id: RUN, message: { id: `history:${RUN}:1`, role: 'assistant', content: 'Final canonical reply.' } }]
          : [];
      },
    );
    fireEvent.click(screen.getByRole('button', { name: 'Stop generating' }));
    expect(await screen.findByText('Connection lost.')).toBeInTheDocument();
    expect(screen.getByText('Partial answer.')).toBeInTheDocument();
    expect(screen.queryByText('Final canonical reply.')).toBeNull();
    expect(screen.queryByText('Stopping…')).toBeNull();
    expect(useChatStore.getState().durableRunId).toBe(RUN);

    fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
    expect(await screen.findByText('Final canonical reply.')).toBeInTheDocument();
    expect(screen.queryByText('Partial answer.')).toBeNull();
    await waitFor(() => expect(document.querySelector('.aui-branch-picker-root')).toBeNull());
    expect(screen.queryByText('Connection lost.')).toBeNull();
    expect(screen.queryByText('The reply failed.')).toBeNull();
    expect(useChatStore.getState().durableRunId).toBe(RUN);
    expect(context.cancels).toHaveLength(1);
  });
});
