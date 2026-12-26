import { describe, expect, it } from 'vitest';

import type {
  ChatActionPart,
  ChatActionStatePart,
  ChatMessageView,
} from './chat-session-api';
import { deriveActionCards } from './action-cards';

const THREAD = '11111111-1111-4111-8111-111111111111';
const OUTFIT = '44444444-4444-4444-8444-444444444444';
const SOURCE = '77777777-7777-4777-8777-777777777777';

function vtoAction(actionId: string, createdAt = '2000-01-01T00:00:00.000Z'): ChatActionPart {
  return {
    type: 'action',
    version: 1,
    action_id: actionId,
    kind: 'vto.start',
    request: { outfit_id: OUTFIT },
    selection: { mode: 'outfit', outfit_id: OUTFIT, outfit_name: 'Weekend Casual' },
    credit_cost: 1,
    created_at: createdAt,
  };
}

function wardrobeAction(actionId: string): ChatActionPart {
  return {
    type: 'action',
    version: 1,
    action_id: actionId,
    kind: 'wardrobe.add_item',
    request: { source_image_id: SOURCE },
    selection: { source_image_id: SOURCE, content_type: 'image/jpeg', byte_size: 12345 },
    credit_cost: 0,
    created_at: '2000-01-01T00:00:00.000Z',
  };
}

function message(
  messageId: string,
  overrides: Partial<ChatMessageView> = {},
): ChatMessageView {
  return {
    message_id: messageId,
    parent_id: null,
    role: 'assistant',
    status: 'complete',
    parts: [],
    version: 1,
    created_at: '2026-12-22T11:00:00.000Z',
    terminal_at: '2026-12-22T11:00:01.000Z',
    error_code: null,
    ...overrides,
  };
}

function state(actionId: string, value: 'declined' | 'submitted', effectId: string | null = null): ChatActionStatePart {
  return value === 'declined'
    ? { type: 'action_state', version: 1, action_id: actionId, state: 'declined', effect_id: null }
    : {
        type: 'action_state',
        version: 1,
        action_id: actionId,
        state: 'submitted',
        effect_id: effectId ?? '88888888-8888-4888-8888-888888888888',
      };
}

describe('Agent-owned action card derivation from live message history', () => {
  it('highlights only the newest open v1 action by conversation order and keeps older open cards usable', () => {
    const first = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const middle = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const newest = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    const resolvedNewest = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    const cards = deriveActionCards(THREAD, [
      message('m1', { parts: [{ type: 'text', text: 'first' }, vtoAction(first)] }),
      message('m2', { parts: [vtoAction(middle), state(middle, 'declined')] }),
      message('m3', { parts: [wardrobeAction(newest)] }),
      message('m4', { parts: [vtoAction(resolvedNewest), state(resolvedNewest, 'submitted')] }),
    ]);
    expect(cards.map((card) => [card.action.action_id, card.current])).toEqual([
      [first, false],
      [middle, false],
      [newest, true],
      [resolvedNewest, false],
    ]);
    expect(cards[0]?.state).toBeNull();
    expect(cards[1]?.state?.state).toBe('declined');
    expect(cards[2]?.state).toBeNull();
    expect(cards[3]?.state?.state).toBe('submitted');
  });

  it('moves current to an older open card when the newer one is declined or submitted', () => {
    const older = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const newer = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    for (const resolved of [
      state(newer, 'declined'),
      state(newer, 'submitted'),
    ]) {
      const cards = deriveActionCards(THREAD, [
        message('m1', { parts: [vtoAction(older)] }),
        message('m2', { parts: [vtoAction(newer), resolved] }),
      ]);
      expect(cards.find((card) => card.action.action_id === older)?.current).toBe(true);
      expect(cards.find((card) => card.action.action_id === newer)?.current).toBe(false);
    }
  });

  it('has no current card when every visible v1 card has local state', () => {
    const first = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const cards = deriveActionCards(THREAD, [
      message('m1', { parts: [vtoAction(first), state(first, 'declined')] }),
    ]);
    expect(cards).toHaveLength(1);
    expect(cards[0]?.current).toBe(false);
  });

  it('reads state only from the same assistant message and only for the matching action_id', () => {
    const action = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const other = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const cards = deriveActionCards(THREAD, [
      message('m1', { parts: [vtoAction(action), state(other, 'declined')] }),
      message('m2', { parts: [state(action, 'submitted')] }),
    ]);
    expect(cards).toHaveLength(1);
    expect(cards[0]?.state).toBeNull();
    expect(cards[0]?.current).toBe(true);
  });

  it('excludes v1 action parts on user, pending, running or failed messages from visibility', () => {
    const first = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const second = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const cards = deriveActionCards(THREAD, [
      message('u1', { role: 'user', parts: [vtoAction(first)] }),
      message('a1', { status: 'pending', parts: [vtoAction(first)] }),
      message('a2', { status: 'running', parts: [vtoAction(first)] }),
      message('a3', { status: 'failed', parts: [vtoAction(first)] }),
      message('a4', { parts: [vtoAction(second)] }),
    ]);
    expect(cards.map((card) => card.action.action_id)).toEqual([second]);
    expect(cards[0]?.current).toBe(true);
  });

  it('never depends on created_at age: an ancient card is still visible and current/open', () => {
    const old = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const cards = deriveActionCards(THREAD, [
      message('m1', { parts: [vtoAction(old, '2000-01-01T00:00:00.000Z')] }),
    ]);
    expect(cards[0]?.current).toBe(true);
    expect(cards[0]?.state).toBeNull();
    expect(JSON.stringify(cards[0])).not.toMatch(/expires_at|expiresAt|expiry|countdown/);
  });
});
