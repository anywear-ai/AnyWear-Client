import {
  MessagePrimitive,
  type TextMessagePartProps,
} from '@assistant-ui/react';

import ChatMarkdown from './ChatMarkdown';
import ThinkingBlock from './ThinkingBlock';
import ToolCallCard from './ToolCallCard';

// The assistant message, rendered through assistant-ui's part model.
//
// `MessagePrimitive.Parts` walks the parts the runtime built from the AG-UI
// stream and asks this module for the components it has no default for. No
// component below folds a chunk: the text part arrives already assembled, the
// tool part already carries its status, and the reasoning part already carries
// its text. Hiding reasoning is the runtime's `showThinking` option, not a
// filter over an event log.

/**
 * One text part of the reply.
 *
 * The reply text is rendered by the surface's own inert markdown renderer, so a
 * reply containing `<script>` paints as text. While the part still streams, a
 * pulsing cursor sits after the text; it is `aria-hidden` because the run state
 * already announces the reply is arriving.
 */
function AssistantTextPart({ text, status }: TextMessagePartProps) {
  const streaming = status?.type === 'running';
  return (
    <div className="text-sm leading-6 text-gray-900">
      <ChatMarkdown text={text} />
      {streaming ? (
        <span
          aria-hidden="true"
          data-chat-cursor="true"
          className="ml-0.5 inline-block h-4 w-0.5 animate-pulse bg-gray-500 align-text-bottom"
        />
      ) : null}
    </div>
  );
}

/**
 * One assistant message: the container the parts render inside.
 *
 * `data-message-role="assistant"` is the stable hook a browser scenario can
 * select by, so a cross-repository test never depends on assistant-ui's internal
 * class names.
 */
export default function AssistantMessage() {
  return (
    <MessagePrimitive.Root
      data-message-role="assistant"
      className="mr-auto max-w-[85%] rounded-2xl rounded-bl-md border border-gray-200 bg-white p-3 shadow-sm"
    >
      <MessagePrimitive.Parts
        components={{
          Text: AssistantTextPart,
          Reasoning: ThinkingBlock,
          tools: { Fallback: ToolCallCard },
        }}
      />
    </MessagePrimitive.Root>
  );
}
