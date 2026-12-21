// @vitest-environment jsdom
import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { act, render, screen, cleanup, fireEvent, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { checkDialogDismissal, checkPendingDialog, clickDialogOverlay } from '@/components/dialogTestSupport';
import WardrobePage from './WardrobePage';
import { customInstance } from '../../api/custom-instance';
import { getGetWardrobeQueryKey } from '../../api/endpoints/wardrobe/wardrobe';
import type { GetWardrobe200Item } from '../../api/model/getWardrobe200Item';
import type { TaggingStatusResponse } from '../../api/model/taggingStatusResponse';
import { resetImageCacheForTests, resolveImage } from '../../lib/imageCache';
import { fenceUnknownDelete } from '../../lib/imageCacheCleanup';
import { setImageCacheStoreForTests } from '../../lib/imageCacheStore';
import { createWebImageCacheStore } from '../../lib/imageCacheStore.web';
import type { ImageCacheStore } from '../../lib/imageCacheStore';

const LOOK_URL = 'https://anywear-beta.s3.amazonaws.com/outfit-generations/user-1/outfit-1/gen-1.png?X-Amz-Signature=signed';
const LOOK_THUMB_URL = 'https://anywear-beta.s3.amazonaws.com/outfit-generations/user-1/outfit-1/gen-1-thumb.webp?X-Amz-Signature=thumb';
const ITEM_URL = 'https://anywear-beta.s3.amazonaws.com/wardrobe/coat.jpg?X-Amz-Signature=signed';
const ITEM_THUMB_URL = 'https://anywear-beta.s3.amazonaws.com/wardrobe/coat-thumb.webp?X-Amz-Signature=thumb';
const REFRESHED_URL = 'https://anywear-beta.s3.amazonaws.com/wardrobe/coat.jpg?X-Amz-Signature=refreshed';

interface OutfitModalMockProps {
  isOpen: boolean;
  onClose?: () => void;
  onSuccess?: () => Promise<unknown> | void;
  /** A delete the Service completed; nothing else is owed to the page. */
  onNotice?: (notice: { deletedOutfit: true }) => void;
  outfit?: { id: string; name?: string | null } | null;
  lookState?: string;
  lookStatusUnavailable?: boolean;
  onRequestLook?: (outfit: { id: string; name?: string | null }) => void;
  onRecoverLook?: (outfitId: string) => void;
  returnFocusToken?: number;
}

const outfitModal = vi.hoisted(() => ({
  props: null as OutfitModalMockProps | null,
}));

interface AddItemModalMockProps {
  isOpen: boolean;
  onClose?: () => void;
  onSuccess?: () => void;
  items?: Array<{ id: string; taggingStatus: string; taggingErrorCode?: string | null }>;
  onItemsCreated?: () => void;
}

const addItemModal = vi.hoisted(() => ({
  props: null as AddItemModalMockProps | null,
}));

interface ItemDetailsModalMockProps {
  item: GetWardrobe200Item;
  isOpen: boolean;
  onClose?: () => void;
  onSuccess?: () => void;
  onDeleted?: (outcome: 'deleted' | 'already-gone') => void;
  onRetagStarted?: () => void;
}

const itemDetailsModal = vi.hoisted(() => ({
  props: null as ItemDetailsModalMockProps | null,
}));

interface SseConnectionMock {
  path: string;
  onEvent: (data: TaggingStatusResponse) => void;
  options: {
    eventName?: string;
    isTerminal?: (data: TaggingStatusResponse) => boolean;
    onStateChange?: (state: string) => void;
  };
  closed: boolean;
}

/** Every aggregate stream the page opened, in order. */
const sseStreams = vi.hoisted(() => ({
  connections: [] as SseConnectionMock[],
  /** Whether a new connection reports a successful open immediately. */
  autoOpen: true,
}));

vi.mock('../../lib/sse', () => ({
  connectSse: (
    path: string,
    onEvent: (data: TaggingStatusResponse) => void,
    options: SseConnectionMock['options'] = {},
  ) => {
    const connection: SseConnectionMock = { path, onEvent, options, closed: false };
    sseStreams.connections.push(connection);
    // The real connection reports `connecting` and then either `open` or, when
    // the attempt fails, `reconnecting` until a later attempt opens.
    options.onStateChange?.('connecting');
    if (sseStreams.autoOpen) options.onStateChange?.('open');
    return {
      close: () => {
        connection.closed = true;
        options.onStateChange?.('closed');
      },
    };
  },
}));

vi.mock('../../api/custom-instance', () => ({ customInstance: vi.fn() }));

vi.mock('../../api/endpoints/outfits/outfits', () => ({
  useGetOutfits: vi.fn(),
}));

vi.mock('../../api/endpoints/vto/vto', () => ({
  postVtoGenerations: vi.fn(),
}));

vi.mock('../../api/endpoints/users/users', () => ({
  useGetUsersMe: vi.fn(),
}));

vi.mock('../../components/CachedImage', () => ({
  default: ({ src, cacheKey, alt, className, ...rest }: any) => (
    <img src={src} alt={alt} className={className} data-cache-key={cacheKey} {...rest} />
  ),
}));

vi.mock('./AddItemModal', () => ({
  default: (props: AddItemModalMockProps) => {
    // Record the real props so the tests can invoke the page's own onItemsCreated
    // wiring instead of relying on this stand-in.
    addItemModal.props = props;
    return null;
  },
}));
vi.mock('./ItemDetailsModal', () => ({
  default: (props: ItemDetailsModalMockProps) => {
    // Record the real props so the tests can drive the page's own wiring for the
    // delete and re-tag outcomes instead of relying on this stand-in.
    itemDetailsModal.props = props;
    return null;
  },
}));
vi.mock('./OutfitModal', async () => {
  const { Dialog, DialogContent, DialogTitle } = await import('@/components/ui/dialog');

  function StandInOutfitModal(props: OutfitModalMockProps) {
    // Keep the real dialog lifecycle so the handoff exercises scroll locking.
    return (
      <Dialog open={props.isOpen}>
        <DialogContent showCloseButton={false} data-testid="outfit-modal-stand-in">
          <DialogTitle>Edit Outfit</DialogTitle>
          <button type="button" onClick={() => props.onClose?.()}>Close outfit</button>
        </DialogContent>
      </Dialog>
    );
  }

  return {
    default: (props: OutfitModalMockProps) => {
      // Record the real props so the tests can call the page's own Look hand-off
      // instead of relying on this stand-in.
      outfitModal.props = props;
      return <StandInOutfitModal {...props} />;
    },
  };
});

import { useGetOutfits } from '../../api/endpoints/outfits/outfits';
import { postVtoGenerations } from '../../api/endpoints/vto/vto';
import { useGetUsersMe } from '../../api/endpoints/users/users';
import { resetOutfitLookAttemptsForTests } from '@/mobile/outfitLookAttemptStore';

const generateLook = vi.mocked(postVtoGenerations);
const customInstanceMock = vi.mocked(customInstance);

/** The list the mocked Service answers `GET /wardrobe` with. */
let wardrobeItems: GetWardrobe200Item[] = [];
/** When set, the next wardrobe reads answer through it instead of `wardrobeItems`. */
let wardrobeHandler: ((items: GetWardrobe200Item[]) => Promise<GetWardrobe200Item[]>) | null = null;
/** The mocked `DELETE /wardrobe/items/{id}`; a test replaces it with its own outcome. */
let deleteHandler: (config: Record<string, any>) => Promise<unknown> = () => Promise.resolve({});
/** The mocked `POST /wardrobe/items/{id}/restore`; a test may hold it pending. */
let restoreHandler: ((config: Record<string, any>) => Promise<unknown>) | null = null;
let defaultCategories: string[] = [];
/** The outfits re-read the page issues after a delete. */
let outfitsRefetch: ReturnType<typeof vi.fn> = vi.fn(async () => ({ data: undefined, isError: false }));
/** When true, the re-read answers as a failed request, so the sweep must forget nothing. */
let outfitsRefetchFails = false;

function outfit(overrides: Record<string, unknown> = {}) {
  return {
    id: 'outfit-1',
    name: 'Rainy Day',
    userId: 'user-1',
    createdAt: '2026-05-05T00:00:00.000Z',
    wearableItems: [
      { id: 'item-1', name: 'Coat', category: 'Outerwear', images: [{ imageId: 'image-coat', url: ITEM_URL, view: null, isPrimary: true }] },
    ],
    latestGeneration: null,
    look: null,
    ...overrides,
  };
}

function outfitResponse(outfitItem: Record<string, unknown>) {
  return { outfits: [outfitItem] };
}

function isDocumentScrollLocked() {
  return [document.documentElement, document.body].some((element) =>
    [element.style.overflow, element.style.overflowY].some((overflow) =>
      ['hidden', 'clip'].includes(overflow),
    ),
  );
}

function wardrobeItem(overrides: Partial<GetWardrobe200Item> = {}): GetWardrobe200Item {
  return {
    id: 'item-1',
    ownerId: 'user-1',
    name: 'Coat',
    images: [{
      imageId: 'image-1',
      url: ITEM_URL,
      urls: { original: ITEM_URL },
      view: null,
      isPrimary: true,
    }],
    category: 'Outerwear',
    taggingStatus: 'ready',
    taggingStateVersion: 1,
    taggingErrorCode: null,
    taggingErrorMessage: null,
    weatherTags: null,
    styleAttributes: null,
    isPublic: false,
    imageEmbedding: null,
    createdAt: '2026-05-05T00:00:00.000Z',
    updatedAt: '2026-05-05T00:00:00.000Z',
    archivedAt: null,
    ...overrides,
  };
}

function statusFrame(overrides: Partial<TaggingStatusResponse> = {}): TaggingStatusResponse {
  return {
    item_id: 'item-1',
    tagging_status: 'ready',
    state_version: 2,
    style_attributes: { color: 'Blue', material: 'Cotton' },
    weather_tags: ['Cold'],
    error_message: null,
    images: [{
      imageId: 'image-1',
      url: REFRESHED_URL,
      urls: { original: REFRESHED_URL },
      view: null,
      isPrimary: true,
    }],
    ...overrides,
  };
}

function wardrobeRequests(): Array<Record<string, any>> {
  return customInstanceMock.mock.calls
    .map(([config]) => config as unknown as Record<string, any>)
    .filter((config) => config.method === 'GET' && config.url === '/wardrobe');
}

/** Every `DELETE /wardrobe/items/{id}` the page's confirmation issued. */
function deleteRequests(): Array<Record<string, any>> {
  return customInstanceMock.mock.calls
    .map(([config]) => config as unknown as Record<string, any>)
    .filter((config) => config.method === 'DELETE');
}

function wardrobeCache(): GetWardrobe200Item[] | undefined {
  return queryClients[queryClients.length - 1]?.getQueryData<GetWardrobe200Item[]>(getGetWardrobeQueryKey({}));
}

const queryClients: QueryClient[] = [];

/** The session cache the page's delete cleanup removes entries from. */
let cacheStore: ImageCacheStore;

/** Puts one entry in the session cache, as one painted image would. */
async function seedCachedImage(cacheKey: string): Promise<void> {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = vi.fn(async () => ({
    ok: true,
    arrayBuffer: async () => new ArrayBuffer(8),
  })) as unknown as typeof fetch;
  try {
    await resolveImage(`https://s3.example/${cacheKey}.webp`, cacheKey);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

/**
 * Resolves one key with a download that would succeed, so a key still refusing
 * to be fetched or stored is refusing to be revived rather than failing.
 */
async function resolveWithStubbedFetch(src: string, cacheKey: string) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = vi.fn(async () => ({
    ok: true,
    arrayBuffer: async () => new ArrayBuffer(8),
  })) as unknown as typeof fetch;
  try {
    return await resolveImage(src, cacheKey);
  } finally {
    globalThis.fetch = originalFetch;
  }
}

/** Defines the object URL functions jsdom does not implement. */
function stubObjectUrls(): void {
  Object.defineProperty(URL, 'createObjectURL', {
    configurable: true,
    writable: true,
    value: () => `blob:wardrobe-${Math.random().toString(16).slice(2)}`,
  });
  Object.defineProperty(URL, 'revokeObjectURL', {
    configurable: true,
    writable: true,
    value: () => {},
  });
}

function renderPage(options: { seed?: GetWardrobe200Item[]; categories?: string[]; retry?: number } = {}) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        // A test asserts the preview's own `retry: false` by raising this: the sweep
        // must never re-run behind the person.
        retry: options.retry ?? false,
        // A seeded page is already authoritative, so the test starts from a
        // settled render; a page under test reads on mount and on triggers.
        // A query that must re-read on reopen (the delete preview) declares its own
        // `staleTime`, so this default cannot hide that read.
        staleTime: options.seed ? Infinity : 0,
      },
    },
  });
  if (options.seed) {
    queryClient.setQueryData(getGetWardrobeQueryKey({}), options.seed);
    queryClient.setQueryData(['/wardrobe/categories'], { categories: options.categories ?? [] });
  }
  queryClients.push(queryClient);
  const rendered = render(
    <QueryClientProvider client={queryClient}>
      <WardrobePage />
    </QueryClientProvider>,
  );
  return { ...rendered, queryClient };
}

function mockOutfits(
  data: ReturnType<typeof outfitResponse> | undefined,
  options: { isError?: boolean } = {},
) {
  // The page re-reads the outfits after a delete - the fresh read the orphan
  // sweep needs - so the query mock answers `refetch` as well as its data.
  outfitsRefetch = vi.fn(async () =>
    outfitsRefetchFails ? { data: undefined, isError: true } : { data, isError: false });
  vi.mocked(useGetOutfits).mockReturnValue({
    data,
    isLoading: false,
    isError: options.isError ?? false,
    refetch: outfitsRefetch,
  } as any);
}

/** Opens the mocked Add Item dialog so its page wiring can be invoked. */
function openAddItemDialog() {
  fireEvent.click(screen.getByRole('button', { name: 'Add Item' }));
  const props = addItemModal.props;
  expect(props?.onItemsCreated).toBeTypeOf('function');
  return props!;
}

/**
 * Opens the mocked item details dialog so the page's own delete and re-tag
 * wiring can be invoked.
 */
function openItemDetailsDialog(itemName = 'Coat') {
  fireEvent.click(screen.getByRole('button', { name: `View ${itemName} details` }));
  const props = itemDetailsModal.props;
  expect(props?.onDeleted).toBeTypeOf('function');
  expect(props?.onRetagStarted).toBeTypeOf('function');
  return props!;
}

function renderOutfitsPage(options: { seed?: GetWardrobe200Item[]; categories?: string[]; retry?: number } = {}) {
  const rendered = renderPage(options);
  fireEvent.click(screen.getByRole('tab', { name: 'My Outfits' }));
  return rendered;
}

async function flush() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

/**
 * Delivers status frames and lets React Query's batched cache notification
 * reach the page before the assertions run.
 */
async function pushFrames(connection: SseConnectionMock, frames: TaggingStatusResponse[]) {
  await act(async () => {
    for (const frame of frames) connection.onEvent(frame);
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  outfitModal.props = null;
  addItemModal.props = null;
  itemDetailsModal.props = null;
  sseStreams.connections.splice(0);
  sseStreams.autoOpen = true;
  queryClients.splice(0).forEach((client) => client.clear());
  wardrobeItems = [];
  wardrobeHandler = null;
  deleteHandler = () => Promise.resolve({});
  restoreHandler = null;
  defaultCategories = [];
  generateLook.mockReset();
  generateLook.mockResolvedValue({ generation_id: 'gen-2', outfit_id: 'outfit-1' });
  resetOutfitLookAttemptsForTests();
  vi.mocked(useGetUsersMe).mockReturnValue({ data: undefined } as any);
  outfitsRefetchFails = false;
  stubObjectUrls();
  resetImageCacheForTests();
  cacheStore = createWebImageCacheStore();
  setImageCacheStoreForTests(cacheStore);

  customInstanceMock.mockReset();
  customInstanceMock.mockImplementation(((config: Record<string, any>) => {
    if (config.method === 'GET' && config.url === '/wardrobe') {
      const category = config.params?.category;
      const matching = category ? wardrobeItems.filter((item) => item.category === category) : wardrobeItems;
      return wardrobeHandler ? wardrobeHandler(matching) : Promise.resolve(matching);
    }
    if (config.method === 'GET' && config.url === '/wardrobe/categories') {
      return Promise.resolve({ categories: defaultCategories });
    }
    if (config.method === 'DELETE' && typeof config.url === 'string' && config.url.startsWith('/wardrobe/items/')) {
      return deleteHandler(config);
    }
    if (config.method === 'POST' && typeof config.url === 'string' && config.url.endsWith('/restore')) {
      return restoreHandler ? restoreHandler(config) : Promise.resolve(undefined);
    }
    return Promise.resolve(undefined);
  }) as any);

  mockOutfits(outfitResponse(outfit()));
});

afterEach(async () => {
  cleanup();
  resetOutfitLookAttemptsForTests();
  queryClients.splice(0).forEach((client) => client.clear());
  await waitFor(() => expect(isDocumentScrollLocked()).toBe(false));
  vi.clearAllMocks();
});

describe('WardrobePage image renditions', () => {
  it('paints the primary image thumb and scopes its cache key to the rendition', () => {
    renderPage({
      seed: [wardrobeItem({
        images: [{
          imageId: 'image-1',
          url: ITEM_URL,
          urls: { original: ITEM_URL, thumb: ITEM_THUMB_URL },
          view: null,
          isPrimary: true,
        }],
      })],
    });

    const image = screen.getByAltText('Outerwear');
    expect(image).toHaveAttribute('src', ITEM_THUMB_URL);
    expect(image).toHaveAttribute('data-cache-key', 'image-1-thumb');
  });

  it('falls back to the retained url under the original cache key when the thumb is absent', () => {
    renderPage({ seed: [wardrobeItem()] });

    const image = screen.getByAltText('Outerwear');
    expect(image).toHaveAttribute('src', ITEM_URL);
    expect(image).toHaveAttribute('data-cache-key', 'image-1');
  });
});

const OUTFIT_POLL_MS = 10_000;

function openOutfitEditor(name = 'Rainy Day') {
  fireEvent.click(screen.getByRole('button', { name: `Edit ${name}` }));
  if (!outfitModal.props) throw new Error('The Edit Outfit dialog did not open');
  return outfitModal.props;
}

function requestLookFromEditor() {
  const props = outfitModal.props;
  if (!props?.onRequestLook || !props.outfit) throw new Error('The editor has no Look hand-off');
  act(() => props.onRequestLook?.(props.outfit!));
  return screen.getByRole('dialog', { name: 'Generate a look?' });
}

describe('WardrobePage saved outfit look cards', () => {
  it('renders the completed look thumb with its generation-scoped cache key and no card action', () => {
    mockOutfits(outfitResponse(outfit({
      latestGeneration: { id: 'gen-1', status: 'Complete', errorCode: null, createdAt: '2026-06-01T00:00:00.000Z' },
      look: {
        generationId: 'gen-1',
        url: LOOK_URL,
        urls: { original: LOOK_URL, thumb: LOOK_THUMB_URL },
        createdAt: '2026-06-01T00:00:00.000Z',
      },
    })));

    renderOutfitsPage({ seed: [] });

    const image = screen.getByTestId('outfit-thumbnail-outfit-1');
    expect(image).toHaveAttribute('src', LOOK_THUMB_URL);
    expect(image).toHaveAttribute('data-cache-key', 'outfit-look-gen-1-thumb');
    expect(screen.queryByTestId('outfit-look-badge-pending')).toBeNull();
    // The card's only interactive element is its existing opener.
    const article = image.closest('article')!;
    const buttons = within(article).getAllByRole('button');
    expect(buttons).toHaveLength(1);
    expect(buttons[0]).toHaveAccessibleName('Edit Rainy Day');
    expect(within(article).queryByRole('button', { name: /New look|Generate look|Retry/ })).toBeNull();
  });

  it('renders an unnamed outfit as Untitled Outfit and a Service-derived name verbatim', () => {
    mockOutfits({
      outfits: [
        outfit({ id: 'outfit-unnamed', name: null, wearableItems: [] }),
        outfit({
          id: 'outfit-derived',
          name: 'T-Shirt, Jeans',
          wearableItems: [
            { id: 'item-1', name: 'T-Shirt', category: 'Top', images: [] },
            { id: 'item-2', name: 'Jeans', category: 'Bottom', images: [] },
          ],
        }),
      ],
    });

    renderOutfitsPage({ seed: [] });

    expect(screen.getByRole('heading', { name: 'Untitled Outfit' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Edit outfit' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'T-Shirt, Jeans' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Edit T-Shirt, Jeans' })).toBeInTheDocument();
  });

  /**
   * A set saved from the Fitting Room's `Save outfit` path comes back with
   * `latestGeneration` and `look` both null. That is the never-generated state:
   * the bundled placeholder, never the image-unavailable state and never an image
   * request. The look action now lives only inside Edit Outfit.
   */
  it('never derives the image from wearable items: no generation shows the placeholder', () => {
    renderOutfitsPage({ seed: [] });

    expect(screen.queryByTestId('outfit-thumbnail-outfit-1')).toBeNull();
    expect(screen.getByTestId('outfit-cover-placeholder')).toBeInTheDocument();
    expect(screen.getByText('No look yet')).toBeInTheDocument();
    expect(screen.queryByText('Image unavailable')).toBeNull();
    expect(document.querySelector(`img[src="${ITEM_URL}"]`)).toBeNull();
    expect(screen.queryByRole('button', { name: /New look|Generate look|Retry/ })).toBeNull();
    expect(screen.getByText('1 items')).toBeInTheDocument();
    expect(screen.queryByTestId('outfit-cover-skeleton-outfit-1')).toBeNull();
    expect(screen.queryByRole('img')).toBeNull();
    expect(screen.queryByTestId('outfit-status-row-outfit-1')).toBeNull();
  });

  it('shows Pending as a skeleton with the badge and Generating copy in the passive footer row', () => {
    mockOutfits(outfitResponse(outfit({
      latestGeneration: { id: 'gen-2', status: 'Pending', errorCode: null, createdAt: '2026-06-02T00:00:00.000Z' },
    })));

    renderOutfitsPage({ seed: [] });

    const badge = screen.getByTestId('outfit-look-badge-pending');
    expect(badge).toHaveTextContent('Pending');
    const skeleton = screen.getByTestId('outfit-cover-skeleton-outfit-1');
    expect(skeleton).toHaveAttribute('aria-busy', 'true');
    expect(skeleton).toHaveClass('animate-pulse');
    expect(screen.getByText('Generating…')).toBeInTheDocument();
    expect(screen.queryByText('Generating look...')).toBeNull();
    expect(screen.queryByText('No look yet')).toBeNull();
    expect(screen.queryByRole('button', { name: /Generate look for|New look for|Retry for/ })).toBeNull();

    const article = skeleton.closest('article')!;
    const row = screen.getByTestId('outfit-status-row-outfit-1');
    const title = screen.getByTestId('outfit-title-outfit-1');
    const opener = within(article).getByRole('button', { name: 'Edit Rainy Day' });
    // One non-actionable row, after the title, outside the opener.
    expect(row).toContainElement(badge);
    expect(row).toContainElement(screen.getByText('Generating…'));
    expect(within(row).queryAllByRole('button')).toHaveLength(0);
    expect(opener.contains(row)).toBe(false);
    expect(title.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // The title line holds only the bounded name: no badge or active copy.
    expect(title).toHaveTextContent('Rainy Day');
    expect(title.querySelector('[data-testid^="outfit-look-badge"]')).toBeNull();
    expect(title).not.toHaveTextContent('Generating…');
    expect(within(article).getAllByRole('button')).toHaveLength(1);
  });

  it('shows Processing as a skeleton with the badge and Generating copy in the passive footer row', () => {
    mockOutfits(outfitResponse(outfit({
      latestGeneration: { id: 'gen-2', status: 'Processing', errorCode: null, createdAt: '2026-06-02T00:00:00.000Z' },
    })));

    renderOutfitsPage({ seed: [] });

    const badge = screen.getByTestId('outfit-look-badge-processing');
    expect(badge).toHaveTextContent('Processing');
    expect(screen.getByTestId('outfit-cover-skeleton-outfit-1')).toHaveAttribute('aria-busy', 'true');
    const row = screen.getByTestId('outfit-status-row-outfit-1');
    expect(row).toContainElement(badge);
    expect(row).toContainElement(screen.getByText('Generating…'));
    expect(within(row).queryAllByRole('button')).toHaveLength(0);
    expect(screen.queryByRole('button', { name: /Generate look for/ })).toBeNull();
  });

  it('shows Last try-on failed and the Failed badge in the bottom status row with no card action', () => {
    mockOutfits(outfitResponse(outfit({
      latestGeneration: { id: 'gen-2', status: 'Failed', errorCode: 'base_photo_unavailable', createdAt: '2026-06-02T00:00:00.000Z' },
    })));

    renderOutfitsPage({ seed: [] });

    expect(screen.getByText('Last try-on failed')).toBeInTheDocument();
    expect(screen.queryByText('No look yet')).toBeNull();
    expect(screen.queryByTestId('outfit-cover-skeleton-outfit-1')).toBeNull();
    const article = screen.getByText('Last try-on failed').closest('article')!;
    const row = screen.getByTestId('outfit-status-row-outfit-1');
    const title = screen.getByTestId('outfit-title-outfit-1');
    const opener = within(article).getByRole('button', { name: 'Edit Rainy Day' });
    expect(row).toContainElement(screen.getByTestId('outfit-look-badge-failed'));
    expect(row).toHaveTextContent('Failed');
    expect(row).not.toHaveTextContent('Generating…');
    expect(opener.contains(row)).toBe(false);
    expect(title.compareDocumentPosition(row) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(title).not.toHaveTextContent('Failed');
    expect(within(article).getAllByRole('button')).toHaveLength(1);
  });

  it('shows Image unavailable for an unsigned completed look with no card action', () => {
    mockOutfits(outfitResponse(outfit({
      latestGeneration: { id: 'gen-1', status: 'Complete', errorCode: null, createdAt: '2026-06-01T00:00:00.000Z' },
      look: { generationId: 'gen-1', url: null, createdAt: '2026-06-01T00:00:00.000Z' },
    })));

    renderOutfitsPage({ seed: [] });

    expect(screen.getByText('Image unavailable')).toBeInTheDocument();
    expect(screen.queryByText('No look yet')).toBeNull();
    expect(screen.queryByTestId('outfit-thumbnail-outfit-1')).toBeNull();
    expect(screen.queryByTestId('outfit-status-row-outfit-1')).toBeNull();
    expect(screen.queryByRole('button', { name: /New look|Generate look|Retry/ })).toBeNull();
  });

  it('paints the running skeleton instead of Image unavailable while a generation is active', () => {
    mockOutfits(outfitResponse(outfit({
      latestGeneration: { id: 'gen-2', status: 'Processing', errorCode: null, createdAt: '2026-06-02T00:00:00.000Z' },
      look: { generationId: 'gen-1', url: null, createdAt: '2026-06-01T00:00:00.000Z' },
    })));

    renderOutfitsPage({ seed: [] });

    expect(screen.getByTestId('outfit-cover-skeleton-outfit-1')).toHaveAttribute('aria-busy', 'true');
    expect(screen.queryByText('Image unavailable')).toBeNull();
    expect(screen.queryByText('No look yet')).toBeNull();
    expect(screen.queryByRole('button', { name: /New look|Generate look|Retry/ })).toBeNull();
  });

  it('shows Failed with the older completed look and no card action', () => {
    mockOutfits(outfitResponse(outfit({
      latestGeneration: { id: 'gen-2', status: 'Failed', errorCode: 'base_photo_unavailable', createdAt: '2026-06-02T00:00:00.000Z' },
      look: { generationId: 'gen-1', url: LOOK_URL, createdAt: '2026-06-01T00:00:00.000Z' },
    })));

    renderOutfitsPage({ seed: [] });

    expect(screen.getByTestId('outfit-look-badge-failed')).toHaveTextContent('Failed');
    expect(screen.getByTestId('outfit-thumbnail-outfit-1')).toHaveAttribute('src', LOOK_URL);
    expect(screen.getByTestId('outfit-thumbnail-outfit-1')).toHaveAttribute('data-cache-key', 'outfit-look-gen-1');
    expect(screen.queryByRole('button', { name: /New look|Generate look|Retry/ })).toBeNull();
    expect(screen.getByTestId('outfit-status-row-outfit-1')).toContainElement(screen.getByTestId('outfit-look-badge-failed'));
  });

  it('renders no invented badge or status row for Complete, null, unknown or malformed status', () => {
    const fixtures = [
      outfit({
        id: 'outfit-complete',
        name: 'Done',
        latestGeneration: { id: 'gen-1', status: 'Complete', errorCode: null, createdAt: 'x' },
        look: null,
      }),
      outfit({ id: 'outfit-null', name: 'Empty', latestGeneration: null, look: null }),
      outfit({
        id: 'outfit-unknown',
        name: 'Mystery',
        latestGeneration: { id: 'gen-1', status: 'Mystery', errorCode: null, createdAt: 'x' },
        look: null,
      }),
      outfit({
        id: 'outfit-malformed',
        name: 'Malformed',
        latestGeneration: { status: 'Failed' },
        look: null,
      }),
      outfit({ id: 'outfit-missing', name: 'Missing', latestGeneration: undefined, look: null }),
    ];
    mockOutfits({ outfits: fixtures });
    renderOutfitsPage({ seed: [] });

    for (const fixture of fixtures) {
      expect(screen.queryByTestId(`outfit-status-row-${fixture.id}`)).toBeNull();
      expect(screen.queryByTestId(`outfit-look-badge-${fixture.name.toLowerCase()}`)).toBeNull();
    }
    expect(screen.queryAllByTestId(/outfit-look-badge/)).toHaveLength(0);
    expect(screen.queryAllByText('Generating…')).toHaveLength(0);
  });

  it('renders no look-generation control on any card in every state, including malformed and inconsistent rows', () => {
    const fixtures = [
      outfit({ id: 'outfit-1', name: 'Never' }),
      outfit({
        id: 'outfit-2',
        name: 'Signed',
        latestGeneration: { id: 'gen-1', status: 'Complete', errorCode: null, createdAt: 'x' },
        look: { generationId: 'gen-1', url: LOOK_URL, createdAt: 'x' },
      }),
      outfit({
        id: 'outfit-3',
        name: 'Unsigned',
        latestGeneration: { id: 'gen-1', status: 'Complete', errorCode: null, createdAt: 'x' },
        look: { generationId: 'gen-1', url: null, createdAt: 'x' },
      }),
      outfit({
        id: 'outfit-4',
        name: 'Failed',
        latestGeneration: { id: 'gen-2', status: 'Failed', errorCode: null, createdAt: 'x' },
        look: null,
      }),
      outfit({
        id: 'outfit-5',
        name: 'Failed older',
        latestGeneration: { id: 'gen-2', status: 'Failed', errorCode: null, createdAt: 'x' },
        look: { generationId: 'gen-1', url: LOOK_URL, createdAt: 'x' },
      }),
      outfit({
        id: 'outfit-6',
        name: 'Pending',
        latestGeneration: { id: 'gen-2', status: 'Pending', errorCode: null, createdAt: 'x' },
        look: null,
      }),
      outfit({
        id: 'outfit-7',
        name: 'Processing',
        latestGeneration: { id: 'gen-2', status: 'Processing', errorCode: null, createdAt: 'x' },
        look: null,
      }),
      outfit({
        id: 'outfit-8',
        name: 'Unknown',
        latestGeneration: { id: 'gen-2', status: 'Unrecognized', errorCode: null, createdAt: 'x' },
        look: null,
      }),
      outfit({
        id: 'outfit-9',
        name: 'Malformed',
        latestGeneration: undefined,
        look: null,
      }),
      outfit({
        id: 'outfit-10',
        name: 'Inconsistent',
        latestGeneration: { id: 'gen-2', status: 'Complete', errorCode: null, createdAt: 'x' },
        look: null,
      }),
    ];
    mockOutfits({ outfits: fixtures });
    renderOutfitsPage({ seed: [] });

    const articles = screen.getAllByRole('article');
    expect(articles).toHaveLength(fixtures.length);
    for (const article of articles) {
      const buttons = within(article).getAllByRole('button');
      expect(buttons).toHaveLength(1);
      expect(buttons[0]).toHaveAccessibleName(/^Edit /);
      expect(article.querySelectorAll('button[hidden], button[disabled], [role="menuitem"]')).toHaveLength(0);
      expect(within(article).queryByRole('button', { name: /Generate look|New look|Retry/ })).toBeNull();
      expect(within(article).queryByRole('menu')).toBeNull();
    }
  });

  it('renders no look action on locally submitting and accepted cards', async () => {
    let resolveLook!: (value: { generation_id: string; outfit_id: string }) => void;
    generateLook.mockReturnValueOnce(new Promise((resolve) => { resolveLook = resolve; }));
    renderOutfitsPage({ seed: [] });

    openOutfitEditor();
    requestLookFromEditor();
    fireEvent.click(screen.getByRole('button', { name: 'Generate look (1 credit)' }));
    await waitFor(() => expect(generateLook).toHaveBeenCalledTimes(1));
    // Submitting: the editor is closed and only the confirmation owns the screen.
    expect(screen.queryByTestId('outfit-modal-stand-in')).toBeNull();
    // The open modal hides the background from the accessibility tree, so read
    // the article from the DOM for the whole-card absence check.
    const backgroundArticle = document.querySelector('article')!;
    expect(backgroundArticle.querySelectorAll('button, [role="button"], [role="menuitem"]')).toHaveLength(1);
    expect(backgroundArticle.querySelector('[role="button"], button')?.getAttribute('aria-label')).toBe('Edit Rainy Day');

    await act(async () => {
      resolveLook({ generation_id: 'gen-2', outfit_id: 'outfit-1' });
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    // Accepted: the passive status row carries the active state, never a control.
    const article = screen.getByRole('article');
    expect(within(article).getAllByRole('button')).toHaveLength(1);
    expect(screen.getByTestId('outfit-status-row-outfit-1')).toHaveTextContent('Generating…');
    expect(within(screen.getByTestId('outfit-status-row-outfit-1')).queryAllByRole('button')).toHaveLength(0);

  });

  it('renders no look action on a locally unresolved card after the ambiguous outcome is dismissed', async () => {
    generateLook.mockRejectedValueOnce(new Error('Network Error'));
    renderOutfitsPage({ seed: [] });
    openOutfitEditor();
    requestLookFromEditor();
    fireEvent.click(screen.getByRole('button', { name: 'Generate look (1 credit)' }));
    await waitFor(() => expect(generateLook).toHaveBeenCalledTimes(1));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Generate a look?' })).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Generate a look?' })).toBeNull());
    expect(outfitModal.props?.lookState).toBe('unresolved');
    // The reopened editor also hides the background from the accessibility tree.
    const article = document.querySelector('article')!;
    expect(article.querySelectorAll('button, [role="button"], [role="menuitem"]')).toHaveLength(1);
    expect(article.querySelector('[role="button"], button')?.getAttribute('aria-label')).toBe('Edit Rainy Day');
  });

  it('starts nothing on card open; the Look hand-off closes the editor and opens the standalone confirmation', () => {
    renderOutfitsPage({ seed: [] });
    expect(generateLook).not.toHaveBeenCalled();

    const props = openOutfitEditor();
    expect(generateLook).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog', { name: 'Generate a look?' })).toBeNull();
    expect(props.onRequestLook).toBeTypeOf('function');

    const dialog = requestLookFromEditor();
    expect(screen.queryByTestId('outfit-modal-stand-in')).toBeNull();
    expect(outfitModal.props?.isOpen).toBe(false);
    expect(dialog).toHaveTextContent('This uses 1 of your daily credits.');
    expect(within(dialog).getByTestId('generate-look-outfit')).toHaveTextContent('Generate a new look for Rainy Day?');
    expect(generateLook).not.toHaveBeenCalled();
  });

  it.each(['Cancel', 'Escape', 'overlay', 'Close'] as const)(
    'dismissing an idle confirmation via %s sends nothing and reopens the editor with the same selection',
    async (method) => {
      renderOutfitsPage({ seed: [] });
      openOutfitEditor();
      const dialog = requestLookFromEditor();
      if (method === 'Cancel') {
        fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
      } else if (method === 'Escape') {
        fireEvent.keyDown(within(dialog).getByRole('button', { name: 'Cancel' }), { key: 'Escape' });
      } else if (method === 'Close') {
        fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
      } else {
        clickDialogOverlay();
      }

      await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Generate a look?' })).toBeNull());
      expect(screen.getByTestId('outfit-modal-stand-in')).toBeInTheDocument();
      expect(outfitModal.props?.isOpen).toBe(true);
      expect(outfitModal.props?.outfit).toMatchObject({ id: 'outfit-1', name: 'Rainy Day' });
      expect(outfitModal.props?.returnFocusToken).toBeGreaterThan(0);
      expect(outfitModal.props?.lookStatusUnavailable).toBe(false);
      expect(generateLook).not.toHaveBeenCalled();
    },
  );

  it('confirms once with Mode A body and an idempotency key, installing the accepted latch and returning focus to the card', async () => {
    const { queryClient } = renderOutfitsPage({ seed: [] });
    const invalidate = vi.spyOn(queryClient, 'invalidateQueries').mockReturnValue(new Promise(() => {}));

    openOutfitEditor();
    requestLookFromEditor();
    fireEvent.click(screen.getByRole('button', { name: 'Generate look (1 credit)' }));

    await waitFor(() => expect(generateLook).toHaveBeenCalledTimes(1));
    const [body, options] = generateLook.mock.calls[0] as [Record<string, unknown>, { headers: Record<string, string> }];
    expect(body).toEqual({ outfit_id: 'outfit-1' });
    expect(Object.keys(body)).toEqual(['outfit_id']);
    expect(body).not.toHaveProperty('base_photo_id');
    expect(options.headers['Idempotency-Key']).toMatch(/[0-9a-f-]{36}/);

    // The 202 closes the confirmation immediately, even while invalidations hang.
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['/outfits'] });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['/users/me'] });
    const opener = screen.getByRole('button', { name: 'Edit Rainy Day' });
    await waitFor(() => expect(opener).toHaveFocus());

    // Reopening the same card reads the accepted latch, so the look action is withheld.
    fireEvent.click(opener);
    expect(outfitModal.props?.lookState).toBe('accepted');
  });

  it('does not dispatch a fresh confirmation when the live row no longer offers a look action', async () => {
    const { rerender, queryClient } = renderOutfitsPage({ seed: [] });
    openOutfitEditor();
    requestLookFromEditor();

    mockOutfits(outfitResponse(outfit({
      latestGeneration: { id: 'gen-processing', status: 'Processing', errorCode: null, createdAt: 'x' },
      look: null,
    })));
    rerender(<QueryClientProvider client={queryClient}><WardrobePage /></QueryClientProvider>);
    await flush();
    fireEvent.click(screen.getByRole('button', { name: 'Generate look (1 credit)' }));
    await flush();

    expect(generateLook).not.toHaveBeenCalled();
    expect(within(screen.getByRole('dialog', { name: 'Generate a look?' })).getByRole('alert'))
      .toHaveTextContent('This outfit changed');
  });

  it('cannot dispatch a second generation while the first confirm is in flight', async () => {
    let resolveLook!: (value: { generation_id: string; outfit_id: string }) => void;
    generateLook.mockReturnValueOnce(new Promise((resolve) => { resolveLook = resolve; }));
    renderOutfitsPage({ seed: [] });

    openOutfitEditor();
    requestLookFromEditor();
    const confirm = screen.getByRole('button', { name: 'Generate look (1 credit)' });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    await waitFor(() => expect(generateLook).toHaveBeenCalledTimes(1));
    const dialog = screen.getByRole('dialog', { name: 'Generate a look?' });
    expect(within(dialog).getByRole('button', { name: 'Starting...' })).toBeDisabled();
    checkPendingDialog(dialog);
    expect(generateLook).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveLook({ generation_id: 'gen-2', outfit_id: 'outfit-1' });
    });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(generateLook).toHaveBeenCalledTimes(1);
  });

  it('surfaces a definitive refusal in the open confirmation and a later deliberate retry uses a fresh key', async () => {
    generateLook.mockRejectedValueOnce({
      response: {
        status: 429,
        data: { error: 'daily_credits_exhausted', message: 'Daily AI credits exhausted. Resets tomorrow.' },
      },
    });
    renderOutfitsPage({ seed: [] });

    openOutfitEditor();
    requestLookFromEditor();
    fireEvent.click(screen.getByRole('button', { name: 'Generate look (1 credit)' }));
    await waitFor(() => expect(generateLook).toHaveBeenCalledTimes(1));
    const dialog = screen.getByRole('dialog', { name: 'Generate a look?' });
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Daily AI credits exhausted. Resets tomorrow.');
    expect(dialog).toBeInTheDocument();

    generateLook.mockResolvedValueOnce({ generation_id: 'gen-2', outfit_id: 'outfit-1' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Generate look (1 credit)' }));
    await waitFor(() => expect(generateLook).toHaveBeenCalledTimes(2));
    const firstKey = (generateLook.mock.calls[0][1] as { headers: Record<string, string> }).headers['Idempotency-Key'];
    const secondKey = (generateLook.mock.calls[1][1] as { headers: Record<string, string> }).headers['Idempotency-Key'];
    expect(secondKey).not.toBe(firstKey);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('keeps the original key and body for a manual retry of the same unresolved confirmation', async () => {
    generateLook.mockRejectedValueOnce(new Error('Network Error'));
    renderOutfitsPage({ seed: [] });

    openOutfitEditor();
    requestLookFromEditor();
    fireEvent.click(screen.getByRole('button', { name: 'Generate look (1 credit)' }));
    await waitFor(() => expect(generateLook).toHaveBeenCalledTimes(1));
    const firstCall = generateLook.mock.calls[0];
    const firstKey = (firstCall[1] as { headers: Record<string, string> }).headers['Idempotency-Key'];
    const dialog = screen.getByRole('dialog', { name: 'Generate a look?' });
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Network Error');
    // The confirmation stays open after an ambiguous transport outcome.
    expect(dialog).toBeInTheDocument();

    generateLook.mockResolvedValueOnce({ generation_id: 'gen-2', outfit_id: 'outfit-1' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Generate look (1 credit)' }));
    await waitFor(() => expect(generateLook).toHaveBeenCalledTimes(2));
    const secondCall = generateLook.mock.calls[1];
    expect(secondCall[0]).toEqual(firstCall[0]);
    expect(secondCall[0]).toBe(firstCall[0]);
    expect((secondCall[1] as { headers: Record<string, string> }).headers['Idempotency-Key']).toBe(firstKey);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('keeps an unresolved attempt across dismissal, offers recovery, and reopens the same-key confirmation', async () => {
    generateLook.mockRejectedValueOnce(new Error('Network Error'));
    renderOutfitsPage({ seed: [] });

    openOutfitEditor();
    requestLookFromEditor();
    fireEvent.click(screen.getByRole('button', { name: 'Generate look (1 credit)' }));
    await waitFor(() => expect(generateLook).toHaveBeenCalledTimes(1));
    const firstKey = (generateLook.mock.calls[0][1] as { headers: Record<string, string> }).headers['Idempotency-Key'];
    const firstBody = generateLook.mock.calls[0][0];

    fireEvent.click(within(screen.getByRole('dialog', { name: 'Generate a look?' })).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Generate a look?' })).toBeNull());
    expect(outfitModal.props?.lookState).toBe('unresolved');
    expect(generateLook).toHaveBeenCalledTimes(1);

    // Reopening the confirmation for that same attempt is the recovery path.
    act(() => outfitModal.props?.onRecoverLook?.('outfit-1'));
    const recovered = screen.getByRole('dialog', { name: 'Generate a look?' });
    expect(within(recovered).getByTestId('generate-look-recovery')).toBeInTheDocument();
    expect(within(recovered).getByRole('alert')).toHaveTextContent('Network Error');
    expect(generateLook).toHaveBeenCalledTimes(1);

    generateLook.mockResolvedValueOnce({ generation_id: 'gen-2', outfit_id: 'outfit-1' });
    fireEvent.click(within(recovered).getByRole('button', { name: 'Generate look (1 credit)' }));
    await waitFor(() => expect(generateLook).toHaveBeenCalledTimes(2));
    expect(generateLook.mock.calls[1][0]).toEqual(firstBody);
    expect((generateLook.mock.calls[1][1] as { headers: Record<string, string> }).headers['Idempotency-Key']).toBe(firstKey);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('keeps polling outfits and credits while an unresolved attempt exists even with a stale non-active row', async () => {
    generateLook.mockRejectedValueOnce(new Error('Network Error'));
    renderOutfitsPage({ seed: [] });

    openOutfitEditor();
    requestLookFromEditor();
    fireEvent.click(screen.getByRole('button', { name: 'Generate look (1 credit)' }));
    await waitFor(() => expect(generateLook).toHaveBeenCalledTimes(1));

    const outfitOptions = vi.mocked(useGetOutfits).mock.calls.at(-1)?.[0] as {
      query: { refetchInterval: (query: { state: { data: unknown } }) => number | false };
    };
    expect(outfitOptions.query.refetchInterval({
      state: { data: { outfits: [outfit()] } },
    })).toBe(OUTFIT_POLL_MS);
    const userOptions = vi.mocked(useGetUsersMe).mock.calls.at(-1)?.[0] as {
      query: { enabled: boolean; refetchInterval: number | false };
    };
    expect(userOptions.query.enabled).toBe(true);
    expect(userOptions.query.refetchInterval).toBe(OUTFIT_POLL_MS);
  });

  it('keeps an accepted latch and polling across a stale or failed read, then clears on the authoritative generation', async () => {
    const staleComplete = outfit({
      latestGeneration: { id: 'gen-1', status: 'Complete', errorCode: null, createdAt: 'x' },
      look: { generationId: 'gen-1', url: LOOK_URL, createdAt: 'x' },
    });
    mockOutfits(outfitResponse(staleComplete));
    const { rerender, queryClient } = renderOutfitsPage({ seed: [] });
    openOutfitEditor();
    requestLookFromEditor();
    fireEvent.click(screen.getByRole('button', { name: 'Generate look (1 credit)' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    // A stale cached-like read (old Complete generation) must not clear the latch.
    mockOutfits(outfitResponse(staleComplete));
    rerender(<QueryClientProvider client={queryClient}><WardrobePage /></QueryClientProvider>);
    await flush();
    const staleOptions = vi.mocked(useGetOutfits).mock.calls.at(-1)?.[0] as {
      query: { refetchInterval: (query: { state: { data: unknown } }) => number | false };
    };
    expect(staleOptions.query.refetchInterval({
      state: { data: { outfits: [staleComplete] } },
    })).toBe(OUTFIT_POLL_MS);
    expect(vi.mocked(useGetUsersMe).mock.calls.at(-1)?.[0]).toMatchObject({
      query: { enabled: true, refetchInterval: OUTFIT_POLL_MS },
    });

    // A failed refresh leaves the accepted latch and polling in place too.
    mockOutfits(outfitResponse(staleComplete), { isError: true });
    rerender(<QueryClientProvider client={queryClient}><WardrobePage /></QueryClientProvider>);
    await waitFor(() => expect(outfitModal.props?.lookStatusUnavailable).toBe(true));
    expect(outfitModal.props?.lookState).toBe('accepted');
    expect(vi.mocked(useGetOutfits).mock.calls.at(-1)?.[0]).toMatchObject({
      query: { refetchInterval: expect.any(Function) },
    });

    // An authoritative read reflecting the accepted generation in a recognized
    // state clears the latch.
    mockOutfits(outfitResponse(outfit({
      latestGeneration: { id: 'gen-2', status: 'Complete', errorCode: null, createdAt: 'x' },
      look: { generationId: 'gen-2', url: LOOK_URL, createdAt: 'x' },
    })));
    rerender(<QueryClientProvider client={queryClient}><WardrobePage /></QueryClientProvider>);
    await waitFor(() => expect(outfitModal.props?.lookState).toBe('idle'));
  });

  it('clears an accepted latch when a newer authoritative latest generation supersedes it', async () => {
    const { rerender, queryClient } = renderOutfitsPage({ seed: [] });
    openOutfitEditor();
    requestLookFromEditor();
    fireEvent.click(screen.getByRole('button', { name: 'Generate look (1 credit)' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    mockOutfits(outfitResponse(outfit({
      latestGeneration: { id: 'gen-newer', status: 'Pending', errorCode: null, createdAt: 'x' },
      look: null,
    })));
    rerender(<QueryClientProvider client={queryClient}><WardrobePage /></QueryClientProvider>);
    await waitFor(() => expect(outfitModal.props?.lookState).toBe('idle'));
  });

  it('treats a later authoritative terminal Failed as a new confirmation with a new key', async () => {
    generateLook.mockRejectedValueOnce(new Error('Network Error'));
    const { rerender, queryClient } = renderOutfitsPage({ seed: [] });
    openOutfitEditor();
    requestLookFromEditor();
    fireEvent.click(screen.getByRole('button', { name: 'Generate look (1 credit)' }));
    await waitFor(() => expect(generateLook).toHaveBeenCalledTimes(1));
    const firstKey = (generateLook.mock.calls[0][1] as { headers: Record<string, string> }).headers['Idempotency-Key'];
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Generate a look?' })).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(outfitModal.props?.lookState).toBe('unresolved'));

    mockOutfits(outfitResponse(outfit({
      latestGeneration: { id: 'gen-failed', status: 'Failed', errorCode: 'base_photo_unavailable', createdAt: 'x' },
      look: null,
    })));
    rerender(<QueryClientProvider client={queryClient}><WardrobePage /></QueryClientProvider>);
    await waitFor(() => expect(outfitModal.props?.lookState).toBe('idle'));

    // The ordinary Retry is now a new explicit confirmation with a fresh key.
    generateLook.mockResolvedValueOnce({ generation_id: 'gen-2', outfit_id: 'outfit-1' });
    act(() => outfitModal.props?.onRequestLook?.(outfitModal.props.outfit!));
    const dialog = screen.getByRole('dialog', { name: 'Generate a look?' });
    expect(within(dialog).queryByTestId('generate-look-recovery')).toBeNull();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Generate look (1 credit)' }));
    await waitFor(() => expect(generateLook).toHaveBeenCalledTimes(2));
    const secondKey = (generateLook.mock.calls[1][1] as { headers: Record<string, string> }).headers['Idempotency-Key'];
    expect(secondKey).not.toBe(firstKey);
  });
});
describe('WardrobePage outfit creation entry', () => {
  it('offers no create entry on a page that already has outfits', () => {
    renderOutfitsPage({ seed: [] });

    expect(screen.queryByRole('button', { name: /Create Outfit/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /\+ Create Outfit/ })).toBeNull();
    // The empty state is not rendered either, because the list is not empty.
    expect(screen.queryByText('No outfits yet')).toBeNull();
  });

  it('offers no create entry in the empty state and points at the Fitting Room instead', () => {
    mockOutfits({ outfits: [] });
    renderOutfitsPage({ seed: [] });

    expect(screen.getByText('No outfits yet')).toBeInTheDocument();
    expect(screen.getByText(/Outfits are composed in the Fitting Room/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Create Outfit/ })).toBeNull();
  });

  it('renders only the edit opener as a card action; no look action lives on the card', () => {
    mockOutfits(outfitResponse(outfit({
      wearableItems: [
        { id: 'item-1', name: 'Coat', category: 'Outerwear', images: [], archivedAt: '2026-03-01T09:00:00.000Z' },
      ],
    })));
    renderOutfitsPage({ seed: [] });

    const opener = screen.getByRole('button', { name: 'Edit Rainy Day' });
    expect(opener).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Generate look|New look|Retry/ })).toBeNull();
    expect(within(opener.closest('article')!).getAllByRole('button')).toEqual([opener]);
    // The member badge lives in the edit dialog, over the frozen member list.
    expect(screen.queryByTestId('outfit-member-archived')).toBeNull();
  });
});

describe('WardrobePage outfit cleanup notice', () => {
  /** Opens the mocked outfit dialog, which is what records the page's props. */
  async function openOutfitDialog() {
    fireEvent.click(screen.getByRole('button', { name: 'Edit Rainy Day' }));
    await waitFor(() => expect(outfitModal.props).not.toBeNull());
    return outfitModal.props!;
  }

  /**
   * Issue 334 — a completed outfit delete no longer produces a "still cleaning up"
   * notice, because the route deletes no object: only the outfit row goes, and its
   * looks stay in the history. What the page owes after that delete is one refresh
   * of the outfits list so the card leaves.
   */
  it('refreshes the outfits list when the dialog reports a completed delete', async () => {
    renderOutfitsPage({ seed: [] });
    const dialog = await openOutfitDialog();

    await act(async () => {
      await dialog.onSuccess?.();
    });

    // The page re-reads the outfits; the list read it triggers is the observable
    // effect, and no cleanup notice is painted.
    await waitFor(() => expect(outfitsRefetch).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull());
  });

  /**
   * Issue 366, B1 - a re-read that fails proves nothing. `refetch()` resolves
   * with `isError` set rather than rejecting, so the fence must only come down
   * when the read was answered: a failed one leaves the keys fenced, a late
   * download cannot revive them, and no counter is invented.
   */
  it('keeps a fenced delete fenced when the outfits re-read fails', async () => {
    const fencedKey = 'vto-base-image-fenced';
    await seedCachedImage(fencedKey);
    await fenceUnknownDelete([fencedKey]);
    expect(await cacheStore.read(fencedKey)).toBeNull();

    outfitsRefetchFails = true;
    renderOutfitsPage({ seed: [] });
    const dialog = await openOutfitDialog();
    await act(async () => {
      dialog.onSuccess?.();
    });
    await waitFor(() => expect(outfitsRefetch).toHaveBeenCalled());
    await flush();

    // The read was refused, so the key is still refused: a download is not even
    // attempted, and nothing is stored.
    const revived = await resolveWithStubbedFetch('https://s3.example/revived.webp', fencedKey);
    expect(revived.reason).toBe('forgotten');
    expect(await cacheStore.read(fencedKey)).toBeNull();
  });

  it('reconciles a fenced delete when the outfits re-read succeeds', async () => {
    const fencedKey = 'vto-base-image-reconciled';
    await seedCachedImage(fencedKey);
    await fenceUnknownDelete([fencedKey]);

    renderOutfitsPage({ seed: [] });
    const dialog = await openOutfitDialog();
    await act(async () => {
      dialog.onSuccess?.();
    });
    await waitFor(() => expect(outfitsRefetch).toHaveBeenCalled());
    await flush();

    // A read the Service answered is the proof the fence waited for.
    const revived = await resolveWithStubbedFetch('https://s3.example/revived.webp', fencedKey);
    expect(revived.outcome).toBe('network');
    expect(await cacheStore.read(fencedKey)).not.toBeNull();
  });

  it('paints no "still cleaning up" notice, because nothing is deleted but the row', () => {
    renderOutfitsPage({ seed: [] });
    expect(screen.queryByText(/still being cleaned up/)).toBeNull();
  });});

describe('WardrobePage dialog scroll lock', () => {
  it('does not lock while the look dialog is mounted but closed', () => {
    renderOutfitsPage({ seed: [] });

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(isDocumentScrollLocked()).toBe(false);
  });

  it('locks from the look dialog open until Cancel and uses official buttons', async () => {
    renderOutfitsPage({ seed: [] });
    expect(isDocumentScrollLocked()).toBe(false);

    openOutfitEditor();
    const dialog = requestLookFromEditor();
    await waitFor(() => expect(isDocumentScrollLocked()).toBe(true));

    const cancel = within(dialog).getByRole('button', { name: 'Cancel' });
    const confirm = within(dialog).getByRole('button', { name: 'Generate look (1 credit)' });
    for (const button of [cancel, confirm]) {
      expect(button.tagName).toBe('BUTTON');
      expect(button.className).not.toContain('focus:ring-2');
    }

    fireEvent.click(cancel);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Generate a look?' })).toBeNull());
    // The editor reopened sequentially; closing it releases the one scroll lock.
    expect(screen.getByRole('dialog', { name: 'Edit Outfit' })).toBeInTheDocument();
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Close outfit' }));
    await waitFor(() => expect(isDocumentScrollLocked()).toBe(false));
  });

  it('keeps one modal and one scroll lock through the sequential editor-to-confirmation handoff', async () => {
    renderOutfitsPage({ seed: [] });

    openOutfitEditor();
    await waitFor(() => expect(isDocumentScrollLocked()).toBe(true));

    // Activating the Look action closes the editor and opens the standalone
    // confirmation in one sequential handoff; the two dialogs never stack.
    const lookDialog = requestLookFromEditor();
    await waitFor(() => expect(isDocumentScrollLocked()).toBe(true));

    expect(screen.queryByTestId('outfit-modal-stand-in')).toBeNull();
    expect(isDocumentScrollLocked()).toBe(true);
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(screen.getByRole('dialog', { name: 'Generate a look?' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Edit Outfit' })).toBeNull();

    fireEvent.click(within(lookDialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.getByRole('dialog', { name: 'Edit Outfit' })).toBeInTheDocument());
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(isDocumentScrollLocked()).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Close outfit' }));
    await waitFor(() => expect(isDocumentScrollLocked()).toBe(false));
  });
});

describe('WardrobePage item creation under a category filter', () => {
  it('clears an active category filter before refreshing, so the created item reaches the next list read', async () => {
    defaultCategories = ['Top', 'Bottom'];
    renderPage();

    const topFilter = await screen.findByRole('button', { name: 'Top' });
    fireEvent.click(topFilter);
    expect(topFilter).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: 'All' })).toHaveAttribute('aria-pressed', 'false');
    await waitFor(() => expect(wardrobeRequests().some((config) => config.params?.category === 'Top')).toBe(true));

    const props = openAddItemDialog();
    const topRequestIndex = wardrobeRequests().findIndex((config) => config.params?.category === 'Top');

    act(() => props.onItemsCreated?.());

    // The filter is cleared before the refresh, so the created 'pending' item is
    // not excluded by the category the page was showing.
    const allFilter = screen.getByRole('button', { name: 'All' });
    expect(allFilter).toHaveAttribute('aria-pressed', 'true');
    const topFilterAfterReset = screen.getByRole('button', { name: 'Top' });
    expect(topFilterAfterReset).toHaveAttribute('aria-pressed', 'false');
    await waitFor(() => {
      const later = wardrobeRequests().slice(topRequestIndex + 1);
      expect(later.some((config) => Object.keys(config.params ?? {}).length === 0)).toBe(true);
    });
  });
});

describe('WardrobePage aggregate status stream', () => {
  function fiftyProcessingItems(): GetWardrobe200Item[] {
    return Array.from({ length: 50 }, (_, index) => wardrobeItem({
      id: `item-${index}`,
      name: `Item ${index}`,
      taggingStatus: 'processing',
      taggingStateVersion: 1,
    }));
  }

  it('opens exactly one aggregate stream for fifty processing items and no per-item stream', async () => {
    wardrobeItems = fiftyProcessingItems();
    renderPage();

    await waitFor(() => expect(sseStreams.connections).toHaveLength(1));

    expect(sseStreams.connections[0].path).toBe('/wardrobe/status/stream');
    expect(sseStreams.connections[0].options.eventName).toBe('status');
    // A terminal frame must not close the aggregate stream by itself.
    expect(sseStreams.connections[0].options.isTerminal).toBeUndefined();
    expect(sseStreams.connections.filter((connection) => connection.path !== '/wardrobe/status/stream')).toEqual([]);
    expect(sseStreams.connections).toHaveLength(1);
  });

  it('does not reopen the stream when the list is refetched', async () => {
    wardrobeItems = fiftyProcessingItems();
    renderPage();
    await waitFor(() => expect(sseStreams.connections).toHaveLength(1));

    const requestsBefore = wardrobeRequests().length;
    const props = openAddItemDialog();
    act(() => props.onItemsCreated?.());

    await waitFor(() => expect(wardrobeRequests().length).toBe(requestsBefore + 1));
    expect(sseStreams.connections).toHaveLength(1);
  });

  it('applies fifty frames through the cache and never invalidates the wardrobe list', async () => {
    wardrobeItems = fiftyProcessingItems();
    const { queryClient } = renderPage();
    await waitFor(() => expect(sseStreams.connections).toHaveLength(1));

    const invalidate = vi.spyOn(queryClient, 'invalidateQueries');
    const connection = sseStreams.connections[0];

    await pushFrames(connection, Array.from({ length: 50 }, (_, index) => statusFrame({
      item_id: `item-${index}`,
      tagging_status: 'ready',
      state_version: 2,
      style_attributes: { color: 'Blue', material: 'Cotton' },
      weather_tags: ['Cold'],
    })));

    expect(invalidate.mock.calls.filter(([arg]) => String(arg?.queryKey?.[0] ?? '') === '/wardrobe')).toEqual([]);
    expect(screen.queryAllByText('Analyzing...')).toHaveLength(0);

    const cached = wardrobeCache() ?? [];
    expect(cached).toHaveLength(50);
    const updated = cached.find((item) => item.id === 'item-0')!;
    expect(updated).toMatchObject({
      taggingStatus: 'ready',
      taggingStateVersion: 2,
      styleAttributes: { color: 'Blue', material: 'Cotton' },
      weatherTags: ['Cold'],
      taggingErrorMessage: null,
      images: [{
        imageId: 'image-1',
        url: REFRESHED_URL,
        urls: { original: REFRESHED_URL },
        view: null,
        isPrimary: true,
      }],
    });
    // Only the frame-owned fields move; the last list read still owns the rest.
    expect(updated.category).toBe('Outerwear');
    expect(updated.name).toBe('Item 0');
    expect(updated.taggingErrorCode).toBeNull();

    // Every item is settled now, so the stream closes because nothing is in
    // flight, not because a frame was terminal.
    await waitFor(() => expect(connection.closed).toBe(true));
  });

  it('keeps the aggregate stream open after one terminal frame while another item is in flight', async () => {
    wardrobeItems = [
      wardrobeItem({ id: 'item-a', name: 'Still going', taggingStatus: 'processing' }),
      wardrobeItem({ id: 'item-b', name: 'Finishing', taggingStatus: 'processing' }),
    ];
    renderPage();
    await waitFor(() => expect(sseStreams.connections).toHaveLength(1));
    const connection = sseStreams.connections[0];

    act(() => connection.onEvent(statusFrame({ item_id: 'item-b', tagging_status: 'ready', state_version: 2 })));
    await flush();
    expect(connection.closed).toBe(false);
    expect(screen.getAllByText('Analyzing...')).toHaveLength(1);

    act(() => connection.onEvent(statusFrame({ item_id: 'item-a', tagging_status: 'failed', state_version: 3, error_message: 'model_error' })));
    await flush();
    expect(connection.closed).toBe(true);
    expect(screen.queryAllByText('Analyzing...')).toHaveLength(0);
  });

  it('reads the list once on a terminal frame so the generated name reaches the card', async () => {
    wardrobeItems = [wardrobeItem({
      id: 'item-1',
      name: null,
      category: '',
      taggingStatus: 'processing',
      taggingStateVersion: 1,
    })];
    renderPage();
    await waitFor(() => expect(wardrobeRequests()).toHaveLength(1));
    await waitFor(() => expect(sseStreams.connections).toHaveLength(1));
    expect(screen.getByRole('button', { name: 'View wardrobe item details' })).toBeInTheDocument();

    // The terminal frame is emitted at the version that wrote the generated name
    // and category, but carries neither; the one-shot read must bring them.
    wardrobeItems = [wardrobeItem({
      id: 'item-1',
      name: 'Prada Argyle Short-Sleeve Knit Sweater',
      category: 'Top',
      taggingStatus: 'ready',
      taggingStateVersion: 2,
    })];

    await pushFrames(sseStreams.connections[0], [statusFrame({
      item_id: 'item-1',
      tagging_status: 'ready',
      state_version: 2,
    })]);

    await waitFor(() => expect(wardrobeRequests()).toHaveLength(2));
    await waitFor(() => expect(screen.getByRole('button', {
      name: 'View Prada Argyle Short-Sleeve Knit Sweater details',
    })).toBeInTheDocument());
    // One terminal frame, exactly one merged read.
    await flush();
    expect(wardrobeRequests()).toHaveLength(2);
  });

  it('does not read again for a duplicate terminal frame at the same version', async () => {
    wardrobeItems = [wardrobeItem({
      id: 'item-1',
      name: null,
      category: '',
      taggingStatus: 'processing',
      taggingStateVersion: 1,
    })];
    renderPage();
    await waitFor(() => expect(sseStreams.connections).toHaveLength(1));
    const connection = sseStreams.connections[0];

    wardrobeItems = [wardrobeItem({
      id: 'item-1',
      name: 'Generated Name',
      category: 'Top',
      taggingStatus: 'ready',
      taggingStateVersion: 2,
    })];
    await pushFrames(connection, [statusFrame({ item_id: 'item-1', tagging_status: 'ready', state_version: 2 })]);
    await waitFor(() => expect(wardrobeRequests()).toHaveLength(2));
    await flush();

    // A replayed terminal frame at the same version adds nothing and reads nothing.
    await pushFrames(connection, [statusFrame({ item_id: 'item-1', tagging_status: 'ready', state_version: 2 })]);
    await flush();
    expect(wardrobeRequests()).toHaveLength(2);
  });

  it('does not read the list for a non-terminal frame', async () => {
    wardrobeItems = [wardrobeItem({
      id: 'item-1',
      name: null,
      category: '',
      taggingStatus: 'processing',
      taggingStateVersion: 1,
    })];
    renderPage();
    await waitFor(() => expect(sseStreams.connections).toHaveLength(1));
    const requestsBeforeFrame = wardrobeRequests().length;

    await pushFrames(sseStreams.connections[0], [statusFrame({
      item_id: 'item-1',
      tagging_status: 'processing',
      state_version: 2,
      style_attributes: { color: 'Blue', material: 'Cotton' },
    })]);

    await flush();
    expect(wardrobeRequests()).toHaveLength(requestsBeforeFrame);
    // The non-terminal frame still merges in place.
    expect(screen.getByText('Blue • Cotton')).toBeInTheDocument();
  });

  it('collapses two terminal frames into one leading and one trailing read', async () => {
    wardrobeItems = [
      wardrobeItem({ id: 'item-a', name: null, category: '', taggingStatus: 'processing', taggingStateVersion: 1 }),
      wardrobeItem({ id: 'item-b', name: null, category: '', taggingStatus: 'processing', taggingStateVersion: 1 }),
    ];
    renderPage();
    await waitFor(() => expect(sseStreams.connections).toHaveLength(1));
    const requestsBeforeFrames = wardrobeRequests().length;

    await pushFrames(sseStreams.connections[0], [
      statusFrame({ item_id: 'item-a', tagging_status: 'ready', state_version: 2 }),
      statusFrame({ item_id: 'item-b', tagging_status: 'failed', state_version: 2 }),
    ]);

    // The first frame starts the read; the second arrives while it is in flight
    // and joins its one trailing read instead of adding a third.
    await waitFor(() => expect(wardrobeRequests().length).toBe(requestsBeforeFrames + 2));
    await flush();
    expect(wardrobeRequests().length).toBe(requestsBeforeFrames + 2);
  });

  it('ignores an out-of-order frame that arrives after a terminal one', async () => {
    wardrobeItems = [wardrobeItem({ id: 'item-1', name: 'Coat', taggingStatus: 'processing', taggingStateVersion: 1 })];
    renderPage();
    await waitFor(() => expect(sseStreams.connections).toHaveLength(1));
    const connection = sseStreams.connections[0];

    act(() => connection.onEvent(statusFrame({ tagging_status: 'failed', state_version: 3, error_message: 'provider_error' })));
    await flush();
    expect(screen.getByText('Failed')).toBeInTheDocument();

    act(() => connection.onEvent(statusFrame({ tagging_status: 'processing', state_version: 2 })));
    await flush();

    expect(screen.getByText('Failed')).toBeInTheDocument();
    expect(wardrobeCache()?.[0]).toMatchObject({ taggingStatus: 'failed', taggingStateVersion: 3 });
  });

  it('keeps a filtered list to its own items when a frame names another item', async () => {
    defaultCategories = ['Top', 'Bottom'];
    wardrobeItems = [
      wardrobeItem({ id: 'top-1', name: 'My T-Shirt', category: 'Top', taggingStatus: 'processing', taggingStateVersion: 1 }),
      wardrobeItem({ id: 'bottom-1', name: 'My Jeans', category: 'Bottom', taggingStatus: 'processing', taggingStateVersion: 1 }),
    ];
    const { queryClient } = renderPage();
    await waitFor(() => expect(sseStreams.connections).toHaveLength(1));

    fireEvent.click(await screen.findByRole('button', { name: 'Top' }));
    await waitFor(() => expect(queryClient.getQueryData(getGetWardrobeQueryKey({ category: 'Top' }))).toBeDefined());
    expect(screen.queryByText('My Jeans')).toBeNull();

    await pushFrames(sseStreams.connections[0], [statusFrame({
      item_id: 'bottom-1',
      tagging_status: 'ready',
      state_version: 2,
    })]);

    const filtered = queryClient.getQueryData<GetWardrobe200Item[]>(getGetWardrobeQueryKey({ category: 'Top' })) ?? [];
    expect(filtered.map((item) => item.id)).toEqual(['top-1']);
    // The frame still reaches the unfiltered list, which does contain the item.
    const all = queryClient.getQueryData<GetWardrobe200Item[]>(getGetWardrobeQueryKey({})) ?? [];
    expect(all.find((item) => item.id === 'bottom-1')).toMatchObject({ taggingStatus: 'ready', taggingStateVersion: 2 });
  });

  it('keeps the newer item when a stale list response resolves after a frame', async () => {
    wardrobeItems = [wardrobeItem({ id: 'item-1', name: 'Coat', taggingStatus: 'processing', taggingStateVersion: 1 })];
    const { queryClient } = renderPage();
    await waitFor(() => expect(sseStreams.connections).toHaveLength(1));

    let release!: (items: GetWardrobe200Item[]) => void;
    const gate = new Promise<GetWardrobe200Item[]>((resolve) => {
      release = resolve;
    });
    let handled = 0;
    wardrobeHandler = () => {
      handled += 1;
      return gate;
    };

    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    await waitFor(() => expect(handled).toBe(1));

    // The newer frame lands while the list read is in flight.
    await pushFrames(sseStreams.connections[0], [statusFrame({
      item_id: 'item-1',
      tagging_status: 'ready',
      state_version: 3,
      style_attributes: { color: 'Blue', material: 'Cotton' },
    })]);
    expect(screen.getByText('Blue • Cotton')).toBeInTheDocument();

    // The response started before the frame resolves with the older item.
    await act(async () => {
      release([wardrobeItem({ id: 'item-1', name: 'Coat', taggingStatus: 'processing', taggingStateVersion: 1 })]);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    wardrobeHandler = null;

    expect(screen.getByText('Blue • Cotton')).toBeInTheDocument();
    expect(screen.queryByText('Analyzing...')).toBeNull();
    expect(queryClient.getQueryData<GetWardrobe200Item[]>(getGetWardrobeQueryKey({}))?.[0]).toMatchObject({
      taggingStatus: 'ready',
      taggingStateVersion: 3,
    });
  });

  it('reads the merged list once per recovery trigger and one trailing read for overlapping triggers', async () => {
    wardrobeItems = fiftyProcessingItems();
    renderPage();
    await waitFor(() => expect(wardrobeRequests()).toHaveLength(1));
    await waitFor(() => expect(sseStreams.connections).toHaveLength(1));
    const connection = sseStreams.connections[0];

    /** Fires one recovery trigger and proves it added exactly one list read. */
    const triggerOnce = async (label: string, trigger: () => void) => {
      const before = wardrobeRequests().length;
      trigger();
      await waitFor(() => expect(
        wardrobeRequests().length,
        `${label}: one read after ${before}`,
      ).toBe(before + 1));
      // Let the read settle so the next trigger starts its own read.
      await flush();
    };

    // Stream reopened after a reconnect.
    await triggerOnce('reopen', () => {
      connection.options.onStateChange?.('reconnecting');
      connection.options.onStateChange?.('open');
    });

    // Document visible again.
    await triggerOnce('visibility', () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });

    // Network recovered.
    await triggerOnce('online', () => {
      window.dispatchEvent(new Event('online'));
    });

    // App resumed / OS window focused.
    await triggerOnce('focus', () => {
      window.dispatchEvent(new Event('focus'));
    });

    // Triggers while one read is in flight collapse into that read plus exactly
    // one trailing read; nothing overlaps the trailing read, so it is the last.
    let releaseLeading!: (items: GetWardrobe200Item[]) => void;
    let releaseTrailing!: (items: GetWardrobe200Item[]) => void;
    let reads = 0;
    wardrobeHandler = () => {
      reads += 1;
      if (reads === 1) {
        return new Promise<GetWardrobe200Item[]>((resolve) => { releaseLeading = resolve; });
      }
      if (reads === 2) {
        return new Promise<GetWardrobe200Item[]>((resolve) => { releaseTrailing = resolve; });
      }
      return Promise.resolve(wardrobeItems);
    };

    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('online'));
    });
    await flush();
    expect(reads).toBe(1);

    act(() => { window.dispatchEvent(new Event('focus')); });
    await flush();
    expect(reads).toBe(1);

    await act(async () => {
      releaseLeading(wardrobeItems);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(reads).toBe(2);

    await act(async () => {
      releaseTrailing(wardrobeItems);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(reads).toBe(2);
    wardrobeHandler = null;
  });

  it('re-reads the list when the first stream open follows failed attempts', async () => {
    sseStreams.autoOpen = false;
    wardrobeItems = [wardrobeItem({ id: 'item-1', taggingStatus: 'processing', taggingStateVersion: 1 })];
    renderPage();
    await waitFor(() => expect(sseStreams.connections).toHaveLength(1));
    const connection = sseStreams.connections[0];
    const before = wardrobeRequests().length;

    // The first attempt never opens: the connection drops into `reconnecting`
    // and the list may have moved on while no stream was live.
    act(() => connection.options.onStateChange?.('reconnecting'));
    act(() => connection.options.onStateChange?.('open'));

    await waitFor(() => expect(wardrobeRequests().length).toBe(before + 1));
    await flush();
    expect(wardrobeRequests().length).toBe(before + 1);
  });

  it('schedules no list interval while items are processing', async () => {
    vi.useFakeTimers();
    try {
      renderPage({
        seed: [wardrobeItem({ id: 'item-1', taggingStatus: 'processing', taggingStateVersion: 1 })],
      });
      expect(sseStreams.connections).toHaveLength(1);
      expect(wardrobeRequests()).toHaveLength(0);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });

      expect(wardrobeRequests()).toHaveLength(0);
      expect(sseStreams.connections).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('WardrobePage list reads after confirmations', () => {
  it('runs one trailing read when a second confirmation commits during a read', async () => {
    renderPage();
    await waitFor(() => expect(wardrobeRequests()).toHaveLength(1));
    const requestsAfterMount = wardrobeRequests().length;

    const props = openAddItemDialog();
    let releaseLeading!: (items: GetWardrobe200Item[]) => void;
    let reads = 0;
    wardrobeHandler = () => {
      reads += 1;
      if (reads === 1) {
        return new Promise<GetWardrobe200Item[]>((resolve) => { releaseLeading = resolve; });
      }
      return Promise.resolve(wardrobeItems);
    };

    // Confirmation #1 refreshes the list; its read is still in flight.
    act(() => props.onItemsCreated?.());
    await flush();
    expect(reads).toBe(1);

    // Confirmation #2 commits while that read is in flight. Its refresh joins
    // the read whose snapshot predates #2, so item 2 is not in that response.
    wardrobeItems = [
      wardrobeItem({ id: 'item-1', name: 'Item 1', taggingStatus: 'processing' }),
      wardrobeItem({ id: 'item-2', name: 'Item 2', taggingStatus: 'processing' }),
    ];
    act(() => props.onItemsCreated?.());
    await flush();
    expect(reads).toBe(1);

    await act(async () => {
      // The leading read answers with the pre-#2 snapshot: only item 1.
      releaseLeading([wardrobeItem({ id: 'item-1', name: 'Item 1', taggingStatus: 'processing' })]);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    // Exactly one trailing read runs after the leading one settles, and it sees
    // both confirmed items.
    await waitFor(() => expect(reads).toBe(2));
    await flush();
    expect(reads).toBe(2);
    expect(wardrobeRequests().length).toBe(requestsAfterMount + 2);
    await waitFor(() => expect(screen.getByText('Item 2')).toBeInTheDocument());
    expect(screen.getByText('Item 1')).toBeInTheDocument();
    wardrobeHandler = null;
  });

  it('runs no trailing read when nothing overlaps the read', async () => {
    renderPage();
    await waitFor(() => expect(wardrobeRequests()).toHaveLength(1));
    const props = openAddItemDialog();

    let reads = 0;
    wardrobeHandler = () => {
      reads += 1;
      return Promise.resolve(wardrobeItems);
    };

    act(() => props.onItemsCreated?.());
    await waitFor(() => expect(reads).toBe(1));
    // The read settled before the next trigger, so there is nothing to trail.
    await flush();
    expect(reads).toBe(1);

    act(() => props.onItemsCreated?.());
    await waitFor(() => expect(reads).toBe(2));
    await flush();
    expect(reads).toBe(2);
    expect(wardrobeRequests()).toHaveLength(3);
    wardrobeHandler = null;
  });
});

/**
 * Issue 332/334/350 — the item delete is reachable only from the Storage Box.
 *
 * The active view offers Archive; the Storage Box offers Restore and the
 * permanent Delete, and that delete renders from `dependent-outfits`: it lists
 * every outfit that goes, cannot confirm until the preview holds the Service's
 * exact `total`, and is disabled outright while any of them has a running try-on.
 *
 * The mocked Service pages the endpoint the way the real one does — it honours
 * `limit` and `offset` and answers the true `total` — so a single-page read and a
 * fully paged one are distinguishable here.
 */
describe('WardrobePage Storage Box lifecycle', () => {
  /** The dependent outfits the mocked Service pages, in the Service's own order. */
  let dependentOutfitFixtures: Array<{
    id: string;
    name: string;
    generationCount: number;
    hasActiveGeneration: boolean;
  }> = [];
  /** Every `limit`/`offset` the preview asked with, in request order. */
  let dependentOutfitRequests: Array<{ limit: number; offset: number }> = [];
  /** The `total` each page reports, indexed by page; the last entry repeats. */
  let dependentOutfitTotals: number[] | null = null;
  /** When set, the page at this offset answers a `503` instead. */
  let dependentOutfitFailOffset: number | null = null;
  /** When set, the page at this offset waits for the gate before it answers. */
  let dependentOutfitGate: { offset: number; promise: Promise<void> } | null = null;

  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    dependentOutfitFixtures = [];
    dependentOutfitRequests = [];
    dependentOutfitTotals = null;
    dependentOutfitFailOffset = null;
    dependentOutfitGate = null;
    const base = customInstanceMock.getMockImplementation()!;
    customInstanceMock.mockImplementation(((config: Record<string, any>) => {
      if (config.method === 'GET' && typeof config.url === 'string'
        && config.url.endsWith('/dependent-outfits')) {
        // The page's sweep picks the window; the mocked Service only honours it, so
        // a read that ignores `offset` cannot pass these cases.
        const limit = typeof config.params?.limit === 'number' ? config.params.limit : 50;
        const offset = typeof config.params?.offset === 'number' ? config.params.offset : 0;
        dependentOutfitRequests.push({ limit, offset });
        if (dependentOutfitFailOffset === offset) return Promise.reject({ response: { status: 503 } });
        const pageIndex = Math.floor(offset / limit);
        const totals = dependentOutfitTotals;
        const total = totals && totals.length > 0
          ? totals[Math.min(pageIndex, totals.length - 1)]
          : dependentOutfitFixtures.length;
        const answer = () => ({
          total,
          outfits: dependentOutfitFixtures.slice(offset, offset + limit),
        });
        const gate = dependentOutfitGate;
        if (gate && gate.offset === offset) return gate.promise.then(answer);
        return Promise.resolve(answer());
      }
      return base(config);
    }) as any);
  });

  /** `count` dependent outfits, named so one page set's last row is identifiable. */
  function dependentOutfitSet(count: number) {
    return Array.from({ length: count }, (_unused, index) => ({
      id: `outfit-${index + 1}`,
      name: `Dependent outfit ${index + 1}`,
      generationCount: index % 3,
      hasActiveGeneration: false,
    }));
  }

  /** A promise the test releases, so one page can be held open across assertions. */
  function heldPage() {
    let release: () => void = () => undefined;
    const promise = new Promise<void>((resolve) => { release = resolve; });
    return { promise, release: () => release() };
  }

  function archivedItem(overrides: Partial<GetWardrobe200Item> = {}) {
    return wardrobeItem({ archivedAt: '2026-03-01T09:00:00.000Z', ...overrides });
  }

  async function openStorageBox(items: GetWardrobe200Item[], options: { retry?: number } = {}) {
    // The archived view reads with rchive_status, so the mocked Service has to
    // answer that read with the Storage Box contents.
    wardrobeItems = items;
    renderPage({ seed: items, retry: options.retry });
    fireEvent.click(screen.getByRole('tab', { name: 'Storage Box' }));
    await waitFor(() => expect(wardrobeRequests().some((request) => request.params?.archive_status === 'archived')).toBe(true));
    // The archived read has to land before a card exists.
    await screen.findByRole('button', { name: 'Delete Coat permanently' });
  }

  it('offers neither Archive nor permanent Delete on an active card', () => {
    renderPage({ seed: [wardrobeItem()] });

    expect(screen.queryByRole('button', { name: 'Archive Coat' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Delete Coat/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'View Coat details' })).toBeInTheDocument();
  });

  it('reads the Storage Box with archive_status=archived', async () => {
    await openStorageBox([archivedItem()]);

    const request = wardrobeRequests().find((entry) => entry.params?.archive_status === 'archived');
    expect(request).toBeDefined();
    expect(screen.getByRole('button', { name: 'Restore Coat' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete Coat permanently' })).toBeInTheDocument();
  });

  it('lists every dependent outfit and its record count before confirming', async () => {
    dependentOutfitFixtures = [
      { id: 'outfit-1', name: 'Weekend', generationCount: 3, hasActiveGeneration: false },
      { id: 'outfit-2', name: 'Office', generationCount: 0, hasActiveGeneration: false },
    ];
    await openStorageBox([archivedItem()]);

    fireEvent.click(screen.getByRole('button', { name: 'Delete Coat permanently' }));

    const panel = await screen.findByRole('dialog', { name: 'Delete this item permanently?' });
    await waitFor(() => expect(within(panel).getAllByTestId('dependent-outfit')).toHaveLength(2));
    expect(panel).toHaveTextContent('Weekend');
    expect(panel).toHaveTextContent('3 try-ons');
    expect(panel).toHaveTextContent('also deletes 2 outfits');
    expect(panel).toHaveTextContent('stay in your history');
    const confirm = within(panel).getByRole('button', { name: 'Delete permanently' });
    expect(confirm).toBeEnabled();
    expect(deleteRequests()).toEqual([]);
  });

  it('keeps confirmation disabled while any dependent outfit has a running try-on', async () => {
    dependentOutfitFixtures = [
      { id: 'outfit-1', name: 'Weekend', generationCount: 1, hasActiveGeneration: true },
    ];
    await openStorageBox([archivedItem()]);

    fireEvent.click(screen.getByRole('button', { name: 'Delete Coat permanently' }));

    const panel = await screen.findByRole('dialog', { name: 'Delete this item permanently?' });
    await waitFor(() => expect(within(panel).getByRole('button', { name: 'Delete permanently' })).toBeDisabled());
    expect(within(panel).getByTestId('running-try-on-notice')).toHaveTextContent('Weekend');
    expect(within(panel).queryByRole('button', { name: /anyway/i })).toBeNull();
  });

  /**
   * Issue 350 — the running-try-on guard reads every page: an attempt on the last
   * page blocks the delete exactly like one on the first, and the complete list
   * still renders so the person can see what the delete would remove.
   */
  it('holds the affirmative for a running try-on on the last page', async () => {
    dependentOutfitFixtures = dependentOutfitSet(150).map((outfit, index) => (
      index === 149 ? { ...outfit, hasActiveGeneration: true } : outfit
    ));
    await openStorageBox([archivedItem()]);

    fireEvent.click(screen.getByRole('button', { name: 'Delete Coat permanently' }));

    const panel = await screen.findByRole('dialog', { name: 'Delete this item permanently?' });
    await waitFor(() => expect(within(panel).getAllByTestId('dependent-outfit')).toHaveLength(150));
    expect(within(panel).getByTestId('running-try-on-notice')).toHaveTextContent('Dependent outfit 150');
    expect(within(panel).getByRole('button', { name: 'Delete permanently' })).toBeDisabled();
    expect(within(panel).queryByRole('button', { name: /anyway/i })).toBeNull();
    expect(dependentOutfitRequests).toEqual([
      { limit: 100, offset: 0 },
      { limit: 100, offset: 100 },
    ]);
    expect(deleteRequests()).toEqual([]);
  });

  it('keeps confirmation disabled and offers a retry when the preview fails', async () => {
    dependentOutfitFailOffset = 0;
    await openStorageBox([archivedItem()]);

    fireEvent.click(screen.getByRole('button', { name: 'Delete Coat permanently' }));

    const panel = await screen.findByRole('dialog', { name: 'Delete this item permanently?' });
    await waitFor(() => expect(within(panel).getByRole('button', { name: 'Delete permanently' })).toBeDisabled());
    expect(panel).toHaveTextContent(
      'The outfits that use Coat could not be listed, so this delete cannot continue.',
    );
    expect(within(panel).getByRole('button', { name: 'Try again' })).toBeInTheDocument();
    expect(deleteRequests()).toEqual([]);
  });

  /**
   * Issue 350 — the defect this change exists for. The panel used to read one page
   * and wait for a `total` it could never hold, so an item with 150 dependents never
   * enabled its delete. The second page is held open so the between-pages state is
   * asserted rather than assumed.
   */
  it('pages to the Service total, listing all 150 rows and enabling only after the last page', async () => {
    dependentOutfitFixtures = dependentOutfitSet(150);
    const secondPage = heldPage();
    dependentOutfitGate = { offset: 100, promise: secondPage.promise };
    await openStorageBox([archivedItem()]);

    fireEvent.click(screen.getByRole('button', { name: 'Delete Coat permanently' }));

    const panel = await screen.findByRole('dialog', { name: 'Delete this item permanently?' });
    await waitFor(() => expect(dependentOutfitRequests).toEqual([
      { limit: 100, offset: 0 },
      { limit: 100, offset: 100 },
    ]));

    // Page 1 holds 100 of the 150 the Service counts: no row renders and the
    // affirmative stays disabled while page 2 is outstanding.
    expect(panel).toHaveTextContent('Reading the outfits that use Coat...');
    expect(within(panel).queryAllByTestId('dependent-outfit')).toEqual([]);
    expect(within(panel).getByRole('button', { name: 'Delete permanently' })).toBeDisabled();

    await act(async () => {
      secondPage.release();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    await waitFor(() => expect(within(panel).getAllByTestId('dependent-outfit')).toHaveLength(150));
    // Every outfit the Service counted is listed, down to the last row of the last page.
    expect(panel).toHaveTextContent('Dependent outfit 150');
    expect(panel).toHaveTextContent('also deletes 150 outfits');
    expect(within(panel).getByRole('button', { name: 'Delete permanently' })).toBeEnabled();
    // One read per 100 outfits, at distinct offsets starting at 0, and no re-read.
    expect(dependentOutfitRequests).toEqual([
      { limit: 100, offset: 0 },
      { limit: 100, offset: 100 },
    ]);
    expect(deleteRequests()).toEqual([]);
  });

  it('fails closed when a later page fails, and Try again re-reads from the first page', async () => {
    dependentOutfitFixtures = dependentOutfitSet(150);
    dependentOutfitFailOffset = 100;
    // This client would retry a failed query twice. The preview must not: a retried
    // sweep restarts every page behind the person, so `Try again` is the only retry.
    await openStorageBox([archivedItem()], { retry: 2 });

    fireEvent.click(screen.getByRole('button', { name: 'Delete Coat permanently' }));

    const panel = await screen.findByRole('dialog', { name: 'Delete this item permanently?' });
    await waitFor(() => expect(within(panel).getByRole('button', { name: 'Try again' })).toBeInTheDocument());
    expect(panel).toHaveTextContent(
      'The outfits that use Coat could not be listed, so this delete cannot continue.',
    );
    expect(within(panel).queryAllByTestId('dependent-outfit')).toEqual([]);
    expect(within(panel).getByRole('button', { name: 'Delete permanently' })).toBeDisabled();
    expect(dependentOutfitRequests).toEqual([
      { limit: 100, offset: 0 },
      { limit: 100, offset: 100 },
    ]);
    expect(deleteRequests()).toEqual([]);

    dependentOutfitFailOffset = null;
    fireEvent.click(within(panel).getByRole('button', { name: 'Try again' }));

    await waitFor(() => expect(within(panel).getAllByTestId('dependent-outfit')).toHaveLength(150));
    // The retry re-runs the whole sweep from offset 0, and only then does the
    // affirmative enable.
    expect(dependentOutfitRequests).toEqual([
      { limit: 100, offset: 0 },
      { limit: 100, offset: 100 },
      { limit: 100, offset: 0 },
      { limit: 100, offset: 100 },
    ]);
    expect(within(panel).getByRole('button', { name: 'Delete permanently' })).toBeEnabled();
  });

  it('fails closed when the Service total moves between pages', async () => {
    dependentOutfitFixtures = dependentOutfitSet(150);
    dependentOutfitTotals = [150, 151];
    await openStorageBox([archivedItem()]);

    fireEvent.click(screen.getByRole('button', { name: 'Delete Coat permanently' }));

    const panel = await screen.findByRole('dialog', { name: 'Delete this item permanently?' });
    await waitFor(() => expect(within(panel).getByRole('button', { name: 'Try again' })).toBeInTheDocument());
    expect(panel).toHaveTextContent('could not be listed, so this delete cannot continue.');
    expect(within(panel).queryAllByTestId('dependent-outfit')).toEqual([]);
    expect(within(panel).getByRole('button', { name: 'Delete permanently' })).toBeDisabled();
    expect(dependentOutfitRequests).toEqual([
      { limit: 100, offset: 0 },
      { limit: 100, offset: 100 },
    ]);
    expect(deleteRequests()).toEqual([]);
  });

  it('fails closed when a page adds no outfit before the total is held', async () => {
    dependentOutfitFixtures = dependentOutfitSet(1);
    dependentOutfitTotals = [2];
    await openStorageBox([archivedItem()]);

    fireEvent.click(screen.getByRole('button', { name: 'Delete Coat permanently' }));

    const panel = await screen.findByRole('dialog', { name: 'Delete this item permanently?' });
    await waitFor(() => expect(within(panel).getByRole('button', { name: 'Try again' })).toBeInTheDocument());
    expect(within(panel).queryAllByTestId('dependent-outfit')).toEqual([]);
    expect(within(panel).getByRole('button', { name: 'Delete permanently' })).toBeDisabled();
    // The empty second page is the page that added nothing, and the read stops there.
    expect(dependentOutfitRequests).toEqual([
      { limit: 100, offset: 0 },
      { limit: 100, offset: 100 },
    ]);
    expect(deleteRequests()).toEqual([]);
  });

  it('re-reads the preview on reopen, so a try-on that settled meanwhile stops blocking', async () => {
    dependentOutfitFixtures = [
      { id: 'outfit-1', name: 'Weekend', generationCount: 1, hasActiveGeneration: true },
    ];
    await openStorageBox([archivedItem()]);

    fireEvent.click(screen.getByRole('button', { name: 'Delete Coat permanently' }));
    const firstPanel = await screen.findByRole('dialog', { name: 'Delete this item permanently?' });
    await waitFor(() => expect(within(firstPanel).getByRole('button', { name: 'Delete permanently' })).toBeDisabled());
    fireEvent.click(within(firstPanel).getByRole('button', { name: 'Cancel' }));

    // The try-on settles while the panel is closed; reopening reads the preview again.
    dependentOutfitFixtures = [
      { id: 'outfit-1', name: 'Weekend', generationCount: 1, hasActiveGeneration: false },
    ];
    fireEvent.click(screen.getByRole('button', { name: 'Delete Coat permanently' }));

    const secondPanel = await screen.findByRole('dialog', { name: 'Delete this item permanently?' });
    await waitFor(() => expect(within(secondPanel).getByRole('button', { name: 'Delete permanently' })).toBeEnabled());
    expect(dependentOutfitRequests).toEqual([
      { limit: 100, offset: 0 },
      { limit: 100, offset: 0 },
    ]);
    expect(within(secondPanel).getAllByTestId('dependent-outfit')).toHaveLength(1);
    expect(deleteRequests()).toEqual([]);
  });

  it('sends nothing when the confirmation is declined', async () => {
    dependentOutfitFixtures = [{ id: 'outfit-1', name: 'Weekend', generationCount: 0, hasActiveGeneration: false }];
    await openStorageBox([archivedItem()]);

    const opener = screen.getByRole('button', { name: 'Delete Coat permanently' });
    await checkDialogDismissal(opener, () => screen.getByRole('button', { name: 'Cancel' }));
    fireEvent.click(opener);
    const panel = await screen.findByRole('dialog', { name: 'Delete this item permanently?' });
    await waitFor(() => expect(within(panel).getByRole('button', { name: 'Delete permanently' })).toBeEnabled());
    fireEvent.click(within(panel).getByRole('button', { name: 'Cancel' }));

    expect(deleteRequests()).toEqual([]);
  });

  it('issues exactly one DELETE and removes the card when confirmed', async () => {
    const request = heldPage();
    deleteHandler = () => request.promise;
    dependentOutfitFixtures = [{ id: 'outfit-1', name: 'Weekend', generationCount: 2, hasActiveGeneration: false }];
    await openStorageBox([archivedItem()]);

    fireEvent.click(screen.getByRole('button', { name: 'Delete Coat permanently' }));
    const panel = await screen.findByRole('dialog', { name: 'Delete this item permanently?' });
    await waitFor(() => expect(within(panel).getByRole('button', { name: 'Delete permanently' })).toBeEnabled());
    fireEvent.click(within(panel).getByRole('button', { name: 'Delete permanently' }));

    await waitFor(() => expect(deleteRequests()).toHaveLength(1));
    expect(deleteRequests()[0].url).toBe('/wardrobe/items/item-1');
    expect(await within(panel).findByRole('button', { name: 'Deleting...' })).toBeDisabled();
    checkPendingDialog(panel);
    await act(async () => request.release());
    await waitFor(() => expect(panel).not.toBeInTheDocument());
    expect(deleteRequests()).toHaveLength(1);
  });

  it('states the already-gone outcome for a 404 without treating it as a failure', async () => {
    dependentOutfitFixtures = [];
    deleteHandler = () => Promise.reject({ response: { status: 404 } });
    await openStorageBox([archivedItem()]);

    fireEvent.click(screen.getByRole('button', { name: 'Delete Coat permanently' }));
    const panel = await screen.findByRole('dialog', { name: 'Delete this item permanently?' });
    await waitFor(() => expect(within(panel).getByRole('button', { name: 'Delete permanently' })).toBeEnabled());
    fireEvent.click(within(panel).getByRole('button', { name: 'Delete permanently' }));

    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('no longer in your wardrobe'));
  });

  it('explains the Storage Box gate when the Service answers ITEM_NOT_ARCHIVED', async () => {
    dependentOutfitFixtures = [];
    deleteHandler = () => Promise.reject({
      response: {
        status: 409,
        data: { error: 'ITEM_NOT_ARCHIVED', message: 'not archived', details: { itemId: 'item-1' } },
      },
    });
    await openStorageBox([archivedItem()]);

    fireEvent.click(screen.getByRole('button', { name: 'Delete Coat permanently' }));
    const panel = await screen.findByRole('dialog', { name: 'Delete this item permanently?' });
    await waitFor(() => expect(within(panel).getByRole('button', { name: 'Delete permanently' })).toBeEnabled());
    fireEvent.click(within(panel).getByRole('button', { name: 'Delete permanently' }));

    await waitFor(() => expect(within(panel).getByRole('alert')).toHaveTextContent('Storage Box'));
  });

  it('names the running try-on when the Service answers GENERATION_IN_PROGRESS', async () => {
    dependentOutfitFixtures = [];
    deleteHandler = () => Promise.reject({
      response: {
        status: 409,
        data: {
          error: 'GENERATION_IN_PROGRESS',
          message: 'still running',
          details: {
            generation_id: 'gen-1',
            status: 'Pending',
            blocking: [{ outfitId: 'outfit-1', outfitName: 'Weekend', generationId: 'gen-1', status: 'Pending' }],
          },
        },
      },
    });
    await openStorageBox([archivedItem()]);

    fireEvent.click(screen.getByRole('button', { name: 'Delete Coat permanently' }));
    const panel = await screen.findByRole('dialog', { name: 'Delete this item permanently?' });
    await waitFor(() => expect(within(panel).getByRole('button', { name: 'Delete permanently' })).toBeEnabled());
    fireEvent.click(within(panel).getByRole('button', { name: 'Delete permanently' }));

    await waitFor(() => expect(within(panel).getByRole('alert')).toHaveTextContent('"Weekend"'));
  });

  it('closes with a cleanup notice when the Service answers the gallery 502', async () => {
    dependentOutfitFixtures = [];
    deleteHandler = () => Promise.reject({
      response: {
        status: 502,
        data: {
          error: 'OBJECT_DELETION_INCOMPLETE',
          message: 'rows deleted, object retained',
          details: { manifest_id: 'm-1', manifest_ids: ['m-1'], retained_object_keys: ['wearable-items/user-1/coat.jpg'] },
        },
      },
    });
    await openStorageBox([archivedItem()]);

    fireEvent.click(screen.getByRole('button', { name: 'Delete Coat permanently' }));
    const panel = await screen.findByRole('dialog', { name: 'Delete this item permanently?' });
    await waitFor(() => expect(within(panel).getByRole('button', { name: 'Delete permanently' })).toBeEnabled());
    fireEvent.click(within(panel).getByRole('button', { name: 'Delete permanently' }));

    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('cleaned up in the background'));
  });

  it('restores from the Storage Box with one request', async () => {
    await openStorageBox([archivedItem()]);

    fireEvent.click(screen.getByRole('button', { name: 'Restore Coat' }));

    await waitFor(() => expect(customInstanceMock.mock.calls.some(([config]) =>
      (config as Record<string, any>).method === 'POST'
      && String((config as Record<string, any>).url).endsWith('/restore'))).toBe(true));
  });

  /**
   * Issue 366 - the delete takes the item's cached images with it, and the
   * outfits the cascade removed are found by their absence from a fresh
   * `/outfits` read rather than by a list the delete response cannot carry.
   */
  it('removes the deleted item images and the orphaned look entries', async () => {
    mockOutfits(outfitResponse(outfit({
      look: { generationId: 'gen-live', url: LOOK_URL, urls: { original: LOOK_URL }, createdAt: '2026-06-01T00:00:00.000Z' },
    })));
    for (const key of ['image-1', 'image-1-thumb', 'outfit-look-gen-live', 'outfit-look-gen-gone']) {
      await seedCachedImage(key);
    }
    await openStorageBox([archivedItem()]);

    fireEvent.click(screen.getByRole('button', { name: 'Delete Coat permanently' }));
    const panel = await screen.findByRole('dialog', { name: 'Delete this item permanently?' });
    await waitFor(() => expect(within(panel).getByRole('button', { name: 'Delete permanently' })).toBeEnabled());
    fireEvent.click(within(panel).getByRole('button', { name: 'Delete permanently' }));

    // Both gallery entries and the unowned look are gone from the store.
    await waitFor(async () => {
      expect(await cacheStore.read('image-1')).toBeNull();
      expect(await cacheStore.read('image-1-thumb')).toBeNull();
      expect(await cacheStore.read('outfit-look-gen-gone')).toBeNull();
    });
    // The outfit that still exists keeps its look.
    expect(await cacheStore.read('outfit-look-gen-live')).not.toBeNull();
  });

  it('forgets no look entry when the fresh outfits read fails', async () => {
    outfitsRefetchFails = true;
    for (const key of ['image-1', 'outfit-look-gen-gone']) {
      await seedCachedImage(key);
    }
    await openStorageBox([archivedItem()]);

    fireEvent.click(screen.getByRole('button', { name: 'Delete Coat permanently' }));
    const panel = await screen.findByRole('dialog', { name: 'Delete this item permanently?' });
    await waitFor(() => expect(within(panel).getByRole('button', { name: 'Delete permanently' })).toBeEnabled());
    fireEvent.click(within(panel).getByRole('button', { name: 'Delete permanently' }));

    // The item's own entries still go, and the failed read forgets nothing.
    await waitFor(async () => expect(await cacheStore.read('image-1')).toBeNull());
    expect(await cacheStore.read('outfit-look-gen-gone')).not.toBeNull();
  });

  /** Archiving from Item Details is a lifecycle move, not a deletion: no cache cleanup. */
  it('forgets nothing when an item is archived', async () => {
    await seedCachedImage('image-1');
    renderPage({ seed: [wardrobeItem()] });

    const props = openItemDetailsDialog();
    act(() => props.onDeleted?.('deleted'));

    expect(await cacheStore.read('image-1')).not.toBeNull();
  });

  it('forgets nothing when an item is restored', async () => {
    await seedCachedImage('image-1');
    await openStorageBox([archivedItem()]);

    fireEvent.click(screen.getByRole('button', { name: 'Restore Coat' }));
    await waitFor(() => expect(customInstanceMock.mock.calls.some(([config]) =>
      (config as Record<string, any>).method === 'POST'
      && String((config as Record<string, any>).url).endsWith('/restore'))).toBe(true));

    expect(await cacheStore.read('image-1')).not.toBeNull();
  });

  it('keeps every tab panel body mounted and returns to the identical Active subtree after switches', () => {
    renderPage({ seed: [wardrobeItem()] });
    const activeTab = screen.getByRole('tab', { name: 'Active' });
    const storageTab = screen.getByRole('tab', { name: 'Storage Box' });
    const outfitsTab = screen.getByRole('tab', { name: 'My Outfits' });
    expect(document.querySelectorAll('[role="tabpanel"]')).toHaveLength(3);
    const activePanel = document.getElementById(activeTab.getAttribute('aria-controls')!)!;
    const storagePanel = document.getElementById(storageTab.getAttribute('aria-controls')!)!;
    const outfitsPanel = document.getElementById(outfitsTab.getAttribute('aria-controls')!)!;
    expect(activePanel).not.toHaveAttribute('hidden');
    expect(storagePanel).toHaveAttribute('hidden');
    expect(outfitsPanel).toHaveAttribute('hidden');
    expect(within(outfitsPanel).getByRole('heading', { name: 'My Outfits', hidden: true })).toBeInTheDocument();
    const activeRow = activePanel.querySelector('[aria-label="View Coat details"]');
    expect(activeRow).not.toBeNull();
    expect(activePanel.querySelector('[aria-label="Wardrobe items"]')).not.toBeNull();
    expect(storagePanel.querySelector('[aria-label="Wardrobe items"]')).not.toBeNull();

    fireEvent.click(storageTab);
    expect(activePanel).toHaveAttribute('hidden');
    expect(activePanel.querySelector('[aria-label="View Coat details"]')).toBe(activeRow);
    expect(storagePanel).not.toHaveAttribute('hidden');
    expect(storagePanel.querySelector('[aria-label="Wardrobe items"]')).not.toBeNull();

    fireEvent.click(outfitsTab);
    expect(storagePanel).toHaveAttribute('hidden');
    expect(activePanel).toHaveAttribute('hidden');
    expect(activePanel.querySelector('[aria-label="View Coat details"]')).toBe(activeRow);

    fireEvent.click(activeTab);
    expect(activePanel).not.toHaveAttribute('hidden');
    expect(screen.getByRole('button', { name: 'View Coat details' })).toBe(activeRow);
    expect(screen.queryByText('Loading wardrobe')).toBeNull();
  });

  it('keeps a pending restore alive across tab switches without discarding the mounted Storage Box subtree', async () => {
    await openStorageBox([archivedItem()]);
    let releaseRestore!: () => void;
    const gate = new Promise<void>((resolve) => { releaseRestore = resolve; });
    restoreHandler = async () => {
      await gate;
      wardrobeItems = [];
    };
    const restoreRequests = () => customInstanceMock.mock.calls.filter(([config]) =>
      (config as Record<string, any>).method === 'POST'
      && String((config as Record<string, any>).url).endsWith('/restore')).length;
    fireEvent.click(screen.getByRole('button', { name: 'Restore Coat' }));
    await waitFor(() => expect(restoreRequests()).toBe(1));
    expect(screen.getByRole('button', { name: 'Restore Coat' })).toBeDisabled();

    const activeTab = screen.getByRole('tab', { name: 'Active' });
    const storageTab = screen.getByRole('tab', { name: 'Storage Box' });
    const storagePanel = document.getElementById(storageTab.getAttribute('aria-controls')!)!;
    fireEvent.click(activeTab);
    expect(activeTab).toHaveAttribute('aria-selected', 'true');
    expect(storagePanel).toHaveAttribute('hidden');
    expect(within(storagePanel).getByRole('button', { name: 'Restore Coat', hidden: true })).toBeInTheDocument();
    expect(restoreRequests()).toBe(1);

    fireEvent.click(storageTab);
    expect(storageTab).toHaveAttribute('aria-selected', 'true');
    expect(restoreRequests()).toBe(1);
    await act(async () => {
      releaseRestore();
      await gate;
      await flush();
    });
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Restore Coat' })).toBeNull());
    expect(restoreRequests()).toBe(1);
    expect(storagePanel).not.toHaveAttribute('hidden');
  });
});

describe('WardrobePage outcomes of the item details dialog', () => {
  const S5 = 'This item is no longer in your wardrobe, so it was removed from this list.';

  beforeEach(() => {
    wardrobeItems = [wardrobeItem()];
  });

  it('states a started re-tag in the page notice, which outlives the dialog that asked', async () => {
    renderPage({ seed: [wardrobeItem()] });

    const props = openItemDetailsDialog();
    act(() => props.onRetagStarted?.());

    const notice = screen.getByRole('status');
    expect(notice).toHaveTextContent('Re-tagging started. Check back shortly.');
    // The page re-reads the list so the card picks up the item's new status.
    await waitFor(() => expect(wardrobeRequests()).toHaveLength(1));
  });

  it('removes the card and states S5 for a delete whose row was already gone', async () => {
    wardrobeItems = [];
    renderPage({ seed: [wardrobeItem()] });

    const props = openItemDetailsDialog();
    act(() => props.onDeleted?.('already-gone'));

    expect(screen.queryByRole('button', { name: 'Delete Coat' })).toBeNull();
    expect(wardrobeCache()).toEqual([]);
    expect(screen.getByRole('status')).toHaveTextContent(S5);
    expect(screen.getByRole('status')).not.toHaveTextContent('outfit');
  });

  it('removes the card with no notice and moves focus to the grid region for a successful delete', async () => {
    wardrobeItems = [];
    renderPage({ seed: [wardrobeItem()] });

    const props = openItemDetailsDialog();
    act(() => props.onDeleted?.('deleted'));

    expect(screen.queryByRole('button', { name: 'Delete Coat' })).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(
      screen.getByRole('region', { name: 'Wardrobe items' }),
    ));
  });
});
