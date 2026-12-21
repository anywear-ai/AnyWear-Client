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
      if (path === '/users/me') return json({ id: 'test-user-id', email: 'test@anywear.local', dailyCredits: 10 });
      if (path === '/wardrobe') return json(state.items);
      if (path === '/wardrobe/categories') return json({ categories: ['Top', 'Bottom'] });
      if (path === '/outfits') return json({ outfits: state.outfits });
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
      if (roomMatch) return json(roomDetail(state, roomMatch[1]));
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
      const ids = Array.isArray(body?.wearable_item_ids) ? body.wearable_item_ids : [];
      for (const id of ids) if (!state.roomItems.includes(id)) state.roomItems.push(id);
      return json(roomDetail(state, stageMatch[1]));
    }
    const deleteMatch = path.match(/^\/vto\/generations\/([^/]+)$/);
    if (method === 'DELETE' && deleteMatch) {
      if ((state.deleteRefusalsRemaining ?? 0) > 0) {
        state.deleteRefusalsRemaining = (state.deleteRefusalsRemaining ?? 0) - 1;
        return json({ error: 'CONFLICT', message: 'This try-on could not be deleted right now.' }, 409);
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
  for (const viewport of [{ width: 390, height: 844 }, { width: 320, height: 568 }]) {
    test(`separates the active room, pressed-room group, creation and next action at ${viewport.width}`, async ({ page }) => {
      const state = makeState({ roomItems: [ITEM_A, ITEM_B] });
      state.rooms.push({ id: 'room-2', name: 'A very long second fitting room name that must wrap anywhere' });
      await setupPhone(page, state);
      await page.setViewportSize(viewport);
      await page.goto('/fitting-room');
      await expect(page.getByRole('heading', { level: 1, name: 'Fitting Room', exact: true })).toBeVisible();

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
      await page.getByRole('link', { name: 'Ask Stylist', exact: true }).click();
      await expect(page).toHaveURL(/\/fitting-room$/);
      createGate.resolve();
      await expect(group.getByRole('button', { name: 'Weekend room, 0 items, Current', exact: true })).toHaveAttribute('aria-pressed', 'true');
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    });
  }
});

test.describe('phone History Try-on details Dialog', () => {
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

test.describe('phone /stylist ActionBars', () => {
  test.use({ hasTouch: true, isMobile: true });

  test('shows every non-last assistant action and earlier-user Edit at rest with 44px targets and working Edit', async ({ page }) => {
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
    await page.setViewportSize({ width: 390, height: 844 });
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
});
