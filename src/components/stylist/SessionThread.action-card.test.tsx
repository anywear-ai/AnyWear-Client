// @vitest-environment jsdom
//
// Real pinned external-store runtime integration: Agent-owned v1 action parts
// render as visible product cards without opening a generic tool group; old v7
// action parts (no version) render inert historical content and never call an
// endpoint.

import { useMemo, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import {
  AssistantRuntimeProvider,
  ExportedMessageRepository,
  useExternalStoreRuntime,
  type ExternalStoreAdapter,
  type ThreadMessageLike,
} from '@assistant-ui/react';

import { SessionAssistantMessage, SessionThread } from './SessionThread';
import StylistTaskGroup from './StylistTaskCard';
import { StylistActionContext, type StylistActionContextValue } from './agent-action-context';
import { ActionEffectsClient } from '../../lib/chat/action-effects-api';
import { ChatMessagesClient, parseMessageView, type ChatActionPart, type ChatMessageView } from '../../lib/chat/chat-session-api';
import { deriveActionConfirmationKey } from '../../lib/chat/action-confirmation';
import { applyMessageView, toBranchableItems, type ChatBranchableItem } from '../../lib/chat/messages';

vi.mock('@/api/endpoints/outfits/outfits', () => ({
  useGetOutfits: () => ({ data: { outfits: [] }, isLoading: false, isError: false, refetch: vi.fn() }),
}));
vi.mock('@/api/endpoints/wardrobe/wardrobe', () => ({
  useGetWardrobe: () => ({ data: [], isLoading: false, isError: false, refetch: vi.fn() }),
}));

const THREAD = '11111111-1111-4111-8111-111111111111';
const USER = '11111111-1111-4111-8111-111111111112';
const ASSISTANT = '22222222-2222-4222-8222-222222222222';
const ASSISTANT_2 = '22222222-2222-4222-8222-222222222223';
const READ_ONLY = '33333333-3333-4333-8333-333333333333';
const ACTION_1 = '55555555-5555-4555-8555-555555555555';
const ACTION_2 = '55555555-5555-4555-8555-555555555556';
const GENERATION = '66666666-6666-4666-8666-666666666666';
const OUTFIT = '77777777-7777-4777-8777-777777777777';

function v1Action(actionId: string): ChatActionPart {
  return {
    type: 'action',
    version: 1,
    action_id: actionId,
    kind: 'vto.start',
    request: { outfit_id: OUTFIT },
    selection: { mode: 'outfit', outfit_id: OUTFIT, outfit_name: 'Weekend Casual' },
    credit_cost: 1,
    created_at: '2026-12-22T10:00:00.000Z',
  };
}

function view(
  messageId: string,
  parentId: string | null,
  parts: ChatMessageView['parts'],
  role: ChatMessageView['role'] = 'assistant',
  version = 2,
): ChatMessageView {
  return {
    message_id: messageId,
    parent_id: parentId,
    role,
    status: 'complete',
    parts,
    version,
    created_at: '2026-12-22T11:00:00.000Z',
    terminal_at: role === 'assistant' ? '2026-12-22T11:00:01.000Z' : null,
    error_code: null,
  };
}

function storedConversation(): ChatMessageView[] {
  return [
    view(USER, null, [{ type: 'text', text: 'Please show my try-on options.' }], 'user', 1),
    view(ASSISTANT, USER, [
      { type: 'text', text: 'First option.' },
      v1Action(ACTION_1),
    ]),
    view(ASSISTANT_2, ASSISTANT, [
      { type: 'text', text: 'Second option.' },
      v1Action(ACTION_2),
    ]),
  ];
}

function readOnlyToolMessage(): ThreadMessageLike {
  return {
    id: READ_ONLY,
    role: 'assistant',
    content: [{
      type: 'tool-call',
      toolCallId: 'tool-1',
      toolName: 'query_wardrobe',
      args: { category: 'outerwear' },
      argsText: '{"category":"outerwear"}',
    }],
    createdAt: new Date('2026-12-22T11:00:02.000Z'),
    status: { type: 'complete', reason: 'stop' },
    metadata: { custom: {} },
  };
}

function RuntimeConversation({
  items,
  headId,
  fetchImpl,
}: {
  readonly items: readonly ChatBranchableItem[];
  readonly headId: string;
  readonly fetchImpl: (url: string, init: RequestInit) => Promise<Response>;
}) {
  const adapter = useMemo<ExternalStoreAdapter>(() => ({
    messageRepository: ExportedMessageRepository.fromBranchableArray(items, { headId }),
    onNew: async () => undefined,
    isRunning: false,
  }), [items, headId]);
  const runtime = useExternalStoreRuntime(adapter);
  const context = useMemo<StylistActionContextValue>(() => {
    const config = {
      baseUrl: 'http://service.test',
      clientVersion: 27,
      getAuthToken: async () => 'owner-token',
      fetch: fetchImpl,
    };
    const effects = new ActionEffectsClient(config);
    const messages = new ChatMessagesClient(config);
    return {
      effects,
      selectionEnabled: true,
      saveActionState: async (assistantMessageId, input) => messages.postActionState(THREAD, assistantMessageId, input),
      refreshHistory: async () => undefined,
      sendSelectionChoice: async () => undefined,
    };
  }, [fetchImpl]);
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <StylistActionContext.Provider value={context}>
        <SessionThread
          autoFocus={false}
          components={{ AssistantMessage: SessionAssistantMessage, TaskGroup: StylistTaskGroup }}
        />
      </StylistActionContext.Provider>
    </AssistantRuntimeProvider>
  );
}

function submittedView(): ChatMessageView {
  const message = storedConversation()[2]!;
  return {
    ...message,
    version: 3,
    parts: [
      ...message.parts,
      {
        type: 'action_state',
        version: 1,
        action_id: ACTION_2,
        state: 'submitted',
        effect_id: GENERATION,
      },
    ],
  };
}

function LiveRuntimeConversation({
  fetchImpl,
}: {
  readonly fetchImpl: (url: string, init: RequestInit) => Promise<Response>;
}) {
  const [messages, setMessages] = useState<ChatMessageView[]>(storedConversation());
  const items = useMemo<ChatBranchableItem[]>(() => [
    ...toBranchableItems(messages, THREAD),
    { message: readOnlyToolMessage(), parentId: ASSISTANT_2 },
  ], [messages]);
  const adapter = useMemo<ExternalStoreAdapter>(() => ({
    messageRepository: ExportedMessageRepository.fromBranchableArray(items, { headId: READ_ONLY }),
    onNew: async () => undefined,
    isRunning: false,
  }), [items]);
  const runtime = useExternalStoreRuntime(adapter);
  const context = useMemo<StylistActionContextValue>(() => {
    const config = {
      baseUrl: 'http://service.test',
      clientVersion: 27,
      getAuthToken: async () => 'owner-token',
      fetch: fetchImpl,
    };
    const effects = new ActionEffectsClient(config);
    const messagesClient = new ChatMessagesClient(config);
    return {
      effects,
      selectionEnabled: true,
      saveActionState: async (assistantMessageId, input) => {
        const returned = await messagesClient.postActionState(THREAD, assistantMessageId, input);
        setMessages((previous) => {
          const merged = applyMessageView(previous, returned);
          return merged.applied ? [...merged.messages] : previous;
        });
        return returned;
      },
      refreshHistory: async () => undefined,
      sendSelectionChoice: async () => undefined,
    };
  }, [fetchImpl]);
  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <StylistActionContext.Provider value={context}>
        <SessionThread
          autoFocus={false}
          components={{ AssistantMessage: SessionAssistantMessage, TaskGroup: StylistTaskGroup }}
        />
      </StylistActionContext.Provider>
    </AssistantRuntimeProvider>
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('Agent-owned action cards in the real external-store thread', () => {
  it('renders every visible v1 card; only the newest open card is current, older Allow/Deny stay usable, and read-only tools stay grouped', async () => {
    const items: ChatBranchableItem[] = [
      ...toBranchableItems(storedConversation(), THREAD),
      { message: readOnlyToolMessage(), parentId: ASSISTANT_2 },
    ];
    const fetchImpl = vi.fn(async (): Promise<Response> => new Response('{}', { status: 500 }));
    render(<RuntimeConversation items={items} headId={READ_ONLY} fetchImpl={fetchImpl} />);

    const cards = await screen.findAllByRole('group', { name: 'Stylist action proposal' });
    expect(cards).toHaveLength(2);
    expect(cards[0]).toHaveAttribute('data-slot', 'stylist-service-action');
    expect(cards[0]).toHaveAttribute('data-action-id', ACTION_1);
    expect(cards[0]).toHaveAttribute('data-current', 'false');
    expect(cards[0]).toHaveAttribute('data-action-current', 'false');
    expect(cards[1]).toHaveAttribute('data-action-id', ACTION_2);
    expect(cards[1]).toHaveAttribute('data-current', 'true');
    expect(cards[0]?.closest('[data-slot="tool-group-root"]')).toBeNull();
    expect(cards[1]?.closest('[data-slot="tool-group-root"]')).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Allow' })).toHaveLength(2);
    expect(screen.getAllByRole('button', { name: 'Allow' }).every((button) => (button as HTMLButtonElement).disabled === false)).toBe(true);
    expect(screen.getAllByRole('button', { name: 'Deny' }).every((button) => (button as HTMLButtonElement).disabled === false)).toBe(true);
    expect(screen.getAllByText('Current')).toHaveLength(1);
    expect(screen.getByText('First option.')).toBeInTheDocument();
    expect(screen.getByText('Second option.')).toBeInTheDocument();

    const toolGroups = screen.getAllByRole('button', { name: '1 tool call' });
    expect(toolGroups).toHaveLength(1);
    expect(toolGroups[0]).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText(/query_wardrobe/)).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('renders an old v7 action without version as inert historical/unavailable with no Allow/Deny and no endpoint call', async () => {
    const legacy = parseMessageView({
      message_id: ASSISTANT,
      parent_id: USER,
      role: 'assistant',
      status: 'complete',
      parts: [
        { type: 'text', text: 'An earlier proposal.' },
        {
          type: 'action',
          action_id: ACTION_1,
          approval_id: '66666666-6666-4666-8666-666666666666',
          kind: 'vto.start',
        },
      ],
      version: 2,
      created_at: '2026-12-22T11:00:00.000Z',
      terminal_at: '2026-12-22T11:00:01.000Z',
      error_code: null,
    });
    expect(legacy?.parts[1]).toEqual({ type: 'legacy_action', action_id: ACTION_1, kind: 'vto.start' });
    const items = toBranchableItems([
      view(USER, null, [{ type: 'text', text: 'Old question' }], 'user', 1),
      legacy!,
    ], THREAD);
    const fetchImpl = vi.fn(async (): Promise<Response> => {
      throw new Error('legacy action must never hit any endpoint');
    });
    render(<RuntimeConversation items={items} headId={ASSISTANT} fetchImpl={fetchImpl} />);

    expect(await screen.findByText('This earlier proposal is no longer available.')).toBeInTheDocument();
    const card = document.querySelector('[data-slot="stylist-service-action"]');
    expect(card).toHaveAttribute('data-action-status', 'unavailable');
    expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Deny' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Change selection' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('serializes a real-runtime deferred Allow per card: its controls disable, the older open card stays usable, and the returned MessageView repaints submitted/pending', async () => {
    let resolveVto!: (response: Response) => void;
    const vtoGate = new Promise<Response>((resolve) => { resolveVto = resolve; });
    const vtoCalls: Array<{ body: unknown; key: string | null }> = [];
    const stateCalls: Array<{ path: string; body: unknown }> = [];
    const fetchImpl = vi.fn(async (url: string, init: RequestInit): Promise<Response> => {
      const path = new URL(url).pathname;
      if (path === '/vto/generations' && init.method === 'POST') {
        vtoCalls.push({
          body: JSON.parse(String(init.body)),
          key: new Headers(init.headers).get('Idempotency-Key'),
        });
        return vtoGate;
      }
      if (path.endsWith('/action-state') && init.method === 'POST') {
        stateCalls.push({ path, body: JSON.parse(String(init.body)) });
        return new Response(JSON.stringify(submittedView()), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (path === `/vto/generations/${GENERATION}` && init.method === 'GET') {
        return new Response(JSON.stringify({
          generation_id: GENERATION,
          status: 'Pending',
          error_message: null,
          imageId: null,
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return new Response(JSON.stringify({ error: 'not_found' }), { status: 404 });
    });
    render(<LiveRuntimeConversation fetchImpl={fetchImpl} />);
    const cards = await screen.findAllByRole('group', { name: 'Stylist action proposal' });
    expect(cards).toHaveLength(2);
    const older = within(cards[0]!);
    const current = within(cards[1]!);
    fireEvent.click(current.getByRole('button', { name: 'Allow' }));
    await waitFor(() => expect(vtoCalls).toHaveLength(1));
    expect(current.getByRole('button', { name: 'Allow' })).toBeDisabled();
    expect(current.getByRole('button', { name: 'Deny' })).toBeDisabled();
    // Serialization is per card: the older open card remains usable.
    expect(older.getByRole('button', { name: 'Allow' })).toBeEnabled();
    expect(older.getByRole('button', { name: 'Deny' })).toBeEnabled();
    expect(stateCalls).toHaveLength(0);
    expect(vtoCalls[0]).toEqual({
      body: { outfit_id: OUTFIT },
      key: await deriveActionConfirmationKey({
        conversationId: THREAD,
        assistantMessageId: ASSISTANT_2,
        actionId: ACTION_2,
        kind: 'vto.start',
      }),
    });

    await act(async () => {
      resolveVto(new Response(JSON.stringify({ generation_id: GENERATION, outfit_id: OUTFIT }), {
        status: 202,
        headers: { 'content-type': 'application/json' },
      }));
      await Promise.resolve();
    });
    await waitFor(() => expect(document.querySelector('[data-effect-state="pending"]')).not.toBeNull());
    expect(stateCalls).toEqual([{
      path: `/chat/threads/${THREAD}/messages/${ASSISTANT_2}/action-state`,
      body: { action_id: ACTION_2, state: 'submitted', effect_id: GENERATION },
    }]);
    const updatedCards = document.querySelectorAll<HTMLElement>('[data-slot="stylist-service-action"]');
    expect(updatedCards).toHaveLength(2);
    expect(updatedCards[1]).toHaveAttribute('data-action-status', 'submitted');
    expect(within(updatedCards[0]!).getByRole('button', { name: 'Allow' })).toBeEnabled();
    expect(within(updatedCards[1]!).queryByRole('button', { name: 'Allow' })).toBeNull();
    expect(within(updatedCards[1]!).getByRole('button', { name: 'Cancel' })).toBeEnabled();
  });
});
