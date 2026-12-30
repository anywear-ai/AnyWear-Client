// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';

import {
  CHAT_LEGACY_STORAGE_KEY,
  CHAT_V5_STORAGE_PREFIX,
  clearChatSessionStorage,
  sanitizeChatSessionPersisted,
  useChatSessionStore,
} from './chatSessionStore';
import { chatStorageKeyFor, legacyChatStorageKeyFor, parseAccessTokenSubject } from '../lib/chat/auth-subject';

const THREAD_A = '11111111-1111-4111-8111-111111111111';
const THREAD_B = '22222222-2222-4222-8222-222222222222';

function stored(key: string): Record<string, unknown> {
  return JSON.parse(localStorage.getItem(key) ?? '{}') as Record<string, unknown>;
}

beforeEach(() => {
  localStorage.clear();
  useChatSessionStore.getState().resetInMemory();
});

describe('per-subject chat-session record', () => {
  it('derives the key only from the access token issuer and subject', () => {
    const token = `x.${btoa(JSON.stringify({
      iss: 'https://cognito-idp.us-east-1.amazonaws.com/us-east-1_pool',
      sub: 'user-123',
      email: 'ignored@example.com',
    })).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}.y`;
    const subject = parseAccessTokenSubject(token);
    expect(subject).toEqual({
      iss: 'https://cognito-idp.us-east-1.amazonaws.com/us-east-1_pool',
      sub: 'user-123',
    });
    const key = chatStorageKeyFor(subject!);
    expect(key.startsWith(CHAT_V5_STORAGE_PREFIX)).toBe(true);
    expect(key.endsWith(':user-123')).toBe(true);
    expect(key).not.toContain('example.com');
  });

  it('keeps only the reasoning preference, last selection and active draft UUID', () => {
    const clean = sanitizeChatSessionPersisted({
      thinkingVisible: false,
      selectedThreadId: THREAD_A,
      draftThreadId: THREAD_B,
      pointers: { [THREAD_A]: { durableRunId: 'run-a', turnId: 'turn-a' } },
      transcript: ['secret'],
      signedUrl: 'https://signed.example/secret',
      draft: 'unsent text',
      replacement: { id: 'x' },
    });
    expect(clean).toEqual({ thinkingVisible: false, selectedThreadId: THREAD_A, draftThreadId: THREAD_B });
    expect(sanitizeChatSessionPersisted({ selectedThreadId: 'not-a-thread' })).toEqual({
      thinkingVisible: true,
      selectedThreadId: null,
      draftThreadId: null,
    });
    expect(sanitizeChatSessionPersisted({ draftThreadId: 'not-a-thread' }).draftThreadId).toBeNull();
  });

  it('persists only the selection and reasoning preference, and removes one thread', () => {
    const key = 'anywear-chat:v5:issuer:subject';
    useChatSessionStore.getState().activateSubject(key);
    useChatSessionStore.getState().selectThread(THREAD_A);
    expect(stored(key)).toEqual({ thinkingVisible: true, selectedThreadId: THREAD_A, draftThreadId: null });
    useChatSessionStore.getState().toggleThinking();
    expect(stored(key)).toEqual({ thinkingVisible: false, selectedThreadId: THREAD_A, draftThreadId: null });
    useChatSessionStore.getState().selectThread(THREAD_B);
    useChatSessionStore.getState().removeThread(THREAD_B);
    expect(useChatSessionStore.getState().selectedThreadId).toBeNull();
    expect(stored(key)).toEqual({ thinkingVisible: false, selectedThreadId: null, draftThreadId: null });
    expect(JSON.stringify(stored(key))).not.toMatch(/durableRunId|turnId|transcript|pointer/);
  });

  it('upgrades a v4 record one-way, keeping only thinkingVisible', () => {
    const subjectKey = chatStorageKeyFor({
      iss: 'https://cognito-idp.us-east-1.amazonaws.com/us-east-1_pool',
      sub: 'user-1',
    })!;
    const v4Key = legacyChatStorageKeyFor(subjectKey)!;
    localStorage.setItem(v4Key, JSON.stringify({
      thinkingVisible: false,
      selectedThreadId: THREAD_A,
      pointers: { [THREAD_A]: { durableRunId: 'run-a', turnId: 'turn-a' } },
      pending: { transcript: ['old'] },
    }));
    localStorage.setItem(CHAT_LEGACY_STORAGE_KEY, JSON.stringify({ state: { threadId: THREAD_A } }));
    useChatSessionStore.getState().activateSubject(subjectKey);
    expect(localStorage.getItem(v4Key)).toBeNull();
    expect(localStorage.getItem(CHAT_LEGACY_STORAGE_KEY)).toBeNull();
    expect(stored(subjectKey)).toEqual({ thinkingVisible: false, selectedThreadId: null, draftThreadId: null });
    expect(useChatSessionStore.getState().thinkingVisible).toBe(false);
    expect(useChatSessionStore.getState().selectedThreadId).toBeNull();
  });

  it('persists the active draft UUID per subject and rehydrates it without touching another subject', () => {
    const key = 'anywear-chat:v5:issuer:subject';
    const other = 'anywear-chat:v5:issuer:other';
    useChatSessionStore.getState().activateSubject(key);
    useChatSessionStore.getState().selectThread(THREAD_A);
    useChatSessionStore.getState().selectDraft(THREAD_B);
    expect(useChatSessionStore.getState().draftThreadId).toBe(THREAD_B);
    expect(stored(key)).toEqual({
      thinkingVisible: true,
      selectedThreadId: THREAD_A,
      draftThreadId: THREAD_B,
    });
    // No message text, key material or credentials enter this record.
    expect(JSON.stringify(stored(key))).not.toMatch(/hello|transcript|credential|request_key/i);

    useChatSessionStore.getState().resetInMemory();
    expect(useChatSessionStore.getState().draftThreadId).toBeNull();
    useChatSessionStore.getState().activateSubject(key);
    expect(useChatSessionStore.getState()).toMatchObject({
      selectedThreadId: THREAD_A,
      draftThreadId: THREAD_B,
    });
    // A different signed-in subject does not inherit the first subject's draft.
    useChatSessionStore.getState().activateSubject(other);
    expect(useChatSessionStore.getState().draftThreadId).toBeNull();
    expect(useChatSessionStore.getState().selectedThreadId).toBeNull();
    useChatSessionStore.getState().activateSubject(key);
    expect(useChatSessionStore.getState().draftThreadId).toBe(THREAD_B);
  });

  it('clears the active draft identity when a list-backed thread becomes the selection', () => {
    const key = 'anywear-chat:v5:issuer:subject';
    useChatSessionStore.getState().activateSubject(key);
    useChatSessionStore.getState().selectDraft(THREAD_B);
    expect(stored(key)).toMatchObject({ draftThreadId: THREAD_B });
    useChatSessionStore.getState().selectThread(THREAD_A);
    expect(useChatSessionStore.getState().draftThreadId).toBeNull();
    expect(stored(key)).toEqual({
      thinkingVisible: true,
      selectedThreadId: THREAD_A,
      draftThreadId: null,
    });
  });

  it('selectFreshDraft atomically clears selectedThreadId and writes the fresh draft in the same three-field record', () => {
    const key = 'anywear-chat:v5:issuer:subject';
    useChatSessionStore.getState().activateSubject(key);
    useChatSessionStore.getState().selectThread(THREAD_A);
    useChatSessionStore.getState().selectFreshDraft(THREAD_B);

    expect(useChatSessionStore.getState()).toMatchObject({
      thinkingVisible: true,
      selectedThreadId: null,
      draftThreadId: THREAD_B,
      subjectKey: key,
    });
    expect(stored(key)).toEqual({
      thinkingVisible: true,
      selectedThreadId: null,
      draftThreadId: THREAD_B,
    });
    expect(Object.keys(stored(key))).toEqual(['thinkingVisible', 'selectedThreadId', 'draftThreadId']);
    expect(useChatSessionStore.getState().subjectKey).toBe(key);
  });

  it('clears every per-subject record and leaves unrelated storage alone', () => {
    localStorage.setItem('anywear-chat:v5:issuer:subject', '{}');
    localStorage.setItem('anywear-chat:v4:issuer:subject', '{}');
    localStorage.setItem(CHAT_LEGACY_STORAGE_KEY, '{}');
    localStorage.setItem('other', 'keep');
    clearChatSessionStorage();
    expect(localStorage.getItem('anywear-chat:v5:issuer:subject')).toBeNull();
    expect(localStorage.getItem('anywear-chat:v4:issuer:subject')).toBeNull();
    expect(localStorage.getItem(CHAT_LEGACY_STORAGE_KEY)).toBeNull();
    expect(localStorage.getItem('other')).toBe('keep');
  });
});
