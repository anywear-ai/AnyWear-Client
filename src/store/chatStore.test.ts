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

  it('persists exactly the pointer fields and the preference at version 3 (D23)', async () => {
    const store = await loadStore();
    const threadId = store.getState().ensureThreadId();
    store.getState().setDurableRunId('run-1');
    store.getState().setTurnId('turn-1');
    store.getState().toggleThinking();

    const raw = localStorage.getItem(STORAGE_KEY);
    expect(raw).not.toBeNull();
    const persisted = JSON.parse(String(raw)) as { state: Record<string, unknown>; version: number };
    expect(persisted.version).toBe(3);
    expect(Object.keys(persisted.state).sort()).toEqual([
      'durableRunId',
      'thinkingVisible',
      'threadId',
      'turnId',
    ]);
    expect(persisted.state).toMatchObject({
      threadId,
      durableRunId: 'run-1',
      turnId: 'turn-1',
      thinkingVisible: false,
    });

    // No transcript, no cursor and no settled approval record: the journal plus
    // the authoritative pending read own approval state (T1).
    expect(String(raw)).not.toContain('transcript');
    expect(String(raw)).not.toContain('"parts"');
    expect(String(raw)).not.toContain('"messages"');
    expect(String(raw)).not.toContain('lastAppliedSeq');
    expect(String(raw)).not.toContain('pendingApprovalIds');
    expect(String(raw)).not.toContain('decidedApprovals');
  });

  it('round-trips through a reload', async () => {
    const first = await loadStore();
    const threadId = first.getState().ensureThreadId();
    first.getState().setDurableRunId('run-1');
    first.getState().setTurnId('turn-1');

    const reloaded = await loadStore();

    expect(reloaded.getState().threadId).toBe(threadId);
    expect(reloaded.getState().durableRunId).toBe('run-1');
    expect(reloaded.getState().turnId).toBe('turn-1');
  });

  it('clears the run pointer on reset and keeps the thread and the preference', async () => {
    const store = await loadStore();
    const threadId = store.getState().ensureThreadId();
    store.getState().setDurableRunId('run-1');
    store.getState().setTurnId('turn-1');

    store.getState().resetConversation();

    const state = store.getState();
    expect(state.durableRunId).toBeNull();
    expect(state.turnId).toBeNull();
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
  });

  it('reads a version-1 record by its old field names and drops what no longer exists', async () => {
    // Exactly what the #417 build wrote: the pointer under its old names plus a
    // cursor and a pending-approval list, and later a decided-approval map.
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
    expect(state.thinkingVisible).toBe(false);
    expect('decidedApprovals' in state).toBe(false);
    expect('lastAppliedSeq' in state).toBe(false);
    expect('pendingApprovalIds' in state).toBe(false);
  });

  it('drops the version-2 decidedApprovals map on migration (D23 / T1)', async () => {
    persist({
      thinkingVisible: true,
      threadId: '22222222-2222-4222-8222-222222222222',
      durableRunId: 'run-2',
      turnId: 'turn-2',
      decidedApprovals: { 'approval-1': 'approved', 'approval-2': 'rejected' },
    }, 2);

    const store = await loadStore();
    const state = store.getState();

    expect(state.threadId).toBe('22222222-2222-4222-8222-222222222222');
    expect(state.durableRunId).toBe('run-2');
    expect(state.turnId).toBe('turn-2');
    expect('decidedApprovals' in state).toBe(false);
  });

  it('keeps a malformed persisted record harmless', async () => {
    persist({
      thinkingVisible: 'yes',
      threadId: 42,
      durableRunId: { id: 'run-1' },
      turnId: ['turn-1'],
      decidedApprovals: { 'approval-1': 'approved' },
    }, 2);

    const store = await loadStore();
    const state = store.getState();

    expect(state.thinkingVisible).toBe(true);
    expect(state.threadId).toBeNull();
    expect(state.durableRunId).toBeNull();
    expect(state.turnId).toBeNull();
    expect('decidedApprovals' in state).toBe(false);
  });

  it('survives a persisted payload that is not an object at all', async () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ state: 'not-a-record', version: 2 }));

    const store = await loadStore();
    expect(store.getState().threadId).toBeNull();
  });
});
