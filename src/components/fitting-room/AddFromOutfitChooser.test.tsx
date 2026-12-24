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
const STAGING_COPY =
  'Adds the selected pieces to this room. Your current try-on choices stay unchanged and added pieces remain unticked.';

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

function ids(...values: string[]) {
  return values.map((id) => member(id));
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
  const rerenderChooser = (next: Partial<Parameters<typeof AddFromOutfitChooser>[0]> = {}) => {
    Object.assign(props, next);
    rendered.rerender(<AddFromOutfitChooser {...props} />);
  };
  return { ...rendered, props, rerenderChooser };
}

function check(name: string | RegExp) {
  const checkbox = screen.getByRole('checkbox', { name });
  fireEvent.click(checkbox);
  return checkbox;
}

function addButton() {
  return screen.getByRole('button', { name: 'Add' });
}

describe('AddFromOutfitChooser (official Checkbox, read-only until Add)', () => {
  beforeEach(() => {
    cleanup();
    vi.clearAllMocks();
    refetch.mockResolvedValue({ data: { outfits: [] } });
    mockOutfits();
  });

  afterEach(() => {
    cleanup();
  });

  it('shows loading with no rows and a disabled Add', () => {
    mockOutfits({ isLoading: true, isFetching: true, data: undefined });
    renderChooser();
    expect(screen.getByText('Loading outfits…')).toBeInTheDocument();
    expect(addButton()).toBeDisabled();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByText('No outfits yet.')).toBeNull();
  });

  it('shows an initial load-failure Alert and a Try again that refetches, without claiming the list is empty', () => {
    mockOutfits({ isError: true, data: undefined });
    renderChooser();
    expect(screen.getByRole('alert')).toHaveTextContent('We could not load your outfits.');
    expect(screen.queryByText('No outfits yet.')).toBeNull();
    expect(addButton()).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('explains the empty state, keeps all false copy out, and disables Add', () => {
    renderChooser();
    expect(screen.getByText('No outfits yet.')).toBeInTheDocument();
    expect(screen.getByText(/Save outfit/)).toBeInTheDocument();
    expect(screen.getByText(/Compose/)).toBeInTheDocument();
    expect(screen.getByText(STAGING_COPY)).toBeInTheDocument();
    expect(screen.getByTestId('add-from-outfit-summary')).toHaveTextContent('0 outfits checked · 0 unique pieces');
    expect(addButton()).toBeDisabled();
    expect(screen.queryByRole('radiogroup')).toBeNull();
    expect(screen.queryByText(/one saved outfit|replaces your current selection|Select all|union/i)).toBeNull();
  });

  it('renders every unavailable row disabled with its own reason in the Saved outfits checkbox group', () => {
    mockOutfits({
      data: {
        outfits: [
          outfit('eligible', 'Weekend', ids('b', 'c')),
          outfit('unnamed', null, ids('a')),
          outfit('archived', 'Archived', [member('a', { archivedAt: '2026-01-01T00:00:00.000Z' })]),
          outfit('zero', 'Zero', []),
          outfit('six', 'Six', ids('1', '2', '3', '4', '5', '6')),
          outfit('imageless', 'No image', [member('a', { images: [] })]),
          outfit('duplicate', 'Duplicate', [member('a'), member('a')]),
          outfit('invalid', 'Invalid', [{ ...member('a'), id: '' }]),
          outfit('malformed', 'Malformed', undefined as unknown as unknown[]),
        ],
      },
    });
    const { props } = renderChooser();
    const group = screen.getByRole('group', { name: 'Saved outfits' });
    const checkboxes = within(group).getAllByRole('checkbox');
    expect(checkboxes).toHaveLength(9);
    for (const checkbox of checkboxes) {
      expect(checkbox).toHaveAttribute('aria-checked', 'false');
      expect(checkbox).toHaveAccessibleName(/(available|unavailable), not selected$/);
    }
    expect(screen.queryByRole('radiogroup')).toBeNull();
    expect(screen.queryByRole('radio')).toBeNull();
    expect(screen.queryByText(/Select all/i)).toBeNull();
    expect(screen.queryByText(/auto.?tick|ticks in Step 1|union-5|more than 5 together/i)).toBeNull();

    expect(screen.getByRole('checkbox', { name: 'Untitled Outfit'.replace(/^/, 'Outfit 1 of 1, ') + ', 1 item, available, not selected' }))
      .toBeInTheDocument();
    expect(screen.getByTestId('add-from-outfit-option-eligible')).toHaveTextContent('2 items');
    const reasons: Array<[string, RegExp]> = [
      ['archived', /archived piece/i],
      ['zero', /no pieces/i],
      ['six', /more than 5/i],
      ['imageless', /no image/i],
      ['duplicate', /more than once/i],
      ['invalid', /could not be read/i],
      ['malformed', /could not be read/i],
    ];
    for (const [id, reason] of reasons) {
      const option = screen.getByTestId(`add-from-outfit-option-${id}`);
      expect(option).toHaveTextContent(reason);
      const checkbox = within(option).getByRole('checkbox');
      expect(checkbox).toHaveAttribute('aria-disabled', 'true');
      expect(checkbox).toHaveAccessibleName(/unavailable, not selected$/);
      const describedBy = checkbox.getAttribute('aria-describedby');
      expect(describedBy).toBeTruthy();
      expect(document.getElementById(describedBy!)).toHaveTextContent(reason);
    }
    expect(addButton()).toBeDisabled();
    expect(props.onAdd).not.toHaveBeenCalled();
  });

  it('checks a row, shows the non-colour cue, enables Add, and submits the reviewed selection', () => {
    mockOutfits({ data: { outfits: [outfit('eligible', 'Weekend', ids('b', 'c'))] } });
    const { props } = renderChooser();
    const eligible = screen.getByRole('checkbox', { name: 'Weekend, 2 items, available, not selected' });
    expect(eligible).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(eligible);
    expect(eligible).toHaveAttribute('aria-checked', 'true');
    expect(eligible).toHaveAccessibleName('Weekend, 2 items, available, selected');
    expect(screen.getByTestId('add-from-outfit-option-eligible')).toHaveTextContent('Selected');
    expect(screen.getByTestId('add-from-outfit-option-eligible').querySelector('svg.lucide-check')).not.toBeNull();
    expect(screen.getByTestId('add-from-outfit-summary')).toHaveTextContent('1 outfit checked · 2 unique pieces');
    expect(addButton()).toBeEnabled();
    fireEvent.click(addButton());
    expect(props.onAdd).toHaveBeenCalledTimes(1);
    expect(props.onAdd).toHaveBeenCalledWith({
      memberIds: ['b', 'c'],
      outfits: [{
        id: 'eligible',
        displayName: 'Weekend',
        ordinalLabel: null,
        memberIds: ['b', 'c'],
      }],
    });
    expect(props.onCancel).not.toHaveBeenCalled();
  });

  it('adds several outfits in one union with latest-render order, shared dedupe and no five-piece cap', () => {
    mockOutfits({
      data: {
        outfits: [
          outfit('one', 'One', ids('a', 'b', 'c')),
          outfit('two', 'Two', ids('c', 'd')),
          outfit('three', 'Three', ids('e', 'f')),
          outfit('six', 'Six', ids('1', '2', '3', '4', '5', '6')),
        ],
      },
    });
    const { props } = renderChooser();
    check('Three, 2 items, available, not selected');
    check('One, 3 items, available, not selected');
    check('Two, 2 items, available, not selected');
    expect(screen.getByTestId('add-from-outfit-summary')).toHaveTextContent('3 outfits checked · 6 unique pieces');
    expect(screen.getByText(STAGING_COPY)).toBeInTheDocument();
    expect(screen.getByText(STAGING_COPY)).not.toHaveTextContent(/limit|max|up to 5/i);
    expect(addButton()).toBeEnabled();
    fireEvent.click(addButton());
    expect(props.onAdd).toHaveBeenCalledWith({
      memberIds: ['a', 'b', 'c', 'd', 'e', 'f'],
      outfits: [
        expect.objectContaining({ id: 'one', displayName: 'One', memberIds: ['a', 'b', 'c'] }),
        expect.objectContaining({ id: 'two', displayName: 'Two', memberIds: ['c', 'd'] }),
        expect.objectContaining({ id: 'three', displayName: 'Three', memberIds: ['e', 'f'] }),
      ],
    });
    expect(screen.getByRole('checkbox', { name: 'Six, 6 items, unavailable, not selected' }))
      .toHaveAttribute('aria-disabled', 'true');
  });

  it('gives duplicate and fallback names a visible and spoken ordinal without Select all or a default', () => {
    mockOutfits({
      data: {
        outfits: [
          outfit('w1', 'Weekend', ids('a')),
          outfit('w2', 'Weekend', ids('b')),
          outfit('u1', null, ids('c')),
          outfit('u2', '   ', ids('d')),
        ],
      },
    });
    const { props } = renderChooser();
    expect(screen.getByRole('checkbox', { name: 'Outfit 1 of 2, Weekend, 1 item, available, not selected' })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Outfit 2 of 2, Weekend, 1 item, available, not selected' })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Outfit 1 of 2, Untitled Outfit, 1 item, available, not selected' })).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Outfit 2 of 2, Untitled Outfit, 1 item, available, not selected' })).toBeInTheDocument();
    expect(screen.getAllByText('Outfit 1 of 2')).toHaveLength(2);
    expect(screen.getAllByText('Outfit 2 of 2')).toHaveLength(2);
    for (const checkbox of screen.getAllByRole('checkbox')) {
      expect(checkbox).toHaveAttribute('aria-checked', 'false');
    }
    expect(screen.queryByText(/Select all/i)).toBeNull();
    check('Outfit 1 of 2, Untitled Outfit, 1 item, available, not selected');
    fireEvent.click(addButton());
    expect(props.onAdd).toHaveBeenCalledWith({
      memberIds: ['c'],
      outfits: [{
        id: 'u1',
        displayName: 'Untitled Outfit',
        ordinalLabel: 'Outfit 1 of 2',
        memberIds: ['c'],
      }],
    });
  });

  it('toggles with Space and keeps the full-row pointer target labelled by the same control', () => {
    mockOutfits({ data: { outfits: [outfit('eligible', 'Weekend', ids('a'))] } });
    renderChooser();
    const checkbox = screen.getByRole('checkbox', { name: 'Weekend, 1 item, available, not selected' });
    checkbox.focus();
    expect(checkbox).toHaveFocus();
    fireEvent.keyDown(checkbox, { key: ' ' });
    fireEvent.keyUp(checkbox, { key: ' ' });
    expect(checkbox).toHaveAttribute('aria-checked', 'true');
    fireEvent.keyDown(checkbox, { key: ' ' });
    fireEvent.keyUp(checkbox, { key: ' ' });
    expect(checkbox).toHaveAttribute('aria-checked', 'false');
    const rowLabel = screen.getByText('Weekend').closest('label')!;
    fireEvent.click(rowLabel);
    expect(checkbox).toHaveAttribute('aria-checked', 'true');
  });

  it('keeps a changed valid member set checked/unavailable and requires explicit removal before reselecting', () => {
    const initial = [outfit('one', 'One', ids('a', 'b')), outfit('two', 'Two', ids('c'))];
    mockOutfits({ data: { outfits: initial } });
    const { rerenderChooser, props } = renderChooser();
    check('One, 2 items, available, not selected');
    check('Two, 1 item, available, not selected');
    mockOutfits({ data: { outfits: [outfit('one', 'One', ids('a', 'd')), outfit('two', 'Two', ids('c'))] } });
    rerenderChooser();

    const changed = screen.getByRole('checkbox', { name: 'One, 2 items, unavailable, selected' });
    expect(changed).toHaveAttribute('aria-checked', 'true');
    expect(changed).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByTestId('add-from-outfit-option-one')).toHaveTextContent(/pieces changed/i);
    expect(screen.getByRole('checkbox', { name: 'Two, 1 item, available, selected' })).toBeEnabled();
    expect(addButton()).toBeDisabled();
    expect(screen.getByTestId('add-from-outfit-summary')).toHaveTextContent('2 outfits checked · 3 unique pieces');
    expect(props.onAdd).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Remove One from selection' }));
    expect(screen.getByRole('checkbox', { name: 'One, 2 items, available, not selected' })).toBeEnabled();
    expect(addButton()).toBeEnabled();
    expect(props.onAdd).not.toHaveBeenCalled();
    check('One, 2 items, available, not selected');
    fireEvent.click(addButton());
    expect(props.onAdd).toHaveBeenCalledWith({
      memberIds: ['a', 'd', 'c'],
      outfits: [
        expect.objectContaining({ id: 'one', memberIds: ['a', 'd'] }),
        expect.objectContaining({ id: 'two', memberIds: ['c'] }),
      ],
    });
  });

  it('keeps a checked outfit that became invalid visibly checked with a reason and removes only it explicitly', () => {
    const initial = [outfit('one', 'One', ids('a', 'b')), outfit('two', 'Two', ids('c'))];
    mockOutfits({ data: { outfits: initial } });
    const { rerenderChooser, props } = renderChooser();
    check('One, 2 items, available, not selected');
    check('Two, 1 item, available, not selected');
    mockOutfits({
      data: {
        outfits: [
          outfit('one', 'One', [member('a', { archivedAt: '2026-01-01T00:00:00.000Z' }), member('b')]),
          outfit('two', 'Two', ids('c')),
        ],
      },
    });
    rerenderChooser();
    const invalid = screen.getByRole('checkbox', { name: 'One, 2 items, unavailable, selected' });
    expect(invalid).toHaveAttribute('aria-checked', 'true');
    expect(invalid).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByTestId('add-from-outfit-option-one')).toHaveTextContent(/archived piece/i);
    expect(screen.getByRole('checkbox', { name: 'Two, 1 item, available, selected' })).toBeEnabled();
    expect(addButton()).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Remove One from selection' }));
    expect(screen.getByRole('checkbox', { name: 'One, 2 items, unavailable, not selected' })).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('checkbox', { name: 'Two, 1 item, available, selected' })).toHaveAttribute('aria-checked', 'true');
    expect(addButton()).toBeEnabled();
    fireEvent.click(addButton());
    expect(props.onAdd).toHaveBeenCalledWith({
      memberIds: ['c'],
      outfits: [expect.objectContaining({ id: 'two', memberIds: ['c'] })],
    });
  });

  it('leaves a named removable tombstone for a vanished checked outfit even when the list is now empty', () => {
    mockOutfits({ data: { outfits: [outfit('one', 'One', ids('a'))] } });
    const { rerenderChooser, props } = renderChooser();
    check('One, 1 item, available, not selected');
    mockOutfits({ data: { outfits: [] } });
    rerenderChooser();
    expect(screen.getByText('No outfits yet.')).toBeInTheDocument();
    const group = screen.getByRole('group', { name: 'Saved outfits' });
    expect(within(group).getByTestId('add-from-outfit-removed-one')).toHaveTextContent('One');
    expect(within(group).getByTestId('add-from-outfit-removed-one')).toHaveTextContent('Selected');
    expect(within(group).getByTestId('add-from-outfit-removed-one')).toHaveTextContent(/no longer in your saved outfits/i);
    expect(screen.getByTestId('add-from-outfit-summary')).toHaveTextContent('1 outfit checked · 1 unique piece');
    expect(addButton()).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Remove One from selection' }));
    expect(screen.queryByTestId('add-from-outfit-removed-one')).toBeNull();
    expect(addButton()).toBeDisabled();
    expect(props.onAdd).not.toHaveBeenCalled();
  });

  it('treats an equal reordered set as harmless and sends the latest returned member order', () => {
    mockOutfits({ data: { outfits: [outfit('one', 'One', ids('a', 'b'))] } });
    const { rerenderChooser, props } = renderChooser();
    check('One, 2 items, available, not selected');
    mockOutfits({ data: { outfits: [outfit('one', 'One', ids('b', 'a'))] } });
    rerenderChooser();
    const checkbox = screen.getByRole('checkbox', { name: 'One, 2 items, available, selected' });
    expect(checkbox).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByTestId('add-from-outfit-option-one')).not.toHaveTextContent(/changed/i);
    expect(addButton()).toBeEnabled();
    fireEvent.click(addButton());
    expect(props.onAdd).toHaveBeenCalledWith({
      memberIds: ['b', 'a'],
      outfits: [expect.objectContaining({ id: 'one', displayName: 'One', memberIds: ['b', 'a'] })],
    });
  });

  it('keeps the reviewed selection and Add usable on a warm cached read error, with a read-only Try again', () => {
    const source = [outfit('one', 'One', ids('a'))];
    mockOutfits({ data: { outfits: source } });
    const { rerenderChooser, props } = renderChooser();
    check('One, 1 item, available, not selected');
    mockOutfits({ data: { outfits: source }, isError: true, isFetching: false });
    rerenderChooser();
    expect(screen.getByRole('alert')).toHaveTextContent('We could not refresh your outfits. Showing the last loaded list.');
    expect(screen.getByRole('checkbox', { name: 'One, 1 item, available, selected' })).toHaveAttribute('aria-checked', 'true');
    expect(addButton()).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(refetch).toHaveBeenCalledTimes(1);
    expect(props.onAdd).not.toHaveBeenCalled();
  });

  it('shows Adding… and disables rows, removal, Add, Cancel and retry during the bounded commit', () => {
    const source = { outfits: [outfit('one', 'One', ids('a'))] };
    mockOutfits({ data: source });
    const { rerenderChooser, props } = renderChooser();
    check('One, 1 item, available, not selected');
    mockOutfits({ data: source, isError: true, isFetching: false });
    rerenderChooser({ committing: true, errorMessage: 'We could not confirm whether your selection was added.' });
    expect(screen.getByRole('button', { name: 'Adding…' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Remove One from selection' })).toBeDisabled();
    const checkbox = screen.getByRole('checkbox', { name: 'One, 1 item, available, selected' });
    expect(checkbox).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('button', { name: 'Try again' })).toBeDisabled();
    expect(screen.getAllByRole('alert').some((alert) => (
      alert.textContent?.includes('We could not confirm whether your selection was added.')
    ))).toBe(true);
    fireEvent.click(checkbox);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(screen.getByRole('button', { name: 'Adding…' }));
    expect(checkbox).toHaveAttribute('aria-checked', 'true');
    expect(props.onCancel).not.toHaveBeenCalled();
    expect(props.onAdd).not.toHaveBeenCalled();
  });
});
