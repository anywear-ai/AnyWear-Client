import { describe, expect, it, vi } from 'vitest';

import {
  ActionApiError,
  AgentActionsClient,
  parseActionTransition,
  parseAllowActionResult,
} from './actions-api';

const THREAD = '11111111-1111-4111-8111-111111111111';
const ACTION = '55555555-5555-4555-8555-555555555555';
const FROZEN = {
  method: 'POST',
  path: '/vto/generations',
  headers: { 'idempotency-key': 'frozen-service-key' },
  body: { outfit_id: '66666666-6666-4666-8666-666666666666' },
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function client(fetchImpl: (url: string, init: RequestInit) => Promise<Response>) {
  return new AgentActionsClient({
    baseUrl: 'http://agent.test/',
    clientVersion: 28,
    getAuthToken: async () => 'token',
    fetch: fetchImpl,
  });
}

function transition(overrides: Record<string, unknown> = {}) {
  return {
    action_id: ACTION,
    conversation_id: THREAD,
    view_checkpoint_id: 'cp-11',
    ...overrides,
  };
}

describe('#559 Agent action transitions', () => {
  it('parses a transition receipt and a full frozen allow-intent response', () => {
    expect(parseActionTransition(transition({ state: 'declined' }))).toEqual({
      action_id: ACTION, conversation_id: THREAD, state: 'declined', view_checkpoint_id: 'cp-11',
    });
    expect(parseActionTransition(transition({ state: 'open' }))?.state).toBe('open');
    expect(parseActionTransition(transition({}))).toBeNull();
    expect(parseActionTransition(transition({ state: 'cancelled' }))).toBeNull();

    const allowed = parseAllowActionResult({
      ...transition({ state: 'allow_intent' }),
      service_request: FROZEN,
      disclosed_cost: { credits: 1, label: 'one daily AI credit' },
    });
    expect(allowed).toEqual({
      action_id: ACTION,
      conversation_id: THREAD,
      state: 'allow_intent',
      view_checkpoint_id: 'cp-11',
      service_request: {
        method: 'POST',
        path: '/vto/generations',
        idempotency_key: 'frozen-service-key',
        body: FROZEN.body,
      },
      disclosed_cost: { credits: 1, label: 'one daily AI credit' },
    });
    // From an unresolved card, /allow replays the same frozen request without changing state.
    expect(parseAllowActionResult({
      ...transition({ state: 'unknown' }),
      service_request: FROZEN,
      disclosed_cost: { credits: 0, label: 'no charge' },
    })?.state).toBe('unknown');
  });

  it.each([
    ['missing request', {}],
    ['unsupported path', { ...FROZEN, path: '/chat/actions/x' }],
    ['wrong method', { ...FROZEN, method: 'GET' }],
    ['missing key', { ...FROZEN, headers: {} }],
    ['empty key', { ...FROZEN, headers: { 'idempotency-key': '' } }],
    ['oversized key', { ...FROZEN, headers: { 'idempotency-key': 'k'.repeat(129) } }],
    ['non-object body', { ...FROZEN, body: 'x' }],
  ])('rejects a malformed frozen service request: %s', (_label, serviceRequest) => {
    expect(parseAllowActionResult({
      ...transition({ state: 'allow_intent' }),
      service_request: serviceRequest,
      disclosed_cost: null,
    })).toBeNull();
  });

  it('DENY posts the conversation-scoped transition with bearer + client version and no body', async () => {
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      expect(url).toBe(`http://agent.test/chat/threads/${THREAD}/actions/${ACTION}/deny`);
      expect(init.method).toBe('POST');
      expect(init.body).toBeUndefined();
      const headers = new Headers(init.headers);
      expect(headers.get('Authorization')).toBe('Bearer token');
      expect(headers.get('X-AnyWear-Client-Version')).toBe('28');
      return jsonResponse(transition({ state: 'declined' }));
    });
    const receipt = await client(fetchImpl).deny(THREAD, ACTION);
    expect(receipt.state).toBe('declined');
  });

  it('ALLOW posts the conversation-scoped allow route and returns the frozen ordinary Service request', async () => {
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      expect(url).toBe(`http://agent.test/chat/threads/${THREAD}/actions/${ACTION}/allow`);
      expect(init.method).toBe('POST');
      expect(init.body).toBeUndefined();
      return jsonResponse({
        ...transition({ state: 'allow_intent' }),
        service_request: FROZEN,
        disclosed_cost: { credits: 1, label: 'one daily AI credit' },
      });
    });
    const allowed = await client(fetchImpl).allow(THREAD, ACTION);
    expect(allowed.state).toBe('allow_intent');
    expect(allowed.service_request.idempotency_key).toBe('frozen-service-key');
    expect(allowed.service_request.body).toEqual(FROZEN.body);
  });

  it('records an unresolved outcome and a verified submission with their exact bodies', async () => {
    const calls: Array<{ url: string; body: unknown }> = [];
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      const body: unknown = init.body === undefined ? undefined : JSON.parse(String(init.body));
      calls.push({ url, body });
      const transitionName = url.split('/').at(-1);
      if (transitionName === 'unknown') return jsonResponse(transition({ state: 'unknown' }));
      return jsonResponse(transition({ state: 'submitted', effect_id: 'generation-9' }));
    });
    const actions = client(fetchImpl);
    const unknown = await actions.reportUnknown(THREAD, ACTION, 'service_response_lost');
    expect(unknown.state).toBe('unknown');
    const submitted = await actions.recordSubmitted(THREAD, ACTION, 'generation-9');
    expect(submitted).toEqual({
      action_id: ACTION, conversation_id: THREAD, state: 'submitted', view_checkpoint_id: 'cp-11', effect_id: 'generation-9',
    });
    expect(calls).toEqual([
      { url: `http://agent.test/chat/threads/${THREAD}/actions/${ACTION}/unknown`, body: { reason: 'service_response_lost' } },
      { url: `http://agent.test/chat/threads/${THREAD}/actions/${ACTION}/submitted`, body: { effect_id: 'generation-9' } },
    ]);
  });

  it('exposes the current state of a 409 action_conflict so the card shows the durable outcome', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ error: 'action_conflict', state: 'submitted' }, 409));
    const error = await client(fetchImpl).allow(THREAD, ACTION).catch((failure: unknown) => failure);
    expect(error).toBeInstanceOf(ActionApiError);
    expect(error).toMatchObject({ status: 409, code: 'action_conflict', state: 'submitted' });
  });

  it('rejects a success response that does not carry a usable state/receipt', async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ action_id: ACTION }));
    await expect(client(fetchImpl).deny(THREAD, ACTION)).rejects.toThrow();
  });
});
