import { beforeEach, describe, expect, it, vi } from 'vitest';

const STORAGE_KEY = 'anywear-chat';

/** A module instance created after the given persisted payload, as a reload would. */
async function loadStore() {
  vi.resetModules();
  const module = await import('./chatStore');
  return module.useChatStore;
}

describe('chatStore', () => {
  beforeEach(() => {
    vi.resetModules();
    localStorage.clear();
  });

  it('mints a lowercase uuid conversation and keeps it', async () => {
    const store = await loadStore();
    const created = store.getState().ensureConversationId();

    expect(created).toMatch(/^[0-9a-f-]{36}$/);
    expect(store.getState().conversationId).toBe(created);
    expect(store.getState().ensureConversationId()).toBe(created);
    expect(created).toBe(created.toLowerCase());
  });

  it('persists exactly the pointer and the preference under one key', async () => {
    const store = await loadStore();
    const conversationId = store.getState().ensureConversationId();
    store.getState().setRunId('run-1');
    store.getState().setRequestId('request-1');
    store.getState().setLastAppliedSeq(17);
    store.getState().setPendingApprovalIds(['approval-1']);
    store.getState().setDecidedApproval('approval-0', 'approved');
    store.getState().toggleThinking();

    const raw = localStorage.getItem(STORAGE_KEY);
    expect(raw).not.toBeNull();
    const persisted = JSON.parse(String(raw)) as { state: Record<string, unknown> };
    expect(Object.keys(persisted.state).sort()).toEqual([
      'conversationId',
      'decidedApprovals',
      'lastAppliedSeq',
      'pendingApprovalIds',
      'requestId',
      'runId',
      'thinkingVisible',
    ]);
    expect(persisted.state).toMatchObject({
      conversationId,
      runId: 'run-1',
      requestId: 'request-1',
      lastAppliedSeq: 17,
      pendingApprovalIds: ['approval-1'],
      decidedApprovals: { 'approval-0': 'approved' },
      thinkingVisible: false,
    });

    // No transcript: the run's event log is the only copy of the answer.
    expect(String(raw)).not.toContain('transcript');
    expect(String(raw)).not.toContain('"parts"');
    expect(String(raw)).not.toContain('"messages"');
  });

  it('round-trips through a reload', async () => {
    const first = await loadStore();
    const conversationId = first.getState().ensureConversationId();
    first.getState().setRunId('run-1');
    first.getState().setRequestId('request-1');
    first.getState().setLastAppliedSeq(9);
    first.getState().setDecidedApproval('approval-1', 'already_decided');

    const reloaded = await loadStore();

    expect(reloaded.getState().conversationId).toBe(conversationId);
    expect(reloaded.getState().runId).toBe('run-1');
    expect(reloaded.getState().requestId).toBe('request-1');
    expect(reloaded.getState().lastAppliedSeq).toBe(9);
    expect(reloaded.getState().decidedApprovals).toEqual({ 'approval-1': 'already_decided' });
  });

  it('clears the run pointer on reset and keeps the conversation and the preference', async () => {
    const store = await loadStore();
    const conversationId = store.getState().ensureConversationId();
    store.getState().setRunId('run-1');
    store.getState().setRequestId('request-1');
    store.getState().setLastAppliedSeq(23);
    store.getState().setPendingApprovalIds(['approval-1']);
    store.getState().setDecidedApproval('approval-1', 'approved');

    store.getState().resetConversation();

    const state = store.getState();
    expect(state.runId).toBeNull();
    expect(state.requestId).toBeNull();
    expect(state.lastAppliedSeq).toBe(0);
    expect(state.pendingApprovalIds).toEqual([]);
    expect(state.decidedApprovals).toEqual({});
    expect(state.conversationId).toBe(conversationId);
    expect(state.thinkingVisible).toBe(true);
  });

  it('defaults to visible thinking and no run pointer', async () => {
    const store = await loadStore();
    const state = store.getState();
    expect(state.thinkingVisible).toBe(true);
    expect(state.conversationId).toBeNull();
    expect(state.runId).toBeNull();
    expect(state.requestId).toBeNull();
    expect(state.lastAppliedSeq).toBe(0);
    expect(state.pendingApprovalIds).toEqual([]);
    expect(state.decidedApprovals).toEqual({});
  });
});
