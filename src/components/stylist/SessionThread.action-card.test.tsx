// @vitest-environment jsdom
//
// #554 qualification regression: a settled assistant message whose stored
// `action` part becomes the app-owned `anywear.action` tool-call must show
// the Service action card in the real external-store runtime path without the
// reader expanding a generic tool group. A read-only tool call keeps its
// collapsed `group-tool` disclosure.

import { useMemo } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  AssistantRuntimeProvider,
  ExportedMessageRepository,
  useExternalStoreRuntime,
  type ExternalStoreAdapter,
  type ThreadMessageLike,
} from '@assistant-ui/react';

import { SessionAssistantMessage, SessionThread } from './SessionThread';
import StylistTaskGroup from './StylistTaskCard';
import { StylistActionContext, type StylistActionContextValue } from './service-action-context';
import { StylistRunTruthContext } from './stylist-run-activity-context';
import { ServiceActionsClient, type ActionView } from '../../lib/chat/actions-api';
import { toBranchableItems, type ChatBranchableItem } from '../../lib/chat/messages';
import type { ChatMessageView } from '../../lib/chat/chat-session-api';

vi.mock('@/api/endpoints/outfits/outfits', () => ({
  useGetOutfits: () => ({ data: { outfits: [] }, isLoading: false, isError: false, refetch: vi.fn() }),
}));
vi.mock('@/api/endpoints/wardrobe/wardrobe', () => ({
  useGetWardrobe: () => ({ data: [], isLoading: false, isError: false, refetch: vi.fn() }),
}));

const USER = '11111111-1111-4111-8111-111111111111';
const ASSISTANT = '22222222-2222-4222-8222-222222222222';
const READ_ONLY = '33333333-3333-4333-8333-333333333333';
const REPLY = '44444444-4444-4444-8444-444444444444';
const ACTION = '55555555-5555-4555-8555-555555555555';
const APPROVAL = '66666666-6666-4666-8666-666666666666';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function actionView(overrides: Partial<ActionView> = {}): ActionView {
  return {
    action_id: ACTION,
    approval_id: APPROVAL,
    kind: 'vto.start',
    status: 'proposed',
    gate_seq: 2,
    selection: {
      mode: 'outfit',
      outfit_id: '77777777-7777-4777-8777-777777777777',
      outfit_name: 'Weekend Casual',
    },
    credit_cost: 1,
    created_at: '2026-12-22T10:00:00.000Z',
    expires_at: '2099-12-23T10:00:00.000Z',
    decided_at: null,
    terminal_at: null,
    receipt: null,
    refund: null,
    error_code: null,
    ...overrides,
  };
}

/** The stored durable conversation: a user ask and the settled assistant reply. */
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
        { type: 'action', action_id: ACTION, approval_id: APPROVAL, kind: 'vto.start' },
      ],
      version: 2,
      reply_id: REPLY,
      created_at: '2026-12-22T11:00:00.000Z',
      terminal_at: '2026-12-22T11:00:01.000Z',
      error_code: null,
    },
  ];
}

/**
 * Durable messages carry only visible parts, so a raw read-only tool call no
 * longer has a stored shape. This is the legacy/unknown tool-call part that
 * `StylistToolCall` still renders through the official `ToolFallback`.
 */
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
  actions,
  refresh,
}: {
  readonly items: readonly ChatBranchableItem[];
  readonly headId: string;
  readonly actions: ServiceActionsClient;
  readonly refresh: () => void;
}) {
  const adapter = useMemo<ExternalStoreAdapter>(() => ({
    messageRepository: ExportedMessageRepository.fromBranchableArray(items, { headId }),
    onNew: async () => undefined,
    isRunning: false,
  }), [items, headId]);
  const runtime = useExternalStoreRuntime(adapter);
  const context = useMemo<StylistActionContextValue>(() => ({
    actions,
    refreshKey: 0,
    refresh,
    selectionEnabled: true,
    sendSelectionChoice: async () => undefined,
  }), [actions, refresh]);
  const [queryClient] = useMemo(() => [new QueryClient({ defaultOptions: { queries: { retry: false } } })], []);
  return (
    <QueryClientProvider client={queryClient}>
      <AssistantRuntimeProvider runtime={runtime}>
        <StylistActionContext.Provider value={context}>
          <StylistRunTruthContext.Provider value="live">
            <SessionThread
              autoFocus={false}
              components={{ AssistantMessage: SessionAssistantMessage, TaskGroup: StylistTaskGroup }}
            />
          </StylistRunTruthContext.Provider>
        </StylistActionContext.Provider>
      </AssistantRuntimeProvider>
    </QueryClientProvider>
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('#554 Service action card in the real external-store thread', () => {
  it('shows Allow/Deny without opening a tool group, while a read-only tool call stays collapsed', async () => {
    // Fresh conversation: the server-shaped stored rows become the branchable
    // repository directly, then the one legacy read-only tool call extends the
    // settled assistant path so its ordinary grouping is still exercised.
    const items: ChatBranchableItem[] = [
      ...toBranchableItems(storedConversation()),
      { message: readOnlyToolMessage(), parentId: ASSISTANT },
    ];
    const fetchImpl = vi.fn(async (url: string, init: RequestInit): Promise<Response> => {
      if (url.endsWith('/decision')) {
        expect(init.method).toBe('POST');
        expect(JSON.parse(String(init.body))).toEqual({ approval_id: APPROVAL, decision: 'allow' });
        return json(actionView({ status: 'confirmed', decided_at: '2026-12-22T11:05:00.000Z' }));
      }
      return json(actionView());
    });
    const actions = new ServiceActionsClient({
      baseUrl: 'http://service.test',
      clientVersion: 26,
      getAuthToken: async () => 'token',
      fetch: fetchImpl,
    });
    const refresh = vi.fn();
    render(<RuntimeConversation items={items} headId={READ_ONLY} actions={actions} refresh={refresh} />);

    // The Service action card is visible as a leaf of the settled assistant
    // message: no tool-group trigger was opened to reach it.
    expect(await screen.findByRole('button', { name: 'Allow' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Deny' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Change selection' })).toBeInTheDocument();
    expect(screen.getByText('Try-on · Weekend Casual')).toBeInTheDocument();
    expect(screen.getByText('Waiting for your decision')).toBeInTheDocument();
    expect(screen.getByText('I found your saved Outfit; here is the proposal.')).toBeInTheDocument();
    const card = document.querySelector('[data-slot="stylist-service-action"]');
    expect(card?.getAttribute('data-action-status')).toBe('proposed');
    expect(card?.getAttribute('data-approval-id')).toBe(APPROVAL);
    // Only the read-only tool call is grouped; the action card is not inside
    // any generic tool group.
    expect(card?.closest('[data-slot="tool-group-root"]')).toBeNull();
    const toolGroups = screen.getAllByRole('button', { name: '1 tool call' });
    expect(toolGroups).toHaveLength(1);

    // A read-only tool call is still inside the collapsed generic tool group.
    const toolGroup = toolGroups[0]!;
    expect(toolGroup).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText(/query_wardrobe/)).toBeNull();

    // Allow acts through the Service REST boundary and paints the outcome.
    fireEvent.click(screen.getByRole('button', { name: 'Allow' }));
    await waitFor(() => expect(screen.getByText('Approved')).toBeInTheDocument());
    expect(fetchImpl).toHaveBeenCalledWith(
      `http://service.test/chat/actions/${ACTION}/decision`,
      expect.objectContaining({ method: 'POST' }),
    );
    expect(refresh).toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull());
    expect(screen.getByText('Approved')).toBeInTheDocument();

    // The ordinary tool group still opens only when the reader opens it.
    fireEvent.click(toolGroup);
    expect(await screen.findByText(/query_wardrobe/)).toBeInTheDocument();
    expect(toolGroup).toHaveAttribute('aria-expanded', 'true');
  });
});
