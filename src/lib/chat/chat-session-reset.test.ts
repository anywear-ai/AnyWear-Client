// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('aws-amplify/auth', () => ({ fetchAuthSession: vi.fn() }));

import { fetchAuthSession } from 'aws-amplify/auth';
import { resetChatSessionState, activateChatSubjectFromSession, CHAT_QUERY_ROOT } from './chat-session-reset';
import { chatImageUrlCache } from './image-url-cache';
import { chatPreviewImageUrlCache } from './preview-image-url-cache';
import { queryClient } from '../queryClient';
import { useChatLayerStore } from '../../store/chatLayerStore';
import { CHAT_LEGACY_STORAGE_KEY, useChatSessionStore } from '../../store/chatSessionStore';
import {
  refreshChatCapabilities,
  resetChatCapabilityRead,
  useChatCapabilityStore,
} from '../../store/chatCapabilityStore';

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
    localStorage.setItem('anywear-chat:v5:issuer:subject', '{}');
    localStorage.setItem('anywear-chat', '{}');
    localStorage.setItem('other', 'keep');
    useChatSessionStore.getState().activateSubject('anywear-chat:v5:issuer:subject');
    useChatSessionStore.getState().selectThread('11111111-1111-4111-8111-111111111111');
    useChatSessionStore.getState().selectDraft('33333333-3333-4333-8333-333333333333');
    useChatLayerStore.setState({
      phase: 'summoned',
      everOpened: true,
      historyOpen: true,
      draftThreadId: '22222222-2222-4222-8222-222222222222',
      composerDrafts: { x: 'unsent' },
      renamingThreadId: 'x',
      desktopWidth: 980,
      desktopMaximized: true,
    });
    useChatCapabilityStore.setState({ loaded: true, conversationsEnabled: true });
    chatImageUrlCache.set('image-1', 'https://signed.example/image');
    chatPreviewImageUrlCache.set(
      'anywear-chat:v5:issuer:subject:1',
      'action-1',
      'image-1',
      'thumb',
      'https://signed.example/preview',
      chatPreviewImageUrlCache.now(),
    );
    queryClient.setQueryData([CHAT_QUERY_ROOT, 'threads', 'anywear-chat:v5:issuer:subject'], { pages: [] });
    queryClient.setQueryData(['unrelated'], 1);

    resetChatSessionState();

    expect(localStorage.getItem('anywear-chat:v5:issuer:subject')).toBeNull();
    expect(localStorage.getItem('anywear-chat')).toBeNull();
    expect(localStorage.getItem('other')).toBe('keep');
    expect(useChatSessionStore.getState().selectedThreadId).toBeNull();
    expect(useChatSessionStore.getState().draftThreadId).toBeNull();
    expect(useChatSessionStore.getState().subjectKey).toBeNull();
    expect(useChatLayerStore.getState().phase).toBe('closed');
    expect(useChatLayerStore.getState().everOpened).toBe(false);
    expect(useChatLayerStore.getState().composerDrafts).toEqual({});
    expect(useChatLayerStore.getState().historyOpen).toBe(false);
    expect(useChatLayerStore.getState().desktopWidth).toBe(800);
    expect(useChatLayerStore.getState().desktopMaximized).toBe(false);
    expect(useChatCapabilityStore.getState().conversationsEnabled).toBe(false);
    expect(chatImageUrlCache.size).toBe(0);
    expect(chatPreviewImageUrlCache.size).toBe(0);
    expect(queryClient.getQueryData([CHAT_QUERY_ROOT, 'threads', 'anywear-chat:v5:issuer:subject'])).toBeUndefined();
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
    expect(firstKey).toMatch(/^anywear-chat:v5:/);
    useChatSessionStore.getState().selectThread('11111111-1111-4111-8111-111111111111');
    useChatLayerStore.setState({
      phase: 'summoned',
      everOpened: true,
      historyOpen: true,
      composerDrafts: { '11111111-1111-4111-8111-111111111111': 'previous subject draft' },
    });
    useChatCapabilityStore.setState({
      loaded: true,
      loading: false,
      conversationsEnabled: true,
    });
    localStorage.setItem(CHAT_LEGACY_STORAGE_KEY, JSON.stringify({
      state: { threadId: '11111111-1111-4111-8111-111111111111', durableRunId: null, turnId: null },
      version: 3,
    }));
    expect(localStorage.getItem(firstKey!)).not.toBeNull();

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
    expect(useChatLayerStore.getState().phase).toBe('closed');
    expect(useChatLayerStore.getState().everOpened).toBe(false);
    expect(useChatLayerStore.getState().composerDrafts).toEqual({});
    // Account change runs the single reset boundary: previous subject record and
    // the legacy pointer fields are removed, and the old capability is reset.
    expect(localStorage.getItem(firstKey!)).toBeNull();
    expect(localStorage.getItem(CHAT_LEGACY_STORAGE_KEY)).toBeNull();
    expect(useChatCapabilityStore.getState().loaded).toBe(false);
    expect(useChatCapabilityStore.getState().conversationsEnabled).toBe(false);
  });

  it('clears a Close-created draft pointer, composer drafts and geometry on the reset boundary', () => {
    const key = 'anywear-chat:v5:issuer:subject';
    useChatSessionStore.getState().activateSubject(key);
    useChatSessionStore.getState().selectThread('11111111-1111-4111-8111-111111111111');
    useChatLayerStore.setState({ desktopWidth: 1200, desktopMaximized: true });
    useChatLayerStore.getState().selectDraft();
    const abandonedDraft = useChatLayerStore.getState().draftThreadId;
    if (abandonedDraft === null) throw new Error('draft was not minted');
    useChatLayerStore.getState().setComposerDraft(abandonedDraft, 'scratch');
    useChatLayerStore.getState().close();
    expect(useChatSessionStore.getState().draftThreadId).not.toBeNull();
    expect(useChatSessionStore.getState().selectedThreadId).toBeNull();

    resetChatSessionState();

    expect(useChatSessionStore.getState()).toMatchObject({
      selectedThreadId: null,
      draftThreadId: null,
      subjectKey: null,
    });
    expect(useChatLayerStore.getState()).toMatchObject({
      phase: 'closed',
      everOpened: false,
      selection: null,
      draftThreadId: null,
      composerDrafts: {},
      desktopWidth: 800,
      desktopMaximized: false,
    });
    expect(localStorage.getItem(key)).toBeNull();
  });

  it('does not let a capability read that resolves after reset repopulate the old subject state', async () => {
    vi.mocked(fetchAuthSession).mockResolvedValue({
      tokens: { accessToken: { toString: () => 'token' } },
    } as never);
    let resolveFetch!: (response: Response) => void;
    const gate = new Promise<Response>((resolve) => { resolveFetch = resolve; });
    const pending = refreshChatCapabilities(async () => gate);
    resetChatCapabilityRead();
    resolveFetch(new Response(JSON.stringify({
      conversations: { version: 1, enabled: true },
    }), { status: 200, headers: { 'content-type': 'application/json' } }));
    await expect(pending).resolves.toBe(false);
    expect(useChatCapabilityStore.getState().loaded).toBe(false);
    expect(useChatCapabilityStore.getState().conversationsEnabled).toBe(false);

    // A fresh read for the next subject still works.
    await expect(refreshChatCapabilities(async () => new Response(JSON.stringify({
      conversations: { version: 1, enabled: true },
    }), { status: 200 }))).resolves.toBe(true);
    expect(useChatCapabilityStore.getState().conversationsEnabled).toBe(true);
  });
});
