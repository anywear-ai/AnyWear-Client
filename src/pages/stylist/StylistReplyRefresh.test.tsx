// @vitest-environment jsdom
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
      type: 'RUN_FINISHED',
      threadId: THREAD,
      runId: `${options.runId}#1`,
      outcome: { type: 'success' },
    }),
  ]);
}

function errorStream(options: {
  readonly startSeq: number;
  readonly runId: string;
  readonly message: string;
  readonly code?: string;
}): Response {
  return sse([
    event(options.startSeq, { type: 'RUN_STARTED', threadId: THREAD, runId: `${options.runId}#1` }),
    event(options.startSeq + 1, {
      type: 'RUN_ERROR',
      message: options.message,
      ...(options.code === undefined ? {} : { code: options.code }),
    }),
  ]);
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

describe('Reply refresh probe', () => {
  it('keeps the old reply while a Refresh is pending, then reconciles canonical GET', async () => {
    useChatStore.setState({ thinkingVisible: true, threadId: THREAD, durableRunId: null, turnId: null });
    const posts: Record<string, any>[] = [];
    let activated = false;
    let resolveSecond: (() => void) | null = null;
    const secondGate = new Promise<void>((resolve) => { resolveSecond = resolve; });
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') {
        posts.push(JSON.parse(String(init.body)));
        if (posts.length === 1) {
          return replyStream({ startSeq: 1, runId: RUN, messageId: 'm1', text: 'Old reply.' });
        }
        await secondGate;
        activated = true;
        return replyStream({ startSeq: 30, runId: '33333333-3333-4333-8333-333333333333', messageId: 'm2', text: 'New reply.' });
      }
      if (url.endsWith('/chat/capabilities')) return json({ image_input: { available: false }, image_output: { max_images_per_message: 4 } });
      if (url.includes('/chat/threads/')) {
        return json({
          thread_id: THREAD,
          messages: activated
            ? [{ run_id: '33333333-3333-4333-8333-333333333333', message: { id: 'history:r:0', role: 'assistant', content: 'New reply.' } }]
            : [],
          next_cursor: null,
        });
      }
      if (url.includes('/chat/runs/')) {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) return sse([]);
        return json({ run_id: RUN, status: 'succeeded', terminal: true, last_seq: 5, events: [] });
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistPage />);
    await sendTurn('What should I wear?');
    expect(await screen.findByText('Old reply.')).toBeInTheDocument();

    const refresh = await screen.findByRole('button', { name: 'Refresh' });
    fireEvent.click(refresh);
    await waitFor(() => expect(posts.length).toBe(2));

    const body = posts[1];
    expect(body.threadId).toBe(THREAD);
    expect(body.resume).toBeUndefined();
    expect(body.forwardedProps.turnId).toBeTruthy();
    expect(body.forwardedProps.turnId).not.toBe(posts[0].forwardedProps.turnId);
    expect(body.forwardedProps.runConfig).toEqual({
      anywear: { reloadTarget: { version: 1, targetAssistantId: 'm1' } },
    });

    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(screen.queryByText('Old reply.')).toBeNull();
    expect(document.querySelector('[data-slot="aui_assistant-message-pending"]')).not.toBeNull();
    expect(screen.getByText('Updating this reply — not applied yet.')).toBeInTheDocument();
    expect(screen.queryByText('New reply.')).toBeNull();
    expect(document.querySelector('[data-slot="aui_reply-refresh-pending"]')).toBeNull();
    // Pending state is same-session only: localStorage keeps just the pointers.
    const persisted = JSON.parse(localStorage.getItem('anywear-chat') ?? '{}') as {
      state?: Record<string, unknown>;
    };
    expect(Object.keys(persisted.state ?? {}).sort()).toEqual([
      'durableRunId', 'thinkingVisible', 'threadId', 'turnId',
    ]);
    expect(JSON.stringify(persisted)).not.toContain('reloadTarget');
    expect(JSON.stringify(persisted)).not.toContain('snapshot');

    resolveSecond!();
    await waitFor(() => expect(document.querySelector('[data-slot="aui_assistant-message-pending"]')).toBeNull());
    expect(await screen.findByText('New reply.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('Old reply.')).toBeNull());
    expect(screen.queryByText('Refreshing the reply...')).toBeNull();
    expect(screen.getByText('What should I wear?')).toBeInTheDocument();
    expect(useChatStore.getState().durableRunId).toBe('33333333-3333-4333-8333-333333333333');
  });

  it('keeps a normal RUN_FINISHED success pending when canonical GET fails, then Reconnect imports canonical truth', async () => {
    const REPLACING = 'edededed-eded-4ded-8ded-edededededed';
    const posts: Record<string, any>[] = [];
    let activated = false;
    let failCanonical = false;
    let canonicalReads = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') {
        posts.push(JSON.parse(String(init.body)));
        if (posts.length === 1) return replyStream({ startSeq: 1, runId: RUN, messageId: 'm1', text: 'Old reply.' });
        activated = true;
        failCanonical = true;
        return replyStream({ startSeq: 30, runId: REPLACING, messageId: 'm2', text: 'New reply.' });
      }
      if (url.endsWith('/chat/capabilities')) return json({ image_input: { available: false }, image_output: { max_images_per_message: 4 } });
      if (url.includes('/chat/threads/')) {
        canonicalReads += 1;
        if (activated && failCanonical) return json({ error: 'unavailable' }, 503);
        return json({
          thread_id: THREAD,
          messages: activated
            ? [{
                run_id: REPLACING,
                message: { id: `history:${REPLACING}:1`, role: 'assistant', content: 'Canonical new reply.' },
              }]
            : [],
          next_cursor: null,
        });
      }
      if (url.includes('/chat/runs/')) {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) return sse([]);
        return json({
          replacement: { version: 1, kind: 'ordinary', target: null },
          run_id: REPLACING,
          status: activated ? 'succeeded' : 'running',
          terminal: activated,
          last_seq: 5,
          events: [],
        });
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected request ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistPage />);
    await sendTurn('What should I wear?');
    expect(await screen.findByText('Old reply.')).toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(posts).toHaveLength(2));

    // Normal RUN_FINISHED success, but the canonical reconcile read throws.
    // This is still committed success: the pending replacement and durable
    // pointer stay, the old snapshot must not be restored as current truth.
    expect(await screen.findByText('Connection lost.')).toBeInTheDocument();
    expect(document.querySelector('[data-slot="aui_assistant-message-pending"]')).not.toBeNull();
    expect(screen.getByText('Updating this reply — not applied yet.')).toBeInTheDocument();
    expect(screen.queryByText('Old reply.')).toBeNull();
    expect(screen.getByText('New reply.')).toBeInTheDocument();
    expect(useChatStore.getState().durableRunId).toBe(REPLACING);
    await waitFor(() => expect(canonicalReads).toBeGreaterThanOrEqual(1));

    failCanonical = false;
    fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
    await waitFor(() => expect(document.querySelector('[data-slot="aui_assistant-message-pending"]')).toBeNull());
    expect(await screen.findByText('Canonical new reply.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('Connection lost.')).toBeNull());
    expect(screen.queryByText('Old reply.')).toBeNull();
    expect(screen.queryByText('New reply.')).toBeNull();
    expect(useChatStore.getState().durableRunId).toBe(REPLACING);
  });

  it('rolls a live RUN_FINISHED success back as failed when canonical GET confirms there is no visible answer', async () => {
    const REPLACING = 'acacacac-acac-4cac-8cac-acacacacacac';
    const posts: Record<string, any>[] = [];
    let canonicalReads = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') {
        posts.push(JSON.parse(String(init.body)));
        if (posts.length === 1) return replyStream({ startSeq: 1, runId: RUN, messageId: 'm1', text: 'Old reply.' });
        return replyStream({ startSeq: 30, runId: REPLACING, messageId: 'm2', text: 'Uncommitted optimistic reply.' });
      }
      if (url.endsWith('/chat/capabilities')) return json({ image_input: { available: false }, image_output: { max_images_per_message: 4 } });
      if (url.includes('/chat/threads/')) {
        canonicalReads += 1;
        // Successful canonical read: no visible committed row for REPLACING.
        return json({ thread_id: THREAD, messages: [], next_cursor: null });
      }
      if (url.includes('/chat/runs/')) {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) return sse([]);
        return json({
          replacement: { version: 1, kind: 'ordinary', target: null },
          run_id: REPLACING,
          status: 'succeeded',
          terminal: true,
          last_seq: 5,
          events: [],
        });
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected request ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistPage />);
    await sendTurn('What should I wear?');
    expect(await screen.findByText('Old reply.')).toBeInTheDocument();
    fireEvent.click(await screen.findByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(posts).toHaveLength(2));

    // Successful negative canonical read is nonactivation, not a thrown read
    // error: roll back to the old snapshot and its durable pointer with the
    // failed outcome, and never keep pending/Reconnect forever.
    expect(await screen.findByText('The reply failed.')).toBeInTheDocument();
    await waitFor(() => expect(document.querySelector('[data-slot="aui_assistant-message-pending"]')).toBeNull());
    expect(screen.getByText('Old reply.')).toBeInTheDocument();
    expect(screen.queryByText('Uncommitted optimistic reply.')).toBeNull();
    expect(screen.queryByText('Connection lost.')).toBeNull();
    expect(useChatStore.getState().durableRunId).toBe(RUN);
    expect(canonicalReads).toBeGreaterThanOrEqual(1);
  });

  it('keeps one assistant branch and hides the picker through two successive successful Refreshes', async () => {
    useChatStore.setState({ thinkingVisible: true, threadId: THREAD, durableRunId: null, turnId: null });
    const FIRST = '12121212-1212-4121-8121-121212121212';
    const SECOND = '34343434-3434-4343-8343-343434343434';
    const posts: Record<string, any>[] = [];
    let activation = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') {
        posts.push(JSON.parse(String(init.body)));
        if (posts.length === 1) return replyStream({ startSeq: 1, runId: RUN, messageId: 'm1', text: 'Old reply.' });
        if (posts.length === 2) {
          activation = 1;
          return replyStream({ startSeq: 30, runId: FIRST, messageId: 'm2', text: 'First refreshed reply.' });
        }
        activation = 2;
        return replyStream({ startSeq: 60, runId: SECOND, messageId: 'm3', text: 'Second refreshed reply.' });
      }
      if (url.endsWith('/chat/capabilities')) return json({ image_input: { available: false }, image_output: { max_images_per_message: 4 } });
      if (url.includes('/chat/threads/')) {
        return json({
          thread_id: THREAD,
          messages: activation === 0
            ? []
            : activation === 1
              ? [{ run_id: FIRST, message: { id: 'history:first:1', role: 'assistant', content: 'First refreshed reply.' } }]
              : [{ run_id: SECOND, message: { id: 'history:second:1', role: 'assistant', content: 'Second refreshed reply.' } }],
          next_cursor: null,
        });
      }
      if (url.includes('/chat/runs/')) {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) return sse([]);
        return json({ run_id: RUN, status: 'succeeded', terminal: true, last_seq: 5, events: [] });
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistPage />);
    await sendTurn('What should I wear?');
    expect(await screen.findByText('Old reply.')).toBeInTheDocument();
    expect(document.querySelector('.aui-branch-picker-root')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(document.querySelector('[data-slot="aui_assistant-message-pending"]')).toBeNull());
    expect(await screen.findByText('First refreshed reply.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('Old reply.')).toBeNull());
    await waitFor(() => expect(document.querySelector('.aui-branch-picker-root')).toBeNull());
    expect(screen.getByText('What should I wear?')).toBeInTheDocument();
    expect(document.querySelectorAll('[data-slot="aui_assistant-message-root"]')).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(document.querySelector('[data-slot="aui_assistant-message-pending"]')).toBeNull());
    expect(await screen.findByText('Second refreshed reply.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('First refreshed reply.')).toBeNull());
    await waitFor(() => expect(document.querySelector('.aui-branch-picker-root')).toBeNull());
    expect(screen.getByText('What should I wear?')).toBeInTheDocument();
    expect(document.querySelectorAll('[data-slot="aui_assistant-message-root"]')).toHaveLength(1);
    expect(posts.slice(1).map((body) => body.forwardedProps.runConfig.anywear.reloadTarget.targetAssistantId)).toEqual([
      'm1', 'history:first:1',
    ]);
    expect(useChatStore.getState().durableRunId).toBe(SECOND);
  });

  it('preserves a genuine user-edit branch across a successful whole-reply Refresh and keeps it switchable', async () => {
    useChatStore.setState({ thinkingVisible: true, threadId: THREAD, durableRunId: null, turnId: null });
    const EDITED = 'abababab-abab-4bab-8bab-abababababab';
    const REFRESHED = 'cdcdcdcd-cdcd-4dcd-8dcd-cdcdcdcdcdcd';
    const posts: Record<string, any>[] = [];
    let activated = false;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') {
        posts.push(JSON.parse(String(init.body)));
        if (posts.length === 1) return replyStream({ startSeq: 1, runId: RUN, messageId: 'm1', text: 'Original reply.' });
        if (posts.length === 3) {
          activated = true;
          return replyStream({ startSeq: 60, runId: REFRESHED, messageId: 'm3', text: 'Refreshed reply.' });
        }
        return replyStream({ startSeq: 30, runId: EDITED, messageId: 'm2', text: 'Edited reply.' });
      }
      if (url.endsWith('/chat/capabilities')) return json({ image_input: { available: false }, image_output: { max_images_per_message: 4 } });
      if (url.includes('/chat/threads/')) {
        return json({
          thread_id: THREAD,
          messages: activated
            ? [{ run_id: REFRESHED, message: { id: `history:${REFRESHED}:1`, role: 'assistant', content: 'Refreshed reply.' } }]
            : [],
          next_cursor: null,
        });
      }
      if (url.includes('/chat/runs/')) {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) return sse([]);
        return json({ run_id: RUN, status: 'succeeded', terminal: true, last_seq: 5, events: [] });
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected request ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistPage />);
    await sendTurn('Original question');
    expect(await screen.findByText('Original reply.')).toBeInTheDocument();

    const userRoot = document.querySelector('[data-slot="aui_user-message-root"]')!;
    fireEvent.mouseEnter(userRoot);
    fireEvent.click(document.querySelector('.aui-user-action-edit')!);
    const editInput = document.querySelector('.aui-edit-composer-input') as HTMLTextAreaElement;
    fireEvent.change(editInput, { target: { value: 'Edited question' } });
    fireEvent.click(screen.getByRole('button', { name: 'Update' }));
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(await screen.findByText('Edited reply.')).toBeInTheDocument();

    // This top-level user alternative is a real branch, not a phantom reply.
    expect(document.querySelector('.aui-branch-picker-state')?.textContent).toBe('2 / 2');
    expect(document.querySelectorAll('.aui-branch-picker-root')).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(posts).toHaveLength(3));
    expect(await screen.findByText('Refreshed reply.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('Edited reply.')).toBeNull());
    // The replacement retired its old reply branch but did not wipe the real
    // user-edit branch: only that user picker remains, and it still switches.
    expect(document.querySelectorAll('.aui-branch-picker-root')).toHaveLength(1);
    expect(document.querySelector('.aui-branch-picker-state')?.textContent).toBe('2 / 2');
    expect(document.querySelectorAll('[data-slot="aui_assistant-message-root"]')).toHaveLength(1);

    const picker = document.querySelector('.aui-branch-picker-root') as HTMLElement;
    fireEvent.click(picker.querySelectorAll('button')[0]!);
    expect(await screen.findByText('Original question')).toBeInTheDocument();
    expect(await screen.findByText('Original reply.')).toBeInTheDocument();
    expect(screen.queryByText('Edited question')).toBeNull();
    expect(screen.queryByText('Refreshed reply.')).toBeNull();
    expect(document.querySelector('.aui-branch-picker-state')?.textContent).toBe('1 / 2');

    const switchedPicker = document.querySelector('.aui-branch-picker-root') as HTMLElement;
    fireEvent.click(switchedPicker.querySelectorAll('button')[1]!);
    expect(await screen.findByText('Edited question')).toBeInTheDocument();
    expect(await screen.findByText('Refreshed reply.')).toBeInTheDocument();
    expect(screen.queryByText('Original question')).toBeNull();
    expect(screen.queryByText('Original reply.')).toBeNull();
  });

  it('preserves a genuine user-edit branch through ordinary dropped-stream reconciliation and terminal reconnect', async () => {
    useChatStore.setState({ thinkingVisible: true, threadId: THREAD, durableRunId: null, turnId: null });
    const EDITED = 'edededed-eded-4ded-8ded-edededededed';
    const NEXT = 'fafafafa-fafa-4afa-8afa-fafafafafafa';
    const posts: Record<string, any>[] = [];
    let thirdStarted = false;
    let fourth: 'running' | 'succeeded' = 'running';
    const activeEntries = [
      { run_id: EDITED, message: { id: 'edited-user-history', role: 'user', content: 'Edited question' } },
      { run_id: EDITED, message: { id: `history:${EDITED}:1`, role: 'assistant', content: 'Edited reply.' } },
    ];
    const finalEntries = [
      ...activeEntries,
      { run_id: NEXT, message: { id: `history:${NEXT}:1`, role: 'assistant', content: 'Recovered third reply.' } },
    ];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') {
        posts.push(JSON.parse(String(init.body)));
        if (posts.length === 1) return replyStream({ startSeq: 1, runId: RUN, messageId: 'm1', text: 'Original reply.' });
        if (posts.length === 2) return replyStream({ startSeq: 30, runId: EDITED, messageId: 'm2', text: 'Edited reply.' });
        thirdStarted = true;
        return new Response(new ReadableStream({
          start(controller) {
            for (const payload of [
              event(100, { type: 'RUN_STARTED', threadId: THREAD, runId: `${NEXT}#1` }),
              event(101, { type: 'TEXT_MESSAGE_START', messageId: 'm3', role: 'assistant' }),
              event(102, {
                type: 'TEXT_MESSAGE_CONTENT', messageId: 'm3',
                delta: fourth === 'succeeded' ? 'Recovered third reply.' : 'Pending third reply.',
              }),
            ]) {
              controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
            }
            setTimeout(() => controller.error(new TypeError('network connection dropped')), 8);
          },
        }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
      }
      if (url.endsWith('/chat/capabilities')) return json({ image_input: { available: false }, image_output: { max_images_per_message: 4 } });
      if (url.includes('/chat/threads/')) {
        return json({
          thread_id: THREAD,
          messages: thirdStarted ? (fourth === 'succeeded' ? finalEntries : activeEntries) : [],
          next_cursor: null,
        });
      }
      if (url.includes('/chat/runs/')) {
        const accept = new Headers(init?.headers).get('accept') ?? '';
        const after = Number(new URL(url).searchParams.get('after_seq') ?? '0');
        if (accept.includes('text/event-stream')) {
          if (after === 0) {
            return sse([
              event(100, { type: 'RUN_STARTED', threadId: THREAD, runId: `${NEXT}#1` }),
              event(101, { type: 'TEXT_MESSAGE_START', messageId: 'm3', role: 'assistant' }),
              event(102, {
                type: 'TEXT_MESSAGE_CONTENT', messageId: 'm3',
                delta: fourth === 'succeeded' ? 'Recovered third reply.' : 'Pending third reply.',
              }),
              ...(fourth === 'succeeded' ? [
                event(103, { type: 'TEXT_MESSAGE_END', messageId: 'm3' }),
                event(104, { type: 'RUN_FINISHED', threadId: THREAD, runId: `${NEXT}#1`, outcome: { type: 'success' } }),
              ] : []),
            ]);
          }
          if (after === 102) {
            fourth = 'succeeded';
            return sse([
              event(103, { type: 'TEXT_MESSAGE_END', messageId: 'm3' }),
              event(104, { type: 'TEXT_MESSAGE_START', messageId: 'm4', role: 'assistant' }),
              event(105, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm4', delta: 'Recovered third reply.' }),
              event(106, { type: 'TEXT_MESSAGE_END', messageId: 'm4' }),
              event(107, { type: 'RUN_FINISHED', threadId: THREAD, runId: `${NEXT}#1`, outcome: { type: 'success' } }),
            ]);
          }
          throw new Error(`unexpected after_seq ${after}`);
        }
        return json({
          replacement: { version: 1, kind: 'ordinary', target: null },
          run_id: NEXT,
          status: fourth,
          terminal: fourth === 'succeeded',
          last_seq: fourth === 'succeeded' ? 104 : 102,
          events: [],
        });
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected request ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistPage />);
    await sendTurn('Original question');
    expect(await screen.findByText('Original reply.')).toBeInTheDocument();
    const userRoot = document.querySelector('[data-slot="aui_user-message-root"]')!;
    fireEvent.mouseEnter(userRoot);
    fireEvent.click(document.querySelector('.aui-user-action-edit')!);
    const editInput = document.querySelector('.aui-edit-composer-input') as HTMLTextAreaElement;
    fireEvent.change(editInput, { target: { value: 'Edited question' } });
    fireEvent.click(screen.getByRole('button', { name: 'Update' }));
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(await screen.findByText('Edited reply.')).toBeInTheDocument();
    expect(document.querySelector('.aui-branch-picker-state')?.textContent).toBe('2 / 2');

    await sendTurn('Third question');
    expect(await screen.findByText('Connection lost.')).toBeInTheDocument();
    // Dropped-stream resync projects the current ordinary run as one pending
    // slot without wiping the genuine earlier user-edit branch.
    expect(document.querySelector('[data-slot="aui_assistant-message-pending"]')).not.toBeNull();
    expect(screen.getByText('Pending third reply.')).toBeInTheDocument();
    expect(screen.queryByText('Edited reply.')).not.toBeNull();
    expect(document.querySelector('.aui-branch-picker-state')?.textContent).toMatch(/\/ 2$/);
    const switchToOtherBranch = (): void => {
      const picker = document.querySelector('.aui-branch-picker-root') as HTMLElement;
      const first = document.querySelector('.aui-branch-picker-state')?.textContent?.trim().startsWith('1 /') === true;
      fireEvent.click(picker.querySelectorAll('button')[first ? 1 : 0]!);
    };

    fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
    await waitFor(() => expect(document.querySelector('[data-slot="aui_assistant-message-pending"]')).toBeNull());
    expect(await screen.findByText('Recovered third reply.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('Connection lost.')).toBeNull());
    await waitFor(() => expect(document.querySelector('.aui-branch-picker-state')?.textContent).toMatch(/\/ 2$/));
    switchToOtherBranch();
    expect(await screen.findByText('Original question')).toBeInTheDocument();
    expect(await screen.findByText('Original reply.')).toBeInTheDocument();
  });

  it('preserves a genuine user-edit branch when an ordinary pending turn ends in nonactivation after reconnect', async () => {
    useChatStore.setState({ thinkingVisible: true, threadId: THREAD, durableRunId: null, turnId: null });
    const EDITED = 'edededed-eded-4ded-8ded-edededededed';
    const NEXT = 'fafafafa-fafa-4afa-8afa-fafafafafafa';
    const posts: Record<string, any>[] = [];
    let thirdStarted = false;
    let failed = false;
    const activeEntries = [
      { run_id: EDITED, message: { id: 'edited-user-history', role: 'user', content: 'Edited question' } },
      { run_id: EDITED, message: { id: `history:${EDITED}:1`, role: 'assistant', content: 'Edited reply.' } },
    ];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') {
        posts.push(JSON.parse(String(init.body)));
        if (posts.length === 1) return replyStream({ startSeq: 1, runId: RUN, messageId: 'm1', text: 'Original reply.' });
        if (posts.length === 2) return replyStream({ startSeq: 30, runId: EDITED, messageId: 'm2', text: 'Edited reply.' });
        thirdStarted = true;
        return new Response(new ReadableStream({
          start(controller) {
            for (const payload of [
              event(100, { type: 'RUN_STARTED', threadId: THREAD, runId: `${NEXT}#1` }),
              event(101, { type: 'TEXT_MESSAGE_START', messageId: 'm3', role: 'assistant' }),
              event(102, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm3', delta: 'Pending third reply.' }),
            ]) {
              controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
            }
            setTimeout(() => controller.error(new TypeError('network connection dropped')), 8);
          },
        }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
      }
      if (url.endsWith('/chat/capabilities')) return json({ image_input: { available: false }, image_output: { max_images_per_message: 4 } });
      if (url.includes('/chat/threads/')) {
        return json({ thread_id: THREAD, messages: thirdStarted ? activeEntries : [], next_cursor: null });
      }
      if (url.includes('/chat/runs/')) {
        const accept = new Headers(init?.headers).get('accept') ?? '';
        const after = Number(new URL(url).searchParams.get('after_seq') ?? '0');
        if (accept.includes('text/event-stream')) {
          if (after === 0) {
            return sse([
              event(100, { type: 'RUN_STARTED', threadId: THREAD, runId: `${NEXT}#1` }),
              event(101, { type: 'TEXT_MESSAGE_START', messageId: 'm3', role: 'assistant' }),
              event(102, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm3', delta: 'Pending third reply.' }),
              ...(failed ? [event(103, { type: 'RUN_ERROR', message: 'provider rejected' })] : []),
            ]);
          }
          if (after === 102) {
            failed = true;
            return sse([event(103, { type: 'RUN_ERROR', message: 'provider rejected' })]);
          }
          throw new Error(`unexpected after_seq ${after}`);
        }
        return json({
          replacement: { version: 1, kind: 'ordinary', target: null },
          run_id: NEXT,
          status: failed ? 'failed' : 'running',
          terminal: failed,
          last_seq: failed ? 103 : 102,
          events: [],
        });
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected request ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistPage />);
    await sendTurn('Original question');
    expect(await screen.findByText('Original reply.')).toBeInTheDocument();
    const userRoot = document.querySelector('[data-slot="aui_user-message-root"]')!;
    fireEvent.mouseEnter(userRoot);
    fireEvent.click(document.querySelector('.aui-user-action-edit')!);
    const editInput = document.querySelector('.aui-edit-composer-input') as HTMLTextAreaElement;
    fireEvent.change(editInput, { target: { value: 'Edited question' } });
    fireEvent.click(screen.getByRole('button', { name: 'Update' }));
    await waitFor(() => expect(posts).toHaveLength(2));
    expect(await screen.findByText('Edited reply.')).toBeInTheDocument();
    expect(document.querySelector('.aui-branch-picker-state')?.textContent).toBe('2 / 2');

    await sendTurn('Third question');
    expect(await screen.findByText('Connection lost.')).toBeInTheDocument();
    expect(document.querySelector('[data-slot="aui_assistant-message-pending"]')).not.toBeNull();
    expect(document.querySelector('.aui-branch-picker-state')?.textContent).toMatch(/\/ 2$/);

    fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
    expect(await screen.findByText('The reply failed.')).toBeInTheDocument();
    await waitFor(() => expect(document.querySelector('[data-slot="aui_assistant-message-pending"]')).toBeNull());
    expect(screen.queryByText('Pending third reply.')).toBeNull();
    expect(screen.getByText('Edited reply.')).toBeInTheDocument();
    expect(screen.getByText('Third question')).toBeInTheDocument();
    await waitFor(() => expect(document.querySelector('.aui-branch-picker-state')?.textContent).toMatch(/\/ 2$/));
    const picker = document.querySelector('.aui-branch-picker-root') as HTMLElement;
    const first = document.querySelector('.aui-branch-picker-state')?.textContent?.trim().startsWith('1 /') === true;
    fireEvent.click(picker.querySelectorAll('button')[first ? 1 : 0]!);
    expect(await screen.findByText('Original question')).toBeInTheDocument();
    expect(await screen.findByText('Original reply.')).toBeInTheDocument();
  });

  it('cold-reopened Refresh keeps every earlier retained reply and the visible parent user when text-only users are omitted from GET', async () => {
    useChatStore.setState({ thinkingVisible: true, threadId: THREAD, durableRunId: null, turnId: null });
    const REPLACING = 'abababab-abab-4bab-8bab-abababababab';
    const CHAT_IMAGE = 'edededed-eded-4ded-8ded-edededededed';
    let activated = false;
    let posts = 0;
    const postBodies: Array<{ forwardedProps?: { runConfig?: unknown } }> = [];
    const visibleImageUser = {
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
    };
    const oldEntries = [
      { run_id: 'run-r0', message: visibleImageUser },
      { run_id: 'run-r0', message: { id: 'history:r0:1', role: 'assistant', content: 'Earlier reply.' } },
      { run_id: 'run-r1', message: { id: 'history:r1:1', role: 'assistant', content: 'Target reply.' } },
      { run_id: 'run-r1', message: { id: 'history:r1:2', role: 'assistant', content: 'Target tail.' } },
    ];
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
        posts += 1;
        activated = true;
        postBodies.push(JSON.parse(String(init.body)) as { forwardedProps?: { runConfig?: unknown } });
        return replyStream({ startSeq: 50, runId: REPLACING, messageId: 'new-wire', text: 'Fresh reply.' });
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
        return json({ run_id: REPLACING, status: 'succeeded', terminal: true, last_seq: 55, events: [] });
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistPage />);
    expect(await screen.findByText('Earlier reply.')).toBeInTheDocument();
    // #509: both committed root steps of run-r1 are one visible reply.
    expect(document.body.textContent).toContain('Target reply.Target tail.');
    expect(screen.getByText('Show my outfit')).toBeInTheDocument();

    const roots = document.querySelectorAll('[data-slot="aui_assistant-message-root"]');
    expect(roots).toHaveLength(2);
    fireEvent.mouseEnter(roots[1]);
    fireEvent.click(within(roots[1] as HTMLElement).getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(posts).toBe(1));
    expect(postBodies[0]?.forwardedProps?.runConfig).toEqual({
      anywear: { reloadTarget: { version: 1, targetAssistantId: 'history:r1:2' } },
    });

    expect(await screen.findByText('Fresh reply.')).toBeInTheDocument();
    await waitFor(() => expect(document.body.textContent).not.toContain('Target reply.'));
    await waitFor(() => expect(document.querySelector('.aui-branch-picker-root')).toBeNull());
    // r0 and the visible parent user predate the selected r1 reply and stay.
    expect(screen.getByText('Earlier reply.')).toBeInTheDocument();
    expect(screen.getByText('Show my outfit')).toBeInTheDocument();
    expect(screen.queryByText('Refreshing the reply...')).toBeNull();
    expect(screen.queryByText('The reply failed.')).toBeNull();
    expect(useChatStore.getState().durableRunId).toBe(REPLACING);
  });

  it('rolls a failed replacement back to the old reply after a partial preamble and shows the ordinary failed banner', async () => {
    useChatStore.setState({ thinkingVisible: true, threadId: THREAD, durableRunId: null, turnId: null });
    const posts: Record<string, any>[] = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') {
        posts.push(JSON.parse(String(init.body)));
        if (posts.length === 1) {
          return replyStream({ startSeq: 1, runId: RUN, messageId: 'm1', text: 'Old reply.' });
        }
        if (posts.length === 2) {
          return sse([
            event(30, { type: 'RUN_STARTED', threadId: THREAD, runId: '33333333-3333-4333-8333-333333333333#1' }),
            event(31, { type: 'TEXT_MESSAGE_START', messageId: 'm2', role: 'assistant' }),
            event(32, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm2', delta: 'Partial preamble.' }),
            event(33, { type: 'TEXT_MESSAGE_END', messageId: 'm2' }),
            event(34, {
              type: 'RUN_ERROR',
              code: 'model_error',
              message: 'provider rejected the stream: connection fetch reset while streaming',
            }),
          ]);
        }
        return replyStream({ startSeq: 50, runId: '44444444-4444-4444-8444-444444444444', messageId: 'm3', text: 'Next reply.' });
      }
      if (url.endsWith('/chat/capabilities')) return json({ image_input: { available: false }, image_output: { max_images_per_message: 4 } });
      if (url.includes('/chat/threads/')) return json({ thread_id: THREAD, messages: [], next_cursor: null });
      if (url.includes('/chat/runs/')) {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) return sse([]);
        return json({ run_id: RUN, status: 'failed', terminal: true, last_seq: 5, events: [] });
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistPage />);
    await sendTurn('What should I wear?');
    expect(await screen.findByText('Old reply.')).toBeInTheDocument();

    fireEvent.click(await screen.findByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(posts.length).toBe(2));

    expect(await screen.findByText('The reply failed.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(screen.queryByText('Partial preamble.')).toBeNull();
    await waitFor(() => expect(screen.queryByText('Refreshing the reply...')).toBeNull());
    expect(screen.getByText('Old reply.')).toBeInTheDocument();
    await waitFor(() => expect(document.querySelector('.aui-branch-picker-root')).toBeNull());
    // Rollback also puts the old persisted run pointer back (not the failed
    // unactivated replacement), so a reload rebuilds the old branch.
    expect(useChatStore.getState().durableRunId).toBe(RUN);

    await sendTurn('Try again.');
    await waitFor(() => expect(posts.length).toBe(3));
    const next = posts[2];
    expect(JSON.stringify(next.messages)).toContain('Old reply.');
    expect(JSON.stringify(next.messages)).not.toContain('Partial preamble.');
    expect(await screen.findByText('Next reply.')).toBeInTheDocument();
  });

  it('rolls a replacement admission refusal back, then lets Retry clear it and another Refresh succeed', async () => {
    useChatStore.setState({ thinkingVisible: true, threadId: THREAD, durableRunId: null, turnId: null });
    const posts: Record<string, any>[] = [];
    let activated = false;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') {
        posts.push(JSON.parse(String(init.body)));
        if (posts.length === 1) {
          return replyStream({ startSeq: 1, runId: RUN, messageId: 'm1', text: 'Old reply.' });
        }
        if (posts.length === 2) return json({ error: 'not_configured' }, 503);
        activated = true;
        return replyStream({ startSeq: 70, runId: '55555555-5555-4555-8555-555555555555', messageId: 'm4', text: 'Replacement.' });
      }
      if (url.endsWith('/chat/capabilities')) return json({ image_input: { available: false }, image_output: { max_images_per_message: 4 } });
      if (url.includes('/chat/threads/')) {
        return json({
          thread_id: THREAD,
          messages: activated
            ? [{ run_id: '55555555-5555-4555-8555-555555555555', message: { id: 'history:r55:0', role: 'assistant', content: 'Replacement.' } }]
            : [],
          next_cursor: null,
        });
      }
      if (url.includes('/chat/runs/')) {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) return sse([]);
        return json({ run_id: RUN, status: 'succeeded', terminal: true, last_seq: 5, events: [] });
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistPage />);
    await sendTurn('What should I wear?');
    expect(await screen.findByText('Old reply.')).toBeInTheDocument();

    fireEvent.click(await screen.findByRole('button', { name: 'Refresh' }));
    expect(await screen.findByText('The stylist is not available right now.')).toBeInTheDocument();
    expect(screen.getByText('Old reply.')).toBeInTheDocument();
    await waitFor(() => expect(document.querySelector('.aui-branch-picker-root')).toBeNull());
    expect(await screen.findByRole('button', { name: 'Retry' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.queryByText('The stylist is not available right now.')).toBeNull());
    fireEvent.click(await screen.findByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(document.querySelector('[data-slot="aui_assistant-message-pending"]')).toBeNull());
    expect(await screen.findByText('Replacement.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('Old reply.')).toBeNull());
    await waitFor(() => expect(document.querySelector('.aui-branch-picker-root')).toBeNull());
    expect(posts).toHaveLength(3);
    expect(posts[2].forwardedProps.turnId).not.toBe(posts[1].forwardedProps.turnId);
  });

  it('a confirmed durable Stop cancels a pending replacement, restores the old reply and clears pointers without an error banner', async () => {
    useChatStore.setState({ thinkingVisible: true, threadId: THREAD, durableRunId: null, turnId: null });
    const REPLACING = '66666666-6666-4666-8666-666666666666';
    const posts: Record<string, any>[] = [];
    const cancels: Array<{ url: string; init: RequestInit }> = [];
    let releaseCancel: (() => void) | null = null;
    const cancelGate = new Promise<void>((resolve) => { releaseCancel = resolve; });
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST' && url.endsWith('/cancel')) {
        cancels.push({ url, init });
        await cancelGate;
        return json({
          run_id: REPLACING,
          status: 'cancelled',
          terminal: true,
          outcome: 'cancelled',
          stop_reason: 'client_cancel',
          error_code: null,
          last_seq: 50,
        });
      }
      if (init?.method === 'POST') {
        posts.push(JSON.parse(String(init.body)));
        if (posts.length === 1) {
          return replyStream({ startSeq: 1, runId: RUN, messageId: 'm1', text: 'Old reply.' });
        }
        return new Response(new ReadableStream({
          start(controller) {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(event(40, { type: 'RUN_STARTED', threadId: THREAD, runId: `${REPLACING}#1` }))}\n\n`));
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(event(41, { type: 'TEXT_MESSAGE_START', messageId: 'm5', role: 'assistant' }))}\n\n`));
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(event(42, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm5', delta: 'Pending replacement.' }))}\n\n`));
          },
        }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
      }
      if (url.endsWith('/chat/capabilities')) return json({ image_input: { available: false }, image_output: { max_images_per_message: 4 } });
      if (url.includes('/chat/threads/')) return json({ thread_id: THREAD, messages: [], next_cursor: null });
      if (url.includes('/chat/runs/')) {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) return sse([]);
        return json({ run_id: RUN, status: 'succeeded', terminal: true, last_seq: 5, events: [] });
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistPage />);
    await sendTurn('What should I wear?');
    expect(await screen.findByText('Old reply.')).toBeInTheDocument();

    fireEvent.click(await screen.findByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(posts.length).toBe(2));
    const stop = await screen.findByRole('button', { name: 'Stop generating' });
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(screen.queryByText('Old reply.')).toBeNull();
    expect(document.querySelector('[data-slot="aui_assistant-message-pending"]')).not.toBeNull();
    expect(screen.getByText('Pending replacement.')).toBeInTheDocument();

    fireEvent.click(stop);
    expect(await screen.findByText('Stopping…')).toBeInTheDocument();
    await waitFor(() => expect(cancels).toHaveLength(1));
    expect(cancels[0].url).toBe(`http://localhost:3000/chat/runs/${REPLACING}/cancel`);
    expect(cancels[0].init.method).toBe('POST');
    expect(cancels[0].init.body).toBeUndefined();
    const cancelHeaders = new Headers(cancels[0].init.headers);
    expect(cancelHeaders.get('Authorization')).toBe('Bearer access-token');
    expect(cancelHeaders.get('X-AnyWear-Client-Version')).toBeTruthy();
    // While the cancel response is in flight the stream, pending view and old
    // visible branch are still kept.
    expect(screen.queryByText('Old reply.')).toBeNull();
    expect(screen.getByText('Pending replacement.')).toBeInTheDocument();

    releaseCancel!();
    await waitFor(() => expect(screen.queryByText('Stopping…')).toBeNull());
    await waitFor(() => expect(document.querySelector('[data-slot="aui_assistant-message-pending"]')).toBeNull());
    expect(screen.getByText('Old reply.')).toBeInTheDocument();
    await waitFor(() => expect(document.querySelector('.aui-branch-picker-root')).toBeNull());
    expect(screen.queryByText('Pending replacement.')).toBeNull();
    expect(screen.queryByText('The reply failed.')).toBeNull();
    await waitFor(() => expect(screen.queryByText('Refreshing the reply...')).toBeNull());
    expect(useChatStore.getState().durableRunId).toBeNull();
    expect(useChatStore.getState().turnId).toBeNull();
    expect(useChatStore.getState().threadId).toBe(THREAD);
  });

  it('warm-replays a dropped pending replacement stream and still reconciles only after canonical success', async () => {
    useChatStore.setState({ thinkingVisible: true, threadId: THREAD, durableRunId: null, turnId: null });
    const REPLACING = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    const posts: Record<string, any>[] = [];
    let activated = false;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') {
        posts.push(JSON.parse(String(init.body)));
        if (posts.length === 1) {
          return replyStream({ startSeq: 1, runId: RUN, messageId: 'm1', text: 'Old reply.' });
        }
        return new Response(new ReadableStream({
          start(controller) {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(event(30, { type: 'RUN_STARTED', threadId: THREAD, runId: `${REPLACING}#1` }))}\n\n`));
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(event(31, { type: 'TEXT_MESSAGE_START', messageId: 'm2', role: 'assistant' }))}\n\n`));
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(event(32, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm2', delta: 'Partial replacement.' }))}\n\n`));
            setTimeout(() => controller.error(new TypeError('network connection dropped')), 8);
          },
        }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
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
        const accept = new Headers(init?.headers).get('accept') ?? '';
        const after = Number(new URL(url).searchParams.get('after_seq'));
        if (accept.includes('text/event-stream')) {
          activated = true;
          return sse([
            event(33, { type: 'TEXT_MESSAGE_END', messageId: 'm2' }),
            event(34, {
              type: 'RUN_FINISHED', threadId: THREAD, runId: `${REPLACING}#1`, outcome: { type: 'success' },
            }),
          ]);
        }
        return json({ run_id: REPLACING, status: 'running', terminal: false, last_seq: after, events: [] });
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistPage />);
    await sendTurn('What should I wear?');
    expect(await screen.findByText('Old reply.')).toBeInTheDocument();

    fireEvent.click(await screen.findByRole('button', { name: 'Refresh' }));
    expect(await screen.findByText('Connection lost.')).toBeInTheDocument();
    expect(screen.queryByText('Old reply.')).toBeNull();
    expect(document.querySelector('[data-slot="aui_assistant-message-pending"]')).not.toBeNull();
    expect(screen.getByText('Partial replacement.')).toBeInTheDocument();
    expect(document.querySelector('[data-slot="aui_reply-refresh-pending"]')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
    await waitFor(() => expect(document.querySelector('[data-slot="aui_assistant-message-pending"]')).toBeNull());
    expect(await screen.findByText('New reply.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('Old reply.')).toBeNull());
    expect(screen.queryByText('Partial replacement.')).toBeNull();
    expect(screen.queryByText('Connection lost.')).toBeNull();
    expect(screen.queryByText('Refreshing the reply...')).toBeNull();
    expect(posts).toHaveLength(2);
  });

  it('keeps a warm-replayed terminal success pending when canonical GET fails, then retries to canonical truth', async () => {
    useChatStore.setState({ thinkingVisible: true, threadId: THREAD, durableRunId: null, turnId: null });
    const REPLACING = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    const posts: Record<string, any>[] = [];
    let replayed = false;
    let failCanonical = false;
    let canonicalReads = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') {
        posts.push(JSON.parse(String(init.body)));
        if (posts.length === 1) {
          return replyStream({ startSeq: 1, runId: RUN, messageId: 'm1', text: 'Old reply.' });
        }
        return new Response(new ReadableStream({
          start(controller) {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(event(30, { type: 'RUN_STARTED', threadId: THREAD, runId: `${REPLACING}#1` }))}\n\n`));
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(event(31, { type: 'TEXT_MESSAGE_START', messageId: 'm2', role: 'assistant' }))}\n\n`));
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(event(32, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm2', delta: 'Partial replacement.' }))}\n\n`));
            setTimeout(() => controller.error(new TypeError('network connection dropped')), 8);
          },
        }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
      }
      if (url.endsWith('/chat/capabilities')) return json({ image_input: { available: false }, image_output: { max_images_per_message: 4 } });
      if (url.includes('/chat/threads/')) {
        canonicalReads += 1;
        if (replayed && failCanonical) return json({ error: 'unavailable' }, 503);
        return json({
          thread_id: THREAD,
          messages: replayed
            ? [{ run_id: REPLACING, message: { id: `history:${REPLACING}:1`, role: 'assistant', content: 'Canonical new reply.' } }]
            : [],
          next_cursor: null,
        });
      }
      if (url.includes('/chat/runs/')) {
        const accept = new Headers(init?.headers).get('accept') ?? '';
        if (accept.includes('text/event-stream')) {
          if (!replayed) {
            replayed = true;
            failCanonical = true;
          }
          return sse([
            event(33, { type: 'TEXT_MESSAGE_END', messageId: 'm2' }),
            event(34, {
              type: 'RUN_FINISHED', threadId: THREAD, runId: `${REPLACING}#1`, outcome: { type: 'success' },
            }),
          ]);
        }
        return json({
          replacement: { version: 1, kind: 'ordinary', target: null },
          run_id: REPLACING,
          status: 'succeeded',
          terminal: true,
          last_seq: 34,
          events: [],
        });
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected request ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistPage />);
    await sendTurn('What should I wear?');
    expect(await screen.findByText('Old reply.')).toBeInTheDocument();

    fireEvent.click(await screen.findByRole('button', { name: 'Refresh' }));
    expect(await screen.findByText('Connection lost.')).toBeInTheDocument();
    expect(document.querySelector('[data-slot="aui_assistant-message-pending"]')).not.toBeNull();
    expect(screen.getByText('Partial replacement.')).toBeInTheDocument();

    // WarmReattach/readTerminalState proves terminal success without the live
    // handleAgentEvent path. The first canonical read throws; success must stay
    // pending (not roll back to Old reply/the old durable pointer).
    fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
    await waitFor(() => expect(canonicalReads).toBeGreaterThanOrEqual(1));
    expect(await screen.findByText('Connection lost.')).toBeInTheDocument();
    expect(document.querySelector('[data-slot="aui_assistant-message-pending"]')).not.toBeNull();
    expect(screen.getByText('Updating this reply — not applied yet.')).toBeInTheDocument();
    expect(screen.queryByText('Old reply.')).toBeNull();
    expect(screen.getByText('Partial replacement.')).toBeInTheDocument();
    expect(useChatStore.getState().durableRunId).toBe(REPLACING);

    failCanonical = false;
    fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
    await waitFor(() => expect(document.querySelector('[data-slot="aui_assistant-message-pending"]')).toBeNull());
    expect(await screen.findByText('Canonical new reply.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('Connection lost.')).toBeNull());
    expect(screen.queryByText('Old reply.')).toBeNull();
    expect(useChatStore.getState().durableRunId).toBe(REPLACING);
    expect(posts).toHaveLength(2);
  });

  it('does not let Reconnect adopt the old run for a Refresh whose admission failed before RUN_STARTED', async () => {
    useChatStore.setState({ thinkingVisible: true, threadId: THREAD, durableRunId: null, turnId: null });
    const RUN2 = '77777777-7777-4777-8777-777777777777';
    let posts = 0;
    let oldCanonicalVisible = false;
    let oldRunReads = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') {
        posts += 1;
        if (posts === 1) return replyStream({ startSeq: 1, runId: RUN, messageId: 'm1', text: 'First reply.' });
        if (posts === 2) return replyStream({ startSeq: 20, runId: RUN2, messageId: 'm2', text: 'Second reply.' });
        // The replacement admission fails in transport before any RUN_STARTED
        // or durable id exists; the persisted pointer is still RUN2 (old).
        throw new TypeError('Failed to fetch');
      }
      if (url.endsWith('/chat/capabilities')) return json({ image_input: { available: false }, image_output: { max_images_per_message: 4 } });
      if (url.includes('/chat/threads/')) {
        return json({
          thread_id: THREAD,
          // If Reconnect wrongly warm-reads the old run as the replacement,
          // these old canonical assistant rows would falsely activate it.
          messages: oldCanonicalVisible
            ? [{ run_id: RUN2, message: { id: `history:${RUN2}:1`, role: 'assistant', content: 'Second reply.' } }]
            : [],
          next_cursor: null,
        });
      }
      if (url.includes('/chat/runs/')) {
        oldRunReads += 1;
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) return sse([]);
        return json({ run_id: RUN2, status: 'succeeded', terminal: true, last_seq: 30, events: [] });
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistPage />);
    await sendTurn('First question');
    expect(await screen.findByText('First reply.')).toBeInTheDocument();
    await sendTurn('Second question');
    expect(await screen.findByText('Second reply.')).toBeInTheDocument();

    const roots = document.querySelectorAll('[data-slot="aui_assistant-message-root"]');
    expect(roots.length).toBe(2);
    fireEvent.mouseEnter(roots[0]);
    const refreshes = await screen.findAllByRole('button', { name: 'Refresh' });
    fireEvent.click(refreshes[0]);
    await waitFor(() => expect(posts).toBe(3));
    expect(await screen.findByText('Connection lost.')).toBeInTheDocument();
    expect(screen.queryByText('First reply.')).toBeNull();
    expect(screen.queryByText('Second reply.')).toBeNull();
    expect(screen.queryByText('Second question')).toBeNull();
    expect(document.querySelector('[data-slot="aui_assistant-message-pending"]')).not.toBeNull();
    expect(document.querySelector('[data-slot="aui_reply-refresh-pending"]')).toBeNull();

    oldCanonicalVisible = true;
    fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));

    await waitFor(() => expect(document.querySelector('[data-slot="aui_assistant-message-pending"]')).toBeNull());
    expect(oldRunReads).toBe(0);
    expect(screen.getByText('First reply.')).toBeInTheDocument();
    expect(screen.getByText('Second reply.')).toBeInTheDocument();
    expect(screen.getByText('Second question')).toBeInTheDocument();
    expect(screen.queryByText('Refreshing the reply...')).toBeNull();
    expect(screen.getByText('Connection lost.')).toBeInTheDocument();
    expect(screen.queryByText('The reply failed.')).toBeNull();
    expect(useChatStore.getState().durableRunId).toBe(RUN2);
  });

  it('route leave/unmount does not cancel-rollback a pending Refresh: the replacement pointer survives for re-entry recovery', async () => {
    const REPLACING = 'acacacac-acac-4cac-8cac-acacacacacac';
    useChatStore.setState({ thinkingVisible: true, threadId: THREAD, durableRunId: null, turnId: null });
    const posts: Record<string, any>[] = [];
    let phase: 'initial' | 'left' | 'done' = 'initial';
    let completed = false;
    let releaseWarm: (() => void) | null = null;
    const warmGate = new Promise<void>((resolve) => { releaseWarm = resolve; });
    const partialEvents = [
      event(30, { type: 'RUN_STARTED', threadId: THREAD, runId: `${REPLACING}#1` }),
      event(31, { type: 'TEXT_MESSAGE_START', messageId: 'm2', role: 'assistant' }),
      event(32, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm2', delta: 'Pending preamble.' }),
    ];
    const restEvents = [
      event(33, { type: 'TEXT_MESSAGE_END', messageId: 'm2' }),
      event(34, { type: 'TEXT_MESSAGE_START', messageId: 'm3', role: 'assistant' }),
      event(35, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm3', delta: 'Recovered reply.' }),
      event(36, { type: 'TEXT_MESSAGE_END', messageId: 'm3' }),
      event(37, {
        type: 'RUN_FINISHED', threadId: THREAD, runId: `${REPLACING}#1`, outcome: { type: 'success' },
      }),
    ];
    const oldEntries = [
      { run_id: RUN, message: { id: 'u1', role: 'user', content: 'What should I wear?' } },
      { run_id: RUN, message: { id: `history:${RUN}:1`, role: 'assistant', content: 'Old reply.' } },
    ];
    const activatedEntries = [
      { run_id: RUN, message: { id: 'u1', role: 'user', content: 'What should I wear?' } },
      { run_id: REPLACING, message: { id: `history:${REPLACING}:1`, role: 'assistant', content: 'Pending preamble.' } },
      { run_id: REPLACING, message: { id: `history:${REPLACING}:2`, role: 'assistant', content: 'Recovered reply.' } },
    ];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') {
        posts.push(JSON.parse(String(init.body)));
        if (posts.length === 1) {
          return replyStream({ startSeq: 1, runId: RUN, messageId: 'm1', text: 'Old reply.' });
        }
        return new Response(new ReadableStream({
          start(controller) {
            for (const payload of partialEvents) {
              controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
            }
          },
        }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
      }
      if (url.endsWith('/chat/capabilities')) return json({ image_input: { available: false }, image_output: { max_images_per_message: 4 } });
      if (url.includes('/chat/threads/')) {
        return json({
          thread_id: THREAD,
          messages: phase === 'initial' ? [] : phase === 'left' ? oldEntries : activatedEntries,
          next_cursor: null,
        });
      }
      if (url.includes('/chat/runs/')) {
        const accept = new Headers(init?.headers).get('accept') ?? '';
        const after = Number(new URL(url).searchParams.get('after_seq'));
        if (accept.includes('text/event-stream')) {
          if (after === 0) return sse(completed ? [...partialEvents, ...restEvents] : partialEvents);
          if (after === 32) {
            await warmGate;
            completed = true;
            phase = 'done';
            return sse(restEvents);
          }
          throw new Error(`unexpected journal replay after_seq=${after}`);
        }
        return json({
          replacement: {
            version: 1,
            kind: 'replacement',
            target: {
              anchor: `history:${RUN}:1`,
              reply_run_id: RUN,
              withhold_through_reply_run_id: RUN,
            },
          },
          run_id: REPLACING,
          status: completed ? 'succeeded' : 'running',
          terminal: completed,
          last_seq: completed ? 37 : 32,
          events: [],
        });
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistPage />);
    await sendTurn('What should I wear?');
    expect(await screen.findByText('Old reply.')).toBeInTheDocument();

    fireEvent.click(await screen.findByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(posts.length).toBe(2));
    await waitFor(() => expect(useChatStore.getState().durableRunId).toBe(REPLACING));
    expect(screen.queryByText('Old reply.')).toBeNull();
    expect(document.querySelector('[data-slot="aui_assistant-message-pending"]')).not.toBeNull();
    expect(screen.queryByText('Refreshing the reply...')).toBeNull();

    // Route leave/teardown: the pinned runtime's detach aborts the active run
    // and calls onCancel. That must not be treated as a user Stop.
    cleanup();
    expect(useChatStore.getState().durableRunId).toBe(REPLACING);
    phase = 'left';

    // Re-enter while the replacement is still running: the persisted durable
    // run drives recovery; the old canonical branch stays published until the
    // terminal success is reconciled through canonical GET.
    render(<StylistPage />);
    expect(await screen.findByText('Updating this reply — not applied yet.')).toBeInTheDocument();
    expect(screen.queryByText('Old reply.')).toBeNull();
    expect(document.querySelector('[data-slot="aui_assistant-message-pending"]')).not.toBeNull();
    expect(screen.queryByText('Updating the conversation...')).toBeNull();
    expect(screen.getByText('Pending preamble.')).toBeInTheDocument();
    expect(screen.queryByText('Refreshing the reply...')).toBeNull();

    releaseWarm!();
    await waitFor(() => expect(document.querySelector('[data-slot="aui_assistant-message-pending"]')).toBeNull());
    expect(await screen.findByText('Recovered reply.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('Old reply.')).toBeNull());
    expect(screen.getAllByText('Pending preamble.')).toHaveLength(1);
    expect(screen.queryByText('Updating the conversation...')).toBeNull();
    expect(screen.queryByText('The reply failed.')).toBeNull();
    phase = 'done';
    expect(fetchMock.mock.calls.some(
      ([input, init]) => init?.method === 'POST' && String(input).endsWith('/cancel'),
    )).toBe(false);
  });

  it('ordinary active-run re-entry uses the general pending label and still settles through canonical history', async () => {
    useChatStore.setState({ thinkingVisible: true, threadId: THREAD, durableRunId: RUN, turnId: 'turn-1' });
    let completed = false;
    let releaseWarm: (() => void) | null = null;
    const warmGate = new Promise<void>((resolve) => { releaseWarm = resolve; });
    const partialEvents = [
      event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` }),
      event(2, { type: 'TEXT_MESSAGE_START', messageId: 'm2', role: 'assistant' }),
      event(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm2', delta: 'Ordinary active reply.' }),
    ];
    const restEvents = [
      event(4, { type: 'TEXT_MESSAGE_END', messageId: 'm2' }),
      event(5, { type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#1`, outcome: { type: 'success' } }),
    ];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') throw new Error('a cold reopen must not POST');
      if (url.endsWith('/chat/capabilities')) return json({ image_input: { available: false }, image_output: { max_images_per_message: 4 } });
      if (url.includes('/chat/threads/')) {
        return json({
          thread_id: THREAD,
          messages: completed
            ? [{ run_id: RUN, message: { id: `history:${RUN}:1`, role: 'assistant', content: 'Ordinary active reply.' } }]
            : [{ run_id: RUN, message: { id: `history:${RUN}:1`, role: 'assistant', content: 'Committed step.' } }],
          next_cursor: null,
        });
      }
      if (url.includes('/chat/runs/')) {
        const accept = new Headers(init?.headers).get('accept') ?? '';
        const after = Number(new URL(url).searchParams.get('after_seq'));
        if (accept.includes('text/event-stream')) {
          if (after === 0) return sse(completed ? [...partialEvents, ...restEvents] : partialEvents);
          if (after === 3) {
            await warmGate;
            completed = true;
            return sse(restEvents);
          }
          throw new Error(`unexpected journal replay after_seq=${after}`);
        }
        return json({
          replacement: { version: 1, kind: 'ordinary', target: null },
          run_id: RUN,
          status: completed ? 'succeeded' : 'running',
          terminal: completed,
          last_seq: completed ? 5 : 3,
          events: [],
        });
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistPage />);
    await waitFor(() => expect(document.querySelector('[data-slot="aui_assistant-message-pending"]')).not.toBeNull());
    expect(screen.queryByText('Updating the conversation...')).toBeNull();
    expect(screen.queryByText('Refreshing the reply...')).toBeNull();
    // The active ordinary run's output is the one pending slot until the
    // terminal canonical re-read; its canonical current-run rows are dropped.
    expect(document.querySelector('[data-slot="aui_assistant-message-pending"]')).not.toBeNull();
    expect(screen.getByText('Ordinary active reply.')).toBeInTheDocument();
    expect(screen.queryByText('Committed step.')).toBeNull();

    releaseWarm!();
    await waitFor(() => expect(document.querySelector('[data-slot="aui_assistant-message-pending"]')).toBeNull());
    expect(await screen.findByText('Ordinary active reply.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('Updating the conversation...')).toBeNull());
    expect(screen.queryByText('The reply failed.')).toBeNull();
  });

  it('replaces a non-leaf reply and retires the old branch tail only after success', async () => {
    useChatStore.setState({ thinkingVisible: true, threadId: THREAD, durableRunId: null, turnId: null });
    const RUN2 = '88888888-8888-4888-8888-888888888888';
    const NEW_RUN = '99999999-9999-4999-8999-999999999999';
    const posts: Record<string, any>[] = [];
    let activated = false;
    let resolveReplacement: (() => void) | null = null;
    const replacementGate = new Promise<void>((resolve) => { resolveReplacement = resolve; });
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') {
        posts.push(JSON.parse(String(init.body)));
        if (posts.length === 1) {
          return replyStream({ startSeq: 1, runId: RUN, messageId: 'm1', text: 'First reply.' });
        }
        if (posts.length === 2) {
          return replyStream({ startSeq: 20, runId: RUN2, messageId: 'm2', text: 'Second reply.' });
        }
        await replacementGate;
        activated = true;
        return replyStream({ startSeq: 40, runId: NEW_RUN, messageId: 'm3', text: 'Fresh first reply.' });
      }
      if (url.endsWith('/chat/capabilities')) return json({ image_input: { available: false }, image_output: { max_images_per_message: 4 } });
      if (url.includes('/chat/threads/')) {
        return json({
          thread_id: THREAD,
          messages: activated
            ? [{ run_id: NEW_RUN, message: { id: `history:${NEW_RUN}:1`, role: 'assistant', content: 'Fresh first reply.' } }]
            : [],
          next_cursor: null,
        });
      }
      if (url.includes('/chat/runs/')) {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) return sse([]);
        return json({ run_id: RUN2, status: 'succeeded', terminal: true, last_seq: 30, events: [] });
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistPage />);
    await sendTurn('First question');
    expect(await screen.findByText('First reply.')).toBeInTheDocument();
    await sendTurn('Second question');
    expect(await screen.findByText('Second reply.')).toBeInTheDocument();

    // The official action bar autohides for a non-last message until hovered.
    const roots = document.querySelectorAll('[data-slot="aui_assistant-message-root"]');
    expect(roots.length).toBe(2);
    fireEvent.mouseEnter(roots[0]);
    const refreshes = await screen.findAllByRole('button', { name: 'Refresh' });
    expect(refreshes.length).toBeGreaterThanOrEqual(2);
    fireEvent.click(refreshes[0]);
    await waitFor(() => expect(posts.length).toBe(3));
    expect(posts[2].forwardedProps.runConfig).toEqual({
      anywear: { reloadTarget: { version: 1, targetAssistantId: 'm1' } },
    });

    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(screen.queryByText('First reply.')).toBeNull();
    expect(screen.queryByText('Second reply.')).toBeNull();
    expect(screen.queryByText('Second question')).toBeNull();
    expect(document.querySelector('[data-slot="aui_assistant-message-pending"]')).not.toBeNull();
    expect(screen.queryByText('Fresh first reply.')).toBeNull();

    resolveReplacement!();
    await waitFor(() => expect(document.querySelector('[data-slot="aui_assistant-message-pending"]')).toBeNull());
    expect(await screen.findByText('Fresh first reply.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('First reply.')).toBeNull());
    await waitFor(() => expect(document.querySelector('.aui-branch-picker-root')).toBeNull());
    expect(screen.queryByText('Second reply.')).toBeNull();
    expect(screen.queryByText('Second question')).toBeNull();
    expect(screen.getByText('First question')).toBeInTheDocument();
  });

  it('reopens mid-pending: old branch canonical, journal replay isolated, then canonical GET settles success', async () => {
    const REPLACING = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    useChatStore.setState({
      thinkingVisible: true,
      threadId: THREAD,
      durableRunId: REPLACING,
      turnId: 'turn-2',
    });
    const oldEntries = [
      { run_id: RUN, message: { id: 'u1', role: 'user', content: 'What should I wear?' } },
      { run_id: RUN, message: { id: `history:${RUN}:1`, role: 'assistant', content: 'Old reply.' } },
      { run_id: RUN, message: { id: `history:${RUN}:2`, role: 'assistant', content: 'Old tail.' } },
    ];
    const activatedEntries = [
      { run_id: RUN, message: { id: 'u1', role: 'user', content: 'What should I wear?' } },
      { run_id: REPLACING, message: { id: `history:${REPLACING}:1`, role: 'assistant', content: 'Pending preamble.' } },
      { run_id: REPLACING, message: { id: `history:${REPLACING}:2`, role: 'assistant', content: 'New reply.' } },
    ];
    const partialEvents = [
      event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${REPLACING}#1` }),
      event(2, { type: 'TEXT_MESSAGE_START', messageId: 'p1', role: 'assistant' }),
      event(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'p1', delta: 'Pending preamble.' }),
      event(4, { type: 'TEXT_MESSAGE_END', messageId: 'p1' }),
    ];
    const restEvents = [
      event(5, { type: 'TEXT_MESSAGE_START', messageId: 'p2', role: 'assistant' }),
      event(6, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'p2', delta: 'New reply.' }),
      event(7, { type: 'TEXT_MESSAGE_END', messageId: 'p2' }),
      event(8, {
        type: 'RUN_FINISHED', threadId: THREAD, runId: `${REPLACING}#1`, outcome: { type: 'success' },
      }),
    ];
    let completed = false;
    let releaseWarm: (() => void) | null = null;
    const warmGate = new Promise<void>((resolve) => { releaseWarm = resolve; });
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') throw new Error('a reopen must not POST');
      if (url.endsWith('/chat/capabilities')) return json({ image_input: { available: false }, image_output: { max_images_per_message: 4 } });
      if (url.includes('/chat/threads/')) {
        return json({
          thread_id: THREAD,
          messages: completed ? activatedEntries : oldEntries,
          next_cursor: null,
        });
      }
      if (url.includes('/chat/runs/')) {
        const accept = new Headers(init?.headers).get('accept') ?? '';
        const after = Number(new URL(url).searchParams.get('after_seq'));
        if (accept.includes('text/event-stream')) {
          if (after === 0) return sse(completed ? [...partialEvents, ...restEvents] : partialEvents);
          if (after === 4) {
            await warmGate;
            completed = true;
            return sse(restEvents);
          }
          throw new Error(`unexpected journal replay after_seq=${after}`);
        }
        return json({
          replacement: {
            version: 1,
            kind: 'replacement',
            target: {
              anchor: `history:${RUN}:1`,
              reply_run_id: RUN,
              withhold_through_reply_run_id: RUN,
            },
          },
          run_id: REPLACING,
          status: completed ? 'succeeded' : 'running',
          terminal: completed,
          last_seq: completed ? 8 : 4,
          events: [],
        });
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistPage />);
    expect(await screen.findByText('Updating this reply — not applied yet.')).toBeInTheDocument();
    expect(document.querySelector('[data-slot="aui_assistant-message-pending"]')).not.toBeNull();
    expect(screen.queryByText('Old reply.')).toBeNull();
    expect(screen.queryByText('Old tail.')).toBeNull();
    expect(screen.getByText('Pending preamble.')).toBeInTheDocument();
    expect(screen.queryByText('New reply.')).toBeNull();
    expect(document.querySelector('[data-slot="aui_reply-refresh-pending"]')).toBeNull();
    expect(screen.queryByText('Updating the conversation...')).toBeNull();

    // Persistence stays pointer-only: no snapshot, target or pending mapping.
    const persisted = JSON.parse(localStorage.getItem('anywear-chat') ?? '{}') as {
      state?: Record<string, unknown>;
    };
    expect(Object.keys(persisted.state ?? {}).sort()).toEqual([
      'durableRunId', 'thinkingVisible', 'threadId', 'turnId',
    ]);
    expect(JSON.stringify(persisted)).not.toContain('reloadTarget');
    expect(JSON.stringify(persisted)).not.toContain('snapshot');

    releaseWarm!();
    await waitFor(() => expect(document.querySelector('[data-slot="aui_assistant-message-pending"]')).toBeNull());
    expect(await screen.findByText('New reply.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('Old reply.')).toBeNull());
    expect(screen.queryByText('Old tail.')).toBeNull();
    expect(screen.getByText('What should I wear?')).toBeInTheDocument();
    expect(screen.getAllByText('Pending preamble.')).toHaveLength(1);
    await waitFor(() => expect(screen.queryByText('Updating the conversation...')).toBeNull());
  });

  it('reopens mid-pending and discards the isolated replay when the replacement run fails', async () => {
    const REPLACING = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    useChatStore.setState({
      thinkingVisible: true,
      threadId: THREAD,
      durableRunId: REPLACING,
      turnId: 'turn-2',
    });
    const oldEntries = [
      { run_id: RUN, message: { id: 'u1', role: 'user', content: 'What should I wear?' } },
      { run_id: RUN, message: { id: `history:${RUN}:1`, role: 'assistant', content: 'Old reply.' } },
      { run_id: RUN, message: { id: `history:${RUN}:2`, role: 'assistant', content: 'Old tail.' } },
    ];
    const partialEvents = [
      event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${REPLACING}#1` }),
      event(2, { type: 'TEXT_MESSAGE_START', messageId: 'p1', role: 'assistant' }),
      event(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'p1', delta: 'Pending preamble.' }),
      event(4, { type: 'TEXT_MESSAGE_END', messageId: 'p1' }),
    ];
    const failureEvents = [
      event(5, {
        type: 'RUN_ERROR',
        code: 'model_error',
        message: 'provider stream connection reset while fetching the reply',
      }),
    ];
    let releaseWarm: (() => void) | null = null;
    const warmGate = new Promise<void>((resolve) => { releaseWarm = resolve; });
    let failedTerminal = false;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') throw new Error('a reopen must not POST');
      if (url.endsWith('/chat/capabilities')) return json({ image_input: { available: false }, image_output: { max_images_per_message: 4 } });
      if (url.includes('/chat/threads/')) return json({ thread_id: THREAD, messages: oldEntries, next_cursor: null });
      if (url.includes('/chat/runs/')) {
        const accept = new Headers(init?.headers).get('accept') ?? '';
        const after = Number(new URL(url).searchParams.get('after_seq'));
        if (accept.includes('text/event-stream')) {
          if (after === 0) return sse(failedTerminal ? [...partialEvents, ...failureEvents] : partialEvents);
          if (after === 4) {
            await warmGate;
            failedTerminal = true;
            return sse(failureEvents);
          }
          throw new Error(`unexpected journal replay after_seq=${after}`);
        }
        return json({
          replacement: {
            version: 1,
            kind: 'replacement',
            target: {
              anchor: `history:${RUN}:1`,
              reply_run_id: RUN,
              withhold_through_reply_run_id: RUN,
            },
          },
          run_id: REPLACING,
          status: failedTerminal ? 'failed' : 'running',
          terminal: failedTerminal,
          last_seq: failedTerminal ? 5 : 4,
          events: [],
        });
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistPage />);
    expect(await screen.findByText('Updating this reply — not applied yet.')).toBeInTheDocument();
    expect(document.querySelector('[data-slot="aui_assistant-message-pending"]')).not.toBeNull();
    expect(screen.queryByText('Old reply.')).toBeNull();
    expect(screen.queryByText('Old tail.')).toBeNull();
    expect(screen.getByText('Pending preamble.')).toBeInTheDocument();
    expect(document.querySelector('[data-slot="aui_reply-refresh-pending"]')).toBeNull();
    expect(screen.queryByText('Updating the conversation...')).toBeNull();

    releaseWarm!();
    await waitFor(() => expect(document.querySelector('[data-slot="aui_assistant-message-pending"]')).toBeNull());
    expect(await screen.findByText('The reply failed.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('Pending preamble.')).toBeNull());
    expect(screen.queryByText('Updating the conversation...')).toBeNull();
    expect(screen.getByText('Old reply.')).toBeInTheDocument();
    expect(screen.getByText('Old tail.')).toBeInTheDocument();
  });

  function parkedReplacementFetch(
    status: 'waiting_approval' | 'awaiting_grant',
    preambleText: string,
    replacingRunId: string,
  ) {
    const oldEntries = [
      { run_id: RUN, message: { id: 'u1', role: 'user', content: 'What should I wear?' } },
      { run_id: RUN, message: { id: `history:${RUN}:1`, role: 'assistant', content: 'Old reply.' } },
      { run_id: RUN, message: { id: `history:${RUN}:2`, role: 'assistant', content: 'Old tail.' } },
    ];
    const interrupt = status === 'waiting_approval'
      ? {
        id: 'approval-park', reason: 'tool_call', message: 'approval required for start_vto',
        toolCallId: 'call-park', expiresAt: '2030-01-01T00:00:00.000Z',
        responseSchema: {
          type: 'object',
          properties: { approved: { type: 'boolean' }, reason: { type: 'string' } },
          required: ['approved'],
        },
      }
      : {
        id: 'grant-park', reason: 'anywear:authorization_required', message: 'sign in again',
        expiresAt: '2030-01-01T00:00:00.000Z',
      };
    const parkedEvents = [
      event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${replacingRunId}#1` }),
      event(2, {
        type: 'MESSAGES_SNAPSHOT',
        messages: status === 'waiting_approval'
          ? [
            {
              id: 'a-park', role: 'assistant', content: preambleText,
              toolCalls: [{ id: 'call-park', type: 'function', function: { name: 'start_vto', arguments: '{}' } }],
            },
          ]
          : [{ id: 'a-grant', role: 'assistant', content: preambleText }],
      }),
      event(3, {
        type: 'RUN_FINISHED',
        threadId: THREAD,
        runId: `${replacingRunId}#1`,
        outcome: { type: 'interrupt', interrupts: [interrupt] },
      }),
    ];
    let warmReads = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') throw new Error('a parked reopen must not POST');
      if (url.endsWith('/chat/capabilities')) return json({ image_input: { available: false }, image_output: { max_images_per_message: 4 } });
      if (url.includes('/chat/threads/')) return json({ thread_id: THREAD, messages: oldEntries, next_cursor: null });
      if (url.includes('/chat/runs/')) {
        const accept = new Headers(init?.headers).get('accept') ?? '';
        const after = Number(new URL(url).searchParams.get('after_seq'));
        if (accept.includes('text/event-stream')) {
          if (after > 0) {
            warmReads += 1;
            return sse([]);
          }
          return sse(parkedEvents);
        }
        return json({ run_id: replacingRunId, status, terminal: false, last_seq: 3, events: [] });
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected request: ${url}`);
    });
    return { fetchMock, warmReads: () => warmReads };
  }

  it.each([
    ['waiting_approval', 'Parked approval preamble.'],
    ['awaiting_grant', 'Parked grant preamble.'],
  ] as const)('reopened parked replacement (%s) stays isolated beside the old canonical branch', async (status, preambleText) => {
    const REPLACING = status === 'waiting_approval'
      ? 'ffffffff-ffff-4fff-8fff-ffffffffffff'
      : 'abababab-abab-4bab-8bab-abababababab';
    useChatStore.setState({
      thinkingVisible: true,
      threadId: THREAD,
      durableRunId: REPLACING,
      turnId: 'turn-2',
    });
    const { fetchMock, warmReads } = parkedReplacementFetch(status, preambleText, REPLACING);
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistPage />);
    expect(await screen.findByText('Old reply.')).toBeInTheDocument();
    expect(screen.getByText('Old tail.')).toBeInTheDocument();
    expect(screen.getByText('What should I wear?')).toBeInTheDocument();
    await new Promise((resolve) => setTimeout(resolve, 30));

    // The unactivated parked replacement (its gate, snapshot text and grant
    // notice) is not spliced into the committed thread.
    expect(screen.queryByText(preambleText)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Deny' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Continue this conversation' })).toBeNull();
    expect(screen.queryByText('This conversation is waiting for you to sign in again.')).toBeNull();
    expect(screen.queryByText('A tool call in this reply needs your approval; choose Allow or Deny on the tool call to continue.')).toBeNull();
    expect(screen.queryByText('The reply failed.')).toBeNull();
    expect(screen.queryByText('Refreshing the reply...')).toBeNull();
    expect(screen.queryByText('Updating the conversation...')).toBeNull();
    // A parked run is terminal for this recovery: no warm tail read.
    expect(warmReads()).toBe(0);
    expect(useChatStore.getState().durableRunId).toBe(REPLACING);
  });
});

describe('Normal provider failure surfacing (#508)', () => {
  it('maps a live terminal RUN_ERROR with model_error and transport-like words to the ordinary failed banner', async () => {
    useChatStore.setState({ thinkingVisible: true, threadId: THREAD, durableRunId: null, turnId: null });
    const posts: Record<string, any>[] = [];
    let first = true;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') {
        posts.push(JSON.parse(String(init.body)));
        if (first) {
          first = false;
          return errorStream({
            startSeq: 1,
            runId: RUN,
            code: 'model_error',
            message: 'provider stream connection fetch failed: reasoning_content rejected',
          });
        }
        return replyStream({ startSeq: 30, runId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', messageId: 'm7', text: 'Recovered reply.' });
      }
      if (url.endsWith('/chat/capabilities')) return json({ image_input: { available: false }, image_output: { max_images_per_message: 4 } });
      if (url.includes('/chat/threads/')) return json({ thread_id: THREAD, messages: [], next_cursor: null });
      if (url.includes('/chat/runs/')) {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) {
          return sse([
            event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` }),
            event(2, { type: 'RUN_ERROR', code: 'model_error', message: 'provider rejected' }),
          ]);
        }
        return json({ run_id: RUN, status: 'failed', terminal: true, last_seq: 2, events: [] });
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistPage />);
    await sendTurn('Hello stylist');

    expect(await screen.findByText('The reply failed.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(screen.getByText('Hello stylist')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /new chat|new conversation/i })).toBeNull();
    // The normal app banner keeps its single ordinary copy; the provider's own
    // bounded message only appears through the official message error surface.
    expect(screen.getByText('The reply failed.').closest('[role="alert"]'))
      .toHaveTextContent('The reply failed.');

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.queryByText('The reply failed.')).toBeNull());
    await sendTurn('Try again');
    expect(await screen.findByText('Recovered reply.')).toBeInTheDocument();
    expect(posts).toHaveLength(2);
  });

  it('shows the ordinary failed banner on a warm replay of a terminal model_error journal', async () => {
    useChatStore.setState({ thinkingVisible: true, threadId: THREAD, durableRunId: null, turnId: null });
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') {
        return new Response(new ReadableStream({
          start(controller) {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` }))}\n\n`));
            setTimeout(() => controller.error(new TypeError('network connection dropped')), 5);
          },
        }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
      }
      if (url.endsWith('/chat/capabilities')) return json({ image_input: { available: false }, image_output: { max_images_per_message: 4 } });
      if (url.includes('/chat/threads/')) return json({ thread_id: THREAD, messages: [], next_cursor: null });
      if (url.includes('/chat/runs/')) {
        const accept = new Headers(init?.headers).get('accept') ?? '';
        const after = Number(new URL(url).searchParams.get('after_seq'));
        if (accept.includes('text/event-stream')) {
          if (after >= 1) {
            return sse([
              event(2, {
                type: 'RUN_ERROR',
                code: 'model_error',
                message: 'provider stream connection reset: fetch failed while streaming',
              }),
            ]);
          }
          return sse([
            event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` }),
          ]);
        }
        if (after >= 1) {
          return json({ run_id: RUN, status: 'failed', terminal: true, last_seq: 2, events: [] });
        }
        return json({ run_id: RUN, status: 'running', terminal: false, last_seq: 1, events: [] });
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistPage />);
    await sendTurn('Hello stylist');

    expect(await screen.findByText('Connection lost.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));

    expect(await screen.findByText('The reply failed.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(screen.getByText('Hello stylist')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /new chat|new conversation/i })).toBeNull();
  });

  it('shows the ordinary failed banner and no assistant reply on a cold rebuild of a failed run', async () => {
    useChatStore.setState({
      thinkingVisible: true,
      threadId: THREAD,
      durableRunId: RUN,
      turnId: 'turn-1',
    });
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') throw new Error('a cold rebuild must not POST');
      if (url.endsWith('/chat/capabilities')) return json({ image_input: { available: false }, image_output: { max_images_per_message: 4 } });
      if (url.includes('/chat/threads/')) {
        return json({
          thread_id: THREAD,
          messages: [
            { run_id: 'previous-run', message: { id: 'history:previous-run:1', role: 'assistant', content: 'Earlier reply.' } },
          ],
          next_cursor: null,
        });
      }
      if (url.includes('/chat/runs/')) {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) {
          return sse([
            event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` }),
            event(2, {
              type: 'RUN_ERROR',
              code: 'model_error',
              message: 'provider rejected: stream connection fetch failed',
            }),
          ]);
        }
        return json({ run_id: RUN, status: 'failed', terminal: true, last_seq: 2, events: [] });
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistPage />);

    expect(await screen.findByText('The reply failed.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    expect(screen.getByText('Earlier reply.')).toBeInTheDocument();
    expect(document.querySelectorAll('[data-slot="aui_assistant-message-root"]')).toHaveLength(1);
    expect(screen.queryByText(/reasoning_content|provider rejected/i)).toBeNull();
  });

  it('a terminal succeeded run without canonical assistant rows is not rendered as an activated replacement', async () => {
    const REPLACING = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    useChatStore.setState({
      thinkingVisible: true,
      threadId: THREAD,
      durableRunId: REPLACING,
      turnId: 'turn-1',
    });
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'POST') throw new Error('a cold rebuild must not POST');
      if (url.endsWith('/chat/capabilities')) return json({ image_input: { available: false }, image_output: { max_images_per_message: 4 } });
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
      if (url.includes('/chat/runs/')) {
        if (new Headers(init?.headers).get('accept')?.includes('text/event-stream')) {
          return sse([
            event(1, { type: 'RUN_STARTED', threadId: THREAD, runId: `${REPLACING}#1` }),
            event(2, { type: 'TEXT_MESSAGE_START', messageId: 'p1', role: 'assistant' }),
            event(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'p1', delta: 'Unactivated preamble.' }),
            event(4, { type: 'TEXT_MESSAGE_END', messageId: 'p1' }),
            event(5, {
              type: 'RUN_FINISHED', threadId: THREAD, runId: `${REPLACING}#1`, outcome: { type: 'success' },
            }),
          ]);
        }
        return json({ run_id: REPLACING, status: 'succeeded', terminal: true, last_seq: 5, events: [] });
      }
      if (url.endsWith('/chat/approvals')) return json({ approvals: [] });
      throw new Error(`unexpected request: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(<StylistPage />);
    expect(await screen.findByText('Old reply.')).toBeInTheDocument();
    expect(screen.getByText('Old tail.')).toBeInTheDocument();
    expect(screen.queryByText('Unactivated preamble.')).toBeNull();
    expect(await screen.findByText('The reply failed.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });
});
