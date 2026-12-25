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
} from '@assistant-ui/react';
import {
  useAgUiRuntime,
  type AgUiAssistantRuntime,
} from '@assistant-ui/react-ag-ui';
import { EventType, type Interrupt } from '@ag-ui/client';

import { SessionAssistantMessage, SessionThread } from '../../components/stylist/SessionThread';
import ChatErrorBanner from '../../components/stylist/ChatErrorBanner';
import StopRequestNotice from '../../components/stylist/StopRequestNotice';
import StylistComposerStatus from '../../components/stylist/StylistComposerStatus';
import StylistImageDataRenderer from '../../components/stylist/StylistImageDataRenderer';
import StylistTaskGroup from '../../components/stylist/StylistTaskCard';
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
  ChatImageServiceContext,
  StylistComposerStatusContext,
  type StylistComposerStatusValue,
} from '../../components/stylist/chat-image-context';
import { amplifyAccessToken, type TreeReloadReason } from '../../lib/chat/agent-adapter';
import {
  createStylistAgent,
  createStylistImageService,
  createStylistVtoSelectionClient,
  stylistBaseUrl,
} from './stylistAgent';
import { createTreeHistoryAdapter } from '../../lib/chat/tree-history';
import { tryOnSelectionEnabled } from '../../lib/chat/capabilities';
import type { ChatCapabilities } from '../../lib/chat/image-service';
import { ChatImageAttachmentAdapter } from '../../lib/chat/image-attachments';
import { unresolvedUserImageIds, withUnavailableUserImages } from '../../lib/chat/history';
import {
  AUTHORIZATION_INTERRUPT_REASON,
  TOOL_APPROVAL_REASON,
  isExpired as isInterruptExpired,
  openInterrupt,
} from '../../lib/chat/interrupts';
import { failureFor, type ChatFailure } from '../../lib/chat/failure';
import type { StopRequestState } from '../../lib/chat/durable-stop';
import type { VtoSelectionRequest } from '../../lib/chat/vto-selection';
import {
  VtoSelectionContext,
  type VtoSelectionContextValue,
  type VtoSelectionFocusRequest,
  type VtoSelectionReviseOutcome,
} from '../../components/stylist/vto-selection-context';
import { CLIENT_VERSION } from '../../lib/client-version';
import { cn } from '../../lib/utils';
import type { ChatPointerHost } from '../../lib/chat/chat-pointer-host';

// The stylist chat surface (`stylist_chat_frontend.md` §4.1, the native
// thread-tree contract §5).
//
// The pinned `useAgUiRuntime` + `@assistant-ui/react-ag-ui` controller is the
// single live owner of the message tree, branch selection, streaming,
// optimistic sends, Edit/Reload, interrupts and resume. This page composes the
// official Thread and supplies only the app-owned seams: the thin AG-UI
// transport, the stored-tree history adapter, the #509 run/child error context,
// the #529 try-on summary/selection, image data renderers and error banners.

/** The official welcome suggestions (D8). */
const STYLIST_SUGGESTIONS = [
  { title: 'What should I wear for a date night?', prompt: 'What should I wear for a date night?' },
  { title: 'Find me a casual weekend outfit', prompt: 'Find me a casual weekend outfit' },
  { title: 'I need something warm for a rainy day', prompt: 'I need something warm for a rainy day' },
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The child-run id and authoritative message of a `SUBAGENT_ERROR` wire event. */
function childErrorOf(event: unknown): { readonly runId: string; readonly message: string | undefined } | null {
  if (!isRecord(event) || event.type !== EventType.SUBAGENT_ERROR) return null;
  const runId = event.subagentRunId;
  if (typeof runId !== 'string' || runId === '') return null;
  return {
    runId,
    message: typeof event.message === 'string' && event.message !== '' ? event.message : undefined,
  };
}

/** Whether the runtime reports a run in progress. A primitive snapshot, so it is stable. */
function useThreadRunning(runtime: AgUiAssistantRuntime): boolean {
  return useSyncExternalStore(
    runtime.thread.subscribe,
    () => runtime.thread.getState().isRunning,
    () => false,
  );
}

/** The runtime's open interrupts, keyed by identity for a stable snapshot. */
function useRuntimePendingInterrupts(runtime: AgUiAssistantRuntime): readonly Interrupt[] {
  const keys = useSyncExternalStore(
    runtime.thread.subscribe,
    () => runtime.unstable_getPendingInterrupts()
      .map((interrupt) => `${interrupt.id}:${interrupt.reason}:${interrupt.expiresAt ?? ''}`)
      .join('|'),
    () => '',
  );
  return useMemo(() => {
    const all = runtime.unstable_getPendingInterrupts();
    const ids = new Set(keys === '' ? [] : keys.split('|').map((entry) => entry.split(':')[0]));
    return all.filter((interrupt) => ids.has(interrupt.id));
  }, [runtime, keys]);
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
  /** Test/session observer: the live official runtime. */
  readonly onRuntime?: (runtime: AgUiAssistantRuntime) => void;
}

/**
 * The conversation surface's remount shell. A refused branch, a `run_active` /
 * `approval_pending` conflict or an expired approval loads the stored tree
 * again through the same pinned runtime, which is the native reload/resume.
 */
export function StylistConversation(props: StylistConversationProps) {
  const { initialComposerText, onComposerTextChange, ...rest } = props;
  const [epoch, setEpoch] = useState(0);
  const [restoreText, setRestoreText] = useState<string | undefined>(undefined);
  const [initialFailure, setInitialFailure] = useState<ChatFailure>({ kind: 'none' });
  const draftRef = useRef(initialComposerText ?? '');
  const [vtoStatus, setVtoStatus] = useState('');
  const [vtoFocusRequest, setVtoFocusRequest] = useState<VtoSelectionFocusRequest | null>(null);
  const vtoFocusTokenRef = useRef(0);

  const reloadTree = useCallback((reason: TreeReloadReason) => {
    setRestoreText(reason === 'invalid_branch' ? draftRef.current : undefined);
    setInitialFailure(reason === 'invalid_branch' ? { kind: 'branch_invalid' } : { kind: 'none' });
    setEpoch((value) => value + 1);
  }, []);

  const handleComposerTextChange = useCallback((text: string) => {
    if (text !== '') draftRef.current = text;
    onComposerTextChange?.(text);
  }, [onComposerTextChange]);

  const announceVto = useCallback((text: string) => setVtoStatus(text), []);
  const consumeVtoFocus = useCallback((token: number) => {
    setVtoFocusRequest((current) => (
      current !== null && current.token === token ? null : current
    ));
  }, []);
  const requestVtoFocus = useCallback((kind: 'gate' | 'status', approvalId?: string) => {
    vtoFocusTokenRef.current += 1;
    const token = vtoFocusTokenRef.current;
    setVtoFocusRequest(
      kind === 'gate' && approvalId !== undefined
        ? { kind: 'gate', approvalId, token }
        : { kind: 'status', token },
    );
  }, []);

  return (
    <StylistConversationRuntime
      key={epoch}
      {...rest}
      initialComposerText={restoreText ?? initialComposerText}
      onComposerTextChange={handleComposerTextChange}
      initialFailure={initialFailure}
      reloadTree={reloadTree}
      vtoStatus={vtoStatus}
      announceVto={announceVto}
      vtoFocusRequest={vtoFocusRequest}
      consumeVtoFocus={consumeVtoFocus}
      requestVtoFocus={requestVtoFocus}
    />
  );
}

interface StylistConversationRuntimeProps extends StylistConversationProps {
  readonly onComposerTextChange?: (text: string) => void;
  readonly initialFailure: ChatFailure;
  readonly reloadTree: (reason: TreeReloadReason) => void;
  readonly vtoStatus: string;
  readonly announceVto: (text: string) => void;
  readonly vtoFocusRequest: VtoSelectionFocusRequest | null;
  readonly consumeVtoFocus: (token: number) => void;
  readonly requestVtoFocus: (kind: 'gate' | 'status', approvalId?: string) => void;
}

function StylistConversationRuntime({
  pointers,
  initialComposerText,
  onComposerTextChange,
  onRunningChange,
  onMissingThread,
  onRuntime,
  initialFailure,
  reloadTree,
  vtoStatus,
  announceVto,
  vtoFocusRequest,
  consumeVtoFocus,
  requestVtoFocus,
}: StylistConversationRuntimeProps) {
  const thinkingVisible = useSyncExternalStore(pointers.subscribe, pointers.getThinkingVisible, () => true);

  const [failure, setFailure] = useState<ChatFailure>(initialFailure);
  const [stopRequestState, setStopRequestState] = useState<StopRequestState>('idle');
  const [runTruth, setRunTruth] = useState<StylistRunTruth>('live');
  const [authoritativeChildErrors, setAuthoritativeChildErrors] = useState<ReadonlyMap<string, string | undefined>>(
    new Map(),
  );
  const [capabilities, setCapabilities] = useState<ChatCapabilities | null>(null);
  const [capabilitiesLoaded, setCapabilitiesLoaded] = useState(false);
  const [issue, setIssue] = useState<string | null>(null);
  const [attachmentBlocked, setAttachmentBlocked] = useState(false);
  const [sendDisabledState, setSendDisabledState] = useState(false);

  const [bootstrap] = useState(() => {
    const agent = createStylistAgent(pointers, undefined, {
      onNotFound: () => onMissingThread?.(),
      onReloadTree: (reason) => reloadTree(reason),
      onStopState: (state) => setStopRequestState(state),
    });
    const imageService = createStylistImageService();
    const vtoSelectionClient = createStylistVtoSelectionClient();
    const history = createTreeHistoryAdapter({
      baseUrl: stylistBaseUrl(),
      clientVersion: __CLIENT_VERSION__,
      getThreadId: () => pointers.ensureThreadId(),
      getAuthToken: amplifyAccessToken,
      getShowThinking: () => pointers.getThinkingVisible(),
      resolveImages: (imageIds) => imageService.resolveUrls(imageIds),
      hasConversation: () => pointers.hasConversation(),
      onNotFound: () => onMissingThread?.(),
      onResume: (resume) => agent.setResumeState(resume),
    });
    return { agent, imageService, vtoSelectionClient, history };
  });
  const { agent, imageService, vtoSelectionClient, history } = bootstrap;

  const [attachmentAdapter] = useState(() => new ChatImageAttachmentAdapter({
    api: imageService,
    onIssue: (message) => setIssue(message),
  }));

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

  useEffect(() => {
    agent.setEventHandler((event) => {
      const child = childErrorOf(event);
      if (child !== null) {
        setAuthoritativeChildErrors((current) => {
          const next = new Map(current);
          next.set(child.runId, child.message);
          return next;
        });
      }
      if (isRecord(event) && event.type === EventType.RUN_STARTED) {
        setRunTruth('live');
        setFailure((current) => (
          current.kind === 'refusal' || current.kind === 'unauthorized' ? current : { kind: 'none' }
        ));
      }
      if (isRecord(event) && event.type === EventType.RUN_ERROR) setRunTruth('failed');
    });
    return () => agent.setEventHandler(undefined);
  }, [agent]);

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
      if (next.kind === 'none') return;
      setFailure(next);
      if (next.kind === 'disconnected') setRunTruth('reconnecting');
      else if (next.kind === 'failed') setRunTruth('failed');
    },
  });

  useEffect(() => {
    onRuntime?.(runtime);
  }, [runtime, onRuntime]);

  const running = useThreadRunning(runtime);
  const pending = useRuntimePendingInterrupts(runtime);
  const parked = pending.length > 0;
  const grantPending = pending.some((interrupt) => interrupt.reason === AUTHORIZATION_INTERRUPT_REASON);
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

  // An expired approval is a server-side terminal fact: reload the stored tree
  // (and resume the same run while it is still active) instead of editing the
  // local gate list.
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
      reloadTree('approval_pending');
    }, delay);
    return () => window.clearTimeout(timer);
  }, [vtoCurrentGates, reloadTree]);

  // Session layer only: report this conversation's run state to the shell.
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
  useEffect(
    () => runtime.thread.composer.unstable_on('send', () => {
      setFailure((current) => (
        current.kind === 'image_refused'
        || current.kind === 'image_service_unavailable'
        || current.kind === 'branch_invalid'
          ? { kind: 'none' }
          : current
      ));
    }),
    [runtime],
  );

  // #500: a live parked snapshot that carries an uncached `anywear-image:` ref
  // imports as a non-loadable attachment; replace that presentation part with
  // the same `anywear.user-image` placeholder the history path uses. This is a
  // presentation-only rewrite of the already loaded message parts: the message
  // ids, parentage and head are unchanged, nothing is fetched and nothing is
  // persisted. It is NOT the retired canonical repository replacement.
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
          messages,
          unresolved,
        ));
      } finally {
        repairing = false;
      }
    };
    repair();
    return runtime.thread.subscribe(repair);
  }, [runtime]);

  const nextSendDisabled = running || parked || attachmentBlocked
    || failure.kind === 'refusal' || failure.kind === 'unauthorized';
  if (nextSendDisabled !== sendDisabledState) setSendDisabledState(nextSendDisabled);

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
      (error: unknown) => setFailure(failureFor(error)),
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

  const reviseVtoSelection = useCallback(async (
    approvalId: string,
    selection: VtoSelectionRequest,
  ): Promise<VtoSelectionReviseOutcome> => {
    if (!vtoSelectionAvailable) {
      return { kind: 'invalid', message: 'Selection changes are unavailable in this app version.' };
    }
    const durableRunId = agent.activeRunId;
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
    if (outcome.kind === 'revised') {
      announceVto('Selection updated. Review the new try-on summary, then choose Allow or Deny.');
      requestVtoFocus('gate', outcome.response.approval_id);
    } else if (outcome.kind === 'conflict') {
      announceVto('This try-on proposal changed. The latest proposal is shown.');
      requestVtoFocus('status');
    } else if (outcome.kind === 'not_found') {
      announceVto('This try-on proposal is no longer available.');
      requestVtoFocus('status');
    } else {
      announceVto('We couldn’t confirm the change. The latest try-on proposal is shown.');
      requestVtoFocus('status');
    }
    // The server appends the superseding gate records to the same run. Reload
    // the stored tree so the native runtime replays them; no card is marked in
    // place and no approval id is mutated locally.
    reloadTree('approval_pending');
    if (outcome.kind === 'revised') return { kind: 'revised' };
    if (outcome.kind === 'conflict') return { kind: 'conflict' };
    if (outcome.kind === 'not_found') return { kind: 'not_found' };
    return { kind: 'lost' };
  }, [
    vtoSelectionAvailable,
    agent,
    vtoSelectionClient,
    announceVto,
    requestVtoFocus,
    reloadTree,
  ]);

  const vtoStatusRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const request = vtoFocusRequest;
    if (request === null || request.kind !== 'status') return;
    vtoStatusRef.current?.focus({ preventScroll: true });
    queueMicrotask(() => consumeVtoFocus(request.token));
  }, [vtoFocusRequest, consumeVtoFocus]);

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

  const respondToChildGate = useCallback<ChildGateResponder>(
    (approvalId, response) => runtime.unstable_respondToToolApproval(approvalId, response),
    [runtime],
  );

  const sessionThreadComponents = useMemo(() => ({
    ComposerExtra: StylistComposerStatus,
    AssistantMessage: SessionAssistantMessage,
    TaskGroup: StylistTaskGroup,
  }), []);

  const parkFailure: ChatFailure = parked
    ? (grantPending ? { kind: 'awaiting_grant' } : { kind: 'awaiting_approval' })
    : { kind: 'none' };
  const shown: ChatFailure = failure.kind === 'none' ? parkFailure : failure;

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <ChatImageServiceContext.Provider value={imageService}>
        <StylistComposerStatusContext.Provider value={composerStatus}>
          <div
            data-slot="stylist-conversation"
            className="flex min-h-0 flex-1 flex-col gap-4"
          >
            <ChatErrorBanner
              failure={shown}
              onRetry={() => { setFailure({ kind: 'none' }); }}
              onReconnect={() => reloadTree('approval_pending')}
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
            {stopRequestState !== 'idle' ? (
              <StopRequestNotice state={stopRequestState} onRetryStop={() => agent.retryStop()} />
            ) : null}
            <div data-slot="stylist-thread-frame" className="flex min-h-0 flex-1 flex-col overflow-hidden">
              <StylistImageDataRenderer />
              <StylistRunTruthContext.Provider value={runTruth}>
                <VtoSelectionContext.Provider value={vtoSelectionContext}>
                  <StylistChildErrorContext.Provider value={authoritativeChildErrors}>
                    <ChildGateApprovalContext.Provider value={respondToChildGate}>
                      <SessionThread autoFocus={false} components={sessionThreadComponents} />
                    </ChildGateApprovalContext.Provider>
                  </StylistChildErrorContext.Provider>
                </VtoSelectionContext.Provider>
              </StylistRunTruthContext.Provider>
            </div>
          </div>
        </StylistComposerStatusContext.Provider>
      </ChatImageServiceContext.Provider>
    </AssistantRuntimeProvider>
  );
}
