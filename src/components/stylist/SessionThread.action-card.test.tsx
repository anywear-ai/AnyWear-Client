// @vitest-environment jsdom
//
// #559 qualification regression: an accepted assistant message whose stored
// `action` part becomes the app-owned `anywear.action` tool-call must show the
// Agent-owned action card in the real external-store runtime path without the
// reader expanding a generic tool group. A root read-only tool call keeps its
// collapsed `group-tool` disclosure.

import { useMemo, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  AssistantRuntimeProvider,
  ExportedMessageRepository,
  useExternalStoreRuntime,
  type ExternalStoreAdapter,
} from '@assistant-ui/react';

import { SessionAssistantMessage, SessionThread } from './SessionThread';
import StylistTaskGroup from './StylistTaskCard';
import StylistImageDataRenderer from './StylistImageDataRenderer';
import { StylistActionContext, type StylistActionContextValue } from './stylist-action-context';
import { StylistRunTruthContext } from './stylist-run-activity-context';
import type { AgentActionsClient } from '../../lib/chat/actions-api';
import type { AllowServiceExecutor } from '../../lib/chat/service-allow';
import { toBranchableItems, type ChatBranchableItem } from '../../lib/chat/messages';
import type { ChatMessageView } from '../../lib/chat/chat-session-api';

const selectionApi = vi.hoisted(() => {
  const outfitId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const ok = <T,>(data: T) => ({ data, isLoading: false, isError: false, isFetching: false, refetch: vi.fn() });
  return {
    outfitId,
    outfits: ok({
      outfits: [{
        id: outfitId,
        userId: 'owner',
        name: 'Weekend Casual',
        createdAt: '2026-01-01T00:00:00.000Z',
        wearableItems: [
          {
            id: '11111111-1111-4111-8111-111111111111',
            name: 'White Shirt',
            category: 'Top',
            images: [{ imageId: 'img-a', url: 'https://example.test/image' }],
            archivedAt: null,
          },
          {
            id: '22222222-2222-4222-8222-222222222222',
            name: 'Blue Jeans',
            category: 'Bottom',
            images: [{ imageId: 'img-b', url: 'https://example.test/image' }],
            archivedAt: null,
          },
        ],
      }],
    }),
    active: ok([]),
    archived: ok([]),
  };
});
vi.mock('@/api/endpoints/outfits/outfits', () => ({ useGetOutfits: () => selectionApi.outfits }));
vi.mock('@/api/endpoints/wardrobe/wardrobe', () => ({
  useGetWardrobe: (params?: { archive_status?: string }) => (
    params?.archive_status === 'archived' ? selectionApi.archived : selectionApi.active
  ),
}));

const USER = '11111111-1111-4111-8111-111111111111';
const ASSISTANT = '22222222-2222-4222-8222-222222222222';
const READ_ONLY = '33333333-3333-4333-8333-333333333333';
const REPLY = '44444444-4444-4444-8444-444444444444';
const ACTION = '55555555-5555-4555-8555-555555555555';

/** The accepted conversation: a user ask and the settled assistant reply. */
function storedConversation(): ChatMessageView[] {
  return [
    {
      message_id: USER,
      parent_id: null,
      role: 'user',
      status: 'complete',
      parts: [{ type: 'text', text: 'Please try my Weekend Casual outfit.' }],
      version: 1,
      reply_id: null,
      created_at: '2026-12-22T10:59:00.000Z',
      terminal_at: null,
      error_code: null,
    },
    {
      message_id: ASSISTANT,
      parent_id: USER,
      role: 'assistant',
      status: 'complete',
      parts: [
        { type: 'text', text: 'I found your saved Outfit; here is the proposal.' },
        {
          type: 'action',
          action_id: ACTION,
          kind: 'vto.start',
          state: 'open',
          disclosed_cost: { credits: 1, label: 'one daily AI credit' },
          summary: 'Try on Weekend Casual.',
          legacy: false,
          effect_id: null,
        },
      ],
      version: 2,
      reply_id: REPLY,
      created_at: '2026-12-22T11:00:00.000Z',
      terminal_at: '2026-12-22T11:00:01.000Z',
      error_code: null,
    },
  ];
}

/** A root read-only tool call with its bounded result, mapped by the real DTO mapper. */
function readOnlyToolMessage(): ChatMessageView {
  return {
    message_id: READ_ONLY,
    parent_id: ASSISTANT,
    role: 'assistant',
    status: 'complete',
    parts: [
      { type: 'tool_call', tool_call_id: 'tool-1', name: 'query_wardrobe', args: { category: 'outerwear' }, args_truncated: false },
      { type: 'tool_result', tool_call_id: 'tool-1', name: 'query_wardrobe', text: 'Two coats', state: 'done' },
    ],
    version: 2,
    reply_id: REPLY,
    created_at: '2026-12-22T11:00:02.000Z',
    terminal_at: '2026-12-22T11:00:03.000Z',
    error_code: null,
  };
}

function RuntimeConversation({
  items,
  headId,
  actionContext,
}: {
  readonly items: readonly ChatBranchableItem[];
  readonly headId: string;
  readonly actionContext: StylistActionContextValue;
}) {
  const adapter = useMemo<ExternalStoreAdapter>(() => ({
    messageRepository: ExportedMessageRepository.fromBranchableArray(items, { headId }),
    onNew: async () => undefined,
    isRunning: false,
  }), [items, headId]);
  const runtime = useExternalStoreRuntime(adapter);
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <StylistActionContext.Provider value={actionContext}>
        <StylistRunTruthContext.Provider value="live">
          <SessionThread
            autoFocus={false}
            components={{ AssistantMessage: SessionAssistantMessage, TaskGroup: StylistTaskGroup }}
          />
        </StylistRunTruthContext.Provider>
      </StylistActionContext.Provider>
    </AssistantRuntimeProvider>
  );
}

function SelectionRuntimeConversation({
  initialItems,
  headId,
  actionContext,
}: {
  readonly initialItems: readonly ChatBranchableItem[];
  readonly headId: string;
  readonly actionContext: StylistActionContextValue;
}) {
  const [items, setItems] = useState(initialItems);
  const [head, setHead] = useState(headId);
  const context = useMemo<StylistActionContextValue>(() => ({
    ...actionContext,
    sendSelectionChoice: async (selection, parentMessageId) => {
      await actionContext.sendSelectionChoice(selection, parentMessageId);
      const message: ChatMessageView = {
        message_id: 'user-selection',
        parent_id: ASSISTANT,
        role: 'user',
        status: 'complete',
        parts: [{ type: 'selection_choice', kind: 'vto.start', payload: selection }],
        version: 1,
        reply_id: null,
        created_at: '2026-12-22T11:01:00.000Z',
        terminal_at: null,
        error_code: null,
      };
      setItems((current) => [...current, ...toBranchableItems([message])]);
      setHead('user-selection');
    },
  }), [actionContext]);
  const adapter = useMemo<ExternalStoreAdapter>(() => ({
    messageRepository: ExportedMessageRepository.fromBranchableArray(items, { headId: head }),
    onNew: async () => undefined,
    isRunning: false,
  }), [items, head]);
  const runtime = useExternalStoreRuntime(adapter);
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <StylistActionContext.Provider value={context}>
        <StylistRunTruthContext.Provider value="live">
          <StylistImageDataRenderer />
          <SessionThread
            autoFocus={false}
            components={{ AssistantMessage: SessionAssistantMessage, TaskGroup: StylistTaskGroup }}
          />
        </StylistRunTruthContext.Provider>
      </StylistActionContext.Provider>
    </AssistantRuntimeProvider>
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('#559 Agent-owned action card in the real external-store thread', () => {
  it('shows the card and its warning without opening a tool group, while the root tool call stays collapsed', async () => {
    const items = toBranchableItems([...storedConversation(), readOnlyToolMessage()]);
    const allow = vi.fn();
    const actions = { allow, deny: vi.fn(), reportUnknown: vi.fn(), recordSubmitted: vi.fn() } as unknown as AgentActionsClient;
    const serviceAllow = { execute: vi.fn() } as unknown as AllowServiceExecutor;
    const refreshHistory = vi.fn();
    const context: StylistActionContextValue = {
      conversationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      actions,
      serviceAllow,
      refreshHistory,
      selectionEnabled: true,
      sendSelectionChoice: async () => undefined,
      actionableMessageIds: new Set([USER, ASSISTANT, READ_ONLY]),
    };
    render(<RuntimeConversation items={items} headId={READ_ONLY} actionContext={context} />);

    // The action card is a visible leaf of the accepted assistant message and
    // never inside a generic tool group; it shows the Agent state and warning.
    const card = document.querySelector('[data-slot="stylist-action-card"]');
    expect(card).not.toBeNull();
    expect(card?.getAttribute('data-action-state')).toBe('open');
    expect(card?.getAttribute('data-action-id')).toBe(ACTION);
    expect(card?.closest('[data-slot="tool-group-root"]')).toBeNull();
    expect(screen.getByRole('button', { name: 'Allow' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Deny' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /cancel/i })).toBeNull();
    expect(screen.getByText('Try on Weekend Casual.')).toBeInTheDocument();
    expect(screen.getByText('one daily AI credit')).toBeInTheDocument();
    expect(document.querySelector('[data-slot="stylist-action-idempotency-warning"]')?.textContent)
      .toContain('7-day');
    expect(document.querySelector('[data-slot="stylist-action-stop-note"]')?.textContent)
      .toContain('Stopping the chat reply does not cancel');
    expect(screen.queryByText('approval_id')).toBeNull();

    // Only the root read-only tool call is grouped, and it stays collapsed.
    const toolGroups = screen.getAllByRole('button', { name: '1 tool call' });
    expect(toolGroups).toHaveLength(1);
    expect(toolGroups[0]).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText(/query_wardrobe/)).toBeNull();

    // A card on a historical branch is inert: the accepted default branch owns
    // the only actionable copy.
    const historical: StylistActionContextValue = { ...context, actionableMessageIds: new Set([USER]) };
    cleanup();
    render(<RuntimeConversation items={items} headId={READ_ONLY} actionContext={historical} />);
    expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull();
    const historicalCard = document.querySelector('[data-slot="stylist-action-card"]');
    expect(historicalCard?.getAttribute('data-action-state')).toBe('open');
    expect(document.querySelector('[data-slot="stylist-action-readonly"]')?.textContent)
      .toContain('historical branch');

    // The ordinary tool group still opens only when the reader opens it.
    fireEvent.click(screen.getAllByRole('button', { name: '1 tool call' })[0]!);
    expect(await screen.findByText(/query_wardrobe/)).toBeInTheDocument();
  });

  it('Change selection opens the real chooser, sends the typed selection, and shows the new Try-on selection user message', async () => {
    const items = toBranchableItems(storedConversation());
    const sendSelectionChoice = vi.fn(async () => undefined);
    const context: StylistActionContextValue = {
      conversationId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      actions: {
        allow: vi.fn(),
        deny: vi.fn(),
        reportUnknown: vi.fn(),
        recordSubmitted: vi.fn(),
      } as unknown as AgentActionsClient,
      serviceAllow: { execute: vi.fn() } as unknown as AllowServiceExecutor,
      refreshHistory: vi.fn(),
      selectionEnabled: true,
      sendSelectionChoice,
      actionableMessageIds: new Set([USER, ASSISTANT]),
    };
    render(<SelectionRuntimeConversation initialItems={items} headId={ASSISTANT} actionContext={context} />);

    fireEvent.click(screen.getByRole('button', { name: 'Change selection' }));
    expect(await screen.findByRole('group', { name: 'Change try-on selection' })).toBeInTheDocument();
    fireEvent.click(await screen.findByRole('radio', { name: 'Weekend Casual, 2 garments' }));
    fireEvent.click(screen.getByRole('button', { name: 'Update selection' }));
    await waitFor(() => expect(sendSelectionChoice).toHaveBeenCalledWith(
      { mode: 'outfit', outfit_id: selectionApi.outfitId },
      ASSISTANT,
    ));
    await waitFor(() => expect(document.querySelector('[data-slot="anywear-selection-choice"]'))
      .toHaveTextContent('Try-on selection · saved Outfit'));
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Change try-on selection' })).toBeNull());
    expect(screen.getByRole('button', { name: 'Allow' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Deny' })).toBeInTheDocument();
  });
});
