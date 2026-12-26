// @vitest-environment jsdom
import { useMemo } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen } from '@testing-library/react';
import {
  AssistantRuntimeProvider,
  ExportedMessageRepository,
  useExternalStoreRuntime,
  type ExternalStoreAdapter,
} from '@assistant-ui/react';

import { SessionAssistantMessage, SessionThread } from './SessionThread';
import { toBranchableItems } from '../../lib/chat/messages';
import type { ChatMessageView } from '../../lib/chat/chat-session-api';

function assistantMessage(status: 'failed' | 'expired' | 'cancelled'): ChatMessageView {
  return {
    message_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    parent_id: null,
    role: 'assistant',
    status,
    parts: [{ type: 'text', text: 'Partial answer.' }],
    version: 3,
    reply_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    created_at: '2026-12-22T11:00:00.000Z',
    terminal_at: '2026-12-22T11:00:01.000Z',
    error_code: status === 'cancelled' ? 'stopped' : 'model_error',
  };
}

function RuntimeMessage({ message }: { readonly message: ChatMessageView }) {
  const items = useMemo(() => toBranchableItems([message]), [message]);
  const adapter = useMemo<ExternalStoreAdapter>(() => ({
    messageRepository: ExportedMessageRepository.fromBranchableArray(items, { headId: message.message_id }),
    onNew: async () => undefined,
    isRunning: false,
  }), [items, message.message_id]);
  const runtime = useExternalStoreRuntime(adapter);
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <SessionThread
        autoFocus={false}
        components={{ AssistantMessage: SessionAssistantMessage }}
      />
    </AssistantRuntimeProvider>
  );
}

afterEach(() => cleanup());

describe('durable assistant message errors', () => {
  it.each(['failed', 'expired'] as const)(
    'shows the message error for a %s reply without any run-truth context',
    async (status) => {
      render(<RuntimeMessage message={assistantMessage(status)} />);
      expect(await screen.findByText('Partial answer.')).toBeInTheDocument();
      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent('An error occurred');
      expect(alert).toHaveClass('aui-message-error-root');
    },
  );

  it('keeps a cancelled reply as a cancelled message without an error alert', async () => {
    render(<RuntimeMessage message={assistantMessage('cancelled')} />);
    expect(await screen.findByText('Partial answer.')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
