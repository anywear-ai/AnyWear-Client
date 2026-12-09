import { useEffect, useRef } from 'react';
import type { ApprovalDecision } from '../../lib/chat-approvals';
import type { ApprovalOutcome, ChatMessage } from '../../hooks/useAgentChat';
import AssistantMessage from './AssistantMessage';
import EmptyState from './EmptyState';
import TypingIndicator from './TypingIndicator';
import UserMessage from './UserMessage';

interface MessageListProps {
  messages: ChatMessage[];
  streaming: boolean;
  thinkingVisible: boolean;
  approvalOutcomes: Record<string, ApprovalOutcome>;
  approvalInFlight: string[];
  onApprove: (approvalId: string, decision: ApprovalDecision) => void;
  onReload: () => void;
  onPickExample: (text: string) => void;
}

/**
 * The transcript: a scrolling column that follows the newest content.
 *
 * It scrolls itself rather than the document, so the composer stays where it is
 * while the answer grows.
 */
export default function MessageList({
  messages,
  streaming,
  thinkingVisible,
  approvalOutcomes,
  approvalInFlight,
  onApprove,
  onReload,
  onPickExample,
}: MessageListProps) {
  const endRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    // jsdom does not implement scrollIntoView; the optional call keeps the
    // component usable in a component test as well as in the app.
    endRef.current?.scrollIntoView?.({ block: 'end' });
  }, [messages, streaming]);

  if (messages.length === 0) {
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        <EmptyState onPick={onPickExample} />
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-1 py-2">
      {messages.map((message) => (
        message.role === 'user' ? (
          <UserMessage key={`user-${message.id}`} text={message.text} />
        ) : (
          <AssistantMessage
            key={`assistant-${message.id}`}
            message={message}
            thinkingVisible={thinkingVisible}
            streaming={streaming}
            approvalOutcomes={approvalOutcomes}
            approvalInFlight={approvalInFlight}
            onApprove={onApprove}
            onReload={onReload}
          />
        )
      ))}
      {streaming ? <TypingIndicator /> : null}
      <div ref={endRef} />
    </div>
  );
}
