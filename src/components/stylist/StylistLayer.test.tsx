// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('aws-amplify/auth', () => ({
  fetchAuthSession: vi.fn(async () => ({ tokens: { accessToken: { toString: () => 'token' } } })),
}));

import StylistLayerHost from './StylistLayer';
import { useChatLayerStore } from '../../store/chatLayerStore';
import { useChatCapabilityStore } from '../../store/chatCapabilityStore';
import { useChatSessionStore } from '../../store/chatSessionStore';
import { checkpointMemoryGate } from '../../lib/chat/capabilities';
import { setTestViewportWidth } from '../../test/viewport';

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
}

function renderHost() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <StylistLayerHost />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  localStorage.clear();
  useChatLayerStore.getState().reset();
  useChatSessionStore.getState().resetInMemory();
  useChatCapabilityStore.getState().reset();
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
    const url = String(input);
    if (url.includes('/chat/threads')) return json({ threads: [], next_cursor: null });
    if (url.includes('/chat/actions/open-summaries')) return json({ open: [] });
    return json({});
  }));
});

afterEach(() => {
  cleanup();
  setTestViewportWidth(1024);
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('StylistLayerHost — checkpoint_memory capability gate', () => {
  it('opens the layer with the honest unavailable state and no composer when checkpoint_memory is missing', async () => {
    useChatCapabilityStore.setState({ loaded: true, loading: false, conversationsEnabled: true, checkpointMemoryGate: 'unavailable' });
    renderHost();
    fireEvent.click(screen.getByRole('button', { name: /Ask Stylist/ }));
    expect(await screen.findByText('Stylist is unavailable')).toBeInTheDocument();
    expect(screen.queryByLabelText('Message input')).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('shows the update-required state when the compiled Client is below the checkpoint_memory minimum', async () => {
    useChatCapabilityStore.setState({ loaded: true, loading: false, conversationsEnabled: true, checkpointMemoryGate: 'update-required' });
    renderHost();
    fireEvent.click(screen.getByRole('button', { name: /Ask Stylist/ }));
    expect(await screen.findByText('Update the app to keep using Stylist.')).toBeInTheDocument();
    expect(screen.queryByLabelText('Message input')).toBeNull();
  });

  it('refuses an old fence-producing Agent without structured_proposals with the unavailable notice and no composer', async () => {
    const oldAgentCapabilities = {
      chat_protocol: 'durable-checkpoint-v1',
      min_client_version: 28,
      durable_checkpoint: { version: 1, min_client_version: 28 },
      checkpoint_memory: { version: 1, min_client_version: 28 },
      conversations: { version: 1, enabled: true },
    };
    const gate = checkpointMemoryGate(oldAgentCapabilities, 28);
    expect(gate).toBe('unavailable');
    useChatCapabilityStore.setState({
      loaded: true, loading: false, conversationsEnabled: true, checkpointMemoryGate: gate,
    });
    renderHost();
    fireEvent.click(screen.getByRole('button', { name: /Ask Stylist/ }));
    expect(await screen.findByText('Stylist is unavailable')).toBeInTheDocument();
    expect(screen.queryByLabelText('Message input')).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('restores the launcher after dismiss and renders a list error affordance with Retry', async () => {
    useChatCapabilityStore.setState({ loaded: true, loading: false, conversationsEnabled: true, checkpointMemoryGate: 'enabled' });
    vi.stubGlobal('fetch', vi.fn(async () => new Response('nope', { status: 500 })));
    renderHost();
    fireEvent.click(screen.getByRole('button', { name: /Ask Stylist/ }));
    await vi.waitFor(() => {
      expect(screen.getAllByText('Couldn\'t load your chats.').length).toBeGreaterThan(0);
    });
    expect(screen.getAllByRole('button', { name: 'Retry' }).length).toBeGreaterThan(0);
    act(() => {
      useChatLayerStore.getState().dismiss();
    });
    expect(await screen.findByRole('button', { name: /Ask Stylist/ })).toBeInTheDocument();
  });
});

describe('StylistLayerHost — restored active draft selection', () => {
  const SUBJECT_KEY = 'anywear-chat:v5:issuer:subject';
  const DRAFT = '33333333-3333-4333-8333-333333333333';
  const OTHER_THREAD = '44444444-4444-4444-8444-444444444444';
  const OTHER_SUMMARY = {
    thread_id: OTHER_THREAD,
    title: 'Another conversation',
    title_source: 'auto',
    title_version: 1,
    created_at: '2026-12-26T15:00:00.000Z',
    last_activity_at: '2026-12-26T15:00:00.000Z',
    default_head_id: null,
    latest_reply: null,
  };

  function enableLayer() {
    useChatCapabilityStore.setState({
      loaded: true,
      loading: false,
      conversationsEnabled: true,
      checkpointMemoryGate: 'enabled',
    });
  }

  function stubThreadList() {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('/chat/threads')) return json({ threads: [OTHER_SUMMARY], next_cursor: null });
      if (url.includes('/chat/actions/open-summaries')) return json({ open: [] });
      return json({});
    });
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  it('restores and selects the persisted active draft when persistedSelected is null and the list has other threads', async () => {
    localStorage.setItem(SUBJECT_KEY, JSON.stringify({
      thinkingVisible: true,
      selectedThreadId: null,
      draftThreadId: DRAFT,
    }));
    useChatSessionStore.getState().activateSubject(SUBJECT_KEY);
    enableLayer();
    const fetchMock = stubThreadList();
    renderHost();

    fireEvent.click(screen.getByRole('button', { name: /Ask Stylist/ }));
    await vi.waitFor(() => {
      expect(useChatLayerStore.getState().selection).toEqual({ kind: 'draft', id: DRAFT });
    });
    expect(useChatLayerStore.getState().draftThreadId).toBe(DRAFT);
    expect(useChatSessionStore.getState().draftThreadId).toBe(DRAFT);
    expect(useChatSessionStore.getState().selectedThreadId).toBeNull();
    // The listed thread was not made the selection.
    await vi.waitFor(() => expect(fetchMock.mock.calls.some(([input]) => String(input).includes('/chat/threads?'))).toBe(true));
    expect(useChatLayerStore.getState().selection).not.toEqual({ kind: 'thread', id: OTHER_THREAD });
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes(`/chat/threads/${OTHER_THREAD}`))).toBe(false);
  });

  it('prefers the persisted active draft over a persisted list-backed selection after reload', async () => {
    localStorage.setItem(SUBJECT_KEY, JSON.stringify({
      thinkingVisible: true,
      selectedThreadId: OTHER_THREAD,
      draftThreadId: DRAFT,
    }));
    useChatSessionStore.getState().activateSubject(SUBJECT_KEY);
    enableLayer();
    const fetchMock = stubThreadList();
    renderHost();

    fireEvent.click(screen.getByRole('button', { name: /Ask Stylist/ }));
    await vi.waitFor(() => {
      expect(useChatLayerStore.getState().selection).toEqual({ kind: 'draft', id: DRAFT });
    });
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes(`/chat/threads/${OTHER_THREAD}`))).toBe(false);
    // The prior list-backed reference remains the fallback record only while the
    // active draft owns the selection; no thread detail was loaded or mutated.
    expect(useChatSessionStore.getState().selectedThreadId).toBe(OTHER_THREAD);
  });
});

describe('StylistLayerHost — Close, Maximize/Restore and resize controls', () => {
  const SUBJECT_KEY = 'anywear-chat:v5:issuer:subject';
  const THREAD = '11111111-1111-4111-8111-111111111111';
  const SUMMARY = {
    thread_id: THREAD,
    title: 'Saved conversation',
    title_source: 'auto',
    title_version: 1,
    created_at: '2026-12-26T15:00:00.000Z',
    last_activity_at: '2026-12-26T15:00:00.000Z',
    default_head_id: null,
    latest_reply: null,
  };

  function enableLayer() {
    useChatCapabilityStore.setState({
      loaded: true,
      loading: false,
      conversationsEnabled: true,
      checkpointMemoryGate: 'enabled',
    });
  }

  function stubLayerNetwork() {
    const calls: Array<{ url: string; method: string }> = [];
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      calls.push({ url, method });
      if (url.includes('/chat/threads?')) return json({ threads: [SUMMARY], next_cursor: null });
      if (url.includes(`/chat/threads/${THREAD}/history`)) {
        return json({
          conversation_id: THREAD,
          view_checkpoint_id: 'checkpoint-empty',
          default_head_id: null,
          messages: [],
          next_cursor: null,
        });
      }
      if (url.endsWith(`/chat/threads/${THREAD}`)) return json({ thread: SUMMARY });
      if (url.includes('/chat/deletions')) return json({ deletions: [], next_cursor: null });
      if (url.includes('/chat/actions/open-summaries')) return json({ open: [] });
      return json({});
    });
    vi.stubGlobal('fetch', fetchMock);
    return { calls, fetchMock };
  }

  it('Close Stylist ends the session with a fresh draft, clears scratch text only and sends no DELETE/Stop/cancel', async () => {
    enableLayer();
    const { calls } = stubLayerNetwork();
    useChatSessionStore.getState().activateSubject(SUBJECT_KEY);
    renderHost();
    fireEvent.click(screen.getByRole('button', { name: /Ask Stylist/ }));
    await vi.waitFor(() => {
      expect(useChatLayerStore.getState().selection).toEqual({ kind: 'thread', id: THREAD });
    });
    act(() => {
      useChatLayerStore.getState().setComposerDraft(THREAD, 'keep this saved text');
      useChatLayerStore.getState().selectDraft();
    });
    const abandoned = useChatLayerStore.getState().draftThreadId;
    if (abandoned === null) throw new Error('draft was not minted');
    act(() => {
      useChatLayerStore.getState().setComposerDraft(abandoned, 'discard this scratch text');
    });

    fireEvent.click(screen.getByRole('button', { name: 'Close Stylist' }));

    const fresh = useChatLayerStore.getState().draftThreadId;
    expect(fresh).not.toBe(abandoned);
    expect(fresh).not.toBe(THREAD);
    expect(useChatLayerStore.getState()).toMatchObject({
      phase: 'closed',
      selection: { kind: 'draft', id: fresh },
      draftThreadId: fresh,
      composerDrafts: { [THREAD]: 'keep this saved text' },
    });
    expect(useChatSessionStore.getState()).toMatchObject({
      selectedThreadId: null,
      draftThreadId: fresh,
    });
    expect(JSON.parse(localStorage.getItem(SUBJECT_KEY) ?? '{}')).toEqual({
      thinkingVisible: true,
      selectedThreadId: null,
      draftThreadId: fresh,
    });
    expect(await screen.findByRole('button', { name: /Ask Stylist/ })).toBeInTheDocument();
    expect(calls.some((call) => call.method === 'DELETE')).toBe(false);
    expect(calls.some((call) => /\/stop|\/cancel/i.test(call.url))).toBe(false);
  });

  it('toggles desktop Maximize/Restore with the exact names, pressed state, viewport class and retained focus', async () => {
    setTestViewportWidth(1440);
    enableLayer();
    stubLayerNetwork();
    renderHost();
    fireEvent.click(screen.getByRole('button', { name: /Ask Stylist/ }));
    const layer = await screen.findByRole('region', { name: 'Stylist' });
    await vi.waitFor(() => {
      expect(screen.getByRole('button', { name: 'Maximize Stylist window' })).toBeInTheDocument();
    });

    const maximize = screen.getByRole('button', { name: 'Maximize Stylist window' });
    expect(maximize).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('separator', { name: 'Resize Stylist window' })).toBeInTheDocument();
    expect(layer.style.width).toBe('800px');
    expect(layer).not.toHaveAttribute('role');
    expect(layer).not.toHaveAttribute('aria-modal');

    maximize.focus();
    fireEvent.click(maximize);
    const restore = screen.getByRole('button', { name: 'Restore Stylist window' });
    expect(restore).toHaveAttribute('aria-pressed', 'true');
    expect(restore).toHaveFocus();
    expect(layer.style.width).toBe('');
    expect(layer.className).toContain('inset-0');
    expect(layer.className).toContain('rounded-none');
    expect(layer.className).not.toContain('shadow-lg');
    expect(layer.className).not.toContain('ring-1');
    expect(screen.queryByRole('separator', { name: 'Resize Stylist window' })).toBeNull();

    fireEvent.click(restore);
    const maximizedAgain = screen.getByRole('button', { name: 'Maximize Stylist window' });
    expect(maximizedAgain).toHaveAttribute('aria-pressed', 'false');
    expect(maximizedAgain).toHaveFocus();
    expect(layer.style.width).toBe('800px');
    expect(screen.getByRole('separator', { name: 'Resize Stylist window' })).toBeInTheDocument();
  });

  it('renders the phone layer without maximize or grip and still separates Close from Minimize', async () => {
    setTestViewportWidth(390);
    enableLayer();
    stubLayerNetwork();
    renderHost();
    fireEvent.click(screen.getByRole('button', { name: /Ask Stylist/ }));
    await screen.findByRole('button', { name: 'Close Stylist' });
    expect(screen.queryByRole('button', { name: 'Maximize Stylist window' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Restore Stylist window' })).toBeNull();
    expect(screen.queryByRole('separator', { name: 'Resize Stylist window' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Minimize' })).toBeInTheDocument();

    act(() => { useChatLayerStore.getState().selectDraft(); });
    const abandoned = useChatLayerStore.getState().draftThreadId;
    if (abandoned === null) throw new Error('draft was not minted');
    act(() => {
      useChatLayerStore.getState().setComposerDraft(abandoned, 'phone scratch text');
    });
    fireEvent.click(screen.getByRole('button', { name: 'Close Stylist' }));
    expect(useChatLayerStore.getState().phase).toBe('closed');
    expect(useChatLayerStore.getState().draftThreadId).not.toBe(abandoned);
    expect(useChatLayerStore.getState().composerDrafts).toEqual({});
    expect(await screen.findByRole('button', { name: /Ask Stylist/ })).toBeInTheDocument();
  });

  it('Escape with focus inside the desktop layer hides to the launcher while preserving the session and text', async () => {
    enableLayer();
    stubLayerNetwork();
    renderHost();
    fireEvent.click(screen.getByRole('button', { name: /Ask Stylist/ }));
    await vi.waitFor(() => {
      expect(useChatLayerStore.getState().selection).toEqual({ kind: 'thread', id: THREAD });
    });
    await screen.findByRole('textbox', { name: 'Message input' });
    act(() => {
      useChatLayerStore.getState().setComposerDraft(THREAD, 'preserved on escape');
    });

    const minimize = screen.getByRole('button', { name: 'Minimize' });
    minimize.focus();
    fireEvent.keyDown(window, { key: 'Escape' });

    expect(useChatLayerStore.getState()).toMatchObject({
      phase: 'closed',
      selection: { kind: 'thread', id: THREAD },
      composerDrafts: { [THREAD]: 'preserved on escape' },
    });
    expect(useChatSessionStore.getState().selectedThreadId).toBe(THREAD);
    expect(useChatLayerStore.getState().draftThreadId).toBeNull();
    expect(await screen.findByRole('button', { name: /Ask Stylist/ })).toBeInTheDocument();
  });

  it('drags live with clamped values, cleans up on pointer cancel, and keeps the last width on unmount', async () => {
    setTestViewportWidth(1440);
    useChatLayerStore.getState().setDesktopWidth(800);
    enableLayer();
    stubLayerNetwork();
    const rendered = renderHost();
    fireEvent.click(screen.getByRole('button', { name: /Ask Stylist/ }));
    const grip = await screen.findByRole('separator', { name: 'Resize Stylist window' });

    fireEvent.pointerDown(grip, { button: 0, isPrimary: true, pointerId: 7, clientX: 1000 });
    expect(grip).toHaveAttribute('data-dragging', 'true');
    fireEvent.pointerMove(grip, { pointerId: 7, clientX: 900 });
    expect(useChatLayerStore.getState().desktopWidth).toBe(900);
    expect(grip).toHaveAttribute('aria-valuenow', '900');

    fireEvent.pointerCancel(grip, { pointerId: 7 });
    expect(grip).toHaveAttribute('data-dragging', 'false');
    fireEvent.pointerMove(grip, { pointerId: 7, clientX: 700 });
    expect(useChatLayerStore.getState().desktopWidth).toBe(900);

    fireEvent.pointerDown(grip, { button: 0, isPrimary: true, pointerId: 8, clientX: 900 });
    fireEvent.pointerMove(grip, { pointerId: 8, clientX: 800 });
    expect(useChatLayerStore.getState().desktopWidth).toBe(1000);
    rendered.unmount();
    expect(useChatLayerStore.getState().desktopWidth).toBe(1000);
    expect(useChatLayerStore.getState().phase).toBe('summoned');
  });
});
