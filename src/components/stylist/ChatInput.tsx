import { type ChangeEvent, type KeyboardEvent, useRef, useState } from 'react';
import { ArrowRight, LoaderCircle } from 'lucide-react';
import { Button } from '../ui/button';
import { Textarea } from '../ui/textarea';

/** The composer's cap, in characters. */
export const MAX_CHAT_MESSAGE_LENGTH = 1000;

/** What one send did: `ok` clears the field, a refusal keeps the draft for an edit. */
export interface SendResult {
  readonly ok: boolean;
}

const COUNTER_THRESHOLD = 800;
/** §4.2: the field grows to four lines and then scrolls. */
const MAX_INPUT_HEIGHT_PX = 96;
const MIN_INPUT_HEIGHT_PX = 44;

interface ChatInputProps {
  disabled: boolean;
  /** Whether a reply is streaming: the send control shows its spinner. */
  streaming: boolean;
  onSend: (text: string) => Promise<SendResult>;
}

/**
 * The composer.
 *
 * Enter sends and Shift+Enter starts a new line, which is the keyboard contract
 * the design states. The text is kept when the send reports a refusal, so a
 * `422` costs an edit rather than a retype; only a sent turn clears the field.
 *
 * §4.2's field details: the textarea auto-resizes up to four lines, the send
 * control is an arrow icon with the accessible name `Send`, and it shows a
 * spinner while a reply streams.
 */
export default function ChatInput({ disabled, streaming, onSend }: ChatInputProps) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const fieldRef = useRef<HTMLTextAreaElement | null>(null);

  const resize = (): void => {
    const field = fieldRef.current;
    if (field === null) return;
    field.style.height = 'auto';
    const height = Math.min(Math.max(field.scrollHeight, MIN_INPUT_HEIGHT_PX), MAX_INPUT_HEIGHT_PX);
    field.style.height = `${height}px`;
  };

  const submit = async (): Promise<void> => {
    const value = text.trim();
    if (value === '' || disabled || sending) return;
    setSending(true);
    try {
      const result = await onSend(value);
      if (result.ok) {
        setText('');
        const field = fieldRef.current;
        if (field !== null) field.style.height = '';
      }
    } finally {
      setSending(false);
    }
  };

  const handleChange = (event: ChangeEvent<HTMLTextAreaElement>): void => {
    setText(event.target.value);
    resize();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key !== 'Enter' || event.shiftKey) return;
    event.preventDefault();
    void submit();
  };

  return (
    <div className="flex items-end gap-2 border-t bg-background px-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] pt-2">
      <div className="flex-1">
        <Textarea
          ref={fieldRef}
          aria-label="Chat message"
          value={text}
          rows={1}
          maxLength={MAX_CHAT_MESSAGE_LENGTH}
          onChange={handleChange}
          onKeyDown={handleKeyDown}
          className="min-h-11 w-full resize-none"
        />
        {text.length > COUNTER_THRESHOLD ? (
          <p className="mt-1 text-right text-xs text-muted-foreground">
            {text.length}/{MAX_CHAT_MESSAGE_LENGTH}
          </p>
        ) : null}
      </div>
      <Button
        type="button"
        size="icon-lg"
        aria-label="Send"
        aria-busy={streaming}
        disabled={disabled}
        onClick={() => { void submit(); }}
        className="h-11 w-11"
      >
        {streaming ? (
          <LoaderCircle aria-hidden="true" data-chat-send-spinner="true" className="animate-spin" />
        ) : (
          <ArrowRight aria-hidden="true" />
        )}
      </Button>
    </div>
  );
}
