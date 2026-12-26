import { describe, expect, it } from 'vitest';

import {
  ACTION_CONFIRMATION_PREFIX,
  deriveActionConfirmationKey,
  type ActionConfirmationIdentity,
} from './action-confirmation';

const VTO: ActionConfirmationIdentity = {
  conversationId: '11111111-1111-4111-8111-111111111111',
  assistantMessageId: '22222222-2222-4222-8222-222222222222',
  actionId: '33333333-3333-4333-8333-333333333333',
  kind: 'vto.start',
};

const WARDROBE: ActionConfirmationIdentity = {
  conversationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  assistantMessageId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  actionId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  kind: 'wardrobe.add_item',
};

describe('the Agent-owned card stable confirmation key', () => {
  it('matches the published known vector for a vto.start card', async () => {
    await expect(deriveActionConfirmationKey(VTO)).resolves.toBe(
      'chat-action:v1:7675680511a0f44ae02a5af895565d32e933be324c2b5b2f56f03c97529b63cb',
    );
  });

  it('matches the published known vector for a wardrobe.add_item card', async () => {
    await expect(deriveActionConfirmationKey(WARDROBE)).resolves.toBe(
      'chat-action:v1:7d2a3d66376c2b0d315fe0083f094cd848becfebd372df9d37eca92a49054780',
    );
  });

  it('is 79 ASCII characters: the fixed prefix plus lowercase SHA-256 hex', async () => {
    const key = await deriveActionConfirmationKey(VTO);
    expect(ACTION_CONFIRMATION_PREFIX).toBe('chat-action:v1:');
    expect(key).toHaveLength(79);
    expect(key).toMatch(/^chat-action:v1:[0-9a-f]{64}$/);
    expect(key).toBe(key.toLowerCase());
  });

  it('recomputes identically for every retry and after a reload', async () => {
    const retries = await Promise.all(
      Array.from({ length: 8 }, () => deriveActionConfirmationKey({ ...VTO })),
    );
    expect(new Set(retries).size).toBe(1);
    expect(await deriveActionConfirmationKey({ ...VTO })).toBe(retries[0]);
  });

  it('changes with each of conversation, assistant message, action id and kind', async () => {
    const baseline = await deriveActionConfirmationKey(VTO);
    const variants: ActionConfirmationIdentity[] = [
      { ...VTO, conversationId: '11111111-1111-4111-8111-111111111112' },
      { ...VTO, assistantMessageId: '22222222-2222-4222-8222-222222222223' },
      { ...VTO, actionId: '33333333-3333-4333-8333-333333333334' },
      { ...VTO, kind: 'wardrobe.add_item' },
    ];
    for (const variant of variants) {
      const key = await deriveActionConfirmationKey(variant);
      expect(key).toMatch(/^chat-action:v1:[0-9a-f]{64}$/);
      expect(key).not.toBe(baseline);
    }
  });
});
