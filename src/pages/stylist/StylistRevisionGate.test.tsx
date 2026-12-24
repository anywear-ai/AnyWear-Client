// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { fetchAuthSession, signOut } from 'aws-amplify/auth';

vi.mock('aws-amplify/auth', () => ({ fetchAuthSession: vi.fn(), signOut: vi.fn() }));

import StylistConversationHarness from './stylistConversationTestHarness';
import { armStylistRevisionGate, lastStylistRuntime } from './stylistRuntimeTestHook';
import { useChatStore } from '../../store/chatStore';
import { useAuthStore } from '../../store/authStore';

// #528 revision-adoption gate (the regression exposed by the #529 Beta gate):
// after a terminal the canonical GET that adopts the new transcript_revision
// is still in flight, so a new admission must not start with the previous
// revision (`409 revision_conflict`, the send is dropped). Each case holds the
// post-terminal canonical history read, proves no Send can POST while it is
// outstanding, resolves the read with the new revision, and proves the next
// POST carries it.

const THREAD = '11111111-1111-4111-8111-111111111111';
const RUN1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const EDIT_RUN = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const PRIOR_RUN = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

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

function deferredResponse(): { promise: Promise<Response>; resolve: (response: Response) => void } {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((settle) => { resolve = settle; });
  return { promise, resolve };
}

const CAPABILITIES = {
  image_input: { available: false },
  image_output: { max_images_per_message: 4 },
};

function historyPage(revision: string, messages: readonly unknown[]) {
  return {
    thread_id: THREAD,
    transcript_revision: revision,
    operations: { send: true, edit: true, retry: true },
    messages,
    next_cursor: null,
  };
}

function userEntry(runId: string, text: string) {
  return {
    run_id: runId,
    message: { id: `user:${runId}:0`, role: 'user', content: text },
    occurrence_id: `user:${runId}:0`,
  };
}

function assistantEntry(runId: string, text: string) {
  return {
    run_id: runId,
    message: { id: `history:${runId}:1`, role: 'assistant', content: text },
  };
}

function imageUserEntry(runId: string, text: string, imageId: string) {
  return {
    run_id: runId,
    message: {
      id: `user:${runId}:0`,
      role: 'user',
      content: [
        { type: 'text', text },
        {
          type: 'image',
          source: { type: 'url', value: `anywear-image:${imageId}`, mimeType: 'image/jpeg' },
          metadata: { anywear: { imageId } },
        },
      ],
    },
    occurrence_id: `user:${runId}:0`,
  };
}

/** An open SSE response the test can extend, for a live run stopped mid-stream. */
function openSse(events: readonly Record<string, unknown>[]): {
  readonly response: Response;
  enqueue: (payload: Record<string, unknown>) => void;
  close: () => void;
  fail: (error: unknown) => void;
} {
  let controllerRef: ReadableStreamDefaultController<Uint8Array> | null = null;
  const response = new Response(new ReadableStream({
    start(controller) {
      controllerRef = controller;
      for (const payload of events) controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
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

function runStatus(runId: string, status: string, terminal: boolean, lastSeq: number): Response {
  return json({
    replacement: { version: 1, kind: 'ordinary', target: null },
    run_id: runId,
    status,
    terminal,
    last_seq: lastSeq,
    events: [],
  });
}

function successEvents(runId: string, text: string, start = 1): Record<string, unknown>[] {
  return [
    event(start, { type: 'RUN_STARTED', threadId: THREAD, runId: `${runId}#1` }),
    event(start + 1, { type: 'TEXT_MESSAGE_START', messageId: 'm-reply', role: 'assistant' }),
    event(start + 2, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm-reply', delta: text }),
    event(start + 3, { type: 'TEXT_MESSAGE_END', messageId: 'm-reply' }),
    event(start + 4, { type: 'RUN_FINISHED', threadId: THREAD, runId: `${runId}#1`, outcome: { type: 'success' } }),
  ];
}

function seed(): void {
  useChatStore.setState({ thinkingVisible: true, threadId: THREAD, durableRunId: null, turnId: null });
}

async function sendTurn(text: string): Promise<void> {
  const composer = await screen.findByRole('textbox', { name: 'Message input' });
  fireEvent.change(composer, { target: { value: text } });
  fireEvent.keyDown(composer, { key: 'Enter' });
}

/** The official composer's Send control must be disabled while the gate holds. */
async function expectSendBlockedDuring(
  state: { readonly posts: readonly unknown[] },
  expectedPosts: number,
): Promise<void> {
  await waitFor(() => expect(screen.getByRole('button', { name: 'Send message' })).toBeDisabled());
  const composer = screen.getByRole('textbox', { name: 'Message input' });
  fireEvent.change(composer, { target: { value: 'Attempted while the revision is unadopted' } });
  fireEvent.keyDown(composer, { key: 'Enter' });
  await new Promise((resolve) => setTimeout(resolve, 40));
  expect(state.posts).toHaveLength(expectedPosts);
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

describe('StylistPage — terminal revision-adoption gate (#528)', () => {
  it('blocks Send after a terminal success until the canonical read adopts transcript_revision 2', async () => {
    seed();
    let revision = '0';
    let terminal = false;
    const posts: Array<Record<string, any>> = [];
    let historyReads = 0;
    const held = deferredResponse();
    const events = successEvents(RUN1, 'First reply.');
    const canonical = [userEntry(RUN1, 'First question'), assistantEntry(RUN1, 'First reply.')];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') {
        if (url.endsWith('/images/urls')) return json({ items: [] });
        if (!url.endsWith('/chat')) throw new Error(`unexpected POST ${url}`);
        const body = JSON.parse(String(init.body)) as Record<string, any>;
        posts.push(body);
        if (posts.length === 1) {
          // The admission commits 0 -> 1 and the visible root step commits
          // 1 -> 2 in the terminal transaction, before RUN_FINISHED is read.
          revision = '2';
          terminal = true;
          return sse(events);
        }
        return json({ error: 'revision_conflict', transcript_revision: revision }, 409);
      }
      if (url.endsWith('/chat/capabilities')) return json(CAPABILITIES);
      if (url.includes('/chat/threads/')) {
        historyReads += 1;
        if (historyReads === 1) return json(historyPage(revision, []));
        if (historyReads === 2) return held.promise;
        return json(historyPage(revision, canonical));
      }
      if (url.includes('/chat/runs/')) {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) return sse(events);
        return runStatus(RUN1, terminal ? 'succeeded' : 'running', terminal, 5);
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected GET ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<StylistConversationHarness />);
    await screen.findByRole('textbox', { name: 'Message input' });

    await sendTurn('First question');
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]!.forwardedProps.runConfig.anywear.expectedRevision).toBe('0');

    // RUN_FINISHED committed revision 2; the settle's canonical read is held.
    await waitFor(() => expect(historyReads).toBe(2));
    await waitFor(() => expect(screen.getByText('First reply.')).toBeInTheDocument());
    // The pending revision also blocks the Edit/Retry admission guards.
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();

    await expectSendBlockedDuring({ posts }, 1);

    held.resolve(json(historyPage('2', canonical)));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send message' })).toBeEnabled());
    expect(await screen.findByRole('button', { name: 'Retry' })).toBeInTheDocument();
    await sendTurn('Second question');
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[1]!.forwardedProps.runConfig.anywear.expectedRevision).toBe('2');
  });

  it('blocks Send after a terminal RUN_ERROR until the canonical read adopts the admitted revision', async () => {
    seed();
    let revision = '0';
    let terminal = false;
    const posts: Array<Record<string, any>> = [];
    let historyReads = 0;
    const held = deferredResponse();
    const events = [
      event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN1}#1` }),
      event(2, { type: 'TEXT_MESSAGE_START', messageId: 'm-failed', role: 'assistant' }),
      event(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm-failed', delta: 'Partial answer.' }),
      event(4, { type: 'RUN_ERROR', message: 'The stylist failed.', code: 'model_error' }),
    ];
    const canonical = [userEntry(RUN1, 'First question')];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') {
        if (url.endsWith('/images/urls')) return json({ items: [] });
        if (!url.endsWith('/chat')) throw new Error(`unexpected POST ${url}`);
        posts.push(JSON.parse(String(init.body)) as Record<string, any>);
        if (posts.length === 1) {
          // A failed turn still committed its admitted user occurrence: 0 -> 1.
          revision = '1';
          terminal = true;
          return sse(events);
        }
        return json({ error: 'revision_conflict', transcript_revision: revision }, 409);
      }
      if (url.endsWith('/chat/capabilities')) return json(CAPABILITIES);
      if (url.includes('/chat/threads/')) {
        historyReads += 1;
        if (historyReads === 1) return json(historyPage(revision, []));
        if (historyReads === 2) return held.promise;
        return json(historyPage(revision, canonical));
      }
      if (url.includes('/chat/runs/')) {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) return sse(events);
        return runStatus(RUN1, terminal ? 'failed' : 'running', terminal, 4);
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected GET ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<StylistConversationHarness />);
    await screen.findByRole('textbox', { name: 'Message input' });

    await sendTurn('First question');
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]!.forwardedProps.runConfig.anywear.expectedRevision).toBe('0');

    await waitFor(() => expect(historyReads).toBe(2));
    await waitFor(() => expect(screen.getByText('The reply failed.')).toBeInTheDocument());
    await expectSendBlockedDuring({ posts }, 1);

    held.resolve(json(historyPage('1', canonical)));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send message' })).toBeEnabled());
    await sendTurn('Second question');
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[1]!.forwardedProps.runConfig.anywear.expectedRevision).toBe('1');
  });

  it('blocks Send after a confirmed cancellation until the canonical reload adopts the admitted revision', async () => {
    seed();
    let revision = '0';
    const posts: Array<Record<string, any>> = [];
    let historyReads = 0;
    let cancelRequests = 0;
    const held = deferredResponse();
    let streamController: ReadableStreamDefaultController<Uint8Array> | null = null;
    const canonical = [userEntry(RUN1, 'First question')];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const cancelMatch = /\/chat\/runs\/([^/]+)\/cancel$/.exec(url);
      if (init?.method === 'POST' && cancelMatch !== null) {
        cancelRequests += 1;
        // The cancellation commits and the same run's open stream terminates
        // with the cancelled RUN_FINISHED outcome.
        streamController?.enqueue(encoder.encode(`data: ${JSON.stringify(event(9, {
          type: 'TEXT_MESSAGE_END', messageId: 'm-pending',
        }))}\n\n`));
        streamController?.enqueue(encoder.encode(`data: ${JSON.stringify(event(10, {
          type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN1}#1`,
          outcome: { type: 'cancelled' },
        }))}\n\n`));
        streamController?.close();
        return json({
          run_id: RUN1,
          status: 'cancelled',
          terminal: true,
          outcome: 'cancelled',
          stop_reason: 'client_cancel',
          error_code: null,
          last_seq: 10,
        });
      }
      if (init?.method === 'POST') {
        if (url.endsWith('/images/urls')) return json({ items: [] });
        if (!url.endsWith('/chat')) throw new Error(`unexpected POST ${url}`);
        posts.push(JSON.parse(String(init.body)) as Record<string, any>);
        revision = '1';
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            streamController = controller;
            for (const payload of [
              event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN1}#1` }),
              event(2, { type: 'TEXT_MESSAGE_START', messageId: 'm-pending', role: 'assistant' }),
              event(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm-pending', delta: 'Still writing…' }),
            ]) controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
          },
        });
        return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
      }
      if (url.endsWith('/chat/capabilities')) return json(CAPABILITIES);
      if (url.includes('/chat/threads/')) {
        historyReads += 1;
        if (historyReads === 1) return json(historyPage('0', []));
        if (historyReads === 2) return held.promise;
        return json(historyPage(revision, canonical));
      }
      if (url.includes('/chat/runs/')) {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) return sse([]);
        return runStatus(RUN1, cancelRequests > 0 ? 'cancelled' : 'running', cancelRequests > 0, 10);
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected GET ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<StylistConversationHarness />);
    await screen.findByRole('textbox', { name: 'Message input' });

    await sendTurn('First question');
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]!.forwardedProps.runConfig.anywear.expectedRevision).toBe('0');
    await screen.findByText('Still writing…');

    fireEvent.click(await screen.findByRole('button', { name: 'Stop generating' }));
    await waitFor(() => expect(cancelRequests).toBe(1));
    await waitFor(() => expect(historyReads).toBe(2));

    await expectSendBlockedDuring({ posts }, 1);

    held.resolve(json(historyPage('1', canonical)));
    await waitFor(() => expect(
      (screen.getByRole('textbox', { name: 'Message input' }) as HTMLTextAreaElement).value,
    ).toBe(''));
    await sendTurn('Second question');
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[1]!.forwardedProps.runConfig.anywear.expectedRevision).toBe('1');
  });

  it('ignores the abort RUN_ERROR the cancelled /chat stream synthesizes so the canonical reload releases the gate', async () => {
    seed();
    let revision = '0';
    const posts: Array<Record<string, any>> = [];
    let historyReads = 0;
    let cancelRequests = 0;
    let abortedStreams = 0;
    const held = deferredResponse();
    const canonical = [userEntry(RUN1, 'First question')];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const cancelMatch = /\/chat\/runs\/([^/]+)\/cancel$/.exec(url);
      if (init?.method === 'POST' && cancelMatch !== null) {
        cancelRequests += 1;
        return json({
          run_id: RUN1,
          status: 'cancelled',
          terminal: true,
          outcome: 'cancelled',
          stop_reason: 'client_cancel',
          error_code: null,
          last_seq: 10,
        });
      }
      if (init?.method === 'POST') {
        if (url.endsWith('/images/urls')) return json({ items: [] });
        if (!url.endsWith('/chat')) throw new Error(`unexpected POST ${url}`);
        posts.push(JSON.parse(String(init.body)) as Record<string, any>);
        revision = '1';
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            for (const payload of [
              event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN1}#1` }),
              event(2, { type: 'TEXT_MESSAGE_START', messageId: 'm-pending', role: 'assistant' }),
              event(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm-pending', delta: 'Still writing…' }),
            ]) controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
            // composer.cancel() aborts the in-flight POST /chat fetch. The
            // pinned @ag-ui/client turns the local AbortError into a synthetic
            // RUN_ERROR ({ code: 'abort' }), never a journal or wire event.
            init.signal?.addEventListener('abort', () => {
              abortedStreams += 1;
              try {
                controller.error(new DOMException('The operation was aborted.', 'AbortError'));
              } catch {
                // The stream already ended.
              }
            }, { once: true });
          },
        });
        return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
      }
      if (url.endsWith('/chat/capabilities')) return json(CAPABILITIES);
      if (url.includes('/chat/threads/')) {
        historyReads += 1;
        if (historyReads === 1) return json(historyPage('0', []));
        if (historyReads === 2) return held.promise;
        return json(historyPage(revision, canonical));
      }
      if (url.includes('/chat/runs/')) {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) return sse([]);
        return runStatus(RUN1, cancelRequests > 0 ? 'cancelled' : 'running', cancelRequests > 0, 10);
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected GET ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<StylistConversationHarness />);
    await screen.findByRole('textbox', { name: 'Message input' });

    await sendTurn('First question');
    await waitFor(() => expect(posts).toHaveLength(1));
    await screen.findByText('Still writing…');

    fireEvent.click(await screen.findByRole('button', { name: 'Stop generating' }));
    await waitFor(() => expect(cancelRequests).toBe(1));
    await waitFor(() => expect(historyReads).toBe(2));
    await waitFor(() => expect(abortedStreams).toBe(1));

    await expectSendBlockedDuring({ posts }, 1);

    held.resolve(json(historyPage('1', canonical)));
    await waitFor(() => expect(
      (screen.getByRole('textbox', { name: 'Message input' }) as HTMLTextAreaElement).value,
    ).toBe(''));
    expect(screen.queryByText('The reply failed.')).toBeNull();
    // The follow-up draft the blocked attempt left in the composer can be sent.
    await sendTurn('Second question');
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[1]!.forwardedProps.runConfig.anywear.expectedRevision).toBe('1');
  });

  it('blocks Send after an Edit admission until the canonical read adopts the edited revision', async () => {
    seed();
    const prior = [userEntry(PRIOR_RUN, 'Original question'), assistantEntry(PRIOR_RUN, 'Original reply.')];
    const edited = [userEntry(EDIT_RUN, 'Edited question'), assistantEntry(EDIT_RUN, 'Edited reply.')];
    const posts: Array<Record<string, any>> = [];
    let historyReads = 0;
    const held: Array<ReturnType<typeof deferredResponse>> = [];
    const events = successEvents(EDIT_RUN, 'Edited reply.');
    let releaseRest: (() => void) | null = null;
    const restGate = new Promise<void>((resolve) => { releaseRest = resolve; });
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') {
        if (url.endsWith('/images/urls')) return json({ items: [] });
        if (!url.endsWith('/chat')) throw new Error(`unexpected POST ${url}`);
        posts.push(JSON.parse(String(init.body)) as Record<string, any>);
        // The destructive cut commits at admission (3 -> 4) and the terminal
        // (4 -> 5): the server's current revision is 5 before RUN_FINISHED.
        const stream = new ReadableStream<Uint8Array>({
          async start(controller) {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(events[0])}\n\n`));
            await restGate;
            for (const payload of events.slice(1)) {
              controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
            }
            controller.close();
          },
        });
        return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
      }
      if (url.endsWith('/chat/capabilities')) return json(CAPABILITIES);
      if (url.includes('/chat/threads/')) {
        historyReads += 1;
        if (historyReads === 1) return json(historyPage('3', prior));
        const pending = deferredResponse();
        held.push(pending);
        return pending.promise;
      }
      if (url.includes('/chat/runs/')) {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) return sse(events);
        return runStatus(EDIT_RUN, 'succeeded', true, 5);
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected GET ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<StylistConversationHarness />);
    await waitFor(() => expect(screen.getByText('Original question')).toBeInTheDocument());

    const userRoot = screen.getByText('Original question').closest('[data-slot="aui_user-message-root"]');
    expect(userRoot).not.toBeNull();
    fireEvent.mouseEnter(userRoot!);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    const input = await screen.findByRole('textbox', { name: 'Edit message' }) as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: 'Edited question' } });
    fireEvent.click(screen.getByRole('button', { name: 'Update' }));
    await screen.findByText('Replace this message?');
    fireEvent.click(screen.getByRole('button', { name: 'Replace message' }));

    await waitFor(() => expect(posts).toHaveLength(1));
    const anywear = posts[0]!.forwardedProps.runConfig.anywear as Record<string, unknown>;
    expect(anywear.editTarget).toEqual({ version: 1, targetUserId: `user:${PRIOR_RUN}:0` });
    expect(anywear.expectedRevision).toBe('3');

    // The admission read (started at RUN_STARTED, before the terminal was
    // observed) is held. Only then does the stream deliver the terminal.
    await waitFor(() => expect(historyReads).toBe(2));
    releaseRest!();
    await waitFor(() => expect(historyReads).toBe(3));
    await expectSendBlockedDuring({ posts }, 1);

    // The older admission read adopts the admission-only revision 4. Its
    // token is older than the terminal's gate, so it cannot release it: Send
    // stays blocked (a send with 4 would be refused now that the server is 5).
    held[0]!.resolve(json(historyPage('4', edited)));
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(screen.getByRole('button', { name: 'Send message' })).toBeDisabled();
    expect(posts).toHaveLength(1);

    // The read started after the terminal adopts revision 5 and releases it.
    held[1]!.resolve(json(historyPage('5', edited)));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send message' })).toBeEnabled());
    await screen.findByText('Edited reply.');
    await sendTurn('Follow-up question');
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[1]!.forwardedProps.runConfig.anywear.expectedRevision).toBe('5');
  });

  it('blocks Send across a successful Retry until its canonical activation read adopts the new revision', async () => {
    seed();
    const prior = [
      userEntry(PRIOR_RUN, 'First question'),
      assistantEntry(PRIOR_RUN, 'First reply.'),
      userEntry(RUN1, 'Second question'),
      assistantEntry(RUN1, 'Second reply.'),
    ];
    const after = [
      userEntry(PRIOR_RUN, 'First question'),
      assistantEntry(PRIOR_RUN, 'First reply.'),
      userEntry(RUN1, 'Second question'),
      assistantEntry(EDIT_RUN, 'Retried reply.'),
    ];
    const posts: Array<Record<string, any>> = [];
    let historyReads = 0;
    let accepted = false;
    const held = deferredResponse();
    const events = successEvents(EDIT_RUN, 'Retried reply.');
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') {
        if (url.endsWith('/images/urls')) return json({ items: [] });
        if (!url.endsWith('/chat')) throw new Error(`unexpected POST ${url}`);
        posts.push(JSON.parse(String(init.body)) as Record<string, any>);
        accepted = true;
        return sse(events);
      }
      if (url.endsWith('/chat/capabilities')) return json(CAPABILITIES);
      if (url.includes('/chat/threads/')) {
        historyReads += 1;
        if (historyReads === 1) return json(historyPage('5', prior));
        if (historyReads === 2) return held.promise;
        return json(historyPage(accepted ? '6' : '5', accepted ? after : prior));
      }
      if (url.includes('/chat/runs/')) {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) return sse(events);
        return runStatus(EDIT_RUN, 'succeeded', true, 5);
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected GET ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<StylistConversationHarness />);
    await waitFor(() => expect(screen.getByText('Second reply.')).toBeInTheDocument());

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]!.forwardedProps.runConfig.anywear.retryTarget)
      .toEqual({ version: 1, targetAssistantId: `history:${RUN1}:1` });
    expect(posts[0]!.forwardedProps.runConfig.anywear.expectedRevision).toBe('5');

    // The activation settles through applyRead: its canonical history read is
    // held, and the pending Retry keeps the new admission blocked.
    await waitFor(() => expect(historyReads).toBe(2));
    await expectSendBlockedDuring({ posts }, 1);

    held.resolve(json(historyPage('6', after)));
    await waitFor(() => expect(screen.getByText('Retried reply.')).toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send message' })).toBeEnabled());
    await sendTurn('Follow-up question');
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[1]!.forwardedProps.runConfig.anywear.expectedRevision).toBe('6');
  });

  it('holds Send after a Reconnect replay reaches a terminal until the canonical read adopts the new revision', async () => {
    seed();
    let completed = false;
    const posts: Array<Record<string, any>> = [];
    let historyReads = 0;
    const held = deferredResponse();
    const userOccurrence = userEntry(RUN1, 'Warm prompt');
    const canonical = [userEntry(RUN1, 'Warm prompt'), assistantEntry(RUN1, 'Reply 1.')];
    const prefix = [
      event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN1}#1` }),
      event(2, { type: 'TEXT_MESSAGE_START', messageId: 'm-warm', role: 'assistant' }),
      event(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm-warm', delta: 'Reply ' }),
    ];
    const full = [
      ...prefix,
      event(20, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm-warm', delta: '1.' }),
      event(21, { type: 'TEXT_MESSAGE_END', messageId: 'm-warm' }),
      event(22, { type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN1}#1`, outcome: { type: 'success' } }),
    ];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') {
        if (url.endsWith('/images/urls')) return json({ items: [] });
        if (!url.endsWith('/chat')) throw new Error(`unexpected POST ${url}`);
        posts.push(JSON.parse(String(init.body)) as Record<string, any>);
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            for (const payload of prefix) controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
            setTimeout(() => controller.error(new TypeError('network connection dropped')), 20);
          },
        });
        return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
      }
      if (url.endsWith('/chat/capabilities')) return json(CAPABILITIES);
      if (url.includes('/chat/threads/')) {
        historyReads += 1;
        if (historyReads === 1) return json(historyPage('0', []));
        if (historyReads === 2) return json(historyPage('1', [userOccurrence]));
        if (historyReads === 3) return held.promise;
        return json(historyPage(completed ? '2' : '1', completed ? canonical : [userOccurrence]));
      }
      if (url.includes('/chat/runs/')) {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) {
          return sse(completed ? full : prefix);
        }
        return runStatus(RUN1, completed ? 'succeeded' : 'running', completed, completed ? 22 : 3);
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected GET ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<StylistConversationHarness />);
    await screen.findByRole('textbox', { name: 'Message input' });

    await sendTurn('Warm prompt');
    await waitFor(() => expect(posts).toHaveLength(1));
    // The stream drops mid-reply; resync re-reads and the runtime raises a
    // Reconnect action with the pending reply display still on screen.
    const reconnect = await screen.findByRole('button', { name: 'Reconnect' });
    await waitFor(() => expect(historyReads).toBe(2));
    completed = true;
    fireEvent.click(reconnect);

    // The replay reaches RUN_FINISHED without a live event handler: the
    // terminal reconciliation read is held and Send stays blocked.
    await waitFor(() => expect(historyReads).toBe(3));
    await expectSendBlockedDuring({ posts }, 1);

    held.resolve(json(historyPage('2', canonical)));
    await waitFor(() => expect(screen.getByText('Reply 1.')).toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send message' })).toBeEnabled());
    await sendTurn('Second prompt');
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[1]!.forwardedProps.runConfig.anywear.expectedRevision).toBe('2');
  });

  it('clears the gate when the post-terminal canonical read fails so the surface is not wedged', async () => {
    seed();
    let revision = '0';
    let terminal = false;
    const posts: Array<Record<string, any>> = [];
    let historyReads = 0;
    const events = successEvents(RUN1, 'First reply.');
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') {
        if (url.endsWith('/images/urls')) return json({ items: [] });
        if (!url.endsWith('/chat')) throw new Error(`unexpected POST ${url}`);
        posts.push(JSON.parse(String(init.body)) as Record<string, any>);
        revision = '2';
        terminal = true;
        return sse(events);
      }
      if (url.endsWith('/chat/capabilities')) return json(CAPABILITIES);
      if (url.includes('/chat/threads/')) {
        historyReads += 1;
        if (historyReads === 1) return json(historyPage(revision, []));
        if (historyReads === 2) throw new TypeError('network connection dropped');
        return json(historyPage(revision, []));
      }
      if (url.includes('/chat/runs/')) {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) return sse(events);
        return runStatus(RUN1, terminal ? 'succeeded' : 'running', terminal, 5);
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected GET ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<StylistConversationHarness />);
    await screen.findByRole('textbox', { name: 'Message input' });

    await sendTurn('First question');
    await waitFor(() => expect(posts).toHaveLength(1));
    await waitFor(() => expect(historyReads).toBe(2));

    // The failed adoption read released the gate with the disconnected banner
    // and its Reconnect action in charge of the retry.
    expect(await screen.findByRole('button', { name: 'Reconnect' })).toBeInTheDocument();
    fireEvent.change(screen.getByRole('textbox', { name: 'Message input' }), { target: { value: 'Try again' } });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send message' })).toBeEnabled());
    expect(posts).toHaveLength(1);
  });

  it('stale reload after a terminal run_retired adopts the server revision and only then releases Send', async () => {
    seed();
    const posts: Array<Record<string, any>> = [];
    let historyReads = 0;
    const held = deferredResponse();
    const events = successEvents(RUN1, 'First reply.');
    const canonical = [userEntry(RUN1, 'First question'), assistantEntry(RUN1, 'First reply.')];
    let runStateReads = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') {
        if (url.endsWith('/images/urls')) return json({ items: [] });
        if (!url.endsWith('/chat')) throw new Error(`unexpected POST ${url}`);
        posts.push(JSON.parse(String(init.body)) as Record<string, any>);
        return sse(events);
      }
      if (url.endsWith('/chat/capabilities')) return json(CAPABILITIES);
      if (url.includes('/chat/threads/')) {
        historyReads += 1;
        if (historyReads === 1) return json(historyPage('0', []));
        if (historyReads === 2) return held.promise;
        return json(historyPage('4', canonical));
      }
      if (url.includes('/chat/runs/')) {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) return sse(events);
        runStateReads += 1;
        // The post-terminal run read reports that the run was retired by a
        // newer canonical cut; the stale response names revision 4.
        return json({ error: 'run_retired', transcript_revision: '4' }, 410);
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected GET ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<StylistConversationHarness />);
    await screen.findByRole('textbox', { name: 'Message input' });

    await sendTurn('First question');
    await waitFor(() => expect(posts).toHaveLength(1));

    // The settle's cold rebuild saw 410 run_retired, the stale handler adopted
    // revision 4 and reloads canonical history; that reload is still held.
    await waitFor(() => expect(historyReads).toBe(2));
    expect(runStateReads).toBeGreaterThanOrEqual(1);
    await expectSendBlockedDuring({ posts }, 1);

    held.resolve(json(historyPage('4', canonical)));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send message' })).toBeEnabled());
    await sendTurn('Second question');
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[1]!.forwardedProps.runConfig.anywear.expectedRevision).toBe('4');
  });

  it('discards the gate on unmount so a later mount starts clean and adopts the current revision', async () => {
    seed();
    let revision = '0';
    let terminal = false;
    const posts: Array<Record<string, any>> = [];
    let historyReads = 0;
    const held = deferredResponse();
    const events = successEvents(RUN1, 'First reply.');
    const canonical = [userEntry(RUN1, 'First question'), assistantEntry(RUN1, 'First reply.')];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') {
        if (url.endsWith('/images/urls')) return json({ items: [] });
        if (!url.endsWith('/chat')) throw new Error(`unexpected POST ${url}`);
        posts.push(JSON.parse(String(init.body)) as Record<string, any>);
        revision = '2';
        terminal = true;
        return sse(events);
      }
      if (url.endsWith('/chat/capabilities')) return json(CAPABILITIES);
      if (url.includes('/chat/threads/')) {
        historyReads += 1;
        if (historyReads === 1) return json(historyPage('0', []));
        if (historyReads === 2) return held.promise;
        return json(historyPage(revision, canonical));
      }
      if (url.includes('/chat/runs/')) {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) return sse(events);
        return runStatus(RUN1, terminal ? 'succeeded' : 'running', terminal, 5);
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected GET ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    const view = render(<StylistConversationHarness />);
    await screen.findByRole('textbox', { name: 'Message input' });

    await sendTurn('First question');
    await waitFor(() => expect(historyReads).toBe(2));

    view.unmount();
    held.resolve(json(historyPage('2', canonical)));
    await new Promise((resolve) => setTimeout(resolve, 30));

    // A fresh mount reads the canonical history at revision 2 and can send
    // immediately; the discarded mount's gate is not inherited.
    render(<StylistConversationHarness />);
    await waitFor(() => expect(screen.getByText('First reply.')).toBeInTheDocument());
    await sendTurn('Second question');
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[1]!.forwardedProps.runConfig.anywear.expectedRevision).toBe('2');
  });

  it('blocks a resubmitted Edit and Send after a committed Edit loses its stream before RUN_STARTED', async () => {
    // No durable run pointer survived the last read: the pre-admission Edit
    // failure path has no run to rebuild, so resync must adopt the canonical
    // revision directly instead of releasing the gate without a read.
    seed();
    const prior = [userEntry(PRIOR_RUN, 'Original question'), assistantEntry(PRIOR_RUN, 'Original reply.')];
    const edited = [userEntry(EDIT_RUN, 'Edited question'), assistantEntry(EDIT_RUN, 'Edited reply.')];
    const posts: Array<Record<string, any>> = [];
    let historyReads = 0;
    let editCommitted = false;
    const held = deferredResponse();
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') {
        if (url.endsWith('/images/urls')) return json({ items: [] });
        if (!url.endsWith('/chat')) throw new Error(`unexpected POST ${url}`);
        posts.push(JSON.parse(String(init.body)) as Record<string, any>);
        if (posts.length === 1) {
          // The destructive Edit transaction committed at admission (3 -> 4)
          // but the response stream dropped before any event, so no
          // RUN_STARTED ever named the edit run.
          editCommitted = true;
          const stream = new ReadableStream<Uint8Array>({
            start(controller) {
              controller.error(new TypeError('network connection dropped'));
            },
          });
          return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
        }
        return json({ error: 'revision_conflict', transcript_revision: editCommitted ? '4' : '3' }, 409);
      }
      if (url.endsWith('/chat/capabilities')) return json(CAPABILITIES);
      if (url.includes('/chat/threads/')) {
        historyReads += 1;
        if (historyReads === 1) return json(historyPage('3', prior));
        if (historyReads === 2) return held.promise;
        return json(historyPage(editCommitted ? '4' : '3', editCommitted ? edited : prior));
      }
      if (url.includes('/chat/runs/')) {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) return sse([]);
        return runStatus(EDIT_RUN, 'succeeded', true, 1);
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected GET ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<StylistConversationHarness />);
    await waitFor(() => expect(screen.getByText('Original question')).toBeInTheDocument());

    const userRoot = screen.getByText('Original question').closest('[data-slot="aui_user-message-root"]');
    expect(userRoot).not.toBeNull();
    fireEvent.mouseEnter(userRoot!);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    const input = await screen.findByRole('textbox', { name: 'Edit message' }) as HTMLTextAreaElement;
    fireEvent.change(input, { target: { value: 'Edited question' } });
    fireEvent.click(screen.getByRole('button', { name: 'Update' }));
    await screen.findByText('Replace this message?');
    fireEvent.click(screen.getByRole('button', { name: 'Replace message' }));

    await waitFor(() => expect(posts).toHaveLength(1));
    const anywear = posts[0]!.forwardedProps.runConfig.anywear as Record<string, unknown>;
    expect(anywear.editTarget).toEqual({ version: 1, targetUserId: `user:${PRIOR_RUN}:0` });
    expect(anywear.expectedRevision).toBe('3');

    // The stream dropped before RUN_STARTED: the pre-admission branch kept the
    // Edit dialog and the gate stays armed until the canonical read adopts 4.
    expect(await screen.findByText(
      'The connection dropped while replacing the message. Reloading the latest messages…',
    )).toBeInTheDocument();

    // Resubmitting the retained Edit must not reach the server while the gate
    // holds. Without the fix the stale revision 3 is POSTed here.
    fireEvent.click(screen.getByRole('button', { name: 'Replace message' }));
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(posts).toHaveLength(1);
    expect(screen.getByText('Editing is not available right now.')).toBeInTheDocument();

    // Close the dialog: the canonical read the gate waits for is the one the
    // pre-admission path started (held), and neither Send nor Edit/Retry opens.
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByText('Replace this message?')).toBeNull());
    // Leave the official Edit composer as well, back to the thread view.
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.getByText('Original question')).toBeInTheDocument());
    await waitFor(() => expect(historyReads).toBe(2));
    await expectSendBlockedDuring({ posts }, 1);
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    const retainedRoot = screen.getByText('Original question').closest('[data-slot="aui_user-message-root"]');
    expect(retainedRoot).not.toBeNull();
    fireEvent.mouseEnter(retainedRoot!);
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(document.querySelectorAll('.aui-user-action-edit')).toHaveLength(0);

    // The fallback canonical read adopts the committed Edit revision 4.
    held.resolve(json(historyPage('4', edited)));
    await waitFor(() => expect(screen.getByText('Edited reply.')).toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send message' })).toBeEnabled());
    await sendTurn('Follow-up question');
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[1]!.forwardedProps.runConfig.anywear.expectedRevision).toBe('4');
  });

  it('holds Send through image hydration of the terminal canonical rebuild before adopting the revision', async () => {
    seed();
    let revision = '0';
    let terminal = false;
    const posts: Array<Record<string, any>> = [];
    let historyReads = 0;
    let imagesStarted = 0;
    const imagesHold = deferredResponse();
    const IMAGE_ID = 'terminal-history-image';
    const IMAGE_URL = 'https://cdn.example.test/terminal-history-image.jpg';
    const events = successEvents(RUN1, 'First reply.');
    const canonical = [
      imageUserEntry(RUN1, 'First question', IMAGE_ID),
      assistantEntry(RUN1, 'First reply.'),
    ];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') {
        if (url.endsWith('/images/urls')) {
          imagesStarted += 1;
          return imagesHold.promise;
        }
        if (!url.endsWith('/chat')) throw new Error(`unexpected POST ${url}`);
        posts.push(JSON.parse(String(init.body)) as Record<string, any>);
        if (posts.length === 1) {
          revision = '2';
          terminal = true;
          return sse(events);
        }
        return json({ error: 'revision_conflict', transcript_revision: revision }, 409);
      }
      if (url.endsWith('/chat/capabilities')) return json(CAPABILITIES);
      if (url.includes('/chat/threads/')) {
        historyReads += 1;
        if (historyReads === 1) return json(historyPage(revision, []));
        return json(historyPage(revision, canonical));
      }
      if (url.includes('/chat/runs/')) {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) return sse(events);
        return runStatus(RUN1, terminal ? 'succeeded' : 'running', terminal, 5);
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected GET ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<StylistConversationHarness />);
    await screen.findByRole('textbox', { name: 'Message input' });

    await sendTurn('First question');
    await waitFor(() => expect(posts).toHaveLength(1));
    // RUN_FINISHED armed the gate; the canonical page with the image has been
    // read, and its /images/urls hydration is now outstanding.
    await waitFor(() => expect(historyReads).toBe(2));
    await waitFor(() => expect(imagesStarted).toBe(1));
    expect(await screen.findByText('First reply.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();

    await expectSendBlockedDuring({ posts }, 1);
    expect(document.querySelectorAll('.aui-user-action-edit')).toHaveLength(0);
    expect(document.querySelector('[data-slot="aui_user-message-root"] [data-slot="image-preview"]')).toBeNull();

    imagesHold.resolve(json({
      items: [{ imageId: IMAGE_ID, status: 'ok', urls: { original: IMAGE_URL, display: IMAGE_URL } }],
    }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send message' })).toBeEnabled());
    expect(await screen.findByRole('button', { name: 'Preview image' })).toBeInTheDocument();
    const hydrated = lastStylistRuntime()!.thread.getState().messages[0] as unknown as {
      readonly attachments?: ReadonlyArray<{
        readonly content?: ReadonlyArray<{ readonly image?: string }>;
      }>;
    };
    expect(hydrated.attachments?.[0]?.content?.[0]?.image).toBe(IMAGE_URL);
    await sendTurn('Second question');
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[1]!.forwardedProps.runConfig.anywear.expectedRevision).toBe('2');
  });

  it('holds the gate across the already_terminal lost-race cold rebuild before adopting the revision', async () => {
    seed();
    const posts: Array<Record<string, any>> = [];
    let cancels = 0;
    let runTerminal = false;
    let coldRebuilds = 0;
    let releaseCold: (() => void) | null = null;
    const coldGate = new Promise<void>((resolve) => { releaseCold = resolve; });
    let releaseCancel: (() => void) | null = null;
    const cancelGate = new Promise<void>((resolve) => { releaseCancel = resolve; });
    const stream = openSse([
      event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN1}#1` }),
      event(2, { type: 'TEXT_MESSAGE_START', messageId: 'm-reply', role: 'assistant' }),
      event(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm-reply', delta: 'First reply.' }),
    ]);
    const canonical = [userEntry(RUN1, 'First question'), assistantEntry(RUN1, 'First reply.')];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST' && url.endsWith('/cancel')) {
        cancels += 1;
        await cancelGate;
        runTerminal = true;
        return json({
          run_id: RUN1,
          status: 'succeeded',
          terminal: true,
          outcome: 'already_terminal',
          stop_reason: null,
          error_code: null,
          last_seq: 99,
        });
      }
      if (init?.method === 'POST') {
        if (url.endsWith('/images/urls')) return json({ items: [] });
        if (!url.endsWith('/chat')) throw new Error(`unexpected POST ${url}`);
        posts.push(JSON.parse(String(init.body)) as Record<string, any>);
        if (posts.length === 1) return stream.response;
        return json({ error: 'revision_conflict', transcript_revision: '2' }, 409);
      }
      if (url.endsWith('/chat/capabilities')) return json(CAPABILITIES);
      if (url.includes('/chat/threads/')) {
        return json(historyPage(runTerminal ? '2' : '0', runTerminal ? canonical : []));
      }
      if (url.includes('/chat/runs/')) {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) return sse([]);
        if (runTerminal) {
          coldRebuilds += 1;
          await coldGate;
          return json({
            replacement: { version: 1, kind: 'ordinary', target: null },
            run_id: RUN1,
            status: 'succeeded',
            terminal: true,
            last_seq: 50,
            events: [],
          });
        }
        return runStatus(RUN1, 'running', false, 3);
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected GET ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<StylistConversationHarness />);
    await screen.findByRole('textbox', { name: 'Message input' });

    await sendTurn('First question');
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(await screen.findByText('First reply.')).toBeInTheDocument();

    fireEvent.click(await screen.findByRole('button', { name: 'Stop generating' }));
    await waitFor(() => expect(cancels).toBe(1));
    // The cancel lost to an already committed success: finishLostRaceSuccess
    // armed its gate and is awaiting the cold rebuild below.
    releaseCancel!();
    await waitFor(() => expect(coldRebuilds).toBe(1));
    // The runtime is no longer generating its live request: Send is back while
    // the cancel's already_terminal cold rebuild is still outstanding. Only
    // the finishLostRaceSuccess gate stands between it and a new admission.
    const rt = lastStylistRuntime()!;
    await rt.thread.composer.cancel();
    await new Promise((resolve) => setTimeout(resolve, 30));
    await screen.findByRole('button', { name: 'Send message' });
    // The cancel lost to the committed success: finishLostRaceSuccess armed the
    // newest gate and is waiting on its own cold rebuild. Nothing has been
    // adopted yet, so Send must stay blocked and make no new POST.
    await expectSendBlockedDuring({ posts }, 1);
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();

    releaseCold!();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send message' })).toBeEnabled());
    await sendTurn('Second question');
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[1]!.forwardedProps.runConfig.anywear.expectedRevision).toBe('2');
  });

  it('does not adopt a superseded terminal canonical history page after a newer gate arm', async () => {
    seed();
    let revision = '0';
    let terminal = false;
    const posts: Array<Record<string, any>> = [];
    let historyReads = 0;
    const held = deferredResponse();
    const events = successEvents(RUN1, 'First reply.');
    // The stale page also carries a prior-run reply, so an adoption would be
    // visible in the transcript (the current run's rows are re-derived from
    // the journal, not from history).
    const stalePage = [
      assistantEntry(PRIOR_RUN, 'Stale reply.'),
      userEntry(RUN1, 'First question'),
      assistantEntry(RUN1, 'First reply.'),
    ];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') {
        if (url.endsWith('/images/urls')) return json({ items: [] });
        if (!url.endsWith('/chat')) throw new Error(`unexpected POST ${url}`);
        posts.push(JSON.parse(String(init.body)) as Record<string, any>);
        if (posts.length === 1) {
          revision = '2';
          terminal = true;
          return sse(events);
        }
        return json({ error: 'revision_conflict', transcript_revision: revision }, 409);
      }
      if (url.endsWith('/chat/capabilities')) return json(CAPABILITIES);
      if (url.includes('/chat/threads/')) {
        historyReads += 1;
        if (historyReads === 1) return json(historyPage(revision, []));
        if (historyReads === 2) return held.promise;
        return json(historyPage('9', stalePage));
      }
      if (url.includes('/chat/runs/')) {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) return sse(events);
        return runStatus(RUN1, terminal ? 'succeeded' : 'running', terminal, 5);
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected GET ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<StylistConversationHarness />);
    await screen.findByRole('textbox', { name: 'Message input' });
    await sendTurn('First question');
    await waitFor(() => expect(posts).toHaveLength(1));
    await waitFor(() => expect(historyReads).toBe(2));
    expect(await screen.findByText('First reply.')).toBeInTheDocument();

    // A newer real gate transition supersedes the settle's held canonical read.
    expect(armStylistRevisionGate()).toBeGreaterThan(0);
    held.resolve(json(historyPage('9', stalePage)));
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(screen.queryByText('Stale reply.')).toBeNull();
    expect(screen.getByText('First reply.')).toBeInTheDocument();
    await expectSendBlockedDuring({ posts }, 1);
    expect(document.querySelectorAll('.aui-user-action-edit')).toHaveLength(0);
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  it('does not adopt a terminal canonical history page after unmount while the read is in flight', async () => {
    seed();
    let revision = '0';
    let terminal = false;
    const posts: Array<Record<string, any>> = [];
    let historyReads = 0;
    const held = deferredResponse();
    const events = successEvents(RUN1, 'First reply.');
    const stalePage = [
      assistantEntry(PRIOR_RUN, 'Stale reply.'),
      userEntry(RUN1, 'First question'),
      assistantEntry(RUN1, 'First reply.'),
    ];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') {
        if (url.endsWith('/images/urls')) return json({ items: [] });
        if (!url.endsWith('/chat')) throw new Error(`unexpected POST ${url}`);
        posts.push(JSON.parse(String(init.body)) as Record<string, any>);
        if (posts.length === 1) {
          revision = '2';
          terminal = true;
          return sse(events);
        }
        return json({ error: 'revision_conflict', transcript_revision: revision }, 409);
      }
      if (url.endsWith('/chat/capabilities')) return json(CAPABILITIES);
      if (url.includes('/chat/threads/')) {
        historyReads += 1;
        if (historyReads === 1) return json(historyPage(revision, []));
        if (historyReads === 2) return held.promise;
        return json(historyPage('9', stalePage));
      }
      if (url.includes('/chat/runs/')) {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) return sse(events);
        return runStatus(RUN1, terminal ? 'succeeded' : 'running', terminal, 5);
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected GET ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<StylistConversationHarness />);
    await screen.findByRole('textbox', { name: 'Message input' });
    await sendTurn('First question');
    await waitFor(() => expect(posts).toHaveLength(1));
    await waitFor(() => expect(historyReads).toBe(2));
    expect(await screen.findByText('First reply.')).toBeInTheDocument();

    // Unmount zeroes the owning token while the settle's canonical GET is held:
    // the stale page must not adopt over the live transcript.
    cleanup();
    held.resolve(json(historyPage('9', stalePage)));
    await new Promise((resolve) => setTimeout(resolve, 40));

    const text = JSON.stringify(lastStylistRuntime()!.thread.getState().messages);
    expect(text).not.toContain('Stale reply.');
    expect(text).toContain('First reply.');
    expect(posts).toHaveLength(1);
  });

  it('does not commit the terminal canonical rebuild superseded while its image hydration is held', async () => {
    seed();
    let revision = '0';
    let terminal = false;
    const posts: Array<Record<string, any>> = [];
    let historyReads = 0;
    let imagesStarted = 0;
    const imagesHold = deferredResponse();
    const IMAGE_ID = 'superseded-terminal-image';
    const IMAGE_URL = 'https://cdn.example.test/superseded-terminal-image.jpg';
    const events = successEvents(RUN1, 'First reply.');
    const canonical = [
      imageUserEntry(RUN1, 'First question', IMAGE_ID),
      assistantEntry(RUN1, 'Stale reply.'),
    ];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') {
        if (url.endsWith('/images/urls')) {
          imagesStarted += 1;
          return imagesHold.promise;
        }
        if (!url.endsWith('/chat')) throw new Error(`unexpected POST ${url}`);
        posts.push(JSON.parse(String(init.body)) as Record<string, any>);
        if (posts.length === 1) {
          revision = '2';
          terminal = true;
          return sse(events);
        }
        return json({ error: 'revision_conflict', transcript_revision: revision }, 409);
      }
      if (url.endsWith('/chat/capabilities')) return json(CAPABILITIES);
      if (url.includes('/chat/threads/')) {
        historyReads += 1;
        if (historyReads === 1) return json(historyPage(revision, []));
        return json(historyPage(revision, canonical));
      }
      if (url.includes('/chat/runs/')) {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) return sse(events);
        return runStatus(RUN1, terminal ? 'succeeded' : 'running', terminal, 5);
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected GET ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<StylistConversationHarness />);
    await screen.findByRole('textbox', { name: 'Message input' });
    await sendTurn('First question');
    await waitFor(() => expect(posts).toHaveLength(1));
    await waitFor(() => expect(historyReads).toBe(2));
    await waitFor(() => expect(imagesStarted).toBe(1));
    expect(await screen.findByText('First reply.')).toBeInTheDocument();

    // Supersede the rebuild while its image lookup is outstanding: the built
    // stale page must not be adopted or replace the thread.
    expect(armStylistRevisionGate()).toBeGreaterThan(0);
    imagesHold.resolve(json({
      items: [{ imageId: IMAGE_ID, status: 'ok', urls: { original: IMAGE_URL, display: IMAGE_URL } }],
    }));
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(screen.queryByText('Stale reply.')).toBeNull();
    expect(screen.getByText('First reply.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Preview image' })).toBeNull();
    const runtime = lastStylistRuntime()!;
    const first = runtime.thread.getState().messages[0] as unknown as {
      readonly attachments?: ReadonlyArray<unknown>;
    };
    expect(first.attachments ?? []).toHaveLength(0);
    await expectSendBlockedDuring({ posts }, 1);
  });

  it('keeps the confirmed-cancellation reload gate when a warm terminal-cancelled reconnect returns', async () => {
    seed();
    const posts: Array<Record<string, any>> = [];
    let cancels = 0;
    let warm = false;
    let reconnectPhase = false;
    let reconnectHistoryReads = 0;
    const reloadHistory = deferredResponse();
    const stream = openSse([
      event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN1}#1` }),
      event(2, { type: 'TEXT_MESSAGE_START', messageId: 'm-reply', role: 'assistant' }),
      event(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm-reply', delta: 'Partial answer.' }),
    ]);
    const canonical = [userEntry(RUN1, 'Hello stylist')];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST' && url.endsWith('/cancel')) {
        cancels += 1;
        return json({ error: 'gateway_timeout' }, 504);
      }
      if (init?.method === 'POST') {
        if (url.endsWith('/images/urls')) return json({ items: [] });
        if (!url.endsWith('/chat')) throw new Error(`unexpected POST ${url}`);
        posts.push(JSON.parse(String(init.body)) as Record<string, any>);
        return stream.response;
      }
      if (url.endsWith('/chat/capabilities')) return json(CAPABILITIES);
      if (url.includes('/chat/threads/')) {
        if (!reconnectPhase) return json(historyPage('0', []));
        reconnectHistoryReads += 1;
        // The confirmed-cancellation reload's owning read is held; a second,
        // generic reader would return immediately and steal its gate.
        if (reconnectHistoryReads === 1) return reloadHistory.promise;
        return json(historyPage('2', canonical));
      }
      if (url.includes('/chat/runs/')) {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) {
          if (!warm) return sse([]);
          return sse([
            event(10, { type: 'TEXT_MESSAGE_END', messageId: 'm-reply' }),
            event(11, { type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN1}#1`, outcome: { type: 'cancelled' } }),
          ]);
        }
        return warm
          ? runStatus(RUN1, 'cancelled', true, 11)
          : runStatus(RUN1, 'running', false, 3);
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected GET ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<StylistConversationHarness />);
    await screen.findByRole('textbox', { name: 'Message input' });

    await sendTurn('Hello stylist');
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(await screen.findByText('Partial answer.')).toBeInTheDocument();

    // Stop cannot be confirmed (504), the state stays unconfirmed and a late
    // cancel response may still arrive. Then the live stream drops.
    fireEvent.click(await screen.findByRole('button', { name: 'Stop generating' }));
    await waitFor(() => expect(cancels).toBe(1));
    expect(await screen.findByText('Can’t confirm the stop yet; the reply may still be continuing.')).toBeInTheDocument();
    stream.fail(new TypeError('network connection dropped'));
    expect(await screen.findByText('Connection lost.')).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 30));
    warm = true;
    reconnectPhase = true;
    fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));

    // The warm replay reaches terminal cancelled and calls the shared confirmed
    // cleanup; its reload owns the gate and its canonical history GET is held.
    await waitFor(() => expect(reconnectHistoryReads).toBe(1));
    await new Promise((resolve) => setTimeout(resolve, 40));
    // A finally fallback must not start a second reader against this gate.
    expect(reconnectHistoryReads).toBe(1);

    const composer = screen.getByRole('textbox', { name: 'Message input' });
    fireEvent.change(composer, { target: { value: 'Blocked while the cancellation reload is held' } });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send message' })).toBeDisabled());
    fireEvent.keyDown(composer, { key: 'Enter' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(posts).toHaveLength(1);

    reloadHistory.resolve(json(historyPage('2', canonical)));
    await waitFor(() => expect(screen.queryByText('Partial answer.')).toBeNull());
    expect(screen.getAllByText('Hello stylist')).toHaveLength(1);
    // The confirmed-cancellation cleanup restores the pre-cancel composer text
    // after its reload commits; type the follow-up again now that the gate is
    // gone and the canonical revision adopted.
    fireEvent.change(screen.getByRole('textbox', { name: 'Message input' }), {
      target: { value: 'After the cancellation reload' },
    });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send message' })).toBeEnabled());
    expect(reconnectHistoryReads).toBe(1);
    expect(useChatStore.getState().durableRunId).toBeNull();
    expect(screen.queryByText('Connection lost.')).toBeNull();
  });

  it('does not commit a Reconnect terminal rebuild superseded by a newer gate arm during its canonical read', async () => {
    seed();
    let completed = false;
    const posts: Array<Record<string, any>> = [];
    let historyReads = 0;
    const held = deferredResponse();
    const userOccurrence = userEntry(RUN1, 'Warm prompt');
    const canonical = [userEntry(RUN1, 'Warm prompt'), assistantEntry(RUN1, 'Reply 1.')];
    const prefix = [
      event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN1}#1` }),
      event(2, { type: 'TEXT_MESSAGE_START', messageId: 'm-warm', role: 'assistant' }),
      event(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm-warm', delta: 'Reply ' }),
    ];
    const full = [
      ...prefix,
      event(20, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm-warm', delta: '1.' }),
      event(21, { type: 'TEXT_MESSAGE_END', messageId: 'm-warm' }),
      event(22, { type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN1}#1`, outcome: { type: 'success' } }),
    ];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') {
        if (url.endsWith('/images/urls')) return json({ items: [] });
        if (!url.endsWith('/chat')) throw new Error(`unexpected POST ${url}`);
        posts.push(JSON.parse(String(init.body)) as Record<string, any>);
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            for (const payload of prefix) controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
            setTimeout(() => controller.error(new TypeError('network connection dropped')), 20);
          },
        });
        return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
      }
      if (url.endsWith('/chat/capabilities')) return json(CAPABILITIES);
      if (url.includes('/chat/threads/')) {
        historyReads += 1;
        if (historyReads === 1) return json(historyPage('0', []));
        if (historyReads === 2) return json(historyPage('1', [userOccurrence]));
        if (historyReads === 3) return held.promise;
        return json(historyPage(completed ? '2' : '1', completed ? canonical : [userOccurrence]));
      }
      if (url.includes('/chat/runs/')) {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) {
          return sse(completed ? full : prefix);
        }
        return runStatus(RUN1, completed ? 'succeeded' : 'running', completed, completed ? 22 : 3);
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected GET ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<StylistConversationHarness />);
    await screen.findByRole('textbox', { name: 'Message input' });

    await sendTurn('Warm prompt');
    await waitFor(() => expect(posts).toHaveLength(1));
    const reconnect = await screen.findByRole('button', { name: 'Reconnect' });
    await waitFor(() => expect(historyReads).toBe(2));
    completed = true;
    fireEvent.click(reconnect);

    // The warm replay armed the gate for its terminal success and is awaiting
    // the canonical read that adopts the new revision.
    await waitFor(() => expect(historyReads).toBe(3));
    await expectSendBlockedDuring({ posts }, 1);
    expect(screen.queryByText('Reply 1.')).toBeNull();

    // A newer gate transition supersedes the replay's token while its read is
    // held. The old read must neither adopt nor release the newer owner.
    expect(armStylistRevisionGate()).toBeGreaterThan(0);
    held.resolve(json(historyPage('2', canonical)));
    await new Promise((resolve) => setTimeout(resolve, 40));

    expect(screen.queryByText('Reply 1.')).toBeNull();
    await expectSendBlockedDuring({ posts }, 1);
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(historyReads).toBe(3);
  });

  it('does not commit a pre-terminal resync cold rebuild after a Reconnect gate cycle returned the gate to inactive (ABA)', async () => {
    seed();
    let completed = false;
    let forcedRunning = false;
    const posts: Array<Record<string, any>> = [];
    let historyReads = 0;
    const prefix = [
      event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN1}#1` }),
      event(2, { type: 'TEXT_MESSAGE_START', messageId: 'm-warm', role: 'assistant' }),
      event(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm-warm', delta: 'Reply ' }),
    ];
    const full = [
      ...prefix,
      event(20, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm-warm', delta: '1.' }),
      event(21, { type: 'TEXT_MESSAGE_END', messageId: 'm-warm' }),
      event(22, { type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN1}#1`, outcome: { type: 'success' } }),
    ];
    const userOccurrence = userEntry(RUN1, 'Warm prompt');
    const canonical = [userEntry(RUN1, 'Warm prompt'), assistantEntry(RUN1, 'Reply 1.')];
    const stream = openSse(prefix);
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') {
        if (url.endsWith('/images/urls')) return json({ items: [] });
        if (!url.endsWith('/chat')) throw new Error(`unexpected POST ${url}`);
        posts.push(JSON.parse(String(init.body)) as Record<string, any>);
        if (posts.length === 1) return stream.response;
        return json({ error: 'revision_conflict', transcript_revision: completed ? '2' : '1' }, 409);
      }
      if (url.endsWith('/chat/capabilities')) return json(CAPABILITIES);
      if (url.includes('/chat/threads/')) {
        historyReads += 1;
        if (historyReads === 1) return json(historyPage('0', []));
        return json(historyPage(completed ? '2' : '1', completed ? canonical : [userOccurrence]));
      }
      if (url.includes('/chat/runs/')) {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) {
          return sse(completed ? full : prefix);
        }
        const running = forcedRunning || !completed;
        return runStatus(RUN1, running ? 'running' : 'succeeded', !running, running ? 3 : 22);
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected GET ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<StylistConversationHarness />);
    await screen.findByRole('textbox', { name: 'Message input' });

    await sendTurn('Warm prompt');
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(await screen.findByText('Reply')).toBeInTheDocument();

    // The dropped stream starts a resync cold rebuild while the server is
    // still pre-terminal. Hold its journal read so it resolves only later.
    let staleRebuildStarted = 0;
    const staleRebuildHold = deferredResponse();
    const baseFetch = globalThis.fetch.bind(globalThis);
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const accept = new Headers(init?.headers).get('accept') ?? '';
      if (accept.includes('text/event-stream')
        && url.includes(`/chat/runs/${RUN1}/events`)
        && new URL(url).searchParams.get('after_seq') === '0') {
        staleRebuildStarted += 1;
        return staleRebuildHold.promise;
      }
      return baseFetch(input, init);
    }));
    stream.fail(new TypeError('network connection dropped'));
    const reconnect = await screen.findByRole('button', { name: 'Reconnect' });
    await waitFor(() => expect(staleRebuildStarted).toBeGreaterThan(0));

    // The server commits the terminal success; Reconnect replays the success
    // suffix, arms its own gate, adopts canonical revision 2 and releases the
    // gate back to inactive (token 0, a new generation).
    completed = true;
    fireEvent.click(reconnect);
    await waitFor(() => expect(screen.getByText('Reply 1.')).toBeInTheDocument());
    fireEvent.change(screen.getByRole('textbox', { name: 'Message input' }), {
      target: { value: 'After the reconnect commit' },
    });
    await waitFor(() => expect(screen.getByRole('button', { name: 'Send message' })).toBeEnabled());
    expect(screen.queryByRole('button', { name: 'Reconnect' })).toBeNull();

    // The old resync's held cold read finally resolves with the pre-terminal
    // snapshot. Its claim was (token 0, generation before the gate cycle); the
    // gate is inactive again, but the generation has moved on.
    forcedRunning = true;
    staleRebuildHold.resolve(sse(prefix));
    await new Promise((resolve) => setTimeout(resolve, 60));

    expect(screen.getByText('Reply 1.')).toBeInTheDocument();
    expect(screen.queryByText('Reply')).toBeNull();
    expect(screen.getByRole('button', { name: 'Send message' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: 'Reconnect' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });
});
