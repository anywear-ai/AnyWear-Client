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
import { useChatStore } from '../../store/chatStore';
import { resetChatCapabilityRead } from '../../store/chatCapabilityStore';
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
  useChatStore.setState({ thinkingVisible: true, threadId: null, durableRunId: null, turnId: null });
  useAuthStore.setState({ isAuthenticated: true, isSigningOut: false, logoutError: null });
  vi.mocked(fetchAuthSession).mockResolvedValue({
    tokens: { accessToken: { toString: () => TOKEN } },
  } as never);
  vi.mocked(signOut).mockResolvedValue(undefined);
  vi.stubGlobal('fetch', vi.fn(async () => json({ conversations: { version: 1, enabled: true } })));
});

afterEach(() => cleanup());

describe('ChatSessionBridge — component-mount v4→v5 upgrade (#528)', () => {
  it('mounting the signed-in bridge upgrades the v4 record one-way: old pointers/selection/recovery/pending cleared, thinkingVisible and auth preserved, no transcript adopted', async () => {
    const subject = { iss: ISS, sub: SUB };
    const v5Key = chatStorageKeyFor(subject);
    const v4Key = legacyChatStorageKeyFor(v5Key)!;
    // A v4 subject record with selection, durable/turn pointers and pending
    // recovery state, plus the old unkeyed single-conversation record.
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
    // Auth storage must survive the chat-only upgrade.
    localStorage.setItem('CognitoIdentityServiceProvider.mock-client-id.LastAuthUser', 'test-user');
    localStorage.setItem('CognitoIdentityServiceProvider.mock-client-id.test-user.accessToken', 'auth-access-token-sentinel');
    localStorage.setItem('unrelated.auth.marker', 'keep');

    render(<ChatSessionBridge />);

    await waitFor(() => expect(useChatSessionStore.getState().subjectKey).toBe(v5Key));
    await waitFor(() => expect(localStorage.getItem(v4Key)).toBeNull());
    expect(localStorage.getItem('anywear-chat')).toBeNull();

    // The v5 record carries only the preserved thinking preference: no old
    // pointer, selection, recovery or pending/transcript state.
    expect(JSON.parse(localStorage.getItem(v5Key) ?? '{}')).toEqual({
      thinkingVisible: false,
      selectedThreadId: null,
      pointers: {},
    });
    const state = useChatSessionStore.getState();
    expect(state.thinkingVisible).toBe(false);
    expect(state.selectedThreadId).toBeNull();
    expect(state.pointers).toEqual({});
    expect(JSON.stringify(localStorage.getItem(v5Key))).not.toContain('snapshot');
    expect(JSON.stringify(localStorage.getItem(v5Key))).not.toContain(THREAD);

    // No legacy pointer had to be verified: the mount never read the old
    // thread/run; it only read the capability gate.
    const urls = vi.mocked(fetch).mock.calls.map(([input]) => String(input));
    expect(urls.some((url) => url.includes('/chat/threads/'))).toBe(false);
    expect(urls.some((url) => url.includes('/chat/runs/'))).toBe(false);

    // Auth storage is untouched and the bridge only performed its capability
    // read after the activation.
    expect(localStorage.getItem('CognitoIdentityServiceProvider.mock-client-id.LastAuthUser')).toBe('test-user');
    expect(localStorage.getItem('CognitoIdentityServiceProvider.mock-client-id.test-user.accessToken'))
      .toBe('auth-access-token-sentinel');
    expect(localStorage.getItem('unrelated.auth.marker')).toBe('keep');
    expect(urls.filter((url) => url.endsWith('/chat/capabilities')).length).toBeGreaterThanOrEqual(1);
  });
});
