// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { cleanup, render, waitFor } from '@testing-library/react';
import { fetchAuthSession, signOut } from 'aws-amplify/auth';

vi.mock('aws-amplify/auth', () => ({ fetchAuthSession: vi.fn(), signOut: vi.fn() }));

import ChatSessionBridge from './ChatSessionBridge';
import { useAuthStore } from '../../store/authStore';
import { useChatSessionStore } from '../../store/chatSessionStore';
import { useChatLayerStore } from '../../store/chatLayerStore';
import { resetChatCapabilityRead, useChatCapabilityStore } from '../../store/chatCapabilityStore';
import { chatStorageKeyFor, legacyChatStorageKeyFor } from '../../lib/chat/auth-subject';

const ISS = 'https://cognito-idp.us-east-1.amazonaws.com/us-east-1_mockpool';
const SUB = 'test-user-id';
const THREAD = '11111111-1111-4111-8111-111111111111';
const RUN = '22222222-2222-4222-8222-222222222222';
function base64url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const payload = base64url(JSON.stringify({ iss: ISS, sub: SUB }));
const TOKEN = `fixture.${payload}.signature`;

const CAPABILITIES = {
  chat_protocol: 'durable-checkpoint-v1',
  min_client_version: 28,
  durable_checkpoint: { version: 1, min_client_version: 28 },
  checkpoint_memory: { version: 1, min_client_version: 28 },
  structured_proposals: { version: 1, min_client_version: 28 },
  task_activity: { version: 1, min_client_version: 28 },
  conversations: { version: 1, enabled: true },
  try_on_selection: { version: 1, min_client_version: 28 },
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

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
  resetChatCapabilityRead();
  useChatSessionStore.getState().resetInMemory();
  useChatLayerStore.getState().reset();
  useChatCapabilityStore.getState().reset();
  useAuthStore.setState({ isAuthenticated: true, isSigningOut: false, logoutError: null });
  vi.mocked(fetchAuthSession).mockResolvedValue({
    tokens: { accessToken: { toString: () => TOKEN } },
  } as never);
  vi.mocked(signOut).mockResolvedValue(undefined);
  vi.stubGlobal('fetch', vi.fn(async () => json(CAPABILITIES)));
});

afterEach(() => cleanup());

describe('ChatSessionBridge — subject activation and the exact capability gates', () => {
  it('drops v4 pointers/selection and reads only the capability; no old thread/run is read', async () => {
    const subject = { iss: ISS, sub: SUB };
    const v5Key = chatStorageKeyFor(subject);
    const v4Key = legacyChatStorageKeyFor(v5Key)!;
    localStorage.setItem(v4Key, JSON.stringify({
      thinkingVisible: false,
      selectedThreadId: THREAD,
      pointers: { [THREAD]: { durableRunId: RUN, turnId: 'turn-old' } },
      recoveryRunId: RUN,
      pending: { threadId: THREAD, messages: [{ role: 'user', content: 'old transcript snapshot' }] },
    }));
    localStorage.setItem('anywear-chat', JSON.stringify({
      state: { thinkingVisible: true, threadId: THREAD, durableRunId: RUN, turnId: 'turn-old' },
      version: 3,
    }));
    localStorage.setItem('unrelated.auth.marker', 'keep');

    render(<ChatSessionBridge />);

    await waitFor(() => expect(useChatSessionStore.getState().subjectKey).toBe(v5Key));
    await waitFor(() => expect(localStorage.getItem(v4Key)).toBeNull());
    expect(localStorage.getItem('anywear-chat')).toBeNull();

    // Only the reasoning preference survives; no pointer/selection/transcript.
    expect(JSON.parse(localStorage.getItem(v5Key) ?? '{}')).toEqual({
      thinkingVisible: false,
      selectedThreadId: null,
      draftThreadId: null,
    });
    expect(JSON.stringify(localStorage.getItem(v5Key))).not.toContain('snapshot');
    expect(JSON.stringify(localStorage.getItem(v5Key))).not.toContain(THREAD);
    expect(localStorage.getItem('unrelated.auth.marker')).toBe('keep');

    await waitFor(() => expect(useChatCapabilityStore.getState().loaded).toBe(true));
    expect(useChatCapabilityStore.getState().conversationsEnabled).toBe(true);
    expect(useChatCapabilityStore.getState().checkpointMemoryGate).toBe('enabled');
    expect(useChatCapabilityStore.getState().taskActivityEnabled).toBe(true);

    const urls = vi.mocked(fetch).mock.calls.map(([input]) => String(input));
    expect(urls.some((url) => url.includes('/chat/threads/'))).toBe(false);
    expect(urls.some((url) => url.includes('/chat/runs/'))).toBe(false);
    expect(urls.some((url) => url.includes('/chat/approvals'))).toBe(false);
    expect(urls.filter((url) => url.endsWith('/chat/capabilities')).length).toBeGreaterThanOrEqual(1);
  });

  it('fails the checkpoint-memory gate closed while keeping the layer gate truthful', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({
      ...CAPABILITIES,
      checkpoint_memory: { version: 1, min_client_version: 99 },
    })));
    render(<ChatSessionBridge />);
    await waitFor(() => expect(useChatCapabilityStore.getState().loaded).toBe(true));
    expect(useChatCapabilityStore.getState().conversationsEnabled).toBe(true);
    expect(useChatCapabilityStore.getState().checkpointMemoryGate).toBe('update-required');
    cleanup();

    vi.stubGlobal('fetch', vi.fn(async () => json({
      ...CAPABILITIES,
      checkpoint_memory: undefined,
    })));
    resetChatCapabilityRead();
    useChatCapabilityStore.getState().reset();
    render(<ChatSessionBridge />);
    await waitFor(() => expect(useChatCapabilityStore.getState().loaded).toBe(true));
    expect(useChatCapabilityStore.getState().conversationsEnabled).toBe(true);
    expect(useChatCapabilityStore.getState().checkpointMemoryGate).toBe('unavailable');
  });

  it('refuses an old fence-producing Agent without structured_proposals while task_activity remains additive', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({
      ...CAPABILITIES,
      structured_proposals: undefined,
    })));
    render(<ChatSessionBridge />);
    await waitFor(() => expect(useChatCapabilityStore.getState().loaded).toBe(true));
    expect(useChatCapabilityStore.getState().conversationsEnabled).toBe(true);
    expect(useChatCapabilityStore.getState().checkpointMemoryGate).toBe('unavailable');
    expect(useChatCapabilityStore.getState().taskActivityEnabled).toBe(true);
    cleanup();

    vi.stubGlobal('fetch', vi.fn(async () => json({
      ...CAPABILITIES,
      task_activity: undefined,
    })));
    resetChatCapabilityRead();
    useChatCapabilityStore.getState().reset();
    render(<ChatSessionBridge />);
    await waitFor(() => expect(useChatCapabilityStore.getState().loaded).toBe(true));
    expect(useChatCapabilityStore.getState().conversationsEnabled).toBe(true);
    expect(useChatCapabilityStore.getState().checkpointMemoryGate).toBe('enabled');
    expect(useChatCapabilityStore.getState().taskActivityEnabled).toBe(false);
  });
});
