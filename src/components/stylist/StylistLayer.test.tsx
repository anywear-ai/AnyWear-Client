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
