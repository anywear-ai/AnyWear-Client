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
    return json({});
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe('StylistLayerHost — durable_messages capability gate', () => {
  it('opens the layer with the honest unavailable state and no composer when durable_messages is missing', async () => {
    useChatCapabilityStore.setState({ loaded: true, loading: false, conversationsEnabled: true, durableMessagesGate: 'unavailable' });
    renderHost();
    fireEvent.click(screen.getByRole('button', { name: /Ask Stylist/ }));
    expect(await screen.findByText('Stylist is unavailable')).toBeInTheDocument();
    expect(screen.queryByLabelText('Message input')).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('shows the update-required state when the compiled Client is below the durable_messages minimum', async () => {
    useChatCapabilityStore.setState({ loaded: true, loading: false, conversationsEnabled: true, durableMessagesGate: 'update-required' });
    renderHost();
    fireEvent.click(screen.getByRole('button', { name: /Ask Stylist/ }));
    expect(await screen.findByText('Update the app to keep using Stylist.')).toBeInTheDocument();
    expect(screen.queryByLabelText('Message input')).toBeNull();
  });

  it('restores the launcher after dismiss and renders a list error affordance with Retry', async () => {
    useChatCapabilityStore.setState({ loaded: true, loading: false, conversationsEnabled: true, durableMessagesGate: 'enabled' });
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

  it('opens the durable layer without any Service open-summary or /chat/actions read', async () => {
    useChatCapabilityStore.setState({ loaded: true, loading: false, conversationsEnabled: true, durableMessagesGate: 'enabled' });
    const fetchImpl = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('/chat/threads')) return json({ threads: [], next_cursor: null });
      return json({});
    });
    vi.stubGlobal('fetch', fetchImpl);
    renderHost();
    fireEvent.click(screen.getByRole('button', { name: /Ask Stylist/ }));
    expect(await screen.findByText('No chats yet')).toBeInTheDocument();
    const urls = fetchImpl.mock.calls.map(([input]) => String(input));
    expect(urls.some((url) => url.includes('/chat/actions') || url.includes('open-summaries'))).toBe(false);
  });
});
