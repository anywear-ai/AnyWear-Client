import type { ChatAssistantMessage } from '../../hooks/useAgentChat';
import { useAgentChat } from '../../hooks/useAgentChat';
import ChatErrorBanner from '../../components/stylist/ChatErrorBanner';
import ChatInput from '../../components/stylist/ChatInput';
import MessageList from '../../components/stylist/MessageList';

/**
 * The stylist chat surface.
 *
 * This is the route-shaped page §4.1 names, and no route is registered for it:
 * `/stylist` and its entry are separate work (#441). The page is still mounted
 * directly by the component tests, which are its proof until the route lands.
 *
 * Layout is the design's: banner, transcript, composer in one full-height
 * column. Nothing here is fixed or floating — the surface renders in normal flow
 * and adds no z-index band.
 */
export default function StylistPage() {
  const chat = useAgentChat();
  const busy = chat.state.status === 'sending'
    || chat.state.status === 'streaming'
    || chat.state.status === 'attaching_active_run';

  const assistant = chat.messages
    .filter((message): message is ChatAssistantMessage => message.role === 'assistant')
    .pop();
  const degraded = assistant?.degraded ?? false;

  return (
    <div className="flex h-[calc(100vh-10.25rem)] min-h-0 flex-col rounded-xl border border-gray-200 bg-white sm:h-[calc(100vh-5.75rem)]">
      <h1 className="sr-only">Stylist</h1>
      <ChatErrorBanner
        state={chat.state}
        degraded={degraded}
        conflictRunId={chat.conflictRunId}
        onReconnect={chat.reconnect}
        onReattach={chat.reattach}
        onRetry={() => { void chat.retry(); }}
        onContinueGrant={chat.continueWithGrant}
        onReload={chat.reload}
      />
      <MessageList
        messages={chat.messages}
        streaming={busy}
        thinkingVisible={chat.thinkingVisible}
        approvalOutcomes={chat.approvalOutcomes}
        approvalInFlight={chat.approvalInFlight}
        onApprove={(approvalId, decision) => { void chat.approve(approvalId, decision); }}
        onReload={chat.reload}
        onPickExample={(text) => { void chat.send(text); }}
      />
      <ChatInput disabled={busy} streaming={chat.state.status === 'streaming'} onSend={chat.send} />
    </div>
  );
}
