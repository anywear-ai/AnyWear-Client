// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('aws-amplify/auth', () => ({ fetchAuthSession: vi.fn() }));

import { fetchAuthSession } from 'aws-amplify/auth';
import { resetChatSessionState, activateChatSubjectFromSession, CHAT_QUERY_ROOT } from './chat-session-reset';
import { chatImageUrlCache } from './image-url-cache';
import { queryClient } from '../queryClient';
import { useChatLayerStore } from '../../store/chatLayerStore';
import { useChatSessionStore } from '../../store/chatSessionStore';
import { useChatCapabilityStore } from '../../store/chatCapabilityStore';

function token(payload: Record<string, unknown>): string {
  return `x.${btoa(JSON.stringify(payload)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}.y`;
}

beforeEach(() => {
  localStorage.clear();
  queryClient.clear();
  vi.clearAllMocks();
});

describe('the single chat-session reset boundary', () => {
  it('clears the per-subject records, legacy pointer, drafts, layer state, image URL cache and chat queries', () => {
    localStorage.setItem('anywear-chat:v4:issuer:subject', '{}');
    localStorage.setItem('anywear-chat', '{}');
    localStorage.setItem('other', 'keep');
    useChatSessionStore.getState().activateSubject('anywear-chat:v4:issuer:subject');
    useChatSessionStore.getState().selectThread('11111111-1111-4111-8111-111111111111');
    useChatLayerStore.setState({
      phase: 'summoned',
      everOpened: true,
      historyOpen: true,
      draftThreadId: '22222222-2222-4222-8222-222222222222',
      composerDrafts: { x: 'unsent' },
      renamingThreadId: 'x',
    });
    useChatCapabilityStore.setState({ loaded: true, conversationsEnabled: true });
    chatImageUrlCache.set('image-1', 'https://signed.example/image');
    queryClient.setQueryData([CHAT_QUERY_ROOT, 'threads', 'anywear-chat:v4:issuer:subject'], { pages: [] });
    queryClient.setQueryData(['unrelated'], 1);

    resetChatSessionState();

    expect(localStorage.getItem('anywear-chat:v4:issuer:subject')).toBeNull();
    expect(localStorage.getItem('anywear-chat')).toBeNull();
    expect(localStorage.getItem('other')).toBe('keep');
    expect(useChatSessionStore.getState().selectedThreadId).toBeNull();
    expect(useChatSessionStore.getState().subjectKey).toBeNull();
    expect(useChatLayerStore.getState().phase).toBe('closed');
    expect(useChatLayerStore.getState().everOpened).toBe(false);
    expect(useChatLayerStore.getState().composerDrafts).toEqual({});
    expect(useChatLayerStore.getState().historyOpen).toBe(false);
    expect(useChatCapabilityStore.getState().conversationsEnabled).toBe(false);
    expect(chatImageUrlCache.size).toBe(0);
    expect(queryClient.getQueryData([CHAT_QUERY_ROOT, 'threads', 'anywear-chat:v4:issuer:subject'])).toBeUndefined();
    expect(queryClient.getQueryData(['unrelated'])).toBe(1);
  });

  it('switches the active record when the access token subject changes and clears transient state', async () => {
    vi.mocked(fetchAuthSession).mockResolvedValue({
      tokens: {
        accessToken: {
          toString: () => token({ iss: 'https://issuer', sub: 'subject-one' }),
        },
      },
    } as never);
    await activateChatSubjectFromSession();
    const firstKey = useChatSessionStore.getState().subjectKey;
    expect(firstKey).toMatch(/^anywear-chat:v4:/);
    useChatSessionStore.getState().selectThread('11111111-1111-4111-8111-111111111111');
    useChatLayerStore.setState({ phase: 'summoned', everOpened: true, historyOpen: true });

    vi.mocked(fetchAuthSession).mockResolvedValue({
      tokens: {
        accessToken: {
          toString: () => token({ iss: 'https://issuer', sub: 'subject-two' }),
        },
      },
    } as never);
    await activateChatSubjectFromSession();
    expect(useChatSessionStore.getState().subjectKey).not.toBe(firstKey);
    expect(useChatSessionStore.getState().selectedThreadId).toBeNull();
    expect(useChatSessionStore.getState().pointers).toEqual({});
    expect(useChatLayerStore.getState().phase).toBe('closed');
    expect(useChatLayerStore.getState().everOpened).toBe(false);
  });
});
