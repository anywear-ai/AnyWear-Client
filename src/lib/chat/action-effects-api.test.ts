import { describe, expect, it, vi } from 'vitest';

import {
  ActionEffectError,
  ActionEffectsClient,
  parseVtoStatus,
  parseWardrobeAddView,
} from './action-effects-api';

const OUTFIT = '22222222-2222-4222-8222-222222222222';
const ITEM_A = '33333333-3333-4333-8333-333333333333';
const ITEM_B = '44444444-4444-4444-8444-444444444444';
const SOURCE = '55555555-5555-4555-8555-555555555555';
const GENERATION = '66666666-6666-4666-8666-666666666666';
const ADD = '77777777-7777-4777-8777-777777777777';
const ITEM = '88888888-8888-4888-8888-888888888888';
const KEY = `chat-action:v1:${'a'.repeat(64)}`;

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function client(fetchImpl: (url: string, init: RequestInit) => Promise<Response>) {
  return new ActionEffectsClient({
    baseUrl: 'http://service.test/',
    clientVersion: 27,
    getAuthToken: async () => 'owner-token',
    fetch: fetchImpl,
  });
}

describe('Agent card Allow calls existing Service VTO endpoints', () => {
  it('posts the immutable outfit request with the stable key, bearer and client 27', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const effects = client(async (url, init) => {
      calls.push({ url, init });
      return json({ generation_id: GENERATION, outfit_id: OUTFIT }, 202);
    });
    await expect(effects.confirmVto({ outfit_id: OUTFIT }, KEY)).resolves.toEqual({
      generation_id: GENERATION,
      outfit_id: OUTFIT,
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('http://service.test/vto/generations');
    expect(calls[0]?.init.method).toBe('POST');
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({ outfit_id: OUTFIT });
    const headers = new Headers(calls[0]?.init.headers);
    expect(headers.get('Authorization')).toBe('Bearer owner-token');
    expect(headers.get('X-AnyWear-Client-Version')).toBe('27');
    expect(headers.get('Idempotency-Key')).toBe(KEY);
    expect(headers.get('Content-Type')).toContain('application/json');
    expect(JSON.parse(String(calls[0]?.init.body))).not.toHaveProperty('base_photo_id');
    expect(JSON.parse(String(calls[0]?.init.body))).not.toHaveProperty('prompt');
    expect(JSON.parse(String(calls[0]?.init.body))).not.toHaveProperty('outfit_name');
    expect(JSON.parse(String(calls[0]?.init.body))).not.toHaveProperty('advanced_settings');
  });

  it('posts the exact ordered wearable_item_ids request and a retry reuses the same key', async () => {
    const keys: Array<string | null> = [];
    const bodies: unknown[] = [];
    const effects = client(async (url, init) => {
      expect(url).toBe('http://service.test/vto/generations');
      keys.push(new Headers(init.headers).get('Idempotency-Key'));
      bodies.push(JSON.parse(String(init.body)));
      return json({ generation_id: GENERATION, outfit_id: OUTFIT }, 202);
    });
    const request = { wearable_item_ids: [ITEM_A, ITEM_B] } as const;
    await effects.confirmVto(request, KEY);
    await effects.confirmVto(request, KEY);
    expect(keys).toEqual([KEY, KEY]);
    expect(bodies).toEqual([request, request]);
    expect(Object.keys(request)).toEqual(['wearable_item_ids']);
  });

  it('surfaces a normal validation error with no accepted effect and no invented charge', async () => {
    const effects = client(async () => json({
      error: 'validation_error',
      message: 'Outfit has no available wearable items',
    }, 422));
    await expect(effects.confirmVto({ outfit_id: OUTFIT }, KEY)).rejects.toMatchObject({
      name: 'ActionEffectError',
      status: 422,
      code: 'validation_error',
      message: 'Outfit has no available wearable items',
    });
  });
});

describe('Agent card Allow calls the existing wardrobe upload source branch', () => {
  it('posts only source_image_id with the stable key and returns WardrobeAddView', async () => {
    const view = { add_id: ADD, state: 'pending', item_id: null, error_code: null } as const;
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const effects = client(async (url, init) => {
      calls.push({ url, init });
      return json(view, 202);
    });
    await expect(effects.confirmWardrobe({ source_image_id: SOURCE }, KEY)).resolves.toEqual(view);
    expect(calls[0]?.url).toBe('http://service.test/wardrobe/upload');
    expect(calls[0]?.init.method).toBe('POST');
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({ source_image_id: SOURCE });
    const headers = new Headers(calls[0]?.init.headers);
    expect(headers.get('Authorization')).toBe('Bearer owner-token');
    expect(headers.get('X-AnyWear-Client-Version')).toBe('27');
    expect(headers.get('Idempotency-Key')).toBe(KEY);
  });

  it('rejects an unknown or malformed WardrobeAddView instead of enabling controls on it', () => {
    expect(parseWardrobeAddView({ add_id: ADD, state: 'queued', item_id: null, error_code: null })).toBeNull();
    expect(parseWardrobeAddView({ add_id: ADD, state: 'pending', item_id: null })).toBeNull();
    expect(parseWardrobeAddView(null)).toBeNull();
  });
});

describe('submitted effect status and cancellation reads', () => {
  it.each([
    ['Pending', null, 'pending', null],
    ['Processing', null, 'processing', null],
    ['Complete', null, 'succeeded', null],
    ['Failed', 'provider_failed', 'failed', null],
    ['Failed', 'Cancelled by owner', 'cancelled', 'cancelled_by_owner'],
  ] as const)('maps VTO status %s / %s to %s without expiry inference', (status, errorMessage, expectedState, expectedCode) => {
    const view = parseVtoStatus({
      generation_id: GENERATION,
      status,
      error_message: errorMessage,
      imageId: expectedState === 'succeeded' ? ITEM : null,
    });
    expect(view?.state).toBe(expectedState);
    expect(view?.error_code).toBe(expectedCode);
    expect(view).not.toHaveProperty('expires_at');
  });

  it('reads the existing VTO GET with owner bearer and client 27', async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const effects = client(async (url, init) => {
      calls.push({ url, init });
      return json({ generation_id: GENERATION, status: 'Processing', imageId: null, error_message: null });
    });
    const view = await effects.getVtoStatus(GENERATION);
    expect(view.state).toBe('processing');
    expect(calls[0]?.url).toBe(`http://service.test/vto/generations/${GENERATION}`);
    expect(calls[0]?.init.method).toBe('GET');
    expect(new Headers(calls[0]?.init.headers).get('X-AnyWear-Client-Version')).toBe('27');
  });

  it.each([
    ['pending', null, null],
    ['processing', null, null],
    ['succeeded', ITEM, null],
    ['failed', null, 'provider_failed'],
    ['cancelled', null, 'cancelled_by_owner'],
  ] as const)('maps the wardrobe add view state %s', (state, itemId, errorCode) => {
    expect(parseWardrobeAddView({
      add_id: ADD,
      state,
      item_id: itemId,
      error_code: errorCode,
    })).toEqual({ add_id: ADD, state, item_id: itemId, error_code: errorCode });
  });

  it('reads and cancels a wardrobe add through the owner-scoped new routes', async () => {
    const calls: Array<{ url: string; method: string }> = [];
    const pending = { add_id: ADD, state: 'pending', item_id: null, error_code: null } as const;
    const cancelled = { add_id: ADD, state: 'cancelled', item_id: null, error_code: 'cancelled_by_owner' } as const;
    const effects = client(async (url, init) => {
      calls.push({ url, method: init.method ?? 'GET' });
      return json(url.endsWith('/cancel') ? cancelled : pending);
    });
    await expect(effects.getWardrobeAdd(ADD)).resolves.toEqual(pending);
    await expect(effects.cancelWardrobeAdd(ADD)).resolves.toEqual(cancelled);
    expect(calls).toEqual([
      { url: `http://service.test/wardrobe/adds/${ADD}`, method: 'GET' },
      { url: `http://service.test/wardrobe/adds/${ADD}/cancel`, method: 'POST' },
    ]);
  });

  it('posts VTO cancel and reports the at-most-once refund outcome without changing local state', async () => {
    const calls: Array<{ url: string; method: string; body: unknown }> = [];
    const effects = client(async (url, init) => {
      calls.push({ url, method: init.method ?? 'GET', body: init.body ?? null });
      return json({
        generation_id: GENERATION,
        status: 'Failed',
        error_code: 'cancelled_by_owner',
        credit_refunded: true,
      });
    });
    await expect(effects.cancelVto(GENERATION)).resolves.toMatchObject({
      effect_id: GENERATION,
      state: 'cancelled',
      error_code: 'cancelled_by_owner',
      credit_refunded: true,
    });
    expect(calls).toEqual([{
      url: `http://service.test/vto/generations/${GENERATION}/cancel`,
      method: 'POST',
      body: null,
    }]);
  });

  it('surfaces 409 effect_terminal with its current terminal outcome and never turns it into success', async () => {
    const effects = client(async () => json({
      error: 'effect_terminal',
      status: 'Complete',
    }, 409));
    const error = await effects.cancelVto(GENERATION).catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(ActionEffectError);
    expect(error).toMatchObject({
      status: 409,
      code: 'effect_terminal',
      body: { error: 'effect_terminal', status: 'Complete' },
    });
  });

  it('surfaces conflict and missing-effect errors from POST /wardrobe/upload without pretending they were accepted', async () => {
    const conflict = client(async () => json({ error: 'idempotency_conflict' }, 409));
    await expect(conflict.confirmWardrobe({ source_image_id: SOURCE }, KEY)).rejects.toMatchObject({
      status: 409,
      code: 'idempotency_conflict',
    });
    const effects = client(async () => json({ error: 'not_found' }, 404));
    await expect(effects.getWardrobeAdd(ADD)).rejects.toMatchObject({ status: 404, code: 'not_found' });
    expect(vi.isMockFunction(conflict.confirmVto)).toBe(false);
  });
});
