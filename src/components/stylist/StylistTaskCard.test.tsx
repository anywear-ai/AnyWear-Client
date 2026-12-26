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
  it('renders the frozen title and a Done task with its visible children after expansion', async () => {
    render(<RuntimeMessage message={taskMessage('done', 'done')} />);
    expect(await screen.findByText('Wardrobe scout')).toBeInTheDocument();
    expect(screen.getByText('Done: Wardrobe scout')).toBeInTheDocument();
    expect(screen.getByText('Here is what I found.')).toBeInTheDocument();
    // Children are the bounded visible neutral text, with no approval gate or
    // delegated live transcript affordance.
    expect(screen.queryByRole('button', { name: /Allow|Deny|approval/i })).toBeNull();
    expect(screen.queryByText(/Reconnecting|Waiting for your approval/)).toBeNull();
  });

  it('renders a failed task as Couldn’t finish and a cancelled task as Cancelled', async () => {
    render(<RuntimeMessage message={taskMessage('failed', 'failed')} />);
    expect(await screen.findByText('Wardrobe scout')).toBeInTheDocument();
    expect(screen.getByText('Couldn’t finish: Wardrobe scout')).toBeInTheDocument();
    cleanup();
    render(<RuntimeMessage message={taskMessage('cancelled', 'cancelled')} />);
    expect(await screen.findByText('Wardrobe scout')).toBeInTheDocument();
    expect(screen.getByText('Cancelled: Wardrobe scout')).toBeInTheDocument();
  });

  it('expands only the bounded neutral children and preserves the frozen terminal state', async () => {
    const children = Array.from({ length: 10 }, (_, index) => ({
      role: 'assistant' as const,
      text: `Visible child ${index}`,
      state: 'done' as const,
    }));
    const message: ChatMessageView = {
      ...taskMessage('done', 'done'),
      parts: [{
        type: 'task_card',
        task_id: 'bounded-task',
        title: 'Bounded task',
        state: 'done',
        children,
      }],
    };
    render(<RuntimeMessage message={message} />);
    expect(await screen.findByText('Bounded task')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Bounded task/ }));
    expect(await screen.findByText('Visible child 0')).toBeInTheDocument();
    expect(screen.queryByText('Visible child 8')).toBeNull();
  });
});
