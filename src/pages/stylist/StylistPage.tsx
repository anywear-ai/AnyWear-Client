import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from 'react';
import { flushSync } from 'react-dom';
import {
  AssistantRuntimeProvider,
  ExportedMessageRepository,
  type ThreadHistoryAdapter,
  type ThreadMessage,
  type ThreadMessageLike,
} from '@assistant-ui/react';
import {
  fromAgUiSnapshotMessages,
  useAgUiRuntime,
  type AgUiAssistantRuntime,
} from '@assistant-ui/react-ag-ui';
import { EventType, type AssistantMessage, type Interrupt, type Message } from '@ag-ui/client';

import { Thread } from '../../components/stylist/StylistThread';
import { SessionThread } from '../../components/stylist/SessionThread';
import { SessionAssistantMessage } from '../../components/stylist/SessionThread';
import ChatErrorBanner from '../../components/stylist/ChatErrorBanner';
import StopRequestNotice from '../../components/stylist/StopRequestNotice';
import StylistComposerStatus from '../../components/stylist/StylistComposerStatus';
import StylistImageDataRenderer from '../../components/stylist/StylistImageDataRenderer';
import { StylistAssistantMessage } from '../../components/stylist/VerifiedAssistantMessage';
import StylistTaskGroup from '../../components/stylist/StylistTaskCard';
import {
  PendingReplacementDenyContext,
  PendingReplyContext,
  type PendingReplyDisplay,
} from '../../components/stylist/pending-reply-context';
import {
  StylistChildErrorContext,
  StylistRunTruthContext,
  type StylistRunTruth,
} from '../../components/stylist/stylist-run-activity-context';
import {
  ChildGateApprovalContext,
  type ChildGateResponder,
} from '../../components/stylist/delegated-approval-context';
import {
  ReplyRefreshContext,
  type ReplyRefreshControls,
} from '../../components/stylist/reply-refresh-context';
import {
  ChatImageServiceContext,
  StylistComposerStatusContext,
  type StylistComposerStatusValue,
} from '../../components/stylist/chat-image-context';
import type { ColdRebuild, JournalEvent } from '../../lib/chat/agent-adapter';
import { interruptsInJournal } from '../../lib/chat/agent-adapter';
import { HistoryReadError, hydrateMessageImages, type ThreadHistoryEntry } from '../../lib/chat/history';
import { ChatImageAttachmentAdapter } from '../../lib/chat/image-attachments';
import type { ChatCapabilities } from '../../lib/chat/image-service';
import { applyJournalEvent, isParkedPage, type JournalMessageState } from '../../lib/chat/journal-page';
import { AUTHORIZATION_INTERRUPT_REASON, isExpired as isInterruptExpired, openInterrupt } from '../../lib/chat/interrupts';
import { settleUnattachedActionState, withAuthoritativeInterrupts } from '../../lib/chat/local-history';
import { blocksSend, failureFor, type ChatFailure } from '../../lib/chat/failure';
import {
  cancelledDurableRunIdOfEvent,
  isCancelledCancelResult,
  isCancelledRunFinishedEvent,
  isFailedTerminalCancelResult,
  isStopActivationKey,
  isSuccessfulTerminalCancelResult,
  stopControlForTarget,
  type StopRequestState,
} from '../../lib/chat/durable-stop';
import type { ReplacementDescriptor } from '../../lib/chat/replacement-identity';
import type { ChatPointerHost } from '../../lib/chat/chat-pointer-host';
import { createLegacyChatPointerHost } from '../../lib/chat/chat-pointer-host';
import {
  ReplyRefreshOrchestrator,
  failureFromRunErrorEvent,
  sameVisibleMessages,
  visibleReplyPrefix,
  type BranchSnapshot,
  type PendingReplacement,
  type ReplacementReconciliation,
} from '../../lib/chat/reply-refresh';
import { createStylistAgent, createStylistImageService } from './stylistAgent';
import {
  adoptRebuiltRootReply,
  buildConversationHistory,
  buildPendingConversationView,
  buildPriorHistory,
  currentRootReply,
  mergeThreadMessages,
  subagentErrors,
  subagentParentLinks,
  unresolvedUserImageIds,
  withSubagentErrors,
  withUnavailableUserImages,
  type StylistThreadMessage,
} from './stylistHistory';

// The stylist chat surface (`stylist_chat_frontend.md` §4.1, ADR-0048).
//
// The whole visible conversation is the official assistant-ui `Thread` mounted
// from the vendored registry path inside the official
// `AssistantRuntimeProvider`. The app keeps only what official components
// cannot know: the AG-UI agent transport, journal/local-history assembly,
// authoritative approval reconciliation (D22), send admission (`isSendDisabled`),
// the chat-image AttachmentAdapter/data renderer (#500) and the app
// error/credential banners (D12).
//
// Path A: official `ToolFallback` owns the approval UI and submits the
// `{approved}` resume. The Client never renders an approval card and never
// builds an approval `resume[]`.

const NO_INTERRUPTS = '';

function repositoryDescendantIds(
  repository: ExportedMessageRepository,
  roots: readonly string[],
): Set<string> {
  const children = new Map<string, string[]>();
  for (const { message, parentId } of repository.messages) {
    if (parentId === null) continue;
    const siblings = children.get(parentId);
    if (siblings === undefined) children.set(parentId, [message.id]);
    else siblings.push(message.id);
  }
  const descendants = new Set<string>();
  const pending = [...roots];
  while (pending.length > 0) {
    const id = pending.pop()!;
    if (descendants.has(id)) continue;
    descendants.add(id);
    for (const child of children.get(id) ?? []) pending.push(child);
  }
  return descendants;
}

function repositoryIdsDeepestFirst(
  repository: ExportedMessageRepository,
  ids: ReadonlySet<string>,
): string[] {
  const parentById = new Map(repository.messages.map(({ message, parentId }) => [message.id, parentId]));
  const depth = new Map<string, number>();
  const depthOf = (id: string): number => {
    const cached = depth.get(id);
    if (cached !== undefined) return cached;
    let value = 0;
    let parent = parentById.get(id) ?? null;
    while (parent !== null) {
      value += 1;
      parent = parentById.get(parent) ?? null;
    }
    depth.set(id, value);
    return value;
  };
  return [...ids].sort((left, right) => depthOf(right) - depthOf(left));
}

/**
 * The repository membership for a canonical whole-reply replacement: the
 * snapshot stays intact except for the selected reply subtree, and the new
 * canonical reply is added under the same retained prefix.
 */
function replyReplacementMembership(
  snapshot: BranchSnapshot,
  prefixLength: number,
  reply: readonly ThreadMessageLike[],
): Set<string> {
  const replyStart = snapshot.messages[prefixLength]?.id;
  const retired = repositoryDescendantIds(snapshot.repository, replyStart === undefined ? [] : [replyStart]);
  const kept = new Set<string>();
  for (const { message } of snapshot.repository.messages) {
    if (!retired.has(message.id)) kept.add(message.id);
  }
  for (const message of snapshot.messages.slice(0, prefixLength)) kept.add(message.id);
  for (const message of reply) if (message.id !== undefined) kept.add(message.id);
  return kept;
}

/** Repository membership after retiring the visible tail after a retained prefix. */
function tailRetirementMembership(
  repository: ExportedMessageRepository,
  tailRoots: readonly string[],
  reply: readonly ThreadMessageLike[] = [],
): Set<string> {
  const retired = repositoryDescendantIds(repository, tailRoots);
  const kept = new Set<string>();
  for (const { message } of repository.messages) {
    if (!retired.has(message.id)) kept.add(message.id);
  }
  for (const message of reply) if (message.id !== undefined) kept.add(message.id);
  return kept;
}

/**
 * Repository membership for an ordinary canonical transition that must not
 * erase a genuine user-edit branch. Alternative user roots and their whole
 * subtrees survive; pending/current-run assistant rows and other assistant
 * siblings that are not part of canonical history are removed. The active
 * turn's admitted user is retained when the public canonical read omitted the
 * text-only row (the existing display limitation).
 */
function ordinaryCanonicalMembership(
  runtime: AgUiAssistantRuntime,
  messages: readonly ThreadMessageLike[],
): Set<string> {
  const repository = runtime.thread.export();
  const active = runtime.thread.getState().messages;
  const desired = new Set(messages.flatMap((message) => (
    message.id === undefined ? [] : [message.id]
  )));
  const activeIds = new Set(active.map((message) => message.id));
  const alternateUserRoots = repository.messages.flatMap(({ message }) => (
    message.role === 'user' && !desired.has(message.id) && !activeIds.has(message.id)
      ? [message.id]
      : []
  ));
  const kept = repositoryDescendantIds(repository, alternateUserRoots);
  for (const id of desired) kept.add(id);
  const admitted = [...active].reverse().find((message) => message.role === 'user');
  if (admitted !== undefined && !desired.has(admitted.id)) kept.add(admitted.id);
  return kept;
}

/** Ordinary canonical import with genuine user-edit branches preserved. */
function replaceOrdinaryCanonicalThread(
  runtime: AgUiAssistantRuntime,
  messages: readonly ThreadMessageLike[],
): void {
  replaceCanonicalThread(runtime, messages, ordinaryCanonicalMembership(runtime, messages));
}

/** Message ids that exist in the current runtime repository outside the desired membership. */
function threadMessagesOutside(
  repository: ExportedMessageRepository,
  membership: ReadonlySet<string>,
): ReadonlySet<string> {
  return new Set(
    repository.messages.map(({ message }) => message.id).filter((id) => !membership.has(id)),
  );
}

/**
 * Imports a canonical history view as the whole visible branch tree.
 *
 * The pinned AG-UI controller soft-merges `thread.reset(messages)` into its
 * existing session: a canonical reply whose parent is still present becomes
 * another sibling beside the old reply and any optimistic replacement
 * placeholder, so the branch picker reports phantom branches. A branchless
 * target replaces the repository with an empty reset followed by the canonical
 * chain. When real alternatives exist, only the retired/optimistic messages
 * outside the desired membership are deleted and the genuine branches stay
 * switchable. Branch-restoring imports and incremental suffix/history merges
 * keep their existing repository and never use this helper.
 */
function replaceCanonicalThread(
  runtime: AgUiAssistantRuntime,
  messages: readonly ThreadMessageLike[],
  membership?: ReadonlySet<string>,
): void {
  if (membership === undefined) {
    runtime.thread.reset([]);
    if (messages.length > 0) runtime.thread.reset(messages);
    return;
  }
  const current = runtime.thread.export();
  const canonical = new Set(messages.flatMap((message) => (message.id === undefined ? [] : [message.id])));
  if (!current.messages.some(({ message }) => membership.has(message.id) && !canonical.has(message.id))) {
    runtime.thread.reset([]);
    if (messages.length > 0) runtime.thread.reset(messages);
    return;
  }
  const remove = repositoryIdsDeepestFirst(current, threadMessagesOutside(current, membership));
  // The pinned runtime publishes each repository change through its external
  // store. Batch the stale-sibling deletion and the canonical reset into one
  // React commit: no intermediate transcript or branch count is painted.
  flushSync(() => {
    for (const id of remove) {
      try {
        void Promise.resolve(runtime.thread.deleteMessage(id)).catch(() => undefined);
      } catch {
        // The runtime may already have removed an abandoned replay message.
      }
    }
    if (messages.length === 0) runtime.thread.reset([]);
    else runtime.thread.reset(messages);
  });
}

/**
 * Restores a snapshot repository after a final rollback and removes branches
 * the snapshot does not contain (the optimistic replacement placeholder).
 * Mid-pending snapshot views intentionally keep their repository untouched.
 */
function importThreadSnapshot(
  runtime: AgUiAssistantRuntime,
  repository: ExportedMessageRepository,
): void {
  const before = runtime.thread.export();
  const allowed = new Set(repository.messages.map(({ message }) => message.id));
  const extras = new Set(
    before.messages.map(({ message }) => message.id).filter((id) => !allowed.has(id)),
  );
  runtime.thread.import(repository);
  for (const id of repositoryIdsDeepestFirst(before, extras)) {
    try {
      void Promise.resolve(runtime.thread.deleteMessage(id)).catch(() => undefined);
    } catch {
      // The import may already have removed an abandoned optimistic message.
    }
  }
}

/** The official welcome suggestions (D8). */
const STYLIST_SUGGESTIONS = [
  { title: 'What should I wear for a date night?', prompt: 'What should I wear for a date night?' },
  { title: 'Find me a casual weekend outfit', prompt: 'Find me a casual weekend outfit' },
  { title: 'I need something warm for a rainy day', prompt: 'I need something warm for a rainy day' },
];

/**
 * The Client-owned delegated-task truth derived from one authoritative run
 * status read (#509). A nonterminal active run (`running` / `waiting_children`)
 * is `active`; an `unknown` status (a partial read whose status read failed)
 * stays `reconnecting`; a terminal failed run is `failed`; everything else is
 * `live` and the task card derives its state from the runtime data.
 */
function runTruthOf(status: string): StylistRunTruth {
  if (status === 'running' || status === 'waiting_children') return 'active';
  if (status === 'unknown') return 'reconnecting';
  if (status === 'failed') return 'failed';
  return 'live';
}

function isSuccessfulRunOutcome(outcome: unknown): boolean {
  return outcome === 'success' || outcome === 'succeeded' || outcome === 'succeeded_with_tool_errors';
}

/**
 * The official local history for one authoritative journal read.
 *
 * The parked snapshot's protocol-faithful `toolCalls` stay untouched; the
 * Client adds `metadata.custom.agui.interrupts` only for the gates the
 * authoritative run status and the pending-only approvals read still name.
 */
function localHistory(
  read: Pick<ColdRebuild, 'messages' | 'status' | 'interrupts' | 'approvals' | 'events'>,
  showThinking: boolean,
): ReturnType<typeof fromAgUiSnapshotMessages> {
  return withSubagentErrors(settleUnattachedActionState(fromAgUiSnapshotMessages(
    withAuthoritativeInterrupts(read.messages, {
      status: read.status,
      interrupts: read.interrupts,
      approvals: read.approvals,
    }),
    { showThinking, joinAdjacentAssistantMessages: true },
    subagentParentLinks(read.events),
  )), subagentErrors(read.events));
}

/** A suffix can start inside a text block or an already visible call. */
function continuation(
  messages: readonly ThreadMessage[],
  events: readonly JournalEvent[],
  liveTextId: string | undefined,
) {
  const starts = new Set<string>();
  const callStarts = new Set<string>();
  let wireId: string | undefined;
  let owner: ThreadMessage | undefined;
  for (const { payload } of events) {
    const { messageId, toolCallId, type } = payload;
    if (typeof messageId === 'string') {
      if (type === EventType.TEXT_MESSAGE_START) starts.add(messageId);
      if (type === EventType.TEXT_MESSAGE_CONTENT && !starts.has(messageId) && payload.delta) wireId ??= messageId;
    }
    if (typeof toolCallId !== 'string') continue;
    if (type === EventType.TOOL_CALL_START) callStarts.add(toolCallId);
    if ((type === EventType.TOOL_CALL_ARGS || type === EventType.TOOL_CALL_RESULT || type === EventType.TOOL_CALL_END) && !callStarts.has(toolCallId)) {
      owner ??= messages.find((message) => message.role === 'assistant' && message.content.some(
        (part) => part.type === 'tool-call' && part.toolCallId === toolCallId,
      ));
    }
  }
  // The runtime derives its own ids and materializes no part for an empty text
  // buffer, so only the wire message the live stream already painted may be
  // continued. A start that arrived without content left no bubble to seed, and
  // its first replayed content must open a new bubble rather than merge into
  // the previous one.
  if (wireId && !owner && wireId === liveTextId) {
    owner = [...messages].reverse().find((message) => message.role === 'assistant' && message.content.length > 0);
  }
  if (owner?.role !== 'assistant') return undefined;
  const seed: AssistantMessage = {
    role: 'assistant', id: wireId ?? owner.id,
    content: owner.content.map((part) => part.type === 'text' ? part.text : '').join(''),
    toolCalls: owner.content.flatMap((part) => part.type === 'tool-call' && part.result === undefined ? [{
      id: part.toolCallId, type: 'function', function: { name: part.toolName, arguments: part.argsText },
    }] : []),
  };
  return { owner, seed };
}

/** Whether a warm suffix opens a new root-scope text or tool step. */
function opensRootStep(events: readonly JournalEvent[]): boolean {
  for (const { payload } of events) {
    if (payload.subagentRunId !== undefined) continue;
    if (payload.type === EventType.TEXT_MESSAGE_CONTENT
      && typeof payload.delta === 'string' && payload.delta !== '') return true;
    if (payload.type === EventType.TOOL_CALL_START
      && typeof payload.toolCallId === 'string' && typeof payload.toolCallName === 'string') return true;
  }
  return false;
}

/** Records the run's published `SUBAGENT_STARTED` parent links for warm suffixes. */
function rememberSubagentLinks(
  target: Map<string, string | undefined>,
  events: readonly { readonly payload: unknown }[],
): void {
  for (const [child, parent] of subagentParentLinks(events)) {
    if (parent !== undefined || !target.has(child)) target.set(child, parent);
  }
}

function paintSuffix(
  runtime: AgUiAssistantRuntime,
  messages: readonly ThreadMessage[],
  events: readonly JournalEvent[],
  showThinking: boolean,
  liveTextId: string | undefined,
  parentLinks: ReadonlyMap<string, string | undefined>,
): number | undefined {
  const continued = continuation(messages, events, liveTextId);
  let paintedSeq: number | undefined;
  const folded = events.reduce<JournalMessageState>((state, row) => {
    const next = applyJournalEvent(state, row);
    if (next !== state) paintedSeq = row.seq;
    else {
      // Never acknowledge a later row across a gap we could not project.
      const event = row.payload;
      if (event.type === EventType.TOOL_CALL_RESULT
        || ((event.type === EventType.TEXT_MESSAGE_CONTENT || event.type === EventType.TOOL_CALL_ARGS) && event.delta)
        || (event.type === EventType.TOOL_CALL_START && (!event.toolCallId || !event.toolCallName))) {
        throw new Error('Cannot restore the journal content');
      }
    }
    return next;
  }, { messages: continued ? [continued.seed] : [] });
  if (paintedSeq === undefined) return;

  const projected = fromAgUiSnapshotMessages(folded.messages, {
    showThinking,
    joinAdjacentAssistantMessages: true,
  }, parentLinks);
  // A live start whose buffer never materialized a part leaves an empty
  // assistant message in the repository. It paints no bubble, so a repaint
  // keeps only the messages that carry something.
  const kept = messages.filter((message) => message.role !== 'assistant' || message.content.length > 0);
  if (continued) {
    const [replacement, ...added] = projected;
    if (replacement?.role !== 'assistant') throw new Error('Cannot restore the continued message');
    const settled = continued.owner.content.filter((part) => part.type === 'tool-call' && part.result !== undefined);
    const content = typeof replacement.content === 'string'
      ? [{ type: 'text' as const, text: replacement.content }] : replacement.content;
    const updated = {
      ...replacement,
      id: continued.owner.id,
      content: [...carryNestedTrace(content, continued.owner), ...settled],
    };
    const merged = kept.map((message) => message === continued.owner ? updated : message);
    runtime.thread.reset(mergeThreadMessages(merged, added));
  } else {
    // Merge by message id: the user's messages and every earlier turn stay,
    // while a replayed assistant/activity row replaces its existing copy.
    runtime.thread.reset(mergeThreadMessages(kept, projected));
  }
  return paintedSeq;
}

type MessageLikeContent = Exclude<ThreadMessageLike['content'], string>;

/**
 * A continued root step can resolve the tool call that spawned a delegated
 * task: the re-projected call carries the new result but, as a wire tool call,
 * no nested child transcript. Keep the read-only child trace the visible
 * message already had for that same call (#509).
 */
function carryNestedTrace(content: MessageLikeContent, owner: ThreadMessage): MessageLikeContent {
  return content.map((part) => {
    if (part.type !== 'tool-call' || part.messages !== undefined) return part;
    const prior = owner.content.find(
      (candidate) => candidate.type === 'tool-call' && candidate.toolCallId === part.toolCallId,
    );
    if (prior === undefined || prior.type !== 'tool-call' || prior.messages === undefined) return part;
    return { ...part, messages: prior.messages };
  });
}

/** Whether a warm suffix carries journal-only image rows that need a full rebuild. */
function hasImageJournalRows(events: readonly JournalEvent[]): boolean {
  return events.some(({ payload }) => (
    payload.type === EventType.CUSTOM || payload.type === EventType.ACTIVITY_SNAPSHOT
  ));
}

/** Whether the runtime reports a run in progress. A primitive snapshot, so it is stable. */
function useThreadRunning(runtime: AgUiAssistantRuntime): boolean {
  return useSyncExternalStore(
    runtime.thread.subscribe,
    () => runtime.thread.getState().isRunning,
    () => false,
  );
}

/**
 * The pending interrupts the official runtime reports, keyed by identity. The
 * external store compares snapshots by identity, so the string is the snapshot
 * and the array is derived from it in a memo.
 */
function useRuntimePendingInterrupts(runtime: AgUiAssistantRuntime, epoch: number): readonly Interrupt[] {
  const keys = useSyncExternalStore(
    runtime.thread.subscribe,
    () => runtime.unstable_getPendingInterrupts().map((interrupt) => `${interrupt.id}:${interrupt.reason}`).join('|'),
    () => NO_INTERRUPTS,
  );
  const snapshot = keys === NO_INTERRUPTS ? NO_INTERRUPTS : `${keys}#${epoch}`;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => (keys === NO_INTERRUPTS ? [] : runtime.unstable_getPendingInterrupts()), [snapshot, runtime, keys]);
}

/** The governed conversation runtime shared by the delivered page and the #517 layer. */
export interface StylistConversationProps {
  /** Where this runtime reads/writes its per-conversation recovery pointers. */
  readonly pointers: ChatPointerHost;
  /**
   * `delivered` keeps the delivered `/stylist` Thread composition (its controls
   * included); `session` is the #517 summoned layer, where the #528-excluded
   * controls are not rendered at all.
   */
  readonly variant?: 'delivered' | 'session';
  /** Session only: the in-memory composer draft restored on remount. */
  readonly initialComposerText?: string;
  /** Session only: remembers the unsent text per conversation (memory-only). */
  readonly onComposerTextChange?: (text: string) => void;
  /** Session only: reports whether the displayed conversation has a live run. */
  readonly onRunningChange?: (running: boolean) => void;
  /** Session only: a conversation-scoped read returned 404 for the selected chat. */
  readonly onMissingThread?: () => void;
}

/**
 * The conversation runtime.
 *
 * One full-height column: the app error banner above the official `Thread`.
 * The delivered `/stylist` page passes the legacy single-thread pointer store;
 * the #517 summoned layer passes one thread's per-subject pointer entry.
 */
export function StylistConversation({
  pointers,
  variant = 'delivered',
  initialComposerText,
  onComposerTextChange,
  onRunningChange,
  onMissingThread,
}: StylistConversationProps) {
  const thinkingVisible = useSyncExternalStore(pointers.subscribe, pointers.getThinkingVisible, () => true);
  // The agent constructor mints the conversation id when the store has none.
  // Remember whether this mount is a fresh conversation BEFORE that happens, so
  // its first paint does not ask the history read about a thread no run has used.
  const [bootstrap] = useState(() => {
    // Capture the pre-agent state: the legacy agent constructor mints the
    // conversation id when the single-thread store has none.
    const hadConversation = pointers.hasConversation();
    return {
      agent: createStylistAgent(pointers),
      imageService: createStylistImageService(),
      hadConversation,
    };
  });
  const agent = bootstrap.agent;
  const imageService = bootstrap.imageService;
  const hadConversation = useRef(bootstrap.hadConversation);
  const [failure, setFailure] = useState<ChatFailure>({ kind: 'none' });
  const failureRef = useRef<ChatFailure>(failure);
  useEffect(() => {
    failureRef.current = failure;
  }, [failure]);
  // True while a same-session whole-reply Refresh is pending (transient only).
  const [refreshPending, setRefreshPending] = useState(false);
  // The Client-owned delegated-task transport/run truth (#509): `reconnecting`
  // from a transport drop (before the async resync) and on an unreachable or
  // `unknown` read, `active` for an authoritative rebuilt running/waiting
  // run, `failed` for an authoritative terminal failure, else `live`.
  const [runTruth, setRunTruth] = useState<StylistRunTruth>('live');
  // The authoritative child-run failures (`SUBAGENT_ERROR`) the current view's
  // journal / live events published, keyed by child run id. A nested
  // incomplete/error message whose id+message is not here is the runtime's
  // synthetic transport error, not an inline child failure.
  const [authoritativeChildErrors, setAuthoritativeChildErrors] = useState<ReadonlyMap<string, string | undefined>>(
    () => new Map(),
  );
  // The persisted durable run of a reopened, still-active run whose journal is
  // replayed into an isolated pending view until canonical history settles it.
  const [recoveryRunId, setRecoveryRunId] = useState<string | null>(null);
  // Transient one-slot presentation derived from the current run identity and
  // the authoritative read. Never persisted or sent to the Agent.
  const [pendingReplyDisplay, setPendingReplyDisplayState] = useState<PendingReplyDisplay | null>(null);
  const pendingReplyDisplayRef = useRef<PendingReplyDisplay | null>(null);
  const canonicalHistoryRef = useRef<readonly ThreadHistoryEntry[]>([]);
  // Last authoritative nonterminal descriptor for one run. A later partial
  // read whose status JSON failed has no descriptor; reusing only this exact
  // run's validated descriptor prevents guessing ordinary for a known
  // replacement, while a first-read failure remains explicit recovery.
  const validatedPendingIdentityRef = useRef<{
    readonly runId: string;
    readonly descriptor: ReplacementDescriptor;
  } | null>(null);
  // Transient durable Stop request state (never persisted; not a ChatFailure).
  const [stopRequestState, setStopRequestState] = useState<StopRequestState>('idle');
  const [reconnecting, setReconnecting] = useState(false);
  const [epoch, setEpoch] = useState(0);
  const [sendDisabledState, setSendDisabledState] = useState(false);
  const [issue, setIssue] = useState<string | null>(null);
  const [capabilities, setCapabilities] = useState<ChatCapabilities | null>(null);
  const [capabilitiesLoaded, setCapabilitiesLoaded] = useState(false);
  const [attachmentBlocked, setAttachmentBlocked] = useState(false);
  const [attachmentAdapter] = useState(() => new ChatImageAttachmentAdapter({
    api: imageService,
    onIssue: (message) => setIssue(message),
  }));
  const reading = useRef(false);
  const resyncRef = useRef<() => void>(() => {});
  const historyFailed = useRef(false);
  // The run's published SUBAGENT_STARTED parent links, from live events and
  // cold reads. A warm suffix's child-attributed rows need the links even when
  // the spawning task call was painted before the connection dropped.
  const subagentLinksRef = useRef<Map<string, string | undefined>>(new Map());
  // True from a teardown/route-detach cleanup until the next mount. The pinned
  // runtime's detach aborts the active run and calls `onCancel`; that is not a
  // user Stop and must not roll a pending Refresh back.
  const teardownRef = useRef(false);
  const stopRequestStateRef = useRef<StopRequestState>('idle');
  const stopAttemptRef = useRef(0);
  // A Stop captured while the generating request has no durable id yet. Kept
  // stream-scoped in memory, never sent for an unknown or previous run id.
  const pendingStopRef = useRef<number | null>(null);
  // The durable id the current generating request has verified: reset when a
  // new turn mints its turnId, set when RUN_STARTED names the durable run.
  const verifiedRunIdRef = useRef<string | null>(pointers.getDurableRunId());
  const handledCancelledRunRef = useRef<string | null>(null);
  const terminalCancelledRunRef = useRef<string | null>(null);
  // An already_terminal success whose canonical reply is not imported yet.
  // Kept transiently until the canonical read succeeds, then cleared.
  const lostRaceSuccessRef = useRef<{ readonly runId: string; readonly lastSeq?: number } | null>(null);
  // Normal RUN_FINISHED success is a committed terminal success too: canonical
  // history/image hydration may still fail and must stay retryable instead of
  // rolling the old snapshot back as current truth.
  const committedSuccessRunIdsRef = useRef<Set<string>>(new Set());
  // A run attached cold through Reattach is not the runtime's active run; its
  // cancellation view is canonical GET, not a trim of the previous branch.
  const reattachedRunIdRef = useRef<string | null>(null);
  const cancelledReplacementSnapshotRef = useRef<{
    readonly runId: string;
    readonly snapshot: BranchSnapshot;
  } | null>(null);
  const onMissingThreadRef = useRef(onMissingThread);
  useEffect(() => {
    onMissingThreadRef.current = onMissingThread;
  }, [onMissingThread]);

  const resolveImages = useCallback(
    (ids: readonly string[]) => imageService.resolveUrls(ids),
    [imageService],
  );

  const applyPendingReplyDisplay = useCallback((next: PendingReplyDisplay | null): void => {
    pendingReplyDisplayRef.current = next;
    setPendingReplyDisplayState(next);
  }, []);

  // `GET /chat/capabilities` (bearer, not client-version gated): the deployment
  // advertises whether an image can enter a model call at all. Until it answers
  // the attachment adapter is not registered, so the official Add Attachment
  // control is unavailable; a failed or missing answer is the same state.
  useEffect(() => {
    let alive = true;
    void imageService.capabilities().then((next) => {
      if (!alive) return;
      setCapabilities(next);
      setCapabilitiesLoaded(true);
    });
    return () => {
      alive = false;
    };
  }, [imageService]);

  /** Hydrates a current-run read's image refs into the memory-only URL cache. */
  const hydrateRead = useCallback(async (
    read: ColdRebuild,
  ): Promise<{ read: ColdRebuild; unavailable: ReadonlySet<string> }> => {
    if (!read.reachable) return { read, unavailable: new Set<string>() };
    const hydrated = await hydrateMessageImages(read.messages as readonly Message[], resolveImages);
    return { read: { ...read, messages: hydrated.messages }, unavailable: hydrated.unavailable };
  }, [resolveImages]);

  /**
   * One conversation-scoped history read. In the summoned layer a 404 names a
   * deleted/missing selected chat: the parent clears the pointer and row and
   * shows the explicit missing state instead of treating it as empty history.
   */
  const readThreadHistory = useCallback(async (threadId: string): Promise<readonly ThreadHistoryEntry[]> => {
    try {
      return await agent.readThreadHistory(threadId);
    } catch (error) {
      if (variant === 'session' && error instanceof HistoryReadError && error.status === 404) {
        onMissingThreadRef.current?.();
      }
      throw error;
    }
  }, [agent, variant]);

  /**
   * The history adapter the official runtime loads once on mount. It reads the
   * conversation-wide history (all runs, paged until `next_cursor` is null),
   * drops the active `durableRunId`, hydrates every image reference, and
   * prepends the prior runs to the current run's cold rebuild.
   */
  const history = useMemo<ThreadHistoryAdapter>(() => ({
    append: async () => undefined,
    load: async () => {
      const durableRunId = pointers.getDurableRunId();
      const threadId = pointers.getThreadId();
      if (!hadConversation.current && durableRunId === null) return { messages: [] };
      let read: ColdRebuild | null = null;
      if (durableRunId !== null) read = await agent.coldRebuild(durableRunId);
      let historyEntries: readonly ThreadHistoryEntry[] = [];
      let failed = false;
      if (threadId !== null) {
        try {
          historyEntries = await readThreadHistory(threadId);
        } catch (error) {
          // A brand-new conversation's persisted thread has no run yet; its 404
          // means "no history". Every other failure is the retryable banner.
          if (variant === 'delivered' && error instanceof HistoryReadError && error.status === 404 && durableRunId === null) {
            historyEntries = [];
          } else {
            failed = true;
          }
        }
      }
      if (!failed) canonicalHistoryRef.current = historyEntries;
      historyFailed.current = failed;
      if (failed) setFailure({ kind: 'disconnected' });
      const reachable = read !== null && read.reachable ? read : null;
      if (reachable !== null) {
        agent.adoptCursor(reachable.lastSeq);
        rememberSubagentLinks(subagentLinksRef.current, reachable.events);
        setAuthoritativeChildErrors(subagentErrors(reachable.events));
        setRunTruth(runTruthOf(reachable.status));
      }
      // A terminal failed run contributes no assistant reply: its journal's
      // partial output is pending-only and the canonical history stays prior.
      const terminalFailure = reachable !== null && reachable.terminal && reachable.status === 'failed';
      // A terminal cancelled run is never an answer: canonical GET supplies
      // the old replacement branch or the ordinary CUSTOM user row(s), and an
      // ordinary cancelled user's own row must not be excluded as "current".
      const terminalCancelled = reachable !== null
        && reachable.terminal
        && reachable.status === 'cancelled';
      // A terminal run whose reply canonical GET does not carry did not
      // activate (the replacement success gate failed, e.g. no visible root
      // answer). Its journal output is discarded beside the old branch.
      const currentRunHasAssistant = durableRunId !== null
        && historyEntries.some(
          (entry) => entry.runId === durableRunId && entry.message.role === 'assistant',
        );
      const terminalWithoutVisibleReply = reachable !== null
        && reachable.terminal
        && !terminalFailure
        && !terminalCancelled
        && !failed
        && !currentRunHasAssistant;
      const nonterminal = reachable !== null
        && !reachable.terminal
        && !terminalFailure
        && !terminalCancelled
        && durableRunId !== null;
      const statusUnknown = reachable !== null && !reachable.terminal && reachable.status === 'unknown';
      if (statusUnknown) setFailure({ kind: 'disconnected' });
      let presentationRead = reachable;
      if (
        reachable !== null
        && statusUnknown
        && reachable.replacement.kind === 'unknown'
      ) {
        const cached = validatedPendingIdentityRef.current;
        if (cached !== null && cached.runId === durableRunId) {
          presentationRead = { ...reachable, replacement: cached.descriptor };
        }
      }
      try {
        if (nonterminal) {
          const view = await buildPendingConversationView({
            historyEntries,
            currentRunId: durableRunId,
            read: presentationRead ?? reachable,
            prepareCurrent: (input) => withAuthoritativeInterrupts(input, {
              status: reachable.status,
              interrupts: reachable.interrupts,
              approvals: reachable.approvals,
            }),
            currentParentToolCallIds: subagentParentLinks(reachable.events),
            currentSubagentErrors: subagentErrors(reachable.events),
            showThinking: thinkingVisible,
            resolveImages,
          });
          if (view.identity.kind !== 'unknown') {
            validatedPendingIdentityRef.current = {
              runId: durableRunId,
              descriptor: view.identity,
            };
          }
          applyPendingReplyDisplay({
            identity: view.identity.kind,
            status: reachable.status,
            committedAssistantIds: new Set(view.committedAssistantIds),
          });
          if (!failed && (reachable.status === 'running' || reachable.status === 'waiting_children')) {
            setRecoveryRunId(durableRunId);
          }
          return ExportedMessageRepository.fromArray(view.messages);
        }
        applyPendingReplyDisplay(null);
        const messages = await buildConversationHistory({
          historyEntries,
          currentRunId: terminalCancelled ? null : durableRunId,
          currentMessages: terminalFailure
            || terminalWithoutVisibleReply
            || terminalCancelled
            ? []
            : reachable?.messages ?? [],
          prepareCurrent: (input) => withAuthoritativeInterrupts(input, {
            status: reachable?.status ?? 'unknown',
            interrupts: reachable?.interrupts ?? [],
            approvals: reachable?.approvals ?? [],
          }),
          currentParentToolCallIds: subagentParentLinks(reachable?.events ?? []),
          currentSubagentErrors: subagentErrors(reachable?.events ?? []),
          showThinking: thinkingVisible,
          resolveImages,
        });
        if ((terminalFailure || terminalWithoutVisibleReply) && !failed) setFailure({ kind: 'failed' });
        if (terminalCancelled && !failed) {
          // Reopen of a terminal cancelled run: its isolated pending replay is
          // discarded and the persisted pointer is cleared.
          handledCancelledRunRef.current = durableRunId;
          verifiedRunIdRef.current = null;
          pointers.resetConversation();
        }
        return ExportedMessageRepository.fromArray(messages);
      } catch {
        setFailure({ kind: 'disconnected' });
        return { messages: [] };
      }
    },
  }), [agent, resolveImages, thinkingVisible, setRecoveryRunId, applyPendingReplyDisplay, readThreadHistory, variant, pointers]);

  const imageInputAvailable = capabilities?.imageInput.available === true;
  const adapters = useMemo(() => ({
    history,
    ...(imageInputAvailable ? { attachments: attachmentAdapter } : {}),
  }), [history, imageInputAvailable, attachmentAdapter]);

  const runtime = useAgUiRuntime({
    agent,
    showThinking: thinkingVisible,
    joinStrategy: 'concat-content',
    joinAdjacentAssistantMessages: true,
    isSendDisabled: sendDisabledState,
    suggestions: STYLIST_SUGGESTIONS,
    adapters,
    onError: (error) => {
      const next = failureFor(error);
      if (next.kind !== 'none') {
        // The pinned runtime synthesizes RUN_ERROR on a dropped stream and
        // marks the root and nested work incomplete/error. That is transport
        // unknown, not a terminal failure: switch the delegated-task truth
        // BEFORE the async resync so the very first render is reconnecting.
        if (next.kind === 'disconnected') setRunTruth('reconnecting');
        else if (next.kind === 'failed') setRunTruth('failed');
        // A Stop captured while an admission was in flight stays an in-memory
        // intent across a 409 `run_active`: the conflict names the run to
        // Reattach to, after which the verified durable id may receive it.
        // No turn-id tombstone or admission redesign is involved.
        //
        // A pre-ID Stop belongs to that one stream-scoped admission. When the
        // admission ends in transport failure before RUN_STARTED there is no
        // durable id to cancel, so discard the intent; otherwise its stale
        // token would be flushed by a later unrelated turn's RUN_STARTED.
        if (next.kind === 'disconnected' && pendingStopRef.current !== null) {
          clearStopRequest();
        }
        const keepLostAdmissionStop = next.kind === 'conflict' && pendingStopRef.current !== null;
        // A pending whole-reply Refresh owns its own rollback: the failed
        // replacement's journal must never be merged into the visible branch.
        if (refreshOrchestrator?.handleRunError(next) === true) {
          if (next.kind !== 'disconnected' && !keepLostAdmissionStop) clearStopRequest();
          return;
        }
        // A dropped stream is not a terminal run failure; a Stop already in
        // flight stays in flight. Every terminal failure clears the Stop state.
        if (next.kind !== 'disconnected' && !keepLostAdmissionStop) clearStopRequest();
        setFailure(next);
        // D22: the official runtime clears its pending interrupt before sending
        // and never restores it on failure. Re-read the authoritative journal,
        // run status and pending approvals, then reset/repaint the history.
        resyncRef.current();
      }
    },
    onCancel: () => {
      if (teardownRef.current) return;
      refreshOrchestrator?.handleCancel();
    },
  });

  /**
   * The canonical success check for a pending whole-reply Refresh.
   *
   * Re-reads the conversation-wide history. Only when canonical GET shows the
   * replacing run's committed assistant rows does it import the whole reply at
   * the target position (the snapshot's old reply and later old-branch rows are
   * the abandoned tail). GET is the membership authority; a pending, failed,
   * cancelled, parked or answerless replacing run has no rows there.
   */
  const reconcileActivated = useCallback(async (
    pending: PendingReplacement,
  ): Promise<ReplacementReconciliation> => {
    const threadId = pointers.getThreadId();
    const runId = pending.replacingRunId;
    if (threadId === null || runId === null) {
      return { kind: 'not-activated', failure: { kind: 'failed' } };
    }
    const entries = await readThreadHistory(threadId);
    const replacementEntries = entries.filter(
      (entry) => entry.runId === runId && entry.message.role !== 'user',
    );
    if (!replacementEntries.some((entry) => entry.message.role === 'assistant')) {
      return { kind: 'not-activated', failure: { kind: 'failed' } };
    }
    const reply = await buildPriorHistory(replacementEntries, null, thinkingVisible, resolveImages);
    const prefix = visibleReplyPrefix(pending.snapshot.messages, pending.targetAssistantId);
    if (prefix === null) {
      return { kind: 'not-activated', failure: { kind: 'failed' } };
    }
    replaceCanonicalThread(
      runtime,
      [...prefix, ...reply],
      replyReplacementMembership(pending.snapshot, prefix.length, reply),
    );
    canonicalHistoryRef.current = entries;
    applyPendingReplyDisplay(null);
    setRunTruth('live');
    setEpoch((value) => value + 1);
    return { kind: 'activated' };
  }, [thinkingVisible, resolveImages, runtime, applyPendingReplyDisplay, pointers, readThreadHistory]);
  const reconcileActivatedRef = useRef(reconcileActivated);
  useEffect(() => {
    reconcileActivatedRef.current = reconcileActivated;
  }, [reconcileActivated]);

  const [refreshOrchestrator, setRefreshOrchestrator] = useState<ReplyRefreshOrchestrator | null>(null);
  useEffect(() => {
    const orchestrator = new ReplyRefreshOrchestrator({
      getMessages: () => runtime.thread.getState().messages,
      isRunning: () => runtime.thread.getState().isRunning,
      exportRepository: () => runtime.thread.export(),
      importRepository: (repository, options) => {
        if (options?.pruneExtraBranches) importThreadSnapshot(runtime, repository);
        else runtime.thread.import(repository);
      },
      getCursor: () => agent.appliedSeq,
      restoreCursor: (cursor) => agent.restoreCursor(cursor),
      getDurableRunId: () => pointers.getDurableRunId(),
      restoreDurableRunId: (durableRunId) => {
        pointers.setDurableRunId(durableRunId);
      },
      getFailure: () => failureRef.current,
      setFailure: (next) => {
        failureRef.current = next;
        setFailure(next);
      },
      wasRunCancelled: (runId) => runId !== null && terminalCancelledRunRef.current === runId,
      wasRunCommittedSuccess: (runId) => runId !== null && (
        lostRaceSuccessRef.current?.runId === runId
        || committedSuccessRunIdsRef.current.has(runId)
      ),
      getPendingInterrupts: () => runtime.unstable_getPendingInterrupts(),
      subscribe: (listener) => runtime.thread.subscribe(listener),
      reconcileActivated: (pending) => reconcileActivatedRef.current(pending),
      onPendingChange: (pending) => {
        setRefreshPending(pending !== null);
        if (pending !== null) {
          const prefix = visibleReplyPrefix(pending.snapshot.messages, pending.targetAssistantId);
          applyPendingReplyDisplay({
            identity: 'replacement',
            status: 'running',
            committedAssistantIds: new Set(
              (prefix ?? []).filter((message) => message.role === 'assistant').map((message) => message.id),
            ),
          });
        } else {
          if (pendingReplyDisplayRef.current?.identity === 'replacement') applyPendingReplyDisplay(null);
          lostRaceSuccessRef.current = null;
        }
      },
    });
    setRefreshOrchestrator(orchestrator);
    return () => {
      orchestrator.dispose();
    };
  }, [runtime, agent, applyPendingReplyDisplay, pointers]);

  useLayoutEffect(() => {
    teardownRef.current = false;
    return () => {
      teardownRef.current = true;
      // Unsubscribe before the runtime's passive-effect teardown aborts the
      // active run: the pending replacement must not settle/roll back there,
      // and its persisted durableRunId must survive for re-entry recovery.
      refreshOrchestrator?.disconnect();
    };
  }, [refreshOrchestrator]);

  useEffect(() => refreshOrchestrator?.connect(), [refreshOrchestrator]);

  const applyStopState = useCallback((next: StopRequestState): void => {
    stopRequestStateRef.current = next;
    setStopRequestState(next);
  }, []);

  /** Terminal observation or a new turn supersedes the Stop request state. */
  const clearStopRequest = useCallback((): void => {
    stopAttemptRef.current += 1;
    pendingStopRef.current = null;
    applyStopState('idle');
  }, [applyStopState]);

  /**
   * A pending terminal reply is usable again only after canonical import
   * actually resolved it. Retain an authoritative failed outcome; otherwise
   * clear the transport/recovery banner that led to this successful retry.
   */
  const clearResolvedPendingFailure = useCallback((): void => {
    setFailure((current) => (current.kind === 'failed' ? current : { kind: 'none' }));
  }, [setFailure]);

  /**
   * A reopened active run has no same-session BranchSnapshot. After its
   * authoritative terminal cancelled, the canonical conversation GET is the
   * only old-branch (replacement) or user-only (ordinary) authority; rebuild
   * from it instead of trimming the prior canonical transcript.
   */
  const rebuildRecoveredCancellation = useCallback(async (): Promise<void> => {
    const threadId = pointers.getThreadId();
    if (threadId === null) return;
    try {
      const entries = await readThreadHistory(threadId);
      if (pointers.getDurableRunId() !== null) return;
      const canonical = await buildPriorHistory(entries, null, thinkingVisible, resolveImages);
      replaceOrdinaryCanonicalThread(runtime, canonical);
      canonicalHistoryRef.current = entries;
      applyPendingReplyDisplay(null);
      setRunTruth('live');
      setEpoch((value) => value + 1);
    } catch {
      // The old canonical branch already shown by history.load remains valid.
    }
  }, [runtime, thinkingVisible, resolveImages, setEpoch, applyPendingReplyDisplay, pointers, readThreadHistory]);

  /**
   * The one confirmed-cancellation cleanup. It runs at most once per run and
   * is shared by the cancel command's 200 answer and every authoritative
   * terminal `cancelled` observation (live stream, warm replay, events page or
   * cold GET).
   */
  const finishConfirmedCancellation = useCallback((runId: string): void => {
    if (handledCancelledRunRef.current === runId) return;
    handledCancelledRunRef.current = runId;
    const pendingNow = refreshOrchestrator?.pendingReplacement ?? null;
    const saved = cancelledReplacementSnapshotRef.current;
    const replacementSnapshot = pendingNow !== null
      && (pendingNow.replacingRunId === runId || pendingNow.replacingRunId === null)
      ? pendingNow.snapshot
      : saved !== null && saved.runId === runId ? saved.snapshot : null;
    cancelledReplacementSnapshotRef.current = null;
    terminalCancelledRunRef.current = null;
    clearStopRequest();

    const before = runtime.thread.getState().messages;
    const beforeRepository = runtime.thread.export();
    const composerBefore = runtime.thread.composer.getState();
    // Official local cancel unwind: abort the local stream/run and let the
    // runtime settle its own state. The durable terminal is already cancelled.
    try {
      runtime.thread.composer.cancel();
    } catch {
      // The runtime may already have unwound (for example a terminal event).
    }

    if (replacementSnapshot !== null) {
      // Replacement Refresh: restore the same-session snapshot and cursor;
      // the old reply and old-branch tail stay canonical and visible.
      if (refreshOrchestrator?.pendingReplacement !== null) {
        refreshOrchestrator?.handleCancel();
      }
      if (!sameVisibleMessages(runtime.thread.getState().messages, replacementSnapshot.messages)) {
        try {
          importThreadSnapshot(runtime, replacementSnapshot.repository);
        } catch {
          // The snapshot was already restored by the local cancel callback.
        }
      }
      agent.restoreCursor(replacementSnapshot.cursor);
    } else if (
      recoveryRunId === runId
      || reattachedRunIdRef.current === runId
      || pendingReplyDisplayRef.current?.identity === 'replacement'
    ) {
      // Reopened run: no in-memory snapshot exists. Re-read canonical GET
      // after the pointer is cleared (below); canonical membership decides
      // the old replacement branch or the ordinary CUSTOM user-only view.
      void rebuildRecoveredCancellation();
    } else {
      // Ordinary confirmed cancellation: keep the sent user occurrence visible
      // once, discard the partial assistant output and any rest of this turn.
      let end = before.length;
      for (let index = before.length - 1; index >= 0; index -= 1) {
        if (before[index].role === 'user') {
          end = index + 1;
          break;
        }
      }
      replaceCanonicalThread(
        runtime,
        before.slice(0, end),
        tailRetirementMembership(beforeRepository, before.slice(end).map((message) => message.id)),
      );
      // The official cancel can hand a trailing unanswered text-only user
      // message back to the composer. Keep the user message in the thread and
      // restore the composer to what the person had before pressing Stop.
      if (runtime.thread.composer.getState().text !== composerBefore.text) {
        runtime.thread.composer.setText(composerBefore.text);
      }
    }

    applyPendingReplyDisplay(null);
    pointers.resetConversation();
    verifiedRunIdRef.current = null;
    setRunTruth('live');
    setFailure({ kind: 'none' });
    setRecoveryRunId(null);
    setEpoch((value) => value + 1);
  }, [
    runtime,
    refreshOrchestrator,
    agent,
    clearStopRequest,
    setFailure,
    setRecoveryRunId,
    setEpoch,
    recoveryRunId,
    rebuildRecoveredCancellation,
    applyPendingReplyDisplay,
    pointers,
  ]);

  /**
   * `already_terminal` success: the cancel lost the race. Clear Stop state,
   * re-read canonical history and import the now-active whole reply. The
   * pending Refresh snapshot is preserved until that canonical read actually
   * succeeds; a retryable read failure leaves it (or the ordinary run) in
   * place for the existing Reconnect action and never rolls success back.
   */
  const finishLostRaceSuccess = useCallback(async (runId: string, lastSeq?: number): Promise<void> => {
    clearStopRequest();
    lostRaceSuccessRef.current = { runId, lastSeq };
    const pending = refreshOrchestrator?.pendingReplacement ?? null;
    try {
      const threadId = pointers.getThreadId();
      if (threadId === null) throw new Error('No thread to reconcile');
      const entries = await readThreadHistory(threadId);
      if (pending !== null) {
        if (refreshOrchestrator?.pendingReplacement !== pending) {
          // Another path already completed or dropped the pending Refresh.
          if (lostRaceSuccessRef.current?.runId === runId) lostRaceSuccessRef.current = null;
          return;
        }
        const replacementEntries = entries.filter(
          (entry) => entry.runId === runId && entry.message.role !== 'user',
        );
        if (!replacementEntries.some((entry) => entry.message.role === 'assistant')) {
          throw new Error('The canonical replacement reply is not available yet');
        }
        const reply = await buildPriorHistory(replacementEntries, null, thinkingVisible, resolveImages);
        const prefix = visibleReplyPrefix(pending.snapshot.messages, pending.targetAssistantId);
        if (prefix === null) throw new Error('The pending Refresh target is not in the snapshot');
        if (refreshOrchestrator?.pendingReplacement !== pending) {
          if (lostRaceSuccessRef.current?.runId === runId) lostRaceSuccessRef.current = null;
          return;
        }
        // Success won the race and the canonical reply is actually imported
        // now. Only here clear the pending snapshot; before this point the old
        // branch must keep showing rather than being silently lost.
        refreshOrchestrator?.handleCancel();
        replaceCanonicalThread(
          runtime,
          [...prefix, ...reply],
          replyReplacementMembership(pending.snapshot, prefix.length, reply),
        );
        canonicalHistoryRef.current = entries;
        applyPendingReplyDisplay(null);
        setRunTruth('live');
        setEpoch((value) => value + 1);
        setFailure({ kind: 'none' });
        pointers.setDurableRunId(runId);
        verifiedRunIdRef.current = runId;
        if (lastSeq !== undefined) agent.adoptCursor(lastSeq);
        lostRaceSuccessRef.current = null;
        return;
      }
      if (pointers.getDurableRunId() !== runId) {
        if (lostRaceSuccessRef.current?.runId === runId) lostRaceSuccessRef.current = null;
        return;
      }
      const replyEntries = entries.filter((entry) => entry.runId === runId && entry.message.role !== 'user');
      if (!replyEntries.some((entry) => entry.message.role === 'assistant')) {
        throw new Error('The canonical reply is not available yet');
      }
      const reply = await buildPriorHistory(replyEntries, null, thinkingVisible, resolveImages);
      if (pointers.getDurableRunId() !== runId) {
        if (lostRaceSuccessRef.current?.runId === runId) lostRaceSuccessRef.current = null;
        return;
      }
      const current = runtime.thread.getState().messages;
      const currentRepository = runtime.thread.export();
      let end = current.length;
      for (let index = current.length - 1; index >= 0; index -= 1) {
        if (current[index].role === 'user') {
          end = index + 1;
          break;
        }
      }
      try {
        runtime.thread.composer.cancel();
      } catch {
        // The runtime may already have unwound the losing cancel stream.
      }
      replaceCanonicalThread(
        runtime,
        [...current.slice(0, end), ...reply],
        tailRetirementMembership(
          currentRepository,
          current.slice(end).map((message) => message.id),
          reply,
        ),
      );
      canonicalHistoryRef.current = entries;
      applyPendingReplyDisplay(null);
      setRunTruth('live');
      setEpoch((value) => value + 1);
      setFailure({ kind: 'none' });
      pointers.setDurableRunId(runId);
      verifiedRunIdRef.current = runId;
      if (lastSeq !== undefined) agent.adoptCursor(lastSeq);
      lostRaceSuccessRef.current = null;
    } catch {
      // The cancel response already confirmed a terminal success. Keep the
      // pending Refresh snapshot (or ordinary run) intact and reuse the
      // existing disconnected banner's Reconnect action to retry canonical
      // reconciliation. Never drop committed success on a read failure.
      lostRaceSuccessRef.current = { runId, lastSeq };
      setFailure({ kind: 'disconnected' });
    }
  }, [
    refreshOrchestrator,
    agent,
    runtime,
    thinkingVisible,
    resolveImages,
    clearStopRequest,
    setFailure,
    setEpoch,
    applyPendingReplyDisplay,
    pointers,
    readThreadHistory,
  ]);

  /** `already_terminal` failed: the normal existing failed path. */
  const finishAlreadyTerminalFailed = useCallback((): void => {
    clearStopRequest();
    if (refreshOrchestrator?.pendingReplacement !== null) {
      refreshOrchestrator?.handleRunError({ kind: 'failed' });
      return;
    }
    setFailure({ kind: 'failed' });
    resyncRef.current();
  }, [refreshOrchestrator, clearStopRequest, setFailure]);

  /**
   * Terminal reconciliation for the one-slot pending presentation. After any
   * terminal state the descriptor is informational: re-read canonical history
   * and either promote a visible committed answer once or restore the old
   * branch (ordinary nonactivation keeps the admitted user once, no ghost).
   */
  const reconcileTerminalPending = useCallback(async (
    runId: string,
    supplied?: ColdRebuild,
  ): Promise<boolean> => {
    const display = pendingReplyDisplayRef.current;
    if (display === null) return false;
    let read: ColdRebuild;
    try {
      read = supplied ?? await agent.coldRebuild(runId);
    } catch {
      setRunTruth('reconnecting');
      setFailure({ kind: 'disconnected' });
      return false;
    }
    if (!read.reachable) {
      setRunTruth('reconnecting');
      setFailure({ kind: 'disconnected' });
      return false;
    }
    if (read.terminal && read.status === 'cancelled') {
      finishConfirmedCancellation(runId);
      return true;
    }
    if (!read.terminal) {
      // The caller observed a terminal state, but this authoritative rebuild
      // did not confirm it. Keep the pending slot and its retry affordance.
      setRunTruth('reconnecting');
      setFailure({ kind: 'disconnected' });
      return false;
    }
    const threadId = pointers.getThreadId();
    if (threadId === null) {
      setRunTruth('reconnecting');
      setFailure({ kind: 'disconnected' });
      return false;
    }
    let entries: readonly ThreadHistoryEntry[];
    try {
      entries = await readThreadHistory(threadId);
    } catch {
      setRunTruth('reconnecting');
      setFailure({ kind: 'disconnected' });
      return false;
    }
    try {
      canonicalHistoryRef.current = entries;
      const activeReply = entries.some(
        (entry) => entry.runId === runId && entry.message.role === 'assistant',
      );
      const success = read.status === 'succeeded' || read.status === 'succeeded_with_tool_errors';
      if (success && activeReply) {
        setAuthoritativeChildErrors(subagentErrors(read.events));
        const messages = await buildConversationHistory({
          historyEntries: entries,
          currentRunId: runId,
          currentMessages: read.messages,
          prepareCurrent: (input) => withAuthoritativeInterrupts(input, {
            status: read.status,
            interrupts: read.interrupts,
            approvals: read.approvals,
          }),
          currentParentToolCallIds: subagentParentLinks(read.events),
          currentSubagentErrors: subagentErrors(read.events),
          showThinking: thinkingVisible,
          resolveImages,
        });
        agent.adoptCursor(read.lastSeq);
        if (display.identity === 'ordinary') {
          const current = runtime.thread.getState().messages;
          const currentRunIds = new Set((read.messages as readonly { readonly id?: string }[]).flatMap((message) => (
            message.id === undefined ? [] : [message.id]
          )));
          const currentRunMessages = messages.filter((message) => (
            message.role !== 'user'
            && typeof message.id === 'string'
            && currentRunIds.has(message.id)
          ));
          let lastUserIndex = -1;
          for (let index = current.length - 1; index >= 0; index -= 1) {
            if (current[index].role === 'user') {
              lastUserIndex = index;
              break;
            }
          }
          let terminalMessages: readonly ThreadMessageLike[];
          if (lastUserIndex >= 0 && currentRunMessages.length > 0) {
            // Keep the already-rendered active branch (including its real user
            // edit alternatives and text-only admitted user once) and splice in
            // only the canonical committed current-run answer.
            terminalMessages = [...current.slice(0, lastUserIndex + 1), ...currentRunMessages];
          } else {
            terminalMessages = [...messages];
            const admitted = [...current].reverse().find((message) => message.role === 'user');
            if (admitted !== undefined && !terminalMessages.some((message) => message.id === admitted.id)) {
              let insertAt = terminalMessages.length;
              while (insertAt > 0 && terminalMessages[insertAt - 1]?.role === 'assistant') insertAt -= 1;
              terminalMessages = [...terminalMessages.slice(0, insertAt), admitted, ...terminalMessages.slice(insertAt)];
            }
          }
          replaceOrdinaryCanonicalThread(runtime, terminalMessages);
        } else {
          replaceCanonicalThread(runtime, messages);
        }
        applyPendingReplyDisplay(null);
        setRecoveryRunId(null);
        setRunTruth('live');
        setEpoch((value) => value + 1);
        return true;
      }

      // Nonactivation/failure. A replacement's canonical branch is the old
      // reply/tail from GET. For an ordinary run the admitted user occurrence
      // stays once (public GET may omit a text-only row) and no pending assistant
      // may become a ghost committed reply.
      if (display.identity === 'ordinary') {
        const current = runtime.thread.getState().messages;
        replaceOrdinaryCanonicalThread(
          runtime,
          current.filter((message) => (
            message.role !== 'assistant' || display.committedAssistantIds.has(message.id)
          )),
        );
      } else {
        const oldBranch = await buildPriorHistory(entries, null, thinkingVisible, resolveImages);
        replaceCanonicalThread(runtime, oldBranch);
      }
      agent.adoptCursor(read.lastSeq);
      applyPendingReplyDisplay(null);
      setRecoveryRunId(null);
      setRunTruth(runTruthOf(read.status));
      setFailure(read.status === 'failed' || (success && !activeReply) ? { kind: 'failed' } : { kind: 'none' });
      setEpoch((value) => value + 1);
      return true;
    } catch {
      // A canonical/hydration/import failure while the terminal pending view
      // is still active is retryable uncertainty. The slot stays pending with
      // the disconnected banner, never rolled back or promoted partially.
      setRunTruth('reconnecting');
      setFailure({ kind: 'disconnected' });
      return false;
    }
  }, [
    agent,
    runtime,
    thinkingVisible,
    resolveImages,
    finishConfirmedCancellation,
    applyPendingReplyDisplay,
    pointers,
    readThreadHistory,
  ]);

  /**
   * Live terminal success for the one-slot pending run. The canonical history
   * read confirms whether a committed assistant answer exists; the hydrated
   * runtime message (which may carry the #509 nested task trace) is promoted
   * in place by dropping only its transient pending classification.
   */
  const reconcileLivePendingSuccess = useCallback(async (runId: string): Promise<void> => {
    const display = pendingReplyDisplayRef.current;
    if (display === null) return;
    const threadId = pointers.getThreadId();
    if (threadId === null) {
      setRunTruth('reconnecting');
      setFailure({ kind: 'disconnected' });
      return;
    }
    let entries: readonly ThreadHistoryEntry[];
    try {
      entries = await readThreadHistory(threadId);
    } catch {
      setRunTruth('reconnecting');
      setFailure({ kind: 'disconnected' });
      return;
    }
    try {
      canonicalHistoryRef.current = entries;
      const activeReply = entries.some(
        (entry) => entry.runId === runId && entry.message.role === 'assistant',
      );
      if (activeReply) {
        applyPendingReplyDisplay(null);
        setRecoveryRunId(null);
        setRunTruth('live');
        setFailure({ kind: 'none' });
        setEpoch((value) => value + 1);
        return;
      }
      if (display.identity === 'ordinary') {
        const current = runtime.thread.getState().messages;
        replaceOrdinaryCanonicalThread(
          runtime,
          current.filter((message) => (
            message.role !== 'assistant' || display.committedAssistantIds.has(message.id)
          )),
        );
      } else {
        const oldBranch = await buildPriorHistory(entries, null, thinkingVisible, resolveImages);
        replaceCanonicalThread(runtime, oldBranch);
      }
      applyPendingReplyDisplay(null);
      setRecoveryRunId(null);
      setRunTruth('live');
      setFailure({ kind: 'failed' });
      setEpoch((value) => value + 1);
    } catch {
      // Canonical/hydration work failed after the live success. Stay pending
      // with the disconnected banner so Reconnect can retry the import.
      setRunTruth('reconnecting');
      setFailure({ kind: 'disconnected' });
    }
  }, [
    runtime,
    thinkingVisible,
    resolveImages,
    applyPendingReplyDisplay,
    pointers,
    readThreadHistory,
  ]);

  const cancelAttempt = useCallback((token: number, runId: string): void => {
    void agent.cancelRun(runId).then(
      (result) => {
        if (token !== stopAttemptRef.current) return;
        if (isCancelledCancelResult(result)) {
          finishConfirmedCancellation(runId);
          return;
        }
        if (isSuccessfulTerminalCancelResult(result)) {
          void finishLostRaceSuccess(runId, result.lastSeq).catch(() => {
            lostRaceSuccessRef.current = { runId, lastSeq: result.lastSeq };
            setFailure({ kind: 'disconnected' });
          });
          return;
        }
        if (isFailedTerminalCancelResult(result)) {
          finishAlreadyTerminalFailed();
          return;
        }
        applyStopState('unconfirmed');
      },
      () => {
        if (token !== stopAttemptRef.current) return;
        // Timeout/network/5xx/malformed: unconfirmed. Never claim cancelled and
        // never clear the durable pointer; the stream or a later read decides.
        applyStopState('unconfirmed');
      },
    );
  }, [agent, applyStopState, finishConfirmedCancellation, finishLostRaceSuccess, finishAlreadyTerminalFailed, setFailure]);

  /**
   * Begin (or retry) a durable Stop. Only a genuinely running request is
   * eligible; before RUN_STARTED has named its durable run id the intent is
   * held in memory and never sent for an unknown or previous run id.
   */
  const requestStop = useCallback((): void => {
    if (stopRequestStateRef.current === 'stopping') return;
    const retryingUnconfirmed = stopRequestStateRef.current === 'unconfirmed';
    if (!runtime.thread.getState().isRunning && !retryingUnconfirmed) return;
    if (retryingUnconfirmed
      && (verifiedRunIdRef.current === null || verifiedRunIdRef.current === '')) {
      return;
    }
    const token = stopAttemptRef.current + 1;
    stopAttemptRef.current = token;
    pendingStopRef.current = null;
    applyStopState('stopping');
    const runId = verifiedRunIdRef.current;
    if (runId !== null && runId !== '') cancelAttempt(token, runId);
    else if (runtime.thread.getState().isRunning) pendingStopRef.current = token;
    else applyStopState('unconfirmed');
  }, [runtime, applyStopState, cancelAttempt]);

  /**
   * A known replacement's Deny is a durable cancellation of the same run, not
   * an `approved:false` resume. The ordinary cancel reconciliation then either
   * restores the old branch (cancelled) or renders a terminal success.
   */
  const denyReplacement = useCallback((): void => {
    if (stopRequestStateRef.current === 'stopping') return;
    const runId = verifiedRunIdRef.current ?? pointers.getDurableRunId();
    if (runId === null || runId === '') return;
    const token = stopAttemptRef.current + 1;
    stopAttemptRef.current = token;
    applyStopState('stopping');
    cancelAttempt(token, runId);
  }, [applyStopState, cancelAttempt, pointers]);

  /** Live wire events: authoritative cancellation and other terminal observations. */
  const handleAgentEvent = useCallback((event: unknown): void => {
    rememberSubagentLinks(subagentLinksRef.current, [{ payload: event }]);
    // A live SUBAGENT_ERROR is the one authoritative source that may render as
    // the card's inline child error (the synthetic transport error never is).
    const publishedChildErrors = subagentErrors([{ payload: event }]);
    if (publishedChildErrors.size > 0) {
      setAuthoritativeChildErrors((current) => {
        const next = new Map(current);
        for (const [childRunId, message] of publishedChildErrors) next.set(childRunId, message);
        return next;
      });
    }
    const cancelledRunId = cancelledDurableRunIdOfEvent(event);
    if (cancelledRunId !== null) {
      const pending = refreshOrchestrator?.pendingReplacement ?? null;
      if (pending !== null && (pending.replacingRunId === cancelledRunId || pending.replacingRunId === null)) {
        cancelledReplacementSnapshotRef.current = { runId: cancelledRunId, snapshot: pending.snapshot };
      }
      terminalCancelledRunRef.current = cancelledRunId;
      // Let the official runtime subscriber apply RUN_FINISHED first. The
      // cleanup runs once in the following microtask and is idempotent.
      queueMicrotask(() => finishConfirmedCancellation(cancelledRunId));
      return;
    }
    if (isCancelledRunFinishedEvent(event)) return;
    const record = (typeof event === 'object' && event !== null ? event : {}) as {
      readonly type?: unknown;
      readonly outcome?: { readonly type?: unknown } | null;
    };
    if (record.type === EventType.RUN_STARTED) setRunTruth('live');
    if (record.type === EventType.RUN_FINISHED) {
      const outcome = record.outcome?.type;
      setRunTruth('live');
      if (outcome !== 'interrupt') {
        clearStopRequest();
        const durableRunId = pointers.getDurableRunId();
        if (
          durableRunId !== null
          && isSuccessfulRunOutcome(outcome)
        ) {
          committedSuccessRunIdsRef.current.add(durableRunId);
        }
        if (
          durableRunId !== null
          && pendingReplyDisplayRef.current !== null
          && refreshOrchestrator?.pendingReplacement === null
          && !reading.current
        ) {
          queueMicrotask(() => {
            void reconcileLivePendingSuccess(durableRunId);
          });
        }
      }
    } else if (record.type === EventType.RUN_ERROR) {
      // A wire RUN_ERROR is an authoritative terminal failure (the synthetic
      // RUN_ERROR the pinned runtime raises on a dropped stream never reaches
      // this adapter-level handler).
      setRunTruth('failed');
      clearStopRequest();
    }
  }, [
    clearStopRequest,
    finishConfirmedCancellation,
    refreshOrchestrator,
    reconcileLivePendingSuccess,
    pointers,
  ]);

  useEffect(() => {
    agent.setEventHandler(handleAgentEvent);
    return () => agent.setEventHandler(undefined);
  }, [agent, handleAgentEvent]);

  useEffect(() => pointers.subscribeTransition((state, previous) => {
    if (state.turnId !== previous.turnId) {
      verifiedRunIdRef.current = null;
      lostRaceSuccessRef.current = null;
    }
    if (state.durableRunId !== previous.durableRunId) {
      verifiedRunIdRef.current = state.durableRunId;
      refreshOrchestrator?.noteDurableRunId(state.durableRunId);
      if (state.durableRunId !== null) {
        const pending = pendingStopRef.current;
        if (pending !== null) {
          pendingStopRef.current = null;
          if (stopRequestStateRef.current === 'stopping') cancelAttempt(pending, state.durableRunId);
        }
      }
    }
  }), [pointers, refreshOrchestrator, cancelAttempt]);

  /**
   * Capture-phase Stop handler. Only the official thread composer's
   * `.aui-composer-cancel` button in genuine generating state is captured;
   * submission-only Cancel sending and Edit Composer Cancel keep the official
   * path (`preventDefault` is never called for them).
   */
  const onStopCaptureClick = useCallback((event: ReactMouseEvent<HTMLDivElement>): void => {
    if (stopControlForTarget(event.target) === null) return;
    if (!runtime.thread.getState().isRunning) return;
    event.preventDefault();
    event.stopPropagation();
    requestStop();
  }, [runtime, requestStop]);

  const onStopCaptureKeyDown = useCallback((event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (!isStopActivationKey(event.key)) return;
    if (stopControlForTarget(event.target) === null) return;
    if (!runtime.thread.getState().isRunning) return;
    event.preventDefault();
    event.stopPropagation();
    requestStop();
  }, [runtime, requestStop]);

  // Live parked `MESSAGES_SNAPSHOT` import: the pinned runtime turns an
  // uncached user ImagePart ref into an ordinary attachment with a
  // non-loadable `anywear-image:<imageId>` source (the pre-import cache rewrite
  // only sees URLs already in the memory-only cache). Reconcile the thread
  // store as soon as it changes — before React paints the imported message —
  // replacing that attachment with the same app-owned `anywear.user-image`
  // data part (`Image unavailable` + Retry) the cold/history paths use.
  useEffect(() => {
    let repairing = false;
    const repair = (): void => {
      if (repairing) return;
      const messages = runtime.thread.getState().messages;
      const unresolved = unresolvedUserImageIds(messages);
      if (unresolved.size === 0) return;
      repairing = true;
      try {
        runtime.thread.reset(withUnavailableUserImages(
          messages as unknown as readonly StylistThreadMessage[],
          unresolved,
        ));
      } finally {
        repairing = false;
      }
    };
    repair();
    return runtime.thread.subscribe(repair);
  }, [runtime]);

  const running = useThreadRunning(runtime);
  // Session layer only: report this conversation's run state to the shell (the
  // minimized pill's Working cue and the list refresh on terminal).
  const onRunningChangeRef = useRef(onRunningChange);
  useEffect(() => {
    onRunningChangeRef.current = onRunningChange;
  }, [onRunningChange]);
  useEffect(() => {
    if (variant !== 'session') return;
    onRunningChangeRef.current?.(running);
  }, [variant, running]);

  // Session layer only: restore this conversation's in-memory composer draft
  // after a selection switch, and remember every text change for the next
  // remount. Attachments stay with the mounted runtime; the text is the draft.
  const composerDraftApplied = useRef(false);
  useEffect(() => {
    if (variant !== 'session' || composerDraftApplied.current) return;
    composerDraftApplied.current = true;
    if (initialComposerText !== undefined && initialComposerText !== '') {
      runtime.thread.composer.setText(initialComposerText);
    }
  }, [variant, runtime, initialComposerText]);
  useEffect(() => {
    if (variant !== 'session' || onComposerTextChange === undefined) return undefined;
    return runtime.thread.composer.subscribe(() => {
      onComposerTextChange(runtime.thread.composer.getState().text);
    });
  }, [variant, runtime, onComposerTextChange]);

  const pending = useRuntimePendingInterrupts(runtime, epoch);
  const parked = pending.length > 0;
  const grantPending = pending.some((interrupt) => interrupt.reason === AUTHORIZATION_INTERRUPT_REASON);
  useEffect(() => {
    if (!parked || pendingReplyDisplayRef.current !== null) return;
    const messages = runtime.thread.getState().messages;
    let lastUser = -1;
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      if (messages[index].role === 'user') {
        lastUser = index;
        break;
      }
    }
    const committedAssistantIds = new Set(
      messages.filter((message, index) => index < lastUser && message.role === 'assistant').map((message) => message.id),
    );
    applyPendingReplyDisplay({
      identity: 'ordinary',
      status: grantPending ? 'awaiting_grant' : 'waiting_approval',
      committedAssistantIds,
    });
  }, [parked, grantPending, runtime, applyPendingReplyDisplay]);
  useEffect(() => {
    const current = pendingReplyDisplayRef.current;
    if (current === null || current.identity !== 'ordinary') return;
    const status = grantPending ? 'awaiting_grant' : parked ? 'waiting_approval' : running ? 'running' : current.status;
    if (status !== current.status) applyPendingReplyDisplay({ ...current, status });
  }, [grantPending, parked, running, applyPendingReplyDisplay]);
  const pendingRefresh = refreshPending || recoveryRunId !== null;
  const nextSendDisabled = running || parked || reconnecting || pendingRefresh
    || pendingReplyDisplay !== null || blocksSend(failure) || attachmentBlocked;

  /** Clears only the image-admission banners; other failure state is untouched. */
  const clearImageRefusal = useCallback((): void => {
    setFailure((current) => (
      current.kind === 'image_refused' || current.kind === 'image_service_unavailable'
        ? { kind: 'none' }
        : current
    ));
  }, []);
  // A person sending again (composer.send fires for the attempt) drops the
  // stale image-admission banner; a refused retry immediately sets it again
  // through `onError`.
  useEffect(
    () => runtime.thread.composer.unstable_on('send', clearImageRefusal),
    [runtime, clearImageRefusal],
  );

  // The official runtime takes `isSendDisabled` as an option on each render.
  // The computed value depends on runtime state read after that option is
  // consumed, so mirror it into the next render once it changes. This is
  // React's guarded "adjust state during render" pattern: the condition makes
  // it converge instead of looping.
  if (nextSendDisabled !== sendDisabledState) setSendDisabledState(nextSendDisabled);

  /**
   * Applies one authoritative current-run read into the live thread by message
   * id. Prior runs and the user's messages the read does not name stay; a
   * matching assistant/activity row is replaced in place.
   */
  const applyRead = useCallback(async (read: ColdRebuild): Promise<void> => {
    if (read.terminal && read.status === 'cancelled') {
      finishConfirmedCancellation(read.runId);
      return;
    }
    if (read.terminal && pendingReplyDisplayRef.current !== null) {
      // Terminal ownership belongs to the pending-slot reconciler. Whether it
      // promoted, rolled back, or retained pending on a failed canonical read,
      // this generic terminal import must not overwrite that outcome.
      await reconcileTerminalPending(read.runId, read);
      return;
    }
    // A terminal read for a previous run does not supersede a pre-ID
    // pendingStop captured for a new admission that is not yet verified.
    if (read.terminal && (pendingStopRef.current === null || read.runId === verifiedRunIdRef.current)) {
      clearStopRequest();
    }
    setRunTruth(runTruthOf(read.status));
    setAuthoritativeChildErrors(subagentErrors(read.events));
    agent.adoptCursor(read.lastSeq);
    rememberSubagentLinks(subagentLinksRef.current, read.events);
    if (!read.terminal) {
      const previous = runtime.thread.getState().messages;
      const statusUnknown = read.status === 'unknown';
      let presentationRead = read;
      if (statusUnknown && read.replacement.kind === 'unknown') {
        const cached = validatedPendingIdentityRef.current;
        if (cached !== null && cached.runId === read.runId) {
          // Preserve this same run's last validated nonterminal identity when
          // only the status JSON read failed; never infer ordinary from a
          // missing descriptor.
          presentationRead = { ...read, replacement: cached.descriptor };
        } else if (
          pendingReplyDisplayRef.current !== null
          && pendingReplyDisplayRef.current.identity !== 'unknown'
        ) {
          // A first/repeated partial read has no descriptor to rebuild from.
          // Keep the existing proven view unchanged and offer reconnect.
          setFailure({ kind: 'disconnected' });
          setRunTruth('reconnecting');
          setEpoch((value) => value + 1);
          return;
        }
      }
      const view = await buildPendingConversationView({
        historyEntries: canonicalHistoryRef.current,
        currentRunId: read.runId,
        read: presentationRead,
        prepareCurrent: (input) => withAuthoritativeInterrupts(input, {
          status: read.status,
          interrupts: read.interrupts,
          approvals: read.approvals,
        }),
        currentParentToolCallIds: subagentParentLinks(read.events),
        currentSubagentErrors: subagentErrors(read.events),
        showThinking: thinkingVisible,
        resolveImages,
      });
      if (view.identity.kind !== 'unknown') {
        validatedPendingIdentityRef.current = {
          runId: read.runId,
          descriptor: view.identity,
        };
      }
      if (statusUnknown) setFailure({ kind: 'disconnected' });
      if (read.messages.length === 0 && previous.length > 0 && view.identity.kind !== 'unknown') {
        let lastUser = -1;
        for (let index = previous.length - 1; index >= 0; index -= 1) {
          if (previous[index].role === 'user') {
            lastUser = index;
            break;
          }
        }
        applyPendingReplyDisplay({
          identity: view.identity.kind,
          status: read.status,
          committedAssistantIds: new Set(
            previous
              .filter((message, index) => index < lastUser && message.role === 'assistant')
              .map((message) => message.id),
          ),
        });
        setEpoch((value) => value + 1);
        return;
      }
      let projected = [...view.messages];
      const projectedCommittedAssistants = new Set(view.committedAssistantIds);
      if (view.identity.kind === 'ordinary') {
        if (canonicalHistoryRef.current.length === 0) {
          // A new live conversation has no conversation-wide history page yet.
          // Its already-committed runtime turns are still the visible canonical
          // prefix for this dropped-stream projection.
          let lastUserIndex = -1;
          for (let index = previous.length - 1; index >= 0; index -= 1) {
            if (previous[index].role === 'user') {
              lastUserIndex = index;
              break;
            }
          }
          const priorActive = previous.slice(0, Math.max(0, lastUserIndex));
          const projectedIds = new Set(projected.map((message) => message.id));
          const missingPrior = priorActive.filter((message) => !projectedIds.has(message.id));
          if (missingPrior.length > 0) {
            projected = [...missingPrior, ...projected];
            for (const message of missingPrior) {
              if (message.role === 'assistant' && typeof message.id === 'string') {
                projectedCommittedAssistants.add(message.id);
              }
            }
          }
        }
        // Text-only journal snapshots may omit the admitted user row. Keep the
        // live user occurrence from the one runtime instead of dropping it,
        // placing it after canonical prior turns and before the pending slot.
        const admittedUser = [...previous].reverse().find((message) => message.role === 'user');
        if (admittedUser !== undefined && !projected.some((message) => message.id === admittedUser.id)) {
          const committedAssistants = projectedCommittedAssistants;
          const pendingIndex = projected.findIndex((message) => (
            message.role === 'assistant'
            && typeof message.id === 'string'
            && !committedAssistants.has(message.id)
          ));
          projected = pendingIndex < 0
            ? [...projected, admittedUser]
            : [...projected.slice(0, pendingIndex), admittedUser, ...projected.slice(pendingIndex)];
        }
      }
      if (view.identity.kind === 'ordinary') replaceOrdinaryCanonicalThread(runtime, projected);
      else replaceCanonicalThread(runtime, projected);
      applyPendingReplyDisplay({
        identity: view.identity.kind,
        status: read.status,
        committedAssistantIds: projectedCommittedAssistants,
      });
      setEpoch((value) => value + 1);
      return;
    }
    const hydrated = await hydrateRead(read);
    const incoming = withUnavailableUserImages(
      localHistory(hydrated.read, thinkingVisible),
      hydrated.unavailable,
    );
    const existing = runtime.thread.getState().messages;
    // A cold rebuild of the current run replaces the live attempt under its
    // durable message identity; merging only by converted id would append the
    // same reply a second time after a dropped stream or a warm reconnect.
    runtime.thread.reset(adoptRebuiltRootReply(existing, incoming));
    setEpoch((value) => value + 1);
  }, [
    agent,
    runtime,
    thinkingVisible,
    hydrateRead,
    finishConfirmedCancellation,
    clearStopRequest,
    reconcileTerminalPending,
    applyPendingReplyDisplay,
    resolveImages,
  ]);

  /**
   * Re-reads the prior conversation history after a failed history read, only
   * when that read was the failure. A normal warm reattach never calls this:
   * it keeps the existing cursor and does not refetch history.
   */
  const retryPriorHistory = useCallback(async (durableRunId: string): Promise<void> => {
    if (!historyFailed.current) return;
    const threadId = pointers.getThreadId();
    if (threadId === null) {
      historyFailed.current = false;
      return;
    }
    const entries = await readThreadHistory(threadId);
    canonicalHistoryRef.current = entries;
    const prior = await buildPriorHistory(entries, durableRunId, thinkingVisible, resolveImages);
    historyFailed.current = false;
    if (prior.length === 0) return;
    runtime.thread.reset(mergeThreadMessages(runtime.thread.getState().messages, prior));
  }, [runtime, thinkingVisible, resolveImages, pointers, readThreadHistory]);

  /** Re-reads the authoritative state and resets/repaints the official history. */
  const resync = useCallback((): void => {
    const durableRunId = pointers.getDurableRunId();
    if (durableRunId === null) return;
    void agent.coldRebuild(durableRunId).then(
      async (read) => {
        if (pointers.getDurableRunId() !== durableRunId) return;
        if (!read.reachable) {
          setRunTruth('reconnecting');
          setFailure({ kind: 'disconnected' });
          return;
        }
        if (read.terminal && read.status === 'cancelled') {
          finishConfirmedCancellation(durableRunId);
          return;
        }
        try {
          await retryPriorHistory(durableRunId);
          await applyRead(read);
        } catch {
          setRunTruth('reconnecting');
          setFailure({ kind: 'disconnected' });
        }
      },
      () => {
        setRunTruth('reconnecting');
        setFailure({ kind: 'disconnected' });
      },
    );
  }, [agent, applyRead, retryPriorHistory, finishConfirmedCancellation, pointers]);
  useEffect(() => {
    resyncRef.current = resync;
  }, [resync]);

  const repaint = useCallback((durableRunId: string): void => {
    void agent.coldRebuild(durableRunId).then(
      async (read) => {
        if (pointers.getDurableRunId() !== durableRunId) return;
        if (!read.reachable) {
          setRunTruth('reconnecting');
          setFailure({ kind: 'disconnected' });
          return;
        }
        if (read.terminal && read.status === 'cancelled') {
          finishConfirmedCancellation(durableRunId);
          return;
        }
        const terminalPending = read.terminal && pendingReplyDisplayRef.current !== null;
        try {
          await retryPriorHistory(durableRunId);
          await applyRead(read);
        } catch {
          setRunTruth('reconnecting');
          setFailure({ kind: 'disconnected' });
          return;
        }
        if (terminalPending) {
          if (pendingReplyDisplayRef.current === null) clearResolvedPendingFailure();
        } else {
          setFailure({ kind: 'none' });
        }
      },
      () => {
        setRunTruth('reconnecting');
        setFailure({ kind: 'disconnected' });
      },
    );
  }, [agent, applyRead, retryPriorHistory, finishConfirmedCancellation, clearResolvedPendingFailure, pointers]);

  const reattach = useCallback((): void => {
    if (failure.kind !== 'conflict') {
      setFailure({ kind: 'none' });
      return;
    }
    agent.clearLatch();
    reattachedRunIdRef.current = failure.runId;
    pointers.setDurableRunId(failure.runId);
    repaint(failure.runId);
  }, [agent, failure, repaint, pointers]);

  /**
   * Settles a reopened active run from canonical state after its journal
   * replay reached a terminator. Success re-reads GET (which now returns the
   * activated replacement and omits the old tail); any other outcome discards
   * the isolated pending output and keeps canonical history.
   */
  const reconcileRecoveredRun = useCallback(async (durableRunId: string): Promise<void> => {
    const read = await agent.coldRebuild(durableRunId);
    if (!read.reachable) {
      setFailure({ kind: 'disconnected' });
      return;
    }
    if (read.terminal && read.status === 'cancelled') {
      finishConfirmedCancellation(durableRunId);
      return;
    }
    if (read.terminal && pendingReplyDisplayRef.current !== null) {
      await reconcileTerminalPending(durableRunId, read);
      return;
    }
    setRunTruth(runTruthOf(read.status));
    setAuthoritativeChildErrors(subagentErrors(read.events));
    if (read.terminal) clearStopRequest();
    const threadId = pointers.getThreadId();
    const entries = threadId === null ? [] : await readThreadHistory(threadId);
    canonicalHistoryRef.current = entries;
    const activeReply = entries.some(
      (entry) => entry.runId === durableRunId && entry.message.role === 'assistant',
    );
    if (read.terminal && (read.status === 'failed' || !activeReply)) {
      const prior = await buildPriorHistory(entries, durableRunId, thinkingVisible, resolveImages);
      agent.adoptCursor(read.lastSeq);
      if (pendingReplyDisplayRef.current?.identity === 'ordinary') {
        replaceOrdinaryCanonicalThread(runtime, prior);
      } else {
        replaceCanonicalThread(runtime, prior);
      }
      applyPendingReplyDisplay(null);
      setEpoch((value) => value + 1);
      setFailure({ kind: 'failed' });
      return;
    }
    const messages = await buildConversationHistory({
      historyEntries: entries,
      currentRunId: durableRunId,
      currentMessages: read.messages,
      prepareCurrent: (input) => withAuthoritativeInterrupts(input, {
        status: read.status,
        interrupts: read.interrupts,
        approvals: read.approvals,
      }),
      currentParentToolCallIds: subagentParentLinks(read.events),
      currentSubagentErrors: subagentErrors(read.events),
      showThinking: thinkingVisible,
      resolveImages,
    });
    agent.adoptCursor(read.lastSeq);
    if (pendingReplyDisplayRef.current?.identity === 'ordinary') {
      replaceOrdinaryCanonicalThread(runtime, messages);
    } else {
      replaceCanonicalThread(runtime, messages);
    }
    if (read.terminal) applyPendingReplyDisplay(null);
    setEpoch((value) => value + 1);
    if (read.terminal) setFailure({ kind: 'none' });
  }, [
    agent,
    runtime,
    thinkingVisible,
    resolveImages,
    finishConfirmedCancellation,
    clearStopRequest,
    reconcileTerminalPending,
    applyPendingReplyDisplay,
    pointers,
    readThreadHistory,
  ]);

  // Reopen mid-pending / mid-run: the persisted durableRunId's journal was
  // replayed into the pending view by history.load. Follow the active run via
  // the existing run-events read; no snapshot or target mapping was persisted.
  useEffect(() => {
    if (recoveryRunId === null) return;
    let cancelled = false;
    const recover = async (): Promise<void> => {
      try {
        const { events, terminated } = await agent.warmReattach(recoveryRunId);
        if (cancelled) return;
        const last = events[events.length - 1];
        if (terminated && last?.kind === EventType.RUN_ERROR) {
          const handled = await reconcileTerminalPending(recoveryRunId);
          if (cancelled) return;
          if (!handled) {
            // Canonical reconciliation failed and already kept the pending
            // slot with disconnected/Reconnect. Keep recovery ownership so
            // the next authoritative retry can finish the failed cleanup.
            return;
          }
          setFailure(failureFromRunErrorEvent(last.payload));
          setRecoveryRunId(null);
          return;
        }
        if (terminated && last !== undefined && isCancelledRunFinishedEvent(last.payload)) {
          finishConfirmedCancellation(recoveryRunId);
          return;
        }
        if (!terminated) {
          const state = await agent.readTerminalState(recoveryRunId, agent.appliedSeq);
          if (cancelled) return;
          if (!state.terminal) {
            if (state.status === 'waiting_approval' || state.status === 'awaiting_grant') {
              const read = await agent.coldRebuild(recoveryRunId);
              if (cancelled) return;
              if (!read.reachable) {
                setFailure({ kind: 'disconnected' });
                setRecoveryRunId(null);
                return;
              }
              if (read.terminal && read.status === 'cancelled') {
                finishConfirmedCancellation(recoveryRunId);
                return;
              }
              await applyRead(read);
              if (cancelled) return;
              setRecoveryRunId(null);
              return;
            }
            setFailure({ kind: 'disconnected' });
            setRecoveryRunId(null);
            return;
          }
          if (state.status === 'cancelled') {
            finishConfirmedCancellation(recoveryRunId);
            return;
          }
        }
        const handled = await reconcileTerminalPending(recoveryRunId);
        if (cancelled) return;
        if (!handled) {
          if (pendingReplyDisplayRef.current !== null) {
            // Canonical read/hydration failed; keep the pending retry owner
            // intact instead of clearing it with the unhandled fallback.
            return;
          }
          await reconcileRecoveredRun(recoveryRunId);
        }
        if (cancelled) return;
        setRecoveryRunId(null);
      } catch {
        if (cancelled) return;
        setRunTruth('reconnecting');
        setFailure({ kind: 'disconnected' });
        if (pendingReplyDisplayRef.current === null) setRecoveryRunId(null);
      }
    };
    void recover();
    return () => {
      cancelled = true;
    };
  }, [
    recoveryRunId,
    agent,
    applyRead,
    reconcileRecoveredRun,
    reconcileTerminalPending,
    finishConfirmedCancellation,
    clearStopRequest,
  ]);

  /** Fold the committed tail on a terminator or clean EOF. A park is re-read
   * authoritatively (whole journal + run status + pending approvals). */
  const warmReattach = useCallback(async (): Promise<void> => {
    if (reading.current) return;
    const lostSuccess = lostRaceSuccessRef.current;
    if (lostSuccess !== null) {
      // An already_terminal success whose canonical GET failed: the existing
      // Reconnect action retries only that read/import. Pending and committed
      // success stay intact; the normal warm replay is not involved.
      reading.current = true;
      setReconnecting(true);
      try {
        await finishLostRaceSuccess(lostSuccess.runId, lostSuccess.lastSeq);
      } finally {
        reading.current = false;
        setReconnecting(false);
      }
      return;
    }
    const durableRunId = pointers.getDurableRunId();
    if (durableRunId === null) {
      setFailure({ kind: 'none' });
      return;
    }
    reading.current = true;
    setReconnecting(true);
    const orchestrator = refreshOrchestrator;
    try {
      if (historyFailed.current) {
        try {
          await retryPriorHistory(durableRunId);
        } catch {
          setRunTruth('reconnecting');
          setFailure({ kind: 'disconnected' });
          return;
        }
      }
      if (orchestrator?.isPending === true) {
        const pendingReplacement = orchestrator.pendingReplacement;
        if (pendingReplacement !== null
          && pendingReplacement.replacingRunId === null
          && (durableRunId === null || durableRunId === pendingReplacement.snapshot.durableRunId)) {
          // The replacement admission ended before any RUN_STARTED named it.
          // Reconnect must not warm-reattach the snapshot's old durable run
          // and accept its canonical reply as this Refresh's success.
          orchestrator.failPending(failureRef.current);
          return;
        }
        // A pending whole-reply Refresh keeps its snapshot published. The
        // warm replay only waits for the replacing run's terminator; it never
        // paints the replacement's output into the visible branch. Canonical
        // GET decides success in finishAfterReconnect.
        const { events, terminated } = await agent.warmReattach(durableRunId);
        const last = events[events.length - 1];
        if (terminated && last?.kind === EventType.RUN_ERROR) {
          orchestrator.failPending(failureFromRunErrorEvent(last.payload));
          return;
        }
        if (terminated && last !== undefined && isCancelledRunFinishedEvent(last.payload)) {
          finishConfirmedCancellation(durableRunId);
          return;
        }
        let terminalStatusSucceeded = false;
        if (!terminated) {
          const state = await agent.readTerminalState(durableRunId, agent.appliedSeq);
          if (!state.terminal) {
            if (state.status === 'waiting_approval' || state.status === 'awaiting_grant') {
              const read = await agent.coldRebuild(durableRunId);
              if (!read.reachable) {
                setRunTruth('reconnecting');
                setFailure({ kind: 'disconnected' });
                return;
              }
              if (read.terminal && read.status === 'cancelled') {
                finishConfirmedCancellation(durableRunId);
                return;
              }
              await applyRead(read);
              return;
            }
            setRunTruth('reconnecting');
            setFailure({ kind: 'disconnected' });
            return;
          }
          if (state.status === 'failed') {
            orchestrator.failPending({ kind: 'failed' });
            return;
          }
          if (state.status === 'cancelled') {
            finishConfirmedCancellation(durableRunId);
            return;
          }
          terminalStatusSucceeded = state.status === 'succeeded'
            || state.status === 'succeeded_with_tool_errors';
        }
        const warmOutcome = last?.kind === EventType.RUN_FINISHED
          ? (last.payload as { readonly outcome?: { readonly type?: unknown } }).outcome?.type
          : undefined;
        if (terminalStatusSucceeded || isSuccessfulRunOutcome(warmOutcome)) {
          // warmReattach/readTerminalState prove terminal success without
          // dispatching the live handleAgentEvent callback. Mark it before
          // finishAfterReconnect so a thrown canonical read stays retryable
          // instead of rolling the old snapshot back as current truth.
          committedSuccessRunIdsRef.current.add(durableRunId);
        }
        clearStopRequest();
        await orchestrator.finishAfterReconnect();
        return;
      }
      const { messages } = runtime.thread.getState();
      const { events, terminated } = await agent.warmReattach(durableRunId);
      const last = events[events.length - 1];
      const current = runtime.thread.getState();
      if (current.isRunning || current.messages !== messages || pointers.getDurableRunId() !== durableRunId) return;
      const suffixChildErrors = subagentErrors(events);
      // A wire RUN_ERROR terminator is an authoritative terminal failure; any
      // other terminator (success, parked interrupt) resolves the truth back
      // to live (a parked gate still derives Waiting from its pending gate).
      // A suffix that carries an authoritative child error still needs the
      // whole-journal rebuild below: keep the truth non-live while that read is
      // in flight so the pre-rebuild view never reads Done.
      if (terminated) {
        if (last?.kind === EventType.RUN_ERROR) setRunTruth('failed');
        else if (suffixChildErrors.size > 0) setRunTruth('reconnecting');
        else setRunTruth('live');
      }
      let terminalFailure = false;
      let statusWaiting = false;
      let terminalStatusSucceeded = false;
      if (!terminated) {
        // The replay ended without a wire terminator. The run's events page
        // (JSON) may still authoritatively report terminal cancelled (for
        // example an expired/cancelled run whose terminator was never read).
        try {
          const state = await agent.readTerminalState(durableRunId, agent.appliedSeq);
          if (pointers.getDurableRunId() !== durableRunId) return;
          setRunTruth(runTruthOf(state.status));
          if (!state.terminal && state.status === 'unknown'
            && pendingReplyDisplayRef.current !== null) {
            setFailure({ kind: 'disconnected' });
            return;
          }
          terminalFailure = state.terminal && state.status === 'failed';
          statusWaiting = !state.terminal
            && (state.status === 'waiting_approval' || state.status === 'awaiting_grant');
          if (state.terminal && state.status === 'cancelled') {
            finishConfirmedCancellation(durableRunId);
            return;
          }
          if (state.terminal) {
            clearStopRequest();
            terminalStatusSucceeded = state.status === 'succeeded'
              || state.status === 'succeeded_with_tool_errors';
          }
        } catch {
          // An unavailable status read leaves the replay result authoritative.
          if (pendingReplyDisplayRef.current !== null) {
            setRunTruth('reconnecting');
            setFailure({ kind: 'disconnected' });
            return;
          }
        }
      }
      if (statusWaiting) {
        const read = await agent.coldRebuild(durableRunId);
        if (!read.reachable) {
          setRunTruth('reconnecting');
          setFailure({ kind: 'disconnected' });
          return;
        }
        if (read.terminal && read.status === 'cancelled') {
          finishConfirmedCancellation(durableRunId);
          return;
        }
        const terminalPending = read.terminal && pendingReplyDisplayRef.current !== null;
        await applyRead(read);
        if (terminalPending) {
          if (pendingReplyDisplayRef.current === null) clearResolvedPendingFailure();
        } else {
          setFailure(read.terminal && read.status === 'failed' ? { kind: 'failed' } : { kind: 'none' });
        }
        return;
      }
      if (terminated && last !== undefined && isCancelledRunFinishedEvent(last.payload)) {
        finishConfirmedCancellation(durableRunId);
        return;
      }
      if ((terminated || terminalStatusSucceeded || (terminalFailure && recoveryRunId !== null))
        && pendingReplyDisplayRef.current !== null && !isParkedPage(events)) {
        // A live/persisted terminal success can arrive with no unread wire
        // events left (the live success already advanced the cursor). The
        // terminal status read above is authoritative too: canonical import
        // must still run and decide whether the pending slot can be cleared.
        // A cold-recovery RUN_ERROR owns the same pending slot; Reconnect
        // retries its failed canonical cleanup when terminal status is failed.
        const resolved = await reconcileTerminalPending(durableRunId);
        if (resolved) {
          setRecoveryRunId(null);
          if (pendingReplyDisplayRef.current === null) clearResolvedPendingFailure();
        }
        return;
      }
      if (isParkedPage(events) || interruptsInJournal(events).length > 0 || hasImageJournalRows(events)) {
        const read = await agent.coldRebuild(durableRunId);
        if (!read.reachable) {
          setRunTruth('reconnecting');
          setFailure({ kind: 'disconnected' });
          return;
        }
        if (read.terminal && read.status === 'cancelled') {
          finishConfirmedCancellation(durableRunId);
          return;
        }
        const terminalPending = read.terminal && pendingReplyDisplayRef.current !== null;
        await applyRead(read);
        if (terminalPending) {
          if (pendingReplyDisplayRef.current === null) clearResolvedPendingFailure();
        } else {
          setFailure(read.terminal && read.status === 'failed' ? { kind: 'failed' } : { kind: 'none' });
        }
        return;
      }
      rememberSubagentLinks(subagentLinksRef.current, events);
      // A suffix that opens a NEW root step (its text/tool block did not start
      // before the drop) must reconcile into the durable root reply that is
      // already visible, never append a second sibling assistant reply. The
      // suffix alone lacks the run's earlier child attribution too, so re-read
      // the run's journal and adopt its one rebuilt reply under the existing
      // message identity (child rows nest via SUBAGENT_STARTED parent links).
      //
      // A suffix that carries an authoritative SUBAGENT_ERROR needs the same
      // whole-journal rebuild: the journal fold has no SUBAGENT_ERROR case and
      // `carryNestedTrace` would keep the previous complete child status, so
      // the warm path would end Done instead of Couldn’t finish.
      if (
        (continuation(messages, events, agent.liveTextMessageId) === undefined && opensRootStep(events))
        || suffixChildErrors.size > 0
      ) {
        if (currentRootReply(messages) !== undefined) {
          // The authoritative read has not answered yet: stay honestly
          // reconnecting (never Done from the pre-rebuild view).
          setRunTruth('reconnecting');
          const read = await agent.coldRebuild(durableRunId);
          if (!read.reachable) {
            setRunTruth('reconnecting');
            setFailure({ kind: 'disconnected' });
            return;
          }
          if (read.terminal && read.status === 'cancelled') {
            finishConfirmedCancellation(durableRunId);
            return;
          }
          rememberSubagentLinks(subagentLinksRef.current, read.events);
          setAuthoritativeChildErrors(subagentErrors(read.events));
          setRunTruth(runTruthOf(read.status));
          const hydrated = await hydrateRead(read);
          const rebuilt = withUnavailableUserImages(
            localHistory(hydrated.read, thinkingVisible),
            hydrated.unavailable,
          );
          runtime.thread.reset(adoptRebuiltRootReply(messages, rebuilt));
          agent.adoptCursor(read.lastSeq);
          setEpoch((value) => value + 1);
          if (terminated) clearStopRequest();
          setFailure(read.terminal && read.status === 'failed' ? { kind: 'failed' } : { kind: 'none' });
          return;
        }
      }
      const paintedSeq = paintSuffix(
        runtime, messages, events, thinkingVisible, agent.liveTextMessageId, subagentLinksRef.current,
      );
      if (paintedSeq !== undefined) agent.adoptCursor(paintedSeq);
      if (terminated) clearStopRequest();
      setFailure(terminalFailure || (terminated && last?.kind === EventType.RUN_ERROR)
        ? { kind: 'failed' }
        : { kind: 'none' });
    } catch {
      // Keep the disconnected banner and cursor for another press.
      setRunTruth('reconnecting');
      if (pendingReplyDisplayRef.current !== null) {
        setFailure({ kind: 'disconnected' });
      }
    } finally {
      reading.current = false;
      setReconnecting(false);
    }
  }, [
    agent,
    applyRead,
    retryPriorHistory,
    runtime,
    thinkingVisible,
    refreshOrchestrator,
    finishConfirmedCancellation,
    clearStopRequest,
    finishLostRaceSuccess,
    hydrateRead,
    reconcileTerminalPending,
    clearResolvedPendingFailure,
    recoveryRunId,
    pointers,
  ]);

  /** The credential park's Continue action: an empty-object authorization resume. */
  const continueAfterGrant = useCallback((): void => {
    const grants = runtime.unstable_getPendingInterrupts().filter(
      (interrupt) => interrupt.reason === AUTHORIZATION_INTERRUPT_REASON
        && !isInterruptExpired(openInterrupt(interrupt)),
    );
    if (grants.length === 0) {
      setFailure({ kind: 'none' });
      return;
    }
    void runtime.unstable_submitInterruptResponses(
      grants.map((grant) => ({ interruptId: grant.id, status: 'resolved' as const, payload: {} })),
    ).then(
      () => setFailure({ kind: 'none' }),
      (error: unknown) => {
        setFailure(failureFor(error));
        resyncRef.current();
      },
    );
  }, [runtime]);

  const composerStatus = useMemo<StylistComposerStatusValue>(() => ({
    capabilitiesLoaded,
    capabilities,
    issue,
    dismissIssue: () => setIssue(null),
    reportIssue: (message: string) => setIssue(message),
    onBlockingChange: setAttachmentBlocked,
  }), [capabilitiesLoaded, capabilities, issue]);

  const threadComponents = useMemo(() => ({
    ComposerExtra: StylistComposerStatus,
    AssistantMessage: StylistAssistantMessage,
    TaskGroup: StylistTaskGroup,
  }), []);
  // The #517 summoned layer renders the same official assistant-ui primitives
  // without the #528-excluded earlier-user Edit, arbitrary-reply Refresh/Reload,
  // view-original/rollback reveal and BranchPicker controls.
  const sessionThreadComponents = useMemo(() => ({
    ComposerExtra: StylistComposerStatus,
    AssistantMessage: SessionAssistantMessage,
    TaskGroup: StylistTaskGroup,
  }), []);

  const respondToChildGate = useCallback<ChildGateResponder>(
    (approvalId, response) => {
      if (response.approved === false && pendingReplyDisplayRef.current?.identity === 'replacement') {
        denyReplacement();
        return Promise.resolve();
      }
      return runtime.unstable_respondToToolApproval(approvalId, response);
    },
    [runtime, denyReplacement],
  );

  const replyRefreshControls = useMemo<ReplyRefreshControls>(() => ({
    beginVerifiedRefresh: (targetAssistantId, reload) => (
      refreshOrchestrator?.beginVerifiedRefresh(targetAssistantId, reload) ?? false
    ),
  }), [refreshOrchestrator]);

  const parkFailure: ChatFailure = parked
    ? (grantPending ? { kind: 'awaiting_grant' } : { kind: 'awaiting_approval' })
    : { kind: 'none' };
  const shown: ChatFailure = failure.kind === 'none' ? parkFailure : failure;

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <ReplyRefreshContext.Provider value={replyRefreshControls}>
        <ChatImageServiceContext.Provider value={imageService}>
          <StylistComposerStatusContext.Provider value={composerStatus}>
            <div
              data-slot="stylist-conversation"
              data-variant={variant}
              className="flex min-h-0 flex-1 flex-col gap-4"
            >
              {variant === 'delivered' ? <h1 className="sr-only">Stylist</h1> : null}
              <ChatErrorBanner
                failure={shown}
                onReattach={reattach}
                onRetry={() => { setFailure({ kind: 'none' }); }}
                onReconnect={() => { void warmReattach(); }}
                onContinueGrant={continueAfterGrant}
              />
              {running || (stopRequestState === 'unconfirmed' && !parked) ? (
                <StopRequestNotice state={stopRequestState} onRetryStop={requestStop} />
              ) : null}
              {pendingReplyDisplay?.identity === 'unknown' ? (
                <p
                  role="status"
                  data-slot="stylist-reply-identity-recovery"
                  className="text-muted-foreground px-2 text-sm"
                >
                  We couldn’t confirm whether this reply is a new reply or an update. The saved conversation is shown unchanged.
                </p>
              ) : null}
              <div
                data-slot="stylist-thread-frame"
                className="flex min-h-0 flex-1 flex-col overflow-hidden"
                onClickCapture={onStopCaptureClick}
                onKeyDownCapture={onStopCaptureKeyDown}
              >
                <StylistImageDataRenderer />
                <StylistRunTruthContext.Provider value={runTruth}>
                  <StylistChildErrorContext.Provider value={authoritativeChildErrors}>
                    <ChildGateApprovalContext.Provider value={respondToChildGate}>
                      <PendingReplacementDenyContext.Provider value={denyReplacement}>
                        <PendingReplyContext.Provider value={pendingReplyDisplay}>
                          {variant === 'session'
                            ? <SessionThread autoFocus={false} components={sessionThreadComponents} />
                            : <Thread autoFocus={false} components={threadComponents} />}
                        </PendingReplyContext.Provider>
                      </PendingReplacementDenyContext.Provider>
                    </ChildGateApprovalContext.Provider>
                  </StylistChildErrorContext.Provider>
                </StylistRunTruthContext.Provider>
              </div>
            </div>
          </StylistComposerStatusContext.Provider>
        </ChatImageServiceContext.Provider>
      </ReplyRefreshContext.Provider>
    </AssistantRuntimeProvider>
  );
}

/**
 * The delivered `/stylist` route entry. The #517 summoned layer mounts the same
 * conversation runtime from the app shell (`StylistLayer`) against the
 * per-subject v4 store instead.
 */
export default function StylistPage() {
  const pointers = useMemo(() => createLegacyChatPointerHost(), []);
  return <StylistConversation pointers={pointers} variant="delivered" />;
}
