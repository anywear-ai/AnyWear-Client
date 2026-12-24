import { expect, test, type Page } from '@playwright/test';
import { mockClientBoundaries } from './mock-boundaries';
import { mockAmplifySession } from './auth-session';

const ITEM_A = 'item-a';
const ITEM_B = 'item-b';
const ITEM_C = 'item-c';

function wardrobeItem(id: string, name: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    ownerId: 'test-user-id',
    name,
    category: 'Top',
    images: [{
      imageId: `image-${id}`,
      url: `https://example.com/${id}.jpg`,
      view: null,
      isPrimary: true,
    }],
    taggingStatus: 'ready',
    weatherTags: [],
    styleAttributes: {},
    isPublic: false,
    imageEmbedding: null,
    taggingStateVersion: 1,
    taggingErrorCode: null,
    taggingErrorMessage: null,
    createdAt: '2026-05-05T00:00:00.000Z',
    updatedAt: '2026-05-05T00:00:00.000Z',
    ...overrides,
  };
}

function member(id: string, name: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    name,
    category: 'Top',
    images: [{ imageId: `image-${id}`, url: `https://example.com/${id}.jpg`, view: null, isPrimary: true }],
    archivedAt: null,
    ...overrides,
  };
}

interface MockState {
  items: ReturnType<typeof wardrobeItem>[];
  roomItems: string[];
  /** Optional per-room staged ids; `roomItems` remains the room-1 default. */
  roomItemsById?: Record<string, string[]>;
  rooms: { id: string; name: string }[];
  outfits: unknown[];
  generations: any[];
  basePhotos: unknown[];
  mutations: { method: string; path: string; body: unknown }[];
  /** Every GET path in order, for zero-success-fetch assertions. */
  gets: string[];
  /** Optional explicit returned room item ids for the next/current stage responses. */
  stageResponseIds?: string[];
  /** Optional returned itemCount that must never contribute to the notice. */
  stageResponseItemCount?: number;
  deleteRefusalsRemaining?: number;
  roomCreateGate?: Promise<void>;
  roomsGate?: Promise<void>;
  roomsError?: boolean;
  generationGate?: Promise<void>;
  /** GET /outfits: hold the read, or answer it with failures before succeeding. */
  outfitsGate?: Promise<void>;
  outfitsFailuresRemaining?: number;
  /** Hold the next captured-room detail reads (the Add reconciliation read). */
  roomDetailGate?: Promise<void>;
  /** Hold the staging POST itself. */
  stageGate?: Promise<void>;
  /** One-shot staging outcomes for the next POSTs: 400 refusal or lost/unknown. */
  stageFailures?: Array<'refusal' | 'unknown'>;
  /** Hold the generation DELETE request. */
  deleteGate?: Promise<void>;
  /** One-shot DELETE outcomes before the normal 204: 409 refusal, unknown, or retained-key 502. */
  deleteFailures?: Array<'conflict' | 'unknown' | 'retained'>;
  deleteRetainedKeyCount?: number;
}

function makeState(overrides: Partial<MockState> = {}): MockState {
  return {
    items: [
      wardrobeItem(ITEM_A, 'T-Shirt'),
      wardrobeItem(ITEM_B, 'Jeans'),
      wardrobeItem(ITEM_C, 'Coat'),
    ],
    roomItems: [],
    rooms: [{ id: 'room-1', name: 'Default Fitting Room' }],
    outfits: [],
    generations: [],
    basePhotos: [{
      id: 'base-photo-1',
      userId: 'test-user-id',
      imageId: 'image-base',
      url: 'https://example.com/base.jpg',
      isDefault: true,
      source: 'user',
      createdAt: '2026-06-01T00:00:00.000Z',
    }],
    mutations: [],
    gets: [],
    ...overrides,
  };
}

function roomDetail(state: MockState, roomId = 'room-1', itemIdsOverride?: string[]) {
  const room = state.rooms.find((candidate) => candidate.id === roomId) ?? state.rooms[0];
  const ids = itemIdsOverride ?? state.roomItemsById?.[roomId] ?? (roomId === 'room-1' ? state.roomItems : []);
  return {
    id: room?.id ?? roomId,
    userId: 'test-user-id',
    name: room?.name ?? 'Default Fitting Room',
    isDefault: (room?.id ?? roomId) === 'room-1',
    itemCount: ids.length,
    createdAt: '2026-05-01T00:00:00.000Z',
    items: ids.map((id) => ({
      ...(state.items.find((entry) => entry.id === id) ?? wardrobeItem(id, id)),
      archivedAt: null,
      addedAt: '2026-06-02T00:00:00.000Z',
    })),
  };
}

async function installService(page: Page, state: MockState) {
  await page.route('http://localhost:3000/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const method = request.method();
    const body = request.postDataJSON() as any;
    const json = (value: unknown, status = 200) => route.fulfill({
      status, contentType: 'application/json', body: JSON.stringify(value),
    });
    if (method !== 'GET') state.mutations.push({ method, path, body });
    if (method === 'GET') {
      state.gets.push(path);
      if (path === '/users/me') {
        return json({
          id: 'test-user-id',
          email: 'test@anywear.local',
          dailyCredits: 10,
          locationProvider: null,
          locationTimezone: null,
        });
      }
      if (path === '/wardrobe') return json(state.items);
      if (path === '/wardrobe/categories') return json({ categories: ['Top', 'Bottom'] });
      if (path === '/outfits') {
        if ((state.outfitsFailuresRemaining ?? 0) > 0) {
          state.outfitsFailuresRemaining = (state.outfitsFailuresRemaining ?? 0) - 1;
          return json({ message: 'outfits unavailable' }, 500);
        }
        if (state.outfitsGate) await state.outfitsGate;
        return json({ outfits: state.outfits });
      }
      if (path === '/vto/base-photos') return json(state.basePhotos);
      if (path === '/fitting-rooms') {
        if (state.roomsGate) await state.roomsGate;
        if (state.roomsError) return json({ message: 'fitting rooms unavailable' }, 500);
        return json({
          fittingRooms: state.rooms.map((room) => ({
            id: room.id,
            userId: 'test-user-id',
            name: room.name,
            isDefault: room.id === 'room-1',
            itemCount: (state.roomItemsById?.[room.id]
              ?? (room.id === 'room-1' ? state.roomItems : [])).length,
            createdAt: '2026-05-01T00:00:00.000Z',
          })),
        });
      }
      const roomMatch = path.match(/^\/fitting-rooms\/([^/]+)$/);
      if (roomMatch) {
        if (state.roomDetailGate) await state.roomDetailGate;
        return json(roomDetail(state, roomMatch[1]));
      }
      if (path === '/vto/generations') {
        return json({ generations: state.generations, total: state.generations.length, page: 1, limit: 12, nextPage: null });
      }
      const generationMatch = path.match(/^\/vto\/generations\/([^/]+)$/);
      if (generationMatch) {
        const found = state.generations.find((entry) => entry.id === generationMatch[1]) ?? {};
        return json({
          generation_id: generationMatch[1],
          status: found.status ?? 'Complete',
          state_version: 1,
          imageId: found.imageId ?? null,
          url: found.url ?? null,
          urls: found.urls ?? null,
          created_at: found.createdAt ?? '2026-06-01T00:00:00.000Z',
          rating: null,
          error_message: found.status === 'Failed' ? 'Try-on failed' : null,
        });
      }
      return json({ message: 'not mocked: ' + path }, 404);
    }
    if (method === 'POST' && path === '/fitting-rooms') {
      if (state.roomCreateGate) await state.roomCreateGate;
      const created = { id: `room-created-${state.rooms.length + 1}`, name: body?.name ?? 'Untitled Fitting Room' };
      state.rooms.push(created);
      return json({ ...created, userId: 'test-user-id', isDefault: false, itemCount: 0, createdAt: '2026-05-01T00:00:00.000Z' });
    }
    const stageMatch = path.match(/^\/fitting-rooms\/([^/]+)\/items$/);
    if (method === 'POST' && stageMatch) {
      if (state.stageGate) await state.stageGate;
      const failure = state.stageFailures?.shift();
      if (failure === 'refusal') {
        return json({
          error: 'VALIDATION_ERROR',
          message: 'The outfit could not be staged',
          details: { imageLessItemIds: [ITEM_B] },
        }, 400);
      }
      if (failure === 'unknown') return route.abort('failed');
      const ids = Array.isArray(body?.wearable_item_ids) ? body.wearable_item_ids : [];
      for (const id of ids) if (!state.roomItems.includes(id)) state.roomItems.push(id);
      const returned = roomDetail(state, stageMatch[1], state.stageResponseIds);
      if (state.stageResponseItemCount !== undefined) returned.itemCount = state.stageResponseItemCount;
      return json(returned);
    }
    const deleteMatch = path.match(/^\/vto\/generations\/([^/]+)$/);
    if (method === 'DELETE' && deleteMatch) {
      if (state.deleteGate) await state.deleteGate;
      const failure = state.deleteFailures?.shift();
      if (failure === 'conflict' || (state.deleteRefusalsRemaining ?? 0) > 0) {
        if (failure !== 'conflict') state.deleteRefusalsRemaining = (state.deleteRefusalsRemaining ?? 0) - 1;
        return json({ error: 'CONFLICT', message: 'This try-on could not be deleted right now.' }, 409);
      }
      if (failure === 'unknown') return route.abort('failed');
      if (failure === 'retained') {
        state.generations = state.generations.filter((entry) => entry.id !== deleteMatch[1]);
        return json({
          error: 'OBJECT_DELETION_INCOMPLETE',
          message: 'The try-on rows were deleted; background cleanup still owes stored objects.',
          details: { manifest_id: 'manifest-521', retained_key_count: state.deleteRetainedKeyCount ?? 3 },
        }, 502);
      }
      state.generations = state.generations.filter((entry) => entry.id !== deleteMatch[1]);
      return route.fulfill({ status: 204, body: '' });
    }
    if (method === 'POST' && path === '/vto/generations') {
      if (state.generationGate) await state.generationGate;
      return json({ generation_id: 'retried-generation', status: 'Pending' }, 202);
    }
    return json({ message: 'not mocked ' + method + ' ' + path }, 404);
  });
}

async function setupPhone(page: Page, state: MockState) {
  await mockClientBoundaries(page);
  await mockAmplifySession(page);
  await installService(page, state);
}

function historyGeneration(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    createdAt: '2026-06-01T00:00:00.000Z',
    status: 'Complete',
    imageId: `image-${id}`,
    url: `https://example.com/${id}.png`,
    urls: null,
    rating: null,
    promptUsed: null,
    advancedSettings: null,
    items: [member(ITEM_A, 'T-Shirt'), member(ITEM_B, 'Jeans')],
    ...overrides,
  };
}

function eligibleOutfit(id: string, memberIds: string[]) {
  return {
    id,
    userId: 'test-user-id',
    name: 'Weekend Casual',
    wearableItems: memberIds.map((memberId) => member(memberId, memberId === ITEM_B ? 'Jeans' : memberId === ITEM_C ? 'Coat' : 'T-Shirt')),
    createdAt: '2026-05-05T00:00:00.000Z',
  };
}

test.describe('phone Fitting Rooms landing and Fitting Room detail', () => {
  test.use({ hasTouch: true, isMobile: true });

  test('shows Fitting Rooms with the top-left official room switcher, read-only clothes and Start try-on', async ({ page }) => {
    const state = makeState({
      roomItems: [ITEM_A, ITEM_B],
      roomItemsById: { 'room-1': [ITEM_A, ITEM_B], 'room-2': [ITEM_C] },
    });
    state.rooms.push({ id: 'room-2', name: 'A very long second fitting room name that must wrap anywhere' });
    await setupPhone(page, state);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/fitting-room');
    await expect(page.getByRole('heading', { level: 1, name: 'Fitting Rooms', exact: true })).toBeVisible();
    await expect(page.getByTestId('shell-top-row')).toContainText('Fitting Rooms');
    await expect(page.getByRole('navigation', { name: 'Mobile navigation' }).getByRole('link', { name: 'Fitting Room', exact: true })).toBeVisible();
    expect(await page.evaluate(() => matchMedia('(hover: none)').matches)).toBe(true);

    const switcher = page.getByRole('combobox');
    await expect(switcher).toBeVisible();
    await expect(switcher).toHaveAttribute('aria-haspopup', 'listbox');
    await expect(switcher).toHaveAttribute('aria-expanded', 'false');
    await expect(switcher).toHaveAccessibleName('Fitting room: Default Fitting Room');
    await expect(switcher).toContainText('Default Fitting Room');
    const regionFirst = await page.getByTestId('route-region').evaluate((region) => {
      const interactive = [...region.querySelectorAll('a, button, input, select, textarea, [role="combobox"], [role="button"]')]
        .filter((element) => (element as HTMLElement).tabIndex >= 0 && !element.hasAttribute('hidden'));
      return { id: interactive[0]?.id ?? null, role: interactive[0]?.getAttribute('role') ?? null };
    });
    expect(regionFirst).toEqual({ id: 'fitting-room-switcher', role: 'combobox' });

    await expect(page.getByTestId('active-room-name')).toHaveText('Default Fitting Room');
    await expect(page.getByTestId('active-room-count')).toHaveText('2 items');
    await expect(page.getByTestId('room-clothes-grid')).toContainText('T-Shirt');
    await expect(page.getByTestId('room-clothes-grid')).toContainText('Jeans');
    await expect(page.getByTestId('room-clothes-grid').getByRole('button')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Start try-on', exact: true })).toBeEnabled();
    for (const name of ['Rename', 'Delete', 'History', 'View current result', 'Add from Outfit']) {
      await expect(page.getByRole('button', { name, exact: true })).toHaveCount(0);
    }
    const switcherBox = await switcher.boundingBox();
    expect(switcherBox!.width).toBeGreaterThanOrEqual(44);
    expect(switcherBox!.height).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);

    // The switch replaces the whole scope: heading, worded count and clothes
    // change together, with no stale content from the previous room.
    await switcher.click();
    const list = page.getByRole('listbox');
    await expect(list).toBeVisible();
    await expect(list.getByRole('option')).toHaveCount(2);
    const current = list.getByRole('option', { name: 'Default Fitting Room', exact: true });
    const other = list.getByRole('option', { name: 'A very long second fitting room name that must wrap anywhere', exact: true });
    await expect(current).toHaveAttribute('aria-selected', 'true');
    await expect(other).toHaveAttribute('aria-selected', 'false');
    await expect(current.locator('svg')).toHaveCount(1);
    await other.click();
    await expect(switcher).toContainText('A very long second fitting room name that must wrap anywhere');
    await expect(page.getByTestId('active-room-name')).toHaveText('A very long second fitting room name that must wrap anywhere');
    await expect(page.getByTestId('active-room-count')).toHaveText('1 item');
    await expect(page.getByTestId('room-clothes-grid')).toContainText('Coat');
    await expect(page.getByTestId('room-clothes-grid')).not.toContainText('T-Shirt');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);

    await page.getByRole('button', { name: 'Start try-on', exact: true }).click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/1$/);
    await expect(page.getByTestId('wizard-context-label')).toHaveText('Fitting Room');
    await expect(page.getByRole('heading', { level: 1, name: 'A very long second fitting room name that must wrap anywhere', exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { level: 2, name: 'Wardrobe', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Add from Outfit', exact: true })).toHaveCount(1);
  });

  test('keeps New room as the only write, validates inline and selects the new room', async ({ page }) => {
    const state = makeState({ roomItems: [ITEM_A] });
    await setupPhone(page, state);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/fitting-room');
    await expect(page.getByRole('heading', { level: 1, name: 'Fitting Rooms', exact: true })).toBeVisible();
    const mutationsBefore = state.mutations.length;
    const switcher = page.getByRole('combobox');
    await switcher.click();
    await page.getByRole('option', { name: 'Default Fitting Room', exact: true }).click();
    expect(state.mutations).toHaveLength(mutationsBefore);

    await page.getByRole('button', { name: 'New room', exact: true }).click();
    const input = page.getByLabel('Room name', { exact: true });
    await expect(input).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.locator('[data-slot="drawer-content"]')).toHaveCount(0);
    await input.fill('x'.repeat(201));
    await expect(page.getByRole('alert')).toContainText('at most 200 characters');
    await expect(page.getByRole('button', { name: 'Create room', exact: true })).toBeDisabled();
    expect(state.mutations).toHaveLength(mutationsBefore);
    await input.fill('Weekend Edit');
    await expect(page.getByRole('button', { name: 'Create room', exact: true })).toBeEnabled();
    await expect(page.getByText(/Leave the name blank to store it as “Untitled Fitting Room”/)).toBeVisible();
    const createGate = deferred();
    state.roomCreateGate = createGate.promise;
    await page.getByRole('button', { name: 'Create room', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Creating...', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Creating...', exact: true })).toBeDisabled();
    await expect(switcher).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Start try-on', exact: true })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Cancel', exact: true })).toBeDisabled();
    expect(state.mutations.filter((entry) => entry.method === 'POST' && entry.path === '/fitting-rooms')).toHaveLength(1);
    createGate.resolve();
    await expect(switcher).toContainText('Weekend Edit');
    await expect(page.getByTestId('active-room-name')).toHaveText('Weekend Edit');
    await expect(page.getByRole('button', { name: 'Start try-on', exact: true })).toBeEnabled();
    // Viewing, switching and starting cause no write beyond the explicit create.
    await page.getByRole('button', { name: 'Start try-on', exact: true }).click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/1$/);
    expect(state.mutations.filter((entry) => entry.method === 'POST' && entry.path === '/fitting-rooms')).toHaveLength(1);
  });

  test('disables the switcher and Start while the room list is loading', async ({ page }) => {
    const state = makeState();
    const roomsGate = deferred();
    state.roomsGate = roomsGate.promise;
    await setupPhone(page, state);
    await page.goto('/fitting-room');
    await expect(page.getByRole('heading', { level: 1, name: 'Fitting Rooms', exact: true })).toBeVisible();
    await expect(page.getByRole('combobox')).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Start try-on', exact: true })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'New room', exact: true })).toBeEnabled();
    roomsGate.resolve();
    await expect(page.getByRole('combobox')).toBeEnabled();
    await expect(page.getByRole('button', { name: 'Start try-on', exact: true })).toBeEnabled();
  });

  test('shows an error notice and disables the switcher and Start when the room list fails', async ({ page }) => {
    test.setTimeout(30_000);
    const state = makeState();
    state.roomsError = true;
    await setupPhone(page, state);
    await page.goto('/fitting-room');
    await expect(page.getByRole('heading', { level: 1, name: 'Fitting Rooms', exact: true })).toBeVisible();
    await expect(page.getByRole('alert')).toContainText('Your fitting rooms could not be loaded', { timeout: 20_000 });
    await expect(page.getByRole('combobox')).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Start try-on', exact: true })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'New room', exact: true })).toBeEnabled();
  });

  test('a zero-room account keeps New room and disables Start', async ({ page }) => {
    const state = makeState({ rooms: [] });
    await setupPhone(page, state);
    await page.goto('/fitting-room');
    await expect(page.getByRole('heading', { level: 1, name: 'Fitting Rooms', exact: true })).toBeVisible();
    await expect(page.getByRole('combobox')).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Start try-on', exact: true })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'New room', exact: true })).toBeEnabled();
    await expect(page.getByTestId('roomless-state')).toHaveText('Create a fitting room to see its clothes.');
    await expect(page.getByTestId('active-room-name')).toHaveText('No fitting room yet');
    await expect(page.getByTestId('active-room-count')).toHaveText('0 items');
  });
});
test.describe('phone Step-1 Add from Outfit', () => {
  test.use({ hasTouch: true, isMobile: true });
  test('sits once on Step 1 above the wardrobe pieces and stages the chosen outfit without changing ticks', async ({ page }) => {
    const state = makeState({
      outfits: [
        eligibleOutfit('outfit-eligible', [ITEM_B, ITEM_C]),
        { ...eligibleOutfit('outfit-archived', [ITEM_A]), name: 'Archived', wearableItems: [member(ITEM_A, 'T-Shirt', { archivedAt: '2026-01-01T00:00:00.000Z' })] },
        { ...eligibleOutfit('outfit-zero', []), name: 'Zero', wearableItems: [] },
        { ...eligibleOutfit('outfit-six', [ITEM_A, ITEM_B, ITEM_C, ITEM_A + '4', ITEM_A + '5', ITEM_A + '6']), name: 'Six', wearableItems: Array.from({ length: 6 }, (_, index) => member(`m-${index}`, `Piece ${index + 1}`)) },
        { ...eligibleOutfit('outfit-imageless', [ITEM_A]), name: 'No image', wearableItems: [member(ITEM_A, 'T-Shirt', { images: [] })] },
        { ...eligibleOutfit('outfit-duplicate', [ITEM_A]), name: 'Duplicate', wearableItems: [member(ITEM_A, 'T-Shirt'), member(ITEM_A, 'T-Shirt')] },
      ],
    });
    await setupPhone(page, state);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/fitting-room');
    expect(await page.evaluate(() => matchMedia('(hover: none)').matches)).toBe(true);
    await page.getByRole('button', { name: 'Start try-on', exact: true }).click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/1$/);
    await expect(page.getByTestId('wizard-context-label')).toHaveText('Fitting Room');
    await expect(page.getByRole('heading', { level: 1, name: 'Default Fitting Room', exact: true })).toBeVisible();
    const next1 = page.getByRole('button', { name: 'Next: To try on', exact: true });
    await expect(next1).toBeEnabled();
    await expect(page.getByText('Stage pieces here, or choose a saved outfit with Add from Outfit above.', { exact: true })).toBeVisible();
    const addButton = page.getByRole('button', { name: 'Add from Outfit', exact: true });
    await expect(addButton).toHaveCount(1);
    await expect(addButton).toBeVisible();
    const addBox = await addButton.boundingBox();
    expect(addBox!.height).toBeGreaterThanOrEqual(44);
    const description = page.getByText(/Every piece you own/);
    const descriptionBox = await description.boundingBox();
    expect(addBox!.y).toBeGreaterThan(descriptionBox!.y);
    const pieces = page.getByRole('group', { name: 'Wardrobe pieces' });
    expect(addBox!.y).toBeLessThan((await pieces.boundingBox())!.y);
    expect(await page.evaluate(() => {
      const button = document.querySelector('[data-testid="add-from-outfit"]')!;
      const grid = document.querySelector('[data-testid="room-wardrobe-grid"]')!;
      return Boolean(button.compareDocumentPosition(grid) & Node.DOCUMENT_POSITION_FOLLOWING);
    })).toBe(true);

    // Step 2 no longer offers the control; its 1–5 tick gate is unchanged.
    await next1.click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/2$/);
    await expect(page.getByRole('button', { name: 'Add from Outfit', exact: true })).toHaveCount(0);
    const next2 = page.getByRole('button', { name: 'Next: Choose base photo', exact: true });
    await expect(next2).toBeDisabled();
    await expect(page.getByText('Nothing is staged yet. Return to Step 1 to stage pieces or use Add from Outfit there.', { exact: true })).toBeVisible();
    await page.getByTestId('top-row-back').click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/1$/);
    await expect(addButton).toBeVisible();
    await addButton.click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/1\/add-from-outfit$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Add from Outfit', exact: true })).toBeVisible();
    await expect(page.getByTestId('shell-top-row')).toContainText('Fitting Room');
    await expect(page.getByTestId('shell-top-row')).not.toContainText('Step');
    await expect(page.getByRole('heading', { level: 1, name: 'Default Fitting Room', exact: true })).toHaveCount(0);
    await expect(page.getByTestId('top-row-back')).toHaveAccessibleName('Back');
    await expect(page.getByTestId('top-row-back')).toHaveText('');
    await expect(page.getByRole('navigation', { name: 'Mobile navigation' }).getByRole('link', { name: 'Fitting Room', exact: true })).toHaveAttribute('aria-current', 'location');
    await expect(page.getByText(
      'Adds the selected pieces to this room. Your current try-on choices stay unchanged and added pieces remain unticked.',
      { exact: true },
    )).toBeVisible();
    await expect(page.getByRole('button', { name: 'Add', exact: true })).toBeDisabled();

    // Read-only chooser: loading settled, every row stays visible with its reason.
    const group = page.getByRole('group', { name: 'Saved outfits', exact: true });
    await expect(group).toBeVisible();
    await expect(group.getByRole('checkbox').first()).toHaveAttribute('aria-checked', 'false');
    await expect(group.getByRole('checkbox')).toHaveCount(6);
    await expect(page.getByRole('radiogroup')).toHaveCount(0);
    await expect(page.getByText(/Select all/i)).toHaveCount(0);
    await expect(page.getByTestId('add-from-outfit-option-outfit-archived')).toContainText('archived');
    await expect(page.getByTestId('add-from-outfit-option-outfit-zero')).toContainText('no pieces');
    await expect(page.getByTestId('add-from-outfit-option-outfit-six')).toContainText('more than 5');
    await expect(page.getByTestId('add-from-outfit-option-outfit-imageless')).toContainText('no image');
    await expect(page.getByTestId('add-from-outfit-option-outfit-duplicate')).toContainText('more than once');
    for (const id of ['outfit-archived', 'outfit-zero', 'outfit-six', 'outfit-imageless', 'outfit-duplicate']) {
      await expect(page.getByTestId(`add-from-outfit-option-${id}`).getByRole('checkbox')).toHaveAttribute('aria-disabled', 'true');
    }
    const add = page.getByRole('button', { name: 'Add', exact: true });
    await expect(add).toBeDisabled();
    expect(state.mutations).toEqual([]);

    // Cancel makes zero writes and pops once back to the invoking Step 1.
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/1$/);
    expect(state.mutations).toEqual([]);
    await expect(page.getByRole('button', { name: 'Next: To try on', exact: true })).toBeEnabled();

    // Choose the eligible outfit and Add: one whole-batch POST, additive staging, no tick change.
    await page.getByRole('button', { name: 'Add from Outfit', exact: true }).click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/1\/add-from-outfit$/);
    const eligible = page.getByTestId('add-from-outfit-option-outfit-eligible').getByRole('checkbox');
    await expect(eligible).toHaveAccessibleName('Weekend Casual, 2 items, available, not selected');
    await eligible.click();
    await expect(page.getByRole('button', { name: 'Add', exact: true })).toBeEnabled();
    const optionBox = await eligible.boundingBox();
    expect(optionBox!.width).toBeGreaterThanOrEqual(44);
    expect(optionBox!.height).toBeGreaterThanOrEqual(44);
    const wholeRow = await page.getByTestId('add-from-outfit-option-outfit-eligible').locator('label').boundingBox();
    expect(wholeRow!.width).toBeGreaterThanOrEqual(44);
    expect(wholeRow!.height).toBeGreaterThanOrEqual(44);
    await expect(page.getByTestId('add-from-outfit-option-outfit-eligible')).toContainText('Selected');
    await expect(page.getByTestId('add-from-outfit-option-outfit-eligible').locator('svg.lucide-check')).not.toHaveCount(0);
    await expect(page.getByTestId('add-from-outfit-summary')).toContainText('1 outfit checked · 2 unique pieces');
    expect(state.mutations).toEqual([]);
    const getsBeforeAdd = state.gets.length;
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/1$/);
    expect(state.mutations).toHaveLength(1);
    expect(state.mutations[0]).toEqual({
      method: 'POST',
      path: '/fitting-rooms/room-1/items',
      body: { wearable_item_ids: [ITEM_B, ITEM_C] },
    });
    expect(state.roomItems).toEqual([ITEM_B, ITEM_C]);
    await expect(page.getByTestId('add-from-outfit')).toBeFocused();
    await expect(page.getByText(
      'The room now shows 2 of 2 selected pieces from “Weekend Casual”. Your current try-on choices are unchanged.',
      { exact: true },
    )).toBeVisible();
    await page.waitForTimeout(100);
    expect(state.gets.slice(getsBeforeAdd).filter((path) => (
      path === '/fitting-rooms' || path === '/fitting-rooms/room-1' || path === '/outfits'
    ))).toEqual([]);
    expect(await page.evaluate(async () => {
      const session = await import('/src/mobile/fittingRoomSession.ts');
      const draft = session.getFittingRoomSession().draft;
      return {
        tickedIds: draft?.tickedIds,
        chosenBasePhotoId: draft?.chosenBasePhotoId,
        prompt: draft?.prompt,
        tryItOn: draft?.tryItOn,
        step: draft?.step,
      };
    })).toEqual({
      tickedIds: [],
      chosenBasePhotoId: null,
      prompt: '',
      tryItOn: true,
      step: 1,
    });

    // New pieces stay unticked on Step 2; manual ticks and the 1–5 gate still work.
    await page.getByRole('button', { name: 'Next: To try on', exact: true }).click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/2$/);
    await expect(page.getByRole('button', { name: 'Select Jeans', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Select Coat', exact: true })).toBeVisible();
    await expect(page.getByTestId('to-try-on-counter')).toHaveText('0 / 5');
    await expect(page.getByRole('button', { name: 'Next: Choose base photo', exact: true })).toBeDisabled();
    await page.getByRole('button', { name: 'Select Jeans', exact: true }).click();
    await expect(page.getByTestId('to-try-on-counter')).toHaveText('1 / 5');
    await expect(page.getByRole('button', { name: 'Selected Jeans', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Next: Choose base photo', exact: true })).toBeEnabled();
    expect(state.mutations.filter((entry) => entry.method === 'POST' && entry.path === '/vto/generations')).toHaveLength(0);
  });
});

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

test.describe('phone Step-1 Add from Outfit — commit guards and failure reconciliation', () => {
  test.use({ hasTouch: true, isMobile: true });
  async function openChooserWithEligibleOutfit(page: Page) {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/fitting-room');
    await page.getByRole('button', { name: 'Start try-on', exact: true }).click();
    await page.getByRole('button', { name: 'Add from Outfit', exact: true }).click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/1\/add-from-outfit$/);
    await page.getByRole('checkbox', { name: 'Weekend Casual, 2 items, available, not selected', exact: true }).click();
  }

  test('holds Adding… and blocks duplicate Add, Cancel and route leaving until the captured commit settles', async ({ page }) => {
    const state = makeState({ roomItems: [ITEM_A], outfits: [eligibleOutfit('outfit-eligible', [ITEM_B, ITEM_C])] });
    await setupPhone(page, state);
    await openChooserWithEligibleOutfit(page);
    const stageGate = deferred();
    state.stageGate = stageGate.promise;
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    const adding = page.getByRole('button', { name: 'Adding…', exact: true });
    await expect(adding).toBeVisible();
    await expect(adding).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Cancel', exact: true })).toBeDisabled();
    await expect(page.getByRole('checkbox', { name: /^Weekend Casual/ })).toHaveAttribute('aria-disabled', 'true');
    await adding.dispatchEvent('click');
    await page.getByTestId('top-row-back').click();
    await page.getByRole('navigation', { name: 'Mobile navigation' }).getByRole('link', { name: 'Wardrobe', exact: true }).click();
    await page.waitForTimeout(150);
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/1\/add-from-outfit$/);
    expect(state.mutations.filter((entry) => entry.method === 'POST' && entry.path === '/fitting-rooms/room-1/items')).toHaveLength(1);
    stageGate.resolve();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/1$/);
    expect(state.mutations.filter((entry) => entry.method === 'POST' && entry.path === '/fitting-rooms/room-1/items')).toHaveLength(1);
    expect(state.mutations.find((entry) => entry.method === 'POST' && entry.path === '/fitting-rooms/room-1/items')?.body)
      .toEqual({ wearable_item_ids: [ITEM_B, ITEM_C] });
    await expect(page.getByTestId('add-from-outfit')).toBeFocused();
    await page.getByRole('button', { name: 'Next: To try on', exact: true }).click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/2$/);
    await expect(page.getByRole('button', { name: 'Select Jeans', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Select T-Shirt', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Select Coat', exact: true })).toBeVisible();
    await expect(page.getByTestId('to-try-on-counter')).toHaveText('0 / 5');
    expect(state.roomItems).toEqual([ITEM_A, ITEM_B, ITEM_C]);
  });

  test('keeps Add in Adding… with controls disabled while an unknown outcome reconciles, then permits an intentional retry', async ({ page }) => {
    const state = makeState({ outfits: [eligibleOutfit('outfit-eligible', [ITEM_B, ITEM_C])] });
    await setupPhone(page, state);
    await openChooserWithEligibleOutfit(page);
    const reconcileGate = deferred();
    state.roomDetailGate = reconcileGate.promise;
    state.stageFailures = ['unknown'];
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    const adding = page.getByRole('button', { name: 'Adding…', exact: true });
    await expect(adding).toBeVisible();
    await expect(page.getByRole('alert').filter({ hasText: 'We could not confirm whether your selection was added.' })).toBeVisible();
    await page.waitForTimeout(250);
    // The authoritative captured-room/outfits reconciliation has not settled:
    // the attempted commit still owns the claim, so the UI stays Adding…/disabled.
    await expect(adding).toBeVisible();
    await expect(adding).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Cancel', exact: true })).toBeDisabled();
    await expect(page.getByRole('checkbox', { name: /^Weekend Casual/ })).toHaveAttribute('aria-disabled', 'true');
    await adding.dispatchEvent('click');
    expect(state.mutations.filter((entry) => entry.method === 'POST' && entry.path === '/fitting-rooms/room-1/items')).toHaveLength(1);
    expect(state.roomItems).toEqual([]);
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/1\/add-from-outfit$/);

    reconcileGate.resolve();
    await expect(page.getByRole('button', { name: 'Add', exact: true })).toBeEnabled();
    await expect(page.getByRole('button', { name: 'Cancel', exact: true })).toBeEnabled();
    await expect(page.getByRole('checkbox', { name: /^Weekend Casual/ })).not.toHaveAttribute('aria-disabled', 'true');
    expect(state.roomItems).toEqual([]);
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/1$/);
    expect(state.roomItems).toEqual([ITEM_B, ITEM_C]);
    expect(state.mutations.filter((entry) => entry.method === 'POST' && entry.path === '/fitting-rooms/room-1/items')).toHaveLength(2);
    await page.getByRole('button', { name: 'Next: To try on', exact: true }).click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/2$/);
    await expect(page.getByRole('button', { name: 'Select Jeans', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Select Coat', exact: true })).toBeVisible();
    await expect(page.getByTestId('to-try-on-counter')).toHaveText('0 / 5');
  });

  test('a definitive refusal keeps ticked T-Shirt, chooser selection and staged pieces; a later eligible Add stays additive without changing ticks', async ({ page }) => {
    const state = makeState({ roomItems: [ITEM_A], outfits: [eligibleOutfit('outfit-eligible', [ITEM_B, ITEM_C])] });
    await setupPhone(page, state);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/fitting-room');
    await page.getByRole('button', { name: 'Start try-on', exact: true }).click();
    await page.getByRole('button', { name: 'Next: To try on', exact: true }).click();
    await page.getByRole('button', { name: 'Select T-Shirt', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Selected T-Shirt', exact: true })).toBeVisible();
    await expect(page.getByTestId('to-try-on-counter')).toHaveText('1 / 5');
    await page.getByTestId('top-row-back').click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/1$/);
    await page.getByRole('button', { name: 'Add from Outfit', exact: true }).click();
    await page.getByRole('checkbox', { name: 'Weekend Casual, 2 items, available, not selected', exact: true }).click();
    state.stageFailures = ['refusal'];
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/1\/add-from-outfit$/);
    await expect(page.getByRole('alert').filter({ hasText: 'Nothing was added' })).toContainText('1 piece has no image yet');
    await expect(page.getByRole('alert').filter({ hasText: 'Nothing was added' })).toContainText('Your staged pieces and current selection are unchanged.');
    await expect(page.getByRole('checkbox', { name: /^Weekend Casual/ })).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByRole('button', { name: 'Add', exact: true })).toBeEnabled();
    expect(state.roomItems).toEqual([ITEM_A]);
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/1$/);
    expect(state.roomItems).toEqual([ITEM_A, ITEM_B, ITEM_C]);
    const posts = state.mutations.filter((entry) => entry.method === 'POST' && entry.path === '/fitting-rooms/room-1/items');
    expect(posts).toHaveLength(2);
    expect(posts.map((entry) => entry.body)).toEqual([
      { wearable_item_ids: [ITEM_B, ITEM_C] },
      { wearable_item_ids: [ITEM_B, ITEM_C] },
    ]);
    await page.getByRole('button', { name: 'Next: To try on', exact: true }).click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/2$/);
    await expect(page.getByTestId('to-try-on-counter')).toHaveText('1 / 5');
    await expect(page.getByRole('button', { name: 'Selected T-Shirt', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Select Jeans', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Select Coat', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Remove T-Shirt from try on', exact: true })).toBeVisible();
  });

  test('a stale completion with a changed tick revision updates neither ticks, navigation nor notice', async ({ page }) => {
    const state = makeState({ outfits: [eligibleOutfit('outfit-eligible', [ITEM_B, ITEM_C])] });
    await setupPhone(page, state);
    await openChooserWithEligibleOutfit(page);
    const stageGate = deferred();
    state.stageGate = stageGate.promise;
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Adding…', exact: true })).toBeVisible();
    await page.evaluate(async () => {
      const session = await import('/src/mobile/fittingRoomSession.ts');
      session.setWizardTicks(['item-a']);
    });
    const getsBeforeResolve = state.gets.length;
    stageGate.resolve();
    await page.waitForTimeout(300);
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/1\/add-from-outfit$/);
    const draft = await page.evaluate(async () => {
      const session = await import('/src/mobile/fittingRoomSession.ts');
      const current = session.getFittingRoomSession().draft;
      return { tickedIds: current?.tickedIds, notice: current?.notice, step: current?.step };
    });
    expect(draft).toEqual({ tickedIds: ['item-a'], notice: null, step: 1 });
    expect(state.roomItems).toEqual([ITEM_B, ITEM_C]);
    expect(state.gets.slice(getsBeforeResolve).filter((path) => (
      path === '/fitting-rooms' || path === '/fitting-rooms/room-1' || path === '/outfits'
    ))).toEqual([]);
    await expect(page.getByRole('button', { name: 'Add', exact: true })).toBeEnabled();
  });
});

test.describe('desktop Step-1 Add from Outfit AppDialog', () => {
  async function openDesktopDetail(page: Page) {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/fitting-room');
    await expect(page.getByRole('heading', { level: 1, name: 'Fitting Rooms', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Start try-on', exact: true }).click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard$/);
    await expect(page.getByTestId('detail-context-label')).toHaveText('Fitting Room');
    await expect(page.getByRole('heading', { level: 1, name: 'Default Fitting Room', exact: true })).toBeVisible();
  }

  test('opens the official Dialog from the Step-1 button; loading, failure, Try again, empty and name fallback all stay in-Dialog', async ({ page }) => {
    const state = makeState({
      outfits: [
        eligibleOutfit('outfit-eligible', [ITEM_B, ITEM_C]),
        { ...eligibleOutfit('outfit-unnamed', [ITEM_A]), name: null },
        { ...eligibleOutfit('outfit-zero', []), wearableItems: [] },
      ],
    });
    await setupPhone(page, state);
    await openDesktopDetail(page);
    const opener = page.getByRole('button', { name: 'Add from Outfit', exact: true });
    await expect(opener).toHaveCount(1);
    await expect(opener).toBeVisible();
    const description = page.getByText(/Every piece you own/);
    const openerBox = await opener.boundingBox();
    expect(openerBox!.y).toBeGreaterThan((await description.boundingBox())!.y);
    await expect(page.getByRole('region', { name: 'To try on' }).getByRole('button', { name: 'Add from Outfit', exact: true })).toHaveCount(0);
    expect(await page.evaluate(() => {
      const button = document.querySelector('[data-testid="add-from-outfit"]')!;
      const descriptionParagraph = [...document.querySelectorAll('p')]
        .find((p) => p.textContent?.includes('Every piece you own'))!;
      const pieces = document.querySelector('[data-testid="room-wardrobe-grid"]')!;
      return {
        afterDescription: Boolean(descriptionParagraph.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING),
        beforePieces: Boolean(button.compareDocumentPosition(pieces) & Node.DOCUMENT_POSITION_FOLLOWING),
      };
    })).toEqual({ afterDescription: true, beforePieces: true });
    expect(await page.evaluate(() => document.querySelectorAll('[role="dialog"]').length)).toBe(0);

    const loadingGate = deferred();
    state.outfitsGate = loadingGate.promise;
    await opener.focus();
    await expect(opener).toBeFocused();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Add from Outfit', exact: true });
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAttribute('data-slot', 'dialog-content');
    await expect(dialog).toContainText(
      'Adds the selected pieces to this room. Your current try-on choices stay unchanged and added pieces remain unticked.',
    );
    await expect(dialog.getByText('Loading outfits…')).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Add', exact: true })).toBeDisabled();
    loadingGate.resolve();
    await expect(dialog.getByRole('checkbox', { name: 'Weekend Casual, 2 items, available, not selected' })).toBeVisible();
    await expect(dialog.getByRole('checkbox', {
      name: 'Outfit 1 of 1, Untitled Outfit, 1 item, available, not selected',
    })).toBeVisible();
    await expect(dialog.getByTestId('add-from-outfit-option-outfit-zero')).toContainText('no pieces');
    await expect(dialog.getByTestId('add-from-outfit-option-outfit-zero').getByRole('checkbox')).toHaveAttribute('aria-disabled', 'true');
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);

    // A warm failed read keeps the last successfully rendered rows and allows a retry.
    state.outfitsFailuresRemaining = 1;
    await opener.focus();
    await page.keyboard.press('Space');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('alert')).toContainText('We could not refresh your outfits. Showing the last loaded list.');
    await expect(dialog.getByText('No outfits yet.')).toHaveCount(0);
    await expect(dialog.getByRole('checkbox', { name: 'Weekend Casual, 2 items, available, not selected' })).toBeVisible();
    await expect(dialog.getByRole('checkbox', {
      name: 'Outfit 1 of 1, Untitled Outfit, 1 item, available, not selected',
    })).toBeVisible();
    await dialog.getByRole('button', { name: 'Try again', exact: true }).click();
    await expect(dialog.getByRole('alert')).toHaveCount(0);
    await expect(dialog.getByRole('checkbox', { name: 'Weekend Casual, 2 items, available, not selected' })).toBeVisible();

    const weekend = dialog.getByTestId('add-from-outfit-option-outfit-eligible').getByRole('checkbox');
    await weekend.focus();
    await page.keyboard.press('Space');
    await expect(weekend).toHaveAttribute('aria-checked', 'true');
    const getsBeforeAdd = state.gets.length;
    await dialog.getByRole('button', { name: 'Add', exact: true }).focus();
    await page.keyboard.press('Enter');
    await expect(dialog).toHaveCount(0);
    expect(state.roomItems).toEqual([ITEM_B, ITEM_C]);
    expect(state.mutations.filter((entry) => entry.method === 'POST' && entry.path === '/fitting-rooms/room-1/items')).toHaveLength(1);
    await expect(page.getByRole('button', { name: 'Select Jeans', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Select Coat', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Selected Jeans', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Add from Outfit', exact: true })).toBeFocused();
    await expect(page.getByText(
      'The room now shows 2 of 2 selected pieces from “Weekend Casual”. Your current try-on choices are unchanged.',
      { exact: true },
    )).toBeVisible();
    await page.waitForTimeout(100);
    expect(state.gets.slice(getsBeforeAdd).filter((path) => (
      path === '/fitting-rooms' || path === '/fitting-rooms/room-1' || path === '/outfits'
    ))).toEqual([]);
  });

  test('shows the empty explanation and keeps add disabled', async ({ page }) => {
    const state = makeState({ outfits: [] });
    await setupPhone(page, state);
    await openDesktopDetail(page);
    await page.getByRole('button', { name: 'Add from Outfit', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Add from Outfit', exact: true });
    await expect(dialog.getByText('No outfits yet.')).toBeVisible();
    await expect(dialog.getByText(/Save outfit/)).toBeVisible();
    await expect(dialog.getByText(/Compose/)).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Add', exact: true })).toBeDisabled();
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(dialog).toHaveCount(0);
  });

  test('holds Adding… and blocks Escape/dismissal through an unknown outcome until the captured-room reconciliation settles', async ({ page }) => {
    const state = makeState({ outfits: [eligibleOutfit('outfit-eligible', [ITEM_B, ITEM_C])] });
    await setupPhone(page, state);
    await openDesktopDetail(page);
    await page.getByRole('button', { name: 'Add from Outfit', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Add from Outfit', exact: true });
    await dialog.getByRole('checkbox', { name: 'Weekend Casual, 2 items, available, not selected' }).click();
    const reconcileGate = deferred();
    state.roomDetailGate = reconcileGate.promise;
    state.stageFailures = ['unknown'];
    await dialog.getByRole('button', { name: 'Add', exact: true }).click();
    const adding = dialog.getByRole('button', { name: 'Adding…', exact: true });
    await expect(adding).toBeVisible();
    await expect(adding).toBeDisabled();
    await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toBeDisabled();
    await expect(dialog.getByRole('checkbox', { name: /^Weekend Casual/ })).toHaveAttribute('aria-disabled', 'true');
    await expect(dialog.getByRole('alert')).toContainText('We could not confirm whether your selection was added.');
    await page.keyboard.press('Escape');
    await page.mouse.click(4, 4);
    await adding.dispatchEvent('click');
    await page.waitForTimeout(200);
    await expect(dialog).toBeVisible();
    await expect(adding).toBeVisible();
    await expect(adding).toBeDisabled();
    expect(state.mutations.filter((entry) => entry.method === 'POST' && entry.path === '/fitting-rooms/room-1/items')).toHaveLength(1);
    reconcileGate.resolve();
    await expect(dialog.getByRole('button', { name: 'Add', exact: true })).toBeEnabled();
    await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toBeEnabled();
    await expect(dialog.getByRole('checkbox', { name: 'Weekend Casual, 2 items, available, selected' })).toHaveAttribute('aria-checked', 'true');
    await dialog.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    expect(state.roomItems).toEqual([ITEM_B, ITEM_C]);
    expect(state.mutations.filter((entry) => entry.method === 'POST' && entry.path === '/fitting-rooms/room-1/items')).toHaveLength(2);
    await expect(page.getByText(
      'The room now shows 2 of 2 selected pieces from “Weekend Casual”. Your current try-on choices are unchanged.',
      { exact: true },
    )).toBeVisible();
    await expect(page.getByRole('button', { name: 'Select Jeans', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Selected Jeans', exact: true })).toHaveCount(0);
  });
});

test.describe('desktop Wardrobe three TabsList geometry', () => {
  for (const viewport of [{ width: 1440, height: 900 }, { width: 768, height: 900 }]) {
    test(`measures the 32px, 14/20px, single-line, natural-width tabs with descender clearance at ${viewport.width}`, async ({ page }) => {
      const state = makeState();
      await setupPhone(page, state);
      await page.setViewportSize(viewport);
      await page.goto('/wardrobe');
      await expect(page.getByRole('heading', { level: 1, name: 'Wardrobe', exact: true })).toBeVisible();
      const tablist = page.getByRole('tablist');
      await expect(tablist).toHaveCount(1);
      await expect(page.getByTestId('shell-top-row').getByRole('tablist')).toHaveCount(0);
      await expect(page.getByTestId('shell-top-row')).toContainText('Wardrobe');
      await expect(page.getByText('Ask Stylist', { exact: true })).toHaveCount(0);
      await page.evaluate(() => document.fonts.ready);

      const measured = await tablist.evaluate((element) => {
        const tabs = Array.from(element.querySelectorAll('[role="tab"]')) as HTMLElement[];
        const rect = (target: Element) => {
          const box = target.getBoundingClientRect();
          return { x: box.x, y: box.y, width: box.width, height: box.height, right: box.right, bottom: box.bottom };
        };
        const listStyle = getComputedStyle(element);
        return {
          list: {
            ...rect(element),
            background: listStyle.backgroundColor,
            border: listStyle.borderTopWidth,
            boxShadow: listStyle.boxShadow,
            gap: listStyle.columnGap,
            padding: listStyle.paddingTop + ' ' + listStyle.paddingLeft,
          },
          tabs: tabs.map((tab) => {
            const style = getComputedStyle(tab);
            const after = getComputedStyle(tab, '::after');
            const range = document.createRange();
            range.selectNodeContents(tab);
            const ink = range.getBoundingClientRect();
            const box = tab.getBoundingClientRect();
            return {
              text: tab.textContent,
              ...rect(tab),
              fontSize: style.fontSize,
              lineHeight: style.lineHeight,
              whiteSpace: style.whiteSpace,
              fontWeight: style.fontWeight,
              decoration: style.textDecorationLine,
              background: style.backgroundColor,
              border: style.borderTopWidth,
              boxShadow: style.boxShadow,
              scrollWidth: tab.scrollWidth,
              clientWidth: tab.clientWidth,
              scrollHeight: tab.scrollHeight,
              clientHeight: tab.clientHeight,
              inkBottom: ink.bottom,
              inkHeight: ink.height,
              clearance: box.bottom - 3 - ink.bottom,
              afterOpacity: after.opacity,
              afterHeight: after.height,
              afterWidth: after.width,
              afterBottom: after.bottom,
              afterRadius: after.borderRadius,
              afterBackground: after.backgroundColor,
              color: style.color,
            };
          }),
        };
      });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      {
        expect(measured.list.height).toBe(32);
        expect(measured.list.padding).toBe('0px 0px');
        expect(measured.list.background).toBe('rgba(0, 0, 0, 0)');
        expect(measured.list.border).toBe('0px');
        expect(measured.list.boxShadow === 'none'
          || /^(?:rgba\(0, 0, 0, 0\) 0px 0px 0px 0px(?:, )?)+$/.test(measured.list.boxShadow)).toBe(true);
        expect(measured.tabs.map((tab) => tab.text)).toEqual(['Active', 'Storage Box', 'My Outfits']);
        const widths = measured.tabs.map((tab) => tab.width);
        expect(new Set(widths.map((width) => Math.round(width))).size).toBeGreaterThan(1);
        expect(Math.abs(measured.list.width - (widths.reduce((sum, width) => sum + width, 0) + 2 * parseFloat(measured.list.gap)))).toBeLessThan(1.5);
        expect(measured.list.width).toBeLessThan(viewport.width - 60);
        for (const [index, tab] of measured.tabs.entries()) {
          expect(tab.height, `${tab.text}: height`).toBe(32);
          expect(tab.fontSize, `${tab.text}: font size`).toBe('14px');
          expect(tab.lineHeight, `${tab.text}: line height`).toBe('20px');
          expect(tab.whiteSpace, `${tab.text}: single line`).toBe('nowrap');
          expect(tab.scrollHeight, `${tab.text}: no vertical clip`).toBeLessThanOrEqual(tab.clientHeight);
          expect(tab.scrollWidth, `${tab.text}: no horizontal clip`).toBeLessThanOrEqual(tab.clientWidth);
          expect(tab.inkHeight, `${tab.text}: one text line`).toBeLessThan(24);
          expect(tab.clearance, `${tab.text}: descender clearance to the bar`).toBeGreaterThanOrEqual(2);
          expect(tab.fontWeight, `${tab.text}: selected is 700`).toBe(index === 0 ? '700' : '500');
          expect(tab.decoration, `${tab.text}: no underline`).toBe('none');
          expect(tab.background, `${tab.text}: transparent`).toBe('rgba(0, 0, 0, 0)');
          expect(tab.border, `${tab.text}: borderless`).toBe('0px');
          expect(tab.boxShadow === 'none'
            || /^(?:rgba\(0, 0, 0, 0\) 0px 0px 0px 0px(?:, )?)+$/.test(tab.boxShadow)).toBe(true);
          expect(tab.afterHeight).toBe('3px');
          expect(Math.abs(parseFloat(tab.afterWidth) - tab.width)).toBeLessThan(1);
          expect(tab.afterBottom).toBe('0px');
          expect(tab.afterRadius).toBe('0px');
          expect(tab.afterOpacity).toBe(index === 0 ? '1' : '0');
          if (index === 0) expect(tab.afterBackground).toBe(tab.color);
        }
      }
    });
  }
});

test.describe('desktop Wardrobe Tabs keyboard navigation', () => {
  for (const viewport of [{ width: 1440, height: 900 }, { width: 768, height: 900 }]) {
    test(`ArrowRight/End/Space/ArrowLeft/Home/Enter drive the real Base UI Tabs at desktop ${viewport.width}`, async ({ page }) => {
      const state = makeState();
      await setupPhone(page, state);
      await page.setViewportSize(viewport);
      await page.goto('/wardrobe');
      const active = page.getByRole('tab', { name: 'Active', exact: true });
      const storage = page.getByRole('tab', { name: 'Storage Box', exact: true });
      const outfits = page.getByRole('tab', { name: 'My Outfits', exact: true });
      await expect(active).toHaveAttribute('aria-selected', 'true');
      await expect(active).toHaveAttribute('tabindex', '0');
      await expect(storage).toHaveAttribute('tabindex', '-1');

      await active.focus();
      await expect(active).toBeFocused();
      await page.keyboard.press('ArrowRight');
      // Roving focus moves without selecting (activateOnFocus is false).
      await expect(storage).toBeFocused();
      await expect(active).toHaveAttribute('aria-selected', 'true');
      await expect(storage).toHaveAttribute('aria-selected', 'false');
      await page.keyboard.press('Enter');
      await expect(storage).toHaveAttribute('aria-selected', 'true');
      await expect(active).toHaveAttribute('aria-selected', 'false');
      await expect(page.getByRole('tabpanel')).toHaveAccessibleName('Storage Box');

      await page.keyboard.press('End');
      await expect(outfits).toBeFocused();
      await expect(outfits).toHaveAttribute('aria-selected', 'false');
      await page.keyboard.press('Space');
      await expect(outfits).toHaveAttribute('aria-selected', 'true');
      await expect(storage).toHaveAttribute('aria-selected', 'false');
      await expect(page.getByRole('tabpanel')).toHaveAccessibleName('My Outfits');

      await page.keyboard.press('ArrowLeft');
      await expect(storage).toBeFocused();
      await expect(outfits).toHaveAttribute('aria-selected', 'true');
      await page.keyboard.press('Home');
      await expect(active).toBeFocused();
      await page.keyboard.press('Space');
      await expect(active).toHaveAttribute('aria-selected', 'true');
      await expect(storage).toBeVisible();
      await expect(outfits).toBeVisible();
      await expect(page.getByRole('tabpanel')).toHaveAccessibleName('Active');
      await page.keyboard.press('Tab');
      await expect(active).not.toBeFocused();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    });
  }
});

test.describe('desktop Wardrobe tabs and pending confirmation', () => {
  test('an open delete confirmation keeps blocking a pointer tab switch; closing it restores normal switching', async ({ page }) => {
    const state = makeState();
    await setupPhone(page, state);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/wardrobe');
    // CSS locators keep observing the tabs while the modal marks outside
    // content aria-hidden; a role query would intentionally miss them.
    const active = page.locator('[role="tab"]').filter({ hasText: /^Active$/ });
    const storage = page.locator('[role="tab"]').filter({ hasText: /^Storage Box$/ });
    await expect(active).toHaveAttribute('aria-selected', 'true');
    await storage.click();
    await expect(storage).toHaveAttribute('aria-selected', 'true');
    await page.getByRole('button', { name: 'Delete T-Shirt permanently', exact: true }).click();
    const confirmation = page.getByRole('dialog', { name: 'Delete this item permanently?' });
    await expect(confirmation).toBeVisible();
    await expect(active).toHaveAttribute('aria-selected', 'false');

    // A real pointer click at the tab's centre hits the official modal overlay:
    // it dismisses the pending confirmation (Cancel semantics) and never reaches
    // the tab, so the Storage Box panel stays selected.
    const activeBox = await active.boundingBox();
    await page.mouse.click(activeBox!.x + activeBox!.width / 2, activeBox!.y + activeBox!.height / 2);
    await expect(confirmation).toHaveCount(0);
    await expect(active).toHaveAttribute('aria-selected', 'false');
    await expect(storage).toHaveAttribute('aria-selected', 'true');
    await active.click();
    await expect(active).toHaveAttribute('aria-selected', 'true');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
});

test.describe('phone Step-1 Add from Outfit with accepted polling', () => {
  test.use({ hasTouch: true, isMobile: true });
  test('an accepted Pending generation keeps polling without locking the Add from Outfit commit path', async ({ page }) => {
    const state = makeState({
      roomItems: [ITEM_A],
      outfits: [eligibleOutfit('outfit-eligible', [ITEM_B, ITEM_C])],
      generations: [historyGeneration('polling-gen', { status: 'Pending' })],
    });
    await setupPhone(page, state);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/fitting-room');
    await page.evaluate(async () => {
      const session = await import('/src/mobile/fittingRoomSession.ts');
      session.acceptWizardGeneration('polling-gen', { base_photo_id: 'base-photo-1', wearable_item_ids: ['item-a'] });
    });
    await expect(page.getByRole('button', { name: 'View current result', exact: true })).toHaveCount(0);
    await page.getByRole('button', { name: 'Start try-on', exact: true }).click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/1$/);
    await page.getByRole('button', { name: 'Add from Outfit', exact: true }).click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/1\/add-from-outfit$/);
    await page.getByRole('checkbox', { name: 'Weekend Casual, 2 items, available, not selected', exact: true }).click();
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/1$/);
    expect(state.roomItems).toEqual([ITEM_A, ITEM_B, ITEM_C]);
    await page.getByRole('button', { name: 'Next: To try on', exact: true }).click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/2$/);
    await expect(page.getByRole('button', { name: 'Select Jeans', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Select Coat', exact: true })).toBeVisible();
    await expect(page.getByTestId('to-try-on-counter')).toHaveText('0 / 5');
    const accepted = await page.evaluate(async () => {
      const session = await import('/src/mobile/fittingRoomSession.ts');
      return session.getFittingRoomSession().accepted;
    });
    expect(accepted?.generationId).toBe('polling-gen');
    await page.getByTestId('top-row-back').click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/1$/);
    await page.getByTestId('top-row-back').click();
    await expect(page).toHaveURL(/\/fitting-room$/);
    await expect(page.getByRole('button', { name: 'Start try-on', exact: true })).toBeEnabled();
  });
});

const ITEM_D = 'item-d';
const ITEM_E = 'item-e';
const ITEM_F = 'item-f';
const ITEM_G = 'item-g';
const EXTRA_ITEM = 'extra-item';

function richWardrobeState(overrides: Partial<MockState> = {}) {
  return makeState({
    items: [
      wardrobeItem(ITEM_A, 'T-Shirt'),
      wardrobeItem(ITEM_B, 'Jeans'),
      wardrobeItem(ITEM_C, 'Coat'),
      wardrobeItem(ITEM_D, 'Dress'),
      wardrobeItem(ITEM_E, 'Boots'),
      wardrobeItem(ITEM_F, 'Scarf'),
      wardrobeItem(ITEM_G, 'Hat'),
    ],
    ...overrides,
  });
}

function multiOutfitList() {
  return [
    { ...eligibleOutfit('outfit-weekend', [ITEM_A, ITEM_B, ITEM_C]), name: 'Weekend' },
    { ...eligibleOutfit('outfit-travel', [ITEM_C, ITEM_E, ITEM_F, ITEM_G]), name: 'Travel' },
  ];
}

function relevantSuccessGets(gets: string[]) {
  return gets.filter((path) => (
    path === '/fitting-rooms' || path === '/fitting-rooms/room-1' || path === '/outfits'
  ));
}

test.describe('issue 523 phone multi-outfit staging-only Add', () => {
  test.use({ hasTouch: true, isMobile: true });

  test('390×844: one union >5 with shared dedupe and latest outfit order leaves all five ordered ticks untouched with zero success GETs', async ({ page }) => {
    const state = richWardrobeState({
      roomItems: [ITEM_A, ITEM_B, ITEM_C, ITEM_D, ITEM_E],
      outfits: multiOutfitList(),
    });
    await setupPhone(page, state);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/fitting-room');
    await page.getByRole('button', { name: 'Start try-on', exact: true }).click();
    await page.getByRole('button', { name: 'Next: To try on', exact: true }).click();
    for (const name of ['T-Shirt', 'Jeans', 'Coat', 'Dress', 'Boots']) {
      await page.getByRole('button', { name: `Select ${name}`, exact: true }).click();
    }
    await expect(page.getByTestId('to-try-on-counter')).toHaveText('5 / 5');
    const before = await page.evaluate(async () => {
      const session = await import('/src/mobile/fittingRoomSession.ts');
      return {
        ticks: session.getFittingRoomSession().draft?.tickedIds,
        tickRevision: session.getFittingRoomTickRevision(),
      };
    });
    expect(before.ticks).toEqual([ITEM_A, ITEM_B, ITEM_C, ITEM_D, ITEM_E]);
    await page.getByTestId('top-row-back').click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/1$/);
    await page.getByRole('button', { name: 'Add from Outfit', exact: true }).click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/1\/add-from-outfit$/);

    const group = page.getByRole('group', { name: 'Saved outfits', exact: true });
    await expect(group).toBeVisible();
    const travel = group.getByRole('checkbox', { name: /^Travel, 4 items, available/ });
    const weekend = group.getByRole('checkbox', { name: /^Weekend, 3 items, available/ });
    await expect(group.getByRole('checkbox')).toHaveCount(2);
    await expect(group.getByRole('checkbox').first()).toHaveAttribute('aria-checked', 'false');
    // The whole labelled row is the hit target, not only the 44px checkbox glyph.
    await page.getByTestId('add-from-outfit-option-outfit-travel').locator('label').click();
    await weekend.click();
    await expect(travel).toHaveAttribute('aria-checked', 'true');
    await expect(weekend).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByTestId('add-from-outfit-summary')).toHaveText('2 outfits checked · 6 unique pieces');
    await expect(page.getByText('Selected', { exact: true })).toHaveCount(2);
    await expect(page.getByTestId('add-from-outfit-option-outfit-travel').locator('svg.lucide-check')).not.toHaveCount(0);
    const rowBoxes = await group.locator('label').evaluateAll((labels) => labels.map((label) => {
      const rect = label.getBoundingClientRect();
      return { width: rect.width, height: rect.height };
    }));
    for (const box of rowBoxes) {
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.height).toBeGreaterThanOrEqual(44);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);

    const getsBeforeAdd = state.gets.length;
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/1$/);
    await expect(page.getByTestId('add-from-outfit')).toBeFocused();
    await expect(page.getByText(
      'The room now shows 6 of 6 selected pieces from 2 outfits. Your current try-on choices are unchanged.',
      { exact: true },
    )).toBeVisible();
    expect(state.mutations).toHaveLength(1);
    expect(state.mutations[0]).toEqual({
      method: 'POST',
      path: '/fitting-rooms/room-1/items',
      body: { wearable_item_ids: [ITEM_A, ITEM_B, ITEM_C, ITEM_E, ITEM_F, ITEM_G] },
    });
    expect(Object.keys((state.mutations[0].body as { wearable_item_ids: string[] }))).toEqual(['wearable_item_ids']);
    expect(state.roomItems).toEqual([ITEM_A, ITEM_B, ITEM_C, ITEM_D, ITEM_E, ITEM_F, ITEM_G]);
    const after = await page.evaluate(async () => {
      const session = await import('/src/mobile/fittingRoomSession.ts');
      const draft = session.getFittingRoomSession().draft;
      return {
        ticks: draft?.tickedIds,
        tickRevision: session.getFittingRoomTickRevision(),
        step: draft?.step,
        chosenBasePhotoId: draft?.chosenBasePhotoId,
        prompt: draft?.prompt,
        tryItOn: draft?.tryItOn,
      };
    });
    expect(after).toEqual({ ...before, step: 1, chosenBasePhotoId: null, prompt: '', tryItOn: true });
    await page.waitForTimeout(150);
    expect(relevantSuccessGets(state.gets.slice(getsBeforeAdd))).toEqual([]);

    await page.getByRole('button', { name: 'Next: To try on', exact: true }).click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/2$/);
    await expect(page.getByTestId('to-try-on-counter')).toHaveText('5 / 5');
    for (const name of ['T-Shirt', 'Jeans', 'Coat', 'Dress', 'Boots']) {
      await expect(page.getByRole('button', { name: `Selected ${name}`, exact: true })).toBeVisible();
    }
    await expect(page.getByRole('button', { name: 'Select Scarf', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Select Hat', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Select Scarf', exact: true }).click();
    await expect(page.getByTestId('to-try-on-counter')).toHaveText('5 / 5');
    await expect(page.getByRole('button', { name: 'Selected Scarf', exact: true })).toHaveCount(0);
  });

  test('320×568: long duplicate/fallback rows keep 44px targets, no overflow, and explicit removal unlocks a single outfit', async ({ page }) => {
    const longName = 'Midnight Metropolis Museum Members Limited Edition Layering Ensemble With Extra Tailored Details For A Very Long Outfit Title';
    const initialOutfits = [
      { ...eligibleOutfit('outfit-long-1', [ITEM_A]), name: longName },
      { ...eligibleOutfit('outfit-long-2', [ITEM_B]), name: longName },
      { ...eligibleOutfit('outfit-fallback-1', [ITEM_C]), name: null },
      { ...eligibleOutfit('outfit-fallback-2', [ITEM_A]), name: null },
    ];
    const state = makeState({
      items: [wardrobeItem(ITEM_A, 'T-Shirt'), wardrobeItem(ITEM_B, 'Jeans'), wardrobeItem(ITEM_C, 'Coat')],
      outfits: initialOutfits,
    });
    await setupPhone(page, state);
    await page.setViewportSize({ width: 320, height: 568 });
    await page.goto('/fitting-room');
    await page.getByRole('button', { name: 'Start try-on', exact: true }).click();
    await page.getByRole('button', { name: 'Add from Outfit', exact: true }).click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/1\/add-from-outfit$/);

    const longOne = page.getByRole('checkbox', {
      name: `Outfit 1 of 2, ${longName}, 1 item, available, not selected`,
      exact: true,
    });
    const longTwo = page.getByRole('checkbox', {
      name: `Outfit 2 of 2, ${longName}, 1 item, available, not selected`,
      exact: true,
    });
    const fallbackOne = page.getByRole('checkbox', {
      name: 'Outfit 1 of 2, Untitled Outfit, 1 item, available, not selected',
      exact: true,
    });
    const fallbackTwo = page.getByRole('checkbox', {
      name: 'Outfit 2 of 2, Untitled Outfit, 1 item, available, not selected',
      exact: true,
    });
    await expect(longOne).toBeVisible();
    await expect(longTwo).toBeVisible();
    await expect(fallbackOne).toBeVisible();
    await expect(fallbackTwo).toBeVisible();
    await expect(page.getByText('Outfit 1 of 2', { exact: true })).toHaveCount(2);
    await expect(page.getByText('Outfit 2 of 2', { exact: true })).toHaveCount(2);
    await expect(page.getByText(longName, { exact: true }).first()).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    for (const checkbox of await page.getByRole('checkbox').all()) {
      const box = await checkbox.boundingBox();
      expect(box!.width).toBeGreaterThanOrEqual(43.99);
      expect(box!.height).toBeGreaterThanOrEqual(43.99);
    }
    for (const id of ['outfit-long-1', 'outfit-long-2', 'outfit-fallback-1', 'outfit-fallback-2']) {
      const box = await page.getByTestId(`add-from-outfit-option-${id}`).locator('label').boundingBox();
      expect(box!.width).toBeGreaterThanOrEqual(43.99);
      expect(box!.height).toBeGreaterThanOrEqual(43.99);
    }

    await longOne.click();
    await fallbackOne.click();
    await longTwo.click();
    await expect(page.getByTestId('add-from-outfit-summary')).toHaveText('3 outfits checked · 3 unique pieces');
    await expect(page.getByText('Selected', { exact: true })).toHaveCount(3);
    const removalTargets = await page.getByRole('button', { name: /^Remove / }).all();
    expect(removalTargets).toHaveLength(3);
    for (const target of removalTargets) {
      const box = await target.boundingBox();
      expect(box!.width).toBeGreaterThanOrEqual(43.99);
      expect(box!.height).toBeGreaterThanOrEqual(43.99);
    }

    const outfitsGetsBefore = state.gets.filter((path) => path === '/outfits').length;
    state.outfits = [
      {
        ...eligibleOutfit('outfit-long-1', [ITEM_A]),
        name: longName,
        wearableItems: [member(ITEM_A, 'T-Shirt', { archivedAt: '2026-01-01T00:00:00.000Z' })],
      },
      { ...eligibleOutfit('outfit-long-2', [ITEM_B]), name: longName },
      { ...eligibleOutfit('outfit-fallback-2', [ITEM_A]), name: null },
    ];
    await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
    await expect.poll(() => state.gets.filter((path) => path === '/outfits').length).toBeGreaterThan(outfitsGetsBefore);

    await expect(page.getByRole('checkbox', {
      name: `Outfit 1 of 2, ${longName}, 1 item, unavailable, selected`,
      exact: true,
    })).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByTestId('add-from-outfit-option-outfit-long-1')).toContainText('archived piece');
    await expect(page.getByTestId('add-from-outfit-option-outfit-long-1').getByRole('checkbox')).toHaveAttribute('aria-disabled', 'true');
    await expect(page.getByTestId('add-from-outfit-option-outfit-long-2').getByRole('checkbox')).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByTestId('add-from-outfit-option-outfit-long-2').getByRole('checkbox')).not.toHaveAttribute('aria-disabled', 'true');
    await expect(page.getByTestId('add-from-outfit-removed-outfit-fallback-1')).toContainText('Untitled Outfit');
    await expect(page.getByTestId('add-from-outfit-removed-outfit-fallback-1')).toContainText('Selected');
    await expect(page.getByTestId('add-from-outfit-removed-outfit-fallback-1')).toContainText(/no longer in your saved outfits/i);
    await expect(page.getByRole('button', { name: 'Add', exact: true })).toBeDisabled();
    for (const target of await page.getByRole('button', { name: /^Remove / }).all()) {
      const box = await target.boundingBox();
      expect(box!.width).toBeGreaterThanOrEqual(43.99);
      expect(box!.height).toBeGreaterThanOrEqual(43.99);
    }

    await page.getByRole('button', { name: `Remove Outfit 1 of 2, ${longName} from selection`, exact: true }).click();
    await page.getByRole('button', { name: 'Remove Outfit 1 of 2, Untitled Outfit from selection', exact: true }).click();
    await expect(page.getByRole('checkbox', {
      name: `Outfit 2 of 2, ${longName}, 1 item, available, selected`,
      exact: true,
    })).toBeEnabled();
    await expect(page.getByTestId('add-from-outfit-summary')).toHaveText('1 outfit checked · 1 unique piece');
    await expect(page.getByRole('button', { name: 'Add', exact: true })).toBeEnabled();

    const getsBeforeAdd = state.gets.length;
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/1$/);
    await expect(page.getByTestId('add-from-outfit')).toBeFocused();
    await expect(page.getByText(
      `The room now shows 1 of 1 selected piece from “${longName}”. Your current try-on choices are unchanged.`,
      { exact: true },
    )).toBeVisible();
    expect(state.mutations).toHaveLength(1);
    expect(state.mutations[0]?.body).toEqual({ wearable_item_ids: [ITEM_B] });
    expect(state.roomItems).toEqual([ITEM_B]);
    await page.waitForTimeout(150);
    expect(relevantSuccessGets(state.gets.slice(getsBeforeAdd))).toEqual([]);
  });
});

test.describe('issue 523 desktop 1440×900 multi-outfit staging-only Add', () => {
  test('one union >5 with full ordered ticks, focus return and zero success GETs', async ({ page }) => {
    const state = richWardrobeState({
      roomItems: [ITEM_A, ITEM_B, ITEM_C, ITEM_D, ITEM_E],
      outfits: multiOutfitList(),
    });
    await setupPhone(page, state);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/fitting-room');
    await page.getByRole('button', { name: 'Start try-on', exact: true }).click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard$/);
    const toTryOn = page.getByRole('region', { name: 'To try on' });
    for (const name of ['T-Shirt', 'Jeans', 'Coat', 'Dress', 'Boots']) {
      await toTryOn.getByRole('button', { name: `Select ${name}`, exact: true }).click();
    }
    await expect(page.getByTestId('to-try-on-counter')).toHaveText('5 / 5');
    await expect(page.getByRole('button', { name: 'Add from Outfit', exact: true })).toHaveCount(1);
    await page.getByRole('button', { name: 'Add from Outfit', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Add from Outfit', exact: true });
    await expect(dialog).toBeVisible();
    const group = dialog.getByRole('group', { name: 'Saved outfits', exact: true });
    await group.getByRole('checkbox', { name: 'Travel, 4 items, available, not selected', exact: true }).click();
    await group.getByRole('checkbox', { name: 'Weekend, 3 items, available, not selected', exact: true }).click();
    await expect(dialog.getByTestId('add-from-outfit-summary')).toHaveText('2 outfits checked · 6 unique pieces');
    await expect(dialog.getByText('Selected', { exact: true })).toHaveCount(2);
    const getsBeforeAdd = state.gets.length;
    await dialog.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByText(
      'The room now shows 6 of 6 selected pieces from 2 outfits. Your current try-on choices are unchanged.',
      { exact: true },
    )).toBeVisible();
    await expect(page.getByRole('button', { name: 'Add from Outfit', exact: true })).toBeFocused();
    expect(state.mutations).toHaveLength(1);
    expect(state.mutations[0]).toEqual({
      method: 'POST',
      path: '/fitting-rooms/room-1/items',
      body: { wearable_item_ids: [ITEM_A, ITEM_B, ITEM_C, ITEM_E, ITEM_F, ITEM_G] },
    });
    await expect(page.getByTestId('to-try-on-counter')).toHaveText('5 / 5');
    for (const name of ['T-Shirt', 'Jeans', 'Coat', 'Dress', 'Boots']) {
      await expect(page.getByRole('button', { name: `Selected ${name}`, exact: true })).toBeVisible();
    }
    await expect(page.getByRole('button', { name: 'Select Scarf', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Select Hat', exact: true })).toBeVisible();
    await page.waitForTimeout(150);
    expect(relevantSuccessGets(state.gets.slice(getsBeforeAdd))).toEqual([]);
  });
});

const noticeScenarios = [
  {
    label: 'all',
    returnedIds: [ITEM_A, ITEM_B, ITEM_C, EXTRA_ITEM],
    notice: 'The room now shows 3 of 3 selected pieces from “Weekend”. Your current try-on choices are unchanged.',
  },
  {
    label: 'some',
    returnedIds: [ITEM_A, EXTRA_ITEM],
    notice: 'The room now shows 1 of 3 selected pieces from “Weekend”. Your current try-on choices are unchanged.',
  },
  {
    label: 'none',
    returnedIds: [EXTRA_ITEM],
    notice: 'The room now shows 0 of 3 selected pieces from “Weekend”. Your current try-on choices are unchanged.',
  },
] as const;

for (const viewport of [
  { label: 'phone 390×844', mobile: true, width: 390, height: 844, returnPattern: /\/fitting-room\/wizard\/1$/ },
  { label: 'desktop 1440×900', mobile: false, width: 1440, height: 900, returnPattern: /\/fitting-room\/wizard$/ },
] as const) {
  test.describe(`issue 523 P-of-N notice — ${viewport.label}`, () => {
    if (viewport.mobile) test.use({ hasTouch: true, isMobile: true });
    for (const scenario of noticeScenarios) {
      test(`${scenario.label}: ordinary 200 closes or returns once, updates from the snapshot, ignores itemCount and issues zero GETs`, async ({ page }) => {
        const state = makeState({
          outfits: [{ ...eligibleOutfit('outfit-weekend', [ITEM_A, ITEM_B, ITEM_C]), name: 'Weekend' }],
          stageResponseIds: [...scenario.returnedIds],
          stageResponseItemCount: 99,
        });
        await setupPhone(page, state);
        await page.setViewportSize({ width: viewport.width, height: viewport.height });
        await page.goto('/fitting-room');
        await page.getByRole('button', { name: 'Start try-on', exact: true }).click();
        await page.getByRole('button', { name: 'Add from Outfit', exact: true }).click();
        await page.getByRole('checkbox', {
          name: 'Weekend, 3 items, available, not selected',
          exact: true,
        }).click();
        await expect(page.getByTestId('add-from-outfit-summary')).toHaveText('1 outfit checked · 3 unique pieces');
        const getsBeforeAdd = state.gets.length;
        await page.getByRole('button', { name: 'Add', exact: true }).click();
        await expect(page).toHaveURL(viewport.returnPattern);
        await expect(page.getByText(scenario.notice, { exact: true })).toBeVisible();
        await expect(page.getByRole('alert')).toHaveCount(0);
        expect(state.mutations).toHaveLength(1);
        expect(state.mutations[0]).toEqual({
          method: 'POST',
          path: '/fitting-rooms/room-1/items',
          body: { wearable_item_ids: [ITEM_A, ITEM_B, ITEM_C] },
        });
        await page.waitForTimeout(150);
        expect(relevantSuccessGets(state.gets.slice(getsBeforeAdd))).toEqual([]);
      });
    }
  });
}
