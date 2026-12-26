// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('aws-amplify/auth', () => ({
  fetchAuthSession: vi.fn(async () => ({ tokens: { accessToken: { toString: () => 'token' } } })),
}));

import {
  refreshChatCapabilities,
  resetChatCapabilityRead,
  useChatCapabilityStore,
} from './chatCapabilityStore';

const BASE = { image_input: { available: false }, image_output: { max_images_per_message: 4 } };
const enabled = { ...BASE, conversations: { version: 2, enabled: true } };
const disabled = { ...BASE, conversations: { version: 2, enabled: false } };

function response(body: unknown, status = 200): Promise<Response> {
  return Promise.resolve(new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  }));
}

beforeEach(() => {
  useChatCapabilityStore.getState().reset();
  resetChatCapabilityRead();
});

describe('the required conversations capability gate', () => {
  it('enables only for the version-2 enabled capability and can be downgraded by a later successful read', async () => {
    await expect(refreshChatCapabilities(() => response(enabled))).resolves.toBe(true);
    expect(useChatCapabilityStore.getState()).toMatchObject({ loaded: true, loading: false, conversationsEnabled: true });
    await expect(refreshChatCapabilities(() => response(disabled))).resolves.toBe(false);
    expect(useChatCapabilityStore.getState()).toMatchObject({ loaded: true, loading: false, conversationsEnabled: false });
  });

  it('treats absent, false, unsupported and failed reads as unavailable', async () => {
    for (const [body, status] of [
      [BASE, 200],
      [disabled, 200],
      [{ ...BASE, conversations: { version: 1, enabled: true } }, 200],
      [{ error: 'internal' }, 500],
    ] as const) {
      useChatCapabilityStore.getState().reset();
      resetChatCapabilityRead();
      await expect(refreshChatCapabilities(() => response(body, status))).resolves.toBe(false);
      expect(useChatCapabilityStore.getState()).toMatchObject({ loaded: true, conversationsEnabled: false });
    }
  });

  it('drops a late old-subject read after reset and lets the new read stand', async () => {
    let resolveOld!: (value: Response) => void;
    const oldRead = refreshChatCapabilities(() => new Promise<Response>((resolve) => { resolveOld = resolve; }));
    await vi.waitFor(() => { expect(typeof resolveOld).toBe('function'); });
    resetChatCapabilityRead();
    useChatCapabilityStore.getState().reset();
    resolveOld(await response(enabled));
    await expect(oldRead).resolves.toBe(false);
    expect(useChatCapabilityStore.getState()).toMatchObject({ loaded: false, conversationsEnabled: false });

    await expect(refreshChatCapabilities(() => response(disabled))).resolves.toBe(false);
    expect(useChatCapabilityStore.getState()).toMatchObject({ loaded: true, conversationsEnabled: false });
  });
});
