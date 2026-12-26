// The #554 conversation host: one REST history/paging load, the admission
// callbacks, one fetch SSE reply subscription and the real pinned
// `useExternalStoreRuntime` adapter.
//
// The server owns history, status, reply IDs and branch parentage; Service owns
// action state. This hook owns only the live view repository, the locally
// selected head and the optimistic user echo that lives until the 201 receipt.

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
  type ThreadMessageLike,
} from '@assistant-ui/react';

import {
  ChatSessionError,
  type ChatMessagePage,
  type ChatMessagePart,
  type ChatMessageView,
  type ChatThreadSummary,
} from '../../lib/chat/chat-session-api';
import type { ChatMessagesClient } from '../../lib/chat/chat-session-api';
import {
  ActionApiError,
  actionViewFromErrorBody,
  highestGateToRepair,
  type ActionView,
  type OpenActionSummary,
  type ServiceActionsClient,
} from '../../lib/chat/actions-api';
import type { ChatImageService } from '../../lib/chat/image-service';
import { failureFor, type ChatFailure } from '../../lib/chat/failure';
import {
  actionReferences,
  applyReplyView,
  findActiveReply,
  toBranchableItems,
} from '../../lib/chat/messages';
import type { VtoSelectionRequest } from '../../lib/chat/vto-selection';

export interface StylistConversationClients {
  readonly messages: ChatMessagesClient;
  readonly actions: ServiceActionsClient;
  readonly images: ChatImageService;
}

export type StopState = 'idle' | 'stopping' | 'failed';

export interface StylistConversationState {
  readonly messages: readonly ChatMessageView[];
  readonly snapshotSeq: string;
  readonly defaultHeadId: string | null;
  readonly selectedHeadId: string | null;
  readonly loaded: boolean;
  readonly loading: boolean;
  readonly failure: ChatFailure;
  readonly stopState: StopState;
  readonly actionsRefreshKey: number;
  readonly pendingAdmission: boolean;
}

const INITIAL_STATE: StylistConversationState = {
  messages: [],
  snapshotSeq: '0',
  defaultHeadId: null,
  selectedHeadId: null,
  loaded: false,
  loading: true,
  failure: { kind: 'none' },
  stopState: 'idle',
  actionsRefreshKey: 0,
  pendingAdmission: false,
};

function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, milliseconds));
}

function newIdempotencyKey(): string {
  return crypto.randomUUID().toLowerCase();
}

/** A transport retry reuses the exact same Idempotency-Key and body. */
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
  readonly actionsRefreshKey: number;
  readonly loaded: boolean;
  readonly clearFailure: () => void;
  readonly reconnect: () => void;
  readonly refreshActions: () => void;
  readonly sendSelectionChoice: (selection: VtoSelectionRequest, parentMessageId: string) => Promise<void>;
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
  const stateRef = useRef(state);
  const applyState = useCallback((updater: (previous: StylistConversationState) => StylistConversationState): void => {
    const previous = stateRef.current;
    const next = updater(previous);
    if (next === previous) return;
    stateRef.current = next;
    setState(next);
  }, []);

  const hasConversationRef = useRef(!options.isDraft);
  const loadGeneration = useRef(0);
  const onMissingThreadRef = useRef(options.onMissingThread);
  const onAdmittedRef = useRef(options.onAdmitted);
  const onRunningChangeRef = useRef(options.onRunningChange);
  const onRuntimeRef = useRef(options.onRuntime);
  const onComposerTextChangeRef = useRef(options.onComposerTextChange);
  useEffect(() => {
    onMissingThreadRef.current = options.onMissingThread;
    onAdmittedRef.current = options.onAdmitted;
    onRunningChangeRef.current = options.onRunningChange;
    onRuntimeRef.current = options.onRuntime;
    onComposerTextChangeRef.current = options.onComposerTextChange;
  });

  /**
   * Owner-request-driven activation repair: read each referenced Service
   * action, then activate only the highest-`gate_seq` registered reference of
   * the conversation with the Client's own bearer and the message's approval id.
   * The repair is all-or-nothing per conversation: one unreadable ActionView
   * could hide a higher gate_seq reference, so a failed read skips every
   * `/activate` call in this pass. A later owner history read retries the check.
   * Nothing is stored; without an owner request the registered row expires.
   */
  const repairActions = useCallback(async (messages: readonly ChatMessageView[]): Promise<void> => {
    const references = actionReferences(messages);
    if (references.length === 0) return;
    const unique = [...new Map(references.map((reference) => [reference.actionId, reference])).values()];
    const views = new Map<string, ActionView>();
    let unresolvedRead = false;
    await Promise.all(unique.map(async (reference) => {
      try {
        views.set(reference.actionId, await clients.actions.getAction(reference.actionId));
      } catch {
        unresolvedRead = true;
      }
    }));
    if (unresolvedRead || views.size === 0) return;
    const target = highestGateToRepair(unique, views);
    if (target !== null) {
      try {
        await clients.actions.activate(target.actionId, target.approvalId, target.sourceMessageId);
      } catch (error) {
        if (error instanceof ActionApiError) {
          const current = actionViewFromErrorBody(error.body);
          if (current !== null) views.set(target.actionId, current);
        }
      }
    }
    applyState((previous) => ({ ...previous, actionsRefreshKey: previous.actionsRefreshKey + 1 }));
  }, [applyState, clients]);

  /** Reads every page of the conversation before one branchable repository is built. */
  const loadHistory = useCallback(async (loadOptions: { readonly resetSelection: boolean }): Promise<boolean> => {
    const generation = loadGeneration.current + 1;
    loadGeneration.current = generation;
    const collected: ChatMessageView[] = [];
    let after: string | null = null;
    let first: ChatMessagePage | null = null;
    try {
      for (;;) {
        const page = await clients.messages.listMessagePage(threadId, { after, limit: 100 });
        if (generation !== loadGeneration.current) return false;
        if (first === null) first = page;
        collected.push(...page.messages);
        if (page.next_cursor === null || page.next_cursor === after) break;
        after = page.next_cursor;
      }
    } catch (error) {
      if (generation !== loadGeneration.current) return false;
      if (error instanceof ChatSessionError && error.status === 404) {
        if (!hasConversationRef.current) {
          applyState((previous) => ({
            ...previous,
            messages: [],
            defaultHeadId: null,
            selectedHeadId: null,
            loaded: true,
            loading: false,
          }));
          return false;
        }
        onMissingThreadRef.current?.();
        applyState((previous) => ({ ...previous, loading: false }));
        return false;
      }
      applyState((previous) => ({
        ...previous,
        loading: false,
        failure: failureFor(error),
      }));
      return false;
    }
    const defaultHeadId = first?.default_head_id ?? null;
    applyState((previous) => ({
      ...previous,
      messages: collected,
      snapshotSeq: first?.snapshot_seq ?? '0',
      defaultHeadId,
      selectedHeadId: loadOptions.resetSelection || previous.selectedHeadId === null
        ? defaultHeadId
        : previous.selectedHeadId,
      loaded: true,
      loading: false,
      actionsRefreshKey: previous.actionsRefreshKey + 1,
    }));
    hasConversationRef.current = true;
    void repairActions(collected);
    return true;
  }, [applyState, clients, repairActions, threadId]);

  // Initial history load (a brand-new draft has no server conversation yet).
  useEffect(() => {
    if (!hasConversationRef.current) {
      applyState((previous) => ({ ...previous, loaded: true, loading: false }));
      return;
    }
    void loadHistory({ resetSelection: true });
  }, [applyState, loadHistory]);

  const handleNew = useCallback(async (message: AppendMessage): Promise<void> => {
    const parts = partsFromAppend(message);
    const key = newIdempotencyKey();
    const parentId = message.parentId;
    const previousSelected = stateRef.current.selectedHeadId;
    const optimisticId = `optimistic:${key}`;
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
    // Runtime-only optimistic echo; the runtime adds its own local assistant
    // placeholder because isRunning is true while the admission is in flight.
    applyState((previous) => ({
      ...previous,
      messages: [...previous.messages, optimistic],
      selectedHeadId: optimisticId,
      pendingAdmission: true,
      failure: { kind: 'none' },
      stopState: 'idle',
    }));
    try {
      await withTransportRetry(() => clients.messages.postMessage(threadId, { parentId, parts }, key));
    } catch (error) {
      applyState((previous) => ({
        ...previous,
        messages: previous.messages.filter((entry) => entry.message_id !== optimisticId),
        selectedHeadId: previousSelected ?? previous.defaultHeadId,
        pendingAdmission: false,
        failure: failureFor(error),
      }));
      throw asNotSent(error);
    }
    const wasDraft = !hasConversationRef.current;
    hasConversationRef.current = true;
    // The 201 receipt: drop the temporary echo and rebuild from the server tree.
    applyState((previous) => ({
      ...previous,
      messages: previous.messages.filter((entry) => entry.message_id !== optimisticId),
      selectedHeadId: previous.defaultHeadId,
      pendingAdmission: false,
    }));
    if (wasDraft) onAdmittedRef.current?.();
    await loadHistory({ resetSelection: true });
  }, [applyState, clients, loadHistory, threadId]);

  const handleEdit = useCallback(async (message: AppendMessage): Promise<void> => {
    const sourceId = message.sourceId;
    if (typeof sourceId !== 'string' || sourceId === '') throw new Error('Edit is missing its source message');
    const key = newIdempotencyKey();
    try {
      await withTransportRetry(() => clients.messages.editMessage(threadId, sourceId, partsFromAppend(message), key));
    } catch (error) {
      applyState((previous) => ({ ...previous, failure: failureFor(error) }));
      throw asNotSent(error);
    }
    applyState((previous) => ({ ...previous, failure: { kind: 'none' }, stopState: 'idle' }));
    await loadHistory({ resetSelection: true });
  }, [applyState, clients, loadHistory, threadId]);

  const handleReload = useCallback(async (
    parentId: string | null,
    config: { readonly sourceId?: string | null },
  ): Promise<void> => {
    void parentId;
    const sourceId = config.sourceId;
    if (typeof sourceId !== 'string' || sourceId === '') throw new Error('Reload is missing config.sourceId');
    const key = newIdempotencyKey();
    try {
      await withTransportRetry(() => clients.messages.reloadMessage(threadId, sourceId, key));
    } catch (error) {
      // The runtime's Reload button invokes startRun without a catch; surface
      // the typed failure here and keep the prior repository intact rather than
      // leaving an unhandled rejection on the page.
      applyState((previous) => ({ ...previous, failure: failureFor(error) }));
      return;
    }
    applyState((previous) => ({ ...previous, failure: { kind: 'none' }, stopState: 'idle' }));
    await loadHistory({ resetSelection: true });
  }, [applyState, clients, loadHistory, threadId]);

  const handleCancel = useCallback(async (): Promise<void> => {
    const active = findActiveReply(stateRef.current.messages);
    if (active === null) return;
    applyState((previous) => ({ ...previous, stopState: 'stopping' }));
    try {
      // Stop POST first; only the server's terminal answer ends the local read.
      const view = await clients.messages.stopReply(active.replyId);
      applyState((previous) => {
        const merged = applyReplyView(previous.messages, view);
        return {
          ...previous,
          messages: merged.applied ? merged.messages : previous.messages,
          stopState: 'idle',
          failure: { kind: 'none' },
        };
      });
      await loadHistory({ resetSelection: true });
    } catch (error) {
      applyState((previous) => ({ ...previous, stopState: 'failed', failure: failureFor(error) }));
    }
  }, [applyState, clients, loadHistory]);

  const sendSelectionChoice = useCallback(async (
    selection: VtoSelectionRequest,
    parentMessageId: string,
  ): Promise<void> => {
    const payload = selection.mode === 'outfit'
      ? { outfit_id: selection.outfit_id }
      : { wearable_item_ids: [...selection.wearable_item_ids] };
    const parts: ChatMessagePart[] = [{ type: 'selection_choice', kind: 'vto.start', payload }];
    const key = newIdempotencyKey();
    try {
      await withTransportRetry(() => clients.messages.postMessage(
        threadId,
        { parentId: parentMessageId, parts },
        key,
      ));
    } catch (error) {
      applyState((previous) => ({ ...previous, failure: failureFor(error) }));
      throw error;
    }
    applyState((previous) => ({ ...previous, failure: { kind: 'none' }, stopState: 'idle' }));
    await loadHistory({ resetSelection: true });
  }, [applyState, clients, loadHistory, threadId]);

  const activeReply = useMemo(() => findActiveReply(state.messages), [state.messages]);
  const activeReplyId = state.loaded ? activeReply?.replyId ?? null : null;
  const isRunning = activeReply !== null || state.pendingAdmission;

  // One fetch SSE subscription per active reply. A reconnect is a new GET
  // (its first event is a full snapshot); there is no Last-Event-ID or replay.
  useEffect(() => {
    if (activeReplyId === null) return undefined;
    let cancelled = false;
    const controller = new AbortController();
    const run = async (): Promise<void> => {
      let attempt = 0;
      while (!cancelled) {
        let outcome: 'terminal' | 'ended' | null = null;
        try {
          outcome = await clients.messages.streamReply(activeReplyId, {
            signal: controller.signal,
            onView: (view) => {
              applyState((previous) => {
                const merged = applyReplyView(previous.messages, view);
                return merged.applied ? { ...previous, messages: merged.messages } : previous;
              });
            },
          });
        } catch (error) {
          if (cancelled || controller.signal.aborted) return;
          if (error instanceof ChatSessionError && error.status === 400) {
            applyState((previous) => ({ ...previous, failure: failureFor(error) }));
            return;
          }
          if (error instanceof ChatSessionError && error.status === 404) {
            await loadHistory({ resetSelection: true });
            return;
          }
        }
        if (cancelled) return;
        if (outcome === 'terminal') {
          await loadHistory({ resetSelection: true });
          return;
        }
        attempt += 1;
        await sleep(Math.min(500 * (2 ** Math.min(attempt, 4)), 8_000));
      }
    };
    void run();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [activeReplyId, applyState, clients, loadHistory]);

  useEffect(() => {
    onRunningChangeRef.current?.(isRunning);
  }, [isRunning]);

  const items = useMemo<readonly { message: ThreadMessageLike; parentId: string | null }[]>(
    () => toBranchableItems(state.messages),
    [state.messages],
  );
  const messageRepository = useMemo(
    () => ExportedMessageRepository.fromBranchableArray(items, {
      headId: state.selectedHeadId ?? state.defaultHeadId,
    }),
    [items, state.selectedHeadId, state.defaultHeadId],
  );
  const setMessages = useCallback((): void => {
    // View state only: branch switching is local and never a persisted write.
  }, []);

  const adapter = useMemo<ExternalStoreAdapter>(() => {
    const next: ExternalStoreAdapter = {
      messageRepository,
      setMessages,
      isRunning,
      isSendDisabled: state.loading,
      onNew: handleNew,
      onEdit: handleEdit,
      onReload: handleReload,
      onCancel: handleCancel,
      unstable_onBranchChange: (event: ExternalStoreBranchChange) => {
        applyState((previous) => ({ ...previous, selectedHeadId: event.headId }));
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
    return runtime.thread.composer.subscribe(() => {
      onComposerTextChangeRef.current?.(runtime.thread.composer.getState().text);
    });
  }, [options.onComposerTextChange, runtime]);

  const clearFailure = useCallback((): void => {
    applyState((previous) => (previous.failure.kind === 'none'
      ? previous
      : { ...previous, failure: { kind: 'none' } }));
  }, [applyState]);
  const reconnect = useCallback((): void => {
    applyState((previous) => ({ ...previous, failure: { kind: 'none' } }));
    void loadHistory({ resetSelection: true });
  }, [applyState, loadHistory]);
  const refreshActions = useCallback((): void => {
    applyState((previous) => ({ ...previous, actionsRefreshKey: previous.actionsRefreshKey + 1 }));
  }, [applyState]);

  return {
    runtime,
    isRunning,
    failure: state.failure,
    stopState: state.stopState,
    actionsRefreshKey: state.actionsRefreshKey,
    loaded: state.loaded,
    clearFailure,
    reconnect,
    refreshActions,
    sendSelectionChoice,
  };
}

export type { ChatThreadSummary, OpenActionSummary };
