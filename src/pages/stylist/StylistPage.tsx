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

import { SessionThread } from '../../components/stylist/SessionThread';
import { SessionAssistantMessage } from '../../components/stylist/SessionThread';
import ChatErrorBanner from '../../components/stylist/ChatErrorBanner';
import StopRequestNotice from '../../components/stylist/StopRequestNotice';
import StylistComposerStatus from '../../components/stylist/StylistComposerStatus';
import StylistImageDataRenderer from '../../components/stylist/StylistImageDataRenderer';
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
  type EditRequestInput,
  type ReplyRefreshControls,
} from '../../components/stylist/reply-refresh-context';
import EditConfirmDialog from '../../components/stylist/EditConfirmDialog';
import {
  ChatImageServiceContext,
  StylistComposerStatusContext,
  type StylistComposerStatusValue,
} from '../../components/stylist/chat-image-context';
import type { ColdRebuild, JournalEvent } from '../../lib/chat/agent-adapter';
import { interruptsInJournal } from '../../lib/chat/agent-adapter';
import {
  HistoryReadError,
  type ThreadHistoryEntry,
  type ThreadHistoryOperations,
  type ThreadHistoryPage,
} from '../../lib/chat/history';
import { ChatImageAttachmentAdapter } from '../../lib/chat/image-attachments';
import type { ChatCapabilities } from '../../lib/chat/image-service';
import { applyJournalEvent, isParkedPage, type JournalMessageState } from '../../lib/chat/journal-page';
import { AUTHORIZATION_INTERRUPT_REASON, isExpired as isInterruptExpired, openInterrupt } from '../../lib/chat/interrupts';
import { TOOL_APPROVAL_REASON, withAuthoritativeInterrupts } from '../../lib/chat/local-history';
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
import type { ChatPointerHost } from '../../lib/chat/chat-pointer-host';
import {
  ReplyRefreshOrchestrator,
  failureFromRunErrorEvent,
  visibleReplyAnchor,
  type PendingReplacement,
  type ReplacementReconciliation,
} from '../../lib/chat/reply-refresh';
import {
  createStylistAgent,
  createStylistImageService,
  createStylistVtoSelectionClient,
} from './stylistAgent';
import { tryOnSelectionEnabled } from '../../lib/chat/capabilities';
import { currentExplicitGateIds, type VtoSelectionRequest } from '../../lib/chat/vto-selection';
import {
  VtoSelectionContext,
  type VtoSelectionContextValue,
  type VtoSelectionFocusRequest,
  type VtoSelectionReviseOutcome,
} from '../../components/stylist/vto-selection-context';
import { CLIENT_VERSION } from '../../lib/client-version';
import { cn } from '../../lib/utils';
import {
  buildConversationHistory,
  buildPendingConversationView,
  currentRootReply,
  mergeThreadMessages,
  subagentErrors,
  subagentParentLinks,
  unresolvedUserImageIds,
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

/**
 * Replaces the whole official runtime repository with one linear chain.
 *
 * #528: the transcript is single-branch everywhere. There is no membership
 * computation, no alternate-root retention and no incremental suffix splice:
 * an empty reset followed by the canonical chain removes every off-path node
 * the pinned controller may have added from a run-scoped `MESSAGES_SNAPSHOT`.
 */
function replaceCanonicalThread(
  runtime: AgUiAssistantRuntime,
  messages: readonly ThreadMessageLike[],
): void {
  flushSync(() => {
    runtime.thread.reset([]);
    if (messages.length > 0) runtime.thread.reset(messages);
  });
}

function isContentRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * #528: the edited user turn keeps every authorized non-text part (image refs
 * with their metadata.anywear.imageId) of the canonical user occurrence that
 * was read from GET. Only the text changes; no image id is invented.
 */
function editedUserTurn(original: Message, text: string, id: string): Message {
  const content = (original as { readonly content?: unknown }).content;
  if (!Array.isArray(content)) return { id, role: 'user', content: text };
  const nonText = content.filter((part) => !(isContentRecord(part) && part.type === 'text'));
  if (nonText.length === 0) return { id, role: 'user', content: text };
  return {
    id,
    role: 'user',
    content: [{ type: 'text', text }, ...nonText],
  } as unknown as Message;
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
  /** Session only: the in-memory composer draft restored on remount. */
  readonly initialComposerText?: string;
  /** Session only: remembers the unsent text per conversation (memory-only). */
  readonly onComposerTextChange?: (text: string) => void;
  /** Session only: reports whether the displayed conversation has a live run. */
  readonly onRunningChange?: (running: boolean) => void;
  /** Session only: a conversation-scoped read returned 404 for the selected chat. */
  readonly onMissingThread?: () => void;
  /**
   * Test/session observer: the live official runtime (repository inspection)
   * and a trigger for a real revision-gate transition (stale-reload fencing).
   */
  readonly onRuntime?: (runtime: AgUiAssistantRuntime, armRevisionGate?: () => number) => void;
}

/**
 * The conversation runtime.
 *
 * One full-height column: the app error banner above the official summoned
 * layer's session `Thread` composition. There is no legacy route page; the
 * #517 summoned layer passes one thread's per-subject pointer entry.
 */
export function StylistConversation({
  pointers,
  initialComposerText,
  onComposerTextChange,
  onRunningChange,
  onMissingThread,
  onRuntime,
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
      vtoSelection: createStylistVtoSelectionClient(),
      hadConversation,
    };
  });
  const agent = bootstrap.agent;
  const imageService = bootstrap.imageService;
  const vtoSelectionClient = bootstrap.vtoSelection;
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
  // #528: server-advertised operation availability from the last history read,
  // and the canonical occurrence_id of each user message (the only Edit target).
  const [operations, setOperations] = useState<ThreadHistoryOperations | null>(null);
  const occurrenceIdsRef = useRef<Map<string, string>>(new Map());
  // The official Edit composer opens this app-owned destructive confirmation.
  const [editRequest, setEditRequest] = useState<{
    readonly messageId: string;
    readonly occurrenceId: string;
    readonly text: string;
  } | null>(null);
  const [editSubmitting, setEditSubmitting] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  // The staged Edit admission: its target and the run id that proved the server
  // accepted it. Once admitted the cut and any later failure are canonical.
  const pendingEditRef = useRef<{
    readonly targetUserId: string;
    readonly messageId: string;
    readonly runIdBefore: string | null;
  } | null>(null);
  const editAdmittedRunRef = useRef<string | null>(null);
  // Transient durable Stop request state (never persisted; not a ChatFailure).
  const [stopRequestState, setStopRequestState] = useState<StopRequestState>('idle');
  const [reconnecting, setReconnecting] = useState(false);
  const [epoch, setEpoch] = useState(0);
  const [sendDisabledState, setSendDisabledState] = useState(false);
  // #528: a canonical transition (a terminal settle, a cancellation, an Edit
  // admission) has moved the transcript revision, and the canonical history
  // read that adopts it has not returned yet. No new admission may start until
  // then: a send with the previous revision is refused and dropped by the
  // server (`409 revision_conflict`).
  const [revisionPending, setRevisionPending] = useState(false);
  const revisionGateRef = useRef(0);
  const revisionGateSeqRef = useRef(0);
  // A monotonic generation for the whole gate lifecycle. It changes on arm,
  // on release and on unmount, so a claim captured before an arm→release cycle
  // (including a no-gate read's literal-inactive claim) can never match again:
  // 0 alone is not an identity because it is also the inactive state.
  const revisionGateEpochRef = useRef(0);
  const [issue, setIssue] = useState<string | null>(null);
  const [capabilities, setCapabilities] = useState<ChatCapabilities | null>(null);
  const [capabilitiesLoaded, setCapabilitiesLoaded] = useState(false);
  const [attachmentBlocked, setAttachmentBlocked] = useState(false);
  // #529: the app-owned selection summary/picker state. Ephemeral only; the
  // authoritative gate always comes back from the journal/projection.
  const [vtoFocusRequest, setVtoFocusRequest] = useState<VtoSelectionFocusRequest | null>(null);
  const [vtoStatus, setVtoStatus] = useState('');
  const vtoStatusRef = useRef<HTMLDivElement | null>(null);
  const vtoFocusToken = useRef(0);
  const [attachmentAdapter] = useState(() => new ChatImageAttachmentAdapter({
    api: imageService,
    onIssue: (message) => setIssue(message),
  }));
  const reading = useRef(false);
  const resyncRef = useRef<() => void>(() => {});
  const applyReadRef = useRef<(read: ColdRebuild, gateToken: number, gateEpoch: number) => Promise<void>>(
    async () => undefined,
  );
  // Set from the orchestrator host once a Retry rollback restored the snapshot:
  // reconcile the restored view with the candidate run's authoritative status.
  const reconcileAfterRetryRollbackRef = useRef<(pending: PendingReplacement) => void>(
    () => undefined,
  );
  // #528: a 409 revision_conflict/edit_target_retired or 410 run_retired
  // invalidates the staged command, cursor and pointers; reload canonical.
  const staleHandlerRef = useRef<(failure: Extract<ChatFailure, { kind: 'stale' }>) => void>(() => {});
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
  // A live run-scoped MESSAGES_SNAPSHOT was imported by the pinned controller:
  // only then does a park need the canonical whole-chain rebuild (#528).
  const snapshotLiveRef = useRef(false);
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

  /**
   * #528: arms the revision gate synchronously when a canonical transition is
   * observed. The returned token names that transition: a canonical read that
   * started before it (or under an older gate) can never release it.
   */
  const armRevisionGate = useCallback((): number => {
    revisionGateSeqRef.current += 1;
    revisionGateRef.current = revisionGateSeqRef.current;
    revisionGateEpochRef.current += 1;
    setRevisionPending(true);
    return revisionGateRef.current;
  }, []);

  /**
   * Releases the gate the token names. Called only after the canonical history
   * read that adopts the current revision succeeded, or when its reconciliation
   * failed and the error/reconnect recovery owns the surface.
   */
  const releaseRevisionGate = useCallback((token: number): void => {
    if (token === 0 || revisionGateRef.current !== token) return;
    revisionGateRef.current = 0;
    revisionGateEpochRef.current += 1;
    setRevisionPending(false);
  }, []);

  // The gate is component-local state, so an unmount discards it; clearing the
  // ref also fences any late canonical read that resolves after the page is gone.
  useEffect(() => () => {
    revisionGateRef.current = 0;
    // Unmount invalidates every claim captured while inactive too.
    revisionGateEpochRef.current += 1;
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

  /**
   * One conversation-scoped history read. In the summoned layer a 404 names a
   * deleted/missing selected chat: the parent clears the pointer and row and
   * shows the explicit missing state instead of treating it as empty history.
   */
  const adoptHistoryPage = useCallback((page: ThreadHistoryPage): void => {
    canonicalHistoryRef.current = page.entries;
    const occurrences = new Map<string, string>();
    for (const entry of page.entries) {
      if (entry.message.role === 'user' && typeof entry.occurrenceId === 'string') {
        occurrences.set(entry.message.id, entry.occurrenceId);
      }
    }
    occurrenceIdsRef.current = occurrences;
    setOperations(page.operations);
  }, []);

  const readThreadHistory = useCallback(async (threadId: string): Promise<ThreadHistoryPage> => {
    // The token this read started under: only a read that began after the
    // newest gate was armed may release it once the adapter has adopted the
    // page's transcript_revision.
    const gateToken = revisionGateRef.current;
    try {
      const page = await agent.readThreadHistory(threadId);
      adoptHistoryPage(page);
      releaseRevisionGate(gateToken);
      return page;
    } catch (error) {
      // A failed adoption read must never leave the composer disabled forever:
      // the disconnected/Reconnect banner and the stale-reload path own retry.
      releaseRevisionGate(gateToken);
      if (error instanceof HistoryReadError && error.status === 404) {
        onMissingThreadRef.current?.();
      }
      throw error;
    }
  }, [agent, adoptHistoryPage, releaseRevisionGate]);

  /**
   * The canonical history read for a rebuild that owns `gateToken` through its
   * whole commit. Unlike `readThreadHistory`, this neither adopts the page
   * (operations / occurrence ids / canonical entries) nor releases the gate:
   * the caller re-checks the token after every await and calls
   * `adoptHistoryPage` only in its final synchronous commit. A token
   * superseded while the GET was in flight returns null without touching the
   * newer state.
   */
  const readThreadHistoryOwned = useCallback(async (
    threadId: string,
    gateToken: number,
    gateEpoch: number,
  ): Promise<ThreadHistoryPage | null> => {
    try {
      const page = await agent.readThreadHistory(threadId, { adopt: false });
      return revisionGateRef.current === gateToken && revisionGateEpochRef.current === gateEpoch
        ? page
        : null;
    } catch (error) {
      if (revisionGateRef.current === gateToken
        && revisionGateEpochRef.current === gateEpoch
        && error instanceof HistoryReadError && error.status === 404) {
        onMissingThreadRef.current?.();
      }
      throw error;
    }
  }, [agent]);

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
      if (read !== null && read.stale !== undefined) {
        // #528: a reopened run the server retired (`410 run_retired` / stale
        // revision) is never resumed. Drop the persisted pointer and let the
        // stale handler reload the canonical transcript.
        const stale = read.stale;
        queueMicrotask(() => staleHandlerRef.current({ kind: 'stale', ...stale }));
        return { messages: [] };
      }
      let historyEntries: readonly ThreadHistoryEntry[] = [];
      let failed = false;
      if (threadId !== null) {
        try {
          const page = await readThreadHistory(threadId);
          historyEntries = page.entries;
        } catch {
          failed = true;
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
      try {
        if (nonterminal) {
          const view = await buildPendingConversationView({
            historyEntries,
            currentRunId: durableRunId,
            read: reachable,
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
  }), [agent, resolveImages, thinkingVisible, setRecoveryRunId, applyPendingReplyDisplay, readThreadHistory, pointers]);

  const imageInputAvailable = capabilities?.imageInput.available === true;
  const vtoSelectionAvailable = capabilitiesLoaded
    && tryOnSelectionEnabled(capabilities?.tryOnSelection, CLIENT_VERSION);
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
        if (next.kind === 'stale') {
          staleHandlerRef.current(next);
          return;
        }
        if (pendingEditRef.current !== null && editAdmittedRunRef.current === null) {
          // The Edit was refused (or its admission response was lost) before
          // RUN_STARTED: nothing was cut locally, keep the Edit draft and show
          // the refusal over it. A dropped response re-reads canonical state.
          agent.clearRunCommand();
          pendingEditRef.current = null;
          setEditSubmitting(false);
          setFailure(next);
          setEditError(next.kind === 'invalid'
            ? 'The message could not be replaced.'
            : next.kind === 'conflict'
              ? 'Another reply is already running. Wait for it to finish, then edit again.'
              : next.kind === 'disconnected'
                ? 'The connection dropped while replacing the message. Reloading the latest messages…'
                : 'The message could not be replaced. Try again.');
          // #528: a committed Edit whose admission acknowledgement was lost
          // never reached RUN_STARTED, so the admission-time Edit arm did not
          // fire. The server may already have cut the suffix and moved the
          // revision: block new admissions until the canonical read started
          // below adopts it. A definitive validation refusal is ungated.
          if (next.kind === 'disconnected' || next.kind === 'failed') {
            armRevisionGate();
            resyncRef.current();
          }
          return;
        }
        // A terminal failed reply (a wire RUN_ERROR, or a spent stream the
        // runtime reports as failed) still moved the canonical revision at
        // admission. Hold new admissions until the resync canonical read
        // adopts it. A failed Retry candidate changed nothing canonical and
        // rolls back without a canonical read.
        if (next.kind === 'failed' && refreshOrchestrator?.pendingReplacement === null) {
          armRevisionGate();
        }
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

  // Test/session observer: expose the live official runtime once mounted.
  useEffect(() => {
    onRuntime?.(runtime, armRevisionGate);
  }, [runtime, onRuntime, armRevisionGate]);

  /**
   * The canonical success check for a pending newest-leaf Retry (#528).
   *
   * Re-reads the whole conversation history. When canonical GET shows the
   * candidate run's committed assistant rows the whole repository is rebuilt
   * from that projection; otherwise the still-canonical old reply is rebuilt
   * from GET too. Nothing is restored from a local branch snapshot.
   */
  const reconcileActivated = useCallback(async (
    pending: PendingReplacement,
  ): Promise<ReplacementReconciliation> => {
    const threadId = pointers.getThreadId();
    const runId = pending.replacingRunId;
    const gateToken = revisionGateRef.current;
    const gateEpoch = revisionGateEpochRef.current;
    if (threadId === null || runId === null) {
      releaseRevisionGate(gateToken);
      return { kind: 'not-activated', failure: { kind: 'failed' } };
    }
    let page: ThreadHistoryPage | null;
    try {
      page = await readThreadHistoryOwned(threadId, gateToken, gateEpoch);
    } catch (error) {
      releaseRevisionGate(gateToken);
      throw error;
    }
    if (page === null) return { kind: 'not-activated', failure: { kind: 'disconnected' } };
    const entries = page.entries;
    const activeReply = entries.some(
      (entry) => entry.runId === runId && entry.message.role === 'assistant',
    );
    let journal: readonly unknown[] = [];
    let read: ColdRebuild | null = null;
    if (activeReply) {
      try {
        const rebuilt = await agent.coldRebuild(runId);
        if (rebuilt.reachable) {
          read = rebuilt;
          journal = rebuilt.messages;
        }
      } catch {
        // The canonical projection alone is a complete committed transcript.
      }
      if (revisionGateRef.current !== gateToken || revisionGateEpochRef.current !== gateEpoch) {
        return { kind: 'not-activated', failure: { kind: 'disconnected' } };
      }
    }
    // #509: the activated retry rebuild carries the journal's child-run
    // attribution and authoritative child errors, exactly like the terminal
    // reconciliation paths. Passing empty maps would drop the delegated task
    // card nesting and every "Couldn't finish" inline error on the swap.
    const parentLinks = subagentParentLinks(read?.events ?? []);
    const childErrors = subagentErrors(read?.events ?? []);
    const messages = await buildConversationHistory({
      historyEntries: entries,
      currentRunId: runId,
      currentMessages: activeReply ? journal : [],
      currentParentToolCallIds: parentLinks,
      currentSubagentErrors: childErrors,
      showThinking: thinkingVisible,
      resolveImages,
    });
    if (revisionGateRef.current !== gateToken || revisionGateEpochRef.current !== gateEpoch) {
      return { kind: 'not-activated', failure: { kind: 'disconnected' } };
    }
    agent.adoptHistoryState(page);
    adoptHistoryPage(page);
    replaceCanonicalThread(runtime, messages);
    setAuthoritativeChildErrors(childErrors);
    if (read !== null) {
      agent.adoptCursor(read.lastSeq);
      rememberSubagentLinks(subagentLinksRef.current, read.events);
    }
    applyPendingReplyDisplay(null);
    setRunTruth('live');
    setEpoch((value) => value + 1);
    releaseRevisionGate(gateToken);
    if (!activeReply) return { kind: 'not-activated', failure: { kind: 'failed' } };
    return { kind: 'activated' };
  }, [
    thinkingVisible,
    resolveImages,
    runtime,
    applyPendingReplyDisplay,
    pointers,
    readThreadHistoryOwned,
    adoptHistoryPage,
    agent,
    releaseRevisionGate,
  ]);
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
      importRepository: (repository) => {
        // #528: rollback is a whole linear chain, never a branch import.
        replaceCanonicalThread(runtime, repository.messages.map(({ message }) => message));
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
          const visible = runtime.thread.getState().messages;
          const latestAssistantId = [...visible].reverse().find((message) => message.role === 'assistant')?.id;
          applyPendingReplyDisplay({
            identity: 'replacement',
            status: 'running',
            committedAssistantIds: new Set(
              visible
                .filter((message) => message.role === 'assistant' && message.id !== latestAssistantId)
                .map((message) => message.id),
            ),
          });
        } else {
          // The pending Retry owned this display whatever identity the latest
          // canonical read gave it: a park rebuild makes the candidate
          // ordinary, and every rollback (failed/cancelled/not-activated) must
          // release the display so the restored old chain is interactive again.
          applyPendingReplyDisplay(null);
          lostRaceSuccessRef.current = null;
          agent.clearRunCommand();
        }
      },
      onRolledBack: (pending) => {
        reconcileAfterRetryRollbackRef.current(pending);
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
   * Rebuilds the whole conversation from the current canonical history page.
   * Used after a confirmed cancellation/reservation loss: the server projection
   * is the only membership authority (#528), never a local trim.
   *
   * The reload owns `gateToken` through the whole rebuild: it stays armed while
   * the history page is read, while images hydrate, and until the synchronous
   * thread replacement has committed. A superseded token (a newer transition,
   * or unmount clearing the ref to 0) aborts every post-await step without
   * adopting the stale page; the gate is released only after that commit or on
   * the error paths so a failure cannot wedge the composer.
   */
  const reloadCanonicalNow = useCallback(async (): Promise<void> => {
    const gateToken = revisionGateRef.current;
    const gateEpoch = revisionGateEpochRef.current;
    const threadId = pointers.getThreadId();
    try {
      if (threadId === null) {
        replaceCanonicalThread(runtime, []);
        return;
      }
      let page: ThreadHistoryPage | null;
      try {
        page = await readThreadHistoryOwned(threadId, gateToken, gateEpoch);
      } catch {
        return;
      }
      if (page === null) return;
      if (revisionGateRef.current !== gateToken || revisionGateEpochRef.current !== gateEpoch) return;
      const messages = await buildConversationHistory({
        historyEntries: page.entries,
        currentRunId: null,
        currentMessages: [],
        showThinking: thinkingVisible,
        resolveImages,
      });
      if (revisionGateRef.current !== gateToken || revisionGateEpochRef.current !== gateEpoch) return;
      agent.adoptHistoryState(page);
      adoptHistoryPage(page);
      replaceCanonicalThread(runtime, messages);
      applyPendingReplyDisplay(null);
      setEpoch((value) => value + 1);
    } catch {
      // Keep the last canonical view; the disconnected banner owns recovery.
    } finally {
      // Only the gate this reload owns: a superseded or unmounted token belongs
      // to someone else (or was cleared to 0), so this is then a no-op.
      releaseRevisionGate(gateToken);
    }
  }, [
    agent,
    pointers,
    runtime,
    thinkingVisible,
    resolveImages,
    readThreadHistoryOwned,
    adoptHistoryPage,
    applyPendingReplyDisplay,
    releaseRevisionGate,
  ]);

  /**
   * The one confirmed-cancellation cleanup. It runs at most once per run.
   * #528: the whole thread is rebuilt from canonical history; a Retry
   * candidate's in-memory snapshot is dropped, never restored over an Edit cut.
   */
  const finishConfirmedCancellation = useCallback((runId: string): void => {
    // The server has authoritatively ended the run, so any interrupt the
    // pinned AG-UI client latched from a replayed parked stream must no longer
    // demand a resume on the next send. Live pending gates stay untouched.
    agent.clearPendingInterrupts();
    if (handledCancelledRunRef.current === runId) return;
    handledCancelledRunRef.current = runId;
    // A confirmed cancellation is terminal: block new admissions until the
    // canonical reload below has adopted the current transcript revision.
    armRevisionGate();
    terminalCancelledRunRef.current = null;
    clearStopRequest();
    const composerBefore = runtime.thread.composer.getState();
    try {
      runtime.thread.composer.cancel();
    } catch {
      // The runtime may already have unwound (for example a terminal event).
    }
    if (refreshOrchestrator?.pendingReplacement !== null) {
      refreshOrchestrator?.discardPending();
    }
    applyPendingReplyDisplay(null);
    pointers.resetConversation();
    verifiedRunIdRef.current = null;
    setRunTruth('live');
    setFailure({ kind: 'none' });
    setRecoveryRunId(null);
    setEpoch((value) => value + 1);
    const restoreComposer = (): void => {
      if (runtime.thread.composer.getState().text !== composerBefore.text) {
        runtime.thread.composer.setText(composerBefore.text);
      }
    };
    void reloadCanonicalNow().finally(restoreComposer);
  }, [
    agent,
    runtime,
    refreshOrchestrator,
    clearStopRequest,
    setFailure,
    setRecoveryRunId,
    setEpoch,
    applyPendingReplyDisplay,
    pointers,
    reloadCanonicalNow,
    armRevisionGate,
  ]);

  /**
   * Reconciles a restored Retry snapshot with the candidate run's authoritative
   * terminal state.
   *
   * A rollback restores the pre-Retry branch, but the last canonical history
   * read was the parked page: its `operations` were blocked (send/edit/retry
   * false) and the rollback failure may be the pinned AG-UI validator
   * rejecting a replayed duplicate RUN_FINISHED for a server-side
   * `cancelled / retry_denied` run. Read the candidate status:
   *   * terminal cancelled → the normal confirmed-cancellation cleanup clears
   *     the synthetic failure and reloads canonical history;
   *   * otherwise (a genuine failure or unknown state) → keep that failure's
   *     banner but reload canonical history so Send/Edit/Retry adopt the
   *     current operations.
   * A rollback that carries `{kind:'disconnected'}` (the settle catch after a
   * thrown canonical read) also arrives here: its banner and Reconnect stay,
   * while the canonical operations are still adopted. A disconnected `onError`
   * never rolls back, so that path keeps its pending Retry and Reconnect.
   *
   * The rollback has already cleared the pending display and armed no gate, so
   * this owns a fresh revision gate from the synchronous rollback call stack
   * until its canonical read adopts the page. A superseded gate (newer
   * transition or unmount) fences any stale completion.
   */
  const reconcileAfterRetryRollback = useCallback(async (
    pending: PendingReplacement,
  ): Promise<void> => {
    // Every rollback ends the replacement's pending gate, including the
    // validator failure after a replayed interrupt and the genuine
    // model_error path. Drop the AG-UI client's latched pending interrupts
    // before any await so the next admission is not rejected synchronously.
    agent.clearPendingInterrupts();
    const runId = pending.replacingRunId;
    if (runId === null) return;
    // Before the first await: block every new admission while this
    // reconciliation is outstanding (a failed banner alone does not).
    const gateToken = armRevisionGate();
    const gateEpoch = revisionGateEpochRef.current;
    try {
      let cancelled = false;
      try {
        const state = await agent.readTerminalState(runId, 0);
        if (revisionGateRef.current !== gateToken || revisionGateEpochRef.current !== gateEpoch) return;
        cancelled = state.terminal && state.status === 'cancelled';
      } catch {
        // The status read failed; the canonical history read below can still
        // adopt fresh operations without clearing the rollback failure.
        if (revisionGateRef.current !== gateToken || revisionGateEpochRef.current !== gateEpoch) return;
      }
      if (cancelled) {
        finishConfirmedCancellation(runId);
        return;
      }
      if (revisionGateRef.current !== gateToken || revisionGateEpochRef.current !== gateEpoch) return;
      await reloadCanonicalNow();
    } finally {
      // A no-op once finishConfirmedCancellation or the canonical read armed
      // and released a newer token; otherwise releases the original gate on an
      // early return (including the idempotent confirmed-cancellation guard).
      releaseRevisionGate(gateToken);
    }
  }, [
    agent,
    armRevisionGate,
    finishConfirmedCancellation,
    releaseRevisionGate,
    reloadCanonicalNow,
  ]);

  useEffect(() => {
    reconcileAfterRetryRollbackRef.current = (pending) => {
      void reconcileAfterRetryRollback(pending);
    };
  }, [reconcileAfterRetryRollback]);

  /**
   * `already_terminal` success: the cancel lost the race. Clear Stop state,
   * re-read canonical history and rebuild the whole chain from it. The pending
   * Retry snapshot survives only until that canonical read succeeds.
   */
  const finishLostRaceSuccess = useCallback(async (runId: string, lastSeq?: number): Promise<void> => {
    clearStopRequest();
    lostRaceSuccessRef.current = { runId, lastSeq };
    // The cancel lost to a committed terminal success: the next admission must
    // wait for the canonical read below to adopt the post-terminal revision.
    const gateToken = armRevisionGate();
    const gateEpoch = revisionGateEpochRef.current;
    try {
      const threadId = pointers.getThreadId();
      if (threadId === null) throw new Error('No thread to reconcile');
      const page = await readThreadHistoryOwned(threadId, gateToken, gateEpoch);
      if (page === null) return;
      if (refreshOrchestrator?.pendingReplacement !== null) {
        refreshOrchestrator?.handleCancel();
      }
      let journal: readonly unknown[] = [];
      let read: ColdRebuild | null = null;
      try {
        const rebuilt = await agent.coldRebuild(runId);
        if (rebuilt.reachable) {
          read = rebuilt;
          journal = rebuilt.messages;
        }
      } catch {
        // canonical history carries the committed rows
      }
      if (revisionGateRef.current !== gateToken || revisionGateEpochRef.current !== gateEpoch) return;
      const parentLinks = subagentParentLinks(read?.events ?? []);
      const childErrors = subagentErrors(read?.events ?? []);
      const messages = await buildConversationHistory({
        historyEntries: page.entries,
        currentRunId: runId,
        currentMessages: journal,
        currentParentToolCallIds: parentLinks,
        currentSubagentErrors: childErrors,
        showThinking: thinkingVisible,
        resolveImages,
      });
      if (revisionGateRef.current !== gateToken || revisionGateEpochRef.current !== gateEpoch) return;
      agent.adoptHistoryState(page);
      adoptHistoryPage(page);
      replaceCanonicalThread(runtime, messages);
      setAuthoritativeChildErrors(childErrors);
      if (read !== null) {
        rememberSubagentLinks(subagentLinksRef.current, read.events);
      }
      applyPendingReplyDisplay(null);
      setRunTruth('live');
      setEpoch((value) => value + 1);
      setFailure({ kind: 'none' });
      pointers.setDurableRunId(runId);
      verifiedRunIdRef.current = runId;
      if (lastSeq !== undefined) agent.adoptCursor(lastSeq);
      lostRaceSuccessRef.current = null;
      // The owning token is released only after this synchronous commit.
      releaseRevisionGate(gateToken);
    } catch {
      releaseRevisionGate(gateToken);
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
    readThreadHistoryOwned,
    adoptHistoryPage,
    setAuthoritativeChildErrors,
    armRevisionGate,
    releaseRevisionGate,
  ]);

  /** `already_terminal` failed: the normal existing failed path. */
  const finishAlreadyTerminalFailed = useCallback((): void => {
    clearStopRequest();
    if (refreshOrchestrator?.pendingReplacement !== null) {
      refreshOrchestrator?.handleRunError({ kind: 'failed' });
      return;
    }
    armRevisionGate();
    setFailure({ kind: 'failed' });
    resyncRef.current();
  }, [refreshOrchestrator, clearStopRequest, setFailure, armRevisionGate]);

  /**
   * Terminal reconciliation for the one-slot pending presentation (#528).
   * After any terminal state the canonical GET is read in full and the whole
   * thread repository is rebuilt from it: a committed visible answer is shown
   * once from canonical history, and a nonactivation keeps the canonical old
   * reply with no ghost pending assistant.
   */
  const reconcileTerminalPending = useCallback(async (
    runId: string,
    gateToken: number,
    gateEpoch: number,
    supplied?: ColdRebuild,
  ): Promise<boolean> => {
    const display = pendingReplyDisplayRef.current;
    if (display === null) return false;
    // The caller captured the owning token before its first await (0 when it
    // armed no gate of its own). Never capture the then-current token here.
    if (revisionGateRef.current !== gateToken || revisionGateEpochRef.current !== gateEpoch) return false;
    let read: ColdRebuild;
    try {
      read = supplied ?? await agent.coldRebuild(runId);
    } catch {
      if (revisionGateRef.current === gateToken && revisionGateEpochRef.current === gateEpoch) {
        releaseRevisionGate(gateToken);
        setRunTruth('reconnecting');
        setFailure({ kind: 'disconnected' });
      }
      return false;
    }
    if (revisionGateRef.current !== gateToken || revisionGateEpochRef.current !== gateEpoch) return false;
    if (!read.reachable) {
      releaseRevisionGate(gateToken);
      setRunTruth('reconnecting');
      setFailure({ kind: 'disconnected' });
      return false;
    }
    if (read.terminal && read.status === 'cancelled') {
      finishConfirmedCancellation(runId);
      return true;
    }
    if (!read.terminal) {
      releaseRevisionGate(gateToken);
      setRunTruth('reconnecting');
      setFailure({ kind: 'disconnected' });
      return false;
    }
    const threadId = pointers.getThreadId();
    if (threadId === null) {
      releaseRevisionGate(gateToken);
      setRunTruth('reconnecting');
      setFailure({ kind: 'disconnected' });
      return false;
    }
    let page: ThreadHistoryPage | null;
    try {
      page = await readThreadHistoryOwned(threadId, gateToken, gateEpoch);
    } catch {
      if (revisionGateRef.current === gateToken && revisionGateEpochRef.current === gateEpoch) {
        releaseRevisionGate(gateToken);
        setRunTruth('reconnecting');
        setFailure({ kind: 'disconnected' });
      }
      return false;
    }
    if (page === null) return false;
    try {
      const entries = page.entries;
      const activeReply = entries.some(
        (entry) => entry.runId === runId && entry.message.role === 'assistant',
      );
      const success = read.status === 'succeeded' || read.status === 'succeeded_with_tool_errors';
      const showJournal = success && activeReply;
      setAuthoritativeChildErrors(subagentErrors(read.events));
      const messages = await buildConversationHistory({
        historyEntries: entries,
        currentRunId: runId,
        currentMessages: showJournal ? read.messages : [],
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
      if (revisionGateRef.current !== gateToken || revisionGateEpochRef.current !== gateEpoch) return false;
      agent.adoptHistoryState(page);
      adoptHistoryPage(page);
      agent.adoptCursor(read.lastSeq);
      replaceCanonicalThread(runtime, messages);
      applyPendingReplyDisplay(null);
      setRecoveryRunId(null);
      setRunTruth(showJournal ? 'live' : runTruthOf(read.status));
      // A transport banner raised by the caller (for example the lost ACK of
      // a resume) stays until the person reconnects; a canonical success here
      // does not clear it silently.
      if (!showJournal) {
        setFailure(read.status === 'failed' || (success && !activeReply) ? { kind: 'failed' } : { kind: 'none' });
      }
      setEpoch((value) => value + 1);
      releaseRevisionGate(gateToken);
      return true;
    } catch {
      if (revisionGateRef.current === gateToken && revisionGateEpochRef.current === gateEpoch) {
        releaseRevisionGate(gateToken);
        setRunTruth('reconnecting');
        setFailure({ kind: 'disconnected' });
      }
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
    readThreadHistoryOwned,
    adoptHistoryPage,
    releaseRevisionGate,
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
      terminalCancelledRunRef.current = cancelledRunId;
      // A cancellation is terminal. The idempotent cleanup below owns the
      // canonical reload; only its first observation arms the gate.
      if (handledCancelledRunRef.current !== cancelledRunId) armRevisionGate();
      // Let the official runtime subscriber apply RUN_FINISHED first. The
      // cleanup runs once in the following microtask and is idempotent.
      queueMicrotask(() => finishConfirmedCancellation(cancelledRunId));
      return;
    }
    if (isCancelledRunFinishedEvent(event)) return;
    const record = (typeof event === 'object' && event !== null ? event : {}) as {
      readonly type?: unknown;
      readonly outcome?: { readonly type?: unknown } | null;
      readonly code?: unknown;
    };
    if (record.type === EventType.RUN_STARTED) {
      snapshotLiveRef.current = false;
      setRunTruth('live');
    }
    if (record.type === EventType.MESSAGES_SNAPSHOT) snapshotLiveRef.current = true;
    if (record.type === EventType.RUN_FINISHED) {
      const outcome = record.outcome?.type;
      setRunTruth('live');
      const durableRunId = pointers.getDurableRunId();
      // Block every new admission until the canonical read that follows this
      // terminal (the settle below, a Retry settle, or a cancellation reload)
      // has adopted the transcript revision this terminal committed.
      if (durableRunId !== null) armRevisionGate();
      const settleFromCanonical = (runId: string): void => {
        const gateToken = revisionGateRef.current;
        const gateEpoch = revisionGateEpochRef.current;
        // A macrotask lets the pinned runtime finish its own subscriber pass
        // (and any synchronous UI action) before the canonical whole-chain
        // rebuild replaces the repository.
        window.setTimeout(() => {
          void (async () => {
            try {
              const read = await agent.coldRebuild(runId);
              if (pointers.getDurableRunId() !== runId) {
                releaseRevisionGate(gateToken);
                return;
              }
              await applyReadRef.current(read, gateToken, gateEpoch);
            } catch {
              releaseRevisionGate(gateToken);
              // The disconnected banner and Reconnect own a failed rebuild.
            }
          })();
        }, 0);
      };
      if (outcome === 'interrupt') {
        // #528: a park's run-scoped MESSAGES_SNAPSHOT was imported by the
        // pinned controller, replacing the repository with only the pending
        // reply. Rebuild the committed repository from canonical history plus
        // the one pending region so no root sibling survives. This covers a
        // pending Retry candidate too: its snapshot drops the old replies, so
        // the rebuild restores them beside the candidate gate (an ordinary
        // pending region, so Deny resumes the gate with approved:false).
        if (snapshotLiveRef.current && durableRunId !== null && !reading.current) {
          settleFromCanonical(durableRunId);
        }
        snapshotLiveRef.current = false;
        return;
      }
      if (outcome !== 'interrupt') {
        clearStopRequest();
        if (
          durableRunId !== null
          && isSuccessfulRunOutcome(outcome)
        ) {
          committedSuccessRunIdsRef.current.add(durableRunId);
        }
        if (
          durableRunId !== null
          && refreshOrchestrator?.pendingReplacement === null
          && !reading.current
        ) {
          // Every settled turn is canonicalised: the whole repository is
          // rebuilt from GET (canonical occurrence ids) plus the journal.
          settleFromCanonical(durableRunId);
        }
      }
    } else if (record.type === EventType.RUN_ERROR) {
      // The pinned @ag-ui/client converts the AbortError raised when the
      // composer cancels the in-flight POST /chat fetch into a local synthetic
      // RUN_ERROR with code 'abort'. It is not a wire failure and committed no
      // journal revision: the confirmed-cancellation cleanup already armed the
      // one revision gate that its canonical reload releases, so ignore this
      // event before any mutation (a second arm would never be released).
      if (record.code === 'abort') return;
      // A legitimate wire RUN_ERROR (an Agent RUN_ERROR code) is an
      // authoritative terminal failure.
      setRunTruth('failed');
      clearStopRequest();
      // A terminal failed reply still committed its admission revision; the
      // resync read adopts it. A failed Retry candidate changes no canonical
      // content or revision and rolls back without a canonical read.
      if (refreshOrchestrator?.pendingReplacement === null) armRevisionGate();
    }
  }, [
    agent,
    clearStopRequest,
    finishConfirmedCancellation,
    refreshOrchestrator,
    pointers,
    armRevisionGate,
    releaseRevisionGate,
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
      const pendingEdit = pendingEditRef.current;
      if (
        pendingEdit !== null
        && state.durableRunId !== null
        && state.durableRunId !== pendingEdit.runIdBefore
        && editAdmittedRunRef.current === null
      ) {
        // RUN_STARTED named the new run: the server committed the destructive
        // Edit admission. Only now may the suffix be treated as gone.
        editAdmittedRunRef.current = state.durableRunId;
        setEditSubmitting(false);
        setEditRequest(null);
        const admittedRunId = state.durableRunId;
        // The Edit committed a new canonical transcript at admission. New
        // admissions wait for the canonical read below to adopt its revision.
        const gateToken = armRevisionGate();
        const gateEpoch = revisionGateEpochRef.current;
        queueMicrotask(() => {
          void (async () => {
            try {
              const read = await agent.coldRebuild(admittedRunId);
              if (pointers.getDurableRunId() !== admittedRunId) {
                releaseRevisionGate(gateToken);
                return;
              }
              await applyReadRef.current(read, gateToken, gateEpoch);
            } catch {
              releaseRevisionGate(gateToken);
              // Reconnect reads the canonical cut again.
            }
          })();
        });
      }
      if (state.durableRunId !== null) {
        const pending = pendingStopRef.current;
        if (pending !== null) {
          pendingStopRef.current = null;
          if (stopRequestStateRef.current === 'stopping') cancelAttempt(pending, state.durableRunId);
        }
      }
    }
  }), [pointers, refreshOrchestrator, cancelAttempt, agent, armRevisionGate, releaseRevisionGate]);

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
    onRunningChangeRef.current?.(running);
  }, [running]);

  // Session layer only: restore this conversation's in-memory composer draft
  // after a selection switch, and remember every text change for the next
  // remount. Attachments stay with the mounted runtime; the text is the draft.
  const composerDraftApplied = useRef(false);
  useEffect(() => {
    if (composerDraftApplied.current) return;
    composerDraftApplied.current = true;
    if (initialComposerText !== undefined && initialComposerText !== '') {
      runtime.thread.composer.setText(initialComposerText);
    }
  }, [runtime, initialComposerText]);
  useEffect(() => {
    if (onComposerTextChange === undefined) return undefined;
    return runtime.thread.composer.subscribe(() => {
      onComposerTextChange(runtime.thread.composer.getState().text);
    });
  }, [runtime, onComposerTextChange]);

  const pending = useRuntimePendingInterrupts(runtime, epoch);
  const parked = pending.length > 0;
  const grantPending = pending.some((interrupt) => interrupt.reason === AUTHORIZATION_INTERRUPT_REASON);
  // The current tool-approval interrupts from the one authoritative projection.
  const vtoCurrentGates = useMemo(() => {
    const gates = new Map<string, { readonly expiresAt: string | null }>();
    for (const interrupt of pending) {
      if (interrupt.reason !== TOOL_APPROVAL_REASON) continue;
      gates.set(interrupt.id, {
        expiresAt: typeof interrupt.expiresAt === 'string' ? interrupt.expiresAt : null,
      });
    }
    return gates;
  }, [pending]);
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
    || revisionPending || pendingReplyDisplay !== null || blocksSend(failure) || attachmentBlocked;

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
  // #528: each new user admission rotates its idempotency key. A transport
  // retry of that same admission reuses it; a resume or reconnect never
  // rotates it. A staged Edit/Retry command never leaks into an ordinary send.
  useEffect(
    () => runtime.thread.composer.unstable_on('send', () => {
      agent.clearRunCommand();
    }),
    [runtime, agent],
  );

  // The official runtime takes `isSendDisabled` as an option on each render.
  // The computed value depends on runtime state read after that option is
  // consumed, so mirror it into the next render once it changes. This is
  // React's guarded "adjust state during render" pattern: the condition makes
  // it converge instead of looping.
  if (nextSendDisabled !== sendDisabledState) setSendDisabledState(nextSendDisabled);

  /**
   * Applies one authoritative current-run read into the live thread.
   *
   * #528: the conversation-wide canonical GET is always re-read and the whole
   * official repository is rebuilt from that projection plus the one pending
   * region. No `current.slice(...)` suffix, no live-wire-id prompt insertion and
   * no branch membership survive.
   */
  const applyRead = useCallback(async (
    read: ColdRebuild,
    gateToken: number,
    gateEpoch: number,
  ): Promise<void> => {
    // The token + gate generation this rebuild owns from its first line to its
    // synchronous commit. Every caller captured them before its first await
    // (token 0, with the then-current generation, when the flow armed no gate of
    // its own), so stale input can never adopt over a newer transition.
    if (revisionGateRef.current !== gateToken || revisionGateEpochRef.current !== gateEpoch) return;
    if (read.stale !== undefined) {
      staleHandlerRef.current({ kind: 'stale', ...read.stale });
      return;
    }
    if (read.terminal && read.status === 'cancelled') {
      finishConfirmedCancellation(read.runId);
      return;
    }
    if (read.terminal && pendingReplyDisplayRef.current !== null) {
      await reconcileTerminalPending(read.runId, gateToken, gateEpoch, read);
      return;
    }
    try {
      if (revisionGateRef.current !== gateToken || revisionGateEpochRef.current !== gateEpoch) return;
      if (read.terminal && (pendingStopRef.current === null || read.runId === verifiedRunIdRef.current)) {
        clearStopRequest();
      }
      setRunTruth(runTruthOf(read.status));
      setAuthoritativeChildErrors(subagentErrors(read.events));
      agent.adoptCursor(read.lastSeq);
      rememberSubagentLinks(subagentLinksRef.current, read.events);
      const threadId = pointers.getThreadId();
      let page: ThreadHistoryPage | null = null;
      if (threadId !== null) {
        try {
          page = await readThreadHistoryOwned(threadId, gateToken, gateEpoch);
        } catch {
          page = null;
        }
      }
      if (revisionGateRef.current !== gateToken || revisionGateEpochRef.current !== gateEpoch) return;
      if (page === null) {
        setRunTruth('reconnecting');
        setFailure({ kind: 'disconnected' });
        return;
      }
      const entries = page.entries;
      if (!read.terminal) {
        if (read.status === 'unknown') setFailure({ kind: 'disconnected' });
        const view = await buildPendingConversationView({
          historyEntries: entries,
          currentRunId: read.runId,
          read,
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
        if (revisionGateRef.current !== gateToken || revisionGateEpochRef.current !== gateEpoch) return;
        agent.adoptHistoryState(page);
        adoptHistoryPage(page);
        replaceCanonicalThread(runtime, view.messages);
        applyPendingReplyDisplay({
          identity: view.identity.kind,
          status: read.status,
          committedAssistantIds: new Set(view.committedAssistantIds),
        });
        setEpoch((value) => value + 1);
        return;
      }
      const messages = await buildConversationHistory({
        historyEntries: entries,
        currentRunId: read.runId,
        currentMessages: read.status === 'failed' ? [] : read.messages,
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
      if (revisionGateRef.current !== gateToken || revisionGateEpochRef.current !== gateEpoch) return;
      agent.adoptHistoryState(page);
      adoptHistoryPage(page);
      replaceCanonicalThread(runtime, messages);
      applyPendingReplyDisplay(null);
      setEpoch((value) => value + 1);
    } catch {
      if (revisionGateRef.current !== gateToken || revisionGateEpochRef.current !== gateEpoch) return;
      setRunTruth('reconnecting');
      setFailure({ kind: 'disconnected' });
    } finally {
      // Only the token this rebuild owned: a superseded/unmounted token is a
      // no-op, and an owning token is released after the sync commit (or on
      // the error path) so a failed rebuild cannot wedge the composer.
      releaseRevisionGate(gateToken);
    }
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
    readThreadHistoryOwned,
    adoptHistoryPage,
    releaseRevisionGate,
  ]);
  useEffect(() => {
    applyReadRef.current = applyRead;
  }, [applyRead]);

  const announceVto = useCallback((text: string): void => {
    setVtoStatus(text);
  }, []);

  const consumeVtoFocus = useCallback((token: number): void => {
    setVtoFocusRequest((current) => (
      current !== null && current.token === token ? null : current
    ));
  }, []);

  // A 409/lost response focuses the live status line when the re-read leaves no
  // current explicit-selection gate to land on.
  useEffect(() => {
    const request = vtoFocusRequest;
    if (request === null || request.kind !== 'status') return;
    vtoStatusRef.current?.focus({ preventScroll: true });
    queueMicrotask(() => consumeVtoFocus(request.token));
  }, [vtoFocusRequest, consumeVtoFocus]);

  /**
   * Re-reads the current run's journal/projection after a selection revision
   * outcome. This is the only repaint path: no card is marked approved and no
   * approval id is mutated in place.
   */
  const rereadVtoProjection = useCallback(async (): Promise<boolean> => {
    const durableRunId = pointers.getDurableRunId();
    if (durableRunId === null) return false;
    const gateToken = revisionGateRef.current;
    const gateEpoch = revisionGateEpochRef.current;
    try {
      const read = await agent.coldRebuild(durableRunId);
      if (revisionGateRef.current !== gateToken || revisionGateEpochRef.current !== gateEpoch) return false;
      if (pointers.getDurableRunId() !== durableRunId) return false;
      if (!read.reachable) return false;
      await applyReadRef.current(read, gateToken, gateEpoch);
      return true;
    } catch {
      return false;
    }
  }, [agent, pointers]);

  const rereadVtoProjectionRef = useRef(rereadVtoProjection);
  useEffect(() => {
    rereadVtoProjectionRef.current = rereadVtoProjection;
  }, [rereadVtoProjection]);

  /**
   * The inherited expiry is a projection fact. When the earliest current gate
   * crosses its `expiresAt` while the reply is mounted, re-read the
   * authoritative journal so local history drops the expired gate and its
   * official Allow/Deny controls, not only the app-owned summary. One timer
   * for the earliest expiry; it is cleared on unmount and when the projection
   * changes.
   */
  useEffect(() => {
    let earliest = Number.POSITIVE_INFINITY;
    for (const gate of vtoCurrentGates.values()) {
      if (gate.expiresAt === null) continue;
      const at = Date.parse(gate.expiresAt);
      if (Number.isFinite(at)) earliest = Math.min(earliest, at);
    }
    if (!Number.isFinite(earliest)) return undefined;
    const delay = Math.min(Math.max(0, earliest - Date.now() + 100), 2_147_483_647);
    const timer = window.setTimeout(() => {
      void rereadVtoProjectionRef.current();
    }, delay);
    return () => window.clearTimeout(timer);
  }, [vtoCurrentGates]);

  /**
   * The #529 non-decision revision: send only the typed selector, then accept
   * only the server's projection. A 400 leaves the gate untouched; 200/409/404/
   * 503 and a lost response re-read the current journal and pending approvals.
   */
  const reviseVtoSelection = useCallback(async (
    approvalId: string,
    selection: VtoSelectionRequest,
  ): Promise<VtoSelectionReviseOutcome> => {
    if (!vtoSelectionAvailable) {
      return { kind: 'invalid', message: 'Selection changes are unavailable in this app version.' };
    }
    const durableRunId = pointers.getDurableRunId();
    if (durableRunId === null) {
      return { kind: 'invalid', message: 'There is no active try-on proposal to change.' };
    }
    const outcome = await vtoSelectionClient.revise(durableRunId, approvalId, selection);
    if (outcome.kind === 'invalid') {
      return {
        kind: 'invalid',
        message: outcome.message
          ?? 'That selection could not be used. Choose a different Outfit or garments.',
      };
    }
    const restored = await rereadVtoProjection();
    const currentGateIds = restored
      ? currentExplicitGateIds(runtime.thread.getState().messages)
      : [];
    const focusedGate = outcome.kind === 'revised'
      && currentGateIds.includes(outcome.response.approval_id)
      ? outcome.response.approval_id
      : currentGateIds[0] ?? null;
    vtoFocusToken.current += 1;
    if (outcome.kind === 'revised') {
      setVtoStatus('Selection updated. Review the new try-on summary, then choose Allow or Deny.');
    } else if (outcome.kind === 'conflict') {
      setVtoStatus('This try-on proposal changed. The latest proposal is shown.');
    } else if (outcome.kind === 'not_found') {
      setVtoStatus('This try-on proposal is no longer available.');
    } else {
      setVtoStatus(restored
        ? 'We couldn’t confirm the change. The latest try-on proposal is shown.'
        : 'We couldn’t confirm the change. Reconnect to see the latest try-on proposal.');
    }
    setVtoFocusRequest(focusedGate === null
      ? { kind: 'status', token: vtoFocusToken.current }
      : { kind: 'gate', approvalId: focusedGate, token: vtoFocusToken.current });
    if (outcome.kind === 'revised') return { kind: 'revised' };
    if (outcome.kind === 'conflict') return { kind: 'conflict' };
    if (outcome.kind === 'not_found') return { kind: 'not_found' };
    return { kind: 'lost' };
  }, [
    vtoSelectionAvailable,
    pointers,
    vtoSelectionClient,
    rereadVtoProjection,
    runtime,
  ]);

  /** Re-reads the authoritative state and rebuilds the whole official history. */
  const resync = useCallback((): void => {
    const gateToken = revisionGateRef.current;
    const gateEpoch = revisionGateEpochRef.current;
    const durableRunId = pointers.getDurableRunId();
    if (durableRunId === null) {
      if (gateToken === 0) return;
      // A pending gate may only be released by a canonical read that adopts
      // the current revision. With no durable run to rebuild (for example an
      // Edit whose acknowledgement was lost before RUN_STARTED), reload the
      // canonical history under the token instead of releasing it unread.
      if (pointers.getThreadId() === null) {
        releaseRevisionGate(gateToken);
        return;
      }
      void reloadCanonicalNow();
      return;
    }
    void agent.coldRebuild(durableRunId).then(
      async (read) => {
        if (revisionGateRef.current !== gateToken || revisionGateEpochRef.current !== gateEpoch) return;
        if (pointers.getDurableRunId() !== durableRunId) {
          releaseRevisionGate(gateToken);
          return;
        }
        if (!read.reachable) {
          if (read.stale !== undefined) {
            staleHandlerRef.current({ kind: 'stale', ...read.stale });
            return;
          }
          releaseRevisionGate(gateToken);
          setRunTruth('reconnecting');
          setFailure({ kind: 'disconnected' });
          return;
        }
        if (read.terminal && read.status === 'cancelled') {
          finishConfirmedCancellation(durableRunId);
          return;
        }
        try {
          await applyRead(read, gateToken, gateEpoch);
        } catch {
          releaseRevisionGate(gateToken);
          setRunTruth('reconnecting');
          setFailure({ kind: 'disconnected' });
        }
      },
      () => {
        releaseRevisionGate(gateToken);
        setRunTruth('reconnecting');
        setFailure({ kind: 'disconnected' });
      },
    );
  }, [agent, applyRead, finishConfirmedCancellation, pointers, releaseRevisionGate, reloadCanonicalNow]);
  useEffect(() => {
    resyncRef.current = resync;
  }, [resync]);

  const repaint = useCallback((durableRunId: string): void => {
    const gateToken = revisionGateRef.current;
    const gateEpoch = revisionGateEpochRef.current;
    void agent.coldRebuild(durableRunId).then(
      async (read) => {
        if (revisionGateRef.current !== gateToken || revisionGateEpochRef.current !== gateEpoch) return;
        if (pointers.getDurableRunId() !== durableRunId) return;
        if (!read.reachable) {
          if (read.stale !== undefined) {
            staleHandlerRef.current({ kind: 'stale', ...read.stale });
            return;
          }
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
          await applyRead(read, gateToken, gateEpoch);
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
  }, [agent, applyRead, finishConfirmedCancellation, clearResolvedPendingFailure, pointers]);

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
   * replay reached a terminator. #528: what remains is whatever canonical GET
   * projects — the whole repository is rebuilt from it.
   */
  const reconcileRecoveredRun = useCallback(async (
    durableRunId: string,
    gateToken: number,
    gateEpoch: number,
  ): Promise<void> => {
    const read = await agent.coldRebuild(durableRunId);
    if (revisionGateRef.current !== gateToken || revisionGateEpochRef.current !== gateEpoch) return;
    if (read.stale !== undefined) {
      staleHandlerRef.current({ kind: 'stale', ...read.stale });
      return;
    }
    if (!read.reachable) {
      setFailure({ kind: 'disconnected' });
      return;
    }
    if (read.terminal && read.status === 'cancelled') {
      finishConfirmedCancellation(durableRunId);
      return;
    }
    if (read.terminal && pendingReplyDisplayRef.current !== null) {
      await reconcileTerminalPending(durableRunId, gateToken, gateEpoch, read);
      return;
    }
    await applyRead(read, gateToken, gateEpoch);
    if (read.terminal) setFailure({ kind: 'none' });
  }, [agent, applyRead, finishConfirmedCancellation, reconcileTerminalPending]);

  // Reopen mid-pending / mid-run: the persisted durableRunId's journal was
  // replayed into the pending view by history.load. Follow the active run via
  // the existing run-events read; no snapshot or target mapping was persisted.
  useEffect(() => {
    if (recoveryRunId === null) return;
    let cancelled = false;
    const recover = async (): Promise<void> => {
      // This recovery flow never arms a gate of its own: it may only commit
      // while no newer owner holds one (0 is the only token it can match).
      const gateToken = 0;
      const gateEpoch = revisionGateEpochRef.current;
      try {
        const { events, terminated } = await agent.warmReattach(recoveryRunId);
        if (cancelled) return;
        const last = events[events.length - 1];
        if (terminated && last?.kind === EventType.RUN_ERROR) {
          const handled = await reconcileTerminalPending(recoveryRunId, gateToken, gateEpoch);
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
              await applyRead(read, gateToken, gateEpoch);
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
        const handled = await reconcileTerminalPending(recoveryRunId, gateToken, gateEpoch);
        if (cancelled) return;
        if (!handled) {
          if (pendingReplyDisplayRef.current !== null) {
            // Canonical read/hydration failed; keep the pending retry owner
            // intact instead of clearing it with the unhandled fallback.
            return;
          }
          await reconcileRecoveredRun(recoveryRunId, gateToken, gateEpoch);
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
    // Only the gate this replay arms itself may ever be released or adopted
    // by the replay (or by its finally fallback). Flows that arm nothing pass
    // 0, so only a state without a newer owner can be committed.
    let replayGateToken: number | null = null;
    let replayGateEpoch = revisionGateEpochRef.current;
    try {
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
              await applyRead(read, 0, replayGateEpoch);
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
      // A successful terminal learned from the replay (or from the run status
      // read) committed a new canonical revision: hold new admissions until the
      // canonical read below (or the finally adoption) has adopted it. A failed
      // terminal changes no canonical revision, and a cancel is already covered
      // by finishConfirmedCancellation.
      const warmSuccessOutcome = last?.kind === EventType.RUN_FINISHED
        ? (last.payload as { readonly outcome?: { readonly type?: unknown } }).outcome?.type
        : undefined;
      if (isSuccessfulRunOutcome(warmSuccessOutcome) || terminalStatusSucceeded) {
        replayGateToken = armRevisionGate();
        replayGateEpoch = revisionGateEpochRef.current;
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
        await applyRead(read, replayGateToken ?? 0, replayGateEpoch);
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
        const resolved = await reconcileTerminalPending(durableRunId, replayGateToken ?? 0, replayGateEpoch);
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
        await applyRead(read, replayGateToken ?? 0, replayGateEpoch);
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
          // #528: rebuild the whole repository from canonical history plus the
          // one pending region instead of adopting a partial root reply.
          const terminalPending = read.terminal && pendingReplyDisplayRef.current !== null;
          await applyRead(read, replayGateToken ?? 0, replayGateEpoch);
          // The successful reconnect cleared the transport banner: a resolved
          // pending slot drops it only once canonical import removed it, and an
          // ordinary terminal read clears it here (as every other applyRead
          // caller does).
          if (terminalPending) {
            if (pendingReplyDisplayRef.current === null) clearResolvedPendingFailure();
          } else {
            setFailure(read.terminal && read.status === 'failed' ? { kind: 'failed' } : { kind: 'none' });
          }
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
      const ownedReplayToken = replayGateToken;
      const ownedReplayEpoch = replayGateEpoch;
      if (ownedReplayToken !== null
        && revisionGateRef.current === ownedReplayToken
        && revisionGateEpochRef.current === ownedReplayEpoch) {
        // A terminal arrived while this replay owned the canonical read, so its
        // settle was deferred. Adopt the server's current revision directly
        // (without replacing the view this replay built) instead of leaving the
        // gate armed with no read to release it. Only the exact token this
        // replay armed may be adopted/released here: a gate owned by
        // finishConfirmedCancellation, a rollback or another transition is not
        // ours to read against.
        const threadId = pointers.getThreadId();
        if (threadId === null) {
          releaseRevisionGate(ownedReplayToken);
        } else {
          void (async () => {
            try {
              const page = await readThreadHistoryOwned(threadId, ownedReplayToken, ownedReplayEpoch);
              if (page === null) return;
              agent.adoptHistoryState(page);
              adoptHistoryPage(page);
              releaseRevisionGate(ownedReplayToken);
            } catch {
              // A read error must not leave this replay's own gate wedged; a
              // superseded/unmounted token is a no-op.
              releaseRevisionGate(ownedReplayToken);
            }
          })();
        }
      }
    }
  }, [
    agent,
    applyRead,
    runtime,
    thinkingVisible,
    refreshOrchestrator,
    finishConfirmedCancellation,
    clearStopRequest,
    finishLostRaceSuccess,
    reconcileTerminalPending,
    clearResolvedPendingFailure,
    recoveryRunId,
    pointers,
    readThreadHistoryOwned,
    adoptHistoryPage,
    releaseRevisionGate,
    armRevisionGate,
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

  // #528 message actions: only the newest committed assistant reply offers
  // Retry, and Edit targets a canonical user occurrence while no run, gate,
  // transport uncertainty or pending overlay blocks admissions.
  const guardsBlockActions = running || parked || reconnecting || revisionPending
    || pendingReplyDisplay !== null || refreshPending || recoveryRunId !== null
    || editSubmitting
    || failure.kind === 'conflict' || failure.kind === 'refusal'
    || failure.kind === 'unauthorized' || failure.kind === 'stale';
  const editAllowed = operations?.edit === true && !guardsBlockActions;
  const retryAllowed = operations?.retry === true && !guardsBlockActions;

  const newAssistantAnchor = useCallback((): string | null => {
    const visible = runtime.thread.getState().messages;
    const latest = [...visible].reverse().find((message) => message.role === 'assistant');
    return latest === undefined ? null : visibleReplyAnchor(latest);
  }, [runtime]);

  const requestEdit = useCallback((input: EditRequestInput): void => {
    if (!editAllowed) return;
    const occurrenceId = occurrenceIdsRef.current.get(input.messageId);
    if (occurrenceId === undefined) return;
    setEditError(null);
    setEditRequest({ messageId: input.messageId, occurrenceId, text: input.text });
  }, [editAllowed]);

  const canEdit = useCallback((messageId: string): boolean => (
    editAllowed && occurrenceIdsRef.current.has(messageId)
  ), [editAllowed]);

  const cancelEdit = useCallback((): void => {
    if (editSubmitting) return;
    setEditRequest(null);
    setEditError(null);
    agent.clearRunCommand();
    pendingEditRef.current = null;
  }, [editSubmitting, agent]);

  const confirmEdit = useCallback((): void => {
    if (editRequest === null || editSubmitting) return;
    if (!editAllowed) {
      setEditError('Editing is not available right now.');
      return;
    }
    const text = editRequest.text;
    if (text.trim() === '') {
      setEditError('Write the replacement message first.');
      return;
    }
    const entries = canonicalHistoryRef.current;
    const targetIndex = entries.findIndex((entry) => entry.occurrenceId === editRequest.occurrenceId);
    if (targetIndex < 0) {
      setEditError('This message changed. Reload the latest messages and edit again.');
      return;
    }
    const prefix = entries.slice(0, targetIndex).map((entry) => entry.message);
    // #528: carry the target occurrence's authorized image parts (and their
    // metadata.anywear.imageId) from the canonical history row; only the text
    // is replaced. The Agent revalidates the refs.
    const edited = editedUserTurn(entries[targetIndex].message, text, crypto.randomUUID());
    const runIdBefore = pointers.getDurableRunId();
    // A fresh idempotency key per confirmed Edit, stable while this admission
    // is retried, and a command consumed only by the next new run.
    pointers.setTurnId(crypto.randomUUID().toLowerCase());
    pendingEditRef.current = {
      targetUserId: editRequest.occurrenceId,
      messageId: editRequest.messageId,
      runIdBefore,
    };
    editAdmittedRunRef.current = null;
    setEditSubmitting(true);
    setEditError(null);
    agent.setRunCommand({
      kind: 'edit',
      messages: [...prefix, edited],
      editTarget: { version: 1, targetUserId: editRequest.occurrenceId },
    });
    try {
      // The runtime's onError callback owns the refusal presentation; the
      // promise it returns must not surface as an unhandled rejection.
      const started: unknown = runtime.thread.startRun({ parentId: null });
      if (started instanceof Promise) void started.catch(() => undefined);
    } catch {
      agent.clearRunCommand();
      pendingEditRef.current = null;
      setEditSubmitting(false);
      setEditError('The message could not be replaced. Try again.');
    }
  }, [editRequest, editSubmitting, editAllowed, pointers, agent, runtime]);

  const canRetry = useCallback((targetAssistantId: string): boolean => {
    if (!retryAllowed) return false;
    if (refreshOrchestrator?.isPending === true) return false;
    return newAssistantAnchor() === targetAssistantId;
  }, [retryAllowed, newAssistantAnchor, refreshOrchestrator]);

  const beginVerifiedRetry = useCallback((targetAssistantId: string): boolean => {
    if (!retryAllowed) return false;
    if (refreshOrchestrator === null || refreshOrchestrator.isPending) return false;
    if (newAssistantAnchor() !== targetAssistantId) return false;
    pointers.setTurnId(crypto.randomUUID().toLowerCase());
    agent.setRunCommand({
      kind: 'retry',
      retryTarget: { version: 1, targetAssistantId },
    });
    const started = refreshOrchestrator.beginVerifiedRetry(targetAssistantId, () => {
      // Start from the current head (the old leaf reply): the adapter sends
      // the retryTarget and the runtime keeps the old reply visible until the
      // server activates the replacement.
      const pending: unknown = runtime.thread.startRun({ parentId: null });
      if (pending instanceof Promise) void pending.catch(() => undefined);
    });
    if (!started) agent.clearRunCommand();
    return started;
  }, [retryAllowed, refreshOrchestrator, newAssistantAnchor, pointers, agent, runtime]);

  /**
   * #528 stale transcript / retired run: stop trusting the old revision,
   * durableRunId, turnId, cursor and pending snapshot, then reload canonical
   * history and adopt the new revision. A `410 run_retired` is never retried.
   */
  const handleStale = useCallback((failure: Extract<ChatFailure, { kind: 'stale' }>): void => {
    agent.clearRunCommand();
    agent.adoptTranscriptRevision(failure.transcriptRevision);
    if (refreshOrchestrator?.pendingReplacement !== null) {
      refreshOrchestrator?.discardPending();
    }
    terminalCancelledRunRef.current = null;
    handledCancelledRunRef.current = null;
    pendingEditRef.current = null;
    editAdmittedRunRef.current = null;
    setEditSubmitting(false);
    setEditError('This conversation changed. Review the latest message and try again.');
    applyPendingReplyDisplay(null);
    pointers.resetConversation();
    verifiedRunIdRef.current = null;
    lostRaceSuccessRef.current = null;
    setRecoveryRunId(null);
    setRunTruth('live');
    setFailure({ kind: 'none' });
    setEpoch((value) => value + 1);
    void reloadCanonicalNow();
  }, [agent, refreshOrchestrator, pointers, applyPendingReplyDisplay, reloadCanonicalNow]);
  useEffect(() => {
    staleHandlerRef.current = handleStale;
  }, [handleStale]);

  const replyRefreshControls = useMemo<ReplyRefreshControls>(() => ({
    beginVerifiedRetry,
    canRetry,
    canEdit,
    requestEdit,
  }), [beginVerifiedRetry, canRetry, canEdit, requestEdit]);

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

  const parkFailure: ChatFailure = parked
    ? (grantPending ? { kind: 'awaiting_grant' } : { kind: 'awaiting_approval' })
    : { kind: 'none' };
  const shown: ChatFailure = failure.kind === 'none' ? parkFailure : failure;
  const vtoSelectionContext = useMemo<VtoSelectionContextValue>(() => ({
    enabled: vtoSelectionAvailable,
    currentGates: vtoCurrentGates,
    revise: reviseVtoSelection,
    focusRequest: vtoFocusRequest,
    consumeFocus: consumeVtoFocus,
    announce: announceVto,
  }), [
    vtoSelectionAvailable,
    vtoCurrentGates,
    reviseVtoSelection,
    vtoFocusRequest,
    consumeVtoFocus,
    announceVto,
  ]);

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <ReplyRefreshContext.Provider value={replyRefreshControls}>
        <ChatImageServiceContext.Provider value={imageService}>
          <StylistComposerStatusContext.Provider value={composerStatus}>
            <div
              data-slot="stylist-conversation"
              className="flex min-h-0 flex-1 flex-col gap-4"
            >
              <ChatErrorBanner
                failure={shown}
                onReattach={reattach}
                onRetry={() => { setFailure({ kind: 'none' }); }}
                onReconnect={() => { void warmReattach(); }}
                onContinueGrant={continueAfterGrant}
              />
              <div
                ref={vtoStatusRef}
                tabIndex={-1}
                role="status"
                aria-live="polite"
                aria-atomic="true"
                data-slot="stylist-vto-selection-status"
                className={cn(
                  'rounded-md px-2 text-sm text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  vtoStatus === '' && 'sr-only',
                )}
              >
                {vtoStatus}
              </div>
              <EditConfirmDialog
                open={editRequest !== null}
                submitting={editSubmitting}
                error={editError}
                onCancel={cancelEdit}
                onConfirm={confirmEdit}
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
                  <VtoSelectionContext.Provider value={vtoSelectionContext}>
                    <StylistChildErrorContext.Provider value={authoritativeChildErrors}>
                      <ChildGateApprovalContext.Provider value={respondToChildGate}>
                        <PendingReplacementDenyContext.Provider value={denyReplacement}>
                          <PendingReplyContext.Provider value={pendingReplyDisplay}>
                            <SessionThread autoFocus={false} components={sessionThreadComponents} />
                          </PendingReplyContext.Provider>
                        </PendingReplacementDenyContext.Provider>
                      </ChildGateApprovalContext.Provider>
                    </StylistChildErrorContext.Provider>
                  </VtoSelectionContext.Provider>
                </StylistRunTruthContext.Provider>
              </div>
            </div>
          </StylistComposerStatusContext.Provider>
        </ChatImageServiceContext.Provider>
      </ReplyRefreshContext.Provider>
    </AssistantRuntimeProvider>
  );
}
