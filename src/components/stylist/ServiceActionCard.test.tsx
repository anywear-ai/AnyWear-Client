// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

import ServiceActionCard from './ServiceActionCard';
import { StylistActionContext, type StylistActionContextValue } from './service-action-context';
import { ServiceActionsClient, type ActionView } from '../../lib/chat/actions-api';

vi.mock('@/api/endpoints/outfits/outfits', () => ({
  useGetOutfits: () => ({ data: { outfits: [] }, isLoading: false, isError: false, refetch: vi.fn() }),
}));
vi.mock('@/api/endpoints/wardrobe/wardrobe', () => ({
  useGetWardrobe: () => ({ data: [], isLoading: false, isError: false, refetch: vi.fn() }),
}));

const ACTION = '11111111-1111-4111-8111-111111111111';
const APPROVAL = '22222222-2222-4222-8222-222222222222';
const MESSAGE = '33333333-3333-4333-8333-333333333333';

function actionView(overrides: Partial<ActionView> = {}): ActionView {
  return {
    action_id: ACTION,
    approval_id: APPROVAL,
    kind: 'vto.start',
    status: 'proposed',
    gate_seq: 2,
    selection: {
      mode: 'outfit',
      outfit_id: '55555555-5555-4555-8555-555555555555',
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

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function renderCard(fetchImpl: (url: string, init: RequestInit) => Promise<Response>) {
  const actions = new ServiceActionsClient({
    baseUrl: 'http://service.test',
    clientVersion: 26,
    getAuthToken: async () => 'token',
    fetch: fetchImpl,
  });
  const refresh = vi.fn();
  const sendSelectionChoice = vi.fn(async () => undefined);
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const context = (refreshKey: number): StylistActionContextValue => ({
    actions,
    refreshKey,
    refresh,
    selectionEnabled: true,
    sendSelectionChoice,
  });
  const element = (refreshKey: number) => (
    <QueryClientProvider client={queryClient}>
      <StylistActionContext.Provider value={context(refreshKey)}>
        <ServiceActionCard
          actionId={ACTION}
          approvalId={APPROVAL}
          kind="vto.start"
          sourceMessageId={MESSAGE}
        />
      </StylistActionContext.Provider>
    </QueryClientProvider>
  );
  const rendered = render(element(0));
  return {
    rendered,
    refresh,
    sendSelectionChoice,
    bump: () => rendered.rerender(element(1)),
  };
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('#554 Service action card', () => {
  it('shows Service-derived selection and cost; registered is a non-actionable preparing state until proposed', async () => {
    const registered = actionView({ status: 'registered' });
    const proposed = actionView({ status: 'proposed' });
    let reads = 0;
    const fetchImpl = vi.fn(async () => json(reads++ === 0 ? registered : proposed));
    const { bump } = renderCard(fetchImpl);
    expect(await screen.findByText('Try-on · Weekend Casual')).toBeInTheDocument();
    expect(screen.getByText('1 daily AI credit')).toBeInTheDocument();
    expect(screen.getByText('Preparing')).toBeInTheDocument();
    expect(screen.getByText('Preparing your proposal…')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Deny' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Change selection' })).toBeNull();

    bump();
    expect(await screen.findByRole('button', { name: 'Allow' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Deny' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Change selection' })).toBeInTheDocument();
    expect(screen.getByText('Waiting for your decision')).toBeInTheDocument();
    const card = document.querySelector('[data-slot="stylist-service-action"]');
    expect(card?.getAttribute('data-action-status')).toBe('proposed');
    expect(card?.getAttribute('data-approval-id')).toBe(APPROVAL);
  });

  it('Allow calls the Service decision route directly and replaces the controls with the outcome', async () => {
    const calls: Array<{ url: string; body: unknown }> = [];
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      if (url.endsWith('/decision')) {
        calls.push({ url, body: JSON.parse(String(init.body)) });
        return json(actionView({ status: 'confirmed', decided_at: '2026-12-22T11:00:00.000Z' }));
      }
      return json(actionView());
    });
    const { refresh } = renderCard(fetchImpl);
    fireEvent.click(await screen.findByRole('button', { name: 'Allow' }));
    await waitFor(() => expect(screen.getByText('Approved')).toBeInTheDocument());
    expect(calls).toEqual([{
      url: `http://service.test/chat/actions/${ACTION}/decision`,
      body: { approval_id: APPROVAL, decision: 'allow' },
    }]);
    expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull();
    expect(refresh).toHaveBeenCalled();
  });

  it('a 409 action_closed replaces controls with the Service current outcome; it never retries the old action', async () => {
    const closed = actionView({
      status: 'cancelled',
      error_code: 'superseded_by_selection_change',
      terminal_at: '2026-12-22T11:10:00.000Z',
    });
    let closedNow = false;
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.endsWith('/decision')) {
        closedNow = true;
        return json({ error: 'action_closed', action: closed }, 409);
      }
      return json(closedNow ? closed : actionView());
    });
    renderCard(fetchImpl);
    fireEvent.click(await screen.findByRole('button', { name: 'Allow' }));
    expect(await screen.findByText('Your selection change replaced this proposal.')).toBeInTheDocument();
    expect(screen.getByText('Cancelled')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Deny' })).toBeNull();
  });

  it('daily_credits_exhausted keeps the proposed action actionable with a bounded message', async () => {
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.endsWith('/decision')) return json({ error: 'daily_credits_exhausted' }, 429);
      return json(actionView());
    });
    renderCard(fetchImpl);
    fireEvent.click(await screen.findByRole('button', { name: 'Allow' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('You have used today’s AI credits.');
    expect(screen.getByRole('button', { name: 'Allow' })).toBeInTheDocument();
    expect(screen.getByText('Waiting for your decision')).toBeInTheDocument();
  });

  it('renders ordered garment names/count from the frozen selection and the closed outcome with no controls', async () => {
    const fetchImpl = vi.fn(async () => json(actionView({
      status: 'expired',
      error_code: 'proposal_expired',
      selection: {
        mode: 'items',
        count: 2,
        items: [
          { wearable_item_id: 'a', name: 'White Shirt', image_id: null },
          { wearable_item_id: 'b', name: 'Blue Jeans', image_id: null },
        ],
      },
    })));
    renderCard(fetchImpl);
    expect(await screen.findByText('Try-on · 2 garments')).toBeInTheDocument();
    expect(screen.getByText('White Shirt')).toBeInTheDocument();
    expect(screen.getByText('Blue Jeans')).toBeInTheDocument();
    expect(screen.getByText('This proposal expired.')).toBeInTheDocument();
    expect(screen.getByText('Expired')).toBeInTheDocument();
    expect(screen.queryAllByRole('button')).toHaveLength(0);
  });

  it('opens the existing #529 chooser for Change selection instead of revising the action in place', async () => {
    const urls: string[] = [];
    const fetchImpl = vi.fn(async (url: string) => {
      urls.push(url);
      return json(actionView());
    });
    renderCard(fetchImpl);
    fireEvent.click(await screen.findByRole('button', { name: 'Change selection' }));
    expect(await screen.findByText('Change try-on selection')).toBeInTheDocument();
    expect(urls.some((url) => url.includes('/selection'))).toBe(false);
    expect(urls.some((url) => url.includes('/decision'))).toBe(false);
  });

  it('keeps Allow/Deny while try_on_selection is unavailable; only the chooser is gated', async () => {
    const actions = new ServiceActionsClient({
      baseUrl: 'http://service.test',
      clientVersion: 26,
      getAuthToken: async () => 'token',
      fetch: async () => json(actionView()),
    });
    render(
      <QueryClientProvider client={new QueryClient()}>
        <StylistActionContext.Provider value={{
          actions,
          refreshKey: 0,
          refresh: () => undefined,
          selectionEnabled: false,
          sendSelectionChoice: async () => undefined,
        }}>
          <ServiceActionCard actionId={ACTION} approvalId={APPROVAL} kind="vto.start" sourceMessageId={MESSAGE} />
        </StylistActionContext.Provider>
      </QueryClientProvider>,
    );
    expect(await screen.findByRole('button', { name: 'Allow' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Deny' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Change selection' })).toBeNull();
  });
});
