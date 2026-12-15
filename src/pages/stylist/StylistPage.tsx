import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  AssistantRuntimeProvider,
  ExportedMessageRepository,
  type ThreadHistoryAdapter,
  type ThreadMessage,
} from '@assistant-ui/react';
import {
  fromAgUiMessages,
  useAgUiRuntime,
  type AgUiAssistantRuntime,
} from '@assistant-ui/react-ag-ui';
import { EventType, type AssistantMessage, type Interrupt, type Message } from '@ag-ui/client';

import { Thread } from '../../components/assistant-ui/elements/thread.aui';
import ChatErrorBanner from '../../components/stylist/ChatErrorBanner';
import StylistComposerStatus from '../../components/stylist/StylistComposerStatus';
import StylistImageDataRenderer from '../../components/stylist/StylistImageDataRenderer';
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
import { useChatStore } from '../../store/chatStore';
import { createStylistAgent, createStylistImageService } from './stylistAgent';
import {
  buildConversationHistory,
  buildPriorHistory,
  mergeThreadMessages,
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

/** The official welcome suggestions (D8). */
const STYLIST_SUGGESTIONS = [
  { title: 'What should I wear for a date night?', prompt: 'What should I wear for a date night?' },
  { title: 'Find me a casual weekend outfit', prompt: 'Find me a casual weekend outfit' },
  { title: 'I need something warm for a rainy day', prompt: 'I need something warm for a rainy day' },
];

/**
 * The official local history for one authoritative journal read.
 *
 * The parked snapshot's protocol-faithful `toolCalls` stay untouched; the
 * Client adds `metadata.custom.agui.interrupts` only for the gates the
 * authoritative run status and the pending-only approvals read still name.
 */
function localHistory(
  read: Pick<ColdRebuild, 'messages' | 'status' | 'interrupts' | 'approvals'>,
  showThinking: boolean,
): ReturnType<typeof fromAgUiMessages> {
  return settleUnattachedActionState(fromAgUiMessages(
    withAuthoritativeInterrupts(read.messages, {
      status: read.status,
      interrupts: read.interrupts,
      approvals: read.approvals,
    }),
    { showThinking },
  ));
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

function paintSuffix(
  runtime: AgUiAssistantRuntime,
  messages: readonly ThreadMessage[],
  events: readonly JournalEvent[],
  showThinking: boolean,
  liveTextId: string | undefined,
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

  const projected = fromAgUiMessages(folded.messages, { showThinking });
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
    const updated = { ...replacement, id: continued.owner.id, content: [...content, ...settled] };
    const merged = kept.map((message) => message === continued.owner ? updated : message);
    runtime.thread.reset(mergeThreadMessages(merged, added));
  } else {
    // Merge by message id: the user's messages and every earlier turn stay,
    // while a replayed assistant/activity row replaces its existing copy.
    runtime.thread.reset(mergeThreadMessages(kept, projected));
  }
  return paintedSeq;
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

/**
 * The `/stylist` page.
 *
 * One full-height column: the app error banner above the official `Thread`.
 */
export default function StylistPage() {
  const thinkingVisible = useChatStore((state) => state.thinkingVisible);
  // The agent constructor mints the conversation id when the store has none.
  // Remember whether this mount is a fresh conversation BEFORE that happens, so
  // its first paint does not ask the history read about a thread no run has used.
  const [bootstrap] = useState(() => {
    const before = useChatStore.getState();
    return {
      agent: createStylistAgent(),
      imageService: createStylistImageService(),
      hadConversation: before.threadId !== null || before.durableRunId !== null,
    };
  });
  const agent = bootstrap.agent;
  const imageService = bootstrap.imageService;
  const hadConversation = useRef(bootstrap.hadConversation);
  const [failure, setFailure] = useState<ChatFailure>({ kind: 'none' });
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

  const resolveImages = useCallback(
    (ids: readonly string[]) => imageService.resolveUrls(ids),
    [imageService],
  );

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
   * The history adapter the official runtime loads once on mount. It reads the
   * conversation-wide history (all runs, paged until `next_cursor` is null),
   * drops the active `durableRunId`, hydrates every image reference, and
   * prepends the prior runs to the current run's cold rebuild.
   */
  const history = useMemo<ThreadHistoryAdapter>(() => ({
    append: async () => undefined,
    load: async () => {
      const durableRunId = useChatStore.getState().durableRunId;
      const threadId = useChatStore.getState().threadId;
      if (!hadConversation.current && durableRunId === null) return { messages: [] };
      let read: ColdRebuild | null = null;
      if (durableRunId !== null) read = await agent.coldRebuild(durableRunId);
      let historyEntries: readonly ThreadHistoryEntry[] = [];
      let failed = false;
      if (threadId !== null) {
        try {
          historyEntries = await agent.readThreadHistory(threadId);
        } catch (error) {
          // A brand-new conversation's persisted thread has no run yet; its 404
          // means "no history". Every other failure is the retryable banner.
          if (error instanceof HistoryReadError && error.status === 404 && durableRunId === null) {
            historyEntries = [];
          } else {
            failed = true;
          }
        }
      }
      historyFailed.current = failed;
      if (failed) setFailure({ kind: 'disconnected' });
      const reachable = read !== null && read.reachable ? read : null;
      if (reachable !== null) agent.adoptCursor(reachable.lastSeq);
      try {
        const messages = await buildConversationHistory({
          historyEntries,
          currentRunId: durableRunId,
          currentMessages: reachable?.messages ?? [],
          prepareCurrent: (input) => withAuthoritativeInterrupts(input, {
            status: reachable?.status ?? 'unknown',
            interrupts: reachable?.interrupts ?? [],
            approvals: reachable?.approvals ?? [],
          }),
          showThinking: thinkingVisible,
          resolveImages,
        });
        return ExportedMessageRepository.fromArray(messages);
      } catch {
        setFailure({ kind: 'disconnected' });
        return { messages: [] };
      }
    },
  }), [agent, resolveImages, thinkingVisible]);

  const imageInputAvailable = capabilities?.imageInput.available === true;
  const adapters = useMemo(() => ({
    history,
    ...(imageInputAvailable ? { attachments: attachmentAdapter } : {}),
  }), [history, imageInputAvailable, attachmentAdapter]);

  const runtime = useAgUiRuntime({
    agent,
    showThinking: thinkingVisible,
    isSendDisabled: sendDisabledState,
    suggestions: STYLIST_SUGGESTIONS,
    adapters,
    onError: (error) => {
      const next = failureFor(error);
      if (next.kind !== 'none') {
        setFailure(next);
        // D22: the official runtime clears its pending interrupt before sending
        // and never restores it on failure. Re-read the authoritative journal,
        // run status and pending approvals, then reset/repaint the history.
        resyncRef.current();
      }
    },
  });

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
  const pending = useRuntimePendingInterrupts(runtime, epoch);
  const parked = pending.length > 0;
  const grantPending = pending.some((interrupt) => interrupt.reason === AUTHORIZATION_INTERRUPT_REASON);
  const nextSendDisabled = running || parked || reconnecting || blocksSend(failure) || attachmentBlocked;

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
    agent.adoptCursor(read.lastSeq);
    const hydrated = await hydrateRead(read);
    const incoming = withUnavailableUserImages(
      localHistory(hydrated.read, thinkingVisible),
      hydrated.unavailable,
    );
    const existing = runtime.thread.getState().messages;
    runtime.thread.reset(mergeThreadMessages(existing, incoming));
    setEpoch((value) => value + 1);
  }, [agent, runtime, thinkingVisible, hydrateRead]);

  /**
   * Re-reads the prior conversation history after a failed history read, only
   * when that read was the failure. A normal warm reattach never calls this:
   * it keeps the existing cursor and does not refetch history.
   */
  const retryPriorHistory = useCallback(async (durableRunId: string): Promise<void> => {
    if (!historyFailed.current) return;
    const threadId = useChatStore.getState().threadId;
    if (threadId === null) {
      historyFailed.current = false;
      return;
    }
    const entries = await agent.readThreadHistory(threadId);
    const prior = await buildPriorHistory(entries, durableRunId, thinkingVisible, resolveImages);
    historyFailed.current = false;
    if (prior.length === 0) return;
    runtime.thread.reset(mergeThreadMessages(runtime.thread.getState().messages, prior));
  }, [agent, runtime, thinkingVisible, resolveImages]);

  /** Re-reads the authoritative state and resets/repaints the official history. */
  const resync = useCallback((): void => {
    const durableRunId = useChatStore.getState().durableRunId;
    if (durableRunId === null) return;
    void agent.coldRebuild(durableRunId).then(
      async (read) => {
        if (useChatStore.getState().durableRunId !== durableRunId) return;
        if (!read.reachable) {
          setFailure({ kind: 'disconnected' });
          return;
        }
        try {
          await retryPriorHistory(durableRunId);
          await applyRead(read);
        } catch {
          setFailure({ kind: 'disconnected' });
        }
      },
      () => setFailure({ kind: 'disconnected' }),
    );
  }, [agent, applyRead, retryPriorHistory]);
  useEffect(() => {
    resyncRef.current = resync;
  }, [resync]);

  const repaint = useCallback((durableRunId: string): void => {
    void agent.coldRebuild(durableRunId).then(
      async (read) => {
        if (useChatStore.getState().durableRunId !== durableRunId) return;
        if (!read.reachable) {
          setFailure({ kind: 'disconnected' });
          return;
        }
        try {
          await retryPriorHistory(durableRunId);
          await applyRead(read);
        } catch {
          setFailure({ kind: 'disconnected' });
          return;
        }
        setFailure({ kind: 'none' });
      },
      () => setFailure({ kind: 'disconnected' }),
    );
  }, [agent, applyRead, retryPriorHistory]);

  const reattach = useCallback((): void => {
    if (failure.kind !== 'conflict') {
      setFailure({ kind: 'none' });
      return;
    }
    agent.clearLatch();
    useChatStore.getState().setDurableRunId(failure.runId);
    repaint(failure.runId);
  }, [agent, failure, repaint]);

  /** Fold the committed tail on a terminator or clean EOF. A park is re-read
   * authoritatively (whole journal + run status + pending approvals). */
  const warmReattach = useCallback(async (): Promise<void> => {
    const durableRunId = useChatStore.getState().durableRunId;
    if (reading.current) return;
    if (durableRunId === null) {
      setFailure({ kind: 'none' });
      return;
    }
    reading.current = true;
    setReconnecting(true);
    try {
      if (historyFailed.current) {
        try {
          await retryPriorHistory(durableRunId);
        } catch {
          setFailure({ kind: 'disconnected' });
          return;
        }
      }
      const { messages } = runtime.thread.getState();
      const { events, terminated } = await agent.warmReattach(durableRunId);
      const last = events[events.length - 1];
      const current = runtime.thread.getState();
      if (current.isRunning || current.messages !== messages || useChatStore.getState().durableRunId !== durableRunId) return;
      if (isParkedPage(events) || interruptsInJournal(events).length > 0 || hasImageJournalRows(events)) {
        const read = await agent.coldRebuild(durableRunId);
        if (!read.reachable) {
          setFailure({ kind: 'disconnected' });
          return;
        }
        await applyRead(read);
        setFailure({ kind: 'none' });
        return;
      }
      const paintedSeq = paintSuffix(runtime, messages, events, thinkingVisible, agent.liveTextMessageId);
      if (paintedSeq !== undefined) agent.adoptCursor(paintedSeq);
      setFailure(terminated && last?.kind === EventType.RUN_ERROR ? { kind: 'failed' } : { kind: 'none' });
    } catch {
      // Keep the disconnected banner and cursor for another press.
    } finally {
      reading.current = false;
      setReconnecting(false);
    }
  }, [agent, applyRead, retryPriorHistory, runtime, thinkingVisible]);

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

  const threadComponents = useMemo(() => ({ ComposerExtra: StylistComposerStatus }), []);

  const parkFailure: ChatFailure = parked
    ? (grantPending ? { kind: 'awaiting_grant' } : { kind: 'awaiting_approval' })
    : { kind: 'none' };
  const shown: ChatFailure = failure.kind === 'none' ? parkFailure : failure;

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <ChatImageServiceContext.Provider value={imageService}>
        <StylistComposerStatusContext.Provider value={composerStatus}>
          <div className="flex min-h-0 flex-1 flex-col gap-4">
            <h1 className="sr-only">Stylist</h1>
            <ChatErrorBanner
              failure={shown}
              onReattach={reattach}
              onRetry={() => { setFailure({ kind: 'none' }); }}
              onReconnect={() => { void warmReattach(); }}
              onContinueGrant={continueAfterGrant}
            />
            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
              <StylistImageDataRenderer />
              <Thread autoFocus={false} components={threadComponents} />
            </div>
          </div>
        </StylistComposerStatusContext.Provider>
      </ChatImageServiceContext.Provider>
    </AssistantRuntimeProvider>
  );
}
