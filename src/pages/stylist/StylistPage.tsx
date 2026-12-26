import { useEffect, useMemo, useState } from 'react';
import { AssistantRuntimeProvider, type AssistantRuntime } from '@assistant-ui/react';

import { SessionAssistantMessage, SessionThread } from '../../components/stylist/SessionThread';
import ChatErrorBanner from '../../components/stylist/ChatErrorBanner';
import StopRequestNotice from '../../components/stylist/StopRequestNotice';
import StylistComposerStatus from '../../components/stylist/StylistComposerStatus';
import StylistImageDataRenderer from '../../components/stylist/StylistImageDataRenderer';
import StylistTaskGroup from '../../components/stylist/StylistTaskCard';
import { StylistRunTruthContext } from '../../components/stylist/stylist-run-activity-context';
import {
  ChatImageServiceContext,
  StylistComposerStatusContext,
  type StylistComposerStatusValue,
} from '../../components/stylist/chat-image-context';
import { StylistActionContext, type StylistActionContextValue } from '../../components/stylist/service-action-context';
import { CLIENT_VERSION } from '../../lib/client-version';
import { tryOnSelectionEnabled } from '../../lib/chat/capabilities';
import { ChatImageAttachmentAdapter } from '../../lib/chat/image-attachments';
import type { ChatCapabilities } from '../../lib/chat/image-service';
import { useChatLayerStore } from '../../store/chatLayerStore';
import { createStylistConversationClients, type StylistConversationClients } from './stylistAgent';
import { useStylistConversation } from './useStylistConversation';

// The #554 conversation surface: the pinned official `useExternalStoreRuntime`
// with a server-built branchable repository, ordinary REST admission/history
// and one fetch SSE reply subscription. Service owns action state; the runtime
// owns only the live view and the locally selected head.

/** The official welcome suggestions (D8). */
const STYLIST_SUGGESTIONS = [
  { title: 'What should I wear for a date night?', prompt: 'What should I wear for a date night?' },
  { title: 'Find me a casual weekend outfit', prompt: 'Find me a casual weekend outfit' },
  { title: 'I need something warm for a rainy day', prompt: 'I need something warm for a rainy day' },
];

export interface StylistConversationProps {
  /** The selected conversation id (client-minted for a New chat draft). */
  readonly threadId: string;
  /** A brand-new draft has no server conversation yet; its history read is empty. */
  readonly isDraft: boolean;
  /** Session only: the in-memory composer draft restored on remount. */
  readonly initialComposerText?: string;
  /** Session only: remembers the unsent text per conversation (memory-only). */
  readonly onComposerTextChange?: (text: string) => void;
  /** Session only: reports whether the displayed conversation has a live reply. */
  readonly onRunningChange?: (running: boolean) => void;
  /** A persisted conversation read returned 404. */
  readonly onMissingThread?: () => void;
  /** The draft's first admission succeeded; it is a list-backed conversation. */
  readonly onAdmitted?: () => void;
  /** Test/session observer: the live official runtime. */
  readonly onRuntime?: (runtime: AssistantRuntime) => void;
  /** Test-only client injection. */
  readonly clients?: StylistConversationClients;
}

export function StylistConversation(props: StylistConversationProps) {
  const {
    threadId,
    isDraft,
    initialComposerText,
    onComposerTextChange,
    onRunningChange,
    onMissingThread,
    onAdmitted,
    onRuntime,
    clients: providedClients,
  } = props;
  const [clients] = useState<StylistConversationClients>(() => providedClients ?? createStylistConversationClients());
  const [issue, setIssue] = useState<string | null>(null);
  const [attachmentAdapter] = useState(() => new ChatImageAttachmentAdapter({
    api: clients.images,
    onIssue: (message) => setIssue(message),
  }));
  const [capabilities, setCapabilities] = useState<ChatCapabilities | null>(null);
  const [capabilitiesLoaded, setCapabilitiesLoaded] = useState(false);

  useEffect(() => {
    let alive = true;
    void clients.images.capabilities().then((next) => {
      if (!alive) return;
      setCapabilities(next);
      setCapabilitiesLoaded(true);
    });
    return () => {
      alive = false;
    };
  }, [clients]);

  const imageInputAvailable = capabilities?.imageInput.available === true;
  const selectionEnabled = capabilitiesLoaded
    && tryOnSelectionEnabled(capabilities?.tryOnSelection, CLIENT_VERSION);

  const conversation = useStylistConversation({
    threadId,
    isDraft,
    clients,
    imageInputAvailable,
    attachmentAdapter,
    suggestions: STYLIST_SUGGESTIONS,
    ...(initialComposerText === undefined ? {} : { initialComposerText }),
    ...(onComposerTextChange === undefined ? {} : { onComposerTextChange }),
    ...(onRunningChange === undefined ? {} : { onRunningChange }),
    ...(onMissingThread === undefined ? {} : { onMissingThread }),
    ...(onAdmitted === undefined ? {} : { onAdmitted }),
    ...(onRuntime === undefined ? {} : { onRuntime }),
  });

  const composerStatus = useMemo<StylistComposerStatusValue>(() => ({
    capabilitiesLoaded,
    capabilities,
    issue,
    dismissIssue: () => setIssue(null),
    reportIssue: (message: string) => setIssue(message),
    onBlockingChange: () => undefined,
  }), [capabilitiesLoaded, capabilities, issue]);

  const refreshActions = conversation.refreshActions;
  const actionContext = useMemo<StylistActionContextValue>(() => ({
    actions: clients.actions,
    refreshKey: conversation.actionsRefreshKey,
    refresh: () => {
      refreshActions();
      useChatLayerStore.getState().bumpOpenSummariesRevision();
    },
    selectionEnabled,
    sendSelectionChoice: conversation.sendSelectionChoice,
  }), [
    clients.actions,
    conversation.actionsRefreshKey,
    conversation.sendSelectionChoice,
    refreshActions,
    selectionEnabled,
  ]);

  const sessionThreadComponents = useMemo(() => ({
    ComposerExtra: StylistComposerStatus,
    AssistantMessage: SessionAssistantMessage,
    TaskGroup: StylistTaskGroup,
  }), []);

  return (
    <AssistantRuntimeProvider runtime={conversation.runtime}>
      <ChatImageServiceContext.Provider value={clients.images}>
        <StylistComposerStatusContext.Provider value={composerStatus}>
          <StylistActionContext.Provider value={actionContext}>
            <div data-slot="stylist-conversation" className="flex min-h-0 flex-1 flex-col gap-4">
              <ChatErrorBanner
                failure={conversation.failure}
                onRetry={conversation.clearFailure}
                onReconnect={conversation.reconnect}
              />
              {conversation.stopState !== 'idle' ? (
                <StopRequestNotice
                  state={conversation.stopState}
                  onRetryStop={() => {
                    conversation.runtime.thread.cancelRun();
                  }}
                />
              ) : null}
              <div data-slot="stylist-thread-frame" className="flex min-h-0 flex-1 flex-col overflow-hidden">
                <StylistImageDataRenderer />
                <StylistRunTruthContext.Provider value="live">
                  <SessionThread autoFocus={false} components={sessionThreadComponents} />
                </StylistRunTruthContext.Provider>
              </div>
            </div>
          </StylistActionContext.Provider>
        </StylistComposerStatusContext.Provider>
      </ChatImageServiceContext.Provider>
    </AssistantRuntimeProvider>
  );
}

export default StylistConversation;
