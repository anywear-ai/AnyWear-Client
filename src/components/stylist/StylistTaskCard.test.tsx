// @vitest-environment jsdom
import { useMemo } from 'react';
import { afterEach, describe, expect, it } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import {
  AssistantRuntimeProvider,
  ExportedMessageRepository,
  useExternalStoreRuntime,
  type ExternalStoreAdapter,
} from '@assistant-ui/react';

import { SessionAssistantMessage, SessionThread } from './SessionThread';
import StylistTaskGroup from './StylistTaskCard';
import { toBranchableItems } from '../../lib/chat/messages';
import type { ChatMessageView } from '../../lib/chat/chat-session-api';

function taskMessage(state: 'done' | 'failed' | 'cancelled', childState: 'done' | 'failed' | 'cancelled'): ChatMessageView {
  return {
    message_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    parent_id: null,
    role: 'assistant',
    status: 'complete',
    parts: [
      { type: 'text', text: 'Here is what I found.' },
      {
        type: 'task_card',
        task_id: 'task-1',
        title: 'Wardrobe scout',
        state,
        children: [
          { role: 'assistant', text: 'Checked your wardrobe.', state: childState },
          { role: 'tool', text: 'query_wardrobe', state: childState },
        ],
      },
    ],
    version: 3,
    reply_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    created_at: '2026-12-22T11:00:00.000Z',
    terminal_at: '2026-12-22T11:00:01.000Z',
    error_code: null,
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
        components={{ AssistantMessage: SessionAssistantMessage, TaskGroup: StylistTaskGroup }}
      />
    </AssistantRuntimeProvider>
  );
}

afterEach(() => cleanup());

describe('durable task_card → official task composition', () => {
  it.each([
    ['done', 'Done'],
    ['failed', 'Couldn’t finish'],
    ['cancelled', 'Cancelled'],
  ] as const)('renders the frozen title, %s state and bounded visible children through the official TaskCard', async (state, stateLabel) => {
    render(<RuntimeMessage message={taskMessage(state, state)} />);
    expect(await screen.findByText('Wardrobe scout')).toBeInTheDocument();
    expect(screen.getByText(`${stateLabel}: Wardrobe scout`)).toBeInTheDocument();
    expect(screen.getByText('Here is what I found.')).toBeInTheDocument();
    expect(document.querySelector('[data-slot="task-card"]')).toHaveAttribute('data-state', state);

    // A durable task card has the frozen state, not runtime approval controls.
    expect(screen.queryByRole('button', { name: /Allow|Deny/ })).toBeNull();

    const toggle = screen.getByRole('button', { name: /Wardrobe scout/ });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('Checked your wardrobe.')).toBeNull();
    fireEvent.click(toggle);
    expect(await screen.findByText('Checked your wardrobe.')).toBeInTheDocument();
    expect(screen.getByText('query_wardrobe')).toBeInTheDocument();
    expect(document.querySelectorAll('[data-slot="aui_task-transcript-message"]')).toHaveLength(2);
  });
});
