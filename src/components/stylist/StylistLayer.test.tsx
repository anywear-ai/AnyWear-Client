// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClientProvider } from '@tanstack/react-query';
import { fetchAuthSession, signOut } from 'aws-amplify/auth';

vi.mock('aws-amplify/auth', () => ({ fetchAuthSession: vi.fn(), signOut: vi.fn() }));

import StylistLayerHost from './StylistLayer';
import { queryClient } from '../../lib/queryClient';
import type {
  ChatDeletionReceipt,
  ChatThreadSummary,
} from '../../lib/chat/chat-session-api';
import { useChatCapabilityStore } from '../../store/chatCapabilityStore';
import { useChatLayerStore } from '../../store/chatLayerStore';
import { useChatSessionStore } from '../../store/chatSessionStore';
import { useAuthStore } from '../../store/authStore';
import { resetWidthPolicyForTests } from '../../mobile/widthPolicy';
import { setTestViewportWidth } from '../../test/viewport';
import { performBackAction } from '../../mobile/backCoordinator';
import { resetOverlayRegistryForTests } from '../../mobile/overlayRegistry';
import { dayGroupOf, runStatusLabel } from './chatDirectoryModel';
import { createSessionChatPointerHost } from '../../lib/chat/chat-pointer-host';

const THREAD_A = '11111111-1111-4111-8111-111111111111';
const THREAD_B = '22222222-2222-4222-8222-222222222222';
const RUN_A = '33333333-3333-4333-8333-333333333333';
const SUBJECT_KEY = 'anywear-chat:v4:dGVzdA:subject';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function summary(overrides: Partial<ChatThreadSummary> & { thread_id: string }): ChatThreadSummary {
  return {
    title: 'Chat title',
    title_source: 'auto',
    title_version: 1,
    created_at: '2026-12-22T10:00:00.000Z',
    last_activity_at: new Date().toISOString(),
    latest_run: null,
    ...overrides,
  };
}

interface RequestRecord {
  readonly method: string;
  readonly path: string;
  readonly url: URL;
  readonly body: string | null;
}

interface MockState {
  threads: ChatThreadSummary[];
  details: Record<string, ChatThreadSummary>;
  history: Record<string, { messages: unknown[] }>;
  deletions: ChatDeletionReceipt[];
  detailFailure?: number;
  listFailure?: number;
  listPages?: Array<{ threads: ChatThreadSummary[]; next_cursor: string | null }>;
  showMoreFailure?: boolean;
  onRequest?: (request: RequestRecord) => Response | null | undefined;
}

function installFetch(state: MockState) {
  const calls: RequestRecord[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const method = (init.method ?? 'GET').toUpperCase();
    const path = url.pathname;
    const record: RequestRecord = {
      method,
      path,
      url,
      body: init.body === undefined ? null : String(init.body),
    };
    calls.push(record);
    const custom = state.onRequest?.(record);
    if (custom !== undefined && custom !== null) return custom;
    if (path === '/chat/capabilities') {
      return json({
        image_input: {
          available: false, types: [], max_bytes: 10485760, min_side_px: 64,
          max_side_px: 8192, max_pixels: 50000000, max_images_per_message: 4,
          vision_model_configured: false,
        },
        image_output: { max_images_per_message: 4 },
      });
    }
    if (path === '/chat/threads' && method === 'GET') {
      if (state.listFailure !== undefined) return json({ error: 'temporarily_unavailable' }, state.listFailure);
      const after = url.searchParams.get('after');
      if (state.listPages !== undefined) {
        if (after !== null && state.showMoreFailure === true) {
          state.showMoreFailure = false;
          return json({ error: 'temporarily_unavailable' }, 500);
        }
        const page = after === null ? state.listPages[0] : state.listPages[1];
        return json({ threads: page?.threads ?? [], next_cursor: page?.next_cursor ?? null });
      }
      return json({ threads: state.threads, next_cursor: null });
    }
    const threadMatch = /^\/chat\/threads\/([^/]+)$/.exec(path);
    if (threadMatch !== null && method === 'GET') {
      const id = threadMatch[1]!;
      if (state.detailFailure !== undefined) return json({ error: 'temporarily_unavailable' }, state.detailFailure);
      const detail = state.details[id];
      if (detail === undefined) return json({ error: 'not_found' }, 404);
      return json({ thread: detail });
    }
    const historyMatch = /^\/chat\/threads\/([^/]+)\/tree$/.exec(path);
    if (historyMatch !== null && method === 'GET') {
      const id = historyMatch[1]!;
      const entries = (state.history[id]?.messages ?? []) as Array<{
        run_id?: string;
        message: { id?: string; role?: string };
      }>;
      let previous: string | null = null;
      const nodes = entries.map((entry, index) => {
        const message = entry.message;
        const nodeId = String(message.id ?? `node-${index + 1}`);
        const kind = message.role === 'user' ? 'user' : 'assistant';
        const node = {
          node_id: nodeId,
          parent_id: previous,
          ordinal: String(index + 1),
          run_id: entry.run_id ?? '00000000-0000-4000-8000-000000000000',
          kind,
          payload: {
            version: 1,
            messages: [message],
            ...(kind === 'assistant' ? { status: { type: 'complete', reason: 'unknown' } } : {}),
          },
          created_at: '2026-12-25T00:00:00.000Z',
        };
        previous = nodeId;
        return node;
      });
      const latest = state.details[id]?.latest_run ?? null;
      const resume = latest !== null && !latest.terminal
        ? { run_id: latest.run_id, status: latest.status, last_event_seq: 0 }
        : null;
      return json({
        thread_id: id,
        snapshot_ordinal: String(nodes.length),
        head_id: previous,
        nodes,
        next_cursor: null,
        resume,
      });
    }
    if (path === '/chat/approvals') return json({ approvals: [] });
    if (path.startsWith('/chat/runs/')) {
      const runId = path.split('/')[3] ?? '';
      const accept = new Headers(init.headers).get('accept') ?? '';
      if (accept.includes('text/event-stream')) {
        return new Response(new ReadableStream({
          start(controller) { controller.close(); },
        }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
      }
      return json({
        run_id: runId,
        status: 'running',
        terminal: false,
        last_seq: 0,
        events: [],
        replacement: { version: 1, kind: 'ordinary', target: null },
      });
    }
    if (path === '/chat/deletions' && method === 'GET') {
      return json({ deletions: state.deletions, next_cursor: null });
    }
    throw new Error(`unexpected ${method} ${url.toString()}`);
  });
  vi.stubGlobal('fetch', fetchMock);
  return { calls, fetchMock };
}

function renderLayer() {
  return render(
    <QueryClientProvider client={queryClient}>
      <StylistLayerHost />
    </QueryClientProvider>,
  );
}

function seeded(overrides: Partial<MockState> = {}): MockState {
  const a = summary({ thread_id: THREAD_A, title: 'Alpha chat' });
  const b = summary({
    thread_id: THREAD_B,
    title: 'Beta chat',
    last_activity_at: new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString(),
    latest_run: { run_id: RUN_A, status: 'waiting_approval', terminal: false },
  });
  return {
    threads: [a, b],
    details: { [THREAD_A]: a, [THREAD_B]: b },
    history: {},
    deletions: [],
    ...overrides,
  };
}

async function summon() {
  fireEvent.click(screen.getByRole('button', { name: 'Ask Stylist' }));
  await screen.findByRole('region', { name: 'Stylist' });
}

beforeEach(() => {
  vi.clearAllMocks();
  resetOverlayRegistryForTests();
  localStorage.clear();
  queryClient.clear();
  useChatLayerStore.getState().reset();
  useChatSessionStore.getState().resetInMemory();
  useChatSessionStore.getState().activateSubject(SUBJECT_KEY);
  useChatCapabilityStore.setState({ loaded: true, loading: false, conversationsEnabled: true });
  setTestViewportWidth(1024);
  resetWidthPolicyForTests();
  vi.mocked(fetchAuthSession).mockResolvedValue({
    tokens: { accessToken: { toString: () => 'synthetic-access-token' } },
  } as never);
  vi.mocked(signOut).mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  resetOverlayRegistryForTests();
});

describe('the directory model', () => {
  it('maps latest_run statuses truthfully and leaves success without a badge', () => {
    expect(runStatusLabel('running')).toBe('Working');
    expect(runStatusLabel('waiting_children')).toBe('Working');
    expect(runStatusLabel('waiting_approval')).toBe('Waiting for your approval');
    expect(runStatusLabel('awaiting_grant')).toBe('Sign in again to continue');
    expect(runStatusLabel('failed')).toBe('The last reply failed');
    expect(runStatusLabel('cancelled')).toBe('Stopped');
    expect(runStatusLabel('succeeded')).toBeNull();
    expect(runStatusLabel('succeeded_with_tool_errors')).toBeNull();
    expect(runStatusLabel(null)).toBeNull();
  });

  it('groups activity by local Today / Yesterday / Earlier', () => {
    const now = new Date(2026, 11, 22, 12, 0, 0);
    expect(dayGroupOf(new Date(2026, 11, 22, 9, 0, 0).toISOString(), now)).toBe('Today');
    expect(dayGroupOf(new Date(2026, 11, 21, 23, 0, 0).toISOString(), now)).toBe('Yesterday');
    expect(dayGroupOf(new Date(2026, 11, 20, 23, 0, 0).toISOString(), now)).toBe('Earlier');
    expect(dayGroupOf('not-a-timestamp', now)).toBe('Earlier');
  });
});

describe('summoned Stylist layer — launcher and layer state', () => {
  it('summons from the floating launcher, minimizes to the pill and dismisses back to the launcher', async () => {
    const state = seeded();
    useChatSessionStore.getState().selectThread(THREAD_A);
    installFetch(state);
    renderLayer();

    expect(screen.getByRole('button', { name: 'Ask Stylist' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Stylist' })).toBeNull();
    expect(screen.queryByText('Future context hook · …')).toBeNull();

    await summon();
    expect(await screen.findByText('Alpha chat', { selector: 'h3' })).toBeInTheDocument();
    expect(screen.getByText('Future context hook · …')).toBeInTheDocument();
    const region = screen.getByRole('region', { name: 'Stylist' });
    await waitFor(() => expect(region.contains(document.activeElement)).toBe(true));
    // The chip is a display-only, non-focusable span, never a control.
    const chip = screen.getByText('Future context hook · …');
    expect(chip.tagName).toBe('SPAN');
    expect(chip).not.toHaveAttribute('tabindex');
    expect(screen.queryByRole('button', { name: /Future context hook/ })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Minimize' }));
    expect(useChatLayerStore.getState().phase).toBe('minimized');
    expect(screen.queryByRole('region', { name: 'Stylist' })).toBeNull();
    expect(screen.queryByText('Future context hook · …')).toBeNull();
    const pill = screen.getByRole('button', { name: /^Stylist/ });
    expect(pill).toBeInTheDocument();
    await waitFor(() => expect(document.activeElement).toBe(pill));

    fireEvent.click(screen.getByRole('button', { name: /Stylist/ }));
    expect(useChatLayerStore.getState().phase).toBe('summoned');
    expect(await screen.findByRole('region', { name: 'Stylist' })).toBeVisible();
    expect(screen.getByText('Alpha chat', { selector: 'h3' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(useChatLayerStore.getState().phase).toBe('closed');
    const launcher = screen.getByRole('button', { name: 'Ask Stylist' });
    expect(launcher).toBeInTheDocument();
    await waitFor(() => expect(document.activeElement).toBe(launcher));
    expect(screen.queryByRole('region', { name: 'Stylist' })).toBeNull();
  });

  it('refetches the directory when summoned and keeps the selected thread on reopen', async () => {
    const state = seeded();
    useChatSessionStore.getState().selectThread(THREAD_A);
    const { calls } = installFetch(state);
    renderLayer();
    await summon();
    await screen.findByText('Alpha chat', { selector: 'h3' });
    const firstListReads = calls.filter((call) => call.path === '/chat/threads').length;

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    await summon();
    await waitFor(() => {
      expect(calls.filter((call) => call.path === '/chat/threads').length).toBeGreaterThan(firstListReads);
    });
    expect(screen.getByText('Alpha chat', { selector: 'h3' })).toBeInTheDocument();
    expect(useChatLayerStore.getState().selection).toEqual({ kind: 'thread', id: THREAD_A });
  });
});

describe('conversation directory', () => {
  it('shows date groups, run status and opens the selected thread only, never cancelling another', async () => {
    const state = seeded();
    state.threads = [
      ...state.threads,
      summary({
        thread_id: '44444444-4444-4444-8444-444444444444',
        title: 'Old chat',
        last_activity_at: '2025-01-01T09:00:00.000Z',
      }),
    ];
    useChatSessionStore.getState().selectThread(THREAD_A);
    const { calls } = installFetch(state);
    renderLayer();
    await summon();
    await screen.findByText('Alpha chat', { selector: 'h3' });

    expect(screen.getByText('Today')).toBeInTheDocument();
    expect(screen.getByText('Yesterday')).toBeInTheDocument();
    expect(screen.getByText('Earlier')).toBeInTheDocument();
    expect(screen.getByText('Waiting for your approval')).toBeInTheDocument();
    expect(screen.getByText('Old chat')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /^Beta chat/ }));
    await waitFor(() => {
      expect(screen.getByText('Beta chat', { selector: 'h3' })).toBeInTheDocument();
    });
    expect(calls.some((call) => call.path.includes('/cancel'))).toBe(false);
  });

  it('starts an unsaved New chat draft without a network write and restores composer drafts', async () => {
    const state = seeded();
    useChatSessionStore.getState().selectThread(THREAD_A);
    const { calls } = installFetch(state);
    renderLayer();
    await summon();
    await screen.findByText('Alpha chat', { selector: 'h3' });

    fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
    const input = await screen.findByRole('textbox', { name: 'Message input' });
    expect(screen.getByText('How can I help you today?')).toBeInTheDocument();
    expect(screen.getByText('New chat', { selector: 'h3' })).toBeInTheDocument();
    fireEvent.change(input, { target: { value: 'my unsent draft' } });
    await waitFor(() => {
      const draftId = useChatLayerStore.getState().draftThreadId;
      expect(draftId).not.toBeNull();
      expect(useChatLayerStore.getState().composerDrafts[draftId!]).toBe('my unsent draft');
    });
    expect(calls.some((call) => call.method === 'POST')).toBe(false);

    // Going back to the thread and New chat again keeps the same in-memory draft.
    fireEvent.click(screen.getByRole('button', { name: /^Alpha chat/ }));
    await screen.findByText('Alpha chat', { selector: 'h3' });
    fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
    const again = await screen.findByRole('textbox', { name: 'Message input' });
    await waitFor(() => expect(again).toHaveValue('my unsent draft'));
    expect(calls.some((call) => call.method === 'POST')).toBe(false);
  });

  it('keeps each conversation\'s in-memory composer draft across switching', async () => {
    const state = seeded();
    useChatSessionStore.getState().selectThread(THREAD_A);
    installFetch(state);
    renderLayer();
    await summon();
    await screen.findByText('Alpha chat', { selector: 'h3' });

    fireEvent.change(await screen.findByRole('textbox', { name: 'Message input' }), {
      target: { value: 'alpha unsent' },
    });
    await waitFor(() => {
      expect(useChatLayerStore.getState().composerDrafts[THREAD_A]).toBe('alpha unsent');
    });

    fireEvent.click(screen.getByRole('button', { name: /^Beta chat/ }));
    await screen.findByText('Beta chat', { selector: 'h3' });
    fireEvent.change(await screen.findByRole('textbox', { name: 'Message input' }), {
      target: { value: 'beta unsent' },
    });
    await waitFor(() => {
      expect(useChatLayerStore.getState().composerDrafts[THREAD_B]).toBe('beta unsent');
    });

    fireEvent.click(screen.getByRole('button', { name: /^Alpha chat/ }));
    await screen.findByText('Alpha chat', { selector: 'h3' });
    await waitFor(() => {
      expect(screen.getByRole('textbox', { name: 'Message input' })).toHaveValue('alpha unsent');
    });
    fireEvent.click(screen.getByRole('button', { name: /^Beta chat/ }));
    await screen.findByText('Beta chat', { selector: 'h3' });
    await waitFor(() => {
      expect(screen.getByRole('textbox', { name: 'Message input' })).toHaveValue('beta unsent');
    });
  });

  it('loads the next page with Show more, de-duplicates by thread_id and reports a Show more failure distinctly', async () => {
    const state = seeded();
    const gamma = summary({
      thread_id: '44444444-4444-4444-8444-444444444444',
      title: 'Gamma chat',
      last_activity_at: '2025-06-01T09:00:00.000Z',
    });
    state.details[gamma.thread_id] = gamma;
    state.listPages = [
      { threads: [state.threads[0]!], next_cursor: 'cursor-1' },
      { threads: [state.threads[0]!, state.threads[1]!, gamma], next_cursor: null },
    ];
    state.showMoreFailure = true;
    useChatSessionStore.getState().selectThread(THREAD_A);
    const { calls } = installFetch(state);
    renderLayer();
    await summon();
    await screen.findByText('Alpha chat', { selector: 'h3' });
    await waitFor(() => expect(screen.getAllByText('Alpha chat').length).toBe(2)); // row + heading, exactly once in rows
    expect(screen.queryByText('Beta chat')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
    expect(await screen.findByText('Couldn\'t load more chats.')).toBeInTheDocument();
    expect(screen.queryByText('Beta chat')).toBeNull();
    expect(screen.queryByText('Couldn\'t refresh chats.')).toBeNull();
    const loadMoreAlert = screen.getByText('Couldn\'t load more chats.').closest('[role="alert"]');
    fireEvent.click(within(loadMoreAlert as HTMLElement).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.getByText('Beta chat')).toBeInTheDocument());
    expect(screen.getByText('Gamma chat')).toBeInTheDocument();
    // The duplicated Alpha row across the two pages renders once.
    expect(screen.getAllByText('Alpha chat')).toHaveLength(2);
    expect(calls.some((call) => call.url.searchParams.get('after') === 'cursor-1')).toBe(true);
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
  });

  it('opens a fresh draft on an empty list and shows a failed list read with Retry instead of empty', async () => {
    const empty = seeded({ threads: [], details: {}, history: {} });
    installFetch(empty);
    const view = renderLayer();
    await summon();
    expect(await screen.findByText('No chats yet')).toBeInTheDocument();
    expect(await screen.findByRole('heading', { level: 3, name: 'New chat' })).toBeInTheDocument();
    expect(await screen.findByText('How can I help you today?')).toBeInTheDocument();
    view.unmount();
    cleanup();
    useChatLayerStore.getState().reset();
    useChatSessionStore.getState().selectThread(null);

    const failed = seeded();
    failed.listFailure = 500;
    installFetch(failed);
    renderLayer();
    await summon();
    expect((await screen.findAllByText('Couldn\'t load your chats.')).length).toBeGreaterThan(0);
    expect(screen.queryByText('No chats yet')).toBeNull();
    failed.listFailure = undefined;
    fireEvent.click(screen.getAllByRole('button', { name: 'Retry' })[0]!);
    await waitFor(() => expect(screen.queryByText('Couldn\'t load your chats.')).toBeNull());
    expect(await screen.findByText('Alpha chat')).toBeInTheDocument();
  });

  it('clears the row and shows the explicit missing state when the selected detail returns 404', async () => {
    const state = seeded();
    state.threads = state.threads.filter((thread) => thread.thread_id !== THREAD_A);
    delete state.details[THREAD_A];
    useChatSessionStore.getState().selectThread(THREAD_A);
    installFetch(state);
    renderLayer();
    await summon();
    expect(await screen.findByText('This chat is no longer available.')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'New chat' }).length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: 'Back to chats' })).toBeInTheDocument();
    expect(useChatSessionStore.getState().selectedThreadId).toBeNull();
    expect(useChatSessionStore.getState().pointers[THREAD_A]).toBeUndefined();
    expect(screen.queryByRole('button', { name: /^Alpha chat/ })).toBeNull();
  });

  it('shows the explicit missing state when a clicked list row detail returns 404', async () => {
    const state = seeded();
    delete state.details[THREAD_B];
    state.onRequest = (request) => {
      if (request.method === 'GET' && request.path === `/chat/threads/${THREAD_B}`) {
        state.threads = state.threads.filter((thread) => thread.thread_id !== THREAD_B);
      }
      return undefined;
    };
    installFetch(state);
    renderLayer();
    await summon();
    await screen.findByRole('heading', { level: 3, name: 'Alpha chat' });
    fireEvent.click(screen.getByRole('button', { name: /^Beta chat/ }));
    expect(await screen.findByText('This chat is no longer available.')).toBeInTheDocument();
    await waitFor(() => expect(useChatLayerStore.getState().missingThreadId).toBe(THREAD_B));
    expect(useChatLayerStore.getState().selection).toBeNull();
    expect(useChatSessionStore.getState().selectedThreadId).toBeNull();
    expect(screen.queryByText('Loading this chat…')).toBeNull();
    expect(screen.queryByRole('heading', { level: 3, name: 'Alpha chat' })).toBeNull();
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Beta chat/ })).toBeNull());
  });

  it('applies the server latest_run to the recovery pointer before mounting the runtime', async () => {
    const state = seeded();
    const running = { run_id: RUN_A, status: 'running', terminal: false };
    state.details[THREAD_A] = { ...state.details[THREAD_A]!, latest_run: running };
    state.threads[0] = { ...state.threads[0]!, latest_run: running };
    useChatSessionStore.getState().selectThread(THREAD_A);
    const { calls } = installFetch(state);
    renderLayer();
    await summon();
    await waitFor(() => {
      expect(useChatSessionStore.getState().pointers[THREAD_A]?.durableRunId).toBe(RUN_A);
    });
    await waitFor(() => {
      expect(calls.some((call) => call.path === `/chat/runs/${RUN_A}/events`)).toBe(true);
    });
    expect(useChatLayerStore.getState().pointerReadyThreadId).toBe(THREAD_A);
    expect(calls.some((call) => call.path.includes('/cancel'))).toBe(false);
  });

  it('renames inline with a version CAS and surfaces a 409 conflict without overwriting', async () => {
    const state = seeded();
    useChatSessionStore.getState().selectThread(THREAD_A);
    let patchCount = 0;
    state.onRequest = (request) => {
      if (request.method === 'PATCH' && request.path === `/chat/threads/${THREAD_A}`) {
        patchCount += 1;
        expect(JSON.parse(request.body ?? '{}')).toEqual({
          title: 'Gamma chat',
          expected_title_version: patchCount === 1 ? 1 : 4,
        });
        if (patchCount === 1) {
          const current = summary({ thread_id: THREAD_A, title: 'Other device title', title_version: 4 });
          state.details[THREAD_A] = current;
          return json({ error: 'title_conflict', thread: current }, 409);
        }
        const updated = summary({ thread_id: THREAD_A, title: 'Gamma chat', title_version: 5, title_source: 'manual' });
        state.details[THREAD_A] = updated;
        state.threads = state.threads.map((thread) => (thread.thread_id === THREAD_A ? updated : thread));
        return json({ thread: updated });
      }
      return null;
    };
    installFetch(state);
    renderLayer();
    await summon();
    await screen.findByText('Alpha chat', { selector: 'h3' });

    const trigger = screen.getByRole('button', { name: 'Chat actions for Alpha chat' });
    fireEvent.click(trigger);
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Rename' }));
    const input = await screen.findByRole('textbox', { name: 'Chat title' });
    fireEvent.change(input, { target: { value: 'Gamma chat' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Title changed on another device')).toBeInTheDocument();
    expect(screen.getByText('Current title: Other device title')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.getAllByText('Gamma chat').length).toBeGreaterThan(0));
    expect(screen.queryByRole('textbox', { name: 'Chat title' })).toBeNull();
    expect(patchCount).toBe(2);
  });

  it('rejects an empty inline title without any request', async () => {
    const state = seeded();
    useChatSessionStore.getState().selectThread(THREAD_A);
    const { calls } = installFetch(state);
    renderLayer();
    await summon();
    await screen.findByText('Alpha chat', { selector: 'h3' });
    fireEvent.click(screen.getByRole('button', { name: 'Chat actions for Alpha chat' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Rename' }));
    const input = await screen.findByRole('textbox', { name: 'Chat title' });
    fireEvent.change(input, { target: { value: '   ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Enter a chat title.')).toBeInTheDocument();
    expect(calls.some((call) => call.method === 'PATCH')).toBe(false);
  });

  it('confirms delete only in the official Dialog and sends nothing on cancel or Escape', async () => {
    const state = seeded();
    useChatSessionStore.getState().selectThread(THREAD_A);
    const { calls } = installFetch(state);
    renderLayer();
    await summon();
    await screen.findByText('Alpha chat', { selector: 'h3' });

    fireEvent.click(screen.getByRole('button', { name: 'Chat actions for Beta chat' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('Beta chat');
    expect(dialog).toHaveTextContent('Delete this chat?');
    expect(dialog).toHaveTextContent('will be removed from your chats on all your signed-in devices and can’t be reopened');
    expect(dialog).toHaveTextContent('A reply is still in progress or waiting for you. Deleting will stop it and discard any pending approval.');
    expect(dialog).toHaveTextContent('Messages and reply history are removed from AnyWear’s chat records.');
    expect(dialog).toHaveTextContent('Limited internal safety and audit records may be kept.');
    expect(dialog).toHaveTextContent('Uploaded images, wardrobe items and actions that already completed are not deleted or undone.');
    expect(dialog).toHaveTextContent('If cleanup doesn’t finish, a notice with Retry will appear in Chats.');
    expect(dialog).not.toHaveTextContent('permanently erased');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls.some((call) => call.method === 'DELETE')).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Chat actions for Beta chat' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    await screen.findByRole('dialog');
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls.some((call) => call.method === 'DELETE')).toBe(false);

    state.onRequest = (request) => {
      if (request.method === 'DELETE' && request.path === `/chat/threads/${THREAD_B}`) {
        state.threads = state.threads.filter((thread) => thread.thread_id !== THREAD_B);
        delete state.details[THREAD_B];
        return json({
          thread_id: THREAD_B,
          deleted: true,
          deleted_at: '2026-12-22T12:00:00.000Z',
          outcome: 'deleted',
          cleanup: { state: 'pending_cleanup', retryable: false, next_retry_at: '2026-12-22T12:00:05.000Z' },
        });
      }
      return null;
    };
    fireEvent.click(screen.getByRole('button', { name: 'Chat actions for Beta chat' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    await screen.findByRole('dialog');
    fireEvent.click(screen.getByRole('button', { name: 'Delete chat' }));
    await waitFor(() => {
      expect(screen.getByText('Chat deleted. Uploaded images and wardrobe items were not deleted.')).toBeInTheDocument();
    });
    expect(calls.filter((call) => call.method === 'DELETE')).toHaveLength(1);
    await waitFor(() => expect(screen.queryByText('Beta chat')).toBeNull());
  });

  it('shows cleanup receipts from the footer and retries only a failed receipt', async () => {
    const state = seeded();
    useChatSessionStore.getState().selectThread(THREAD_A);
    state.deletions = [{
      thread_id: THREAD_B,
      deleted_at: '2026-12-22T12:00:00.000Z',
      cleanup: { state: 'failed', retryable: true, next_retry_at: '2026-12-22T12:00:05.000Z' },
    }];
    let retried = false;
    state.onRequest = (request) => {
      if (request.method === 'POST' && request.path === `/chat/deletions/${THREAD_B}/retry`) {
        retried = true;
        state.deletions = [{
          thread_id: THREAD_B,
          deleted_at: '2026-12-22T12:00:00.000Z',
          cleanup: { state: 'pending_cleanup', retryable: false, next_retry_at: '2026-12-22T12:00:01.000Z' },
        }];
        return json({
          deletion: state.deletions[0],
        });
      }
      return null;
    };
    const { calls } = installFetch(state);
    renderLayer();
    await summon();
    await screen.findByText('Alpha chat', { selector: 'h3' });

    fireEvent.click(screen.getByRole('button', { name: 'Cleanup issues' }));
    expect(await screen.findByText('Cleanup failed')).toBeInTheDocument();
    expect(screen.getByText('Deleted chat')).toBeInTheDocument();
    expect(screen.queryByText('Beta chat')).toBeNull();
    // No open/restore action and no title/content are exposed by a receipt.
    fireEvent.click(screen.getByRole('button', { name: 'Retry cleanup' }));
    await waitFor(() => expect(retried).toBe(true));
    expect(await screen.findByText('Cleanup pending')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry cleanup' })).toBeNull();
    expect(calls.filter((call) => call.method === 'POST')).toHaveLength(1);
  });
});

describe('the native transcript affordances', () => {
  it('renders the official Edit and Reload actions and hides BranchPicker for a single branch', async () => {
    const state = seeded();
    state.history[THREAD_A] = {
      messages: [
        { run_id: '99999999-9999-4999-8999-999999999999', message: { id: 'history:1', role: 'user', content: 'What should I wear?' } },
        { run_id: '99999999-9999-4999-8999-999999999999', message: { id: 'history:2', role: 'assistant', content: 'A warm coat.' } },
      ],
    };
    useChatSessionStore.getState().selectThread(THREAD_A);
    installFetch(state);
    renderLayer();
    await summon();
    expect(await screen.findByText('A warm coat.')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Copy' }).length).toBeGreaterThan(0);

    // The official Edit action bar is revealed by hovering the user message on
    // desktop (the phone call site uses autohide="never").
    const userRoot = document.querySelector<HTMLElement>('[data-slot="aui_user-message-root"]');
    expect(userRoot).not.toBeNull();
    fireEvent.mouseEnter(userRoot!);
    expect(screen.getAllByRole('button', { name: 'Edit' }).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'Refresh' })).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Reload' }).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'Previous' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Next' })).toBeNull();
    expect(screen.getAllByRole('button', { name: 'More' }).length).toBeGreaterThan(0);
    expect(screen.queryByText('Export as Markdown')).toBeNull();
    expect(document.querySelector('.aui-branch-picker-root')).toBeNull();
    expect(document.querySelector('.aui-user-action-edit')).not.toBeNull();
    expect(screen.queryByText(/temporarily hidden/)).toBeNull();
  });
});

describe('legacy pointer adoption and auth/subject state', () => {
  it('adopts a verified legacy pointer, keeps durableRunId only when the latest run matches, and never turnId', async () => {
    localStorage.setItem('anywear-chat', JSON.stringify({
      state: {
        thinkingVisible: true,
        threadId: THREAD_A,
        durableRunId: RUN_A,
        turnId: 'legacy-turn',
      },
      version: 3,
    }));
    const a = summary({
      thread_id: THREAD_A,
      title: 'Legacy chat',
      latest_run: { run_id: RUN_A, status: 'running', terminal: false },
    });
    const state = seeded({
      threads: [a],
      details: { [THREAD_A]: a },
      history: {},
    });
    installFetch(state);
    renderLayer();

    await waitFor(() => {
      expect(localStorage.getItem('anywear-chat')).toBeNull();
      expect(useChatSessionStore.getState().selectedThreadId).toBe(THREAD_A);
    });
    expect(useChatSessionStore.getState().pointers[THREAD_A]).toEqual({
      durableRunId: RUN_A,
      turnId: null,
    });
  });

  it('disposes a legacy pointer whose thread read is 404 and keeps it on a 5xx for Retry', async () => {
    localStorage.setItem('anywear-chat', JSON.stringify({
      state: { threadId: THREAD_B, durableRunId: RUN_A, turnId: 'legacy-turn' },
      version: 3,
    }));
    const state = seeded();
    state.detailFailure = 404;
    installFetch(state);
    const first = renderLayer();
    await waitFor(() => {
      expect(localStorage.getItem('anywear-chat')).toBeNull();
      expect(useChatLayerStore.getState().legacyAdoption).toBe('done');
    });
    expect(useChatSessionStore.getState().selectedThreadId).toBeNull();
    first.unmount();

    // A transient failure keeps the pointer for Retry and never mints a draft.
    useChatLayerStore.getState().reset();
    localStorage.setItem('anywear-chat', JSON.stringify({
      state: { threadId: THREAD_A, durableRunId: null, turnId: null },
      version: 3,
    }));
    state.detailFailure = 503;
    renderLayer();
    await waitFor(() => expect(useChatLayerStore.getState().legacyAdoption).toBe('failed'));
    expect(localStorage.getItem('anywear-chat')).not.toBeNull();
    expect(useChatSessionStore.getState().selectedThreadId).toBeNull();
    await summon();
    expect(await screen.findByText('We couldn\'t check your saved chat.')).toBeInTheDocument();
    state.detailFailure = undefined;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => {
      expect(useChatLayerStore.getState().legacyAdoption).toBe('done');
      expect(useChatSessionStore.getState().selectedThreadId).toBe(THREAD_A);
    });
  });
});

describe('confirmed session end', () => {
  it('runs the single reset boundary on a 401 session-route read without sending any cancel', async () => {
    const state = seeded();
    state.listFailure = 401;
    useChatSessionStore.getState().selectThread(THREAD_A);
    useChatLayerStore.setState({ phase: 'closed', everOpened: false });
    useAuthStore.setState({ isAuthenticated: true, isSigningOut: false, logoutError: null });
    const { calls } = installFetch(state);
    renderLayer();
    fireEvent.click(screen.getByRole('button', { name: 'Ask Stylist' }));

    await waitFor(() => expect(useAuthStore.getState().isAuthenticated).toBe(false));
    expect(vi.mocked(signOut)).toHaveBeenCalledTimes(1);
    expect(useChatSessionStore.getState().subjectKey).toBeNull();
    expect(useChatSessionStore.getState().selectedThreadId).toBeNull();
    expect(useChatSessionStore.getState().pointers).toEqual({});
    expect(useChatLayerStore.getState().phase).toBe('closed');
    expect(useChatLayerStore.getState().everOpened).toBe(false);
    expect(useChatLayerStore.getState().composerDrafts).toEqual({});
    expect(localStorage.getItem(SUBJECT_KEY)).toBeNull();
    expect(localStorage.getItem('anywear-chat')).toBeNull();
    // The reset boundary never cancels a server run or sends a new chat turn.
    expect(calls.some((call) => call.path.includes('/cancel'))).toBe(false);
    expect(calls.some((call) => call.path.startsWith('/chat/runs'))).toBe(false);
    expect(calls.some((call) => call.method === 'POST')).toBe(false);
  });
});

describe('draft admission store feedback (#517 second-turn regression)', () => {
  it('turns a draft into the list-backed selection from a React snapshot without re-entrant store recursion', async () => {
    const empty = seeded({ threads: [], details: {}, history: {} });
    installFetch(empty);
    renderLayer();
    await summon();
    await screen.findByRole('heading', { level: 3, name: 'New chat' });
    const draftId = useChatLayerStore.getState().draftThreadId;
    expect(draftId).not.toBeNull();

    // RUN_STARTED writes the durable pointer into the same subject store.
    act(() => {
      useChatSessionStore.getState().setThreadPointer(draftId as string, { durableRunId: RUN_A });
    });

    await waitFor(() => {
      expect(useChatLayerStore.getState().selection).toEqual({ kind: 'thread', id: draftId });
      expect(useChatLayerStore.getState().pointerReadyThreadId).toBe(draftId);
    });
    expect(useChatSessionStore.getState().pointers[draftId as string]?.durableRunId).toBe(RUN_A);
    expect(useChatLayerStore.getState().composerDrafts).toEqual({});
  });
});

describe('New chat draft is not a missing conversation (#549 review)', () => {
  const RUN_DRAFT = '55555555-5555-4555-8555-555555555555';

  function draftReplyStream(threadId: string): Response {
    const encoder = new TextEncoder();
    const frames = [
      { type: 'RUN_STARTED', threadId, runId: `${RUN_DRAFT}#1` },
      { type: 'TEXT_MESSAGE_START', messageId: 'draft-reply', role: 'assistant' },
      { type: 'TEXT_MESSAGE_CONTENT', messageId: 'draft-reply', delta: 'First reply' },
      { type: 'TEXT_MESSAGE_END', messageId: 'draft-reply' },
      { type: 'RUN_FINISHED', threadId, runId: `${RUN_DRAFT}#1`, outcome: { type: 'success' } },
    ];
    return new Response(new ReadableStream({
      start(controller) {
        frames.forEach((payload, index) => {
          controller.enqueue(encoder.encode(
            `data: ${JSON.stringify({ ...payload, metadata: { anywear: { seq: index + 1 } } })}\n\n`,
          ));
        });
        controller.close();
      },
    }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
  }

  it('turns a tree 404 for a client-minted draft into an empty composer whose first send admits the draft', async () => {
    const state = seeded();
    let draftId: string | null = null;
    let admitted = false;
    let postBody: Record<string, unknown> | null = null;
    state.onRequest = (request) => {
      if (request.method === 'GET' && request.path === `/chat/threads/${draftId}/tree`) {
        return json({ error: 'not_found' }, 404);
      }
      if (request.method === 'GET' && request.path === `/chat/threads/${draftId}`) {
        if (!admitted || draftId === null) return json({ error: 'not_found' }, 404);
        return json({
          thread: summary({
            thread_id: draftId,
            title: 'New draft chat',
            latest_run: { run_id: RUN_DRAFT, status: 'succeeded', terminal: true },
          }),
        });
      }
      if (request.method === 'POST' && request.path === '/chat') {
        admitted = true;
        postBody = JSON.parse(request.body ?? '{}') as Record<string, unknown>;
        return draftReplyStream(draftId as string);
      }
      return undefined;
    };
    const { calls, fetchMock } = installFetch(state);
    const view = renderLayer();
    await summon();
    fireEvent.click(screen.getByRole('button', { name: 'New chat' }));
    draftId = useChatLayerStore.getState().draftThreadId;
    expect(draftId).not.toBeNull();

    // The draft host is stable with isDraft:true; hasConversation must be false
    // before admission and true once the admitted run pointer exists.
    const stableDraftHost = createSessionChatPointerHost(draftId!, { isDraft: true });
    expect(stableDraftHost.hasConversation()).toBe(false);

    const input = await screen.findByRole('textbox', { name: 'Message input' });
    // The production tree history adapter hit the draft's tree route and got
    // 404. It must not mark the draft missing or show the missing state.
    await waitFor(() => expect(calls.some(
      (call) => call.method === 'GET' && call.path === `/chat/threads/${draftId}/tree`,
    )).toBe(true));
    await waitFor(() => expect(useChatLayerStore.getState().draftThreadId).toBe(draftId));
    expect(screen.queryByText('This chat is no longer available.')).toBeNull();
    expect(screen.queryByRole('heading', { level: 3, name: 'Chat unavailable' })).toBeNull();
    expect(useChatLayerStore.getState().missingThreadId).toBeNull();

    fireEvent.change(input, { target: { value: 'My first draft message' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(await screen.findByText('First reply')).toBeInTheDocument();
    expect(postBody).not.toBeNull();
    expect(postBody).toMatchObject({ threadId: draftId });
    expect((postBody as unknown as { forwardedProps: { turnId?: string } }).forwardedProps.turnId).toBeTruthy();
    const postCall = fetchMock.mock.calls.find(([, init]) => init?.method === 'POST');
    expect(new Headers(postCall?.[1]?.headers).get('x-anywear-client-version')).toBe('25');

    // The draft became the list-backed thread; the same id is now a persisted
    // conversation and the stable draft host answers true.
    await waitFor(() => {
      expect(useChatLayerStore.getState().selection).toEqual({ kind: 'thread', id: draftId });
    });
    expect(useChatLayerStore.getState().draftThreadId).toBeNull();
    expect(useChatLayerStore.getState().missingThreadId).toBeNull();
    expect(useChatSessionStore.getState().selectedThreadId).toBe(draftId);
    expect(stableDraftHost.hasConversation()).toBe(true);

    // A later persisted reload of that id uses the tree: the same 404 now
    // reports the missing conversation instead of an empty draft.
    view.unmount();
    cleanup();
    renderLayer();
    expect(await screen.findByText('This chat is no longer available.')).toBeInTheDocument();
    await waitFor(() => expect(useChatLayerStore.getState().missingThreadId).toBe(draftId));
  });

  it('still marks a persisted thread missing when its tree read returns 404', async () => {
    const state = seeded();
    useChatSessionStore.getState().selectThread(THREAD_A);
    state.onRequest = (request) => {
      if (request.method === 'GET' && request.path === `/chat/threads/${THREAD_A}/tree`) {
        return json({ error: 'not_found' }, 404);
      }
      return undefined;
    };
    const { calls } = installFetch(state);
    renderLayer();
    await summon();
    expect(await screen.findByText('This chat is no longer available.')).toBeInTheDocument();
    await waitFor(() => expect(useChatLayerStore.getState().missingThreadId).toBe(THREAD_A));
    expect(useChatSessionStore.getState().selectedThreadId).toBeNull();
    expect(calls.some((call) => call.path === `/chat/threads/${THREAD_A}/tree`)).toBe(true);
  });
});

describe('phone layer and keyboard order', () => {
  it('opens HistoryView inside the layer with Back to chat and Escape returns step by step', async () => {
    setTestViewportWidth(390);
    resetWidthPolicyForTests();
    const state = seeded();
    useChatSessionStore.getState().selectThread(THREAD_A);
    installFetch(state);
    renderLayer();

    fireEvent.click(screen.getByRole('button', { name: 'Ask Stylist' }));
    await screen.findByRole('region', { name: 'Stylist' });
    await screen.findByText('Alpha chat', { selector: 'h3' });
    // The phone header carries the history / New chat / minimize / dismiss controls.
    expect(screen.getByRole('button', { name: 'History' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Minimize' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Dismiss' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'History' }));
    expect(await screen.findByRole('button', { name: 'Back to chat' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cleanup issues' })).toBeInTheDocument();
    expect(useChatLayerStore.getState().historyOpen).toBe(true);

    // Escape leaves the history view first, keeping the layer summoned.
    fireEvent.keyDown(document.body, { key: 'Escape' });
    await waitFor(() => expect(useChatLayerStore.getState().historyOpen).toBe(false));
    expect(useChatLayerStore.getState().phase).toBe('summoned');

    // A second Escape dismisses the layer.
    fireEvent.keyDown(document.body, { key: 'Escape' });
    await waitFor(() => expect(useChatLayerStore.getState().phase).toBe('closed'));
    expect(screen.getByRole('button', { name: 'Ask Stylist' })).toBeInTheDocument();
  });

  it('Escape cancels an inline rename first and only closes the layer afterwards', async () => {
    const state = seeded();
    useChatSessionStore.getState().selectThread(THREAD_A);
    const { calls } = installFetch(state);
    renderLayer();
    await summon();
    await screen.findByText('Alpha chat', { selector: 'h3' });

    fireEvent.click(screen.getByRole('button', { name: 'Chat actions for Alpha chat' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Rename' }));
    await screen.findByRole('textbox', { name: 'Chat title' });
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Chat title' })).toBeNull());
    expect(useChatLayerStore.getState().phase).toBe('summoned');
    expect(calls.some((call) => call.method === 'PATCH')).toBe(false);

    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await waitFor(() => expect(useChatLayerStore.getState().phase).toBe('closed'));
  });

  it('Android Back through the registered layer handler follows menu → Dialog → rename → history → dismiss → route one step at a time', async () => {
    setTestViewportWidth(390);
    resetWidthPolicyForTests();
    const state = seeded();
    useChatSessionStore.getState().selectThread(THREAD_A);
    const { calls } = installFetch(state);
    renderLayer();
    fireEvent.click(screen.getByRole('button', { name: 'Ask Stylist' }));
    await screen.findByRole('region', { name: 'Stylist' });
    await screen.findByText('Alpha chat', { selector: 'h3' });

    const popRoute = vi.fn(() => true);
    const exitApp = vi.fn(async () => undefined);
    const back = () => performBackAction({ popRoute, exitApp });
    const hrefBefore = window.location.href;
    const historyLengthBefore = window.history.length;
    const selectionBefore = useChatLayerStore.getState().selection;
    expect(selectionBefore).toEqual({ kind: 'thread', id: THREAD_A });
    const historyBefore = { ...useChatSessionStore.getState().pointers };

    fireEvent.click(screen.getByRole('button', { name: 'History' }));
    expect(await screen.findByRole('button', { name: 'Back to chat' })).toBeInTheDocument();
    expect(useChatLayerStore.getState().historyOpen).toBe(true);

    // 1. The open row menu (the real transient registration in ChatDirectory) consumes Back.
    fireEvent.click(screen.getByRole('button', { name: 'Chat actions for Alpha chat' }));
    await screen.findByRole('menuitem', { name: 'Rename' });
    expect(useChatLayerStore.getState().openMenuThreadId).toBe(THREAD_A);
    await act(async () => { expect(await back()).toBe('transient'); });
    await waitFor(() => expect(screen.queryByRole('menuitem', { name: 'Rename' })).toBeNull());
    expect(useChatLayerStore.getState()).toMatchObject({
      phase: 'summoned', historyOpen: true, renamingThreadId: null, openMenuThreadId: null,
    });
    expect(useChatLayerStore.getState().selection).toBe(selectionBefore);
    expect(popRoute).not.toHaveBeenCalled();
    expect(exitApp).not.toHaveBeenCalled();

    // 2. The official Delete chat Dialog (real controlled-overlay registration) consumes Back.
    fireEvent.click(screen.getByRole('button', { name: 'Chat actions for Alpha chat' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Delete' }));
    await screen.findByRole('dialog');
    await waitFor(() => expect(screen.queryByRole('menuitem', { name: 'Rename' })).toBeNull());
    await act(async () => { expect(await back()).toBe('controlled'); });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(useChatLayerStore.getState()).toMatchObject({
      phase: 'summoned', historyOpen: true, renamingThreadId: null,
    });
    expect(useChatLayerStore.getState().selection).toBe(selectionBefore);
    expect(calls.some((call) => call.method === 'DELETE')).toBe(false);
    expect(popRoute).not.toHaveBeenCalled();

    // 3. Inline rename open: Back cancels only the rename, consumes the event, returns
    //    focus to the row action that opened it, and sends no PATCH.
    fireEvent.click(screen.getByRole('button', { name: 'Chat actions for Alpha chat' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Rename' }));
    expect(await screen.findByRole('textbox', { name: 'Chat title' })).toBeInTheDocument();
    expect(useChatLayerStore.getState().renamingThreadId).toBe(THREAD_A);
    await act(async () => { expect(await back()).toBe('layer'); });
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Chat title' })).toBeNull());
    expect(useChatLayerStore.getState()).toMatchObject({
      phase: 'summoned', historyOpen: true, renamingThreadId: null,
    });
    expect(useChatLayerStore.getState().selection).toBe(selectionBefore);
    expect(calls.some((call) => call.method === 'PATCH')).toBe(false);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Chat actions for Alpha chat' })).toHaveFocus());
    expect(popRoute).not.toHaveBeenCalled();

    // 4. Phone HistoryView open: Back returns to the retained chat and focuses its heading.
    await act(async () => { expect(await back()).toBe('layer'); });
    await waitFor(() => expect(useChatLayerStore.getState().historyOpen).toBe(false));
    expect(useChatLayerStore.getState()).toMatchObject({ phase: 'summoned' });
    expect(useChatLayerStore.getState().selection).toBe(selectionBefore);
    await waitFor(() => expect(screen.getByRole('heading', { level: 3, name: 'Alpha chat' })).toHaveFocus());
    expect(popRoute).not.toHaveBeenCalled();

    // 5. Summoned chat: Back dismisses the layer to the unchanged Workbench and focuses the launcher.
    await act(async () => { expect(await back()).toBe('layer'); });
    await waitFor(() => expect(useChatLayerStore.getState().phase).toBe('closed'));
    expect(screen.getByRole('button', { name: 'Ask Stylist' })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Ask Stylist' })).toHaveFocus());
    expect(useChatLayerStore.getState().selection).toBe(selectionBefore);
    expect(popRoute).not.toHaveBeenCalled();
    expect(exitApp).not.toHaveBeenCalled();

    // 6. After close the layer callback is unregistered, so the next Back reaches the
    //    existing Workbench route order. No layer step popped or replaced a route.
    await act(async () => { expect(await back()).toBe('route'); });
    expect(popRoute).toHaveBeenCalledTimes(1);
    expect(exitApp).not.toHaveBeenCalled();
    expect(window.location.href).toBe(hrefBefore);
    expect(window.history.length).toBe(historyLengthBefore);
    expect(useChatSessionStore.getState().pointers).toEqual(historyBefore);
    expect(calls.some((call) => call.method === 'PATCH' || call.method === 'DELETE')).toBe(false);
  });
});
