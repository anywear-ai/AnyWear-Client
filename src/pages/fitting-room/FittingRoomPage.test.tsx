// @vitest-environment jsdom
import { StrictMode } from 'react';
import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { checkDialogDismissal, checkPendingDialog } from '@/components/dialogTestSupport';
import { setTestViewportWidth } from '@/test/viewport';

vi.mock('../../api/endpoints/fitting-rooms/fitting-rooms', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/endpoints/fitting-rooms/fitting-rooms')>();
  return {
    ...actual,
    useGetFittingRooms: vi.fn(),
    useGetFittingRoomsFittingRoomId: vi.fn(),
    usePostFittingRooms: vi.fn(),
    usePatchFittingRoomsFittingRoomId: vi.fn(),
    useDeleteFittingRoomsFittingRoomId: vi.fn(),
    usePostFittingRoomsFittingRoomIdItems: vi.fn(),
    useDeleteFittingRoomsFittingRoomIdItemsWearableItemId: vi.fn(),
  };
});

vi.mock('../../api/endpoints/outfits/outfits', () => ({
  useGetOutfits: vi.fn(),
  useGetOutfitsLookup: vi.fn(),
  usePostOutfits: vi.fn(),
}));

vi.mock('../../api/endpoints/wardrobe/wardrobe', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/endpoints/wardrobe/wardrobe')>();
  return {
    ...actual,
    useGetWardrobe: vi.fn(),
    useGetWardrobeCategories: vi.fn(),
  };
});

vi.mock('../../api/endpoints/users/users', () => ({
  useGetUsersMe: vi.fn(),
}));

vi.mock('../../api/endpoints/vto/vto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/endpoints/vto/vto')>();
  return {
    ...actual,
    useGetVtoBasePhotos: vi.fn(),
    usePostVtoBasePhotosUploadUrl: vi.fn(),
    usePostVtoBasePhotosUpload: vi.fn(),
    usePatchVtoBasePhotosId: vi.fn(),
    useDeleteVtoBasePhotosId: vi.fn(),
    usePatchVtoGenerationsGenerationIdRating: vi.fn(),
  };
});

vi.mock('../../hooks/useVtoGeneration', () => ({ default: vi.fn() }));

// Stub the history grid: the page-level compose and room wiring is this file's
// subject; the history actions have their own hook, component and browser suites.
vi.mock('../../components/fitting-room/VtoHistorySection', () => ({
  default: () => null,
}));
vi.mock('../../components/fitting-room/CreditDisplay', () => ({ default: () => <span>5/10 today</span> }));

vi.mock('../../lib/imageUpload', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/imageUpload')>();
  return { ...actual, uploadImageWithSignedPost: vi.fn() };
});
vi.mock('../../lib/imagePreparation', () => ({ prepareImageForUpload: vi.fn() }));

vi.mock('../../components/CachedImage', () => ({
  default: ({ src, cacheKey, alt, className, ...rest }: any) => (
    <img src={src} alt={alt} className={className} data-cache-key={cacheKey} {...rest} />
  ),
}));

import FittingRoomPage from './FittingRoomPage';
import {
  getGetFittingRoomsFittingRoomIdQueryKey,
  useDeleteFittingRoomsFittingRoomId,
  useDeleteFittingRoomsFittingRoomIdItemsWearableItemId,
  useGetFittingRooms,
  useGetFittingRoomsFittingRoomId,
  usePatchFittingRoomsFittingRoomId,
  usePostFittingRooms,
  usePostFittingRoomsFittingRoomIdItems,
} from '../../api/endpoints/fitting-rooms/fitting-rooms';
import { useGetOutfits, useGetOutfitsLookup, usePostOutfits } from '../../api/endpoints/outfits/outfits';
import { useGetWardrobe, useGetWardrobeCategories } from '../../api/endpoints/wardrobe/wardrobe';
import { useGetUsersMe } from '../../api/endpoints/users/users';
import {
  useDeleteVtoBasePhotosId,
  useGetVtoBasePhotos,
  usePatchVtoBasePhotosId,
  usePatchVtoGenerationsGenerationIdRating,
  usePostVtoBasePhotosUpload,
  usePostVtoBasePhotosUploadUrl,
} from '../../api/endpoints/vto/vto';
import useVtoGeneration from '../../hooks/useVtoGeneration';
import { resetWidthPolicyForTests } from '../../mobile/widthPolicy';
import {
  ensureWizardDraft,
  getFittingRoomSession,
  getFittingRoomTickRevision,
  resetFittingRoomSessionForTests,
  setWizardTicks,
} from '../../mobile/fittingRoomSession';
import {
  peekAddFromOutfitReturnNoFetch,
  resetLandingFocusForTests,
} from '../../mobile/screenReturn';
import type { GetFittingRoomsFittingRoomId200 } from '../../api/model/getFittingRoomsFittingRoomId200';
import type { GetFittingRoomsFittingRoomId200ItemsItem } from '../../api/model/getFittingRoomsFittingRoomId200ItemsItem';

const generate = vi.fn();
const saveOutfit = vi.fn();
const stageItems = vi.fn();
const removeStagedItem = vi.fn();
const createRoom = vi.fn();
const renameRoom = vi.fn();
const deleteRoom = vi.fn();
const refetchRoom = vi.fn();
const rateGeneration = vi.fn();

const ROOM_ID = 'room-1';

function stagedItem(overrides: Partial<GetFittingRoomsFittingRoomId200ItemsItem> = {}): GetFittingRoomsFittingRoomId200ItemsItem {
  return {
    id: 'item-1',
    ownerId: 'user-1',
    name: 'T-Shirt',
    images: [{
      imageId: 'image-1',
      url: 'https://example.com/tshirt.jpg',
      urls: { original: 'https://example.com/tshirt.jpg' },
      view: null,
      isPrimary: true,
    }],
    category: 'Top',
    taggingStatus: 'ready',
    taggingStateVersion: 1,
    taggingErrorCode: null,
    taggingErrorMessage: null,
    isPublic: false,
    imageEmbedding: null,
    createdAt: '2026-05-05T00:00:00.000Z',
    updatedAt: '2026-05-05T00:00:00.000Z',
    archivedAt: null,
    addedAt: '2026-05-06T00:00:00.000Z',
    ...overrides,
  };
}

function roomDetail(
  items: GetFittingRoomsFittingRoomId200ItemsItem[],
  name = 'Weekend Edit',
  id = ROOM_ID,
): GetFittingRoomsFittingRoomId200 {
  return {
    id,
    userId: 'user-1',
    name,
    isDefault: id === ROOM_ID,
    itemCount: items.length,
    createdAt: '2026-05-01T00:00:00.000Z',
    items,
  };
}

let rooms: Array<{ id: string; userId: string; name: string; isDefault: boolean; itemCount: number; createdAt: string }>;
let currentRoom: GetFittingRoomsFittingRoomId200 | undefined;
let lookupResult: Record<string, unknown>;

function mockRoom(room: GetFittingRoomsFittingRoomId200 | undefined) {
  currentRoom = room;
  rooms = room
    ? [{ id: room.id, userId: room.userId, name: room.name, isDefault: room.isDefault, itemCount: room.itemCount, createdAt: room.createdAt }]
    : [];
}

function lookupMiss() {
  lookupResult = { data: { outfit: null }, isLoading: false, error: undefined };
  vi.mocked(useGetOutfitsLookup).mockReturnValue(lookupResult as never);
}

function lookupHit(outfit: Record<string, unknown>) {
  lookupResult = { data: { outfit }, isLoading: false, error: undefined };
  vi.mocked(useGetOutfitsLookup).mockReturnValue(lookupResult as never);
}

function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const element = () => (
    <QueryClientProvider client={queryClient}>
      <FittingRoomPage />
    </QueryClientProvider>
  );
  const rendered = render(element());
  return { ...rendered, queryClient, rerenderPage: () => rendered.rerender(element()) };
}

function LocationProbe() {
  const location = useLocation();
  return (
    <output
      data-testid="location-probe"
      data-pathname={location.pathname}
      data-state={JSON.stringify(location.state)}
    />
  );
}

function renderRouted(initialPath = '/fitting-room', initialState?: unknown) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const element = () => (
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[{ pathname: initialPath, state: initialState }]}>
        <FittingRoomPage />
        <LocationProbe />
      </MemoryRouter>
    </QueryClientProvider>
  );
  const rendered = render(element());
  return { ...rendered, queryClient, rerenderPage: () => rendered.rerender(element()) };
}

function roomSummary(room: GetFittingRoomsFittingRoomId200) {
  return {
    id: room.id,
    userId: room.userId,
    name: room.name,
    isDefault: room.isDefault,
    itemCount: room.itemCount,
    createdAt: room.createdAt,
  };
}

/**
 * The two areas, as the accessible regions the page names. Both tile sets carry a
 * `Remove <name> from try on` control, so every `Remove …` locator is scoped: the
 * staged `Wardrobe` tile and the row's `Remove` are separate controls that send the
 * same delete.
 */
function wardrobe() {
  return within(screen.getByRole('region', { name: 'Wardrobe' }));
}

function toTryOn() {
  return within(screen.getByRole('region', { name: 'To try on' }));
}

/** Clicks a staged row's tile, which is the only way to tick a piece. */
function tick(name: string) {
  fireEvent.click(toTryOn().getByRole('button', { name: `Select ${name}` }));
}

function untick(name: string) {
  fireEvent.click(toTryOn().getByRole('button', { name: `Selected ${name}` }));
}

describe('a seventh tick is refused', () => {
  it('keeps the counter at five after a refused tick is followed by an untick', () => {
    mockRoom(roomDetail([
      stagedItem({ id: 'item-1', name: 'One' }),
      stagedItem({ id: 'item-2', name: 'Two' }),
      stagedItem({ id: 'item-3', name: 'Three' }),
      stagedItem({ id: 'item-4', name: 'Four' }),
      stagedItem({ id: 'item-5', name: 'Five' }),
      stagedItem({ id: 'item-6', name: 'Six' }),
    ]));
    renderPage();

    for (const name of ['One', 'Two', 'Three', 'Four', 'Five']) tick(name);
    untick('Two');

    // The refused row never moved the counter, so an untick reopens exactly one slot.
    expect(screen.getByTestId('to-try-on-counter')).toHaveTextContent('4 / 5');
    tick('Six');
    expect(screen.getByTestId('to-try-on-counter')).toHaveTextContent('5 / 5');
    expect(screen.getByRole('button', { name: 'Selected Six' })).toBeInTheDocument();
  });
});

/**
 * One setup for every block: the page reads the room list, the room detail, the
 * photo list and the profile at mount, so a test that only changes one of them
 * must still have the others answer.
 */
beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.mocked(useGetUsersMe).mockReturnValue({ data: { dailyCredits: 5 } } as never);
  vi.mocked(useGetVtoBasePhotos).mockReturnValue({
    data: [{ id: 'photo-own', userId: 'user-1', imageId: 'image-own', url: 'https://example.com/base.jpg', isDefault: true, source: 'user', createdAt: '2026-06-01T00:00:00.000Z' }],
    isLoading: false,
  } as never);
  vi.mocked(useVtoGeneration).mockReturnValue({
    generate,
    result: null,
    errorMessage: null,
    isPolling: false,
    isStarting: false,
    isTerminal: false,
    vtoId: null,
  } as never);
  vi.mocked(usePostVtoBasePhotosUploadUrl).mockReturnValue({ mutateAsync: vi.fn() } as never);
  vi.mocked(usePostVtoBasePhotosUpload).mockReturnValue({ mutateAsync: vi.fn() } as never);
  vi.mocked(usePatchVtoBasePhotosId).mockReturnValue({ mutate: vi.fn() } as never);
  vi.mocked(useDeleteVtoBasePhotosId).mockReturnValue({ mutate: vi.fn() } as never);
  vi.mocked(usePatchVtoGenerationsGenerationIdRating).mockReturnValue({ mutateAsync: rateGeneration } as never);
  vi.mocked(usePostFittingRoomsFittingRoomIdItems).mockReturnValue({ mutateAsync: stageItems, isPending: false } as never);
  vi.mocked(useDeleteFittingRoomsFittingRoomIdItemsWearableItemId).mockReturnValue({ mutateAsync: removeStagedItem, isPending: false } as never);
  vi.mocked(usePostFittingRooms).mockReturnValue({ mutateAsync: createRoom, isPending: false } as never);
  vi.mocked(usePatchFittingRoomsFittingRoomId).mockReturnValue({ mutateAsync: renameRoom, isPending: false } as never);
  vi.mocked(useDeleteFittingRoomsFittingRoomId).mockReturnValue({ mutateAsync: deleteRoom, isPending: false } as never);
  vi.mocked(usePostOutfits).mockReturnValue({ mutateAsync: saveOutfit } as never);
  vi.mocked(useGetOutfits).mockReturnValue({ data: { outfits: [] }, isLoading: false } as never);
  vi.mocked(useGetWardrobe).mockReturnValue({
    data: [{
      id: 'item-1',
      ownerId: 'user-1',
      name: 'T-Shirt',
      images: [{
        imageId: 'image-1',
        url: 'https://example.com/tshirt.jpg',
        urls: { original: 'https://example.com/tshirt.jpg' },
        view: null,
        isPrimary: true,
      }],
      category: 'Top',
      taggingStatus: 'ready',
      taggingStateVersion: 1,
      taggingErrorCode: null,
      taggingErrorMessage: null,
      weatherTags: null,
      styleAttributes: { color: 'Blue', material: 'Cotton' },
      isPublic: false,
      imageEmbedding: null,
      createdAt: '2026-05-05T00:00:00.000Z',
      updatedAt: '2026-05-05T00:00:00.000Z',
      archivedAt: null,
    }],
    isLoading: false,
  } as never);
  vi.mocked(useGetWardrobeCategories).mockReturnValue({ data: { categories: ['Top'] } } as never);
  // jsdom has no scrolling implementation; some page paths ask for one.
  Object.defineProperty(window, 'scrollTo', { value: vi.fn(), writable: true, configurable: true });
  refetchRoom.mockResolvedValue({});
  stageItems.mockImplementation(async () => currentRoom);
  removeStagedItem.mockResolvedValue(undefined);
  saveOutfit.mockResolvedValue({ id: 'outfit-1', name: 'T-Shirt' });
  createRoom.mockResolvedValue({ id: 'room-2', name: 'Dressing', isDefault: false, itemCount: 0 });
  renameRoom.mockResolvedValue({});
  deleteRoom.mockResolvedValue(undefined);
  generate.mockResolvedValue({ generation_id: 'generation-1', outfit_id: 'outfit-1' });
  lookupMiss();
  mockRoom(roomDetail([stagedItem()]));
  vi.mocked(useGetFittingRooms).mockImplementation(() => ({ data: { fittingRooms: rooms }, isError: false } as never));
  vi.mocked(useGetFittingRoomsFittingRoomId).mockImplementation(() => ({ data: currentRoom, isLoading: false, refetch: refetchRoom } as never));
});

afterEach(() => {
  cleanup();
});

describe('FittingRoomPage hierarchy and room', () => {
  it('shows the Fitting Room context label, the selected room name as h1 and the Back link', () => {
    renderPage();

    expect(screen.getByTestId('detail-context-label')).toHaveTextContent('Fitting Room');
    const heading = screen.getByRole('heading', { level: 1, name: 'Weekend Edit' });
    expect(heading).toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 1, name: 'Fitting Room' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Back to Fitting Rooms' })).toHaveAttribute('href', '/fitting-room');
    // The detail has no room switcher or management group.
    expect(screen.queryByRole('group', { name: 'Fitting rooms' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'New room' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Rename' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
    // The heading is above the first step content.
    const wardrobeHeading = screen.getByRole('heading', { level: 2, name: 'Wardrobe' });
    expect(heading.compareDocumentPosition(wardrobeHeading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('names the two areas exactly Wardrobe and To try on, each with one purpose sentence', () => {
    renderPage();

    const wardrobeHeading = screen.getByRole('heading', { level: 2, name: 'Wardrobe' });
    const toTryOnHeading = screen.getByRole('heading', { level: 2, name: 'To try on' });
    expect(wardrobeHeading).toBeInTheDocument();
    expect(toTryOnHeading).toBeInTheDocument();
    // The tab has the same name as one area on purpose; the level and the
    // sentence are what tell the two apart.
    expect(wardrobeHeading.tagName).toBe('H2');
    // The two sentences describe the tile interaction, not the replaced buttons.
    expect(screen.getByText(/Every piece you own\./)).toBeInTheDocument();
    expect(screen.getByText(/Click a piece's tile to stage it in To try on/)).toBeInTheDocument();
    expect(screen.getByText(/The pieces staged in this room\./)).toBeInTheDocument();
    expect(screen.getByText(/Click the tiles to choose up to 5 for this try-on/)).toBeInTheDocument();
    expect(screen.queryByText('Add to try on')).toBeNull();
    expect(screen.queryByText('Deselect')).toBeNull();
  });

  it('opens the first room the list read returns and lists its staged members', () => {
    renderPage();

    expect(useGetFittingRoomsFittingRoomId).toHaveBeenCalledWith(ROOM_ID, expect.anything());
    expect(screen.getByTestId('to-try-on-row')).toHaveTextContent('T-Shirt');
    expect(screen.getByRole('heading', { level: 1, name: 'Weekend Edit' })).toBeInTheDocument();
  });

  it('stages an unstaged tile with one POST, presses it, and never ticks the piece', async () => {
    mockRoom(roomDetail([]));
    stageItems.mockImplementation(async () => {
      const staged = roomDetail([stagedItem()]);
      mockRoom(staged);
      return staged;
    });
    const { rerenderPage } = renderPage();

    const tile = wardrobe().getByRole('button', { name: 'Add T-Shirt to try on' });
    expect(tile).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(tile);

    await waitFor(() => expect(stageItems).toHaveBeenCalledWith({
      fittingRoomId: ROOM_ID,
      data: { wearable_item_ids: ['item-1'] },
    }));
    // One press is one batch: nothing else writes.
    expect(stageItems).toHaveBeenCalledTimes(1);
    expect(removeStagedItem).not.toHaveBeenCalled();

    // The tile states the staged set itself: pressed, renamed, chipped.
    rerenderPage();
    const stagedTile = wardrobe().getByRole('button', { name: 'Remove T-Shirt from try on' });
    expect(stagedTile).toHaveAttribute('aria-pressed', 'true');
    expect(within(stagedTile).getByText('Selected')).toBeInTheDocument();
    // Staging adds a piece; the tick belongs to the To try on area only.
    expect(screen.getByTestId('to-try-on-counter')).toHaveTextContent('0 / 5');
    // The garment is still listed by the wardrobe read that paints the grid.
    expect(wardrobe().getByRole('button', { name: /T-Shirt/ })).toBeInTheDocument();
  });

  it('un-stages a staged tile with one DELETE and leaves the garment in the wardrobe', async () => {
    removeStagedItem.mockImplementation(async () => {
      mockRoom(roomDetail([]));
    });
    const { rerenderPage } = renderPage();

    const tile = wardrobe().getByRole('button', { name: 'Remove T-Shirt from try on' });
    expect(tile).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(tile);

    await waitFor(() => expect(removeStagedItem).toHaveBeenCalledWith({
      fittingRoomId: ROOM_ID,
      wearableItemId: 'item-1',
    }));
    expect(removeStagedItem).toHaveBeenCalledTimes(1);
    // Un-staging is the delivered row delete, not a staging write.
    expect(stageItems).not.toHaveBeenCalled();

    rerenderPage();
    expect(wardrobe().getByRole('button', { name: 'Add T-Shirt to try on' })).toHaveAttribute('aria-pressed', 'false');
    // The row left To try on; the garment itself is untouched and still listed.
    expect(screen.getByText('Nothing is staged yet. Click pieces in Wardrobe above to keep them here for this room.')).toBeInTheDocument();
  });

  it('stages six or more pieces and only bounds the ticked subset', () => {
    const six = Array.from({ length: 6 }, (_, index) => stagedItem({ id: `item-${index + 1}`, name: `Piece ${index + 1}` }));
    mockRoom(roomDetail(six));
    renderPage();

    expect(screen.getAllByTestId('to-try-on-row')).toHaveLength(6);
    expect(screen.getByTestId('to-try-on-counter')).toHaveTextContent('0 / 5');
  });
});

describe('FittingRoomPage step model', () => {
  it('numbers the whole path Step 1 to Step 5 in document order, on the right areas', () => {
    renderPage();

    const labels = screen.getAllByTestId('step-label');
    expect(labels).toHaveLength(5);
    expect(labels.map((label) => label.textContent)).toEqual([
      'Step 1',
      'Step 2',
      'Step 3',
      'Step 4',
      'Step 5',
    ]);

    // Each label is a sibling of its own area's h2, so it numbers the section the
    // person is on rather than an arbitrary paragraph.
    const headingOf = (label: HTMLElement) => {
      const scope = label.closest('section') ?? label.parentElement;
      return within(scope as HTMLElement).getByRole('heading', { level: 2 }).textContent;
    };
    expect(labels.map(headingOf)).toEqual([
      'Wardrobe',
      'To try on',
      'Choose a base photo',
      'Compose your outfit',
      'Your try-on result',
    ]);
    expect(labels.every((label) => label.tagName === 'P')).toBe(true);
  });

  it('leaves Style Prompt unnumbered and omits History from the detail', () => {
    renderPage();

    const stylePromptPanel = screen.getByRole('heading', { level: 2, name: /Style Prompt/ }).parentElement as HTMLElement;
    expect(within(stylePromptPanel).queryAllByTestId('step-label')).toHaveLength(0);
    expect(screen.queryByRole('heading', { name: 'History' })).toBeNull();
    expect(screen.queryByRole('region', { name: 'Try-on history' })).toBeNull();
    // The optional field keeps saying it is optional instead of becoming a step.
    expect(screen.getByText('(optional)')).toBeInTheDocument();
  });
});

describe('FittingRoomPage selection bounds', () => {

  it('keeps both primary buttons disabled with zero ticks', () => {
    mockRoom(roomDetail([stagedItem()]));
    const { rerenderPage } = renderPage();

    expect(screen.getByRole('button', { name: 'Generate try-on' })).toBeDisabled();
    fireEvent.click(screen.getByRole('switch', { name: 'Try it on now (1 credit)' }));
    expect(screen.getByRole('button', { name: 'Save outfit' })).toBeDisabled();
    rerenderPage();
    expect(screen.getByRole('button', { name: 'Save outfit' })).toBeDisabled();
  });

  it('refuses a sixth tick with the up-to-5 sentence and leaves the first five ticked', () => {
    const six = Array.from({ length: 6 }, (_, index) => stagedItem({ id: `item-${index + 1}`, name: `Piece ${index + 1}` }));
    mockRoom(roomDetail(six));
    renderPage();

    for (let index = 1; index <= 5; index += 1) tick(`Piece ${index}`);
    expect(screen.getByTestId('to-try-on-counter')).toHaveTextContent('5 / 5');

    tick('Piece 6');

    expect(screen.getByRole('button', { name: 'Select Piece 6' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('status')).toHaveTextContent('up to 5 at a time');
    expect(screen.getByTestId('to-try-on-counter')).toHaveTextContent('5 / 5');
  });

  it('shows an archived staged member with its badge and no way to tick it', () => {
    mockRoom(roomDetail([
      stagedItem(),
      stagedItem({ id: 'item-2', name: 'Jeans', archivedAt: '2026-05-10T00:00:00.000Z' }),
    ]));
    renderPage();

    expect(screen.getByTestId('to-try-on-archived')).toHaveTextContent('Archived');
    const archivedTile = screen.getByRole('button', { name: 'Select Jeans' });
    expect(archivedTile).toHaveAttribute('aria-disabled', 'true');
    expect(archivedTile).toHaveAttribute('tabindex', '-1');
    expect(toTryOn().getByRole('button', { name: 'Remove Jeans from try on' })).toBeEnabled();
  });

  it('keeps the primary button disabled when only archived members are staged', () => {
    mockRoom(roomDetail([stagedItem({ archivedAt: '2026-05-10T00:00:00.000Z' })]));
    renderPage();

    expect(screen.getByRole('button', { name: 'Generate try-on' })).toBeDisabled();
    fireEvent.click(screen.getByRole('switch', { name: 'Try it on now (1 credit)' }));
    expect(screen.getByRole('button', { name: 'Save outfit' })).toBeDisabled();
  });
});

describe('FittingRoomPage compose paths', () => {
  beforeEach(() => {
    mockRoom(roomDetail([stagedItem(), stagedItem({ id: 'item-2', name: 'Jeans' })]));
    saveOutfit.mockResolvedValue({ id: 'outfit-1', name: 'T-Shirt, Jeans' });
  });


  it('switches only the primary button: the ticks stay ticked', () => {
    renderPage();

    tick('T-Shirt');
    expect(screen.getByRole('button', { name: 'Generate try-on' })).toBeEnabled();
    expect(screen.getByText('This uses 1 of your daily credits.')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('switch', { name: 'Try it on now (1 credit)' }));

    expect(screen.getByRole('switch', { name: 'Try it on now (1 credit)' })).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByRole('button', { name: 'Save outfit' })).toBeEnabled();
    expect(screen.getByText('No credit is charged for saving an outfit.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Selected T-Shirt' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('saves the ticked set with the member list only, and keeps To try on populated', async () => {
    vi.mocked(useGetOutfitsLookup).mockReturnValue({ data: undefined, isLoading: false, error: undefined } as never);
    renderPage();

    tick('T-Shirt');
    tick('Jeans');
    fireEvent.click(screen.getByRole('switch', { name: 'Try it on now (1 credit)' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save outfit' }));

    await waitFor(() => expect(saveOutfit).toHaveBeenCalledTimes(1));
    const request = saveOutfit.mock.calls[0][0] as { data: Record<string, unknown> };
    expect(Object.keys(request.data)).toEqual(['wearable_item_ids']);
    expect(request.data.wearable_item_ids).toEqual(['item-1', 'item-2']);
    // The save is not a generate and there is no name input on the page.
    expect(generate).not.toHaveBeenCalled();
    expect(screen.queryByLabelText(/outfit name/i)).toBeNull();
    // The staging area survives the compose attempt.
    expect(screen.getAllByTestId('to-try-on-row')).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Selected T-Shirt' })).toBeInTheDocument();
  });

  /**
   * `POST /outfits` is find-or-create: a `200` returns an outfit that already holds
   * this set, and that outfit may already have a look. The notice follows what the
   * response returned, using the same two states the Wardrobe card paints, so a
   * matched outfit with a look is never called "no look yet".
   */
  it('reports a matched outfit that already has a look, without claiming no look', async () => {
    saveOutfit.mockResolvedValue({
      id: 'outfit-1',
      name: 'Weekend Casual',
      latestGeneration: { id: 'gen-1', status: 'Complete', errorCode: null, createdAt: '2026-06-01T00:00:00.000Z' },
      look: { generationId: 'gen-1', url: 'https://example.com/look.png', createdAt: '2026-06-01T00:00:00.000Z' },
    });
    renderPage();

    tick('T-Shirt');
    fireEvent.click(screen.getByRole('switch', { name: 'Try it on now (1 credit)' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save outfit' }));

    const notice = await screen.findByRole('status');
    expect(notice).toHaveTextContent('Matched an existing outfit');
    expect(notice).toHaveTextContent('Weekend Casual');
    expect(notice).toHaveTextContent('already has a look for this combination');
    expect(notice).not.toHaveTextContent(/no look yet/i);
  });

  it('reports a set saved without a look, pointing at Generate look in Edit Outfit', async () => {
    saveOutfit.mockResolvedValue({
      id: 'outfit-1',
      name: 'T-Shirt, Jeans',
      latestGeneration: null,
      look: null,
    });
    renderPage();

    tick('T-Shirt');
    fireEvent.click(screen.getByRole('switch', { name: 'Try it on now (1 credit)' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save outfit' }));

    const notice = await screen.findByRole('status');
    expect(notice).toHaveTextContent('no look yet');
    expect(notice).toHaveTextContent('Open Edit Outfit and choose Generate look');
    expect(notice).not.toHaveTextContent('on its card');
    expect(notice).not.toHaveTextContent(/Matched an existing outfit/);
  });

  /**
   * The lookup is the step that shows a matched outfit before a credit is spent, so
   * a click during it must not send Mode B. The control is held until the lookup
   * settles; a hit then reaches the confirmation and the next click is Mode A.
   */
  it('holds the compose action during the in-flight lookup, then sends Mode A once the hit renders', async () => {
    vi.mocked(useGetOutfitsLookup).mockReturnValue({
      data: undefined,
      isLoading: true,
      isFetching: true,
      error: undefined,
    } as never);
    const { rerenderPage } = renderPage();

    tick('T-Shirt');

    const held = screen.getByRole('button', { name: 'Generate try-on' });
    expect(held).toBeDisabled();
    fireEvent.click(held);
    expect(generate).not.toHaveBeenCalled();

    // The lookup resolves to a hit: the confirmation renders and the control opens.
    vi.mocked(useGetOutfitsLookup).mockReturnValue({
      data: { outfit: { id: 'outfit-9', name: 'Weekend Casual', generationCount: 2 } },
      isLoading: false,
      isFetching: false,
      error: undefined,
    } as never);
    rerenderPage();

    expect(screen.getByTestId('outfit-lookup-hit')).toHaveTextContent('Weekend Casual');
    const ready = screen.getByRole('button', { name: 'Generate try-on' });
    expect(ready).toBeEnabled();

    fireEvent.click(ready);

    await waitFor(() => expect(generate).toHaveBeenCalledTimes(1));
    const body = generate.mock.calls[0][0] as Record<string, unknown>;
    expect(body).toMatchObject({ base_photo_id: 'photo-own', outfit_id: 'outfit-9' });
    expect(body.wearable_item_ids).toBeUndefined();
  });

  it('never holds Save outfit, because the save path looks nothing up', () => {
    // A lookup would be in flight for the same ticks with the switch on; the off
    // path makes no request, so its control has nothing to wait for.
    vi.mocked(useGetOutfitsLookup).mockReturnValue({
      data: undefined,
      isLoading: true,
      isFetching: true,
      error: undefined,
    } as never);
    renderPage();

    tick('T-Shirt');
    fireEvent.click(screen.getByRole('switch', { name: 'Try it on now (1 credit)' }));

    expect(screen.getByRole('button', { name: 'Save outfit' })).toBeEnabled();
  });

  it('saves with a drained balance because no credit is charged', () => {
    vi.mocked(useGetUsersMe).mockReturnValue({ data: { dailyCredits: 0 } } as never);
    renderPage();

    tick('T-Shirt');
    fireEvent.click(screen.getByRole('switch', { name: 'Try it on now (1 credit)' }));

    expect(screen.getByRole('button', { name: 'Save outfit' })).toBeEnabled();
  });

  it('generates against the matched outfit id and sends no outfit name', async () => {
    lookupHit({ id: 'outfit-9', name: 'Weekend Casual', generationCount: 2, wearableItems: [], latestGeneration: null, look: null });
    renderPage();

    tick('T-Shirt');
    expect(screen.getByTestId('outfit-lookup-hit')).toHaveTextContent('Weekend Casual');
    fireEvent.click(screen.getByRole('button', { name: 'Generate try-on' }));

    await waitFor(() => expect(generate).toHaveBeenCalledTimes(1));
    const body = generate.mock.calls[0][0] as Record<string, unknown>;
    expect(body).toMatchObject({ base_photo_id: 'photo-own', outfit_id: 'outfit-9' });
    expect(body.wearable_item_ids).toBeUndefined();
    expect(Object.keys(body)).not.toContain('outfit_name');
  });

  /**
   * Issue 350 — the lookup answer belongs to the result area, beside the try-on
   * that would spend the credit, not to the compose card above the button that
   * starts it.
   */
  it('renders the matched outfit inside the Your try-on result region', () => {
    lookupHit({ id: 'outfit-9', name: 'Weekend Casual', generationCount: 2, wearableItems: [], latestGeneration: null, look: null });
    renderPage();

    tick('T-Shirt');

    const result = screen.getByRole('region', { name: 'Your try-on result' });
    const notice = within(result).getByTestId('outfit-lookup-hit');
    expect(notice).toHaveTextContent('Weekend Casual');
    expect(notice).toHaveTextContent('2 try-on records');
    expect(notice).toHaveTextContent('no credit is spent until you press Generate try-on');
    // It is the result area's own child, not a second copy inside the compose step.
    expect(notice.parentElement).not.toBeNull();
    expect(result.contains(notice)).toBe(true);
    expect(screen.getAllByTestId('outfit-lookup-hit')).toHaveLength(1);
  });

  it('generates the item list on a lookup miss and sends no outfit name', async () => {
    renderPage();

    tick('T-Shirt');
    tick('Jeans');
    fireEvent.click(screen.getByRole('button', { name: 'Generate try-on' }));

    await waitFor(() => expect(generate).toHaveBeenCalledTimes(1));
    const body = generate.mock.calls[0][0] as Record<string, unknown>;
    expect(body).toMatchObject({ base_photo_id: 'photo-own', wearable_item_ids: ['item-1', 'item-2'] });
    expect(Object.keys(body)).not.toContain('outfit_name');
  });

  it('unticks the ids a 400 names, re-reads the room and asks the user to try again', async () => {
    generate.mockRejectedValueOnce({
      response: {
        status: 400,
        data: {
          code: 'VALIDATION_ERROR',
          message: 'One or more wearable items are in the Storage Box',
          details: { archivedItemIds: ['item-2'] },
        },
      },
    });
    renderPage();

    tick('T-Shirt');
    tick('Jeans');
    fireEvent.click(screen.getByRole('button', { name: 'Generate try-on' }));

    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('try again'));
    expect(screen.getByRole('status')).toHaveTextContent('in the Storage Box');
    // Exactly the named id is unticked; the other one stays selected.
    expect(screen.getByRole('button', { name: 'Select Jeans' })).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('button', { name: 'Selected T-Shirt' })).toHaveAttribute('aria-pressed', 'true');
    expect(refetchRoom).toHaveBeenCalled();
    // The request was never silently shrunk and retried.
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it('routes a refused lookup through the same handler', async () => {
    vi.mocked(useGetOutfitsLookup).mockReturnValue({
      data: undefined,
      isLoading: false,
      error: {
        response: {
          status: 400,
          data: { code: 'VALIDATION_ERROR', message: 'archived', details: { archivedItemIds: ['item-2'] } },
        },
      },
    } as never);
    renderPage();

    tick('T-Shirt');
    tick('Jeans');
    fireEvent.click(screen.getByRole('button', { name: 'Generate try-on' }));

    // The lookup refused before anything was charged; the same handler unticked
    // the named id, re-read the room and asked the user to try again.
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('in the Storage Box'));
    expect(screen.getByRole('button', { name: 'Select Jeans' })).toHaveAttribute('aria-pressed', 'false');
    expect(refetchRoom).toHaveBeenCalled();
    expect(generate).not.toHaveBeenCalled();
  });

});

describe('FittingRoomPage detail staging', () => {
  beforeEach(() => {
    mockRoom(roomDetail([stagedItem()], 'Studio'));
  });

  it('puts the single Add from Outfit control in Step 1 above the wardrobe pieces only', () => {
    renderPage();

    const wardrobeRegion = screen.getByRole('region', { name: 'Wardrobe' });
    const toTryOnRegion = screen.getByRole('region', { name: 'To try on' });
    const addButtons = screen.getAllByRole('button', { name: 'Add from Outfit' });
    expect(addButtons).toHaveLength(1);
    expect(wardrobeRegion.contains(addButtons[0])).toBe(true);
    expect(toTryOnRegion.contains(addButtons[0])).toBe(false);
    const pieces = screen.getByRole('group', { name: 'Wardrobe pieces' });
    expect(addButtons[0].compareDocumentPosition(pieces) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('opens the existing Add from Outfit Dialog from Step 1', async () => {
    renderPage();
    fireEvent.click(screen.getByRole('button', { name: 'Add from Outfit' }));
    const dialog = await screen.findByRole('dialog', { name: 'Add from Outfit' });
    expect(within(dialog).getByText('No outfits yet.')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('removes a staged piece from the room and untints it', async () => {
    removeStagedItem.mockResolvedValue(undefined);
    renderPage();

    tick('T-Shirt');
    fireEvent.click(toTryOn().getByRole('button', { name: 'Remove T-Shirt from try on' }));

    await waitFor(() => expect(removeStagedItem).toHaveBeenCalledWith({
      fittingRoomId: ROOM_ID,
      wearableItemId: 'item-1',
    }));
    expect(refetchRoom).toHaveBeenCalled();
  });
});

describe('Fitting Rooms landing (desktop)', () => {
  function setupRooms() {
    const first = roomDetail([stagedItem({ id: 'item-1', name: 'T-Shirt' })], 'Weekend Edit', 'room-1');
    const second = roomDetail(
      [
        stagedItem({
          id: 'item-2',
          name: 'Jeans',
          archivedAt: '2026-05-10T00:00:00.000Z',
          images: [],
        }),
      ],
      'Second room',
      'room-2',
    );
    rooms = [roomSummary(first), roomSummary(second)];
    const byId = new Map<string, GetFittingRoomsFittingRoomId200>([
      [first.id, first],
      [second.id, second],
    ]);
    vi.mocked(useGetFittingRooms).mockImplementation(() => ({
      data: { fittingRooms: rooms },
      isLoading: false,
      isError: false,
    } as never));
    vi.mocked(useGetFittingRoomsFittingRoomId).mockImplementation((id: string) => ({
      data: byId.get(id),
      isLoading: false,
      isError: false,
      refetch: refetchRoom,
    } as never));
    return { first, second, byId };
  }

  async function chooseSecondRoom() {
    fireEvent.click(screen.getByRole('combobox', { name: 'Fitting room: Weekend Edit' }));
    const option = await screen.findByRole('option', { name: 'Second room' });
    fireEvent.pointerDown(option);
    fireEvent.mouseUp(option);
    fireEvent.click(option);
    await waitFor(() => expect(screen.getByTestId('active-room-name')).toHaveTextContent('Second room'));
  }

  it('shows the plural landing, the official switcher as the first interactive control and read-only clothes', () => {
    setupRooms();
    renderRouted();

    expect(screen.getByRole('heading', { level: 1, name: 'Fitting Rooms' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 1, name: 'Fitting Room' })).toBeNull();
    expect(screen.getByTestId('location-probe')).toHaveAttribute('data-pathname', '/fitting-room');
    const switcher = screen.getByRole('combobox', { name: 'Fitting room: Weekend Edit' });
    expect(switcher).toHaveAttribute('aria-haspopup', 'listbox');
    expect(switcher).toHaveAttribute('aria-expanded', 'false');
    const interactive = Array.from(document.querySelectorAll(
      'a, button, input:not([aria-hidden="true"]), select, textarea, [role="combobox"], [role="button"], [role="switch"], [role="radio"], [role="link"]',
    ));
    expect(interactive[0]).toBe(switcher);
    expect(interactive[1]).toBe(screen.getByRole('button', { name: 'New room' }));
    expect(screen.getByTestId('active-room-name')).toHaveTextContent('Weekend Edit');
    expect(screen.getByTestId('active-room-count')).toHaveTextContent('1 item');
    expect(screen.getByTestId('room-clothes-grid')).toHaveTextContent('T-Shirt');
    // The landing offers no staging, management, History or result action.
    for (const name of ['Rename', 'Delete', 'History', 'View current result', 'Add from Outfit']) {
      expect(screen.queryByRole('button', { name })).toBeNull();
    }
    const clothes = screen.getByTestId('room-clothes-grid');
    expect(clothes.querySelectorAll('button, a, input, [role="button"]')).toHaveLength(0);
  });

  it('switches the whole scope across two rooms and keeps archived and image-less clothes read-only', async () => {
    setupRooms();
    renderRouted();

    fireEvent.click(screen.getByRole('combobox', { name: 'Fitting room: Weekend Edit' }));
    const listbox = await screen.findByRole('listbox');
    const current = within(listbox).getByRole('option', { name: 'Weekend Edit' });
    const other = within(listbox).getByRole('option', { name: 'Second room' });
    expect(current).toHaveAttribute('aria-selected', 'true');
    expect(other).toHaveAttribute('aria-selected', 'false');
    // The official selected indicator is a non-colour current cue.
    expect(current.querySelector('svg')).not.toBeNull();

    fireEvent.pointerDown(other);
    fireEvent.mouseUp(other);
    fireEvent.click(other);
    await waitFor(() => expect(screen.getByTestId('active-room-name')).toHaveTextContent('Second room'));
    expect(screen.getByTestId('active-room-count')).toHaveTextContent('1 item');
    expect(screen.getByTestId('room-clothes-grid')).toHaveTextContent('Jeans');
    expect(screen.getByTestId('room-clothes-grid')).not.toHaveTextContent('T-Shirt');
    expect(screen.getByTestId('room-clothes-archived')).toHaveTextContent('Archived');
    expect(screen.getByTestId('room-clothes-grid')).toHaveTextContent('No Image');
    expect(screen.getByTestId('room-clothes-grid').querySelectorAll('button, a, input, [role="button"]')).toHaveLength(0);
  });

  it('shows a clear empty-clothes state while Start stays available for a loaded empty room', () => {
    const empty = roomDetail([], 'Empty room', 'room-1');
    rooms = [roomSummary(empty)];
    vi.mocked(useGetFittingRooms).mockReturnValue({
      data: { fittingRooms: rooms },
      isLoading: false,
      isError: false,
    } as never);
    vi.mocked(useGetFittingRoomsFittingRoomId).mockReturnValue({
      data: empty,
      isLoading: false,
      isError: false,
      refetch: refetchRoom,
    } as never);
    renderRouted();

    expect(screen.getByTestId('room-clothes-empty')).toHaveTextContent('No clothes in this room yet.');
    expect(screen.queryByTestId('room-clothes-grid')).toBeNull();
    expect(screen.getByTestId('active-room-count')).toHaveTextContent('0 items');
    expect(screen.getByRole('button', { name: 'Start try-on' })).toBeEnabled();
  });

  it('starts the desktop detail with the selected room id in route state and the Back link returns', async () => {
    setupRooms();
    renderRouted();
    await chooseSecondRoom();
    fireEvent.click(screen.getByRole('button', { name: 'Start try-on' }));

    await waitFor(() => expect(screen.getByTestId('location-probe')).toHaveAttribute('data-pathname', '/fitting-room/wizard'));
    expect(JSON.parse(screen.getByTestId('location-probe').getAttribute('data-state') ?? 'null'))
      .toMatchObject({ fittingRoomId: 'room-2' });
    expect(screen.getByRole('heading', { level: 1, name: 'Second room' })).toBeInTheDocument();
    expect(screen.getByTestId('detail-context-label')).toHaveTextContent('Fitting Room');
    expect(screen.getByRole('heading', { level: 2, name: 'Wardrobe' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to Fitting Rooms' })).toHaveAttribute('href', '/fitting-room');
    expect(generate).not.toHaveBeenCalled();
    expect(saveOutfit).not.toHaveBeenCalled();
    expect(stageItems).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('link', { name: 'Back to Fitting Rooms' }));
    await waitFor(() => expect(screen.getByTestId('location-probe')).toHaveAttribute('data-pathname', '/fitting-room'));
    expect(screen.getByRole('heading', { level: 1, name: 'Fitting Rooms' })).toBeInTheDocument();
  });

  it('disables the switcher and Start while the room list is loading, errors or is empty', () => {
    vi.mocked(useGetFittingRooms).mockReturnValue({ data: undefined, isLoading: true, isError: false } as never);
    const loading = renderRouted();
    expect(screen.getByRole('combobox', { name: 'Fitting room' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Start try-on' })).toBeDisabled();
    loading.unmount();

    vi.mocked(useGetFittingRooms).mockReturnValue({ data: undefined, isLoading: false, isError: true } as never);
    const errored = renderRouted();
    expect(screen.getByRole('combobox', { name: 'Fitting room' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Start try-on' })).toBeDisabled();
    expect(screen.getByRole('alert')).toHaveTextContent('Your fitting rooms could not be loaded');
    expect(screen.getByRole('button', { name: 'New room' })).toBeEnabled();
    errored.unmount();

    rooms = [];
    vi.mocked(useGetFittingRooms).mockReturnValue({ data: { fittingRooms: [] }, isLoading: false, isError: false } as never);
    renderRouted();
    expect(screen.getByRole('combobox', { name: 'Fitting room' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Start try-on' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'New room' })).toBeEnabled();
    expect(screen.getByTestId('roomless-state')).toBeInTheDocument();
  });

  it('creates a room with the typed name on submission and selects the created room', async () => {
    setupRooms();
    createRoom.mockImplementation(async (variables: { data?: { name?: string } }) => {
      const created = roomDetail([], variables.data?.name ?? 'Untitled Fitting Room', 'room-created');
      rooms.push(roomSummary(created));
      vi.mocked(useGetFittingRoomsFittingRoomId).mockImplementation((id: string) => ({
        data: id === created.id ? created : undefined,
        isLoading: false,
        isError: false,
        refetch: refetchRoom,
      } as never));
      return created;
    });
    renderRouted();
    const opener = screen.getByRole('button', { name: 'New room' });
    await checkDialogDismissal(opener, () => screen.getByLabelText('Room name'));
    expect(createRoom).not.toHaveBeenCalled();
    fireEvent.click(opener);
    fireEvent.change(screen.getByLabelText('Room name'), { target: { value: '  Dressing  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create room' }));
    await waitFor(() => expect(createRoom).toHaveBeenCalledWith({ data: { name: 'Dressing' } }));
    await waitFor(() => expect(screen.getByTestId('active-room-name')).toHaveTextContent('Dressing'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('creates a room with no name at all, which the Service stores as Untitled Fitting Room', async () => {
    renderRouted();
    fireEvent.click(screen.getByRole('button', { name: 'New room' }));
    fireEvent.click(screen.getByRole('button', { name: 'Create room' }));
    await waitFor(() => expect(createRoom).toHaveBeenCalledWith({ data: {} }));
  });

  it('keeps the create dialog open with the Service refusal message', async () => {
    createRoom.mockRejectedValueOnce({
      response: { status: 400, data: { message: 'This room name is not available.' } },
    });
    renderRouted();
    fireEvent.click(screen.getByRole('button', { name: 'New room' }));
    fireEvent.change(screen.getByLabelText('Room name'), { target: { value: 'Dressing' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create room' }));

    await waitFor(() => expect(screen.getByRole('dialog', { name: 'New fitting room' })).toBeInTheDocument());
    expect(screen.getByRole('alert')).toHaveTextContent('This room name is not available.');
    expect(createRoom).toHaveBeenCalledTimes(1);
  });

  it('holds the pending dialog and states the unnamed label when the caller already owns a room', () => {
    const { rerenderPage } = renderRouted();
    fireEvent.click(screen.getByRole('button', { name: 'New room' }));
    expect(screen.getByText(/Leave the name blank to store it as “Untitled Fitting Room”/)).toBeInTheDocument();
    expect(screen.getByLabelText('Room name')).toHaveAttribute('placeholder', 'Untitled Fitting Room');

    fireEvent.click(screen.getByRole('button', { name: 'Create room' }));
    expect(createRoom).toHaveBeenCalledTimes(1);
    vi.mocked(usePostFittingRooms).mockReturnValue({ mutateAsync: createRoom, isPending: true } as never);
    rerenderPage();
    expect(screen.getByLabelText('Room name')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Creating...' })).toBeDisabled();
    checkPendingDialog(screen.getByRole('dialog', { name: 'New fitting room' }));
  });

  it('states the default label for a blank name when the create would be the first room', () => {
    rooms = [];
    vi.mocked(useGetFittingRooms).mockReturnValue({ data: { fittingRooms: [] }, isLoading: false, isError: false } as never);
    renderRouted();
    fireEvent.click(screen.getByRole('button', { name: 'New room' }));
    expect(screen.getByText(/Leave the name blank to store it as “Default Fitting Room”/)).toBeInTheDocument();
    expect(screen.getByLabelText('Room name')).toHaveAttribute('placeholder', 'Default Fitting Room');
  });
});

function outfitForChooser(id: string, name: string, memberIds: string[]) {
  return {
    id,
    userId: 'user-1',
    name,
    wearableItems: memberIds.map((memberId) => stagedItem({ id: memberId, name: memberId })),
    createdAt: '2026-06-01T00:00:00.000Z',
  };
}

function mockChooserOutfits(outfits: ReturnType<typeof outfitForChooser>[]) {
  const payload = { outfits };
  vi.mocked(useGetOutfits).mockReturnValue({
    data: payload,
    isLoading: false,
    isFetching: false,
    isError: false,
    refetch: vi.fn(),
  } as never);
  return payload;
}

async function openDesktopAddDialog(names: string[]) {
  fireEvent.click(screen.getByRole('button', { name: 'Add from Outfit' }));
  await screen.findByRole('dialog', { name: 'Add from Outfit' });
  for (const name of names) {
    fireEvent.click(screen.getByRole('checkbox', { name }));
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

describe('Step-1 Add from Outfit desktop commit is staging-only', () => {
  it('sends one outfit batch once, leaves ordered ticks and revision alone, and uses the returned cache without invalidation', async () => {
    const items = [
      stagedItem({ id: 'item-1', name: 'T-Shirt' }),
      stagedItem({ id: 'item-2', name: 'Jeans' }),
      stagedItem({ id: 'item-3', name: 'Coat' }),
    ];
    mockRoom(roomDetail(items));
    const { queryClient } = renderPage();
    tick('T-Shirt');
    tick('Coat');
    expect(screen.getByTestId('to-try-on-counter')).toHaveTextContent('2 / 5');

    const outfitsPayload = mockChooserOutfits([
      outfitForChooser('outfit-weekend', 'Weekend', ['item-2', 'item-1']),
    ]);
    const oldList = {
      fittingRooms: [
        roomSummary(currentRoom!),
        { id: 'room-2', userId: 'user-1', name: 'Other', isDefault: false, itemCount: 2, createdAt: '2026-05-02T00:00:00.000Z' },
      ],
    };
    queryClient.setQueryData(['/fitting-rooms'], oldList);
    queryClient.setQueryData(['/outfits'], outfitsPayload);
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    const updated = {
      ...roomDetail([
        ...items,
        stagedItem({ id: 'item-4', name: 'Scarf' }),
      ]),
      itemCount: 42,
    };
    stageItems.mockResolvedValueOnce(updated);

    await openDesktopAddDialog(['Weekend, 2 items, available, not selected']);
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(stageItems).toHaveBeenCalledTimes(1));
    expect(stageItems).toHaveBeenCalledWith({
      fittingRoomId: ROOM_ID,
      data: { wearable_item_ids: ['item-2', 'item-1'] },
    });
    expect(Object.keys(stageItems.mock.calls[0][0].data)).toEqual(['wearable_item_ids']);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Add from Outfit' })).toBeNull());
    expect(screen.getByText(
      'The room now shows 2 of 2 selected pieces from “Weekend”. Your current try-on choices are unchanged.',
    )).toBeInTheDocument();

    expect(toTryOn().getByRole('button', { name: 'Selected T-Shirt' })).toBeInTheDocument();
    expect(toTryOn().getByRole('button', { name: 'Selected Coat' })).toBeInTheDocument();
    expect(toTryOn().getByRole('button', { name: 'Select Jeans' })).toBeInTheDocument();
    expect(screen.getByTestId('to-try-on-counter')).toHaveTextContent('2 / 5');

    expect(queryClient.getQueryData(getGetFittingRoomsFittingRoomIdQueryKey(ROOM_ID))).toEqual(updated);
    expect(queryClient.getQueryData(['/fitting-rooms'])).toEqual({
      fittingRooms: [roomSummary(updated), oldList.fittingRooms[1]],
    });
    expect(queryClient.getQueryData(['/outfits'])).toBe(outfitsPayload);
    expect(invalidate).not.toHaveBeenCalled();
  });

  it('sends one deduplicated >5 union for multiple outfits with no selected-outfit cap and keeps all five ticks', async () => {
    const items = ['item-1', 'item-2', 'item-3', 'item-4', 'item-5', 'item-6'].map((id, index) => (
      stagedItem({ id, name: ['One', 'Two', 'Three', 'Four', 'Five', 'Six'][index] })
    ));
    mockRoom(roomDetail(items));
    const { queryClient } = renderPage();
    for (const name of ['One', 'Two', 'Three', 'Four', 'Five']) tick(name);
    expect(screen.getByTestId('to-try-on-counter')).toHaveTextContent('5 / 5');

    mockChooserOutfits([
      outfitForChooser('outfit-one', 'Weekend', ['item-1', 'item-2', 'item-3']),
      outfitForChooser('outfit-two', 'Travel', ['item-3', 'item-6', 'item-7', 'item-8']),
    ]);
    const updated = roomDetail([
      ...items,
      stagedItem({ id: 'item-7', name: 'Seven' }),
      stagedItem({ id: 'item-8', name: 'Eight' }),
    ]);
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    stageItems.mockImplementationOnce(async () => {
      currentRoom = updated;
      return updated;
    });

    // Click order must not define the request: the list's outfit order does.
    await openDesktopAddDialog([
      'Travel, 4 items, available, not selected',
      'Weekend, 3 items, available, not selected',
    ]);
    expect(screen.getByTestId('add-from-outfit-summary')).toHaveTextContent('2 outfits checked · 6 unique pieces');
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(stageItems).toHaveBeenCalledTimes(1));
    expect(stageItems).toHaveBeenCalledWith({
      fittingRoomId: ROOM_ID,
      data: { wearable_item_ids: ['item-1', 'item-2', 'item-3', 'item-6', 'item-7', 'item-8'] },
    });
    const request = stageItems.mock.calls[0][0].data;
    expect(Object.keys(request)).toEqual(['wearable_item_ids']);
    expect(new Set(request.wearable_item_ids).size).toBe(6);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByText(
      'The room now shows 6 of 6 selected pieces from 2 outfits. Your current try-on choices are unchanged.',
    )).toBeInTheDocument();

    expect(screen.getByTestId('to-try-on-counter')).toHaveTextContent('5 / 5');
    for (const name of ['One', 'Two', 'Three', 'Four', 'Five']) {
      expect(toTryOn().getByRole('button', { name: `Selected ${name}` })).toBeInTheDocument();
    }
    expect(toTryOn().getByRole('button', { name: 'Select Six' })).toBeInTheDocument();
    expect(toTryOn().getByRole('button', { name: 'Select Seven' })).toBeInTheDocument();
    expect(toTryOn().getByRole('button', { name: 'Select Eight' })).toBeInTheDocument();
    expect(invalidate).not.toHaveBeenCalled();
  });

  it.each([
    {
      label: 'all',
      returnedIds: ['item-1', 'item-2', 'item-3', 'extra'],
      notice: 'The room now shows 3 of 3 selected pieces from “Weekend”. Your current try-on choices are unchanged.',
    },
    {
      label: 'some',
      returnedIds: ['item-1', 'extra'],
      notice: 'The room now shows 1 of 3 selected pieces from “Weekend”. Your current try-on choices are unchanged.',
    },
    {
      label: 'none',
      returnedIds: ['extra'],
      notice: 'The room now shows 0 of 3 selected pieces from “Weekend”. Your current try-on choices are unchanged.',
    },
  ])('keeps the same ordinary-200 close/notice/cache path when $label requested IDs are shown', async ({ returnedIds, notice }) => {
    mockRoom(roomDetail([
      stagedItem({ id: 'item-1', name: 'One' }),
      stagedItem({ id: 'item-2', name: 'Two' }),
    ]));
    mockChooserOutfits([
      outfitForChooser('outfit-weekend', 'Weekend', ['item-1', 'item-2', 'item-3']),
    ]);
    const { queryClient } = renderPage();
    const updated = {
      ...roomDetail(returnedIds.map((id) => stagedItem({ id, name: id }))),
      itemCount: 777,
    };
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    const existingList = {
      fittingRooms: [roomSummary(currentRoom!)],
    };
    queryClient.setQueryData(['/fitting-rooms'], existingList);
    stageItems.mockResolvedValueOnce(updated);
    await openDesktopAddDialog(['Weekend, 3 items, available, not selected']);
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(stageItems).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.getByText(notice)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(queryClient.getQueryData(getGetFittingRoomsFittingRoomIdQueryKey(ROOM_ID))).toEqual(updated);
    expect(queryClient.getQueryData(['/fitting-rooms'])).toEqual({
      fittingRooms: [roomSummary(updated)],
    });
    expect(invalidate).not.toHaveBeenCalled();
  });

  it('treats an all-already-staged request as an ordinary no-op success without adding ticks or other writes', async () => {
    const staged = [
      stagedItem({ id: 'item-1', name: 'One' }),
      stagedItem({ id: 'item-2', name: 'Two' }),
    ];
    mockRoom(roomDetail(staged));
    mockChooserOutfits([
      outfitForChooser('outfit-weekend', 'Weekend', ['item-1', 'item-2']),
    ]);
    const { queryClient } = renderPage();
    tick('One');
    const updated = roomDetail(staged);
    stageItems.mockResolvedValueOnce(updated);
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    await openDesktopAddDialog(['Weekend, 2 items, available, not selected']);
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(stageItems).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(stageItems).toHaveBeenCalledWith({
      fittingRoomId: ROOM_ID,
      data: { wearable_item_ids: ['item-1', 'item-2'] },
    });
    expect(screen.getByText(
      'The room now shows 2 of 2 selected pieces from “Weekend”. Your current try-on choices are unchanged.',
    )).toBeInTheDocument();
    expect(screen.getByTestId('to-try-on-counter')).toHaveTextContent('1 / 5');
    expect(toTryOn().getByRole('button', { name: 'Selected One' })).toBeInTheDocument();
    expect(toTryOn().getByRole('button', { name: 'Select Two' })).toBeInTheDocument();
    expect(queryClient.getQueryData(getGetFittingRoomsFittingRoomIdQueryKey(ROOM_ID))).toEqual(updated);
    expect(queryClient.getQueryData(['/fitting-rooms'])).toBeUndefined();
    expect(invalidate).not.toHaveBeenCalled();
  });

  it('updates only the captured room cache on a stale success and issues no invalidation or success UI', async () => {
    mockRoom(roomDetail([
      stagedItem({ id: 'item-1', name: 'One' }),
      stagedItem({ id: 'item-2', name: 'Two' }),
    ]));
    mockChooserOutfits([
      outfitForChooser('outfit-weekend', 'Weekend', ['item-3']),
    ]);
    const { queryClient } = renderPage();
    tick('One');
    const gate = deferred<GetFittingRoomsFittingRoomId200>();
    stageItems.mockReturnValueOnce(gate.promise);
    const updated = {
      ...roomDetail([
        stagedItem({ id: 'item-1', name: 'One' }),
        stagedItem({ id: 'item-2', name: 'Two' }),
        stagedItem({ id: 'item-3', name: 'Three' }),
      ]),
      name: 'Returned stale room',
      itemCount: 31,
    };
    const staleExistingList = {
      fittingRooms: [roomSummary(currentRoom!)],
    };
    queryClient.setQueryData(['/fitting-rooms'], staleExistingList);
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    await openDesktopAddDialog(['Weekend, 1 item, available, not selected']);
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(stageItems).toHaveBeenCalledTimes(1));

    // A manual tick edit changes the captured tick revision while Add is pending.
    fireEvent.click(screen.getByRole('button', { name: 'Select Two', hidden: true }));
    gate.resolve(updated);
    await waitFor(() => expect(
      queryClient.getQueryData(getGetFittingRoomsFittingRoomIdQueryKey(ROOM_ID)),
    ).toEqual(updated));
    await waitFor(() => expect(
      screen.getByRole('button', { name: 'Add' }),
    ).toBeEnabled());
    expect(screen.getByRole('dialog', { name: 'Add from Outfit' })).toBeInTheDocument();
    expect(screen.queryByText(/The room now shows/)).toBeNull();
    expect(screen.queryByText(/We could not/)).toBeNull();
    expect(screen.getByTestId('to-try-on-counter')).toHaveTextContent('2 / 5');
    expect(screen.getByRole('button', { name: 'Selected One', hidden: true })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Selected Two', hidden: true })).toBeInTheDocument();
    // Stale success stores only the captured detail, never the list summary.
    expect(queryClient.getQueryData(['/fitting-rooms'])).toBe(staleExistingList);
    expect(invalidate).not.toHaveBeenCalled();
  });
});

describe('Step-1 Add from Outfit phone commit is staging-only', () => {
  function renderPhoneChooser({ strict = false }: { strict?: boolean } = {}) {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const body = (
      <QueryClientProvider client={queryClient}>
        <MemoryRouter
          initialEntries={['/fitting-room/wizard/1', '/fitting-room/wizard/1/add-from-outfit']}
          initialIndex={1}
        >
          <Routes>
            <Route path="/fitting-room/wizard/1/add-from-outfit" element={<FittingRoomPage />} />
            <Route path="/fitting-room/wizard/:step" element={<FittingRoomPage />} />
            <Route path="/fitting-room" element={<FittingRoomPage />} />
          </Routes>
          <LocationProbe />
        </MemoryRouter>
      </QueryClientProvider>
    );
    const rendered = render(strict ? <StrictMode>{body}</StrictMode> : body);
    return { ...rendered, queryClient };
  }

  beforeEach(() => {
    resetFittingRoomSessionForTests();
    resetLandingFocusForTests();
    resetWidthPolicyForTests();
    setTestViewportWidth(390);
    ensureWizardDraft(ROOM_ID);
    setWizardTicks(['item-5', 'item-2', 'item-4', 'item-1', 'item-3']);
  });

  afterEach(() => {
    resetFittingRoomSessionForTests();
    resetLandingFocusForTests();
    resetWidthPolicyForTests();
    setTestViewportWidth(1024);
  });

  it('sends one union request, leaves raw ticks/order/revision exactly unchanged, returns once with notice and scoped suppression', async () => {
    const items = ['item-1', 'item-2', 'item-3', 'item-4', 'item-5', 'item-6'].map((id, index) => (
      stagedItem({ id, name: ['One', 'Two', 'Three', 'Four', 'Five', 'Six'][index] })
    ));
    mockRoom(roomDetail(items));
    const outfitsPayload = mockChooserOutfits([
      outfitForChooser('outfit-one', 'Weekend', ['item-1', 'item-2', 'item-3']),
      outfitForChooser('outfit-two', 'Travel', ['item-3', 'item-6', 'item-7', 'item-8']),
    ]);
    const before = getFittingRoomSession();
    expect(before.draft?.tickedIds).toEqual(['item-5', 'item-2', 'item-4', 'item-1', 'item-3']);
    const tickRevisionBefore = getFittingRoomTickRevision();
    const updated = roomDetail([
      ...items,
      stagedItem({ id: 'item-7', name: 'Seven' }),
      stagedItem({ id: 'item-8', name: 'Eight' }),
    ]);
    stageItems.mockImplementationOnce(async () => {
      currentRoom = updated;
      return updated;
    });
    const { queryClient } = renderPhoneChooser();
    const oldList = { fittingRooms: [roomSummary(currentRoom!)] };
    queryClient.setQueryData(['/fitting-rooms'], oldList);
    queryClient.setQueryData(['/outfits'], outfitsPayload);
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    const roomsMock = vi.mocked(useGetFittingRooms);
    expect(roomsMock.mock.calls.at(-1)?.[0]).toBeUndefined();

    // Select in the opposite order to the displayed list; list order drives the union.
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Travel, 4 items, available, not selected' }));
    fireEvent.click(screen.getByRole('checkbox', { name: 'Weekend, 3 items, available, not selected' }));
    expect(screen.getByTestId('add-from-outfit-summary')).toHaveTextContent('2 outfits checked · 6 unique pieces');
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(stageItems).toHaveBeenCalledTimes(1));
    expect(stageItems).toHaveBeenCalledWith({
      fittingRoomId: ROOM_ID,
      data: { wearable_item_ids: ['item-1', 'item-2', 'item-3', 'item-6', 'item-7', 'item-8'] },
    });
    expect(Object.keys(stageItems.mock.calls[0][0].data)).toEqual(['wearable_item_ids']);
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Wardrobe', level: 2 })).toBeInTheDocument());
    expect(screen.getByTestId('location-probe')).toHaveAttribute('data-pathname', '/fitting-room/wizard/1');
    await waitFor(() => expect(screen.getByTestId('add-from-outfit')).toHaveFocus());
    expect(screen.getByText(
      'The room now shows 6 of 6 selected pieces from 2 outfits. Your current try-on choices are unchanged.',
    )).toBeInTheDocument();

    const after = getFittingRoomSession();
    expect(after.draft?.tickedIds).toEqual(['item-5', 'item-2', 'item-4', 'item-1', 'item-3']);
    expect(getFittingRoomTickRevision()).toBe(tickRevisionBefore);
    expect(after.draft?.step).toBe(1);
    expect(after.draft?.chosenBasePhotoId).toBe(before.draft?.chosenBasePhotoId);
    expect(after.draft?.prompt).toBe(before.draft?.prompt);
    expect(after.draft?.tryItOn).toBe(before.draft?.tryItOn);

    expect(queryClient.getQueryData(getGetFittingRoomsFittingRoomIdQueryKey(ROOM_ID))).toEqual(updated);
    expect(queryClient.getQueryData(['/fitting-rooms'])).toEqual({
      fittingRooms: [roomSummary(updated)],
    });
    expect(queryClient.getQueryData(['/outfits'])).toBe(outfitsPayload);
    expect(invalidate).not.toHaveBeenCalled();

    // The returned Step-1 mount alone suppresses the captured room/list mount fetch.
    const lastRoomsCall = roomsMock.mock.calls.at(-1)?.[0];
    expect(lastRoomsCall).toEqual({ query: { refetchOnMount: false } });
    const roomCalls = vi.mocked(useGetFittingRoomsFittingRoomId).mock.calls;
    expect(roomCalls.at(-1)?.[1]).toMatchObject({
      query: { enabled: true, retry: false, refetchOnMount: false },
    });
  });

  it('completes an all-already-staged phone Add once and leaves every prior tick and its revision untouched', async () => {
    const items = ['item-1', 'item-2', 'item-3', 'item-4', 'item-5'].map((id, index) => (
      stagedItem({ id, name: ['One', 'Two', 'Three', 'Four', 'Five'][index] })
    ));
    mockRoom(roomDetail(items));
    mockChooserOutfits([outfitForChooser('outfit-one', 'Weekend', ['item-1', 'item-5'])]);
    const tickRevisionBefore = getFittingRoomTickRevision();
    const updated = roomDetail(items);
    stageItems.mockResolvedValueOnce(updated);
    renderPhoneChooser();
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Weekend, 2 items, available, not selected' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(stageItems).toHaveBeenCalledTimes(1));
    expect(stageItems).toHaveBeenCalledWith({
      fittingRoomId: ROOM_ID,
      data: { wearable_item_ids: ['item-1', 'item-5'] },
    });
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Wardrobe', level: 2 })).toBeInTheDocument());
    expect(getFittingRoomSession().draft?.tickedIds)
      .toEqual(['item-5', 'item-2', 'item-4', 'item-1', 'item-3']);
    expect(getFittingRoomTickRevision()).toBe(tickRevisionBefore);
    expect(screen.getByText(
      'The room now shows 2 of 2 selected pieces from “Weekend”. Your current try-on choices are unchanged.',
    )).toBeInTheDocument();
  });

  it('keeps the return mount fetch suppressed under StrictMode and clears the one-shot intent after commit', async () => {
    const items = [stagedItem({ id: 'item-1', name: 'One' })];
    mockRoom(roomDetail(items));
    mockChooserOutfits([outfitForChooser('outfit-weekend', 'Weekend', ['item-2'])]);
    const updated = roomDetail([
      ...items,
      stagedItem({ id: 'item-2', name: 'Two' }),
    ]);
    stageItems.mockImplementationOnce(async () => {
      currentRoom = updated;
      return updated;
    });
    renderPhoneChooser({ strict: true });
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Weekend, 1 item, available, not selected' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(stageItems).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Wardrobe', level: 2 })).toBeInTheDocument());
    await waitFor(() => expect(peekAddFromOutfitReturnNoFetch(ROOM_ID)).toBe(false));
    const roomsMock = vi.mocked(useGetFittingRooms);
    expect(roomsMock.mock.calls.at(-1)?.[0]).toEqual({ query: { refetchOnMount: false } });
    expect(vi.mocked(useGetFittingRoomsFittingRoomId).mock.calls.at(-1)?.[1]).toMatchObject({
      query: { enabled: true, retry: false, refetchOnMount: false },
    });
    expect(screen.getByText(
      'The room now shows 1 of 1 selected piece from “Weekend”. Your current try-on choices are unchanged.',
    )).toBeInTheDocument();
    expect(getFittingRoomSession().draft?.tickedIds)
      .toEqual(['item-5', 'item-2', 'item-4', 'item-1', 'item-3']);
  });

  it('does not suppress ordinary entry or Cancel return; only a successful commit sets the return intent', async () => {
    mockRoom(roomDetail([stagedItem({ id: 'item-1', name: 'One' })]));
    mockChooserOutfits([outfitForChooser('outfit-weekend', 'Weekend', ['item-2'])]);
    renderPhoneChooser();
    await screen.findByRole('checkbox', { name: 'Weekend, 1 item, available, not selected' });
    const roomsMock = vi.mocked(useGetFittingRooms);
    expect(peekAddFromOutfitReturnNoFetch(ROOM_ID)).toBe(false);
    expect(roomsMock.mock.calls.at(-1)?.[0]).toBeUndefined();
    expect(vi.mocked(useGetFittingRoomsFittingRoomId).mock.calls.at(-1)?.[1]).toMatchObject({
      query: { enabled: true, retry: false },
    });
    expect(vi.mocked(useGetFittingRoomsFittingRoomId).mock.calls.at(-1)?.[1]?.query)
      .not.toHaveProperty('refetchOnMount');

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Wardrobe', level: 2 })).toBeInTheDocument());
    expect(peekAddFromOutfitReturnNoFetch(ROOM_ID)).toBe(false);
    expect(roomsMock.mock.calls.at(-1)?.[0]).toBeUndefined();
    expect(vi.mocked(useGetFittingRoomsFittingRoomId).mock.calls.at(-1)?.[1]?.query)
      .not.toHaveProperty('refetchOnMount');
  });

  it('keeps phone ticks and chooser state on refusal and leaves the captured cache untouched without a success notice', async () => {
    const items = [stagedItem({ id: 'item-1', name: 'One' }), stagedItem({ id: 'item-2', name: 'Two' })];
    mockRoom(roomDetail(items));
    mockChooserOutfits([outfitForChooser('outfit-one', 'Weekend', ['item-2'])]);
    const beforeTicks = [...(getFittingRoomSession().draft?.tickedIds ?? [])];
    const tickRevisionBefore = getFittingRoomTickRevision();
    stageItems.mockRejectedValueOnce({ response: { status: 400, data: { details: { imageLessItemIds: ['item-2'] } } } });
    const { queryClient } = renderPhoneChooser();
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Weekend, 1 item, available, not selected' }));
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(stageItems).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Nothing was added'));
    expect(screen.getByRole('alert')).toHaveTextContent('1 piece has no image yet');
    expect(screen.getByRole('checkbox', { name: 'Weekend, 1 item, available, selected' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('button', { name: 'Add' })).toBeEnabled();
    expect(screen.getByTestId('location-probe')).toHaveAttribute('data-pathname', '/fitting-room/wizard/1/add-from-outfit');
    expect(getFittingRoomSession().draft?.tickedIds).toEqual(beforeTicks);
    expect(getFittingRoomTickRevision()).toBe(tickRevisionBefore);
    expect(peekAddFromOutfitReturnNoFetch(ROOM_ID)).toBe(false);
    expect(screen.queryByText(/The room now shows/)).toBeNull();
    // Delivered error reconciliation keeps its captured-room/outfits invalidations.
    expect(invalidate).toHaveBeenCalled();
  });
});
