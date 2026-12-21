// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';

vi.mock('@/api/endpoints/outfits/outfits', () => ({ useGetOutfits: vi.fn() }));
vi.mock('../CachedImage', () => ({
  default: ({ src, alt }: { src: string; alt: string }) => <img src={src} alt={alt} />,
}));

import { useGetOutfits } from '@/api/endpoints/outfits/outfits';
import AddFromOutfitChooser from './AddFromOutfitChooser';

const refetch = vi.fn();

function member(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    name: `Piece ${id}`,
    category: 'Top',
    images: [{ imageId: `image-${id}`, url: `https://example.com/${id}.jpg`, view: null, isPrimary: true }],
    archivedAt: null,
    ...overrides,
  };
}

function outfit(id: string, name: string | null, wearableItems: unknown[]) {
  return { id, userId: 'user-1', name, wearableItems, createdAt: '2026-06-01T00:00:00.000Z' };
}

function mockOutfits(overrides: Record<string, unknown> = {}) {
  vi.mocked(useGetOutfits).mockReturnValue({
    data: { outfits: [] },
    isLoading: false,
    isFetching: false,
    isError: false,
    refetch,
    ...overrides,
  } as unknown as ReturnType<typeof useGetOutfits>);
}

function renderChooser(overrides: Partial<Parameters<typeof AddFromOutfitChooser>[0]> = {}) {
  const props = {
    onAdd: vi.fn(),
    onCancel: vi.fn(),
    committing: false,
    errorMessage: null as string | null,
    ...overrides,
  };
  const rendered = render(<AddFromOutfitChooser {...props} />);
  return { ...rendered, props };
}

describe('AddFromOutfitChooser (official RadioGroup, read-only until Add)', () => {
  beforeEach(() => {
    cleanup();
    vi.clearAllMocks();
    refetch.mockResolvedValue({ data: { outfits: [] } });
    mockOutfits();
  });

  afterEach(() => {
    cleanup();
  });

  it('shows a loading state with no rows and a disabled Add', () => {
    mockOutfits({ isLoading: true, isFetching: true, data: undefined });
    renderChooser();
    expect(screen.getByText('Loading outfits…')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add' })).toBeDisabled();
    expect(screen.queryByRole('radiogroup')).toBeNull();
    expect(screen.queryByText('No outfits yet.')).toBeNull();
  });

  it('shows a load-failure Alert and a Try again that refetches, without claiming the list is empty', () => {
    mockOutfits({ isError: true, data: undefined });
    renderChooser();
    expect(screen.getByRole('alert')).toHaveTextContent('We could not load your outfits.');
    expect(screen.queryByText('No outfits yet.')).toBeNull();
    expect(screen.getByRole('button', { name: 'Add' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('explains the empty state with Save outfit in Fitting Room Compose', () => {
    renderChooser();
    expect(screen.getByText('No outfits yet.')).toBeInTheDocument();
    expect(screen.getByText(/Save outfit/)).toBeInTheDocument();
    expect(screen.getByText(/Compose/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add' })).toBeDisabled();
    expect(screen.getByText('Keeps staged pieces and replaces your current selection.')).toBeInTheDocument();
  });

  it('keeps every unavailable row visible and disabled with its own reason; Add needs an eligible choice', () => {
    mockOutfits({
      data: {
        outfits: [
          outfit('eligible', 'Weekend', [member('b'), member('c')]),
          outfit('unnamed', null, [member('a')]),
          outfit('archived', 'Archived', [member('a', { archivedAt: '2026-01-01T00:00:00.000Z' })]),
          outfit('zero', 'Zero', []),
          outfit('six', 'Six', ['1', '2', '3', '4', '5', '6'].map((id) => member(id))),
          outfit('imageless', 'No image', [member('a', { images: [] })]),
          outfit('duplicate', 'Duplicate', [member('a'), member('a')]),
          outfit('invalid', 'Invalid', [{ ...member('a'), id: '' }]),
          outfit('malformed', 'Malformed', undefined as unknown as unknown[]),
        ],
      },
    });
    const { props } = renderChooser();
    const group = screen.getByRole('radiogroup', { name: 'Saved outfits' });
    expect(group).toBeInTheDocument();
    const radios = screen.getAllByRole('radio');
    expect(radios).toHaveLength(9);
    for (const radio of radios) expect(radio).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByText('Untitled Outfit')).toBeInTheDocument();
    expect(screen.getByTestId('add-from-outfit-option-eligible')).toHaveTextContent('2 items');
    expect(screen.getByTestId('add-from-outfit-option-archived')).toHaveTextContent('archived');
    expect(screen.getByTestId('add-from-outfit-option-zero')).toHaveTextContent('no pieces');
    expect(screen.getByTestId('add-from-outfit-option-six')).toHaveTextContent('more than 5');
    expect(screen.getByTestId('add-from-outfit-option-imageless')).toHaveTextContent('no image');
    expect(screen.getByTestId('add-from-outfit-option-duplicate')).toHaveTextContent('more than once');
    expect(screen.getByTestId('add-from-outfit-option-invalid')).toHaveTextContent('could not be read');
    expect(screen.getByTestId('add-from-outfit-option-malformed')).toHaveTextContent('could not be read');
    for (const id of ['archived', 'zero', 'six', 'imageless', 'duplicate', 'invalid', 'malformed']) {
      expect(within(screen.getByTestId(`add-from-outfit-option-${id}`)).getByRole('radio'))
        .toHaveAttribute('aria-disabled', 'true');
    }
    expect(screen.getByRole('button', { name: 'Add' })).toBeDisabled();
    expect(props.onAdd).not.toHaveBeenCalled();

    const eligible = screen.getByRole('radio', { name: 'Weekend, 2 items' });
    expect(eligible).not.toBeDisabled();
    fireEvent.click(eligible);
    expect(eligible).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByTestId('add-from-outfit-option-eligible')).toHaveTextContent('Selected');
    const add = screen.getByRole('button', { name: 'Add' });
    expect(add).toBeEnabled();
    fireEvent.click(add);
    expect(props.onAdd).toHaveBeenCalledTimes(1);
    expect(props.onAdd).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'eligible' }),
      ['b', 'c'],
    );
    expect(props.onCancel).not.toHaveBeenCalled();
  });

  it('uses Untitled Outfit in the accessible name and keeps the member order for an unnamed outfit', () => {
    mockOutfits({ data: { outfits: [outfit('unnamed', null, [member('z'), member('a')])] } });
    const { props } = renderChooser();
    const radio = screen.getByRole('radio', { name: 'Untitled Outfit, 2 items' });
    fireEvent.click(radio);
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(props.onAdd).toHaveBeenCalledWith(expect.objectContaining({ id: 'unnamed' }), ['z', 'a']);
  });

  it('shows Adding…, disables rows/Add/Cancel and exposes the in-context error while committing', () => {
    mockOutfits({ data: { outfits: [outfit('eligible', 'Weekend', [member('a')])] } });
    const { props } = renderChooser({ committing: true, errorMessage: 'We could not confirm whether this outfit was added.' });
    expect(screen.getByRole('button', { name: 'Adding…' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    expect(screen.getByRole('radio', { name: /^Weekend/ })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('alert')).toHaveTextContent('We could not confirm whether this outfit was added.');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Adding…' }));
    expect(props.onCancel).not.toHaveBeenCalled();
    expect(props.onAdd).not.toHaveBeenCalled();
  });
});
