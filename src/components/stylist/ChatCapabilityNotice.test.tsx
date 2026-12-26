// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('aws-amplify/auth', () => ({
  fetchAuthSession: vi.fn(async () => ({ tokens: { accessToken: { toString: () => 'token' } } })),
}));

import ChatCapabilityNotice from './ChatCapabilityNotice';
import {
  refreshChatCapabilities,
  resetChatCapabilityRead,
  useChatCapabilityStore,
} from '@/store/chatCapabilityStore';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const ENABLED = {
  chat_protocol: 'durable-messages-v1',
  min_client_version: 26,
  durable_messages: { version: 1, min_client_version: 26 },
  try_on_selection: { version: 1, min_client_version: 26 },
  image_input: { available: false },
  image_output: { max_images_per_message: 4 },
  conversations: { version: 1, enabled: true },
};

beforeEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
  useChatCapabilityStore.getState().reset();
  resetChatCapabilityRead();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('BETA-CUTOVER-01 Client evidence', () => {
  it('a 400 CLIENT_VERSION_UNSUPPORTED capabilities read is honest unavailable + Refresh with no legacy chat', async () => {
    const calls: Array<{ url: string; headers: Headers }> = [];
    let refuse = true;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      calls.push({ url: String(input), headers: new Headers(init.headers) });
      if (refuse) {
        return json({
          error: 'CLIENT_VERSION_UNSUPPORTED',
          minimum_client_version: 25,
          received_client_version: 24,
        }, 400);
      }
      return json(ENABLED);
    }));

    await expect(refreshChatCapabilities()).resolves.toBe(false);
    expect(useChatCapabilityStore.getState()).toMatchObject({
      loaded: true, loading: false, conversationsEnabled: false,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('http://localhost:3000/chat/capabilities');
    expect(calls[0]!.headers.get('x-anywear-client-version')).toBe('26');
    expect(calls[0]!.headers.get('authorization')).toBe('Bearer token');
    expect(calls[0]!.url).not.toContain('/messages');

    render(<ChatCapabilityNotice />);
    const notice = screen.getByRole('region', { name: 'Stylist availability' });
    expect(notice).toHaveAttribute('data-state', 'unavailable');
    expect(notice).toHaveTextContent('Stylist is unavailable');
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeInTheDocument();
    // No Thread, composer or legacy chat surface is mounted in the unavailable state.
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(document.querySelector('[data-slot="aui_assistant-message-root"]')).toBeNull();
    expect(document.querySelector('.aui-thread-root')).toBeNull();

    // Refresh is active: a later successful capability read enables the surface.
    refuse = false;
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    await waitFor(() => expect(useChatCapabilityStore.getState().conversationsEnabled).toBe(true));
    await waitFor(() => expect(screen.queryByText('Stylist is unavailable')).not.toBeInTheDocument());
    expect(calls).toHaveLength(2);
  });
});
