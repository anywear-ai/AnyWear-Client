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
