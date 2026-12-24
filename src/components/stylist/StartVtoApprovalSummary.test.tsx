// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { PropsWithChildren } from 'react';

const api = vi.hoisted(() => ({
  outfits: { data: undefined, isLoading: false, isError: false, isFetching: false, refetch: vi.fn() } as any,
  active: { data: undefined, isLoading: false, isError: false, isFetching: false, refetch: vi.fn() } as any,
  archived: { data: undefined, isLoading: false, isError: false, isFetching: false, refetch: vi.fn() } as any,
}));

vi.mock('@/api/endpoints/outfits/outfits', () => ({
  useGetOutfits: () => api.outfits,
}));
vi.mock('@/api/endpoints/wardrobe/wardrobe', () => ({
  useGetWardrobe: (params?: { archive_status?: string }) => (
    params?.archive_status === 'archived' ? api.archived : api.active
  ),
}));

import StartVtoApprovalSummary from './StartVtoApprovalSummary';
import {
  VtoSelectionContext,
  type VtoSelectionContextValue,
} from './vto-selection-context';

const OUTFIT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OUTFIT_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const APPROVAL = 'approval-1';
const FUTURE = '2099-01-01T00:00:00.000Z';
const PAST = '2000-01-01T00:00:00.000Z';

const MESSAGE = 'Try on saved Outfit "Weekend Casual" — 2 garments: White Shirt, Blue Jeans. '
  + 'One daily AI credit is the estimated cost when you choose Allow. '
  + 'The virtual try-on starts only when you choose Allow. Nothing is generated or charged without your approval.';

function ok<T>(data: T) {
  return { data, isLoading: false, isError: false, isFetching: false, refetch: vi.fn() };
}

function garment(id: string, name: string | null) {
  return {
    id,
    ownerId: 'owner',
    name,
    images: [{ imageId: `image-${id}`, url: 'https://example.test/image' }],
    category: 'Top',
    taggingStatus: 'ready',
    taggingStateVersion: 1,
    taggingErrorCode: null,
    taggingErrorMessage: null,
    weatherTags: null,
    styleAttributes: null,
    isPublic: false,
    imageEmbedding: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    archivedAt: null,
  };
}

function defaultApi() {
  api.outfits = ok({
    outfits: [
      {
        id: OUTFIT,
        userId: 'owner',
        name: 'Weekend Casual',
        createdAt: '2026-01-01T00:00:00.000Z',
        wearableItems: [
          { id: A, name: 'White Shirt', category: 'Top', images: [{ imageId: 'i', url: 'https://example.test/i' }], archivedAt: null },
          { id: B, name: 'Blue Jeans', category: 'Bottom', images: [{ imageId: 'j', url: 'https://example.test/j' }], archivedAt: null },
        ],
      },
      {
        id: OUTFIT_B,
        userId: 'owner',
        name: 'Archived Look',
        createdAt: '2026-01-02T00:00:00.000Z',
        wearableItems: [
          { id: A, name: 'White Shirt', category: 'Top', images: [{ imageId: 'i', url: 'https://example.test/i' }], archivedAt: '2026-02-01T00:00:00.000Z' },
        ],
      },
    ],
  });
  api.active = ok([garment(A, 'White Shirt'), garment(B, 'Blue Jeans')]);
  api.archived = ok([]);
}

function value(overrides: Partial<VtoSelectionContextValue> = {}): VtoSelectionContextValue {
  return {
    enabled: true,
    currentGates: new Map([[APPROVAL, { expiresAt: FUTURE }]]),
    revise: vi.fn(async () => ({ kind: 'revised' as const })),
    focusRequest: null,
    consumeFocus: vi.fn(),
    announce: vi.fn(),
    ...overrides,
  };
}

function Provider({
  children,
  context,
}: PropsWithChildren<{ readonly context: VtoSelectionContextValue }>) {
  return <VtoSelectionContext.Provider value={context}>{children}</VtoSelectionContext.Provider>;
}

beforeEach(() => {
  vi.clearAllMocks();
  defaultApi();
  localStorage.clear();
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
});

describe('#529 StartVtoApprovalSummary', () => {
  it('renders the exact server summary, credit estimate and status beside the official gate', async () => {
    render(
      <Provider context={value()}>
        <StartVtoApprovalSummary approvalId={APPROVAL} message={MESSAGE} />
      </Provider>,
    );
    const summary = screen.getByRole('group', { name: 'Try-on selection summary' });
    expect(summary).toHaveTextContent('Try-on selection');
    expect(summary).toHaveTextContent('Waiting for your decision');
    expect(summary).toHaveTextContent(MESSAGE);
    expect(summary).toHaveTextContent('Weekend Casual');
    expect(summary).toHaveTextContent('2 garments: White Shirt, Blue Jeans');
    expect(summary).toHaveTextContent(/one daily AI credit/i);
    expect(summary).toHaveTextContent('starts only when you choose Allow');
    expect(screen.getByRole('button', { name: 'Change selection' })).toBeEnabled();
    // The summary is not itself an approval decision surface.
    expect(screen.queryByRole('button', { name: 'Allow' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Deny' })).toBeNull();
  });

  it('fails closed without capability, without a current gate, or after expiry', () => {
    const { rerender } = render(
      <Provider context={value({ enabled: false })}>
        <StartVtoApprovalSummary approvalId={APPROVAL} message={MESSAGE} />
      </Provider>,
    );
    expect(screen.queryByRole('group', { name: 'Try-on selection summary' })).toBeNull();

    rerender(
      <Provider context={value({ currentGates: new Map() })}>
        <StartVtoApprovalSummary approvalId={APPROVAL} message={MESSAGE} />
      </Provider>,
    );
    expect(screen.queryByRole('group', { name: 'Try-on selection summary' })).toBeNull();

    rerender(
      <Provider context={value({ currentGates: new Map([[APPROVAL, { expiresAt: PAST }]]) })}>
        <StartVtoApprovalSummary approvalId={APPROVAL} message={MESSAGE} />
      </Provider>,
    );
    expect(screen.queryByRole('group', { name: 'Try-on selection summary' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Change selection' })).toBeNull();

    rerender(
      <Provider context={value({ currentGates: new Map([[APPROVAL, { expiresAt: null }]]) })}>
        <StartVtoApprovalSummary approvalId={APPROVAL} message={MESSAGE} />
      </Provider>,
    );
    expect(screen.queryByRole('group', { name: 'Try-on selection summary' })).toBeNull();

    rerender(
      <Provider context={value({ currentGates: new Map([['other-approval', { expiresAt: FUTURE }]]) })}>
        <StartVtoApprovalSummary approvalId={APPROVAL} message={MESSAGE} />
      </Provider>,
    );
    expect(screen.queryByRole('group', { name: 'Try-on selection summary' })).toBeNull();
  });

  it('reveals the inline picker, submits the typed selector and collapses after the page reconciles a revision', async () => {
    const revise = vi.fn(async () => ({ kind: 'revised' as const }));
    render(
      <Provider context={value({ revise })}>
        <StartVtoApprovalSummary approvalId={APPROVAL} message={MESSAGE} />
      </Provider>,
    );
    const change = screen.getByRole('button', { name: 'Change selection' });
    fireEvent.click(change);
    const picker = await screen.findByRole('group', { name: 'Change try-on selection' });
    expect(change).toHaveAttribute('aria-expanded', 'true');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(document.querySelector('[data-slot="dialog-overlay"]')).toBeNull();
    await waitFor(() => expect(picker).toHaveFocus());
    fireEvent.click(screen.getByRole('radio', { name: 'Weekend Casual, 2 garments' }));
    fireEvent.click(screen.getByRole('button', { name: 'Update selection' }));
    await waitFor(() => expect(revise).toHaveBeenCalledTimes(1));
    expect(revise.mock.calls[0]).toEqual([APPROVAL, { mode: 'outfit', outfit_id: OUTFIT }]);
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Change try-on selection' })).toBeNull());
    expect(screen.getByRole('group', { name: 'Try-on selection summary' })).toBeInTheDocument();
  });

  it('sends the ordered garment selector and keeps the inline picker open with a 400 server message', async () => {
    const revise = vi.fn()
      .mockResolvedValueOnce({
        kind: 'invalid' as const,
        message: 'Garment "Blue Jeans" is archived; choose only active garments.',
      })
      .mockResolvedValueOnce({ kind: 'revised' as const });
    render(
      <Provider context={value({ revise })}>
        <StartVtoApprovalSummary approvalId={APPROVAL} message={MESSAGE} />
      </Provider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Change selection' }));
    await screen.findByRole('group', { name: 'Change try-on selection' });
    fireEvent.click(screen.getByRole('tab', { name: 'Garments' }));
    fireEvent.click(await screen.findByRole('checkbox', { name: 'White Shirt' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Blue Jeans' }));
    fireEvent.click(screen.getByRole('button', { name: 'Update selection' }));

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Garment "Blue Jeans" is archived; choose only active garments.');
    expect(screen.getByRole('group', { name: 'Change try-on selection' })).toBeInTheDocument();
    expect(revise.mock.calls[0]).toEqual([
      APPROVAL,
      { mode: 'items', wearable_item_ids: [A, B] },
    ]);
    await waitFor(() => expect(alert).toHaveFocus());

    // Editing clears the old refusal through the official alert's own state.
    fireEvent.click(screen.getByRole('checkbox', { name: 'Blue Jeans' }));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    fireEvent.click(screen.getByRole('button', { name: 'Update selection' }));
    await waitFor(() => expect(revise).toHaveBeenCalledTimes(2));
    expect(revise.mock.calls[1]).toEqual([APPROVAL, { mode: 'items', wearable_item_ids: [A] }]);
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Change try-on selection' })).toBeNull());
  });

  it('Escape closes the picker and restores focus to Change selection without deciding anything', async () => {
    const revise = vi.fn(async () => ({ kind: 'revised' as const }));
    render(
      <Provider context={value({ revise })}>
        <StartVtoApprovalSummary approvalId={APPROVAL} message={MESSAGE} />
      </Provider>,
    );
    const change = screen.getByRole('button', { name: 'Change selection' });
    change.focus();
    fireEvent.click(change);
    const picker = await screen.findByRole('group', { name: 'Change try-on selection' });
    fireEvent.keyDown(picker, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('group', { name: 'Change try-on selection' })).toBeNull());
    await waitFor(() => expect(change).toHaveFocus());
    expect(revise).not.toHaveBeenCalled();
  });

  it('focuses the repainted summary when the page requests it after a 200/409/lost re-read', async () => {
    const consumeFocus = vi.fn();
    render(
      <Provider context={value({
        focusRequest: { kind: 'gate', approvalId: APPROVAL, token: 7 },
        consumeFocus,
      })}>
        <StartVtoApprovalSummary approvalId={APPROVAL} message={MESSAGE} />
      </Provider>,
    );
    const summary = screen.getByRole('group', { name: 'Try-on selection summary' });
    await waitFor(() => expect(summary).toHaveFocus());
    expect(consumeFocus).toHaveBeenCalledWith(7);
  });

  it('ignores a focus request aimed at another gate and does not take focus from the page', async () => {
    const consumeFocus = vi.fn();
    render(
      <Provider context={value({
        focusRequest: { kind: 'gate', approvalId: 'approval-2', token: 8 },
        consumeFocus,
      })}>
        <StartVtoApprovalSummary approvalId={APPROVAL} message={MESSAGE} />
      </Provider>,
    );
    const summary = screen.getByRole('group', { name: 'Try-on selection summary' });
    expect(summary).not.toHaveFocus();
    expect(consumeFocus).not.toHaveBeenCalled();
  });

  it('removes the live action when the current gate crosses its expiry while mounted', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T00:00:00.000Z'));
    const context = value({
      currentGates: new Map([[APPROVAL, { expiresAt: '2026-01-01T00:00:01.000Z' }]]),
    });
    render(
      <Provider context={context}>
        <StartVtoApprovalSummary approvalId={APPROVAL} message={MESSAGE} />
      </Provider>,
    );
    expect(screen.getByRole('group', { name: 'Try-on selection summary' })).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(1500);
    });
    expect(screen.queryByRole('group', { name: 'Try-on selection summary' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Change selection' })).toBeNull();
  });
});
