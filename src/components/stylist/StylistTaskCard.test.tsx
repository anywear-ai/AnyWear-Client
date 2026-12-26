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
import StylistTaskGroup from './StylistTaskCard';
import { StylistRunTruthContext } from './stylist-run-activity-context';
import { toBranchableItems } from '../../lib/chat/messages';
import type { ChatMessageView } from '../../lib/chat/chat-session-api';

function taskMessage(
  state: 'done' | 'failed',
  childState: 'done' | 'failed',
  options: { readonly title?: string; readonly subagent_type?: string | null } = {},
): ChatMessageView {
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
        title: options.title ?? 'Wardrobe scout',
        subagent_type: options.subagent_type ?? null,
        state,
        children: [
          { role: 'assistant', text: 'Checked your wardrobe.', state: childState },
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
      <StylistRunTruthContext.Provider value="live">
        <SessionThread
          autoFocus={false}
          components={{ AssistantMessage: SessionAssistantMessage, TaskGroup: StylistTaskGroup }}
        />
      </StylistRunTruthContext.Provider>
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
  });

  it('renders a failed task as Couldn’t finish', async () => {
    render(<RuntimeMessage message={taskMessage('failed', 'failed')} />);
    expect(await screen.findByText('Wardrobe scout')).toBeInTheDocument();
    expect(screen.getByText('Couldn’t finish: Wardrobe scout')).toBeInTheDocument();
  });

  it('prefers the friendly subagent_type name over the task description title', async () => {
    render(<RuntimeMessage message={taskMessage('done', 'done', {
      title: 'Find wardrobe facts',
      subagent_type: 'wardrobe_scout',
    })} />);
    expect(await screen.findByText('Wardrobe scout')).toBeInTheDocument();
    expect(screen.getByText('Done: Wardrobe scout')).toBeInTheDocument();
    expect(screen.queryByText('Find wardrobe facts')).toBeNull();
  });
});
