import { beforeEach, describe, expect, it, vi } from 'vitest';

const STORAGE_KEY = 'anywear-chat';

/** A module instance created after the given persisted payload, as a reload would. */
async function loadStore() {
  vi.resetModules();
  const module = await import('./chatStore');
  return module.useChatStore;
}

/** Writes one zustand-persist payload, the shape a previous build left behind. */
function persist(state: Record<string, unknown>, version: number): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify({ state, version }));
}

describe('chatStore', () => {
  beforeEach(() => {
    vi.resetModules();
    localStorage.clear();
  });

  it('mints a lowercase uuid thread id and keeps it', async () => {
    const store = await loadStore();
    const created = store.getState().ensureThreadId();

    expect(created).toMatch(/^[0-9a-f-]{36}$/);
    expect(store.getState().threadId).toBe(created);
    expect(store.getState().ensureThreadId()).toBe(created);
    expect(created).toBe(created.toLowerCase());
  });

  it('persists exactly the pointer and the preference under one key', async () => {
    const store = await loadStore();
    const threadId = store.getState().ensureThreadId();
    store.getState().setDurableRunId('run-1');
    store.getState().setTurnId('turn-1');
    store.getState().setDecidedApproval('approval-0', 'approved');
    store.getState().toggleThinking();

    const raw = localStorage.getItem(STORAGE_KEY);
    expect(raw).not.toBeNull();
    const persisted = JSON.parse(String(raw)) as { state: Record<string, unknown>; version: number };
    expect(persisted.version).toBe(2);
    expect(Object.keys(persisted.state).sort()).toEqual([
      'decidedApprovals',
      'durableRunId',
      'thinkingVisible',
      'threadId',
      'turnId',
    ]);
    expect(persisted.state).toMatchObject({
      threadId,
      durableRunId: 'run-1',
      turnId: 'turn-1',
      decidedApprovals: { 'approval-0': 'approved' },
      thinkingVisible: false,
    });

    // No transcript and no cursor: the journal is the only copy of the answer and
    // the warm cursor lives in the agent adapter.
    expect(String(raw)).not.toContain('transcript');
    expect(String(raw)).not.toContain('"parts"');
    expect(String(raw)).not.toContain('"messages"');
    expect(String(raw)).not.toContain('lastAppliedSeq');
    expect(String(raw)).not.toContain('pendingApprovalIds');
  });

  it('round-trips through a reload', async () => {
    const first = await loadStore();
    const threadId = first.getState().ensureThreadId();
    first.getState().setDurableRunId('run-1');
    first.getState().setTurnId('turn-1');
    first.getState().setDecidedApproval('approval-1', 'already_decided');

    const reloaded = await loadStore();

    expect(reloaded.getState().threadId).toBe(threadId);
    expect(reloaded.getState().durableRunId).toBe('run-1');
    expect(reloaded.getState().turnId).toBe('turn-1');
    expect(reloaded.getState().decidedApprovals).toEqual({ 'approval-1': 'already_decided' });
  });

  it('clears the run pointer on reset and keeps the thread and the preference', async () => {
    const store = await loadStore();
    const threadId = store.getState().ensureThreadId();
    store.getState().setDurableRunId('run-1');
    store.getState().setTurnId('turn-1');
    store.getState().setDecidedApproval('approval-1', 'approved');

    store.getState().resetConversation();

    const state = store.getState();
    expect(state.durableRunId).toBeNull();
    expect(state.turnId).toBeNull();
    expect(state.decidedApprovals).toEqual({});
    expect(state.threadId).toBe(threadId);
    expect(state.thinkingVisible).toBe(true);
  });

  it('defaults to visible thinking and no run pointer', async () => {
    const store = await loadStore();
    const state = store.getState();
    expect(state.thinkingVisible).toBe(true);
    expect(state.threadId).toBeNull();
    expect(state.durableRunId).toBeNull();
    expect(state.turnId).toBeNull();
    expect(state.decidedApprovals).toEqual({});
  });

  it('reads a version-1 record by its old field names and drops what no longer exists', async () => {
    // Exactly what the #417 build wrote: the pointer under its old names plus a
    // cursor and a pending-approval list.
    persist({
      thinkingVisible: false,
      conversationId: '11111111-1111-4111-8111-111111111111',
      runId: 'run-9',
      requestId: 'request-9',
      lastAppliedSeq: 42,
      pendingApprovalIds: ['approval-9'],
      decidedApprovals: { 'approval-9': 'rejected' },
    }, 1);

    const store = await loadStore();
    const state = store.getState();

    expect(state.threadId).toBe('11111111-1111-4111-8111-111111111111');
    expect(state.durableRunId).toBe('run-9');
    expect(state.turnId).toBe('request-9');
    expect(state.decidedApprovals).toEqual({ 'approval-9': 'rejected' });
    expect(state.thinkingVisible).toBe(false);
    expect('lastAppliedSeq' in state).toBe(false);
    expect('pendingApprovalIds' in state).toBe(false);
  });

  it('keeps a malformed persisted record harmless', async () => {
    persist({
      thinkingVisible: 'yes',
      threadId: 42,
      durableRunId: { id: 'run-1' },
      turnId: ['turn-1'],
      decidedApprovals: { 'approval-1': 'not-an-outcome', 'approval-2': 7, 'approval-3': 'expired' },
    }, 2);

    const store = await loadStore();
    const state = store.getState();

    expect(state.thinkingVisible).toBe(true);
    expect(state.threadId).toBeNull();
    expect(state.durableRunId).toBeNull();
    expect(state.turnId).toBeNull();
    expect(state.decidedApprovals).toEqual({ 'approval-3': 'expired' });
  });

  it('survives a persisted payload that is not an object at all', async () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ state: 'not-a-record', version: 2 }));

    const store = await loadStore();
    expect(store.getState().threadId).toBeNull();
    expect(store.getState().decidedApprovals).toEqual({});
  });
});
