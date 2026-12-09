import { useCallback, useEffect, useRef, useState } from 'react';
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

/** How close to the end still counts as following the newest content, in pixels. */
const FOLLOW_THRESHOLD_PX = 24;

/**
 * The transcript: a scrolling column that follows the newest content.
 *
 * It scrolls itself rather than the document, so the composer stays where it is
 * while the answer grows. A person who scrolls up is not dragged back down: the
 * view pauses where they left it and a `↓ New messages` control resumes the
 * follow (§4.2). The control is the only affordance this pause adds.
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
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const [following, setFollowing] = useState(true);

  const scrollToEnd = useCallback(() => {
    // jsdom does not implement scrollIntoView; the optional call keeps the
    // component usable in a component test as well as in the app.
    endRef.current?.scrollIntoView?.({ block: 'end' });
  }, []);

  useEffect(() => {
    if (following) scrollToEnd();
  }, [messages, streaming, following, scrollToEnd]);

  const onScroll = (): void => {
    const element = scrollerRef.current;
    if (element === null) return;
    const distanceFromEnd = element.scrollHeight - element.scrollTop - element.clientHeight;
    setFollowing(distanceFromEnd <= FOLLOW_THRESHOLD_PX);
  };

  const resume = (): void => {
    setFollowing(true);
    scrollToEnd();
  };

  if (messages.length === 0) {
    return (
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        <EmptyState onPick={onPickExample} />
      </div>
    );
  }

  return (
    <div
      ref={scrollerRef}
      onScroll={onScroll}
      className="relative flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-1 py-2"
    >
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
      {following ? null : (
        <button
          type="button"
          onClick={resume}
          className="sticky bottom-2 mx-auto inline-flex h-9 items-center rounded-full border border-gray-200 bg-white px-3 text-xs font-medium text-gray-700 shadow focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 focus-visible:ring-offset-2"
        >
          ↓ New messages
        </button>
      )}
    </div>
  );
}
