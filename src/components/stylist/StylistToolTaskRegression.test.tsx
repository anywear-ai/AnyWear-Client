// @vitest-environment jsdom
//
// Regression coverage for the #559 tool-call / subagent task composition:
// a root tool_call + tool_result keeps its own "1 tool call" group while a
// task_card renders as a separate titled, collapsed task card; and an
// ephemeral `task` stream event is a titled in-progress task card, never a
// transient generic tool-call group that the accepted task card overwrites.

import { afterEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import {
  AssistantRuntimeProvider,
  ExportedMessageRepository,
  useExternalStoreRuntime,
  type ExternalStoreAdapter,
} from '@assistant-ui/react';

vi.mock('@/api/endpoints/outfits/outfits', () => ({
  useGetOutfits: () => ({ data: { outfits: [] }, isLoading: false, isError: false, refetch: vi.fn() }),
}));
vi.mock('@/api/endpoints/wardrobe/wardrobe', () => ({
  useGetWardrobe: () => ({ data: [], isLoading: false, isError: false, refetch: vi.fn() }),
}));
vi.mock('@/api/endpoints/vto/vto', () => ({}));

import { SessionAssistantMessage, SessionThread } from './SessionThread';
import StylistTaskGroup from './StylistTaskCard';
import { StylistRunTruthContext } from './stylist-run-activity-context';
import { toBranchableItems } from '../../lib/chat/messages';
import type { ChatMessageView } from '../../lib/chat/chat-session-api';

const USER = '11111111-1111-4111-8111-111111111111';
const ASSISTANT = '22222222-2222-4222-8222-222222222222';

function acceptedMessage(): ChatMessageView {
  return {
    message_id: ASSISTANT,
    parent_id: USER,
    role: 'assistant',
    status: 'complete',
    parts: [
      { type: 'text', text: 'Here is my advice.' },
      { type: 'tool_call', tool_call_id: 'call-weather', name: 'get_weather', args: { city: 'Shanghai' }, args_truncated: false },
      { type: 'tool_result', tool_call_id: 'call-weather', name: 'get_weather', text: '18 degrees', state: 'done' },
      {
        type: 'task_card',
        task_id: 'call-task',
        title: 'Find wardrobe facts',
        subagent_type: 'wardrobe_scout',
        state: 'done',
        children: [{ role: 'assistant', text: 'Wardrobe has three jackets.', state: 'done' }],
      },
      { type: 'text', text: 'Final advice.' },
    ],
    version: 1,
    reply_id: ASSISTANT,
    created_at: '2026-12-22T11:00:00.000Z',
    terminal_at: '2026-12-22T11:00:01.000Z',
    error_code: null,
  };
}

function runningMessage(): ChatMessageView {
  return {
    message_id: ASSISTANT,
    parent_id: USER,
    role: 'assistant',
    status: 'running',
    parts: [],
    version: 1,
    reply_id: ASSISTANT,
    created_at: '2026-12-22T11:00:00.000Z',
    terminal_at: null,
    error_code: null,
  };
}

function RuntimeMessage({ message, ephemeral }: {
  readonly message: ChatMessageView;
  readonly ephemeral?: Parameters<typeof toBranchableItems>[1];
}) {
  const user: ChatMessageView = {
    message_id: USER,
    parent_id: null,
    role: 'user',
    status: 'complete',
    parts: [{ type: 'text', text: 'What should I wear?' }],
    version: 1,
    reply_id: null,
    created_at: '2026-12-22T10:59:00.000Z',
    terminal_at: null,
    error_code: null,
  };
  const items = toBranchableItems([user, message], ephemeral);
  const adapter: ExternalStoreAdapter = {
    messageRepository: ExportedMessageRepository.fromBranchableArray(items, { headId: message.message_id }),
    onNew: async () => undefined,
    isRunning: message.status === 'running',
  };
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

describe('#559 tool-call group and subagent task card', () => {
  it('keeps the normal "1 tool call" group AND the separate titled, collapsed task card', async () => {
    render(<RuntimeMessage message={acceptedMessage()} />);

    const toolGroup = await screen.findByRole('button', { name: '1 tool call' });
    expect(toolGroup).toBeInTheDocument();

    const taskCard = document.querySelector('[data-slot="task-card"]');
    expect(taskCard).not.toBeNull();
    expect(taskCard?.closest('[data-slot="tool-group-root"]')).toBeNull();
    const taskButton = taskCard?.querySelector('button');
    expect(taskButton?.textContent).toContain('Wardrobe scout');
    expect(taskButton?.textContent).not.toContain('Find wardrobe facts');
    expect(taskButton?.getAttribute('aria-expanded')).toBe('false');
    // The task's transcript stays collapsed until the reader opens the card.
    expect(screen.queryByText('Wardrobe has three jackets.')).toBeNull();
    fireEvent.click(taskButton!);
    expect(await screen.findByText('Wardrobe has three jackets.')).toBeInTheDocument();
    expect(taskButton?.getAttribute('aria-expanded')).toBe('true');
    // The regular tool-call group is still present and separately operable.
    expect(screen.getByRole('button', { name: '1 tool call' })).toBe(toolGroup);
  });

  it('renders an ephemeral task tool event as a titled in-progress task card, not inside the generic tool group', async () => {
    render(
      <RuntimeMessage
        message={runningMessage()}
        ephemeral={{
          replyId: ASSISTANT,
          text: '',
          tools: [
            { tool_call_id: 'call-weather', name: 'get_weather', done: false, ok: null },
            { tool_call_id: 'call-task', name: 'task', done: false, ok: null },
          ],
        }}
      />,
    );

    const toolGroup = await screen.findByRole('button', { name: '1 tool call' });
    expect(toolGroup).toBeInTheDocument();
    // Only the ordinary tool is counted in the generic group.
    expect(screen.queryByRole('button', { name: '2 tool calls' })).toBeNull();

    const taskCard = document.querySelector('[data-slot="task-card"]');
    expect(taskCard).not.toBeNull();
    expect(taskCard?.closest('[data-slot="tool-group-root"]')).toBeNull();
    expect(taskCard?.querySelector('button')?.textContent).toContain('Delegated task');
    expect(taskCard?.getAttribute('data-state')).toBe('working');
  });
});
