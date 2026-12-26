// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';

import {
  clearMemoryIntentsForTests,
  intentFingerprint,
  requestKeyForIntent,
  requestKeyStorageKey,
  settleIntent,
  type IntentIdentity,
} from './request-key-store';
import type { ChatMessagePart } from './chat-session-api';
import { clearChatSessionStorage } from '../../store/chatSessionStore';

const SUBJECT = 'anywear-chat:v5:issuer:subject';
const OTHER_SUBJECT = 'anywear-chat:v5:issuer:other';
const THREAD = '11111111-1111-4111-8111-111111111111';
const OTHER_THREAD = '22222222-2222-4222-8222-222222222222';

const hello: ChatMessagePart[] = [{ type: 'text', text: 'hello' }];

function identity(overrides: Partial<IntentIdentity> = {}): IntentIdentity {
  return {
    subjectKey: SUBJECT,
    kind: 'send',
    conversationId: THREAD,
    targetId: null,
    parts: hello,
    ...overrides,
  };
}

beforeEach(() => {
  localStorage.clear();
  clearMemoryIntentsForTests();
});

describe('#559 persisted admission request keys', () => {
  it('returns the same key for the same intent and mints a fresh key for a new intent', () => {
    const first = requestKeyForIntent(identity());
    expect(first).toMatch(/^[0-9a-f-]{36}$/);
    expect(requestKeyForIntent(identity())).toBe(first);
    expect(requestKeyForIntent(identity({ parts: [{ type: 'text', text: 'different' }] }))).not.toBe(first);
    expect(requestKeyForIntent(identity({ kind: 'edit', targetId: 'u1', parts: [{ type: 'text', text: 'edited' }] })))
      .not.toBe(first);
    expect(requestKeyForIntent(identity({ conversationId: OTHER_THREAD }))).not.toBe(first);
  });

  it('persists the key (not transcript content) in the per-subject store across a fresh read', () => {
    const key = requestKeyForIntent(identity());
    const raw = localStorage.getItem(requestKeyStorageKey(SUBJECT));
    expect(raw).not.toBeNull();
    expect(raw).toContain(key);
    expect(raw).toContain(THREAD);
    expect(raw).not.toContain('hello');
    // A new tab reading the same subject store uses the same key.
    clearMemoryIntentsForTests();
    expect(requestKeyForIntent(identity())).toBe(key);
    // Another subject never inherits it.
    expect(requestKeyForIntent(identity({ subjectKey: OTHER_SUBJECT }))).not.toBe(key);
  });

  it('settles one intent on a definite receipt: the same intent later is genuinely new and gets a new key', () => {
    const key = requestKeyForIntent(identity());
    settleIntent(identity());
    expect(requestKeyForIntent(identity())).not.toBe(key);
    // Settling the other intent does not disturb a different pending intent.
    const pending = requestKeyForIntent(identity({ parts: [{ type: 'text', text: 'pending' }] }));
    settleIntent(identity());
    expect(requestKeyForIntent(identity({ parts: [{ type: 'text', text: 'pending' }] }))).toBe(pending);
  });

  it('the one chat reset boundary clears pending keys for every subject', () => {
    const key = requestKeyForIntent(identity());
    expect(localStorage.getItem(requestKeyStorageKey(SUBJECT))).not.toBeNull();
    clearChatSessionStorage();
    expect(localStorage.getItem(requestKeyStorageKey(SUBJECT))).toBeNull();
    expect(requestKeyForIntent(identity())).not.toBe(key);
  });

  it('fingerprints canonically regardless of object key order', () => {
    const a = intentFingerprint('send', THREAD, null, [{
      type: 'image', image_id: 'i', mime_type: 'image/png', width: 1, height: 2, alt: null,
    }]);
    const b = intentFingerprint('send', THREAD, null, [{
      alt: null, height: 2, width: 1, mime_type: 'image/png', image_id: 'i', type: 'image',
    }]);
    // Same typed part, different literal key order (runtime objects always use
    // the typed field order, so this is a pure stability check).
    expect(a).toBe(b);
  });
});
