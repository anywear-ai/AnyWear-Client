import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchAuthSession } from 'aws-amplify/auth';

import { listPendingApprovals, submitApproval } from './chat-approvals';
import { useAuthStore } from '../store/authStore';

vi.mock('aws-amplify/auth', () => ({
  fetchAuthSession: vi.fn(),
  signOut: vi.fn(),
}));

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('submitApproval', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    useAuthStore.setState({ isAuthenticated: true, isSigningOut: false, logoutError: null });
    vi.mocked(fetchAuthSession).mockResolvedValue({
      tokens: { accessToken: { toString: () => 'access-token' } },
    } as Awaited<ReturnType<typeof fetchAuthSession>>);
  });

  it('accepts a 202 and reports whether the run resumed', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse(202, { status: 'accepted', approval_id: 'a1' }))
      .mockResolvedValueOnce(jsonResponse(202, { status: 'accepted', approval_id: 'a1', resumed: true }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(submitApproval('a1', 'approve')).resolves.toEqual({
      kind: 'accepted',
      approvalId: 'a1',
      resumed: false,
    });
    await expect(submitApproval('a1', 'approve')).resolves.toEqual({
      kind: 'accepted',
      approvalId: 'a1',
      resumed: true,
    });
  });

  it('sends exactly one request per decision, with no reason key when absent', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(202, { status: 'accepted' }));
    vi.stubGlobal('fetch', fetchMock);

    await submitApproval('a2', 'reject');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://localhost:3000/chat/approvals/a2');
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({ decision: 'reject' });
    expect((init.headers as Headers).get('Authorization')).toBe('Bearer access-token');
  });

  it('sends the reason when one is given', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(202, { status: 'accepted' }));
    vi.stubGlobal('fetch', fetchMock);

    await submitApproval('a2', 'reject', 'not this piece');

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({ decision: 'reject', reason: 'not this piece' });
  });

  it.each([
    [409, { error: 'approval_expired' }, { kind: 'expired' }],
    [409, { error: 'approval_already_decided' }, { kind: 'already_decided' }],
    [404, { error: 'not_found' }, { kind: 'not_found' }],
    [422, { error: 'invalid_request' }, { kind: 'invalid' }],
  ] as const)('maps %s %o to %o', async (status, body, expected) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(status, body)));

    await expect(submitApproval('a3', 'approve')).resolves.toEqual(expected);
  });

  it('reports a 5xx as unavailable with its codes', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(503, {
      error: 'service_not_configured',
    })));

    await expect(submitApproval('a4', 'approve')).resolves.toEqual({
      kind: 'unavailable',
      codes: ['service_not_configured'],
    });
  });

  it('reports a 401 as unauthorized', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(401, { error: 'unauthorized' })));
    vi.mocked(fetchAuthSession).mockResolvedValue({
      tokens: { accessToken: { toString: () => 'access-token' } },
    } as Awaited<ReturnType<typeof fetchAuthSession>>);

    await expect(submitApproval('a5', 'approve')).resolves.toEqual({ kind: 'unauthorized' });
  });

  it('reports any other status as unknown, with the status', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(418, { error: 'teapot' })));

    await expect(submitApproval('a6', 'approve')).resolves.toEqual({ kind: 'unknown', status: 418 });
  });
});

describe('listPendingApprovals', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    vi.mocked(fetchAuthSession).mockResolvedValue({
      tokens: { accessToken: { toString: () => 'access-token' } },
    } as Awaited<ReturnType<typeof fetchAuthSession>>);
  });

  it('reads the reconciliation list without inventing card content', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse(200, {
      approvals: [{
        id: 'a1',
        run_id: 'run-1',
        child_run_id: 'child-1',
        specialist: 'stylist',
        tool_name: 'generate_vto',
        args_hash: 'abc',
        expires_at: '2026-12-10T00:00:00.000Z',
      }],
    }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(listPendingApprovals()).resolves.toEqual([{
      id: 'a1',
      runId: 'run-1',
      childRunId: 'child-1',
      specialist: 'stylist',
      toolName: 'generate_vto',
      argsHash: 'abc',
      expiresAt: '2026-12-10T00:00:00.000Z',
    }]);

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://localhost:3000/chat/approvals');
    expect((init.headers as Headers).get('Accept')).toBe('application/json');
  });

  it('returns an empty list for a body with no approvals array', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse(200, {})));

    await expect(listPendingApprovals()).resolves.toEqual([]);
  });
});
