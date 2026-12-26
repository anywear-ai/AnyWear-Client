// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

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

import StartVtoSelectionDialog from './StartVtoSelectionDialog';

const OUTFIT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OUTFIT_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const C = '33333333-3333-4333-8333-333333333333';
const D = '44444444-4444-4444-8444-444444444444';
const E = '55555555-5555-4555-8555-555555555555';
const F = '66666666-6666-4666-8666-666666666666';
const G = '77777777-7777-4777-8777-777777777777';

function ok<T>(data: T) {
  return { data, isLoading: false, isError: false, isFetching: false, refetch: vi.fn() };
}

function failed() {
  return { data: undefined, isLoading: false, isError: true, isFetching: false, refetch: vi.fn() };
}

function loading() {
  return { data: undefined, isLoading: true, isError: false, isFetching: true, refetch: vi.fn() };
}

function garment(id: string, name: string | null, extra: Record<string, unknown> = {}) {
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
    ...extra,
  };
}

function outfit(
  id: string,
  name: string | null,
  members: readonly { id: string; name?: string | null; archivedAt?: string | null; images?: unknown[] }[],
) {
  return {
    id,
    userId: 'owner',
    name,
    createdAt: '2026-01-01T00:00:00.000Z',
    wearableItems: members.map((member) => ({
      id: member.id,
      name: member.name ?? 'Wardrobe item',
      category: 'Top',
      images: member.images ?? [{ imageId: 'img', url: 'https://example.test/image' }],
      archivedAt: member.archivedAt ?? null,
    })),
  };
}

const OUTFITS = {
  outfits: [
    outfit(OUTFIT, 'Weekend Casual', [
      { id: A, name: 'White Shirt' },
      { id: B, name: 'Blue Jeans' },
    ]),
    outfit(OUTFIT_B, 'Archived Look', [
      { id: C, name: 'Coat', archivedAt: '2026-02-01T00:00:00.000Z' },
    ]),
    outfit('99999999-9999-4999-8999-999999999999', null, [{ id: D, name: 'Shoes' }]),
  ],
};

function defaultApi() {
  api.outfits = ok(OUTFITS);
  api.active = ok([
    garment(A, 'White Shirt'),
    garment(B, 'Blue Jeans'),
    garment(C, 'Image-less coat', { images: [] }),
    garment(D, 'Blazer'),
    garment(E, 'Skirt'),
    garment(F, 'Sneakers'),
  ]);
  api.archived = ok([
    garment(G, 'Archived jacket', { archivedAt: '2026-02-01T00:00:00.000Z' }),
  ]);
}

beforeEach(() => {
  vi.clearAllMocks();
  defaultApi();
});

afterEach(() => {
  cleanup();
});

function renderDialog(overrides: Partial<React.ComponentProps<typeof StartVtoSelectionDialog>> = {}) {
  const props = {
    open: true,
    onOpenChange: vi.fn(),
    submitting: false,
    error: null,
    onSubmit: vi.fn(),
    onDirty: vi.fn(),
    ...overrides,
  };
  const view = render(<StartVtoSelectionDialog {...props} />);
  return { ...props, ...view };
}

describe('#529 StartVtoSelectionDialog', () => {
  it('renders the inline picker with real owner options and disabled invalid choices with reasons', async () => {
    renderDialog();
    const dialog = await screen.findByRole('group', { name: 'Change try-on selection' });
    expect(dialog).toBeInTheDocument();
    // The picker is inline: no modal Dialog role or dimmed overlay was opened.
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.querySelector('[data-slot="dialog-overlay"]')).toBeNull();
    expect(dialog).toHaveAttribute('tabindex', '-1');
    expect(screen.getByRole('tab', { name: 'Saved Outfits' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: 'Garments' })).toBeInTheDocument();
    expect(dialog).toHaveTextContent(
      'Choose one saved Outfit or 1–5 garments. Confirming sends a new message with your selection; a new proposal appears for you to review. Nothing is generated or charged until you choose Allow.',
    );

    // Saved Outfits: real names, their actual order and an invalid row visible but disabled.
    const group = screen.getByRole('radiogroup', { name: 'Saved Outfits' });
    expect(group).toBeInTheDocument();
    const weekend = screen.getByRole('radio', { name: 'Weekend Casual, 2 garments' });
    expect(weekend).not.toHaveAttribute('aria-disabled', 'true');
    const archived = screen.getByRole('radio', {
      name: 'Archived Look, 1 garment, unavailable: This outfit includes an archived piece.',
    });
    expect(archived).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText('This outfit includes an archived piece.')).toBeInTheDocument();
    // A null saved name falls back to the Agent's label; no name is invented.
    expect(screen.getByText('Untitled Outfit')).toBeInTheDocument();
    expect(screen.getByText('White Shirt, Blue Jeans')).toBeInTheDocument();

    // Garments: archive and image-less choices stay visible and disabled with reasons.
    fireEvent.click(screen.getByRole('tab', { name: 'Garments' }));
    expect(await screen.findByRole('checkbox', { name: 'White Shirt' }))
      .not.toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('checkbox', { name: 'Blue Jeans' }))
      .not.toHaveAttribute('aria-disabled', 'true');
    const imageLess = screen.getByRole('checkbox', {
      name: 'Image-less coat, unavailable: This piece has no image yet.',
    });
    expect(imageLess).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText('This piece has no image yet.')).toBeInTheDocument();
    const archivedGarment = screen.getByRole('checkbox', {
      name: 'Archived jacket, unavailable: This piece is in the Storage Box.',
    });
    expect(archivedGarment).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText('This piece is in the Storage Box.')).toBeInTheDocument();

    // No unrelated try-on controls are introduced in the picker.
    expect(screen.queryByText(/Style Prompt/i)).toBeNull();
    expect(screen.queryByText(/base photo/i)).toBeNull();
    expect(screen.queryByText(/Fitting Room/i)).toBeNull();
    expect(screen.queryByRole('button', { name: /room|base photo|style prompt/i })).toBeNull();
  });

  it('requires an eligible selection and submits exactly the typed outfit selector', async () => {
    const onSubmit = vi.fn();
    renderDialog({ onSubmit });
    await screen.findByRole('group', { name: 'Change try-on selection' });
    const submit = screen.getByRole('button', { name: 'Update selection' });
    expect(submit).toBeDisabled();

    // An invalid (disabled) row cannot become the selection.
    fireEvent.click(screen.getByRole('radio', { name: /Archived Look/ }));
    expect(submit).toBeDisabled();

    fireEvent.click(screen.getByRole('radio', { name: 'Weekend Casual, 2 garments' }));
    expect(submit).toBeEnabled();
    fireEvent.click(submit);
    expect(onSubmit).toHaveBeenCalledTimes(1);
    const selection = onSubmit.mock.calls[0]![0] as Record<string, unknown>;
    expect(selection).toEqual({ mode: 'outfit', outfit_id: OUTFIT });
    expect(Object.keys(selection).sort()).toEqual(['mode', 'outfit_id']);
    expect(selection.approved).toBeUndefined();
    expect(selection.reason).toBeUndefined();
    expect(selection.outfit_name).toBeUndefined();
  });

  it('allows ordering and removing 1–5 garments and sends only the ordered ids', async () => {
    const onSubmit = vi.fn();
    const onDirty = vi.fn();
    renderDialog({ onSubmit, onDirty });
    await screen.findByRole('group', { name: 'Change try-on selection' });
    fireEvent.click(screen.getByRole('tab', { name: 'Garments' }));
    await screen.findByRole('checkbox', { name: 'White Shirt' });

    fireEvent.click(screen.getByRole('checkbox', { name: 'White Shirt' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Blue Jeans' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Blazer' }));
    expect(screen.getByText('Selected order · 3 of 5')).toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Selected garment order' })).toHaveTextContent(
      '1. White Shirt2. Blue Jeans3. Blazer',
    );

    fireEvent.click(screen.getByRole('button', { name: 'Move Blue Jeans up' }));
    expect(screen.getByRole('list', { name: 'Selected garment order' })).toHaveTextContent(
      '1. Blue Jeans2. White Shirt3. Blazer',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Remove White Shirt' }));
    expect(screen.getByText('Selected order · 2 of 5')).toBeInTheDocument();
    expect(screen.getByRole('list', { name: 'Selected garment order' })).toHaveTextContent(
      '1. Blue Jeans2. Blazer',
    );

    fireEvent.click(screen.getByRole('button', { name: 'Update selection' }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
    const selection = onSubmit.mock.calls[0]![0] as Record<string, unknown>;
    expect(selection).toEqual({ mode: 'items', wearable_item_ids: [B, D] });
    expect(Object.keys(selection).sort()).toEqual(['mode', 'wearable_item_ids']);
    expect(onDirty).toHaveBeenCalled();
  });

  it('keeps invalid garment choices disabled and stops an unchecked 6th choice at five', async () => {
    api.active = ok([
      garment(A, 'One'),
      garment(B, 'Two'),
      garment(C, 'Three'),
      garment(D, 'Four'),
      garment(E, 'Five'),
      garment(F, 'Six'),
    ]);
    renderDialog();
    await screen.findByRole('group', { name: 'Change try-on selection' });
    fireEvent.click(screen.getByRole('tab', { name: 'Garments' }));
    for (const name of ['One', 'Two', 'Three', 'Four', 'Five']) {
      fireEvent.click(await screen.findByRole('checkbox', { name }));
    }
    expect(screen.getByText('Selected order · 5 of 5')).toBeInTheDocument();
    const sixth = screen.getByRole('checkbox', { name: 'Six' });
    expect(sixth).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText('You can try on up to 5 garments at a time.')).toBeInTheDocument();
    fireEvent.click(sixth);
    expect(screen.getByText('Selected order · 5 of 5')).toBeInTheDocument();
    // A checked choice can still be removed at the limit.
    expect(screen.getByRole('checkbox', { name: 'One' }))
      .not.toHaveAttribute('aria-disabled', 'true');
  });

  it('locks every control while submitting and keeps a server refusal in an alert', async () => {
    renderDialog({ submitting: true });
    await screen.findByRole('group', { name: 'Change try-on selection' });
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    expect(screen.getByRole('button', { name: /Updating…/ })).toBeDisabled();
    expect(screen.getByRole('tab', { name: 'Saved Outfits' }))
      .toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('radio', { name: 'Weekend Casual, 2 garments' }))
      .toHaveAttribute('aria-disabled', 'true');

    cleanup();
    const second = renderDialog();
    await screen.findByRole('group', { name: 'Change try-on selection' });
    second.rerender(
      <StartVtoSelectionDialog
        open
        onOpenChange={second.onOpenChange}
        submitting={false}
        error="This selection includes an archived piece. Choose different garments."
        onSubmit={second.onSubmit}
      />,
    );
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('This selection includes an archived piece. Choose different garments.');
    await waitFor(() => expect(alert).toHaveFocus());
  });

  it('shows loading and read-failure states with a retry for the owner reads', async () => {
    api.outfits = loading();
    api.active = loading();
    api.archived = loading();
    renderDialog();
    expect(await screen.findByText('Loading saved Outfits…')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: 'Garments' }));
    expect(await screen.findByText('Loading garments…')).toBeInTheDocument();
    cleanup();

    api.outfits = failed();
    api.active = failed();
    api.archived = failed();
    renderDialog();
    expect(await screen.findByText('We couldn’t load your saved Outfits.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(api.outfits.refetch).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('tab', { name: 'Garments' }));
    expect(await screen.findByText('We couldn’t load your garments.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(api.active.refetch).toHaveBeenCalledTimes(1);
    expect(api.archived.refetch).toHaveBeenCalledTimes(1);
  });

  it('shows the no-options state and Escape collapses the inline picker without submitting', async () => {
    api.outfits = ok({ outfits: [] });
    api.active = ok([]);
    api.archived = ok([]);
    const { onOpenChange, onSubmit } = renderDialog();
    const dialog = await screen.findByRole('group', { name: 'Change try-on selection' });
    expect(screen.getByText('No saved Outfits yet. You can choose 1–5 garments instead.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: 'Garments' }));
    expect(await screen.findByText('No garments yet.')).toBeInTheDocument();

    fireEvent.keyDown(dialog, { key: 'Escape' });
    expect(onOpenChange).toHaveBeenCalledWith(false);
    expect(onSubmit).not.toHaveBeenCalled();
  });
});
