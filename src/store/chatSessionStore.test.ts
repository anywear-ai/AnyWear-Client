// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';

import {
  CHAT_LEGACY_STORAGE_KEY,
  CHAT_V5_STORAGE_PREFIX,
  clearChatSessionStorage,
  readLegacyChatPointer,
  removeLegacyChatPointer,
  sanitizeChatSessionPersisted,
  useChatSessionStore,
  MAX_CHAT_POINTERS,
  type ChatSessionPersisted,
} from './chatSessionStore';
import { chatStorageKeyFor, parseAccessTokenSubject } from '../lib/chat/auth-subject';

const THREAD_A = '11111111-1111-4111-8111-111111111111';
const THREAD_B = '22222222-2222-4222-8222-222222222222';

function uuidFor(index: number): string {
  return `${String(index).padStart(8, '0')}-0000-4000-8000-000000000000`;
}

function stored(key: string): Record<string, unknown> {
  return JSON.parse(localStorage.getItem(key) ?? '{}') as Record<string, unknown>;
}

beforeEach(() => {
  localStorage.clear();
  useChatSessionStore.getState().resetInMemory();
});

describe('per-subject v4 chat-session record', () => {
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
    expect(key.slice(CHAT_V5_STORAGE_PREFIX.length, -':user-123'.length)).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(key).not.toContain('example.com');
    expect(key).not.toContain('://');
  });

  it('parses only an issuer + subject token, never an unreadable one', () => {
    expect(parseAccessTokenSubject('access-token')).toBeNull();
    expect(parseAccessTokenSubject('')).toBeNull();
    const noIss = `x.${btoa(JSON.stringify({ sub: 's' })).replace(/=+$/, '')}.y`;
    expect(parseAccessTokenSubject(noIss)).toBeNull();
    const noSub = `x.${btoa(JSON.stringify({ iss: 'i' })).replace(/=+$/, '')}.y`;
    expect(parseAccessTokenSubject(noSub)).toBeNull();
  });

  it('drops unknown fields and out-of-range pointers from a persisted value', () => {
    const raw = {
      thinkingVisible: false,
      selectedThreadId: THREAD_A,
      pointers: {
        [THREAD_A]: { durableRunId: 'run-a', turnId: 'turn-a', extra: 'drop' },
        'not-a-thread': { durableRunId: 'run-x', turnId: 'turn-x' },
        [THREAD_B]: { durableRunId: 7, turnId: null },
      },
      list: [{ thread_id: THREAD_A, title: 'leak' }],
      transcript: ['secret'],
      signedUrl: 'https://signed.example/secret',
      draft: 'unsent text',
      replacement: { id: 'x' },
    };
    const clean = sanitizeChatSessionPersisted(raw);
    expect(clean).toEqual({
      thinkingVisible: false,
      selectedThreadId: THREAD_A,
      pointers: {
        [THREAD_A]: { durableRunId: 'run-a', turnId: 'turn-a' },
        [THREAD_B]: { durableRunId: null, turnId: null },
      },
    });
  });

  it('bounds pointers to 20 entries, evicting the least-recently-used non-selected thread', () => {
    useChatSessionStore.getState().activateSubject('anywear-chat:v5:iss:sub');
    useChatSessionStore.getState().selectThread(THREAD_A);
    for (let index = 1; index <= 20; index += 1) {
      useChatSessionStore.getState().setThreadPointer(uuidFor(index), { durableRunId: `run-${index}` });
    }
    // A is selected (and oldest): the next-oldest non-selected entry went first.
    let pointers = useChatSessionStore.getState().pointers;
    expect(Object.keys(pointers)).toHaveLength(MAX_CHAT_POINTERS);
    expect(pointers[THREAD_A]).toBeDefined();
    expect(Object.keys(pointers)).not.toContain(uuidFor(1));
    expect(Object.keys(pointers)).toContain(uuidFor(20));

    // Selecting another thread releases A from protection; the next insert evicts it.
    useChatSessionStore.getState().selectThread(uuidFor(20));
    useChatSessionStore.getState().setThreadPointer(uuidFor(21), { durableRunId: 'run-21' });
    pointers = useChatSessionStore.getState().pointers;
    expect(Object.keys(pointers)).toHaveLength(MAX_CHAT_POINTERS);
    expect(pointers[THREAD_A]).toBeUndefined();
    expect(pointers[uuidFor(20)]).toBeDefined();
    expect(pointers[uuidFor(21)]).toBeDefined();
  });

  it('persists only thinkingVisible, selectedThreadId and pointers under the subject key', () => {
    const key = 'anywear-chat:v5:issuer-a:subject-a';
    useChatSessionStore.getState().activateSubject(key);
    useChatSessionStore.getState().selectThread(THREAD_A);
    useChatSessionStore.getState().setThreadPointer(THREAD_A, {
      durableRunId: 'run-a',
      turnId: 'turn-a',
    });
    useChatSessionStore.getState().selectThread(THREAD_B);
    useChatSessionStore.getState().toggleThinking();

    const value = stored(key) as Partial<ChatSessionPersisted>;
    expect(Object.keys(value).sort()).toEqual(['pointers', 'selectedThreadId', 'thinkingVisible']);
    expect(value.selectedThreadId).toBe(THREAD_B);
    expect(value.thinkingVisible).toBe(false);
    expect(value.pointers?.[THREAD_A]).toEqual({ durableRunId: 'run-a', turnId: 'turn-a' });
    const serialised = localStorage.getItem(key) ?? '';
    expect(serialised).not.toMatch(/https?:\/\//);
    expect(serialised).not.toContain('transcript');
    expect(serialised).not.toContain('title');
    expect(serialised).not.toContain('draft');
  });

  it('keeps two subjects apart and loads the record of the newly activated subject', () => {
    const keyA = 'anywear-chat:v5:issuer-a:subject-a';
    const keyB = 'anywear-chat:v5:issuer-a:subject-b';
    useChatSessionStore.getState().activateSubject(keyA);
    useChatSessionStore.getState().selectThread(THREAD_A);
    useChatSessionStore.getState().setThreadPointer(THREAD_A, { durableRunId: 'run-a' });

    useChatSessionStore.getState().activateSubject(keyB);
    expect(useChatSessionStore.getState().selectedThreadId).toBeNull();
    expect(useChatSessionStore.getState().pointers).toEqual({});
    useChatSessionStore.getState().selectThread(THREAD_B);

    const stateA = stored(keyA) as Partial<ChatSessionPersisted>;
    const stateB = stored(keyB) as Partial<ChatSessionPersisted>;
    expect(stateA.selectedThreadId).toBe(THREAD_A);
    expect(stateA.pointers?.[THREAD_B]).toBeUndefined();
    expect(stateB.selectedThreadId).toBe(THREAD_B);
    expect(stateB.pointers?.[THREAD_A]).toBeUndefined();
  });

  it('clears the selection and the pointer when a thread is removed', () => {
    useChatSessionStore.getState().activateSubject('anywear-chat:v5:iss:sub');
    useChatSessionStore.getState().selectThread(THREAD_A);
    useChatSessionStore.getState().setThreadPointer(THREAD_A, { durableRunId: 'run-a' });
    useChatSessionStore.getState().removeThread(THREAD_A);
    expect(useChatSessionStore.getState().selectedThreadId).toBeNull();
    expect(useChatSessionStore.getState().pointers[THREAD_A]).toBeUndefined();
  });

  it('reads the legacy unkeyed pointer and removes it without touching other storage', () => {
    localStorage.setItem('unrelated', 'keep');
    localStorage.setItem(CHAT_LEGACY_STORAGE_KEY, JSON.stringify({
      state: {
        thinkingVisible: false,
        threadId: THREAD_A,
        durableRunId: 'run-a',
        turnId: 'turn-a',
      },
      version: 3,
    }));
    expect(readLegacyChatPointer()).toEqual({
      threadId: THREAD_A,
      durableRunId: 'run-a',
      turnId: 'turn-a',
      thinkingVisible: false,
    });
    expect(readLegacyChatPointer()).not.toBeNull();
    removeLegacyChatPointer();
    expect(localStorage.getItem(CHAT_LEGACY_STORAGE_KEY)).toBeNull();
    expect(localStorage.getItem('unrelated')).toBe('keep');
  });

  it('clears every v4 subject record and the legacy pointer on the reset boundary', () => {
    localStorage.setItem('anywear-chat:v4:iss:one', '{}');
    localStorage.setItem('anywear-chat:v4:iss:two', '{}');
    localStorage.setItem(CHAT_LEGACY_STORAGE_KEY, '{}');
    localStorage.setItem('other-app', 'keep');
    clearChatSessionStorage();
    expect(localStorage.getItem('anywear-chat:v4:iss:one')).toBeNull();
    expect(localStorage.getItem('anywear-chat:v4:iss:two')).toBeNull();
    expect(localStorage.getItem(CHAT_LEGACY_STORAGE_KEY)).toBeNull();
    expect(localStorage.getItem('other-app')).toBe('keep');
  });
});

describe('#528 upgrade clears chat pointers but keeps the preference', () => {
  it('drops v4 selection/pointers/recovery state, keeps thinkingVisible and removes the old records', () => {
    const subject = { iss: 'https://issuer', sub: 'subject-a' };
    const v5Key = chatStorageKeyFor(subject);
    const v4Key = v5Key.replace('anywear-chat:v5:', 'anywear-chat:v4:');
    localStorage.setItem(v4Key, JSON.stringify({
      thinkingVisible: false,
      selectedThreadId: THREAD_A,
      pointers: { [THREAD_A]: { durableRunId: 'run-a', turnId: 'turn-a' } },
    }));
    localStorage.setItem('anywear-chat', JSON.stringify({
      state: { thinkingVisible: true, threadId: THREAD_A, durableRunId: 'run-b', turnId: 'turn-b' },
      version: 3,
    }));
    useChatSessionStore.getState().activateSubject(v5Key);
    const state = useChatSessionStore.getState();
    expect(state.thinkingVisible).toBe(false);
    expect(state.selectedThreadId).toBeNull();
    expect(state.pointers).toEqual({});
    expect(localStorage.getItem(v4Key)).toBeNull();
    expect(localStorage.getItem('anywear-chat')).toBeNull();
    const storedV5 = stored(v5Key);
    expect(storedV5.pointers).toEqual({});
    expect(storedV5.selectedThreadId).toBeNull();
    expect(storedV5.thinkingVisible).toBe(false);
    expect(JSON.stringify(storedV5)).not.toContain('run-a');
    expect(JSON.stringify(storedV5)).not.toContain('turn-a');
  });
});
describe('#528 upgrade keeps auth and the preference, never migrates chat content', () => {
  it('preserves unrelated auth storage and thinkingVisible while dropping v4 pointers/selection and pending state', () => {
    const subject = { iss: 'https://issuer', sub: 'subject-b' };
    const v5Key = chatStorageKeyFor(subject);
    const v4Key = v5Key.replace('anywear-chat:v5:', 'anywear-chat:v4:');
    const authKey = 'CognitoIdentityServiceProvider.fictitious.user.accessToken';
    localStorage.setItem(authKey, 'auth-token-value');
    localStorage.setItem(v4Key, JSON.stringify({
      thinkingVisible: true,
      selectedThreadId: THREAD_A,
      pointers: { [THREAD_A]: { durableRunId: 'run-a', turnId: 'turn-a', pendingEdit: 'x', snapshot: 'y' } },
      transcript: [{ role: 'user', content: 'old transcript' }],
      snapshot: { messages: ['old'] },
    }));
    localStorage.setItem('anywear-chat', JSON.stringify({ state: { thinkingVisible: false, durableRunId: 'run-b' }, version: 3 }));
    useChatSessionStore.getState().activateSubject(v5Key);
    expect(localStorage.getItem(authKey)).toBe('auth-token-value');
    expect(useChatSessionStore.getState().thinkingVisible).toBe(true);
    expect(useChatSessionStore.getState().selectedThreadId).toBeNull();
    expect(useChatSessionStore.getState().pointers).toEqual({});
    expect(localStorage.getItem(v4Key)).toBeNull();
    expect(localStorage.getItem('anywear-chat')).toBeNull();
    const storedV5 = stored(v5Key);
    expect(storedV5.thinkingVisible).toBe(true);
    expect(JSON.stringify(storedV5)).not.toContain('run-a');
    expect(JSON.stringify(storedV5)).not.toContain('old transcript');
    expect(JSON.stringify(storedV5)).not.toContain('snapshot');
  });
});