import { MessagePrimitive, type TextMessagePartProps } from '@assistant-ui/react';

// One user turn: plain text, never markdown, right-aligned.

function UserTextPart({ text }: TextMessagePartProps) {
  return <p className="whitespace-pre-wrap text-sm">{text}</p>;
}

/**
 * One user message bubble.
 *
 * `data-message-role="user"` is the stable hook a browser scenario selects by.
 */
export default function UserMessage() {
  return (
    <MessagePrimitive.Root
      data-message-role="user"
      className="ml-auto max-w-[80%] rounded-xl bg-primary px-4 py-2 text-primary-foreground"
    >
      <MessagePrimitive.Parts components={{ Text: UserTextPart }} />
    </MessagePrimitive.Root>
  );
}
