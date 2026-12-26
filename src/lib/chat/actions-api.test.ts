import { describe, expect, it, vi } from 'vitest';

import {
  ActionApiError,
  ServiceActionsClient,
  actionViewFromErrorBody,
  highestGateToRepair,
  parseActionView,
  parseOpenSummaries,
  type ActionView,
} from './actions-api';

const ACTION = '11111111-1111-4111-8111-111111111111';
const APPROVAL = '22222222-2222-4222-8222-222222222222';
const OTHER_ACTION = '33333333-3333-4333-8333-333333333333';
const OTHER_APPROVAL = '44444444-4444-4444-8444-444444444444';

function view(overrides: Partial<ActionView> = {}): ActionView {
  return {
    action_id: ACTION,
    approval_id: APPROVAL,
    kind: 'vto.start',
    status: 'proposed',
    gate_seq: 1,
    selection: { mode: 'outfit', outfit_id: '55555555-5555-4555-8555-555555555555', outfit_name: 'Weekend' },
    credit_cost: 1,
    created_at: '2026-12-22T10:00:00.000Z',
    expires_at: '2026-12-23T10:00:00.000Z',
    decided_at: null,
    terminal_at: null,
    receipt: null,
    refund: null,
    error_code: null,
    ...overrides,
  };
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function client(fetchImpl: (url: string, init: RequestInit) => Promise<Response>) {
  return new ServiceActionsClient({
    baseUrl: 'http://service.test/',
    clientVersion: 26,
    getAuthToken: async () => 'token',
    fetch: fetchImpl,
  });
}

describe('#554 Service ActionView parsing', () => {
  it('parses the frozen action view and tolerates a numeric-string gate_seq', () => {
    const parsed = parseActionView({ ...view(), gate_seq: '7' });
    expect(parsed).toMatchObject({ action_id: ACTION, approval_id: APPROVAL, status: 'proposed', gate_seq: 7 });
    expect(parseActionView({ ...view(), refund: { amount: 1, refunded_at: '2026-12-22T12:00:00.000Z' } })?.refund)
      .toEqual({ amount: 1, refunded_at: '2026-12-22T12:00:00.000Z' });
    expect(parseActionView({ action_id: ACTION })).toBeNull();
    expect(parseActionView(null)).toBeNull();
  });

  it('reads the current view a 409 error body carries', () => {
    const closed = view({ status: 'cancelled', error_code: 'cancelled_by_owner' });
    expect(actionViewFromErrorBody({ error: 'action_terminal', action: closed })).toEqual(closed);
    expect(actionViewFromErrorBody({ error: 'action_closed', view: closed })).toEqual(closed);
    expect(actionViewFromErrorBody(closed)).toEqual(closed);
    expect(actionViewFromErrorBody({ error: 'action_closed' })).toBeNull();
  });

  it('parses the owner-scoped open summaries', () => {
    const summaries = parseOpenSummaries({
      open: [{
        conversation_id: 'thread-1',
        action_id: ACTION,
        approval_id: APPROVAL,
        kind: 'vto.start',
        expires_at: '2026-12-23T10:00:00.000Z',
      }],
    });
    expect(summaries).toHaveLength(1);
    expect(summaries[0]?.conversation_id).toBe('thread-1');
    expect(() => parseOpenSummaries({})).toThrow();
  });
});

describe('#554 Service action REST client', () => {
  it('reads an action with bearer + X-AnyWear-Client-Version 26', async () => {
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      expect(url).toBe(`http://service.test/chat/actions/${ACTION}`);
      const headers = new Headers(init.headers);
      expect(headers.get('Authorization')).toBe('Bearer token');
      expect(headers.get('X-AnyWear-Client-Version')).toBe('26');
      return json(view());
    });
    expect((await client(fetchImpl).getAction(ACTION)).status).toBe('proposed');
  });

  it('Allow/Deny call Service decision with the approval id, never an Agent route', async () => {
    const bodies: unknown[] = [];
    const urls: string[] = [];
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      urls.push(url);
      bodies.push(JSON.parse(String(init.body)));
      return json(view({ status: 'confirmed', decided_at: '2026-12-22T11:00:00.000Z' }));
    });
    const actions = client(fetchImpl);
    await actions.decide(ACTION, APPROVAL, 'allow');
    await actions.decide(ACTION, APPROVAL, 'deny');
    expect(urls).toEqual([
      `http://service.test/chat/actions/${ACTION}/decision`,
      `http://service.test/chat/actions/${ACTION}/decision`,
    ]);
    expect(bodies).toEqual([
      { approval_id: APPROVAL, decision: 'allow' },
      { approval_id: APPROVAL, decision: 'deny' },
    ]);
    expect(urls.some((url) => url.includes('/chat/replies') || url.includes('/chat/threads'))).toBe(false);
  });

  it('surfaces a 409 action_closed with its typed code and current view', async () => {
    const closed = view({ status: 'declined', error_code: 'cancelled_by_owner' });
    const fetchImpl = vi.fn(async () => json({ error: 'action_closed', action: closed }, 409));
    const error = await client(fetchImpl).decide(ACTION, APPROVAL, 'allow').catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ActionApiError);
    expect(error).toMatchObject({ status: 409, code: 'action_closed' });
    expect(actionViewFromErrorBody((error as ActionApiError).body)).toEqual(closed);
  });

  it('calls cancel and owner-request-driven activate with the containing message id', async () => {
    const calls: Array<{ url: string; body: unknown; method: string }> = [];
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      calls.push({ url, body: init.body === undefined ? null : JSON.parse(String(init.body)), method: String(init.method) });
      return json(view({ status: 'proposed' }));
    });
    const actions = client(fetchImpl);
    await actions.cancel(ACTION);
    await actions.activate(ACTION, APPROVAL, '66666666-6666-4666-8666-666666666666');
    expect(calls[0]).toEqual({ url: `http://service.test/chat/actions/${ACTION}/cancel`, body: null, method: 'POST' });
    expect(calls[1]).toEqual({
      url: `http://service.test/chat/actions/${ACTION}/activate`,
      body: { approval_id: APPROVAL, source_message_id: '66666666-6666-4666-8666-666666666666' },
      method: 'POST',
    });
  });

  it('sends open-summaries for the page conversation ids', async () => {
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      expect(url).toBe('http://service.test/chat/actions/open-summaries');
      expect(JSON.parse(String(init.body))).toEqual({ conversation_ids: ['a', 'b'] });
      return json({ open: [] });
    });
    expect(await client(fetchImpl).openSummaries(['a', 'b'])).toEqual([]);
  });
});

describe('#554 activation repair candidate rule', () => {
  function reference(actionId: string, approvalId: string, messageId: string) {
    return { actionId, approvalId, messageId };
  }

  it('chooses the highest gate_seq registered reference', () => {
    const refs = [
      reference(ACTION, APPROVAL, 'm1'),
      reference(OTHER_ACTION, OTHER_APPROVAL, 'm2'),
    ];
    const views = new Map<string, ActionView>([
      [ACTION, view({ status: 'registered', gate_seq: 5 })],
      [OTHER_ACTION, view({ action_id: OTHER_ACTION, approval_id: OTHER_APPROVAL, status: 'registered', gate_seq: 9 })],
    ]);
    expect(highestGateToRepair(refs, views)).toEqual({
      actionId: OTHER_ACTION,
      approvalId: OTHER_APPROVAL,
      sourceMessageId: 'm2',
    });
  });

  it('never attempts a lower registered reference while a higher one is registered, proposed or activated', () => {
    const refs = [
      reference(ACTION, APPROVAL, 'm1'),
      reference(OTHER_ACTION, OTHER_APPROVAL, 'm2'),
    ];
    const lowerRegistered = view({ status: 'registered', gate_seq: 5 });
    for (const status of ['proposed', 'confirmed', 'processing', 'succeeded', 'failed', 'declined', 'expired', 'cancelled']) {
      const views = new Map<string, ActionView>([
        [ACTION, lowerRegistered],
        [OTHER_ACTION, view({ action_id: OTHER_ACTION, approval_id: OTHER_APPROVAL, status, gate_seq: 9 })],
      ]);
      expect(highestGateToRepair(refs, views)).toBeNull();
    }
    const views = new Map<string, ActionView>([
      [ACTION, lowerRegistered],
      [OTHER_ACTION, view({ action_id: OTHER_ACTION, approval_id: OTHER_APPROVAL, status: 'registered', gate_seq: 9 })],
    ]);
    expect(highestGateToRepair(refs, views)?.actionId).toBe(OTHER_ACTION);
  });

  it('returns null when the highest reference is not registered or its view is unknown', () => {
    const refs = [reference(ACTION, APPROVAL, 'm1')];
    expect(highestGateToRepair(refs, new Map())).toBeNull();
    expect(highestGateToRepair(refs, new Map([[ACTION, view({ status: 'proposed' })]]))).toBeNull();
    expect(highestGateToRepair([], new Map())).toBeNull();
  });
});
