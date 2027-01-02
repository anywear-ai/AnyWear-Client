// The #559 conversation host: accepted-checkpoint history paging, persisted
// admission request keys, one ephemeral SSE reply subscription and the real
// pinned `useExternalStoreRuntime` adapter.
//
// The server owns accepted history, branch parentage, status and reply
// identity; the durable action-card state is Agent-owned and a direct Service
// call is only made from an explicit card action. This hook owns only the live
// view repository, the locally selected branch head, the optimistic user echo
// while an admission is in flight and the ephemeral stream overlay that is
// always dropped on reload.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ExportedMessageRepository,
  MessageNotSentError,
  useExternalStoreRuntime,
  type AppendMessage,
  type AssistantRuntime,
  type AttachmentAdapter,
  type ExternalStoreAdapter,
  type ExternalStoreBranchChange,
} from '@assistant-ui/react';

import {
  ChatSessionError,
  isTerminalAssistantStatus,
  type ChatMessagePage,
  type ChatMessagePart,
  type ChatMessageView,
  type ChatThreadSummary,
} from '../../lib/chat/chat-session-api';
import type { ChatMessagesClient, ChatStreamOutcome } from '../../lib/chat/chat-session-api';
import type { AgentActionsClient } from '../../lib/chat/actions-api';
import type { ChatImageService } from '../../lib/chat/image-service';
import type { AllowServiceExecutor } from '../../lib/chat/service-allow';
import { blocksSend, failureFor, type ChatFailure } from '../../lib/chat/failure';
import {
  applyReplyView,
  completedAssistantParent,
  findActiveReply,
  toBranchableItems,
  userMessageTargetForEdit,
  userMessageTargetForReload,
  type ChatBranchableItem,
  type EphemeralStreamActivity,
  type EphemeralStreamEvent,
  type EphemeralTaskActivity,
} from '../../lib/chat/messages';
import {
  requestKeyForIntent,
  settleIntent,
  type ChatIntentKind,
} from '../../lib/chat/request-key-store';
import { useChatSessionStore } from '../../store/chatSessionStore';
import { useChatCapabilityStore } from '../../store/chatCapabilityStore';

export interface StylistConversationClients {
  readonly messages: ChatMessagesClient;
  readonly actions: AgentActionsClient;
  readonly images: ChatImageService;
  readonly serviceAllow: AllowServiceExecutor;
}

export type StopState = 'idle' | 'stopping' | 'failed';

export interface StylistConversationState {
  readonly messages: readonly ChatMessageView[];
  readonly viewCheckpointId: string;
  readonly defaultHeadId: string | null;
  readonly selectedHeadId: string | null;
  readonly dismissedReplyFailureHeadId: string | null;
  readonly loaded: boolean;
  readonly loading: boolean;
  readonly failure: ChatFailure;
  readonly stopState: StopState;
  readonly pendingAdmission: boolean;
  readonly ephemeral: EphemeralStreamActivity | null;
  /** Bumped on every accepted-snapshot read so reconnect opens a fresh stream. */
  readonly streamNonce: number;
}

const INITIAL_STATE: StylistConversationState = {
  messages: [],
  viewCheckpointId: '',
  defaultHeadId: null,
  selectedHeadId: null,
  dismissedReplyFailureHeadId: null,
  loaded: false,
  loading: true,
  failure: { kind: 'none' },
  stopState: 'idle',
  pendingAdmission: false,
  ephemeral: null,
  streamNonce: 0,
};

const REPLY_FAILURE: ChatFailure = { kind: 'failed' };

/** The accepted head id whose own reply status is failed/expired, if any. */
function failedReplyHeadId(state: StylistConversationState, aliases: MessageViewAliases): string | null {
  const selected = state.selectedHeadId === null
    ? null
    : acceptedIdForViewId(aliases, state.selectedHeadId);
  const headId = selected !== null && state.messages.some((message) => message.message_id === selected)
    ? selected
    : state.defaultHeadId;
  if (headId === null) return null;
  const head = state.messages.find((message) => message.message_id === headId);
  return head?.role === 'assistant' && (head.status === 'failed' || head.status === 'expired')
    ? headId
    : null;
}

/** A snapshot reload is retried a bounded number of times before surfacing the honest failure. */
const MAX_SNAPSHOT_RELOADS = 3;

type HistoryLoadOutcome =
  | 'loaded'
  | 'deferred'
  | 'superseded'
  | 'missing'
  | 'snapshot_changed'
  | 'failed';

const OPTIMISTIC_MESSAGE_PREFIX = 'optimistic:';
// A distinct prefix keeps existing `optimistic:` user-echo lookups unambiguous.
const OPTIMISTIC_ASSISTANT_PREFIX = 'optimistic-assistant:';

interface MessageViewAliases {
  readonly acceptedToView: Map<string, string>;
  readonly viewToAccepted: Map<string, string>;
}

function createMessageViewAliases(): MessageViewAliases {
  return { acceptedToView: new Map(), viewToAccepted: new Map() };
}

/**
 * The optimistic echo is keyed by its stable request key, while the receipt and
 * every accepted snapshot name the same user turn by the server-minted id.
 * Remember the first view id for that accepted id so the pinned runtime can
 * reconcile the existing user bubble in place instead of unmounting it. A full
 * reload is a fresh mount and naturally uses the accepted ids.
 */
function rememberMessageViewAlias(
  aliases: MessageViewAliases,
  acceptedId: string,
  viewId: string,
): void {
  if (acceptedId === '' || acceptedId === viewId) return;
  // Strict 1:1, first-mapping-wins: an accepted id never steals an existing
  // view id and an existing accepted row is never renamed backwards.
  if (aliases.acceptedToView.has(acceptedId) || aliases.viewToAccepted.has(viewId)) return;
  aliases.acceptedToView.set(acceptedId, viewId);
  aliases.viewToAccepted.set(viewId, acceptedId);
}

function viewIdForAcceptedId(aliases: MessageViewAliases, acceptedId: string): string {
  return aliases.acceptedToView.get(acceptedId) ?? acceptedId;
}

function acceptedIdForViewId(aliases: MessageViewAliases, viewId: string): string {
  return aliases.viewToAccepted.get(viewId) ?? viewId;
}

/**
 * Project accepted-id items onto stable view ids. The conversion to
 * `ThreadMessageLike` has already run with accepted ids, so only the item id
 * and parent link move into view-id space: content, action source ids, SSE
 * matching and accepted metadata stay accepted-id based.
 */
function withBranchableViewAliases(
  items: readonly ChatBranchableItem[],
  aliases: MessageViewAliases,
): readonly ChatBranchableItem[] {
  return items.map((item) => {
    const acceptedId = item.message.id;
    if (acceptedId === undefined) return item;
    const viewId = viewIdForAcceptedId(aliases, acceptedId);
    const parentId = item.parentId === null
      ? null
      : viewIdForAcceptedId(aliases, item.parentId);
    if (viewId === acceptedId && parentId === item.parentId) return item;
    return {
      ...item,
      message: { ...item.message, id: viewId },
      parentId,
    };
  });
}

/** The optimistic user echo is the only pending-admission marker in state. */
function pendingOptimisticUserId(messages: readonly ChatMessageView[]): string | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message === undefined || message.role !== 'user') continue;
    if (message.message_id.startsWith(OPTIMISTIC_MESSAGE_PREFIX)) return message.message_id;
  }
  return null;
}

/** Deterministic assistant view id derived from the same persisted request key. */
function pendingAssistantViewIdFor(messages: readonly ChatMessageView[]): string | null {
  const optimisticUserId = pendingOptimisticUserId(messages);
  if (optimisticUserId === null) return null;
  return `${OPTIMISTIC_ASSISTANT_PREFIX}${optimisticUserId.slice(OPTIMISTIC_MESSAGE_PREFIX.length)}`;
}

/**
 * The working assistant exists only in the external-store projection. Its
 * flagged metadata makes the pinned runtime treat it like its own optimistic
 * placeholder for export, Stop/cancel rollback and branch eviction.
 */
function optimisticAssistantItem(
  viewId: string,
  parentId: string,
  createdAt: string,
): ChatBranchableItem {
  return {
    message: {
      id: viewId,
      role: 'assistant',
      content: [],
      createdAt: new Date(createdAt),
      status: { type: 'running' },
      metadata: {
        isOptimistic: true,
        custom: {
          anywear: {
            status: 'pending',
            errorCode: null,
            replyId: null,
          },
        },
      },
    },
    parentId,
  };
}

/**
 * A terminal history read (success or failure) ends the transient optimistic
 * admission echo. In particular a newer read may supersede the post-send read:
 * its terminal outcome settles the pending admission without any stale caller
 * touching selectedHeadId or accepted messages.
 */
function settlePendingAdmission(previous: StylistConversationState): StylistConversationState {
  if (!previous.pendingAdmission) return previous;
  return {
    ...previous,
    messages: previous.messages.filter((entry) => !entry.message_id.startsWith(OPTIMISTIC_MESSAGE_PREFIX)),
    selectedHeadId: previous.selectedHeadId?.startsWith(OPTIMISTIC_MESSAGE_PREFIX) ? null : previous.selectedHeadId,
    pendingAdmission: false,
  };
}

function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, milliseconds));
}

/** A transport retry reuses the exact same request key and body. */
function isRetryableTransport(error: unknown): boolean {
  if (error instanceof ChatSessionError) {
    return error.status === 408 || error.status === 502 || error.status === 503 || error.status === 504;
  }
  if (error instanceof TypeError) return true;
  return error instanceof Error && /network|fetch|connection/i.test(error.message) && !/abort/i.test(error.message);
}

async function withTransportRetry<T>(operation: () => Promise<T>): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      lastError = error;
      if (!isRetryableTransport(error) || attempt === 2) throw error;
      await sleep(200 * (2 ** attempt));
    }
  }
  throw lastError;
}

/** A definite server answer that makes the persisted key unusable for this intent. */
function settlesRequestKey(error: unknown): boolean {
  if (!(error instanceof ChatSessionError)) return false;
  if (error.status === 404) return true;
  if (error.status === 409) return error.code === 'idempotency_conflict' || error.code === 'invalid_request';
  if (error.status === 422) return true;
  if (error.status === 400) return true;
  return false;
}

function asNotSent(error: unknown): MessageNotSentError {
  const message = error instanceof Error ? error.message : 'The message could not be sent.';
  const notSent = new MessageNotSentError(message);
  return Object.assign(notSent, { cause: error });
}

function providerImageId(part: unknown): string | null {
  if (typeof part !== 'object' || part === null) return null;
  const provider = (part as { readonly providerMetadata?: unknown }).providerMetadata;
  if (typeof provider !== 'object' || provider === null) return null;
  const anywear = (provider as Record<string, unknown>).anywear;
  if (typeof anywear !== 'object' || anywear === null) return null;
  const imageId = (anywear as Record<string, unknown>).imageId;
  return typeof imageId === 'string' && imageId !== '' ? imageId : null;
}

/**
 * The user's text/image parts only. The official composer carries complete
 * image attachments in `attachments[].content`; the signed preview URL is
 * never sent — only the Service image id it belongs to.
 */
export function partsFromAppend(message: AppendMessage): ChatMessagePart[] {
  const parts: ChatMessagePart[] = [];
  for (const part of message.content) {
    if (part.type === 'text' && part.text !== '') parts.push({ type: 'text', text: part.text });
  }
  for (const attachment of message.attachments ?? []) {
    const contentType = typeof attachment.contentType === 'string' && /^image\//.test(attachment.contentType)
      ? attachment.contentType
      : 'image/jpeg';
    for (const part of attachment.content ?? []) {
      if (part.type !== 'image') continue;
      const imageId = providerImageId(part);
      if (imageId === null) continue;
      parts.push({
        type: 'image',
        image_id: imageId,
        mime_type: contentType,
        width: null,
        height: null,
        alt: attachment.name ?? null,
      });
    }
  }
  return parts;
}

/**
 * Replaces one accepted message's committed status from a `status` stream
 * event (which states a committed reply-control transition, not stream text).
 */
function applyCommittedStatus(
  messages: readonly ChatMessageView[],
  replyId: string,
  status: string,
): readonly ChatMessageView[] {
  if (status !== 'pending' && status !== 'running' && status !== 'complete'
    && status !== 'failed' && status !== 'cancelled' && status !== 'expired') return messages;
  const index = messages.findIndex((message) => message.role === 'assistant'
    && (message.message_id === replyId || message.reply_id === replyId));
  if (index < 0) return messages;
  const current = messages[index];
  if (current === undefined || current.status === status) return messages;
  const next = [...messages];
  next[index] = { ...current, status };
  return next;
}

export interface UseStylistConversationOptions {
  readonly threadId: string;
  readonly isDraft: boolean;
  readonly clients: StylistConversationClients;
  readonly imageInputAvailable: boolean;
  readonly attachmentAdapter: AttachmentAdapter | null;
  readonly suggestions: readonly { readonly title: string; readonly prompt: string }[];
  readonly initialComposerText?: string;
  readonly onComposerTextChange?: (text: string) => void;
  readonly onRunningChange?: (running: boolean) => void;
  readonly onMissingThread?: () => void;
  readonly onAdmitted?: () => void;
  readonly onRuntime?: (runtime: AssistantRuntime) => void;
}

export interface UseStylistConversationResult {
  readonly runtime: AssistantRuntime;
  readonly isRunning: boolean;
  readonly failure: ChatFailure;
  readonly stopState: StopState;
  readonly loaded: boolean;
  /**
   * The accepted default branch's message ids. Action cards on any other
   * (historical sibling) branch are read-only and inert.
   */
  readonly actionableMessageIds: ReadonlySet<string>;
  readonly clearFailure: () => void;
  readonly reconnect: () => void;
  readonly refreshHistory: () => void;
}

export function useStylistConversation(options: UseStylistConversationOptions): UseStylistConversationResult {
  const {
    threadId,
    clients,
    imageInputAvailable,
    attachmentAdapter,
    suggestions,
  } = options;

  const [state, setState] = useState<StylistConversationState>(INITIAL_STATE);
  const taskActivityEnabled = useChatCapabilityStore((store) => store.taskActivityEnabled);
  const stateRef = useRef(state);
  const applyState = useCallback((updater: (previous: StylistConversationState) => StylistConversationState): void => {
    const previous = stateRef.current;
    const next = updater(previous);
    if (next === previous) return;
    stateRef.current = next;
    setState(next);
  }, []);

  const hasConversationRef = useRef(!options.isDraft);
  const viewAliasesRef = useRef<MessageViewAliases>(createMessageViewAliases());
  const loadGeneration = useRef(0);
  // Pre-receipt history fence: raised when a send is staged, lifted at the
  // receipt (after alias recording) or on admission failure.
  const pendingReceiptRef = useRef(false);
  const receiptEpochRef = useRef(0);
  const deferredRevalidationRef = useRef(false);
  const pendingStopRef = useRef(false);
  const admittedReplyIdRef = useRef<string | null>(null);
  const stopInFlightRef = useRef(false);
  const onMissingThreadRef = useRef(options.onMissingThread);
  const onAdmittedRef = useRef(options.onAdmitted);
  const onRunningChangeRef = useRef(options.onRunningChange);
  const onRuntimeRef = useRef(options.onRuntime);
  useEffect(() => {
    onMissingThreadRef.current = options.onMissingThread;
    onAdmittedRef.current = options.onAdmitted;
    onRunningChangeRef.current = options.onRunningChange;
    onRuntimeRef.current = options.onRuntime;
  });

  const intentIdentity = useCallback((
    kind: ChatIntentKind,
    targetId: string | null,
    parts: readonly ChatMessagePart[],
  ) => ({
    subjectKey: useChatSessionStore.getState().subjectKey,
    kind,
    conversationId: threadId,
    targetId,
    parts,
  }), [threadId]);

  /**
   * Reads every page of one accepted snapshot. `view_checkpoint_id` is the
   * snapshot revision: a different revision (or any `409 snapshot_changed`)
   * discards every collected page and reloads page 1, so two snapshots are
   * never rendered together. `default_head_id` is the accepted default leaf.
   *
   * Returns why the read ended: `loaded` means this read applied the accepted
   * snapshot; `superseded` means a newer read generation owns the state and
   * this caller must not alter it; `missing`, `snapshot_changed` and `failed`
   * mean this read already recorded its own terminal failure state.
   */
  const loadHistory = useCallback(async (loadOptions: { readonly resetSelection: boolean }): Promise<HistoryLoadOutcome> => {
    const generation = loadGeneration.current + 1;
    loadGeneration.current = generation;
    const fencedAtStart = pendingReceiptRef.current;
    const startReceiptEpoch = receiptEpochRef.current;
    if (fencedAtStart && hasConversationRef.current) deferredRevalidationRef.current = true;
    for (let attempt = 0; attempt <= MAX_SNAPSHOT_RELOADS; attempt += 1) {
      const collected: ChatMessageView[] = [];
      let cursor: string | null = null;
      let conversationId: string | null = null;
      let viewCheckpointId: string | null = null;
      let defaultHeadId: string | null = null;
      let reload = false;
      try {
        for (;;) {
          const page: ChatMessagePage = await clients.messages.listHistoryPage(threadId, { cursor, limit: 100 });
          const preReceipt = fencedAtStart
            || pendingReceiptRef.current
            || receiptEpochRef.current !== startReceiptEpoch;
          if (preReceipt) {
            // Except for the explicit existing-conversation 404 below, a read
            // begun before the receipt must never publish or change state.
            if (pendingReceiptRef.current && hasConversationRef.current) {
              deferredRevalidationRef.current = true;
            }
            return 'deferred';
          }
          if (generation !== loadGeneration.current) return 'superseded';
          if (conversationId === null) {
            conversationId = page.conversation_id;
            viewCheckpointId = page.view_checkpoint_id;
            defaultHeadId = page.default_head_id;
          } else if (page.conversation_id !== conversationId
            || page.view_checkpoint_id !== viewCheckpointId
            || page.default_head_id !== defaultHeadId) {
            // Defensive: even if a server omitted the 409, a changed snapshot
            // between pages is never stitched together.
            reload = true;
            break;
          }
          collected.push(...page.messages);
          if (page.next_cursor === null || page.next_cursor === cursor) break;
          cursor = page.next_cursor;
        }
      } catch (error) {
        const preReceipt = fencedAtStart
          || pendingReceiptRef.current
          || receiptEpochRef.current !== startReceiptEpoch;
        const notFound = error instanceof ChatSessionError && error.status === 404;
        // The one explicit exception: a 404 for an existing conversation stays
        // terminal (onMissingThread + pending/loading settlement) even when the
        // read began under the pre-receipt fence. The draft 404 path is
        // unchanged below.
        if (notFound && preReceipt && hasConversationRef.current) {
          pendingReceiptRef.current = false;
          deferredRevalidationRef.current = false;
          onMissingThreadRef.current?.();
          applyState((previous) => settlePendingAdmission({
            ...previous,
            loading: false,
            ephemeral: null,
          }));
          return 'missing';
        }
        if (preReceipt) {
          if (pendingReceiptRef.current && hasConversationRef.current) {
            deferredRevalidationRef.current = true;
          }
          return 'deferred';
        }
        if (generation !== loadGeneration.current) return 'superseded';
        if (error instanceof ChatSessionError && error.status === 409 && error.code === 'snapshot_changed') {
          reload = true;
        } else if (error instanceof ChatSessionError && error.status === 404) {
          if (!hasConversationRef.current) {
            applyState((previous) => ({
              ...previous,
              messages: [],
              viewCheckpointId: '',
              defaultHeadId: null,
              selectedHeadId: null,
              ephemeral: null,
              loaded: true,
              loading: false,
              pendingAdmission: false,
            }));
            return 'missing';
          }
          onMissingThreadRef.current?.();
          applyState((previous) => settlePendingAdmission({
            ...previous,
            loading: false,
            ephemeral: null,
          }));
          return 'missing';
        } else {
          applyState((previous) => settlePendingAdmission({
            ...previous,
            loading: false,
            ephemeral: null,
            failure: failureFor(error),
          }));
          return 'failed';
        }
      }
      if (reload) {
        if (attempt === MAX_SNAPSHOT_RELOADS) {
          applyState((previous) => settlePendingAdmission({
            ...previous,
            loading: false,
            ephemeral: null,
            failure: { kind: 'snapshot_changed' },
          }));
          return 'snapshot_changed';
        }
        continue;
      }
      if (viewCheckpointId === null) {
        applyState((previous) => settlePendingAdmission({
          ...previous,
          loading: false,
          ephemeral: null,
          failure: { kind: 'failed' },
        }));
        return 'failed';
      }
      applyState((previous) => {
        const previousSelected = previous.selectedHeadId;
        const previousSelectedAcceptedId = previousSelected === null || previous.pendingAdmission
          ? previousSelected
          : acceptedIdForViewId(viewAliasesRef.current, previousSelected);
        const stillExists = !loadOptions.resetSelection
          && previousSelectedAcceptedId !== null
          && collected.some((message) => message.message_id === previousSelectedAcceptedId);
        return {
          ...previous,
          messages: collected,
          viewCheckpointId,
          defaultHeadId,
          selectedHeadId: stillExists ? previousSelected : defaultHeadId,
          loaded: true,
          loading: false,
          pendingAdmission: false,
          ephemeral: null,
          streamNonce: previous.streamNonce + 1,
        };
      });
      hasConversationRef.current = true;
      return 'loaded';
    }
    return 'failed';
  }, [applyState, clients, threadId]);

  // Initial history load (a brand-new draft has no server conversation yet).
  useEffect(() => {
    if (!hasConversationRef.current) {
      applyState((previous) => ({ ...previous, loaded: true, loading: false }));
      return;
    }
    void loadHistory({ resetSelection: true });
  }, [applyState, loadHistory]);

  const requestStop = useCallback(async (replyId: string): Promise<void> => {
    if (stopInFlightRef.current) return;
    stopInFlightRef.current = true;
    applyState((previous) => ({ ...previous, stopState: 'stopping' }));
    try {
      // Stop POST first; only the server's terminal answer ends the local read.
      // Stop never cancels an accepted Service effect.
      const receipt = await clients.messages.stopReply(replyId);
      applyState((previous) => {
        const merged = applyReplyView(previous.messages, {
          reply_id: receipt.reply_id,
          conversation_id: receipt.conversation_id,
          message: receipt.message,
        });
        return {
          ...previous,
          messages: merged.applied ? merged.messages : previous.messages,
          stopState: 'idle',
          failure: { kind: 'none' },
        };
      });
      await loadHistory({ resetSelection: false });
    } catch (error) {
      applyState((previous) => ({ ...previous, stopState: 'failed', failure: failureFor(error) }));
    } finally {
      stopInFlightRef.current = false;
    }
  }, [applyState, clients, loadHistory]);

  const handleNew = useCallback(async (message: AppendMessage): Promise<void> => {
    pendingStopRef.current = false;
    admittedReplyIdRef.current = null;
    const parts = partsFromAppend(message);
    const previousSelected = stateRef.current.selectedHeadId;
    // Only an accepted complete assistant message is a completed-memory
    // checkpoint; anything else is an explicit root send from the baseline.
    const parentId = completedAssistantParent(
      stateRef.current.messages,
      message.parentId === null || message.parentId === undefined
        ? message.parentId
        : acceptedIdForViewId(viewAliasesRef.current, message.parentId),
    );
    const identity = intentIdentity('send', parentId, parts);
    const key = requestKeyForIntent(identity);
    const optimisticId = `${OPTIMISTIC_MESSAGE_PREFIX}${key}`;
    const optimisticAssistantId = `${OPTIMISTIC_ASSISTANT_PREFIX}${key}`;
    const optimistic: ChatMessageView = {
      message_id: optimisticId,
      parent_id: parentId,
      role: 'user',
      status: 'complete',
      parts,
      version: 0,
      reply_id: null,
      created_at: new Date().toISOString(),
      terminal_at: null,
      error_code: null,
    };
    // Stage the pre-receipt fence and invalidate every read that began before
    // the send. The working assistant itself lives only in the projection.
    pendingReceiptRef.current = true;
    deferredRevalidationRef.current = false;
    loadGeneration.current += 1;
    applyState((previous) => ({
      ...previous,
      messages: [...previous.messages, optimistic],
      selectedHeadId: optimisticId,
      pendingAdmission: true,
      failure: { kind: 'none' },
      stopState: 'idle',
      ephemeral: null,
      dismissedReplyFailureHeadId: null,
    }));
    try {
      const receipt = await withTransportRetry(() => clients.messages.postMessage(threadId, { parentId, parts }, key));
      // Bind both view aliases synchronously at the receipt, before draft
      // promotion, Stop or any accepted-history publication. An accepted id
      // that is already rendered (duplicate/lost-ACK replay) is never renamed
      // backwards and never receives an alias; its existing rows stay stable.
      const alreadyRendered = stateRef.current.messages.some((entry) =>
        entry.message_id === receipt.user_message_id
        || entry.message_id === receipt.assistant_message_id);
      if (!alreadyRendered) {
        rememberMessageViewAlias(viewAliasesRef.current, receipt.user_message_id, optimisticId);
        rememberMessageViewAlias(viewAliasesRef.current, receipt.assistant_message_id, optimisticAssistantId);
      }
      // Lift the fence and invalidate every read that began before the receipt.
      pendingReceiptRef.current = false;
      receiptEpochRef.current += 1;
      loadGeneration.current += 1;
      deferredRevalidationRef.current = false;
      admittedReplyIdRef.current = receipt.reply_id;
    } catch (error) {
      pendingStopRef.current = false;
      admittedReplyIdRef.current = null;
      pendingReceiptRef.current = false;
      const shouldRevalidate = deferredRevalidationRef.current && hasConversationRef.current;
      deferredRevalidationRef.current = false;
      if (settlesRequestKey(error)) settleIntent(identity);
      applyState((previous) => ({
        ...previous,
        messages: previous.messages.filter((entry) => entry.message_id !== optimisticId),
        selectedHeadId: previousSelected ?? previous.defaultHeadId,
        pendingAdmission: false,
        loading: false,
        stopState: 'idle',
        failure: failureFor(error),
      }));
      // A refresh/reconnect requested while the fence was up was deferred; run
      // its coalesced revalidation now that the fence is lifted so prior
      // accepted content and card truth are not stranded.
      if (shouldRevalidate) void loadHistory({ resetSelection: false });
      throw asNotSent(error);
    }
    settleIntent(identity);
    const wasDraft = !hasConversationRef.current;
    hasConversationRef.current = true;
    // The admission receipt is the durable boundary for a draft: persist the
    // selected list-backed thread and clear the active draft BEFORE awaiting
    // the accepted history read. If that read fails, is superseded, or the user
    // reloads while it is in flight, reload must land on the thread rather than
    // restoring the old draft identity with its request key already settled.
    if (wasDraft) onAdmittedRef.current?.();
    if (pendingStopRef.current) {
      // Stop was clicked before the receipt named the reply. The receipt is the
      // first point a durable Stop POST can be addressed, so send it now.
      pendingStopRef.current = false;
      const replyId = admittedReplyIdRef.current;
      if (replyId !== null) await requestStop(replyId);
    }
    // The receipt: keep the optimistic echo and the runtime's typing placeholder
    // until the accepted snapshot read lands. `loadHistory` installs the accepted
    // user/assistant messages (and clears ephemeral) in one state update; only
    // then drop the temporary echo / pendingAdmission, so the assistant bubble
    // never disappears between optimistic and accepted history.
    const requestGeneration = loadGeneration.current + 1;
    const outcome = await loadHistory({ resetSelection: true });
    if (outcome === 'loaded') return;
    // A newer read owns the state now. Its own terminal handler settles the
    // pending admission; a stale post-send load must not touch selectedHeadId,
    // messages, defaultHeadId, ephemeral or any other newer state.
    if (outcome === 'deferred' || outcome === 'superseded'
      || loadGeneration.current !== requestGeneration) return;
    applyState((previous) => {
      const messages = previous.messages.filter((entry) => entry.message_id !== optimisticId);
      return {
        ...previous,
        messages,
        selectedHeadId: previousSelected ?? previous.defaultHeadId,
        pendingAdmission: false,
      };
    });
  }, [applyState, clients, intentIdentity, loadHistory, requestStop, threadId]);

  const handleEdit = useCallback(async (message: AppendMessage): Promise<void> => {
    const sourceId = message.sourceId;
    if (typeof sourceId !== 'string' || sourceId === '') throw new Error('Edit is missing its source message');
    const target = userMessageTargetForEdit(
      stateRef.current.messages,
      acceptedIdForViewId(viewAliasesRef.current, sourceId),
    );
    if (target === null) {
      applyState((previous) => ({ ...previous, failure: { kind: 'failed' } }));
      throw new Error('Edit target is not an accepted user message');
    }
    const parts = partsFromAppend(message);
    const identity = intentIdentity('edit', target, parts);
    const key = requestKeyForIntent(identity);
    try {
      await withTransportRetry(() => clients.messages.editMessage(threadId, target, parts, key));
    } catch (error) {
      if (settlesRequestKey(error)) settleIntent(identity);
      applyState((previous) => ({ ...previous, failure: failureFor(error) }));
      throw asNotSent(error);
    }
    settleIntent(identity);
    applyState((previous) => ({ ...previous, failure: { kind: 'none' }, stopState: 'idle' }));
    await loadHistory({ resetSelection: true });
  }, [applyState, clients, intentIdentity, loadHistory, threadId]);

  const handleReload = useCallback(async (
    parentId: string | null,
    config: { readonly sourceId?: string | null },
  ): Promise<void> => {
    void parentId;
    const sourceId = config.sourceId === null || config.sourceId === undefined
      ? config.sourceId
      : acceptedIdForViewId(viewAliasesRef.current, config.sourceId);
    const target = userMessageTargetForReload(stateRef.current.messages, sourceId);
    if (target === null) {
      applyState((previous) => ({ ...previous, failure: { kind: 'failed' } }));
      return;
    }
    const identity = intentIdentity('reload', target, []);
    const key = requestKeyForIntent(identity);
    try {
      await withTransportRetry(() => clients.messages.reloadMessage(threadId, target, key));
    } catch (error) {
      if (settlesRequestKey(error)) settleIntent(identity);
      // The runtime's Reload button invokes startRun without a catch; surface
      // the typed failure here and keep the prior repository intact rather than
      // leaving an unhandled rejection on the page.
      applyState((previous) => ({ ...previous, failure: failureFor(error) }));
      return;
    }
    settleIntent(identity);
    applyState((previous) => ({ ...previous, failure: { kind: 'none' }, stopState: 'idle' }));
    await loadHistory({ resetSelection: true });
  }, [applyState, clients, intentIdentity, loadHistory, threadId]);

  const handleCancel = useCallback(async (): Promise<void> => {
    const active = findActiveReply(stateRef.current.messages);
    if (active !== null) {
      await requestStop(active.replyId);
      return;
    }
    if (!stateRef.current.pendingAdmission) return;
    const admittedReplyId = admittedReplyIdRef.current;
    if (admittedReplyId !== null) {
      await requestStop(admittedReplyId);
      return;
    }
    // The receipt has not named a reply yet. Queue one explicit Stop; handleNew
    // sends it immediately after the receipt and clears it on a definite refusal.
    pendingStopRef.current = true;
    applyState((previous) => ({ ...previous, stopState: 'stopping' }));
  }, [applyState, requestStop]);

  const activeReply = useMemo(() => findActiveReply(state.messages), [state.messages]);
  const activeReplyId = state.loaded ? activeReply?.replyId ?? null : null;
  const isRunning = activeReply !== null || state.pendingAdmission;
  const failedReplyHead = failedReplyHeadId(state, viewAliasesRef.current);
  const visibleFailure: ChatFailure = state.failure.kind !== 'none'
    ? state.failure
    : failedReplyHead !== null && state.dismissedReplyFailureHeadId !== failedReplyHead
      ? REPLY_FAILURE
      : state.failure;
  const actionableMessageIds = useMemo<ReadonlySet<string>>(() => {
    const ids = new Set<string>();
    if (state.defaultHeadId === null) return ids;
    const byId = new Map(state.messages.map((message) => [message.message_id, message]));
    let current = byId.get(state.defaultHeadId);
    while (current !== undefined && !ids.has(current.message_id)) {
      ids.add(current.message_id);
      current = current.parent_id === null ? undefined : byId.get(current.parent_id);
    }
    return ids;
  }, [state.messages, state.defaultHeadId]);

  // One ephemeral fetch SSE subscription per active reply. It is never the
  // durable authority: deltas/tools live only in `state.ephemeral`, every
  // reconnect first re-reads accepted history, and `done` (sent only after the
  // terminal visible pointer commit) triggers that accepted re-read as well.
  useEffect(() => {
    if (activeReplyId === null) return undefined;
    let cancelled = false;
    const controller = new AbortController();
    const activeId = activeReplyId;
    const run = async (): Promise<void> => {
      let attempt = 0;
      let statusRequestedReload = false;
      while (!cancelled) {
        let outcome: ChatStreamOutcome | null = null;
        try {
          outcome = await clients.messages.streamReply(activeId, {
            signal: controller.signal,
            onSnapshot: (view) => {
              if (cancelled) return;
              applyState((previous) => {
                const merged = applyReplyView(previous.messages, view);
                return {
                  ...previous,
                  messages: merged.applied ? merged.messages : previous.messages,
                  ephemeral: null,
                };
              });
            },
            onStatus: (event) => {
              if (cancelled) return;
              applyState((previous) => ({
                ...previous,
                messages: applyCommittedStatus(previous.messages, event.reply_id, event.status),
              }));
              if (isTerminalAssistantStatus(event.status) && !statusRequestedReload) {
                statusRequestedReload = true;
                void loadHistory({ resetSelection: false });
              }
            },
            onDelta: (event) => {
              if (cancelled) return;
              applyState((previous) => {
                const base = previous.ephemeral?.replyId === event.reply_id
                  ? previous.ephemeral
                  : { replyId: event.reply_id, text: '', tools: [], events: [] };
                const events: readonly EphemeralStreamEvent[] = base.events ?? [
                  ...base.tools.map((tool): EphemeralStreamEvent => ({ type: 'tool', tool })),
                  ...(base.text === '' ? [] : [{ type: 'text' as const, text: base.text }]),
                ];
                const last = events.at(-1);
                const nextEvents: readonly EphemeralStreamEvent[] = last?.type === 'text'
                  ? [...events.slice(0, -1), { type: 'text', text: last.text + event.text }]
                  : [...events, { type: 'text', text: event.text }];
                return {
                  ...previous,
                  ephemeral: { ...base, text: base.text + event.text, events: nextEvents },
                };
              });
            },
            onTool: (event) => {
              if (cancelled) return;
              applyState((previous) => {
                const base = previous.ephemeral?.replyId === event.reply_id
                  ? previous.ephemeral
                  : { replyId: event.reply_id, text: '', tools: [], events: [] };
                const events: readonly EphemeralStreamEvent[] = base.events ?? [
                  ...base.tools.map((tool): EphemeralStreamEvent => ({ type: 'tool', tool })),
                  ...(base.text === '' ? [] : [{ type: 'text' as const, text: base.text }]),
                ];
                const tools = [...base.tools];
                const index = tools.findIndex((tool) => tool.tool_call_id === event.tool_call_id);
                const existing = index >= 0 ? tools[index] : undefined;
                const nextTool = {
                  tool_call_id: event.tool_call_id,
                  name: event.name,
                  done: event.phase === 'end',
                  ok: event.phase === 'end' ? event.ok : null,
                  ...(event.images === undefined ? {} : { images: event.images }),
                  ...(event.subagent_type !== undefined
                    ? { subagent_type: event.subagent_type }
                    : existing?.subagent_type === undefined ? {} : { subagent_type: existing.subagent_type }),
                  ...(event.title !== undefined
                    ? { title: event.title }
                    : existing?.title === undefined ? {} : { title: existing.title }),
                  ...(event.description !== undefined
                    ? { description: event.description }
                    : existing?.description === undefined ? {} : { description: existing.description }),
                };
                if (index >= 0) tools[index] = nextTool;
                else tools.push(nextTool);
                let replaced = false;
                const nextEvents = events.map((entry): EphemeralStreamEvent => {
                  if (entry.type === 'tool' && entry.tool.tool_call_id === event.tool_call_id) {
                    replaced = true;
                    return { type: 'tool', tool: nextTool };
                  }
                  return entry;
                });
                if (!replaced) nextEvents.push({ type: 'tool', tool: nextTool });
                return { ...previous, ephemeral: { ...base, tools, events: nextEvents } };
              });
            },
            onTaskActivity: (event) => {
              if (cancelled || !taskActivityEnabled) return;
              applyState((previous) => {
                const base = previous.ephemeral?.replyId === event.reply_id
                  ? previous.ephemeral
                  : {
                      replyId: event.reply_id,
                      text: '',
                      tools: [],
                      events: [] as readonly EphemeralStreamEvent[],
                      taskActivities: [] as readonly EphemeralTaskActivity[],
                    };
                const current = base.taskActivities ?? [];
                const index = current.findIndex((entry) => entry.activity_id === event.activity_id);
                if (index >= 0) {
                  const existing = current[index]!;
                  const nextEntry: EphemeralTaskActivity = {
                    ...existing,
                    ...event,
                    // A late duplicate running hint must not regress a terminal row.
                    state: existing.state !== 'running' && event.state === 'running'
                      ? existing.state
                      : event.state,
                  };
                  const next = [...current];
                  next[index] = nextEntry;
                  return { ...previous, ephemeral: { ...base, taskActivities: next } };
                }
                const taskCount = current.filter((entry) => entry.task_id === event.task_id).length;
                if (taskCount >= 16 || current.length >= 64) return previous;
                const nextEntry: EphemeralTaskActivity = {
                  task_id: event.task_id,
                  activity_id: event.activity_id,
                  tool_name: event.tool_name,
                  state: event.state,
                  order: event.order,
                  ...(event.subagent_type === undefined ? {} : { subagent_type: event.subagent_type }),
                  ...(event.description === undefined ? {} : { description: event.description }),
                };
                return {
                  ...previous,
                  ephemeral: { ...base, taskActivities: [...current, nextEntry] },
                };
              });
            },
            onDone: () => {
              // `done` is only sent after the accepted visible pointer commit;
              // the accepted re-read after the stream ends is what is rendered.
            },
          });
        } catch (error) {
          if (cancelled || controller.signal.aborted) return;
          if (error instanceof ChatSessionError && error.status === 400) {
            applyState((previous) => ({ ...previous, failure: failureFor(error) }));
            return;
          }
          if (error instanceof ChatSessionError && error.status === 404) {
            await loadHistory({ resetSelection: false });
            return;
          }
        }
        if (cancelled) return;
        if (outcome === 'done') {
          // `loadHistory` applies the accepted terminal message and clears the
          // ephemeral text in the same state update. Keep the streamed text on
          // screen meanwhile: clearing it before the accepted read is exactly
          // the terminal handoff flash.
          await loadHistory({ resetSelection: false });
          return;
        }
        // The stream ended or dropped without `done`: re-read the accepted
        // snapshot (dropping all ephemeral text/tools) and then reconnect.
        await loadHistory({ resetSelection: false });
        if (cancelled) return;
        attempt += 1;
        await sleep(Math.min(500 * (2 ** Math.min(attempt, 4)), 8_000));
      }
    };
    void run();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [activeReplyId, applyState, clients, loadHistory, state.streamNonce, taskActivityEnabled]);

  useEffect(() => {
    onRunningChangeRef.current?.(isRunning);
  }, [isRunning]);

  const items = useMemo<readonly ChatBranchableItem[]>(() => {
    // Convert accepted messages with accepted ids first (so action source ids
    // and SSE matching stay accepted-id based), then move only each item's
    // message id and parent link into view-id space.
    const acceptedItems = toBranchableItems(state.messages, state.ephemeral);
    const aliasedItems = withBranchableViewAliases(acceptedItems, viewAliasesRef.current);
    if (!state.pendingAdmission) return aliasedItems;
    const optimisticUserId = pendingOptimisticUserId(state.messages);
    const assistantViewId = pendingAssistantViewIdFor(state.messages);
    if (optimisticUserId === null || assistantViewId === null) return aliasedItems;
    const optimisticUser = state.messages.find((message) => message.message_id === optimisticUserId);
    if (optimisticUser === undefined) return aliasedItems;
    // The working assistant is projection-only: it is never added to
    // state.messages. Its tail position makes the pinned runtime's
    // hasUpcomingMessage false, so the runtime creates no placeholder of its own.
    return [
      ...aliasedItems,
      optimisticAssistantItem(assistantViewId, optimisticUserId, optimisticUser.created_at),
    ];
  }, [state.messages, state.ephemeral, state.pendingAdmission]);
  const selectedViewCandidate = state.selectedHeadId === null
    ? null
    : viewIdForAcceptedId(viewAliasesRef.current, state.selectedHeadId);
  const defaultViewHeadId = state.defaultHeadId === null
    ? null
    : viewIdForAcceptedId(viewAliasesRef.current, state.defaultHeadId);
  const pendingAssistantViewId = state.pendingAdmission
    ? pendingAssistantViewIdFor(state.messages)
    : null;
  // While a send is pending the repository head is the deterministic working
  // assistant view id; otherwise it is the existing selected/default head
  // projected through the aliases.
  const selectedHeadId = pendingAssistantViewId !== null
    && items.some((item) => item.message.id === pendingAssistantViewId)
    ? pendingAssistantViewId
    : selectedViewCandidate !== null
      && items.some((item) => item.message.id === selectedViewCandidate)
      ? selectedViewCandidate
      : defaultViewHeadId;
  const messageRepository = useMemo(
    () => ExportedMessageRepository.fromBranchableArray(items, {
      headId: selectedHeadId ?? undefined,
    }),
    [items, selectedHeadId],
  );
  const setMessages = useCallback((): void => {
    // View state only: branch switching is local and never a persisted write.
  }, []);

  const adapter = useMemo<ExternalStoreAdapter>(() => {
    const next: ExternalStoreAdapter = {
      messageRepository,
      setMessages,
      isLoading: state.loading && hasConversationRef.current,
      isRunning,
      isSendDisabled: state.loading || blocksSend(visibleFailure),
      onNew: handleNew,
      onEdit: handleEdit,
      onReload: handleReload,
      onCancel: handleCancel,
      unstable_onBranchChange: (event: ExternalStoreBranchChange) => {
        applyState((previous) => ({
          ...previous,
          selectedHeadId: event.headId,
          dismissedReplyFailureHeadId: null,
        }));
      },
      adapters: {
        ...(imageInputAvailable && attachmentAdapter !== null ? { attachments: attachmentAdapter } : {}),
      },
      suggestions: suggestions.map((suggestion) => ({
        title: suggestion.title,
        prompt: suggestion.prompt,
      })),
    };
    return next;
  }, [
    imageInputAvailable,
    attachmentAdapter,
    applyState,
    handleCancel,
    handleEdit,
    handleNew,
    handleReload,
    isRunning,
    messageRepository,
    setMessages,
    visibleFailure,
    state.loading,
    suggestions,
  ]);

  const runtime = useExternalStoreRuntime(adapter);

  useEffect(() => {
    onRuntimeRef.current?.(runtime);
  }, [runtime]);

  // Session-layer memory-only composer draft: restore once, then report edits.
  const composerApplied = useRef(false);
  useEffect(() => {
    if (composerApplied.current) return;
    composerApplied.current = true;
    const initial = options.initialComposerText;
    if (initial !== undefined && initial !== '') runtime.thread.composer.setText(initial);
  }, [options.initialComposerText, runtime]);
  useEffect(() => {
    if (options.onComposerTextChange === undefined) return undefined;
    const onChange = options.onComposerTextChange;
    return runtime.thread.composer.subscribe(() => {
      onChange(runtime.thread.composer.getState().text);
    });
  }, [options.onComposerTextChange, runtime]);

  const clearFailure = useCallback((): void => {
    applyState((previous) => {
      const replyHead = failedReplyHeadId(previous, viewAliasesRef.current);
      const nextFailure = previous.failure.kind === 'none' ? previous.failure : { kind: 'none' as const };
      if (replyHead === null) {
        return previous.failure.kind === 'none' && previous.dismissedReplyFailureHeadId === null
          ? previous
          : { ...previous, failure: nextFailure, dismissedReplyFailureHeadId: null };
      }
      return { ...previous, failure: nextFailure, dismissedReplyFailureHeadId: replyHead };
    });
  }, [applyState]);
  const reconnect = useCallback((): void => {
    applyState((previous) => ({ ...previous, failure: { kind: 'none' }, loading: true }));
    void loadHistory({ resetSelection: false });
  }, [applyState, loadHistory]);
  const refreshHistory = useCallback((): void => {
    void loadHistory({ resetSelection: false });
  }, [loadHistory]);

  return {
    runtime,
    isRunning,
    failure: visibleFailure,
    stopState: state.stopState,
    loaded: state.loaded,
    actionableMessageIds,
    clearFailure,
    reconnect,
    refreshHistory,
  };
}

export type { ChatThreadSummary };
