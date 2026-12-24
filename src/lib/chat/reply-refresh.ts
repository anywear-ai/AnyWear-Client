import type {
  ExportedMessageRepository,
  RunConfig,
  ThreadMessage,
} from '@assistant-ui/react';

import type { ChatFailure } from './failure';

// Newest-leaf Retry (#528, superseding the #508 arbitrary whole-reply Refresh).
//
// Retry is success-only and only ever targets the newest committed assistant
// reply. The old reply stays canonical and visible while the candidate runs;
// the in-memory snapshot below is rollback data for a candidate that did not
// activate, never a user restore feature and never a durable authority. After
// a terminal success the caller rebuilds the whole repository from canonical
// history instead of adopting a suffix locally. Edit never uses this module.
//
// Nothing here is persisted. `localStorage` keeps only the run pointers; a
// reopened pending run is recovered from the server reads in the page.

/** The wire anchor version in `forwardedProps.runConfig.anywear.retryTarget`. */
export const RETRY_TARGET_VERSION = 1 as const;

/** The wire shape the Agent accepts as the newest-leaf Retry anchor. */
export interface RetryTarget {
  readonly version: typeof RETRY_TARGET_VERSION;
  readonly targetAssistantId: string;
}

/** The `runConfig.custom` value forwarded by the pinned AG-UI controller. */
export interface AnywearRunConfig {
  readonly anywear: {
    readonly retryTarget: RetryTarget;
  };
}

/**
 * The run configuration a Retry admission carries.
 *
 * `runConfig.custom` is forwarded verbatim as the wire `forwardedProps.runConfig`
 * (there is no extra `.custom` between them), so the wire field is
 * `forwardedProps.runConfig.anywear.retryTarget`. `reloadTarget` is never sent.
 */
export function verifiedRetryRunConfig(targetAssistantId: string): RunConfig {
  return {
    custom: {
      anywear: {
        retryTarget: { version: RETRY_TARGET_VERSION, targetAssistantId },
      },
    } satisfies AnywearRunConfig,
  };
}

/**
 * The branch state a whole-reply Refresh must be able to put back.
 *
 * It is transient same-session state only: the visible branch's messages, the
 * runtime's exported message repository (branches and head), the adapter's warm
 * cursor and the failure the banner was showing when Refresh was pressed.
 */
export interface BranchSnapshot {
  readonly messages: readonly ThreadMessage[];
  readonly repository: ExportedMessageRepository;
  readonly cursor: number;
  readonly failure: ChatFailure;
  readonly durableRunId: string | null;
}

/**
 * The transient replacement a session is waiting on. `targetAssistantId` is
 * the root-owned anchor clicked by the person; `replacingRunId` is the durable
 * id the replacing run reports (`null` until `RUN_STARTED` names it).
 */
export interface PendingReplacement {
  readonly targetAssistantId: string;
  readonly snapshot: BranchSnapshot;
  readonly replacingRunId: string | null;
}

/** What the canonical re-read found after the replacing run reported terminal. */
export type ReplacementReconciliation =
  | { readonly kind: 'activated' }
  | { readonly kind: 'not-activated'; readonly failure?: ChatFailure };

/** The application owner has no pending replacement but the server run is still active. */
export interface ReplyRefreshHost {
  getMessages(): readonly ThreadMessage[];
  isRunning(): boolean;
  exportRepository(): ExportedMessageRepository;
  /**
   * Restores a branch snapshot. On a final rollback the optional prune flag
   * also removes transient branches (such as the optimistic replacement
   * placeholder) that are not in the snapshot repository.
   */
  importRepository(
    repository: ExportedMessageRepository,
    options?: { readonly pruneExtraBranches?: boolean },
  ): void;
  getCursor(): number;
  restoreCursor(cursor: number): void;
  getDurableRunId(): string | null;
  /** Puts back the persisted run pointer captured by the branch snapshot. */
  restoreDurableRunId(durableRunId: string | null): void;
  getFailure(): ChatFailure;
  setFailure(failure: ChatFailure): void;
  /** Whether an authoritative terminal cancelled observation named this run. */
  wasRunCancelled(runId: string | null): boolean;
  /** Whether an already_terminal success for this run awaits canonical import. */
  wasRunCommittedSuccess(runId: string | null): boolean;
  getPendingInterrupts(): readonly { readonly id?: string; readonly reason?: string }[];
  subscribe(listener: () => void): () => void;
  /**
   * Re-reads canonical history. When the replacement activated, imports the
   * canonical whole reply at the target position and resolves `activated`.
   * Anything else leaves the caller to roll the snapshot back.
   */
  reconcileActivated(pending: PendingReplacement): Promise<ReplacementReconciliation>;
  /** Notified whenever a replacement starts, finishes or rolls back. */
  onPendingChange?(pending: PendingReplacement | null): void;
  /**
   * Notified after a rollback put the snapshot and its failure back. The
   * application reconciles what the restored transcript shows with the
   * authoritative candidate run (for example its terminal cancelled state and
   * the canonical `operations` the parked read had blocked).
   */
  onRolledBack?(pending: PendingReplacement, failure: ChatFailure): void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** Two visible branches are the same when id, role, content and metadata agree. */
export function sameVisibleMessages(
  left: readonly ThreadMessage[],
  right: readonly ThreadMessage[],
): boolean {
  if (left === right) return true;
  if (left.length !== right.length) return false;
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index];
    const b = right[index];
    if (a === b) continue;
    if (a.id !== b.id || a.role !== b.role) return false;
    try {
      if (JSON.stringify(a) !== JSON.stringify(b)) return false;
    } catch {
      return false;
    }
  }
  return true;
}

/** The durable run id a deterministic history id names, if it names one. */
export function historyRunIdOf(messageId: string): string | null {
  const match = /^history:(.+):\d+(?::image)?$/.exec(messageId);
  return match === null ? null : match[1];
}

/**
 * The root-owned assistant identity for one visible reply message.
 *
 * A live AG-UI reply message carries its wire message id in the official
 * `metadata.custom.agui.messageId` namespace while the runtime's local
 * `message.id` is an optimistic runtime id. The live wire id is the identity
 * the Agent recorded for its committed root step; a reopened history row has
 * no AG-UI metadata and its deterministic `history:<runId>:<stepNo>` id is the
 * accepted anchor. A runtime-local optimistic id is never sent as an anchor.
 */
export function visibleReplyAnchor(message: { readonly id: string; readonly metadata?: unknown }): string {
  const metadata = isRecord(message.metadata) ? message.metadata : undefined;
  const custom = metadata !== undefined && isRecord(metadata.custom) ? metadata.custom : undefined;
  const agui = custom !== undefined && isRecord(custom.agui) ? custom.agui : undefined;
  if (agui !== undefined && typeof agui.messageId === 'string' && agui.messageId.trim() !== '') {
    return agui.messageId;
  }
  return message.id;
}

/**
 * The rows that precede the whole visible reply the target belongs to.
 *
 * The whole reply is the run's root steps (assistant and paired activity
 * entries) plus any old-branch tail after them. The deterministic history id
 * is the primary grouping: a reopened GET omits text-only user rows but
 * retains earlier assistant replies, so looking for an arbitrary visible user
 * would wrongly discard those retained replies. Cut at the earliest
 * deterministic message of the target run and keep everything before it —
 * including all earlier retained users/replies and the target's parent user
 * even when that user shares the run's GET id.
 *
 * Live in-session messages have no deterministic run id. For those, stop at
 * the nearest visible parent user, or at an earlier deterministic history
 * reply; only a contiguous non-deterministic assistant block is the live
 * reply itself. Earlier retained replies are never part of the replacement.
 *
 * Returns `null` when the anchor is not a visible assistant message.
 */
export function visibleReplyPrefix(
  messages: readonly ThreadMessage[],
  targetAssistantId: string,
): readonly ThreadMessage[] | null {
  const targetIndex = messages.findIndex(
    (message) => message.role === 'assistant' && visibleReplyAnchor(message) === targetAssistantId,
  );
  if (targetIndex < 0) return null;

  const runIdOf = (message: { readonly id: string; readonly metadata?: unknown }): string | null => {
    const byId = historyRunIdOf(message.id);
    if (byId !== null) return byId;
    // A live wrapper may carry the deterministic wire id in its anchor while
    // its runtime-local id remains opaque.
    return historyRunIdOf(visibleReplyAnchor(message));
  };

  const targetRunId = runIdOf(messages[targetIndex]);
  if (targetRunId !== null) {
    for (let index = 0; index < messages.length; index += 1) {
      const message = messages[index];
      // A visible parent user may share the GET run_id with the reply. It is
      // retained before the earliest assistant/activity step rather than
      // treated as part of the reply run being cut.
      if (message.role === 'user') continue;
      if (runIdOf(message) === targetRunId) return messages.slice(0, index);
    }
  }

  // Live / non-deterministic anchor. Find the nearest visible parent user,
  // while treating an earlier deterministic history reply as a retained reply
  // (not as another step of the live reply). Do not walk past retained replies
  // to an arbitrary earlier user.
  let start = targetIndex;
  for (let index = targetIndex - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.role === 'user') return messages.slice(0, index + 1);
    if (message.role !== 'assistant') break;
    if (runIdOf(message) !== null) break;
    start = index;
  }
  return messages.slice(0, start);
}

/**
 * The same-session whole-reply Refresh orchestrator.
 *
 * It snapshots the visible branch before calling the public reload seam,
 * presents the optimistic/replacement run as the one pending slot while it is
 * active, parked or continuing, reconciles only after canonical activation,
 * and otherwise discards the pending output and restores branch, cursor and
 * failure state from the snapshot. The snapshot is rollback data only; it is
 * not the visible branch while a replacement is pending.
 */
export class ReplyRefreshOrchestrator {
  readonly #host: ReplyRefreshHost;
  #unsubscribe: (() => void) | null = null;
  #pending: PendingReplacement | null = null;
  #sawRunning = false;
  #transportDropped = false;
  #settling = false;
  #restoring = false;
  #disposed = false;

  constructor(host: ReplyRefreshHost) {
    this.#host = host;
  }

  /**
   * Starts observing the runtime thread. Returns the disconnect function, and
   * is safe to call again after a disconnect (React StrictMode replays effects).
   */
  connect(): () => void {
    if (this.#unsubscribe !== null || this.#disposed) return () => undefined;
    this.#unsubscribe = this.#host.subscribe(() => {
      this.#onStateChange();
    });
    return () => {
      this.disconnect();
    };
  }

  disconnect(): void {
    this.#unsubscribe?.();
    this.#unsubscribe = null;
  }

  get pendingReplacement(): PendingReplacement | null {
    return this.#pending;
  }

  get isPending(): boolean {
    return this.#pending !== null;
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.disconnect();
  }

  /**
   * Snapshot the visible branch and start the newest-leaf Retry with the
   * validated anchor. Returns `false` without sending anything when the target
   * is not a visible assistant reply, the thread is running, or a retry is
   * already pending.
   */
  beginVerifiedRetry(
    targetAssistantId: string,
    startRetry: (targetAssistantId: string) => void,
  ): boolean {
    if (this.#disposed || this.#pending !== null || this.#settling) return false;
    if (this.#host.isRunning()) return false;
    const messages = this.#host.getMessages();
    const target = messages.find(
      (message) => message.role === 'assistant' && visibleReplyAnchor(message) === targetAssistantId,
    );
    if (target === undefined || target.role !== 'assistant') return false;

    const pending: PendingReplacement = {
      targetAssistantId,
      snapshot: {
        messages,
        repository: this.#host.exportRepository(),
        cursor: this.#host.getCursor(),
        failure: this.#host.getFailure(),
        durableRunId: this.#host.getDurableRunId(),
      },
      replacingRunId: null,
    };
    this.#sawRunning = false;
    this.#transportDropped = false;
    this.#setPending(pending);
    startRetry(targetAssistantId);
    return true;
  }

  /** Records the durable id named by the replacing run's `RUN_STARTED`. */
  noteDurableRunId(durableRunId: string | null): void {
    const pending = this.#pending;
    if (pending === null || durableRunId === null) return;
    if (durableRunId === pending.snapshot.durableRunId) return;
    if (pending.replacingRunId === durableRunId) return;
    this.#setPending({ ...pending, replacingRunId: durableRunId });
  }

  /**
   * Handles the runtime's error callback. Returns `true` when a pending
   * replacement owned the error (so the page must not resync from the failed
   * replacement journal).
   *
   * A dropped stream (`disconnected`) is recoverable: the old branch stays
   * published and the existing Reconnect flow reads the replacement's journal.
   * Every other mapped failure rolls the snapshot back and shows that failure.
   */
  handleRunError(failure: ChatFailure): boolean {
    const pending = this.#pending;
    if (pending === null) return false;
    if (failure.kind === 'none') return true;
    if (failure.kind === 'disconnected') {
      this.#transportDropped = true;
      this.#host.setFailure(failure);
      return true;
    }
    this.#rollback(pending, failure);
    return true;
  }

  /** A cancelled replacement is not a success: restore the snapshot. */
  handleCancel(): boolean {
    const pending = this.#pending;
    if (pending === null) return false;
    this.#rollback(pending, pending.snapshot.failure);
    return true;
  }

  /**
   * Drops a pending Retry without restoring its snapshot. Used when the server
   * reports a stale transcript (`409 revision_conflict` / `409
   * edit_target_retired` / `410 run_retired`): the snapshot is no longer a
   * valid view and canonical GET decides what remains.
   */
  discardPending(): void {
    if (this.#pending === null) return;
    this.#setPending(null);
    this.#sawRunning = false;
    this.#transportDropped = false;
  }

  /**
   * Rolls a pending replacement back with the mapped failure. Used by the
   * Reconnect flow after a warm replay ends in `RUN_ERROR`.
   */
  failPending(failure: ChatFailure): boolean {
    const pending = this.#pending;
    if (pending === null) return false;
    this.#rollback(pending, failure);
    return true;
  }

  /**
   * Resolves a pending replacement after a warm replay reached its terminator
   * (or a terminal-state read settled it). The canonical GET decides success.
   */
  async finishAfterReconnect(): Promise<void> {
    const pending = this.#pending;
    if (pending === null || this.#settling) return;
    await this.#settle(pending);
  }

  #setPending(next: PendingReplacement | null): void {
    this.#pending = next;
    this.#host.onPendingChange?.(next);
  }

  #onStateChange(): void {
    if (this.#disposed) return;
    const pending = this.#pending;
    if (pending === null || this.#restoring) return;

    const durableRunId = this.#host.getDurableRunId();
    if (
      pending.replacingRunId === null
      && durableRunId !== null
      && durableRunId !== pending.snapshot.durableRunId
    ) {
      this.#setPending({ ...pending, replacingRunId: durableRunId });
    }
    const current = this.#pending;
    if (current === null) return;

    if (this.#host.isRunning()) {
      this.#sawRunning = true;
      return;
    }

    // A replacement parked on an approval/grant stays in the one pending slot.
    // Its official gate/Continue resumes the same run; only a terminal read
    // decides activation or rollback.
    if (this.#host.getPendingInterrupts().length > 0) return;

    if (this.#sawRunning && !this.#transportDropped && !this.#settling) {
      void this.#settle(current);
      return;
    }
  }

  async #settle(pending: PendingReplacement): Promise<void> {
    if (this.#settling) return;
    this.#settling = true;
    try {
      const durableRunId = this.#host.getDurableRunId();
      const resolved: PendingReplacement | null = pending.replacingRunId === null
        ? durableRunId !== null && durableRunId !== pending.snapshot.durableRunId
          ? { ...pending, replacingRunId: durableRunId }
          : null
        : pending;
      // The replacement never reported RUN_STARTED. The persisted durable id
      // still belongs to the old branch (admission ended in transport failure
      // or asked to reconnect): never substitute it as the replacement's id.
      if (resolved === null) {
        this.#rollback(pending, this.#host.getFailure());
        return;
      }
      // A durable Stop/cancellation terminal is an authoritative non-success:
      // roll the snapshot back silently (no failed banner, no canonical GET
      // activation probe). The page performs the shared confirmed cleanup.
      if (this.#host.wasRunCancelled(resolved.replacingRunId)) {
        this.#rollback(pending, pending.snapshot.failure);
        return;
      }
      const committedSuccess = this.#host.wasRunCommittedSuccess(resolved.replacingRunId);
      // A park is not a terminal outcome: remain in the pending slot.
      if (!committedSuccess && this.#host.getPendingInterrupts().length > 0) return;
      const result = await this.#host.reconcileActivated(resolved);
      if (this.#pending !== pending) return;
      if (result.kind === 'activated') {
        this.#setPending(null);
        this.#sawRunning = false;
        this.#transportDropped = false;
        this.#host.setFailure({ kind: 'none' });
      } else {
        // The canonical read itself succeeded and confirmed there is no
        // committed visible current-run answer: this is a real nonactivation,
        // even when a terminal success was observed. Only a thrown read (the
        // catch below) stays retryable as committed success.
        this.#rollback(pending, result.failure ?? pending.snapshot.failure);
      }
    } catch {
      if (this.#pending === pending) {
        const runId = pending.replacingRunId ?? this.#host.getDurableRunId();
        if (runId !== null && this.#host.wasRunCommittedSuccess(runId)) {
          this.#host.setFailure({ kind: 'disconnected' });
        } else {
          this.#rollback(pending, { kind: 'disconnected' });
        }
      }
    } finally {
      this.#settling = false;
    }
  }

  #rollback(pending: PendingReplacement, failure: ChatFailure): void {
    this.#restoring = true;
    try {
      this.#setPending(null);
      this.#host.importRepository(pending.snapshot.repository, { pruneExtraBranches: true });
      this.#host.restoreCursor(pending.snapshot.cursor);
      this.#host.restoreDurableRunId(pending.snapshot.durableRunId);
    } finally {
      this.#restoring = false;
    }
    this.#sawRunning = false;
    this.#transportDropped = false;
    this.#host.setFailure(failure);
    this.#host.onRolledBack?.(pending, failure);
  }
}

/**
 * A terminal wire `RUN_ERROR` is always a failed reply, whatever words its
 * bounded provider message carries. This is the journal-read path (warm
 * replay / cold recovery), which has no thrown error object to classify.
 */
export function failureFromRunErrorEvent(event: unknown): ChatFailure {
  void event;
  return { kind: 'failed' };
}
