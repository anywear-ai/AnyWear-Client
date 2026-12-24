import { describe, expect, it, vi } from 'vitest';
import type { ExportedMessageRepository, ThreadMessage } from '@assistant-ui/react';

import type { ChatFailure } from './failure';
import {
  ReplyRefreshOrchestrator,
  failureFromRunErrorEvent,
  historyRunIdOf,
  sameVisibleMessages,
  verifiedRetryRunConfig,
  visibleReplyAnchor,
  visibleReplyPrefix,
  type PendingReplacement,
  type ReplacementReconciliation,
  type ReplyRefreshHost,
} from './reply-refresh';

function message(
  id: string,
  role: 'user' | 'assistant' = 'assistant',
  metadata?: unknown,
): ThreadMessage {
  return {
    id,
    role,
    content: [{ type: 'text', text: id }],
    createdAt: new Date(0),
    status: { type: 'complete', reason: 'unknown' },
    metadata: metadata ?? {},
  } as unknown as ThreadMessage;
}

function repositoryFor(messages: readonly ThreadMessage[]): ExportedMessageRepository {
  return {
    headId: messages.at(-1)?.id ?? null,
    messages: messages.map((item, index) => ({
      message: item,
      parentId: index === 0 ? null : messages[index - 1].id,
    })),
  };
}

interface FakeState {
  messages: readonly ThreadMessage[];
  repository: ExportedMessageRepository;
  cursor: number;
  failure: ChatFailure;
  durableRunId: string | null;
  running: boolean;
  pendingInterrupts: readonly { id?: string; reason?: string }[];
  listener: (() => void) | null;
  imports: ExportedMessageRepository[];
}

function fakeHost(initial: {
  readonly messages: readonly ThreadMessage[];
  readonly cursor?: number;
  readonly failure?: ChatFailure;
  readonly durableRunId?: string | null;
  readonly reconcile?: (pending: PendingReplacement) => Promise<ReplacementReconciliation>;
  readonly committedSuccess?: boolean;
}) {
  const state: FakeState = {
    messages: initial.messages,
    repository: repositoryFor(initial.messages),
    cursor: initial.cursor ?? 0,
    failure: initial.failure ?? { kind: 'none' },
    durableRunId: initial.durableRunId ?? 'old-run',
    running: false,
    pendingInterrupts: [],
    listener: null,
    imports: [],
  };
  const reconcileActivated = vi.fn(
    initial.reconcile ?? (async () => ({ kind: 'activated' as const })),
  );
  const onPendingChange = vi.fn();
  const onRolledBack = vi.fn();
  const host: ReplyRefreshHost = {
    getMessages: () => state.messages,
    isRunning: () => state.running,
    exportRepository: () => state.repository,
    importRepository: (repository) => {
      state.imports.push(repository);
      state.repository = repository;
      state.messages = repository.messages.map((item) => item.message);
    },
    getCursor: () => state.cursor,
    restoreCursor: (cursor) => { state.cursor = cursor; },
    getDurableRunId: () => state.durableRunId,
    restoreDurableRunId: (durableRunId) => { state.durableRunId = durableRunId; },
    getFailure: () => state.failure,
    setFailure: (failure) => { state.failure = failure; },
    wasRunCancelled: () => false,
    wasRunCommittedSuccess: () => initial.committedSuccess === true,
    getPendingInterrupts: () => state.pendingInterrupts,
    subscribe: (listener) => {
      state.listener = listener;
      return () => { state.listener = null; };
    },
    reconcileActivated,
    onPendingChange,
    onRolledBack,
  };
  return { host, state, reconcileActivated, onPendingChange, onRolledBack };
}

describe('newest-leaf Retry wire contract (#528)', () => {
  it('builds the public retry runConfig whose custom value is the wire forwardedProps.runConfig', () => {
    const config = verifiedRetryRunConfig('history:run-1:2');
    expect(config).toEqual({
      custom: {
        anywear: {
          retryTarget: { version: 1, targetAssistantId: 'history:run-1:2' },
        },
      },
    });
    // The pinned controller forwards runConfig.custom verbatim: there is no
    // second `.custom` between runConfig and anywear on the wire.
    const wire = config.custom as { anywear: unknown };
    expect(wire.anywear).toEqual({
      retryTarget: { version: 1, targetAssistantId: 'history:run-1:2' },
    });
  });

  it('anchors a live reply on its root-owned wire message id, never the runtime-local id', () => {
    expect(visibleReplyAnchor({
      id: 'runtime-local-id',
      metadata: { custom: { agui: { messageId: 'wire-root-id' } } },
    })).toBe('wire-root-id');
    expect(visibleReplyAnchor({ id: 'history:run-1:2' })).toBe('history:run-1:2');
    expect(visibleReplyAnchor({
      id: 'runtime-local-id',
      metadata: { custom: { agui: { messageId: '   ' } } },
    })).toBe('runtime-local-id');
  });

  it('reads the run id from a deterministic history id', () => {
    expect(historyRunIdOf('history:run-1:2')).toBe('run-1');
    expect(historyRunIdOf('history:run-1:2:image')).toBe('run-1');
    expect(historyRunIdOf('runtime-local-id')).toBeNull();
  });

  it('keeps the earlier rows and parent user but cuts the whole reply and its old tail', () => {
    const messages = [
      message('u1', 'user'),
      message('history:r1:1'),
      message('history:r1:2'),
      message('u2', 'user'),
      message('history:r2:1'),
    ];
    expect(visibleReplyPrefix(messages, 'history:r1:2')?.map((item) => item.id))
      .toEqual(['u1']);
    expect(visibleReplyPrefix(messages, 'history:r2:1')?.map((item) => item.id))
      .toEqual(['u1', 'history:r1:1', 'history:r1:2', 'u2']);
    // A user message or an unknown id is not an accepted replacement anchor.
    expect(visibleReplyPrefix(messages, 'u1')).toBeNull();
    expect(visibleReplyPrefix(messages, 'missing')).toBeNull();
  });

  it('groups a reopened user-less reply by its history run id', () => {
    const messages = [
      message('history:r1:1'),
      message('history:r1:2'),
      message('history:r2:1'),
    ];
    expect(visibleReplyPrefix(messages, 'history:r1:2')?.map((item) => item.id)).toEqual([]);
    expect(visibleReplyPrefix(messages, 'history:r2:1')?.map((item) => item.id))
      .toEqual(['history:r1:1', 'history:r1:2']);
  });

  it('finds a live message by its wire anchor and cuts at its parent user', () => {
    const live = message('runtime-local', 'assistant', {
      custom: { agui: { messageId: 'wire-m1' } },
    });
    const messages = [message('u1', 'user'), live];
    expect(visibleReplyPrefix(messages, 'wire-m1')?.map((item) => item.id)).toEqual(['u1']);
  });

  it('keeps earlier retained replies when a cold reopen omitted the text-only users between them', () => {
    const messages = [
      message('visible-image-user', 'user'),
      message('history:r0:1'),
      message('history:r1:1'),
    ];
    expect(visibleReplyPrefix(messages, 'history:r1:1')?.map((item) => item.id)).toEqual([
      'visible-image-user',
      'history:r0:1',
    ]);

    // Several consecutive earlier retained replies, with no visible user row
    // between any of them, all stay in the prefix.
    const consecutive = [
      message('history:r0:1'),
      message('history:r1:1'),
      message('history:r2:1'),
    ];
    expect(visibleReplyPrefix(consecutive, 'history:r2:1')?.map((item) => item.id)).toEqual([
      'history:r0:1',
      'history:r1:1',
    ]);

    // A non-leaf target still retires its whole run while keeping earlier
    // retained replies and the visible user that predates them.
    const nonLeaf = [
      message('visible-image-user', 'user'),
      message('history:r0:1'),
      message('history:r1:1'),
      message('history:r1:2'),
      message('history:r1:3'),
    ];
    expect(visibleReplyPrefix(nonLeaf, 'history:r1:2')?.map((item) => item.id)).toEqual([
      'visible-image-user',
      'history:r0:1',
    ]);
  });

  it('cuts at the target run deterministic activity/assistant entries while keeping the shared-run parent user', () => {
    const messages = [
      message('history:r1:0', 'user'),
      message('history:r1:1'),
      message('history:r1:1:image'),
      message('history:r1:2'),
      message('history:r2:1'),
      message('history:r2:1:image'),
    ];
    // The user shares the GET run_id pattern but is the retained parent; the
    // whole selected run (all steps and paired activity ids) is cut.
    expect(visibleReplyPrefix(messages, 'history:r1:2')?.map((item) => item.id)).toEqual([
      'history:r1:0',
    ]);
    expect(visibleReplyPrefix(messages, 'history:r2:1')?.map((item) => item.id)).toEqual([
      'history:r1:0',
      'history:r1:1',
      'history:r1:1:image',
      'history:r1:2',
    ]);
  });

  it('preserves earlier deterministic retained replies before a live in-session anchor and excludes the live reply block', () => {
    const earlier = [
      message('visible-image-user', 'user'),
      message('history:r0:1'),
      message('history:r0:2'),
    ];
    const live = message('runtime-local', 'assistant', {
      custom: { agui: { messageId: 'wire-m1' } },
    });
    expect(visibleReplyPrefix([...earlier, live], 'wire-m1')?.map((item) => item.id)).toEqual(
      earlier.map((item) => item.id),
    );

    const liveStep = message('runtime-local-step', 'assistant', {
      custom: { agui: { messageId: 'wire-step' } },
    });
    expect(visibleReplyPrefix([...earlier, liveStep, live], 'wire-m1')?.map((item) => item.id)).toEqual(
      earlier.map((item) => item.id),
    );

    // Within a normal live snapshot the visible parent user remains the
    // boundary for the whole contiguous live reply block.
    const liveSnapshot = [
      message('u1', 'user'),
      message('live-step'),
      message('runtime-local', 'assistant', {
        custom: { agui: { messageId: 'wire-m1' } },
      }),
    ];
    expect(visibleReplyPrefix(liveSnapshot, 'wire-m1')?.map((item) => item.id)).toEqual(['u1']);
  });

  it('compares the visible branch by value, not array identity', () => {
    expect(sameVisibleMessages([message('a')], [message('a')])).toBe(true);
    expect(sameVisibleMessages([message('a')], [message('b')])).toBe(false);
    expect(sameVisibleMessages([message('a')], [message('a'), message('b')])).toBe(false);
  });

  it('maps every terminal wire RUN_ERROR to the ordinary failed state', () => {
    expect(failureFromRunErrorEvent({
      type: 'RUN_ERROR',
      code: 'model_error',
      message: 'provider stream connection fetch failed',
    })).toEqual({ kind: 'failed' });
    expect(failureFromRunErrorEvent({ type: 'RUN_ERROR', message: 'network' }))
      .toEqual({ kind: 'failed' });
  });
});

describe('ReplyRefreshOrchestrator', () => {
  it('snapshots the rollback branch, leaves the pending run visible, and reconciles only through the host canonical check', async () => {
    const old = message('a1');
    const { host, state, reconcileActivated, onPendingChange, onRolledBack } = fakeHost({
      messages: [old],
      cursor: 4,
      durableRunId: 'old-run',
    });
    const orchestrator = new ReplyRefreshOrchestrator(host);
    const disconnect = orchestrator.connect();
    const reload = vi.fn();

    expect(orchestrator.beginVerifiedRetry('a1', reload)).toBe(true);
    expect(reload).toHaveBeenCalledWith('a1');
    expect(onPendingChange).toHaveBeenLastCalledWith(expect.objectContaining({
      targetAssistantId: 'a1',
      replacingRunId: null,
    }));
    expect(orchestrator.pendingReplacement?.snapshot.cursor).toBe(4);

    // The pinned runtime switches branches optimistically and starts running.
    state.messages = [message('optimistic-new')];
    state.running = true;
    state.listener?.();
    expect(state.messages.map((item) => item.id)).toEqual(['optimistic-new']);
    expect(state.imports).toHaveLength(0);

    // The new run reports its durable id; the terminal report hands the
    // canonical check the replacing run id.
    state.durableRunId = 'new-run';
    state.running = false;
    state.listener?.();
    await vi.waitFor(() => expect(orchestrator.pendingReplacement).toBeNull());
    expect(reconcileActivated).toHaveBeenCalledTimes(1);
    expect(reconcileActivated.mock.calls[0]?.[0]).toEqual(expect.objectContaining({
      targetAssistantId: 'a1',
      replacingRunId: 'new-run',
    }));
    expect(state.failure).toEqual({ kind: 'none' });
    expect(onRolledBack).not.toHaveBeenCalled();
    disconnect();
  });

  it('rolls back branch, cursor and pending output when the canonical check does not find activation', async () => {
    const old = message('a1');
    const { host, state, reconcileActivated, onRolledBack } = fakeHost({
      messages: [old],
      cursor: 4,
      durableRunId: 'old-run',
      reconcile: async () => ({ kind: 'not-activated', failure: { kind: 'failed' } }),
    });
    const orchestrator = new ReplyRefreshOrchestrator(host);
    orchestrator.connect();
    orchestrator.beginVerifiedRetry('a1', vi.fn());

    state.running = true;
    state.listener?.();
    state.cursor = 22;
    state.durableRunId = 'new-run';
    state.running = false;
    state.listener?.();

    await vi.waitFor(() => expect(orchestrator.pendingReplacement).toBeNull());
    expect(reconcileActivated).toHaveBeenCalledTimes(1);
    expect(state.cursor).toBe(4);
    expect(state.messages.map((item) => item.id)).toEqual(['a1']);
    expect(state.failure).toEqual({ kind: 'failed' });
    expect(onRolledBack).toHaveBeenCalledTimes(1);
    expect(onRolledBack.mock.calls[0]?.[0]).toEqual(expect.objectContaining({
      targetAssistantId: 'a1',
      replacingRunId: 'new-run',
    }));
    expect(onRolledBack.mock.calls[0]?.[1]).toEqual({ kind: 'failed' });
    // The snapshot's persisted run pointer is put back too, so a reload never
    // rebuilds with the unactivated replacing run as its current run.
    expect(state.durableRunId).toBe('old-run');
    orchestrator.dispose();
  });

  it('keeps a parked replacement in the pending view until its terminal canonical check', () => {
    const old = message('a1');
    const { host, state, reconcileActivated, onPendingChange } = fakeHost({
      messages: [old],
      cursor: 4,
      durableRunId: 'old-run',
    });
    const orchestrator = new ReplyRefreshOrchestrator(host);
    orchestrator.connect();
    orchestrator.beginVerifiedRetry('a1', vi.fn());
    state.running = true;
    state.messages = [old, message('optimistic-new')];
    state.repository = repositoryFor(state.messages);
    state.durableRunId = 'new-run';
    state.listener?.();

    // The durable run parks on its approval/grant: neither the optimistic
    // replacement nor its snapshot is rolled back while the gate is open.
    state.running = false;
    state.pendingInterrupts = [{ id: 'approval-1', reason: 'tool_call' }];
    state.listener?.();

    expect(orchestrator.isPending).toBe(true);
    expect(orchestrator.pendingReplacement?.replacingRunId).toBe('new-run');
    expect(state.messages.map((item) => item.id)).toEqual(['a1', 'optimistic-new']);
    expect(state.imports).toHaveLength(0);
    expect(reconcileActivated).not.toHaveBeenCalled();
    expect(onPendingChange).toHaveBeenLastCalledWith(expect.objectContaining({ replacingRunId: 'new-run' }));
    orchestrator.dispose();
  });

  it('keeps a dropped-stream pending snapshot until Reconnect settles or fails it', () => {
    const old = message('a1');
    const { host, state, reconcileActivated } = fakeHost({ messages: [old], cursor: 4 });
    const orchestrator = new ReplyRefreshOrchestrator(host);
    orchestrator.connect();
    orchestrator.beginVerifiedRetry('a1', vi.fn());
    state.running = true;
    state.listener?.();
    state.durableRunId = 'new-run';

    expect(orchestrator.handleRunError({ kind: 'disconnected' })).toBe(true);
    expect(orchestrator.isPending).toBe(true);
    state.running = false;
    state.listener?.();
    expect(reconcileActivated).not.toHaveBeenCalled();
    expect(state.failure).toEqual({ kind: 'disconnected' });
    expect(state.messages.map((item) => item.id)).toEqual(['a1']);

    expect(orchestrator.failPending({ kind: 'failed' })).toBe(true);
    expect(orchestrator.isPending).toBe(false);
    expect(state.cursor).toBe(4);
    expect(state.durableRunId).toBe('old-run');
    expect(state.failure).toEqual({ kind: 'failed' });
  });

  it('never resolves a null replacement id to the snapshot old run on Reconnect', async () => {
    const old = message('a1');
    const { host, state, reconcileActivated } = fakeHost({
      messages: [old],
      cursor: 4,
      durableRunId: 'old-run',
    });
    const orchestrator = new ReplyRefreshOrchestrator(host);
    orchestrator.connect();
    orchestrator.beginVerifiedRetry('a1', vi.fn());

    // The reload admission fails in transport before any RUN_STARTED names a
    // replacement. The persisted durable id is still the old branch's.
    expect(orchestrator.handleRunError({ kind: 'disconnected' })).toBe(true);
    state.running = false;
    state.listener?.();
    expect(orchestrator.pendingReplacement?.replacingRunId).toBeNull();
    expect(state.durableRunId).toBe('old-run');

    await orchestrator.finishAfterReconnect();

    expect(reconcileActivated).not.toHaveBeenCalled();
    expect(orchestrator.isPending).toBe(false);
    expect(state.messages.map((item) => item.id)).toEqual(['a1']);
    expect(state.cursor).toBe(4);
    expect(state.durableRunId).toBe('old-run');
    expect(state.failure).toEqual({ kind: 'disconnected' });
    orchestrator.dispose();
  });

  it('keeps a committed-success replacement pending when the canonical reconcile read rejects', async () => {
    const old = message('a1');
    const { host, state, reconcileActivated } = fakeHost({
      messages: [old],
      cursor: 4,
      durableRunId: 'old-run',
      committedSuccess: true,
      reconcile: async () => { throw new Error('canonical read failed'); },
    });
    const orchestrator = new ReplyRefreshOrchestrator(host);
    orchestrator.connect();
    orchestrator.beginVerifiedRetry('a1', vi.fn());
    state.running = true;
    state.listener?.();
    state.durableRunId = 'new-run';
    expect(orchestrator.handleRunError({ kind: 'disconnected' })).toBe(true);
    state.running = false;
    state.listener?.();

    await orchestrator.finishAfterReconnect();

    expect(reconcileActivated).toHaveBeenCalledTimes(1);
    expect(orchestrator.pendingReplacement?.replacingRunId).toBe('new-run');
    expect(state.messages.map((item) => item.id)).toEqual(['a1']);
    expect(state.cursor).toBe(4);
    expect(state.durableRunId).toBe('new-run');
    expect(state.failure).toEqual({ kind: 'disconnected' });
    orchestrator.dispose();
  });

  it('rolls a non-committed replacement back as disconnected when its canonical read throws and notifies the rollback owner', async () => {
    const old = message('a1');
    const { host, state, reconcileActivated, onRolledBack } = fakeHost({
      messages: [old],
      cursor: 4,
      durableRunId: 'old-run',
      reconcile: async () => { throw new Error('canonical read failed'); },
    });
    const orchestrator = new ReplyRefreshOrchestrator(host);
    orchestrator.connect();
    orchestrator.beginVerifiedRetry('a1', vi.fn());
    state.running = true;
    state.listener?.();
    state.cursor = 22;
    state.durableRunId = 'new-run';
    state.running = false;
    state.listener?.();

    await vi.waitFor(() => expect(orchestrator.pendingReplacement).toBeNull());

    expect(reconcileActivated).toHaveBeenCalledTimes(1);
    expect(state.messages.map((item) => item.id)).toEqual(['a1']);
    expect(state.cursor).toBe(4);
    expect(state.durableRunId).toBe('old-run');
    // The settle-catch rollback carries a disconnected failure: the page still
    // owns it through onRolledBack so it can adopt the canonical operations
    // while keeping the disconnected banner/Reconnect.
    expect(state.failure).toEqual({ kind: 'disconnected' });
    expect(onRolledBack).toHaveBeenCalledTimes(1);
    expect(onRolledBack.mock.calls[0]?.[0]).toEqual(expect.objectContaining({
      targetAssistantId: 'a1',
      replacingRunId: 'new-run',
    }));
    expect(onRolledBack.mock.calls[0]?.[1]).toEqual({ kind: 'disconnected' });
    orchestrator.dispose();
  });

  it('rolls a committed terminal success back on a successful negative canonical result', async () => {
    const old = message('a1');
    const { host, state, reconcileActivated } = fakeHost({
      messages: [old],
      cursor: 4,
      durableRunId: 'old-run',
      committedSuccess: true,
      reconcile: async () => ({ kind: 'not-activated', failure: { kind: 'failed' } }),
    });
    const orchestrator = new ReplyRefreshOrchestrator(host);
    orchestrator.connect();
    orchestrator.beginVerifiedRetry('a1', vi.fn());
    state.running = true;
    state.listener?.();
    state.durableRunId = 'new-run';
    expect(orchestrator.handleRunError({ kind: 'disconnected' })).toBe(true);
    state.running = false;
    state.listener?.();

    await orchestrator.finishAfterReconnect();

    expect(reconcileActivated).toHaveBeenCalledTimes(1);
    // A canonical read that succeeded and confirmed no visible answer is a
    // real nonactivation, even though the terminal outcome was success.
    expect(orchestrator.isPending).toBe(false);
    expect(state.messages.map((item) => item.id)).toEqual(['a1']);
    expect(state.cursor).toBe(4);
    expect(state.durableRunId).toBe('old-run');
    expect(state.failure).toEqual({ kind: 'failed' });
    orchestrator.dispose();
  });

  it('rolls the snapshot back on a failed replacement and on cancellation', () => {
    const old = message('a1');
    const first = fakeHost({ messages: [old], cursor: 4, durableRunId: 'old-run' });
    const failed = new ReplyRefreshOrchestrator(first.host);
    failed.connect();
    failed.beginVerifiedRetry('a1', vi.fn());
    first.state.cursor = 9;
    expect(failed.handleRunError({ kind: 'failed' })).toBe(true);
    expect(failed.isPending).toBe(false);
    expect(first.state.cursor).toBe(4);
    expect(first.state.durableRunId).toBe('old-run');
    expect(first.state.failure).toEqual({ kind: 'failed' });
    expect(first.onRolledBack).toHaveBeenCalledTimes(1);
    expect(first.onRolledBack.mock.calls[0]?.[1]).toEqual({ kind: 'failed' });

    const second = fakeHost({ messages: [old], cursor: 4, durableRunId: 'old-run' });
    const cancelled = new ReplyRefreshOrchestrator(second.host);
    cancelled.connect();
    cancelled.beginVerifiedRetry('a1', vi.fn());
    second.state.cursor = 9;
    expect(cancelled.handleCancel()).toBe(true);
    expect(cancelled.isPending).toBe(false);
    expect(second.state.cursor).toBe(4);
    expect(second.state.durableRunId).toBe('old-run');
    expect(second.state.failure).toEqual({ kind: 'none' });
    expect(second.onRolledBack).toHaveBeenCalledTimes(1);
    expect(second.onRolledBack.mock.calls[0]?.[1]).toEqual({ kind: 'none' });
  });

  it('refuses a non-assistant target, a missing target and a second refresh while pending', () => {
    const user = message('u1', 'user');
    const assistant = message('a1');
    const { host } = fakeHost({ messages: [user, assistant] });
    const orchestrator = new ReplyRefreshOrchestrator(host);
    orchestrator.connect();
    const reload = vi.fn();
    expect(orchestrator.beginVerifiedRetry('u1', reload)).toBe(false);
    expect(orchestrator.beginVerifiedRetry('missing', reload)).toBe(false);
    expect(orchestrator.beginVerifiedRetry('a1', reload)).toBe(true);
    expect(orchestrator.beginVerifiedRetry('a1', vi.fn())).toBe(false);
    expect(reload).toHaveBeenCalledTimes(1);
    orchestrator.dispose();
  });
});
