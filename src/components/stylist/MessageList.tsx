import type { ReactNode } from 'react';
import { AuiIf, ThreadPrimitive } from '@assistant-ui/react';

import AssistantMessage from './AssistantMessage';
import EmptyState from './EmptyState';
import TypingIndicator from './TypingIndicator';
import UserMessage from './UserMessage';

interface MessageListProps {
  /** Whether a reply is arriving. A run parked on a person is not streaming. */
  readonly streaming: boolean;
  readonly onPickExample: (text: string) => void;
  /** Interrupt cards, rendered inside the conversation after the messages. */
  readonly children?: ReactNode;
}

/**
 * The transcript.
 *
 * `ThreadPrimitive` owns the message list, the scroll viewport and the empty
 * state; this component only supplies the two message renderers and the
 * per-message parts inside them. `streaming` is the runtime's own run state, so
 * the typing indicator appears exactly while a reply is arriving — a run parked
 * on an approval or a grant is not running, and claims no stream.
 */
export default function MessageList({ streaming, onPickExample, children }: MessageListProps) {
  return (
    <ThreadPrimitive.Root
      data-chat-transcript="true"
      className="relative flex min-h-0 flex-1 flex-col"
    >
      <ThreadPrimitive.Viewport className="flex flex-1 flex-col gap-3 overflow-y-auto px-1 py-2">
        <AuiIf condition={(state) => state.thread.isEmpty}>
          <EmptyState onPick={onPickExample} />
        </AuiIf>
        <ThreadPrimitive.Messages>
          {({ message }) => (message.role === 'user' ? <UserMessage /> : <AssistantMessage />)}
        </ThreadPrimitive.Messages>
        {children}
        {streaming ? <TypingIndicator /> : null}
      </ThreadPrimitive.Viewport>
    </ThreadPrimitive.Root>
  );
}
