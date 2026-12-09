import { type KeyboardEvent, useState } from 'react';
import type { SendResult } from '../../hooks/useAgentChat';
import { MAX_CHAT_MESSAGE_LENGTH } from '../../hooks/useAgentChat';

const COUNTER_THRESHOLD = 800;

interface ChatInputProps {
  disabled: boolean;
  onSend: (text: string) => Promise<SendResult>;
}

/**
 * The composer.
 *
 * Enter sends and Shift+Enter starts a new line, which is the keyboard contract
 * the design states. The text is kept when the send reports a refusal, so a
 * `422` costs an edit rather than a retype; only a sent turn clears the field.
 */
export default function ChatInput({ disabled, onSend }: ChatInputProps) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);

  const submit = async (): Promise<void> => {
    const value = text.trim();
    if (value === '' || disabled || sending) return;
    setSending(true);
    try {
      const result = await onSend(value);
      if (result.ok) setText('');
    } finally {
      setSending(false);
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key !== 'Enter' || event.shiftKey) return;
    event.preventDefault();
    void submit();
  };

  return (
    <div className="flex items-end gap-2 border-t border-gray-200 bg-white px-2 py-2">
      <div className="flex-1">
        <textarea
          aria-label="Chat message"
          value={text}
          rows={1}
          maxLength={MAX_CHAT_MESSAGE_LENGTH}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={handleKeyDown}
          className="min-h-11 w-full resize-none rounded-md border border-gray-300 px-3 py-2 text-sm text-gray-900 focus:border-indigo-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 focus-visible:ring-offset-2"
        />
        {text.length > COUNTER_THRESHOLD ? (
          <p className="mt-1 text-right text-xs text-gray-500">
            {text.length}/{MAX_CHAT_MESSAGE_LENGTH}
          </p>
        ) : null}
      </div>
      <button
        type="button"
        disabled={disabled}
        onClick={() => { void submit(); }}
        className="inline-flex h-11 items-center rounded-lg bg-indigo-600 px-4 text-sm font-medium text-white hover:bg-indigo-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50"
      >
        Send
      </button>
    </div>
  );
}
