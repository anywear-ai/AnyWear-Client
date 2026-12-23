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
  rooms: { id: string; name: string }[];
  outfits: unknown[];
  generations: any[];
  basePhotos: unknown[];
  mutations: { method: string; path: string; body: unknown }[];
  deleteRefusalsRemaining?: number;
  roomCreateGate?: Promise<void>;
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
    ...overrides,
  };
}

function roomDetail(state: MockState, roomId = 'room-1') {
  const room = state.rooms.find((candidate) => candidate.id === roomId) ?? state.rooms[0];
  const ids = roomId === 'room-1' ? state.roomItems : [];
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
        return json({
          fittingRooms: state.rooms.map((room) => ({
            id: room.id,
            userId: 'test-user-id',
            name: room.name,
            isDefault: room.id === 'room-1',
            itemCount: room.id === 'room-1' ? state.roomItems.length : 0,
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
      state.mutations.push({ method, path, body });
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
      return json(roomDetail(state, stageMatch[1]));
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

test.describe('phone Fitting Room room management — tiered card', () => {
  test.use({ hasTouch: true, isMobile: true });
  for (const viewport of [{ width: 390, height: 844 }, { width: 320, height: 568 }]) {
    test(`separates the active room, pressed-room group, creation and next action at ${viewport.width}`, async ({ page }) => {
      const state = makeState({ roomItems: [ITEM_A, ITEM_B] });
      state.rooms.push({ id: 'room-2', name: 'A very long second fitting room name that must wrap anywhere' });
      await setupPhone(page, state);
      await page.setViewportSize(viewport);
      await page.goto('/fitting-room');
      await expect(page.getByRole('heading', { level: 1, name: 'Fitting Room', exact: true })).toBeVisible();
      expect(await page.evaluate(() => matchMedia('(hover: none)').matches)).toBe(true);

      const card = page.getByTestId('room-management-card');
      await expect(card).toBeVisible();
      await expect(card.getByText('Active room', { exact: true })).toBeVisible();
      await expect(card.getByRole('heading', { level: 2, name: 'Default Fitting Room', exact: true })).toBeVisible();
      await expect(card.getByTestId('active-room-count')).toHaveText('2 items');
      const group = card.getByRole('group', { name: 'Fitting rooms' });
      const active = group.getByRole('button', { name: 'Default Fitting Room, 2 items, Current', exact: true });
      const other = group.getByRole('button', { name: /^A very long second fitting room name/ });
      await expect(active).toHaveAttribute('aria-pressed', 'true');
      await expect(other).toHaveAttribute('aria-pressed', 'false');
      await expect(active).toContainText('Current');
      await expect(active.locator('svg')).toHaveCount(1);
      expect(await active.evaluate((element) => getComputedStyle(element).fontWeight)).toBe('600');
      await expect(group.getByRole('button')).toHaveCount(2);

      // Rename and Delete sit directly under the summary; Start is outside the card.
      await expect(card.getByRole('button', { name: 'Rename', exact: true })).toBeVisible();
      await expect(card.getByRole('button', { name: 'Delete', exact: true })).toBeVisible();
      await expect(card.getByRole('button', { name: 'New room', exact: true })).toBeVisible();
      await expect(card.getByRole('button', { name: 'Start', exact: true })).toHaveCount(0);
      await expect(card.getByRole('button', { name: 'Continue', exact: true })).toHaveCount(0);
      const nextAction = page.getByTestId('fitting-room-next-action');
      await expect(nextAction.getByRole('button', { name: 'Start', exact: true })).toBeVisible();

      // No horizontal overflow; every room control is a real >=44 target.
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
      for (const button of await card.getByRole('button').all()) {
        const box = await button.boundingBox();
        expect(box, 'a room control has no box').not.toBeNull();
        expect(box!.width, 'room control width').toBeGreaterThanOrEqual(44);
        expect(box!.height, 'room control height').toBeGreaterThanOrEqual(44);
      }
      const nameBox = await other.boundingBox();
      expect(nameBox!.x).toBeGreaterThanOrEqual(16);
      expect(nameBox!.x + nameBox!.width).toBeLessThanOrEqual(viewport.width - 16 + 1);

      // New room toggles the page-owned inline form and a pending create shows a role=status line.
      await card.getByRole('button', { name: 'New room', exact: true }).click();
      await page.getByLabel('Room name', { exact: true }).fill('Weekend room');
      const createGate = (() => { let resolve!: () => void; const promise = new Promise<void>((done) => { resolve = done; }); return { promise, resolve }; })();
      state.roomCreateGate = createGate.promise;
      await page.getByRole('button', { name: 'Create room', exact: true }).click();
      await expect(page.getByRole('button', { name: 'Creating...', exact: true })).toBeVisible();
      await expect(card.getByRole('status')).toHaveText('Creating room…');
      await expect(active).toBeDisabled();
      await expect(card.getByRole('button', { name: 'Rename', exact: true })).toBeDisabled();
      await expect(nextAction.getByRole('button', { name: 'Start', exact: true })).toBeDisabled();
      await expect(page.getByRole('link', { name: 'Ask Stylist', exact: true })).toHaveCount(0);
      await expect(page).toHaveURL(/\/fitting-room$/);
      createGate.resolve();
      await expect(group.getByRole('button', { name: 'Weekend room, 0 items, Current', exact: true })).toHaveAttribute('aria-pressed', 'true');
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    });
  }
});

test.describe('phone History Try-on details Dialog', () => {
  test.use({ hasTouch: true, isMobile: true });
  test('has zero at-rest action buttons, one media trigger per card and the full details / view / delete flow', async ({ page }) => {
    const state = makeState({
      generations: [
        historyGeneration('gen-complete'),
        historyGeneration('gen-failed', { status: 'Failed', url: null, imageId: null, items: [member(ITEM_C, 'Coat')] }),
      ],
    });
    await setupPhone(page, state);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/fitting-room');
    await expect(page.getByRole('heading', { level: 1, name: 'Fitting Room', exact: true })).toBeVisible();
    expect(await page.evaluate(() => matchMedia('(hover: none)').matches)).toBe(true);
    await expect(page.getByTestId('vto-history-actions')).toHaveCount(0);
    const history = page.getByRole('region', { name: 'Try-on history' });
    for (const name of ['View Full', 'Delete', 'Retry', 'Reuse Outfit']) {
      await expect(history.getByRole('button', { name, exact: true })).toHaveCount(0);
    }
    const triggers = page.getByRole('button', { name: /^Open try-on details/ });
    await expect(triggers).toHaveCount(2);
    const first = triggers.first();
    await expect(first).toHaveAttribute('aria-haspopup', 'dialog');
    const firstBox = await first.boundingBox();
    expect(firstBox!.width).toBeGreaterThanOrEqual(44);
    expect(firstBox!.height).toBeGreaterThanOrEqual(44);

    // Idle close restores focus to the originating media trigger.
    await first.click();
    const details = page.getByRole('dialog', { name: 'Try-on details', exact: true });
    await expect(details).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(1);
    await expect(details.getByText('Complete', { exact: true })).toBeVisible();
    await expect(details.getByTestId('try-on-details-count')).toHaveText('2 items');
    await expect(details.getByRole('radiogroup')).toHaveCount(0);
    await expect(details.getByRole('button', { name: 'Retry', exact: true })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await expect(details).toHaveCount(0);
    await expect(first).toBeFocused();

    // View Full opens the bounded original inside the same Dialog; focus swaps both ways.
    await first.click();
    await expect(details).toBeVisible();
    await details.getByRole('button', { name: 'View Full', exact: true }).click();
    await expect(details.getByRole('img', { name: 'Full view' })).toBeVisible();
    const backToDetails = details.getByRole('button', { name: 'Back to details', exact: true });
    await expect(backToDetails).toBeFocused();
    await backToDetails.click();
    await expect(details.getByRole('button', { name: 'View Full', exact: true })).toBeFocused();

    // Inline delete confirmation: Cancel then Delete focus transfer, refusal keeps the row and Dialog.
    state.deleteRefusalsRemaining = 1;
    await details.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(details.getByText('Delete this try-on?', { exact: true })).toBeVisible();
    await expect(details.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused();
    await details.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(details.getByRole('button', { name: 'Delete', exact: true })).toBeFocused();
    await details.getByRole('button', { name: 'Delete', exact: true }).click();
    await details.getByRole('button', { name: 'Yes, Delete', exact: true }).click();
    await expect(details.getByRole('alert')).toContainText('could not be deleted');
    await expect(details).toBeVisible();
    await expect(details.getByRole('button', { name: 'Delete', exact: true })).toBeEnabled();
    expect(state.generations.map((entry) => entry.id)).toEqual(['gen-complete', 'gen-failed']);

    // A confirmed 204 closes the Dialog and focuses the next live media trigger.
    await details.getByRole('button', { name: 'Delete', exact: true }).click();
    await details.getByRole('button', { name: 'Yes, Delete', exact: true }).click();
    await expect(details).toHaveCount(0);
    await expect(triggers).toHaveCount(1);
    await expect(triggers.first()).toBeFocused();
    expect(state.generations.map((entry) => entry.id)).toEqual(['gen-failed']);

    // Retry exists only for the Failed card with items and an accepted outcome navigates.
    const failedTrigger = triggers.first();
    await expect(failedTrigger).toHaveAccessibleName(/Open try-on details — Failed/);
    await failedTrigger.click();
    await expect(details).toBeVisible();
    await expect(details.getByRole('button', { name: 'Retry', exact: true })).toBeVisible();
    await details.getByRole('button', { name: 'Retry', exact: true }).click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/5$/);
    await expect(page.getByText('Step 5 of 5')).toBeVisible();
    expect(state.mutations.filter((entry) => entry.method === 'POST' && entry.path === '/vto/generations')).toHaveLength(1);
  });
});

test.describe('phone Step-2 Add from Outfit', () => {
  test.use({ hasTouch: true, isMobile: true });
  test('is reachable from an empty ready Step 1 and stages the whole outfit atomically before replacing ticks', async ({ page }) => {
    const state = makeState({
      outfits: [
        eligibleOutfit('outfit-eligible', [ITEM_B, ITEM_C]),
        { ...eligibleOutfit('outfit-archived', [ITEM_A]), wearableItems: [member(ITEM_A, 'T-Shirt', { archivedAt: '2026-01-01T00:00:00.000Z' })] },
        { ...eligibleOutfit('outfit-zero', []), wearableItems: [] },
        { ...eligibleOutfit('outfit-six', [ITEM_A, ITEM_B, ITEM_C, ITEM_A + '4', ITEM_A + '5', ITEM_A + '6']), wearableItems: Array.from({ length: 6 }, (_, index) => member(`m-${index}`, `Piece ${index + 1}`)) },
        { ...eligibleOutfit('outfit-imageless', [ITEM_A]), wearableItems: [member(ITEM_A, 'T-Shirt', { images: [] })] },
        { ...eligibleOutfit('outfit-duplicate', [ITEM_A]), wearableItems: [member(ITEM_A, 'T-Shirt'), member(ITEM_A, 'T-Shirt')] },
      ],
    });
    await setupPhone(page, state);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/fitting-room');
    expect(await page.evaluate(() => matchMedia('(hover: none)').matches)).toBe(true);
    await page.getByRole('button', { name: 'Start', exact: true }).click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/1$/);
    const next1 = page.getByRole('button', { name: 'Next: To try on', exact: true });
    await expect(next1).toBeEnabled();
    await expect(page.getByText('Stage pieces here, or choose a saved outfit in the next step.', { exact: true })).toBeVisible();
    await next1.click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/2$/);
    const next2 = page.getByRole('button', { name: 'Next: Choose base photo', exact: true });
    await expect(next2).toBeDisabled();
    await expect(page.getByText('Nothing is staged yet. Return to Step 1 to stage pieces, or use Add from Outfit above.', { exact: true })).toBeVisible();
    const addButton = page.getByRole('button', { name: 'Add from Outfit', exact: true });
    await expect(addButton).toBeVisible();
    const addBox = await addButton.boundingBox();
    expect(addBox!.height).toBeGreaterThanOrEqual(44);
    const description = page.getByText(/The pieces staged in this room/);
    const descriptionBox = await description.boundingBox();
    expect(addBox!.y).toBeGreaterThan(descriptionBox!.y);
    await addButton.click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/2\/add-from-outfit$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Add from Outfit', exact: true })).toBeVisible();
    await expect(page.getByTestId('shell-top-row')).toContainText('Fitting Room');
    await expect(page.getByTestId('shell-top-row')).not.toContainText('Step');
    await expect(page.getByTestId('top-row-back')).toHaveAccessibleName('Back');
    await expect(page.getByTestId('top-row-back')).toHaveText('');
    await expect(page.getByRole('navigation', { name: 'Mobile navigation' }).getByRole('link', { name: 'Fitting Room', exact: true })).toHaveAttribute('aria-current', 'location');
    await expect(page.getByText('Keeps staged pieces and replaces your current selection.', { exact: true })).toBeVisible();

    // Read-only chooser: loading settled, every row stays visible with its reason.
    const group = page.getByRole('radiogroup');
    await expect(group).toBeVisible();
    await expect(group.getByRole('radio').first()).toHaveAttribute('aria-checked', 'false');
    await expect(page.getByTestId('add-from-outfit-option-outfit-archived')).toContainText('archived');
    await expect(page.getByTestId('add-from-outfit-option-outfit-zero')).toContainText('no pieces');
    await expect(page.getByTestId('add-from-outfit-option-outfit-six')).toContainText('more than 5');
    await expect(page.getByTestId('add-from-outfit-option-outfit-imageless')).toContainText('no image');
    await expect(page.getByTestId('add-from-outfit-option-outfit-duplicate')).toContainText('more than once');
    for (const id of ['outfit-archived', 'outfit-zero', 'outfit-six', 'outfit-imageless', 'outfit-duplicate']) {
      await expect(page.getByTestId(`add-from-outfit-option-${id}`).getByRole('radio')).toBeDisabled();
    }
    const add = page.getByRole('button', { name: 'Add', exact: true });
    await expect(add).toBeDisabled();
    expect(state.mutations).toEqual([]);

    // Cancel makes zero writes and pops once to the same Step 2.
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/2$/);
    expect(state.mutations).toEqual([]);
    await expect(next2).toBeDisabled();

    // Choose the eligible outfit and Add: one whole-batch POST, additive staging, exact tick replacement.
    await addButton.click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/2\/add-from-outfit$/);
    await page.getByTestId('add-from-outfit-option-outfit-eligible').getByRole('radio').click();
    await expect(page.getByRole('button', { name: 'Add', exact: true })).toBeEnabled();
    const optionBox = await page.getByTestId('add-from-outfit-option-outfit-eligible').getByRole('radio').boundingBox();
    expect(optionBox!.width).toBeGreaterThanOrEqual(44);
    expect(optionBox!.height).toBeGreaterThanOrEqual(44);
    expect(state.mutations).toEqual([]);
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/2$/);
    expect(state.mutations).toHaveLength(1);
    expect(state.mutations[0]).toEqual({
      method: 'POST',
      path: '/fitting-rooms/room-1/items',
      body: { wearable_item_ids: [ITEM_B, ITEM_C] },
    });
    expect(state.roomItems).toEqual([ITEM_B, ITEM_C]);
    await expect(page.getByRole('button', { name: 'Selected Jeans', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Selected Coat', exact: true })).toBeVisible();
    await expect(page.getByTestId('to-try-on-counter')).toHaveText('2 / 5');
    await expect(page.getByTestId('add-from-outfit')).toBeFocused();
    await expect(page.getByText(/Added 2 items from/)).toBeVisible();
    await expect(next2).toBeEnabled();
    expect(await page.evaluate(async () => {
      const session = await import('/src/mobile/fittingRoomSession.ts');
      return session.getFittingRoomSession().draft?.step;
    })).toBe(2);
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/2$/);

    // No look, base photo, prompt, switch or outfit binding was copied.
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
      tickedIds: [ITEM_B, ITEM_C],
      chosenBasePhotoId: null,
      prompt: '',
      tryItOn: true,
      step: 2,
    });
    expect(state.mutations.filter((entry) => entry.method === 'POST' && entry.path === '/vto/generations')).toHaveLength(0);
  });
});

// Retired in the no-fallback revision: the delivered /stylist ActionBars (Edit/Refresh/BranchPicker) are not a #517 layer surface.
test.describe.skip('phone /stylist ActionBars', () => {
  test.use({ hasTouch: true, isMobile: true });

  for (const viewport of [{ width: 390, height: 844 }, { width: 320, height: 844 }]) {
  test(`shows every non-last assistant action and earlier-user Edit at rest with 44px targets and working Edit at ${viewport.width}`, async ({ page }) => {
    await mockClientBoundaries(page);
    await mockAmplifySession(page);
    await page.route('http://localhost:3000/chat/capabilities', (route) => route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        image_input: { available: false, types: [], max_bytes: 0, min_side_px: 0, max_side_px: 0, max_pixels: 0, max_images_per_message: 0, vision_model_configured: false },
        image_output: { max_images_per_message: 0 },
      }),
    }));
    let turn = 0;
    let seq = 0;
    await page.route('http://localhost:3000/chat', (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      turn += 1;
      const runId = `run-521#${turn}`;
      const messageId = `m${turn}`;
      const events = [
        { type: 'RUN_STARTED', threadId: 'thread-521', runId },
        { type: 'TEXT_MESSAGE_START', messageId, role: 'assistant' },
        { type: 'TEXT_MESSAGE_CONTENT', messageId, delta: 'Reply ' + turn + ' complete.' },
        { type: 'TEXT_MESSAGE_END', messageId },
        { type: 'RUN_FINISHED', threadId: 'thread-521', runId, outcome: { type: 'success' } },
      ];
      const body = events.map((event) => {
        seq += 1;
        return `data: ${JSON.stringify({ ...event, metadata: { anywear: { seq } } })}\n\n`;
      }).join('');
      return route.fulfill({ contentType: 'text/event-stream', body });
    });
    await page.setViewportSize(viewport);
    await page.goto('/stylist');
    const input = page.getByRole('textbox', { name: 'Message input', exact: true });
    const send = page.getByRole('button', { name: 'Send message', exact: true });
    await expect(input).toBeVisible();
    expect(await page.evaluate(() => matchMedia('(hover: none)').matches)).toBe(true);
    await input.fill('First question about a rainy day.');
    await send.click();
    await expect(page.getByText('Reply 1 complete.', { exact: true })).toBeVisible();
    await input.fill('Second question about warm layers.');
    await send.click();
    await expect(page.getByText('Reply 2 complete.', { exact: true })).toBeVisible();

    // Both assistant bars (the non-last first reply included) and both user Edit actions are present at rest.
    const bars = page.locator('.aui-assistant-action-bar-root');
    await expect(bars).toHaveCount(2);
    for (const bar of await bars.all()) {
      await expect(bar).toBeVisible();
      for (const button of await bar.locator('button').all()) {
        await expect(button).toBeVisible();
        const box = await button.boundingBox();
        expect(box, 'assistant action button box').not.toBeNull();
        expect(box!.width, 'assistant action width').toBeGreaterThanOrEqual(44);
        expect(box!.height, 'assistant action height').toBeGreaterThanOrEqual(44);
      }
    }
    const firstBar = bars.first();
    await expect(firstBar.getByRole('button', { name: 'Copy', exact: true })).toBeVisible();
    await expect(firstBar.getByRole('button', { name: 'Refresh', exact: true })).toBeVisible();
    await expect(firstBar.getByRole('button', { name: 'More', exact: true })).toBeVisible();

    const edits = page.locator('.aui-user-action-edit');
    await expect(edits).toHaveCount(2);
    for (const edit of await edits.all()) {
      await expect(edit).toBeVisible();
      const box = await edit.boundingBox();
      expect(box!.width, 'user Edit width').toBeGreaterThanOrEqual(44);
      expect(box!.height, 'user Edit height').toBeGreaterThanOrEqual(44);
    }
    // Earlier-user Edit is actionable and opens the official edit composer.
    await edits.first().click();
    const editInput = page.locator('.aui-edit-composer-input');
    await expect(editInput).toBeVisible();
    await expect(editInput).toHaveValue('First question about a rainy day.');
    await page.getByRole('button', { name: 'Cancel', exact: true }).last().click();
    await expect(editInput).toHaveCount(0);
    await expect(page.getByText('Reply 2 complete.', { exact: true })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
  }
});

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

test.describe('phone Retry guard refusal', () => {
  test.use({ hasTouch: true, isMobile: true });
  test('keeps Retry blocked while inline room creation is pending and never treats the guard as acceptance', async ({ page }) => {
    const state = makeState({ generations: [historyGeneration('gen-failed', { status: 'Failed' })] });
    await setupPhone(page, state);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/fitting-room');
    await page.getByRole('button', { name: 'New room', exact: true }).click();
    await page.getByLabel('Room name', { exact: true }).fill('Pending room');
    const createGate = deferred();
    state.roomCreateGate = createGate.promise;
    await page.getByRole('button', { name: 'Create room', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Creating...', exact: true })).toBeVisible();

    await page.getByRole('button', { name: /^Open try-on details/ }).click();
    const details = page.getByRole('dialog', { name: 'Try-on details', exact: true });
    await expect(details).toBeVisible();
    const retry = details.getByRole('button', { name: 'Retry', exact: true });
    await expect(retry).toHaveAttribute('aria-disabled', 'true');
    await expect(details.locator('#vto-retry-blocked-reason')).toContainText('A room is being saved');
    await retry.dispatchEvent('click');
    await page.waitForTimeout(150);
    expect(state.mutations.filter((entry) => entry.method === 'POST' && entry.path === '/vto/generations')).toHaveLength(0);
    await expect(details).toBeVisible();
    await expect(page).toHaveURL(/\/fitting-room$/);

    createGate.resolve();
    await expect(page.getByRole('button', { name: 'Creating...', exact: true })).toHaveCount(0);
    await expect(retry).not.toHaveAttribute('aria-disabled', 'true');
    await retry.click();
    await expect.poll(() => state.mutations.filter((entry) => entry.method === 'POST' && entry.path === '/vto/generations').length).toBe(1);
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/5$/);
    await expect(details).toHaveCount(0);
  });
});

test.describe('phone Step-2 Add from Outfit — commit guards and failure reconciliation', () => {
  test.use({ hasTouch: true, isMobile: true });
  async function openChooserWithEligibleOutfit(page: Page) {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/fitting-room');
    await page.getByRole('button', { name: 'Start', exact: true }).click();
    await page.getByRole('button', { name: 'Next: To try on', exact: true }).click();
    await page.getByRole('button', { name: 'Add from Outfit', exact: true }).click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/2\/add-from-outfit$/);
    await page.getByTestId('add-from-outfit-option-outfit-eligible').getByRole('radio').click();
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
    await expect(page.getByRole('radio', { name: /^Weekend Casual/ })).toHaveAttribute('aria-disabled', 'true');
    await adding.dispatchEvent('click');
    await page.getByTestId('top-row-back').click();
    await page.getByRole('navigation', { name: 'Mobile navigation' }).getByRole('link', { name: 'Wardrobe', exact: true }).click();
    await page.waitForTimeout(150);
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/2\/add-from-outfit$/);
    expect(state.mutations.filter((entry) => entry.method === 'POST' && entry.path === '/fitting-rooms/room-1/items')).toHaveLength(1);
    stageGate.resolve();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/2$/);
    expect(state.mutations.filter((entry) => entry.method === 'POST' && entry.path === '/fitting-rooms/room-1/items')).toHaveLength(1);
    expect(state.mutations.find((entry) => entry.method === 'POST' && entry.path === '/fitting-rooms/room-1/items')?.body)
      .toEqual({ wearable_item_ids: [ITEM_B, ITEM_C] });
    await expect(page.getByTestId('add-from-outfit')).toBeFocused();
    await expect(page.getByRole('button', { name: 'Selected Jeans', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Select T-Shirt', exact: true })).toBeVisible();
    await expect(page.getByTestId('to-try-on-counter')).toHaveText('2 / 5');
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
    await expect(page.getByRole('alert').filter({ hasText: 'We could not confirm whether this outfit was added.' })).toBeVisible();
    await page.waitForTimeout(250);
    // The authoritative captured-room/outfits reconciliation has not settled:
    // the attempted commit still owns the claim, so the UI stays Adding…/disabled.
    await expect(adding).toBeVisible();
    await expect(adding).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Cancel', exact: true })).toBeDisabled();
    await expect(page.getByRole('radio', { name: /^Weekend Casual/ })).toHaveAttribute('aria-disabled', 'true');
    await adding.dispatchEvent('click');
    expect(state.mutations.filter((entry) => entry.method === 'POST' && entry.path === '/fitting-rooms/room-1/items')).toHaveLength(1);
    expect(state.roomItems).toEqual([]);
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/2\/add-from-outfit$/);

    reconcileGate.resolve();
    await expect(page.getByRole('button', { name: 'Add', exact: true })).toBeEnabled();
    await expect(page.getByRole('button', { name: 'Cancel', exact: true })).toBeEnabled();
    await expect(page.getByRole('radio', { name: /^Weekend Casual/ })).not.toHaveAttribute('aria-disabled', 'true');
    expect(state.roomItems).toEqual([]);
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/2$/);
    expect(state.roomItems).toEqual([ITEM_B, ITEM_C]);
    expect(state.mutations.filter((entry) => entry.method === 'POST' && entry.path === '/fitting-rooms/room-1/items')).toHaveLength(2);
    await expect(page.getByRole('button', { name: 'Selected Jeans', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Selected Coat', exact: true })).toBeVisible();
  });

  test('a definitive refusal keeps ticked T-Shirt, chooser selection and staged pieces; a later eligible Add replaces ticks exactly and stays additive', async ({ page }) => {
    const state = makeState({ roomItems: [ITEM_A], outfits: [eligibleOutfit('outfit-eligible', [ITEM_B, ITEM_C])] });
    await setupPhone(page, state);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/fitting-room');
    await page.getByRole('button', { name: 'Start', exact: true }).click();
    await page.getByRole('button', { name: 'Next: To try on', exact: true }).click();
    await page.getByRole('button', { name: 'Select T-Shirt', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Selected T-Shirt', exact: true })).toBeVisible();
    await expect(page.getByTestId('to-try-on-counter')).toHaveText('1 / 5');
    await page.getByRole('button', { name: 'Add from Outfit', exact: true }).click();
    await page.getByTestId('add-from-outfit-option-outfit-eligible').getByRole('radio').click();
    state.stageFailures = ['refusal'];
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/2\/add-from-outfit$/);
    await expect(page.getByRole('alert').filter({ hasText: 'Nothing was added' })).toContainText('1 piece has no image yet');
    await expect(page.getByRole('alert').filter({ hasText: 'Nothing was added' })).toContainText('Your staged pieces and current selection are unchanged.');
    await expect(page.getByRole('radio', { name: /^Weekend Casual/ })).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByRole('button', { name: 'Add', exact: true })).toBeEnabled();
    expect(state.roomItems).toEqual([ITEM_A]);
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/2$/);
    expect(state.roomItems).toEqual([ITEM_A, ITEM_B, ITEM_C]);
    const posts = state.mutations.filter((entry) => entry.method === 'POST' && entry.path === '/fitting-rooms/room-1/items');
    expect(posts).toHaveLength(2);
    expect(posts.map((entry) => entry.body)).toEqual([
      { wearable_item_ids: [ITEM_B, ITEM_C] },
      { wearable_item_ids: [ITEM_B, ITEM_C] },
    ]);
    await expect(page.getByTestId('to-try-on-counter')).toHaveText('2 / 5');
    await expect(page.getByRole('button', { name: 'Selected Jeans', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Selected Coat', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Select T-Shirt', exact: true })).toBeVisible();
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
    stageGate.resolve();
    await page.waitForTimeout(300);
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/2\/add-from-outfit$/);
    const draft = await page.evaluate(async () => {
      const session = await import('/src/mobile/fittingRoomSession.ts');
      const current = session.getFittingRoomSession().draft;
      return { tickedIds: current?.tickedIds, notice: current?.notice, step: current?.step };
    });
    expect(draft).toEqual({ tickedIds: ['item-a'], notice: null, step: 2 });
    expect(state.roomItems).toEqual([ITEM_B, ITEM_C]);
    await expect(page.getByRole('button', { name: 'Add', exact: true })).toBeEnabled();
  });
});

test.describe('desktop Step-2 Add from Outfit AppDialog', () => {
  test('opens the official Dialog from the Step-2 button; loading, failure, Try again, empty and name fallback all stay in-Dialog', async ({ page }) => {
    const state = makeState({
      outfits: [
        eligibleOutfit('outfit-eligible', [ITEM_B, ITEM_C]),
        { ...eligibleOutfit('outfit-unnamed', [ITEM_A]), name: null },
        { ...eligibleOutfit('outfit-zero', []), wearableItems: [] },
      ],
    });
    await setupPhone(page, state);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/fitting-room');
    await expect(page.getByRole('heading', { level: 1, name: 'Fitting Room', exact: true })).toBeVisible();
    const opener = page.getByRole('button', { name: 'Add from Outfit', exact: true });
    await expect(opener).toBeVisible();
    const description = page.getByText(/The pieces staged in this room/);
    const openerBox = await opener.boundingBox();
    expect(openerBox!.y).toBeGreaterThan((await description.boundingBox())!.y);
    expect(await page.evaluate(() => {
      const button = document.querySelector('[data-testid="add-from-outfit"]')!;
      const descriptionParagraph = [...document.querySelectorAll('p')]
        .find((p) => p.textContent?.includes('The pieces staged in this room'))!;
      const emptyList = [...document.querySelectorAll('p')]
        .find((p) => p.textContent?.startsWith('Nothing is staged yet.'))!;
      return {
        afterDescription: Boolean(descriptionParagraph.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING),
        beforeList: Boolean(button.compareDocumentPosition(emptyList) & Node.DOCUMENT_POSITION_FOLLOWING),
      };
    })).toEqual({ afterDescription: true, beforeList: true });
    expect(await page.evaluate(() => document.querySelectorAll('[role="dialog"]').length)).toBe(0);

    const loadingGate = deferred();
    state.outfitsGate = loadingGate.promise;
    await opener.focus();
    await expect(opener).toBeFocused();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Add from Outfit', exact: true });
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAttribute('data-slot', 'dialog-content');
    await expect(dialog).toContainText('Keeps staged pieces and replaces your current selection.');
    await expect(dialog.getByText('Loading outfits…')).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Add', exact: true })).toBeDisabled();
    loadingGate.resolve();
    await expect(dialog.getByRole('radio', { name: 'Weekend Casual, 2 items' })).toBeVisible();
    await expect(dialog.getByRole('radio', { name: 'Untitled Outfit, 1 item' })).toBeVisible();
    await expect(dialog.getByTestId('add-from-outfit-option-outfit-zero')).toContainText('no pieces');
    await expect(dialog.getByTestId('add-from-outfit-option-outfit-zero').getByRole('radio')).toHaveAttribute('aria-disabled', 'true');
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);

    // A failed read explains itself and Try again reads the list again.
    state.outfitsFailuresRemaining = 1;
    await opener.focus();
    await page.keyboard.press('Space');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('alert')).toContainText('We could not load your outfits.');
    await expect(dialog.getByText('No outfits yet.')).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Try again', exact: true }).click();
    await expect(dialog.getByRole('radio', { name: 'Weekend Casual, 2 items' })).toBeVisible();

    const weekend = dialog.getByRole('radio', { name: 'Weekend Casual, 2 items' });
    await weekend.focus();
    await page.keyboard.press('Space');
    await expect(weekend).toHaveAttribute('aria-checked', 'true');
    await dialog.getByRole('button', { name: 'Add', exact: true }).focus();
    await page.keyboard.press('Enter');
    await expect(dialog).toHaveCount(0);
    expect(state.roomItems).toEqual([ITEM_B, ITEM_C]);
    expect(state.mutations.filter((entry) => entry.method === 'POST' && entry.path === '/fitting-rooms/room-1/items')).toHaveLength(1);
    await expect(page.getByRole('button', { name: 'Selected Jeans', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Add from Outfit', exact: true })).toBeFocused();
    await expect(page.getByText(/Added 2 items from/)).toBeVisible();
  });

  test('shows the empty explanation and keeps add disabled', async ({ page }) => {
    const state = makeState({ outfits: [] });
    await setupPhone(page, state);
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/fitting-room');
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
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto('/fitting-room');
    await page.getByRole('button', { name: 'Add from Outfit', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Add from Outfit', exact: true });
    await dialog.getByRole('radio', { name: 'Weekend Casual, 2 items' }).click();
    const reconcileGate = deferred();
    state.roomDetailGate = reconcileGate.promise;
    state.stageFailures = ['unknown'];
    await dialog.getByRole('button', { name: 'Add', exact: true }).click();
    const adding = dialog.getByRole('button', { name: 'Adding…', exact: true });
    await expect(adding).toBeVisible();
    await expect(adding).toBeDisabled();
    await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toBeDisabled();
    await expect(dialog.getByRole('radio', { name: 'Weekend Casual, 2 items' })).toHaveAttribute('aria-disabled', 'true');
    await expect(dialog.getByRole('alert')).toContainText('We could not confirm whether this outfit was added.');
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
    await expect(dialog.getByRole('radio', { name: 'Weekend Casual, 2 items' })).toHaveAttribute('aria-checked', 'true');
    await dialog.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    expect(state.roomItems).toEqual([ITEM_B, ITEM_C]);
    expect(state.mutations.filter((entry) => entry.method === 'POST' && entry.path === '/fitting-rooms/room-1/items')).toHaveLength(2);
    await expect(page.getByText(/Added 2 items from/)).toBeVisible();
  });
});

test.describe('phone History settlements, guards and focus fallbacks', () => {
  test.use({ hasTouch: true, isMobile: true });
  test('a retained-key 502 closes the Dialog, keeps the list status and focuses the next surviving trigger', async ({ page }) => {
    const state = makeState({
      generations: [historyGeneration('gen-1'), historyGeneration('gen-2')],
      deleteFailures: ['retained'],
      deleteRetainedKeyCount: 3,
    });
    await setupPhone(page, state);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/fitting-room');
    const triggers = page.getByRole('button', { name: /^Open try-on details/ });
    await triggers.first().click();
    const details = page.getByRole('dialog', { name: 'Try-on details', exact: true });
    await details.getByRole('button', { name: 'Delete', exact: true }).click();
    await details.getByRole('button', { name: 'Yes, Delete', exact: true }).click();
    await expect(details).toHaveCount(0);
    await expect(page.getByText('Try-on deleted. 3 image file(s) could not be confirmed deleted.')).toBeVisible();
    await expect(triggers).toHaveCount(1);
    await expect(triggers.first()).toBeFocused();
    expect(state.generations.map((entry) => entry.id)).toEqual(['gen-2']);
    const history = page.getByRole('region', { name: 'Try-on history' });
    await expect(history.getByRole('button', { name: 'Retry', exact: true })).toHaveCount(0);
    await expect(history.getByRole('button', { name: 'Delete', exact: true })).toHaveCount(0);
  });

  test('an unknown delete outcome keeps the Dialog and row open with uncertainty, then an intentional retry can succeed', async ({ page }) => {
    const state = makeState({
      generations: [historyGeneration('gen-1'), historyGeneration('gen-2')],
      deleteFailures: ['unknown'],
    });
    await setupPhone(page, state);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/fitting-room');
    await page.getByTestId('vto-history-media').first().click();
    const details = page.getByRole('dialog', { name: 'Try-on details', exact: true });
    await details.getByRole('button', { name: 'Delete', exact: true }).click();
    await details.getByRole('button', { name: 'Yes, Delete', exact: true }).click();
    await expect(details.getByRole('alert')).toContainText('We could not confirm whether this try-on was deleted.');
    await expect(details).toBeVisible();
    await expect(details.getByRole('button', { name: 'Delete', exact: true })).toBeEnabled();
    expect(state.generations.map((entry) => entry.id)).toEqual(['gen-1', 'gen-2']);
    await expect(page.getByTestId('vto-history-media')).toHaveCount(2);
    // Nothing was recorded as deleted; the same row's explicit retry now confirms 204.
    await details.getByRole('button', { name: 'Delete', exact: true }).click();
    await details.getByRole('button', { name: 'Yes, Delete', exact: true }).click();
    await expect(details).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^Open try-on details/ })).toHaveCount(1);
    expect(state.generations.map((entry) => entry.id)).toEqual(['gen-2']);
    expect(state.mutations.filter((entry) => entry.method === 'DELETE')).toHaveLength(2);
  });

  test('shows Deleting… and blocks duplicate Delete and every dismissal path while pending, then closes with logical focus', async ({ page }) => {
    const state = makeState({
      generations: [historyGeneration('gen-1'), historyGeneration('gen-2')],
    });
    await setupPhone(page, state);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/fitting-room');
    await page.getByTestId('vto-history-media').first().click();
    const details = page.getByRole('dialog', { name: 'Try-on details', exact: true });
    await details.getByRole('button', { name: 'Delete', exact: true }).click();
    const deleteGate = deferred();
    state.deleteGate = deleteGate.promise;
    await details.getByRole('button', { name: 'Yes, Delete', exact: true }).click();
    const deleting = details.getByRole('button', { name: 'Deleting…', exact: true });
    await expect(deleting).toBeVisible();
    await expect(deleting).toBeDisabled();
    await expect(details.getByRole('button', { name: 'Cancel', exact: true })).toBeDisabled();
    expect(state.mutations.filter((entry) => entry.method === 'DELETE')).toHaveLength(1);
    await page.keyboard.press('Escape');
    await page.mouse.click(4, 4);
    const close = details.getByRole('button', { name: 'Close', exact: true });
    if (await close.count() > 0) await close.click();
    await deleting.dispatchEvent('click');
    await page.waitForTimeout(150);
    await expect(details).toBeVisible();
    expect(state.mutations.filter((entry) => entry.method === 'DELETE')).toHaveLength(1);
    deleteGate.resolve();
    await expect(details).toHaveCount(0);
    const triggers = page.getByRole('button', { name: /^Open try-on details/ });
    await expect(triggers).toHaveCount(1);
    await expect(triggers.first()).toBeFocused();
  });

  test('uses the previous trigger when the next one is gone, then the History region for the last card', async ({ page }) => {
    const state = makeState({
      generations: [historyGeneration('gen-1'), historyGeneration('gen-2')],
    });
    await setupPhone(page, state);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/fitting-room');
    let triggers = page.getByRole('button', { name: /^Open try-on details/ });
    // Delete the last card first: no next card, so the previous trigger takes focus.
    await triggers.nth(1).click();
    let details = page.getByRole('dialog', { name: 'Try-on details', exact: true });
    await details.getByRole('button', { name: 'Delete', exact: true }).click();
    await details.getByRole('button', { name: 'Yes, Delete', exact: true }).click();
    await expect(details).toHaveCount(0);
    triggers = page.getByRole('button', { name: /^Open try-on details/ });
    await expect(triggers).toHaveCount(1);
    await expect(triggers.first()).toBeFocused();
    // Delete the final card: logical focus falls to the focusable History region.
    await triggers.first().click();
    details = page.getByRole('dialog', { name: 'Try-on details', exact: true });
    await details.getByRole('button', { name: 'Delete', exact: true }).click();
    await details.getByRole('button', { name: 'Yes, Delete', exact: true }).click();
    await expect(details).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^Open try-on details/ })).toHaveCount(0);
    await expect(page.getByRole('region', { name: 'Try-on history' })).toBeFocused();
    await expect(page.getByText('No try-on sessions yet.')).toBeVisible();
  });

  test('keeps every Try-on details action a real 44px target without page overflow at 320', async ({ page }) => {
    const state = makeState({
      generations: [historyGeneration('gen-failed', { status: 'Failed', url: null, imageId: null })],
    });
    await setupPhone(page, state);
    await page.setViewportSize({ width: 320, height: 568 });
    await page.goto('/fitting-room');
    const trigger = page.getByRole('button', { name: /^Open try-on details/ });
    const triggerBox = await trigger.boundingBox();
    expect(triggerBox!.width).toBeGreaterThanOrEqual(44);
    expect(triggerBox!.height).toBeGreaterThanOrEqual(44);
    await trigger.focus();
    await expect(trigger).toBeFocused();
    await page.keyboard.press('Enter');
    const details = page.getByRole('dialog', { name: 'Try-on details', exact: true });
    await expect(details).toBeVisible();
    for (const name of ['Retry', 'Delete']) {
      const control = details.getByRole('button', { name, exact: true });
      await expect.poll(async () => (await control.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
      const box = await control.boundingBox();
      expect(box!.width, `${name} width`).toBeGreaterThanOrEqual(44);
      expect(box!.height, `${name} height`).toBeGreaterThanOrEqual(44);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await details.getByRole('button', { name: 'Delete', exact: true }).click();
    for (const name of ['Yes, Delete', 'Cancel']) {
      const control = details.getByRole('button', { name, exact: true });
      await expect.poll(async () => (await control.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);
      const box = await control.boundingBox();
      expect(box!.width, `${name} width`).toBeGreaterThanOrEqual(44);
      expect(box!.height, `${name} height`).toBeGreaterThanOrEqual(44);
    }
    await details.getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.keyboard.press('Escape');
    await expect(details).toHaveCount(0);
    await expect(trigger).toBeFocused();
    // The native media button also activates with Space and returns focus again.
    await page.keyboard.press('Space');
    await expect(details).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(details).toHaveCount(0);
    await expect(trigger).toBeFocused();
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

// Retired in the no-fallback revision: delivered ActionBar parity is not a #517 layer surface.
test.describe.skip('desktop /stylist ActionBar parity', () => {
  test('keeps hover/focus reveal for non-last assistant bars and earlier-user Edit, while phone keeps the official never prop', async ({ page }) => {
    await mockClientBoundaries(page);
    await mockAmplifySession(page);
    await page.route('http://localhost:3000/chat/capabilities', (route) => route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        image_input: { available: false, types: [], max_bytes: 0, min_side_px: 0, max_side_px: 0, max_pixels: 0, max_images_per_message: 0, vision_model_configured: false },
        image_output: { max_images_per_message: 0 },
      }),
    }));
    let turn = 0;
    let seq = 0;
    await page.route('http://localhost:3000/chat', (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      turn += 1;
      const runId = `run-desktop-521#${turn}`;
      const messageId = `m${turn}`;
      const events = [
        { type: 'RUN_STARTED', threadId: 'thread-desktop-521', runId },
        { type: 'TEXT_MESSAGE_START', messageId, role: 'assistant' },
        { type: 'TEXT_MESSAGE_CONTENT', messageId, delta: 'Desktop reply ' + turn + ' complete.' },
        { type: 'TEXT_MESSAGE_END', messageId },
        { type: 'RUN_FINISHED', threadId: 'thread-desktop-521', runId, outcome: { type: 'success' } },
      ];
      const body = events.map((event) => {
        seq += 1;
        return `data: ${JSON.stringify({ ...event, metadata: { anywear: { seq } } })}\n\n`;
      }).join('');
      return route.fulfill({ contentType: 'text/event-stream', body });
    });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/stylist');
    const input = page.getByRole('textbox', { name: 'Message input', exact: true });
    const send = page.getByRole('button', { name: 'Send message', exact: true });
    await expect(input).toBeVisible();
    expect(await page.evaluate(() => matchMedia('(hover: hover)').matches)).toBe(true);
    await input.fill('First desktop question.');
    await send.click();
    await expect(page.getByText('Desktop reply 1 complete.', { exact: true })).toBeVisible();
    await input.fill('Second desktop question.');
    await send.click();
    await expect(page.getByText('Desktop reply 2 complete.', { exact: true })).toBeVisible();
    await page.mouse.move(1, 1);

    // Desktop parity: only the last assistant bar is revealed at rest; the
    // earlier assistant bar and earlier-user Edit stay hidden until pointer
    // hover or keyboard focus within that message.
    await expect(page.locator('.aui-assistant-action-bar-root:visible')).toHaveCount(1);
    await expect(page.locator('.aui-user-action-edit:visible')).toHaveCount(0);

    const firstUser = page.locator('[data-slot="aui_user-message-root"]').first();
    await expect(firstUser.locator('.aui-user-action-edit')).toBeHidden();
    const firstAssistant = page.locator('[data-slot="aui_assistant-message-root"]').first();
    await expect(firstAssistant.locator('.aui-assistant-action-bar-root')).toBeHidden();

    // Pointer hover reveal.
    await firstUser.hover();
    await expect(firstUser.locator('.aui-user-action-edit')).toBeVisible();
    await expect(firstUser.locator('.aui-user-action-edit')).toHaveAccessibleName('Edit');
    await firstAssistant.hover();
    await expect(firstAssistant.locator('.aui-assistant-action-bar-root')).toBeVisible();
    await expect(firstAssistant.locator('.aui-assistant-action-bar-root').getByRole('button', { name: 'Copy', exact: true })).toBeVisible();
    // Leaving the pointer hides both again.
    await page.mouse.move(1, 1);
    await expect(firstAssistant.locator('.aui-assistant-action-bar-root')).toBeHidden();
    await expect(firstUser.locator('.aui-user-action-edit')).toBeHidden();
    await expect(page.locator('.aui-assistant-action-bar-root:visible')).toHaveCount(1);

    // Desktop focus reveal for the earlier-user Edit: focus the message itself
    // (no hover), then Tab and Enter through the now-visible official Edit action.
    await firstUser.focus();
    await expect(firstUser).toBeFocused();
    await expect(firstUser.locator('.aui-user-action-edit')).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(firstUser.locator('.aui-user-action-edit')).toBeFocused();
    await page.keyboard.press('Enter');
    const editInput = page.locator('.aui-edit-composer-input');
    await expect(editInput).toBeVisible();
    await expect(editInput).toHaveValue('First desktop question.');
    const cancelEdit = page.getByRole('button', { name: 'Cancel', exact: true }).last();
    await cancelEdit.focus();
    await page.keyboard.press('Enter');
    await expect(editInput).toHaveCount(0);

    // Desktop focus reveal for the non-last assistant action bar: focus the
    // earlier message root with the pointer parked away, then operate its
    // official Copy / Refresh / More actions entirely by keyboard.
    await page.mouse.move(1, 1);
    await firstAssistant.focus();
    await expect(firstAssistant).toBeFocused();
    const firstBar = firstAssistant.locator('.aui-assistant-action-bar-root');
    await expect(firstBar).toBeVisible();
    await expect(firstBar.getByRole('button', { name: 'Copy', exact: true })).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(firstBar.getByRole('button', { name: 'Copy', exact: true })).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(firstBar.getByRole('button', { name: 'Refresh', exact: true })).toBeFocused();
    await page.keyboard.press('Tab');
    const more = firstBar.getByRole('button', { name: 'More', exact: true });
    await expect(more).toBeFocused();
    await page.keyboard.press('Enter');
    const exportItem = page.getByRole('menuitem', { name: 'Export as Markdown' });
    await expect(exportItem).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(more).toBeFocused();
    await expect(firstBar).toBeVisible();
    await page.keyboard.press('Space');
    await expect(exportItem).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(more).toBeFocused();
    await expect(firstBar).toBeVisible();
    // Focus is the only thing holding it open: leaving the message hides it.
    await input.focus();
    await expect(firstBar).toBeHidden();

    // Dynamic-width regression: focus tracking is width-independent. A focus
    // acquired on desktop and blurred after narrowing to phone must clear, or
    // widening back would leave earlier bars revealed at rest.
    await firstUser.focus();
    await expect(firstUser).toBeFocused();
    await expect(firstUser.locator('.aui-user-action-edit')).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await input.focus();
    await expect(input).toBeFocused();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.mouse.move(1, 1);
    await expect(firstUser.locator('.aui-user-action-edit')).toBeHidden();
    await expect(page.locator('.aui-user-action-edit:visible')).toHaveCount(0);
    await expect(page.locator('.aui-assistant-action-bar-root:visible')).toHaveCount(1);

    await firstAssistant.focus();
    await expect(firstAssistant).toBeFocused();
    await expect(firstAssistant.locator('.aui-assistant-action-bar-root')).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await input.focus();
    await expect(input).toBeFocused();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.mouse.move(1, 1);
    await expect(firstAssistant.locator('.aui-assistant-action-bar-root')).toBeHidden();
    await expect(page.locator('.aui-assistant-action-bar-root:visible')).toHaveCount(1);

    // The reverse direction keeps a genuinely focused bar through a phone→desktop
    // widen; blur after the widen still hides it again.
    await page.setViewportSize({ width: 390, height: 844 });
    const phoneEdit = firstUser.locator('.aui-user-action-edit');
    await expect(phoneEdit).toBeVisible();
    await phoneEdit.focus();
    await expect(phoneEdit).toBeFocused();
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(phoneEdit).toBeVisible();
    await expect(phoneEdit).toBeFocused();
    await input.focus();
    await expect(phoneEdit).toBeHidden();

    await page.setViewportSize({ width: 390, height: 844 });
    const phoneCopy = firstAssistant.locator('.aui-assistant-action-bar-root').getByRole('button', { name: 'Copy', exact: true });
    await phoneCopy.focus();
    await expect(phoneCopy).toBeFocused();
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(firstAssistant.locator('.aui-assistant-action-bar-root')).toBeVisible();
    await expect(phoneCopy).toBeFocused();
    await input.focus();
    await expect(firstAssistant.locator('.aui-assistant-action-bar-root')).toBeHidden();

    // Focused-button round-trip without blur: once focus is on the earlier-user
    // Edit or the earlier assistant Copy button, narrowing to phone and widening
    // back must keep the same element focused and its bar mounted/visible.
    await firstUser.focus();
    await expect(firstUser).toBeFocused();
    await page.keyboard.press('Tab');
    const focusedEdit = firstUser.locator('.aui-user-action-edit');
    await expect(focusedEdit).toBeFocused();
    await expect(focusedEdit).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(focusedEdit).toBeFocused();
    await expect(focusedEdit).toBeVisible();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.mouse.move(1, 1);
    await expect(focusedEdit).toBeFocused();
    await expect(focusedEdit).toBeVisible();
    await expect(page.locator('.aui-user-action-edit:visible')).toHaveCount(1);
    await input.focus();
    await expect(focusedEdit).toBeHidden();

    await firstAssistant.focus();
    await expect(firstAssistant).toBeFocused();
    const assistantCopy = firstAssistant.locator('.aui-assistant-action-bar-root').getByRole('button', { name: 'Copy', exact: true });
    await page.keyboard.press('Tab');
    await expect(assistantCopy).toBeFocused();
    await expect(assistantCopy).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(assistantCopy).toBeFocused();
    await expect(assistantCopy).toBeVisible();
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.mouse.move(1, 1);
    await expect(assistantCopy).toBeFocused();
    await expect(assistantCopy).toBeVisible();
    await expect(firstAssistant.locator('.aui-assistant-action-bar-root')).toBeVisible();
    await expect(page.locator('.aui-assistant-action-bar-root:visible')).toHaveCount(2);
    await input.focus();
    await expect(firstAssistant.locator('.aui-assistant-action-bar-root')).toBeHidden();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
});

test.describe('phone Step-2 Add from Outfit with accepted polling', () => {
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
    const viewResult = page.getByRole('button', { name: 'View current result', exact: true });
    await expect(viewResult).toBeVisible();
    await page.getByRole('button', { name: 'Start', exact: true }).click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/1$/);
    await page.getByRole('button', { name: 'Next: To try on', exact: true }).click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/2$/);
    await page.getByRole('button', { name: 'Add from Outfit', exact: true }).click();
    await page.getByTestId('add-from-outfit-option-outfit-eligible').getByRole('radio').click();
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/2$/);
    expect(state.roomItems).toEqual([ITEM_A, ITEM_B, ITEM_C]);
    await expect(page.getByRole('button', { name: 'Selected Jeans', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Selected Coat', exact: true })).toBeVisible();
    const accepted = await page.evaluate(async () => {
      const session = await import('/src/mobile/fittingRoomSession.ts');
      return session.getFittingRoomSession().accepted;
    });
    expect(accepted?.generationId).toBe('polling-gen');
    await page.getByTestId('top-row-back').click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/1$/);
    await page.getByTestId('top-row-back').click();
    await expect(page).toHaveURL(/\/fitting-room$/);
    await expect(page.getByRole('button', { name: 'Continue', exact: true })).toBeEnabled();
  });
});
