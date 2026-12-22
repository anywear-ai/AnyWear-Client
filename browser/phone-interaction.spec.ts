import { test, expect, type Page } from '@playwright/test';
import { mockClientBoundaries, expectOnlyMockedCalls, CHAT_CAPABILITIES } from './mock-boundaries';
import { mockAmplifySession } from './auth-session';

const ITEM_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ITEM_ID_2 = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const OUTFIT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ROOM_ID = '11111111-1111-4111-8111-111111111111';
const ROOM_ID_2 = '22222222-2222-4222-8222-222222222222';
const GENERATION_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const BASE_PHOTO_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const RESULT_URL = 'https://example.com/try-on-result.png';
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

function wardrobeItem(id: string, name: string, category: string) {
  return {
    id,
    ownerId: 'test-user-id',
    name,
    category,
    images: [{ imageId: `image-${id}`, url: `https://example.com/${id}.jpg`, view: null, isPrimary: true }],
    taggingStatus: 'ready',
    weatherTags: [],
    styleAttributes: { color: 'Black' },
    isPublic: false,
    imageEmbedding: null,
    taggingStateVersion: 1,
    taggingErrorCode: null,
    taggingErrorMessage: null,
    createdAt: '2026-05-05T00:00:00.000Z',
    updatedAt: '2026-05-05T00:00:00.000Z',
    archivedAt: null,
  };
}

const itemOne = wardrobeItem(ITEM_ID, 'T-Shirt', 'Top');
const itemTwo = wardrobeItem(ITEM_ID_2, 'Jeans', 'Bottom');

const outfit = {
  id: OUTFIT_ID,
  userId: 'test-user-id',
  name: 'Weekend Casual',
  createdAt: '2026-05-05T00:00:00.000Z',
  wearableItems: [{ id: ITEM_ID, name: 'T-Shirt', category: 'Top', images: itemOne.images }],
  latestGeneration: null,
  look: null,
  generationCount: 0,
};

const basePhoto = {
  id: BASE_PHOTO_ID,
  userId: 'test-user-id',
  imageId: 'image-base-photo',
  url: 'https://example.com/base-photo.jpg',
  isDefault: true,
  source: 'user',
  createdAt: '2026-06-01T00:00:00.000Z',
};

const historyRow = {
  id: GENERATION_ID,
  createdAt: '2026-06-01T00:00:00.000Z',
  status: 'Complete',
  imageId: 'image-history',
  url: 'https://example.com/history.png',
  urls: null,
  rating: null,
  promptUsed: null,
  advancedSettings: null,
  items: [{ id: ITEM_ID, name: 'T-Shirt', category: 'Top', images: itemOne.images }],
};

interface MockState {
  items: ReturnType<typeof wardrobeItem>[];
  outfits: unknown[];
  stagedIds: string[];
  rooms: { id: string; name: string }[];
  basePhotos: unknown[];
  generations: unknown[];
  generationStatus: 'Pending' | 'Processing' | 'Complete' | 'Failed';
  selection: string[];
  lookupOutfit: unknown | null;
  credits: number;
  mutations: Array<{ method: string; path: string; body: unknown; idempotencyKey?: string }>;
  generationIds: string[];
  generationRefusal?: { status: number; body: unknown };
  generationWait?: Promise<void>;
  userMeWait?: Promise<void>;
  roomCreateWait?: Promise<void>;
  basePhotoUploadUrlWait?: Promise<void>;
  roomCreateSeq?: number;
  archiveWait?: Promise<void>;
  saveOutfitWait?: Promise<void>;
  uploadUrlFailuresRemaining?: number;
  uploadSeq?: number;
  createdItemStatus?: string;
  statusStreamGate?: Promise<void>;
  statusStreamRequested?: boolean;
  generationFailuresRemaining?: number;
  itemReadWait?: Promise<void>;
  roomDetailWait?: Promise<void>;
  roomDetailRequests?: number;
  vtoStreamGate?: Promise<void>;
  generationStateVersion?: number;
  generationReads?: string[];
  itemPatchWait?: Promise<void>;
  retagWait?: Promise<void>;
  retagStatus?: string;
  itemImageUploadUrlWait?: Promise<void>;
  basePhotoListWait?: Promise<void>;
  basePhotoListOmitUploaded?: boolean;
  basePhotoListRequests?: number;
}

function makeState(overrides: Partial<MockState> = {}): MockState {
  return {
    items: [structuredClone(itemOne), structuredClone(itemTwo)],
    outfits: [],
    stagedIds: [],
    rooms: [{ id: ROOM_ID, name: 'Default Fitting Room' }],
    basePhotos: [structuredClone(basePhoto)],
    generations: [],
    generationStatus: 'Complete',
    selection: [],
    lookupOutfit: null,
    credits: 10,
    mutations: [],
    generationIds: [],
    ...overrides,
  };
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

function fittingRoomDetail(state: MockState, roomId = ROOM_ID) {
  const room = state.rooms.find((candidate) => candidate.id === roomId) ?? state.rooms[0];
  const items = roomId === ROOM_ID ? state.stagedIds : state.selection;
  return {
    id: room?.id ?? roomId,
    userId: 'test-user-id',
    name: room?.name ?? 'Default Fitting Room',
    isDefault: (room?.id ?? roomId) === ROOM_ID,
    itemCount: items.length,
    createdAt: '2026-05-01T00:00:00.000Z',
    items: items.map((id) => {
      const source = state.items.find((candidate) => candidate.id === id) ?? itemOne;
      return { ...structuredClone(source), addedAt: '2026-06-02T00:00:00.000Z' };
    }),
  };
}

function statusBody(state: MockState, id: string) {
  const complete = state.generationStatus === 'Complete';
  return {
    generation_id: id,
    status: state.generationStatus,
    state_version: state.generationStateVersion ?? 1,
    imageId: complete ? 'image-result' : null,
    url: complete ? RESULT_URL : null,
    urls: complete ? { original: RESULT_URL, thumb: RESULT_URL, display: RESULT_URL } : null,
    error_message: state.generationStatus === 'Failed' ? 'Try-on failed' : null,
    created_at: '2026-06-01T00:00:00.000Z',
    rating: null,
  };
}

async function installService(page: Page, state: MockState) {
  await page.route('http://localhost:3000/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const method = request.method();
    const body = request.postDataJSON() as unknown;

    if (method !== 'GET') {
      state.mutations.push({
        method,
        path,
        body,
        idempotencyKey: request.headers()['idempotency-key'],
      });
    }

    const json = (value: unknown, status = 200) => route.fulfill({
      status,
      contentType: 'application/json',
      body: JSON.stringify(value),
    });
    const empty = () => route.fulfill({ status: 204, body: '' });

    if (method === 'GET') {
      if (path === '/wardrobe/status/stream') {
        state.statusStreamRequested = true;
        const frames = state.items
          .filter((entry) => entry.taggingStatus === 'processing' || entry.taggingStatus === 'uploading')
          .map((entry) => ({
            item_id: entry.id,
            tagging_status: 'ready',
            state_version: entry.taggingStateVersion + 1,
            style_attributes: entry.styleAttributes,
            weather_tags: entry.weatherTags,
            error_message: null,
            images: entry.images,
          }));
        if (state.statusStreamGate) await state.statusStreamGate;
        return route.fulfill({
          status: 200,
          contentType: 'text/event-stream',
          body: frames.map((frame) => `event: status\ndata: ${JSON.stringify(frame)}\n\n`).join(''),
        });
      }
      if (path === '/users/me') {
        if (state.userMeWait) await state.userMeWait;
        return json({
          id: 'test-user-id',
          email: 'test@anywear.local',
          dailyCredits: state.credits,
          locationProvider: null,
          locationTimezone: null,
        });
      }
      if (path === '/wardrobe') return json(state.items);
      if (path === '/wardrobe/categories') return json({ categories: [] });
      if (path === '/outfits') return json({ outfits: state.outfits });
      if (path === '/outfits/lookup') return json({ outfit: state.lookupOutfit });
      if (path === '/vto/base-photos') {
        state.basePhotoListRequests = (state.basePhotoListRequests ?? 0) + 1;
        if (state.basePhotoListWait) await state.basePhotoListWait;
        const photos = state.basePhotoListOmitUploaded
          ? state.basePhotos.filter((photo) => (photo as { id?: string }).id !== 'uploaded-base-photo')
          : state.basePhotos;
        return json(photos);
      }
      if (path === '/vto/generations') {
        return json({ generations: state.generations, total: state.generations.length, page: 1, limit: 12, nextPage: null });
      }
      if (/^\/vto\/generations\/[^/]+\/stream$/.test(path)) {
        const id = path.split('/')[3]!;
        state.generationReads = [...(state.generationReads ?? []), id];
        if (state.vtoStreamGate) await state.vtoStreamGate;
        return route.fulfill({
          status: 200,
          contentType: 'text/event-stream',
          body: `event: status\ndata: ${JSON.stringify(statusBody(state, id))}\n\n`,
        });
      }
      if (/^\/vto\/generations\/[^/]+$/.test(path)) {
        const id = path.split('/')[3]!;
        state.generationReads = [...(state.generationReads ?? []), id];
        return json(statusBody(state, id));
      }
      if (path.startsWith('/wardrobe/items/')) {
        if (state.itemReadWait) await state.itemReadWait;
        const item = state.items.find((candidate) => candidate.id === path.split('/')[3]);
        return item ? json(item) : json({ code: 'NOT_FOUND', message: 'Not found' }, 404);
      }
      if (/^\/outfits\/[^/]+$/.test(path)) {
        const saved = state.outfits.find((candidate) => (candidate as { id?: string }).id === path.split('/')[2])
          ?? (outfit.id === path.split('/')[2] ? outfit : null);
        return saved ? json(saved) : json({ code: 'NOT_FOUND', message: 'Not found' }, 404);
      }
      if (path === '/weather/current') return route.fulfill({ status: 200, contentType: 'application/json', body: 'null' });
      if (path === '/weather/top-cities') return json({ locations: [], refer: null });
      if (path === '/chat/capabilities') return json(CHAT_CAPABILITIES);
      if (path === '/fitting-rooms') {
        return json({
          fittingRooms: state.rooms.map((room) => ({
            id: room.id,
            userId: 'test-user-id',
            name: room.name,
            isDefault: room.id === ROOM_ID,
            itemCount: room.id === ROOM_ID ? state.stagedIds.length : state.selection.length,
            createdAt: '2026-05-01T00:00:00.000Z',
          })),
        });
      }
      if (/^\/fitting-rooms\/[^/]+$/.test(path)) {
        state.roomDetailRequests = (state.roomDetailRequests ?? 0) + 1;
        if (state.roomDetailWait) await state.roomDetailWait;
        return json(fittingRoomDetail(state, path.split('/')[2]!));
      }
    }

    if (method === 'POST') {
      if (path === '/wardrobe/upload-url') {
        if ((state.uploadUrlFailuresRemaining ?? 0) > 0) {
          state.uploadUrlFailuresRemaining = (state.uploadUrlFailuresRemaining ?? 1) - 1;
          return json({ code: 'FORBIDDEN', message: 'Upload reservation failed' }, 403);
        }
        return json({ reservationId: 'reservation-1', upload: { url: 'https://upload.example/post', fields: { key: 'value' } } });
      }
      if (path === '/wardrobe/upload') {
        state.uploadSeq = (state.uploadSeq ?? 0) + 1;
        const itemId = `created-item-${state.uploadSeq}`;
        const taggingStatus = state.createdItemStatus ?? 'ready';
        const created = {
          ...wardrobeItem(itemId, `Created item ${state.uploadSeq}`, 'Top'),
          taggingStatus,
        };
        state.items.push(created);
        return json({ itemId, taggingStatus });
      }
      if (/^\/wardrobe\/items\/[^/]+\/archive$/.test(path)) {
        if (state.archiveWait) await state.archiveWait;
        return json({ ...itemOne, archivedAt: '2026-12-16T00:00:00.000Z' });
      }
      if (path === '/vto/base-photos/upload-url') {
        if (state.basePhotoUploadUrlWait) await state.basePhotoUploadUrlWait;
        return json({ reservationId: 'bp-reservation-1', upload: { url: 'https://upload.example/post', fields: { key: 'value' } } });
      }
      if (path === '/vto/base-photos/upload') {
        const uploaded = {
          id: 'uploaded-base-photo',
          userId: 'test-user-id',
          imageId: 'image-uploaded-base',
          url: 'https://example.com/uploaded-base.jpg',
          isDefault: false,
          source: 'user',
          createdAt: '2026-06-02T00:00:00.000Z',
        };
        if (!state.basePhotos.some((photo) => (photo as { id?: string }).id === uploaded.id)) {
          state.basePhotos = [...state.basePhotos, uploaded];
        }
        return json(uploaded);
      }
      if (path === '/vto/generations') {
        if (state.generationRefusal) {
          return json(state.generationRefusal.body, state.generationRefusal.status);
        }
        if (state.generationWait) await state.generationWait;
        if ((state.generationFailuresRemaining ?? 0) > 0) {
          state.generationFailuresRemaining = (state.generationFailuresRemaining ?? 1) - 1;
          return json({ code: 'SERVICE_UNAVAILABLE', message: 'Look request could not be confirmed' }, 503);
        }
        const id = `${GENERATION_ID}-${state.generationIds.length + 1}`;
        state.generationIds.push(id);
        return json({ generation_id: id, outfit_id: OUTFIT_ID }, 202);
      }
      if (/^\/wardrobe\/items\/[^/]+\/retag$/.test(path)) {
        if (state.retagWait) await state.retagWait;
        const id = path.split('/')[3]!;
        const status = state.retagStatus ?? 'processing';
        state.items = state.items.map((item) => (
          item.id === id
            ? {
              ...item,
              taggingStatus: status,
              taggingStateVersion: item.taggingStateVersion + (status === 'processing' ? 1 : 0),
              taggingErrorCode: null,
              taggingErrorMessage: null,
            }
            : item
        ));
        return json({ itemId: id, taggingStatus: status }, 202);
      }
      if (/^\/wardrobe\/items\/[^/]+\/upload-url$/.test(path)) {
        if (state.itemImageUploadUrlWait) await state.itemImageUploadUrlWait;
        return json({
          reservationId: 'item-image-reservation',
          upload: { url: 'https://upload.example/post', fields: { key: 'value' } },
        });
      }
      if (/^\/wardrobe\/items\/[^/]+\/upload$/.test(path)) {
        return json({
          itemId: path.split('/')[3]!,
          imageId: 'item-added-image',
          downloadUrl: 'https://example.com/item-added-image.jpg',
        });
      }
      if (path === '/outfits') {
        if (state.saveOutfitWait) await state.saveOutfitWait;
        return json({ ...outfit, id: OUTFIT_ID }, 201);
      }
      if (/^\/fitting-rooms\/[^/]+\/items$/.test(path)) {
        const ids = (body as { wearable_item_ids?: string[] } | null)?.wearable_item_ids ?? [];
        const roomId = path.split('/')[2]!;
        if (roomId === ROOM_ID) state.stagedIds = [...new Set([...state.stagedIds, ...ids])];
        else state.selection = [...new Set([...state.selection, ...ids])];
        return json(fittingRoomDetail(state, roomId));
      }
      if (path === '/fitting-rooms') {
        if (state.roomCreateWait) await state.roomCreateWait;
        state.roomCreateSeq = (state.roomCreateSeq ?? 0) + 1;
        const created = {
          id: `77777777-7777-4777-8777-${String(state.roomCreateSeq).padStart(12, '0')}`,
          name: (body as { name?: string } | null)?.name ?? 'Untitled Fitting Room',
        };
        state.rooms.push(created);
        return json({ id: created.id, userId: 'test-user-id', name: created.name, isDefault: false, itemCount: 0, createdAt: '2026-06-01T00:00:00.000Z' }, 201);
      }
    }

    if (method === 'DELETE') {
      if (/^\/fitting-rooms\/[^/]+\/items\/[^/]+$/.test(path)) {
        const itemId = path.split('/')[5];
        const roomId = path.split('/')[2];
        if (roomId === ROOM_ID) state.stagedIds = state.stagedIds.filter((id) => id !== itemId);
        else state.selection = state.selection.filter((id) => id !== itemId);
        return empty();
      }
      if (/^\/fitting-rooms\/[^/]+$/.test(path)) {
        const id = path.split('/')[2];
        state.rooms = state.rooms.filter((room) => room.id !== id);
        if (id === ROOM_ID) state.stagedIds = [];
        return empty();
      }
    }

    if (method === 'PATCH') {
      if (/^\/wardrobe\/items\/[^/]+$/.test(path)) {
        if (state.itemPatchWait) await state.itemPatchWait;
        const id = path.split('/')[3]!;
        const patch = (body as Record<string, unknown> | null) ?? {};
        state.items = state.items.map((item) => (item.id === id ? { ...item, ...patch } : item));
        return json(state.items.find((item) => item.id === id) ?? itemOne);
      }
      if (/^\/fitting-rooms\/[^/]+$/.test(path)) {
        const id = path.split('/')[2];
        const name = (body as { name?: string } | null)?.name ?? '';
        state.rooms = state.rooms.map((room) => (room.id === id ? { ...room, name } : room));
        return json(fittingRoomDetail(state, id!));
      }
    }

    return route.fallback();
  });
  await page.route('https://upload.example/**', (route) => route.fulfill({ status: 200, body: '' }));
}

async function setupPhone(page: Page, state: MockState = makeState()) {
  await mockClientBoundaries(page);
  await mockAmplifySession(page);
  await installService(page, state);
  await page.setViewportSize({ width: 390, height: 844 });
  return state;
}

function bar(page: Page) {
  return page.getByRole('navigation', { name: 'Mobile navigation' });
}

test.afterEach(({ page }) => expectOnlyMockedCalls(page));

test.describe('phone bottom bar — Option B, final icons and ledger navigation', () => {
  test('is boundaryless, icon-only, has real full-cell targets and final icon mappings', async ({ page }) => {
    await setupPhone(page);
    await page.goto('/dashboard');
    await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();
    const nav = bar(page);

    for (const label of ['Dashboard', 'Wardrobe', 'Fitting Room', 'Settings']) {
      const link = nav.getByRole('link', { name: label, exact: true });
      await expect(link).toBeVisible();
      expect(await link.innerText()).toBe('');
      await expect(link.locator('svg')).toHaveAttribute('aria-hidden', 'true');
    }
    const add = nav.getByRole('button', { name: 'Add wardrobe photo', exact: true });
    await expect(add).toBeVisible();
    expect(await add.innerText()).toBe('');
    await expect(add).not.toHaveAttribute('aria-current');
    await expect(add).not.toHaveAttribute('aria-pressed');
    await expect(add).not.toHaveAttribute('aria-selected');
    expect(await add.evaluate((element) => element.tagName)).toBe('BUTTON');
    const addIcon = add.locator('svg');
    expect(await addIcon.getAttribute('class')).toContain('lucide-plus');
    await expect(addIcon).toHaveAttribute('fill', 'none');

    const measured = await nav.evaluate((element) => {
      const wrapper = element.firstElementChild as HTMLElement;
      const cells = Array.from(wrapper.children) as HTMLElement[];
      const navStyle = getComputedStyle(element);
      return {
        nav: {
          borderTopWidth: navStyle.borderTopWidth,
          borderBottomWidth: navStyle.borderBottomWidth,
          boxShadow: navStyle.boxShadow,
          backgroundColor: navStyle.backgroundColor,
        },
        cells: cells.map((cell) => {
          const box = cell.getBoundingClientRect();
          const style = getComputedStyle(cell);
          const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
          return {
            label: cell.getAttribute('aria-label'),
            x: box.x,
            y: box.y,
            width: box.width,
            height: box.height,
            right: box.right,
            backgroundColor: style.backgroundColor,
            borderTopWidth: style.borderTopWidth,
            borderLeftWidth: style.borderLeftWidth,
            boxShadow: style.boxShadow,
            hitOwn: hit === cell || cell.contains(hit),
          };
        }),
      };
    });
    expect(measured.nav).toEqual({
      borderTopWidth: '0px',
      borderBottomWidth: '0px',
      boxShadow: 'none',
      backgroundColor: 'rgba(0, 0, 0, 0)',
    });
    expect(measured.cells.map((cell) => cell.label)).toEqual([
      'Dashboard', 'Wardrobe', 'Add wardrobe photo', 'Fitting Room', 'Settings',
    ]);
    for (const [index, cell] of measured.cells.entries()) {
      expect(cell.width, `${cell.label} width`).toBeGreaterThanOrEqual(44);
      expect(cell.height, `${cell.label} height`).toBeGreaterThanOrEqual(44);
      expect(cell.hitOwn, `${cell.label} is hit-testable`).toBe(true);
      expect(cell.backgroundColor, `${cell.label} has no cell fill`).toBe('rgba(0, 0, 0, 0)');
      expect(cell.borderTopWidth, `${cell.label} has no border`).toBe('0px');
      expect(cell.borderLeftWidth, `${cell.label} has no divider`).toBe('0px');
      expect(cell.boxShadow, `${cell.label} has no shadow`).toBe('none');
      if (index > 0) expect(cell.x).toBeGreaterThanOrEqual(measured.cells[index - 1]!.right - 0.5);
    }
    expect(await nav.locator('[role="separator"]').count()).toBe(0);
    expect(await nav.locator('span').count()).toBe(0);

    const dashboard = nav.getByRole('link', { name: 'Dashboard', exact: true });
    const wardrobe = nav.getByRole('link', { name: 'Wardrobe', exact: true });
    await expect(dashboard).toHaveAttribute('aria-current', 'page');
    await expect(wardrobe).not.toHaveAttribute('aria-current');
    // #521: the phone Dashboard is Lucide House, heavier-stroke-only, no fill.
    expect(await dashboard.locator('svg').getAttribute('class')).toContain('lucide-house');
    expect(await dashboard.locator('svg').getAttribute('fill')).toBe('none');
    expect(await dashboard.locator('svg').getAttribute('stroke-width')).toBe('2.75');
    expect(await wardrobe.locator('svg').getAttribute('fill')).toBe('none');
    expect(await dashboard.evaluate((element) => getComputedStyle(element).color))
      .not.toBe(await wardrobe.evaluate((element) => getComputedStyle(element).color));

    // A different root pushes; it does not replace.
    const before = await page.evaluate(() => history.length);
    await wardrobe.click();
    await expect(page).toHaveURL(/\/wardrobe$/);
    // A top-level root reached from another root shows no Back or leading slot.
    await expect(page.getByTestId('top-row-back')).toHaveCount(0);
    await expect(page.getByTestId('top-row-back-slot')).toHaveCount(0);
    expect(await page.evaluate(() => history.length)).toBe(before + 1);
    await expect(wardrobe).toHaveAttribute('aria-current', 'page');

    // The cued root is a strict no-op: no route, history, slide or focus reset.
    const urlBefore = page.url();
    const historyBefore = await page.evaluate(() => history.length);
    await wardrobe.click();
    expect(page.url()).toBe(urlBefore);
    expect(await page.evaluate(() => history.length)).toBe(historyBefore);
    await expect(page.getByTestId('top-row-back')).toHaveCount(0);

    // Fitting Room selected cue is heavier-stroke-only, no fill.
    await nav.getByRole('link', { name: 'Fitting Room', exact: true }).click();
    await expect(page).toHaveURL(/\/fitting-room$/);
    const fittingLink = nav.getByRole('link', { name: 'Fitting Room', exact: true });
    await expect(fittingLink).toHaveAttribute('aria-current', 'page');
    const fittingIcon = fittingLink.locator('svg');
    expect(await fittingIcon.getAttribute('class')).toContain('lucide-square-user-round');
    expect(await fittingIcon.getAttribute('fill')).toBe('none');
    expect(await fittingIcon.getAttribute('stroke-width')).toBe('2.75');
    expect(await fittingLink.evaluate((element) => getComputedStyle(element).color))
      .not.toBe(await nav.getByRole('link', { name: 'Settings', exact: true }).evaluate((element) => getComputedStyle(element).color));

    // Settings selected cue is also heavier stroke only.
    await nav.getByRole('link', { name: 'Settings', exact: true }).click();
    await expect(page).toHaveURL(/\/settings$/);
    const settingsLink = nav.getByRole('link', { name: 'Settings', exact: true });
    await expect(settingsLink).toHaveAttribute('aria-current', 'page');
    expect(await settingsLink.locator('svg').getAttribute('fill')).toBe('none');
    expect(await settingsLink.locator('svg').getAttribute('stroke-width')).toBe('2.75');

    // /stylist is not a root-branch child: nothing is cued.
    await page.goto('/stylist');
    await expect(page.getByRole('heading', { level: 1, name: 'Stylist' })).toBeAttached();
    await expect(nav).toBeVisible();
    expect(await nav.locator('[aria-current]').count()).toBe(0);
    for (const icon of await nav.locator('svg').all()) {
      expect(await icon.getAttribute('fill')).toBe('none');
      expect(await icon.getAttribute('stroke-width')).toBe('2');
    }
  });

  test('descendant roots use location, and press feedback is transient and reduced-motion safe', async ({ page }) => {
    await setupPhone(page);
    await page.goto('/dashboard');
    const nav = bar(page);
    const add = nav.getByRole('button', { name: 'Add wardrobe photo', exact: true });
    const box = await add.boundingBox();
    const center: [number, number] = [box!.x + box!.width / 2, box!.y + box!.height / 2];

    await page.mouse.move(...center);
    await page.mouse.down();
    await expect.poll(() => add.evaluate((element) => Number(getComputedStyle(element).opacity))).toBeLessThan(0.8);
    expect(await add.evaluate((element) => getComputedStyle(element).backgroundColor)).toBe('rgba(0, 0, 0, 0)');
    await page.mouse.up();
    await expect.poll(() => add.evaluate((element) => Number(getComputedStyle(element).opacity))).toBe(1);

    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.mouse.move(...center);
    await page.mouse.down();
    await page.waitForTimeout(150);
    expect(await add.evaluate((element) => getComputedStyle(element).opacity)).toBe('1');
    await page.mouse.up();
    await page.emulateMedia({ reducedMotion: 'no-preference' });

    await nav.getByRole('link', { name: 'Settings', exact: true }).click();
    await expect(page).toHaveURL(/\/settings$/);
    await page.getByRole('link', { name: 'Account information' }).click();
    await expect(page).toHaveURL(/\/settings\/account$/);
    const settings = nav.getByRole('link', { name: 'Settings', exact: true });
    await expect(settings).toHaveAttribute('aria-current', 'location');
    await expect(page.getByTestId('top-row-back')).toHaveAccessibleName('Back');

    // Clicking the cued descendant root is also a strict no-op.
    const urlBefore = page.url();
    const historyBefore = await page.evaluate(() => history.length);
    await settings.click();
    expect(page.url()).toBe(urlBefore);
    expect(await page.evaluate(() => history.length)).toBe(historyBefore);

    // Centre Add from a signed-in route pushes the dedicated page, not a Drawer.
    await add.click();
    await expect(page).toHaveURL(/\/wardrobe\/add-photo$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Add wardrobe photo' })).toBeVisible();
    expect(await nav.locator('[aria-current]').count()).toBe(0);
    await expect(page.getByTestId('top-row-back')).toHaveAccessibleName('Back');
  });

  test('keyboard order, focus-visible and keyboard activation work for all five cells', async ({ page }) => {
    await setupPhone(page);
    await page.goto('/dashboard');
    const nav = bar(page);
    const first = nav.getByRole('link', { name: 'Dashboard', exact: true });
    await first.focus();
    const order: string[] = [];
    for (let index = 0; index < 5; index += 1) {
      const state = await page.evaluate(() => {
        const element = document.activeElement as HTMLElement | null;
        if (!element) return null;
        return {
          name: element.getAttribute('aria-label') ?? element.textContent?.trim() ?? '',
          focusVisible: element.matches(':focus-visible'),
          focusCue: getComputedStyle(element).boxShadow !== 'none' || getComputedStyle(element).outlineStyle !== 'none',
          backgroundColor: getComputedStyle(element).backgroundColor,
        };
      });
      expect(state, `slot ${index}`).not.toBeNull();
      order.push(state!.name);
      expect(state!.focusVisible).toBe(true);
      expect(state!.focusCue).toBe(true);
      expect(state!.backgroundColor).toBe('rgba(0, 0, 0, 0)');
      if (index < 4) await page.keyboard.press('Tab');
    }
    expect(order).toEqual(['Dashboard', 'Wardrobe', 'Add wardrobe photo', 'Fitting Room', 'Settings']);

    await page.goto('/dashboard');
    await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();
    await nav.getByRole('link', { name: 'Wardrobe', exact: true }).focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/wardrobe$/);
    const add = nav.getByRole('button', { name: 'Add wardrobe photo', exact: true });
    await add.focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/wardrobe\/add-photo$/);
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });
});

test.describe('unified top-row Back — reserved slot, chronology and cold fallbacks', () => {
  test('keeps the fixed 44×44 non-root slot, 52px row, 16px gutters and 8px gaps, and no root slot', async ({ page }) => {
    await setupPhone(page);
    await page.goto('/dashboard');
    await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();
    const header = page.getByTestId('shell-top-row');

    const measure = () => header.evaluate((element) => {
      const rect = (target: Element | null | undefined) => {
        if (!target) return null;
        const box = target.getBoundingClientRect();
        return { x: box.x, y: box.y, width: box.width, height: box.height, right: box.right, bottom: box.bottom };
      };
      const slot = element.querySelector('[data-testid="top-row-back-slot"]');
      const title = element.querySelector(':scope > span');
      const ask = element.querySelector('a[href="/stylist"]');
      const tablist = element.querySelector('[role="tablist"]');
      const back = element.querySelector('[data-testid="top-row-back"]');
      return {
        header: rect(element),
        slot: rect(slot),
        title: rect(title),
        ask: rect(ask),
        tablist: rect(tablist),
        slotChildren: slot?.children.length ?? null,
        back: back !== null,
      };
    });

    const cold = await measure();
    expect(Math.round(cold.header.height)).toBe(52);
    expect(cold.slot).toBeNull();
    expect(Math.round(cold.title!.x)).toBe(16);
    expect(Math.round(cold.ask!.right)).toBe(374);
    expect(Math.round(cold.ask!.height)).toBe(44);
    expect(Math.round(cold.ask!.x - cold.title!.right)).toBe(8);
    expect(cold.back).toBe(false);
    // A top-level root has no leading return slot, focus stop or AT node.
    expect(await page.getByRole('button', { name: 'Back', exact: true }).count()).toBe(0);

    await bar(page).getByRole('link', { name: 'Wardrobe', exact: true }).click();
    await expect(page).toHaveURL(/\/wardrobe$/);
    await expect(page.getByRole('tab', { name: 'Active', exact: true })).toBeVisible();
    const warmRoot = await measure();
    expect(warmRoot.back).toBe(false);
    expect(warmRoot.slot).toBeNull();
    expect(warmRoot.title).toBeNull();
    expect(warmRoot.tablist).not.toBeNull();
    expect(Math.round(warmRoot.tablist!.x)).toBe(16);
    expect(Math.round(warmRoot.tablist!.height)).toBe(44);
    expect(Math.round(warmRoot.ask!.right)).toBe(374);
    expect(Math.round(warmRoot.ask!.height)).toBe(44);
    expect(Math.round(warmRoot.ask!.x - warmRoot.tablist!.right)).toBe(8);

    await bar(page).getByRole('button', { name: 'Add wardrobe photo', exact: true }).click();
    await expect(page).toHaveURL(/\/wardrobe\/add-photo$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Add wardrobe photo' })).toBeVisible();
    const child = await measure();
    expect(child.back).toBe(true);
    expect(Math.round(child.header.height)).toBe(52);
    expect(Math.round(child.slot!.width)).toBe(44);
    expect(Math.round(child.slot!.height)).toBe(44);
    expect(child.slotChildren).toBe(1);
    expect(Math.round(child.title!.x)).toBe(68);
    expect(Math.round(child.ask!.right)).toBe(374);
    expect(Math.round(child.ask!.height)).toBe(44);
    expect(Math.round(child.title!.x - child.slot!.right)).toBe(8);
    expect(Math.round(child.ask!.x - child.title!.right)).toBe(8);

    const back = page.getByTestId('top-row-back');
    await expect(back).toBeVisible();
    await expect(back).toHaveAccessibleName('Back');
    await expect(back).toHaveText('');
    const backBox = await back.boundingBox();
    expect(Math.round(backBox!.width)).toBe(44);
    expect(Math.round(backBox!.height)).toBe(44);
    expect(await back.locator('svg').getAttribute('aria-hidden')).toBe('true');
    await expect(back.locator('svg')).toHaveCount(1);
    await expect(back).not.toHaveAttribute('aria-current');
    await expect(back).not.toHaveAttribute('aria-pressed');
    await expect(back).not.toHaveAttribute('aria-selected');

    await back.click();
    await expect(page).toHaveURL(/\/wardrobe$/);
    const returned = await measure();
    expect(returned.back).toBe(false);
    expect(returned.slot).toBeNull();
    expect(returned.tablist).not.toBeNull();
  });

  test('pops chronologically to the actually displayed predecessor across roots, stylist and the camera page', async ({ page }) => {
    await setupPhone(page);
    await page.route('http://localhost:3000/chat/threads/**', (route) => {
      const threadId = new URL(route.request().url()).pathname.split('/')[3] ?? 'unknown';
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ thread_id: threadId, messages: [], next_cursor: null }),
      });
    });
    await page.goto('/dashboard');
    await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();
    const nav = bar(page);

    await nav.getByRole('link', { name: 'Wardrobe', exact: true }).click();
    await nav.getByRole('link', { name: 'Settings', exact: true }).click();
    await nav.getByRole('link', { name: 'Fitting Room', exact: true }).click();
    await expect(page).toHaveURL(/\/fitting-room$/);
    // Every root is free of Back, but each root-to-root entry is still observed history.
    await expect(page.getByTestId('top-row-back')).toHaveCount(0);
    await expect(page.getByTestId('top-row-back-slot')).toHaveCount(0);
    await page.goBack();
    await expect(page).toHaveURL(/\/settings$/);
    await expect(page.getByTestId('top-row-back')).toHaveCount(0);
    await page.goBack();
    await expect(page).toHaveURL(/\/wardrobe$/);
    await expect(page.getByTestId('top-row-back')).toHaveCount(0);
    await page.goBack();
    await expect(page).toHaveURL(/\/dashboard$/);
    expect(await page.getByTestId('top-row-back-slot').count()).toBe(0);

    // Warm /stylist and warm camera page both pop back to the actual invoker.
    await page.getByRole('link', { name: 'Ask Stylist', exact: true }).click();
    await expect(page).toHaveURL(/\/stylist$/);
    await expect(page.getByTestId('top-row-back')).toHaveAccessibleName('Back');
    await page.getByTestId('top-row-back').click();
    await expect(page).toHaveURL(/\/dashboard$/);

    await page.getByRole('link', { name: 'Ask Stylist', exact: true }).click();
    await expect(page).toHaveURL(/\/stylist$/);
    await nav.getByRole('button', { name: 'Add wardrobe photo', exact: true }).click();
    await expect(page).toHaveURL(/\/wardrobe\/add-photo$/);
    await expect(page.getByTestId('top-row-back')).toHaveAccessibleName('Back');
    await page.getByTestId('top-row-back').click();
    await expect(page).toHaveURL(/\/stylist$/);
    await page.getByTestId('top-row-back').click();
    await expect(page).toHaveURL(/\/dashboard$/);
  });
  test('cold children replace to their parent with exact names, no predecessor and heading focus', async ({ page }) => {
    const state = await setupPhone(page);
    state.outfits = [structuredClone(outfit)];
    await page.goto(`/wardrobe/items/${ITEM_ID}`);
    await expect(page.getByRole('heading', { level: 1, name: 'Item Details' })).toBeVisible();
    const itemBack = page.getByRole('button', { name: 'Back to Wardrobe', exact: true });
    await expect(itemBack).toBeVisible();
    await expect(itemBack).toHaveText('');
    await expect(page.getByRole('button', { name: 'Back', exact: true })).toHaveCount(0);
    expect(await page.locator('a, button').filter({ hasText: /Back to/ }).count()).toBe(0);

    const installLog = () => page.evaluate(() => {
      Reflect.set(window, '__transitionLog', [] as string[]);
      const element = document.querySelector('[data-testid="route-region"]') as HTMLElement;
      new MutationObserver(() => {
        const log = Reflect.get(window, '__transitionLog') as string[];
        for (const name of ['anywear-screen-forward', 'anywear-screen-back']) {
          if (element.classList.contains(name) && log[log.length - 1] !== name) log.push(name);
        }
      }).observe(element, { attributes: true, attributeFilter: ['class'] });
    });

    await installLog();
    const historyBefore = await page.evaluate(() => history.length);
    await itemBack.click();
    await expect(page).toHaveURL(/\/wardrobe$/);
    expect(await page.evaluate(() => history.length)).toBe(historyBefore);
    expect(await page.evaluate(() => Reflect.get(window, '__transitionLog'))).toEqual([]);
    await expect(page.getByTestId('top-row-back')).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => (document.activeElement as HTMLElement | null)?.tagName)).toBe('H1');
    expect(await page.evaluate(() => (document.activeElement as HTMLElement | null)?.textContent)).toBe('Wardrobe');

    // Edit Outfit cold fallback lands on the existing My Outfits region.
    await page.goto(`/wardrobe/outfits/${OUTFIT_ID}`);
    await expect(page.getByRole('heading', { level: 1, name: 'Edit Outfit' })).toBeVisible();
    const outfitBack = page.getByRole('button', { name: 'Back to My outfits', exact: true });
    await expect(outfitBack).toBeVisible();
    await expect(outfitBack).toHaveText('');
    await installLog();
    const outfitHistory = await page.evaluate(() => history.length);
    await outfitBack.click();
    await expect(page).toHaveURL(/\/wardrobe$/);
    expect(await page.evaluate(() => history.length)).toBe(outfitHistory);
    expect(await page.evaluate(() => Reflect.get(window, '__transitionLog'))).toEqual([]);
    await expect(page.getByTestId('top-row-back')).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => (document.activeElement as HTMLElement | null)?.getAttribute('aria-label')))
      .toBe('My Outfits');
    expect(await page.evaluate(() => (document.activeElement as HTMLElement | null)?.textContent)).toContain('My Outfits');
    await expect(page.evaluate(() => window.location.search)).resolves.toBe('');

    // The arrival intent was consumed: a later independent visit does not refocus or scroll it.
    await bar(page).getByRole('link', { name: 'Dashboard', exact: true }).click();
    await expect(page).toHaveURL(/\/dashboard$/);
    await bar(page).getByRole('link', { name: 'Wardrobe', exact: true }).click();
    await expect(page).toHaveURL(/\/wardrobe$/);
    expect(await page.evaluate(() => (document.activeElement as HTMLElement | null)?.getAttribute('aria-label')))
      .not.toBe('My Outfits');

    // Settings child cold fallback.
    await page.goto('/settings/account');
    await expect(page.getByRole('heading', { level: 1, name: 'Account information' })).toBeVisible();
    const settingsBack = page.getByRole('button', { name: 'Back to All settings', exact: true });
    await expect(settingsBack).toBeVisible();
    await expect(settingsBack).toHaveText('');
    const settingsHistory = await page.evaluate(() => history.length);
    await installLog();
    await settingsBack.click();
    await expect(page).toHaveURL(/\/settings$/);
    expect(await page.evaluate(() => history.length)).toBe(settingsHistory);
    expect(await page.evaluate(() => Reflect.get(window, '__transitionLog'))).toEqual([]);
    await expect(page.getByTestId('top-row-back')).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => (document.activeElement as HTMLElement | null)?.textContent)).toBe('Settings');
  });

  test('fresh roots and cold non-root routes have no Back; roots have no slot and non-roots keep the empty 44px slot', async ({ page }) => {
    await setupPhone(page);
    for (const path of ['/dashboard', '/wardrobe', '/fitting-room', '/settings']) {
      await page.goto(path);
      expect(await page.getByTestId('top-row-back').count(), `${path} has no Back`).toBe(0);
      expect(await page.getByTestId('top-row-back-slot').count(), `${path} has no leading return slot`).toBe(0);
    }
    for (const path of ['/stylist', '/wardrobe/add-photo']) {
      await page.goto(path);
      await expect(page.getByTestId('top-row-back-slot')).toBeVisible();
      const box = await page.getByTestId('top-row-back-slot').boundingBox();
      expect(Math.round(box!.width)).toBe(44);
      expect(Math.round(box!.height)).toBe(44);
      expect(await page.getByTestId('top-row-back').count(), `${path} has no Back`).toBe(0);
    }
  });
  test('phone auth pages keep directional transitions with no bar, Back slot or Android coordinator', async ({ page }) => {
    await mockClientBoundaries(page);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/login');
    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Mobile navigation' })).toHaveCount(0);
    await expect(page.getByRole('navigation', { name: 'Section navigation' })).toHaveCount(0);
    await expect(page.getByTestId('top-row-back-slot')).toHaveCount(0);
    await page.evaluate(() => {
      Reflect.set(window, '__authPhoneLog', [] as string[]);
      const element = document.querySelector('main > div') as HTMLElement;
      new MutationObserver(() => {
        const log = Reflect.get(window, '__authPhoneLog') as string[];
        for (const name of ['anywear-screen-forward', 'anywear-screen-back']) {
          if (element.classList.contains(name) && log[log.length - 1] !== name) log.push(name);
        }
      }).observe(element, { attributes: true, attributeFilter: ['class'] });
    });
    await page.getByRole('link', { name: "Don't have an account? Sign up" }).click();
    await expect(page).toHaveURL(/\/register$/);
    await expect(page.getByRole('heading', { name: 'Create an account' })).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Mobile navigation' })).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => Reflect.get(window, '__authPhoneLog'))).toContain('anywear-screen-forward');
    await page.goBack();
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
    await expect.poll(() => page.evaluate(() => Reflect.get(window, '__authPhoneLog'))).toContain('anywear-screen-back');
  });

  test('root-to-root travel has no directional class; other pushes and pops animate, reduced motion is instant', async ({ page }) => {
    await setupPhone(page);
    // A /stylist visit may hydrate the official runtime's thread history after
    // the transition has settled. It is unrelated to this route-motion test;
    // answer its empty paged history so the boundary check remains about calls
    // this flow actually makes.
    await page.route('http://localhost:3000/chat/threads/**', (route) => {
      const threadId = new URL(route.request().url()).pathname.split('/')[3] ?? 'unknown';
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ thread_id: threadId, messages: [], next_cursor: null }),
      });
    });
    await page.goto('/dashboard');
    await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();
    await page.evaluate(() => {
      Reflect.set(window, '__transitionLog', [] as string[]);
      const element = document.querySelector('[data-testid="route-region"]') as HTMLElement;
      new MutationObserver(() => {
        const log = Reflect.get(window, '__transitionLog') as string[];
        for (const name of ['anywear-screen-forward', 'anywear-screen-back']) {
          if (element.classList.contains(name) && log[log.length - 1] !== name) log.push(name);
        }
      }).observe(element, { attributes: true, attributeFilter: ['class'] });
    });
    // Keep the 220ms animation class observable while the test reads its computed
    // animation; reduced-motion still overrides the name with `none`.
    await page.addStyleTag({
      content: '[data-testid="route-region"].anywear-screen-forward, [data-testid="route-region"].anywear-screen-back { animation-duration: 3s !important; }',
    });

    // Root-to-root: PUSH in the ledger, but no directional class or animation.
    await bar(page).getByRole('link', { name: 'Wardrobe', exact: true }).click();
    await expect(page).toHaveURL(/\/wardrobe$/);
    expect(await page.evaluate(() => Reflect.get(window, '__transitionLog'))).toEqual([]);

    // A non-root push still enters from the right.
    await page.getByRole('link', { name: 'Ask Stylist', exact: true }).click();
    await expect(page).toHaveURL(/\/stylist$/);
    await expect.poll(() => page.evaluate(() => Reflect.get(window, '__transitionLog'))).toContain('anywear-screen-forward');
    const animation = await page.getByTestId('route-region').evaluate((element) => ({
      name: getComputedStyle(element).animationName,
      duration: getComputedStyle(element).animationDuration,
    }));
    expect(animation.name).toBe('anywear-screen-forward');
    expect(animation.duration).not.toBe('0s');

    await page.getByTestId('top-row-back').click();
    await expect(page).toHaveURL(/\/wardrobe$/);
    await expect.poll(() => page.evaluate(() => Reflect.get(window, '__transitionLog'))).toContain('anywear-screen-back');

    // Reset the log: the next root pair is still lateral, the following non-root is not.
    await page.evaluate(() => Reflect.set(window, '__transitionLog', [] as string[]));
    await bar(page).getByRole('link', { name: 'Settings', exact: true }).click();
    await expect(page).toHaveURL(/\/settings$/);
    expect(await page.evaluate(() => Reflect.get(window, '__transitionLog'))).toEqual([]);
    await page.getByRole('link', { name: 'Ask Stylist', exact: true }).click();
    await expect(page).toHaveURL(/\/stylist$/);
    await expect.poll(() => page.evaluate(() => Reflect.get(window, '__transitionLog'))).toContain('anywear-screen-forward');
    await page.getByTestId('top-row-back').click();
    await expect(page).toHaveURL(/\/settings$/);
    await expect.poll(() => page.evaluate(() => Reflect.get(window, '__transitionLog'))).toContain('anywear-screen-back');

    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/dashboard');
    await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();
    await page.getByRole('link', { name: 'Ask Stylist', exact: true }).click();
    await expect(page).toHaveURL(/\/stylist$/);
    const reduced = await page.getByTestId('route-region').evaluate((element) => ({
      name: getComputedStyle(element).animationName,
      duration: getComputedStyle(element).animationDuration,
    }));
    expect(reduced.name).toBe('none');
    await expect(page.getByTestId('top-row-back')).toHaveAccessibleName('Back');
    await page.getByTestId('top-row-back').click();
    await expect(page).toHaveURL(/\/dashboard$/);
  });
});

test.describe('Settings route strip — links, wrap and non-colour cue', () => {
  test('shows all three visible route links below the stable Settings top row, never tabs', async ({ page }) => {
    await setupPhone(page);
    await page.goto('/settings/account');
    await expect(page.getByRole('heading', { level: 1, name: 'Account information' })).toBeVisible();
    const header = page.getByTestId('shell-top-row');
    expect(await header.evaluate((element) => (element.children[1] as HTMLElement).textContent)).toBe('Settings');
    expect(await page.getByTestId('top-row-back-slot').evaluate((element) => element.getBoundingClientRect().x)).toBe(16);

    const strip = page.getByRole('navigation', { name: 'Section navigation' });
    await expect(strip).toBeVisible();
    const links = strip.getByRole('link');
    await expect(links).toHaveCount(3);
    await expect(strip.getByRole('link', { name: 'Account', exact: true })).toHaveAttribute('aria-current', 'page');
    await expect(strip.locator('[role="tablist"], [role="tab"], [aria-selected]')).toHaveCount(0);
    const current = strip.getByRole('link', { name: 'Account', exact: true });
    const other = strip.getByRole('link', { name: 'Device', exact: true });
    const currentStyle = await current.evaluate((element) => ({
      fontWeight: getComputedStyle(element).fontWeight,
      decoration: getComputedStyle(element).textDecorationLine,
    }));
    const otherStyle = await other.evaluate((element) => ({
      fontWeight: getComputedStyle(element).fontWeight,
      decoration: getComputedStyle(element).textDecorationLine,
    }));
    expect(currentStyle.fontWeight).not.toBe(otherStyle.fontWeight);
    expect(currentStyle.decoration).toContain('underline');

    const fit = await strip.evaluate((element) => {
      const rect = (child: Element) => {
        const box = child.getBoundingClientRect();
        return { x: box.x, y: box.y, width: box.width, height: box.height, right: box.right, bottom: box.bottom };
      };
      return {
        links: Array.from(element.querySelectorAll('a')).map((link) => ({
          ...rect(link),
          text: link.textContent,
          scrollWidth: link.scrollWidth,
          clientWidth: link.clientWidth,
        })),
        clientWidth: element.clientWidth,
        scrollWidth: element.scrollWidth,
        stripY: element.getBoundingClientRect().y,
      };
    });
    for (const link of fit.links) {
      expect(link.width).toBeGreaterThanOrEqual(44);
      expect(link.height).toBeGreaterThanOrEqual(44);
      expect(link.scrollWidth).toBeLessThanOrEqual(link.clientWidth + 1);
      expect(link.right).toBeLessThanOrEqual(390);
      expect(link.x).toBeGreaterThanOrEqual(0);
    }
    expect(fit.stripY).toBeGreaterThanOrEqual(52);
    expect(fit.scrollWidth).toBeLessThanOrEqual(fit.clientWidth + 1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);

    // Larger text wraps visibly, not clipped or hidden.
    await page.evaluate(() => { document.documentElement.style.fontSize = '24px'; });
    await expect.poll(() => strip.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
    for (const name of ['Account', 'Location', 'Device']) {
      await expect(strip.getByRole('link', { name, exact: true })).toBeVisible();
    }
    await page.evaluate(() => { document.documentElement.style.fontSize = ''; });
  });
});

test.describe('dedicated phone Add wardrobe photo page', () => {
  test('both entries push it, it is un-cued and upload-only in a phone browser', async ({ page }) => {
    const state = await setupPhone(page);
    await page.goto('/dashboard');
    await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();
    const nav = bar(page);

    const before = await page.evaluate(() => history.length);
    await nav.getByRole('button', { name: 'Add wardrobe photo', exact: true }).click();
    await expect(page).toHaveURL(/\/wardrobe\/add-photo$/);
    expect(await page.evaluate(() => history.length)).toBe(before + 1);
    await expect(page.getByRole('heading', { level: 1, name: 'Add wardrobe photo' })).toBeVisible();
    expect(await nav.locator('[aria-current]').count()).toBe(0);
    await expect(page.getByRole('button', { name: 'Choose image to upload', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Take photo', exact: true })).toHaveCount(0);
    expect(await page.locator('input[type="file"][accept="image/*"]').count()).toBe(0);
    await expect(page.getByText(/permission|unavailable|denied/i)).toHaveCount(0);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.locator('[data-slot="drawer-content"]')).toHaveCount(0);

    // Warm Back returns to the actual invoker.
    await page.getByTestId('top-row-back').click();
    await expect(page).toHaveURL(/\/dashboard$/);

    // Wardrobe Add Item pushes the same page.
    await nav.getByRole('link', { name: 'Wardrobe', exact: true }).click();
    await expect(page).toHaveURL(/\/wardrobe$/);
    const historyBefore = await page.evaluate(() => history.length);
    await page.getByRole('button', { name: 'Add Item', exact: true }).click();
    await expect(page).toHaveURL(/\/wardrobe\/add-photo$/);
    expect(await page.evaluate(() => history.length)).toBe(historyBefore + 1);
    await expect(page.getByRole('dialog')).toHaveCount(0);

    // Cancelled/no-file stays on the page with upload still available.
    await page.locator('#add-photo-image').setInputFiles([]);
    await expect(page.getByText('No photo was added. Choose an image to upload to continue.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Choose image to upload', exact: true })).toBeEnabled();

    // A warm single-photo success pops to the invoker (Wardrobe).
    await page.locator('#add-photo-image').setInputFiles([{ name: 'tee.png', mimeType: 'image/png', buffer: TINY_PNG }]);
    await expect(page.getByRole('list', { name: 'Added photos' })).toContainText('tee.png');
    await page.getByRole('button', { name: 'Upload & Auto-Tag', exact: true }).click();
    await expect(page).toHaveURL(/\/wardrobe$/);
    expect(state.mutations.filter((entry) => entry.path === '/wardrobe/upload-url')).toHaveLength(1);
    expect(state.mutations.filter((entry) => entry.path === '/wardrobe/upload')).toHaveLength(1);
    // #521: Wardrobe is an exact root, so even the warm Dashboard→Wardrobe entry has no Back.
    await expect(page.getByTestId('top-row-back')).toHaveCount(0);
    await expect(page.getByRole('tab', { name: 'Active', exact: true })).toBeVisible();
  });

  test('cold direct single success replaces to /wardrobe; multi stays with summary and retry', async ({ page }) => {
    await setupPhone(page);
    await page.goto('/wardrobe/add-photo');
    await expect(page.getByTestId('top-row-back')).toHaveCount(0);
    const historyBefore = await page.evaluate(() => history.length);
    await page.locator('#add-photo-image').setInputFiles([{ name: 'cold.png', mimeType: 'image/png', buffer: TINY_PNG }]);
    await page.getByRole('button', { name: 'Upload & Auto-Tag', exact: true }).click();
    await expect(page).toHaveURL(/\/wardrobe$/);
    expect(await page.evaluate(() => history.length)).toBe(historyBefore);
    await expect(page.getByTestId('top-row-back')).toHaveCount(0);

    await page.goto('/wardrobe/add-photo');
    await page.locator('#add-photo-image').setInputFiles([
      { name: 'one.png', mimeType: 'image/png', buffer: TINY_PNG },
      { name: 'two.png', mimeType: 'image/png', buffer: TINY_PNG },
    ]);
    await page.getByRole('button', { name: 'Add 2 items', exact: true }).click();
    await expect(page.getByText('2 items added, 0 failed')).toBeVisible();
    await expect(page).toHaveURL(/\/wardrobe\/add-photo$/);
    await expect(page.locator('[data-slot="progress"]')).toBeVisible();
  });

  test.describe('Android shell', () => {
    test.use({
      userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/UQ1A.240105.004) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/120.0.6099.230 Mobile Safari/537.36',
      hasTouch: true,
    });

    test('offers user-activated Take photo via the exact Tier A input and upload always', async ({ page }) => {
      await page.addInitScript(() => {
        Reflect.set(window, 'isTauri', true);
      });
      await setupPhone(page);
      await page.goto('/wardrobe/add-photo');
      await expect(page.getByRole('button', { name: 'Take photo', exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Choose image to upload', exact: true })).toBeVisible();
      const camera = page.locator('input[type="file"][accept="image/*"]');
      await expect(camera).toHaveCount(1);
      await expect(camera).toHaveAttribute('capture', 'environment');
      await expect(camera).toHaveAttribute('type', 'file');

      const chooserPromise = page.waitForEvent('filechooser');
      await page.getByRole('button', { name: 'Take photo', exact: true }).click();
      const chooser = await chooserPromise;
      await chooser.setFiles([{ name: 'camera.png', mimeType: 'image/png', buffer: TINY_PNG }]);
      await expect(page.getByRole('list', { name: 'Added photos' })).toContainText('camera.png');
      await expect(page.getByText(/permission|unavailable|denied/i)).toHaveCount(0);
    });
  });
});

test.describe('three-way Wardrobe tabs fit at phone width', () => {
  for (const viewport of [{ width: 390, height: 844 }, { width: 320, height: 568 }]) {
    test(`keeps all three labels inside the top-row equal controls with real tab treatment at ${viewport.width}`, async ({ page }) => {
      await setupPhone(page);
      await page.setViewportSize(viewport);
      await page.goto('/wardrobe');
      await expect(page.getByRole('heading', { name: 'Wardrobe', exact: true })).toBeVisible();

      const tablist = page.getByRole('tablist');
      await expect(tablist).toHaveCount(1);
      await expect(tablist).toBeVisible();
      await expect(page.getByTestId('shell-top-row').getByRole('tablist')).toHaveCount(1);
      await expect(page.getByTestId('top-row-back')).toHaveCount(0);
      await expect(page.getByTestId('top-row-back-slot')).toHaveCount(0);
      await expect(page.getByText('Ask Stylist', { exact: true })).toBeVisible();
      const askBox = await page.getByRole('link', { name: 'Ask Stylist', exact: true }).boundingBox();
      expect(askBox!.height).toBeGreaterThanOrEqual(44);
      const headerBox = await page.getByTestId('shell-top-row').boundingBox();
      expect(Math.round(headerBox!.height)).toBe(52);

      const active = page.getByRole('tab', { name: 'Active', exact: true });
      const storage = page.getByRole('tab', { name: 'Storage Box', exact: true });
      const outfits = page.getByRole('tab', { name: 'My Outfits', exact: true });
      await expect(active).toHaveAttribute('aria-selected', 'true');
      await expect(storage).toHaveAttribute('aria-selected', 'false');
      await expect(outfits).toHaveAttribute('aria-selected', 'false');
      expect(await page.locator('[role="tabpanel"]').count()).toBe(3);
      expect(await page.locator('[role="tabpanel"]:not([hidden])').count()).toBe(1);

      const measured = await tablist.evaluate((element) => {
        const tabs = Array.from(element.querySelectorAll('[role="tab"]')) as HTMLElement[];
        const box = (target: HTMLElement) => {
          const rect = target.getBoundingClientRect();
          return { x: rect.x, width: rect.width, height: rect.height, right: rect.right, bottom: rect.bottom };
        };
        return {
          list: {
            ...box(element),
            scrollWidth: element.scrollWidth,
            clientWidth: element.clientWidth,
            overflowX: getComputedStyle(element).overflowX,
            background: getComputedStyle(element).backgroundColor,
          },
          tabs: tabs.map((tab) => ({
            ...box(tab),
            text: tab.textContent,
            scrollWidth: tab.scrollWidth,
            clientWidth: tab.clientWidth,
            scrollHeight: tab.scrollHeight,
            clientHeight: tab.clientHeight,
            textOverflow: getComputedStyle(tab).textOverflow,
            whiteSpace: getComputedStyle(tab).whiteSpace,
          })),
        };
      });
      expect(measured.list.overflowX).not.toBe('auto');
      expect(measured.list.scrollWidth).toBeLessThanOrEqual(measured.list.clientWidth + 1);
      expect(measured.list.height).toBe(44);
      expect(measured.list.background).toBe('rgba(0, 0, 0, 0)');
      expect(measured.tabs).toHaveLength(3);
      expect(measured.tabs.map((tab) => tab.text)).toEqual(['Active', 'Storage Box', 'My Outfits']);
      for (const tab of measured.tabs) {
        expect(Math.abs(tab.width - measured.tabs[0]!.width)).toBeLessThan(1);
        expect(tab.height).toBeGreaterThanOrEqual(44);
        expect(tab.width).toBeGreaterThanOrEqual(44);
        expect(tab.scrollWidth).toBeLessThanOrEqual(tab.clientWidth + 1);
        expect(tab.scrollHeight).toBeLessThanOrEqual(tab.clientHeight + 1);
        expect(tab.textOverflow).not.toBe('ellipsis');
        expect(tab.whiteSpace).not.toBe('nowrap');
        expect(tab.right).toBeLessThanOrEqual(askBox!.x - 8 + 0.5);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);

      const styles = (tab: import('@playwright/test').Locator) => tab.evaluate((element) => {
        const style = getComputedStyle(element);
        const after = getComputedStyle(element, '::after');
        const range = document.createRange();
        range.selectNodeContents(element);
        const ink = range.getBoundingClientRect();
        const box = element.getBoundingClientRect();
        return {
          weight: style.fontWeight,
          decoration: style.textDecorationLine,
          background: style.backgroundColor,
          shadow: style.boxShadow,
          border: style.borderTopWidth,
          afterOpacity: after.opacity,
          afterHeight: after.height,
          afterWidth: after.width,
          afterBottom: after.bottom,
          afterLeft: after.left,
          afterRight: after.right,
          afterRadius: after.borderRadius,
          afterBackground: after.backgroundColor,
          afterTransition: after.transitionDuration,
          afterTransitionProperty: after.transitionProperty,
          tabWidth: box.width,
          clearance: box.bottom - 3 - ink.bottom,
          color: style.color,
        };
      });

      for (const selected of [active, storage, outfits]) {
        await selected.click();
        await expect(selected).toHaveAttribute('aria-selected', 'true');
        await expect.poll(async () => (await styles(selected)).afterOpacity).toBe('1');
        const selectedStyle = await styles(selected);
        expect(selectedStyle.weight).toBe('700');
        expect(selectedStyle.afterHeight).toBe('3px');
        expect(Math.abs(parseFloat(selectedStyle.afterWidth) - selectedStyle.tabWidth)).toBeLessThan(1);
        expect(selectedStyle.afterBottom).toBe('0px');
        expect(selectedStyle.afterLeft).toBe('0px');
        expect(selectedStyle.afterRight).toBe('0px');
        expect(selectedStyle.afterRadius).toBe('0px');
        expect(selectedStyle.afterBackground).toBe(selectedStyle.color);
        expect(selectedStyle.clearance).toBeGreaterThanOrEqual(2);
        expect(selectedStyle.decoration).toBe('none');
        expect(selectedStyle.background).toBe('rgba(0, 0, 0, 0)');
        expect(selectedStyle.border).toBe('0px');
        expect(selectedStyle.shadow === 'none' || /^(?:rgba\(0, 0, 0, 0\) 0px 0px 0px 0px(?:, )?)+$/.test(selectedStyle.shadow)).toBe(true);
        for (const other of [active, storage, outfits].filter((tab) => tab !== selected)) {
          await expect(other).toHaveAttribute('aria-selected', 'false');
          await expect.poll(async () => (await styles(other)).afterOpacity).toBe('0');
          const otherStyle = await styles(other);
          expect(otherStyle.weight).toBe('500');
          expect(otherStyle.decoration).toBe('none');
        }
        await expect(page).toHaveURL(/\/wardrobe$/);
      }

      await active.click();
      await expect(page.getByRole('button', { name: 'View T-Shirt details', exact: true })).toBeVisible();
      await storage.click();
      await expect(page.getByRole('button', { name: 'Restore T-Shirt', exact: true })).toBeVisible();
      await outfits.click();
      await expect(page.getByRole('heading', { name: 'My Outfits', exact: true })).toBeVisible();
      expect(await page.evaluate(() => window.location.search)).toBe('');
      expect(await page.evaluate(() => window.location.hash)).toBe('');

      // The official primitive's roving keyboard behaviour selects the next tab.
      await active.click();
      await expect(active).toHaveAttribute('aria-selected', 'true');
      await active.focus();
      await page.keyboard.press('ArrowRight');
      await expect(storage).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(storage).toHaveAttribute('aria-selected', 'true');
      // End/Home and ArrowLeft follow the same official composite; Enter activates.
      await page.keyboard.press('End');
      await expect(outfits).toBeFocused();
      await expect(outfits).toHaveAttribute('aria-selected', 'false');
      await page.keyboard.press('Enter');
      await expect(outfits).toHaveAttribute('aria-selected', 'true');
      await page.keyboard.press('ArrowLeft');
      await expect(storage).toBeFocused();
      await page.keyboard.press('Home');
      await expect(active).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(active).toHaveAttribute('aria-selected', 'true');
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);

      // Reduced motion makes the selected indicator transition instant.
      await page.emulateMedia({ reducedMotion: 'reduce' });
      await active.click();
      await expect(active).toHaveAttribute('aria-selected', 'true');
      await expect.poll(async () => (await styles(active)).afterOpacity).toBe('1');
      expect((await styles(active)).afterTransitionProperty).toBe('none');
    });
  }
});
test.describe('width-scoped phone target floor at a narrow fine pointer', () => {
  test('key phone routes keep real >=44×44 controls without relying on coarse-pointer media', async ({ page }) => {
    const state = await setupPhone(page);
    state.outfits = [structuredClone(outfit)];
    state.stagedIds = [ITEM_ID];
    state.generations = [structuredClone(historyRow)];
    await page.setViewportSize({ width: 360, height: 640 });
    await expect.poll(() => page.evaluate(() => matchMedia('(any-pointer: coarse)').matches)).toBe(false);

    const routes = [
      '/dashboard',
      '/wardrobe',
      '/settings',
      '/settings/account',
      `/wardrobe/items/${ITEM_ID}`,
      `/wardrobe/outfits/${OUTFIT_ID}`,
      '/wardrobe/add-photo',
      '/fitting-room',
      '/stylist',
    ];
    for (const route of routes) {
      await page.goto(route);
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
      await page.waitForLoadState('networkidle').catch(() => undefined);
      const tiny = await page.evaluate(() => {
        const region = document.querySelector('[data-testid="route-region"]');
        if (!(region instanceof HTMLElement)) return [];
        const candidates = Array.from(region.querySelectorAll(
          'button, a[href], [role="button"], [role="switch"], [role="checkbox"], [role="tab"], [role="radio"]',
        ));
        return candidates.flatMap((element) => {
          if (!(element instanceof HTMLElement)) return [];
          if ('disabled' in element && (element as HTMLButtonElement).disabled) return [];
          const style = getComputedStyle(element);
          if (style.display === 'none' || style.visibility === 'hidden') return [];
          const box = element.getBoundingClientRect();
          if (box.width === 0 || box.height === 0) return [];
          if (box.width >= 43.5 && box.height >= 43.5) return [];
          return [{
            tag: element.tagName,
            name: element.getAttribute('aria-label') ?? element.textContent?.trim().slice(0, 70) ?? '',
            width: Math.round(box.width),
            height: Math.round(box.height),
            className: element.className.slice(0, 100),
          }];
        });
      });
      expect(tiny, `tiny controls on ${route}`).toEqual([]);
    }
  });
});

test.describe('Fitting Room phone hub and five-step wizard', () => {
  test('walks the five pushed steps with gates, state persistence and terminal result', async ({ page }) => {
    const state = await setupPhone(page);
    await page.goto('/fitting-room');
    await expect(page.getByRole('heading', { level: 1, name: 'Fitting Room', exact: true })).toBeVisible();
    await expect(page.getByRole('group', { name: 'Fitting rooms' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'History' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Start', exact: true })).toBeVisible();
    const start = page.getByRole('button', { name: 'Start', exact: true });
    const historyBefore = await page.evaluate(() => history.length);
    await start.click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/1$/);
    expect(await page.evaluate(() => history.length)).toBe(historyBefore + 1);
    await expect(page.getByText('Step 1 of 5')).toBeVisible();
    await expect(page.getByRole('heading', { level: 1, name: 'Wardrobe' })).toBeVisible();
    await expect(bar(page).getByRole('link', { name: 'Fitting Room', exact: true })).toHaveAttribute('aria-current', 'location');
    await expect(page.getByTestId('top-row-back')).toHaveAccessibleName('Back');
    const next1 = page.getByRole('button', { name: 'Next: To try on', exact: true });
    await expect(next1).toBeEnabled();
    await expect(page.getByText('Stage pieces here, or choose a saved outfit in the next step.')).toBeVisible();

    await page.getByRole('button', { name: 'Add T-Shirt to try on', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Remove T-Shirt from try on', exact: true })).toBeVisible();
    await expect(next1).toBeEnabled();
    await next1.click();

    await expect(page).toHaveURL(/\/fitting-room\/wizard\/2$/);
    await expect(page.getByText('Step 2 of 5')).toBeVisible();
    await expect(page.getByRole('heading', { level: 1, name: 'To try on' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Add from Outfit', exact: true })).toBeVisible();
    const next2 = page.getByRole('button', { name: 'Next: Choose base photo', exact: true });
    await expect(next2).toBeDisabled();
    await expect(page.getByText('Select 1 to 5 pieces to continue.')).toBeVisible();
    await page.getByRole('button', { name: 'Select T-Shirt', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Selected T-Shirt', exact: true })).toBeVisible();
    await expect(next2).toBeEnabled();
    await next2.click();

    await expect(page).toHaveURL(/\/fitting-room\/wizard\/3$/);
    await expect(page.getByText('Step 3 of 5')).toBeVisible();
    await expect(page.getByRole('heading', { level: 1, name: 'Choose a base photo' })).toBeVisible();
    const next3 = page.getByRole('button', { name: 'Next: Compose outfit', exact: true });
    await expect(next3).toBeEnabled();
    await next3.click();

    await expect(page).toHaveURL(/\/fitting-room\/wizard\/4$/);
    await expect(page.getByText('Step 4 of 5')).toBeVisible();
    await expect(page.getByRole('heading', { level: 1, name: 'Compose your outfit' })).toBeVisible();
    expect(await page.getByRole('button', { name: /^Next/ }).count()).toBe(0);
    const prompt = page.getByLabel('Describe optional style preferences');
    await prompt.fill('studio lighting');
    // Back to Step 3, Next returns to Compose with the prompt persisted.
    await page.getByTestId('top-row-back').click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/3$/);
    await page.getByRole('button', { name: 'Next: Compose outfit', exact: true }).click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/4$/);
    await expect(page.getByLabel('Describe optional style preferences')).toHaveValue('studio lighting');
    await page.getByRole('button', { name: 'Generate try-on', exact: true }).click();

    await expect(page).toHaveURL(/\/fitting-room\/wizard\/5$/);
    await expect(page.getByText('Step 5 of 5')).toBeVisible();
    await expect(page.getByRole('heading', { level: 1, name: 'Your try-on result' })).toBeVisible();
    await expect(page.getByRole('img', { name: 'Try-on result' })).toBeVisible();
    expect(await page.getByRole('button', { name: /^Next/ }).count()).toBe(0);
    await expect(page.getByRole('radio', { name: '5 stars' })).toBeVisible();
    expect(state.mutations.filter((entry) => entry.method === 'POST' && entry.path === '/vto/generations')).toHaveLength(1);

    // Back from the terminal Step 5 returns to Compose with state.
    await page.getByTestId('top-row-back').click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/4$/);
    await expect(page.getByLabel('Describe optional style preferences')).toHaveValue('studio lighting');
    await expect(page.getByRole('button', { name: 'Generating...', exact: true }).or(page.getByRole('button', { name: 'Generate try-on', exact: true }))).toBeVisible();

    // Back through the prior steps reaches the hub; Continue resumes the draft.
    for (const target of [3, 2, 1]) {
      await page.getByTestId('top-row-back').click();
      await expect(page).toHaveURL(new RegExp(`/fitting-room/wizard/${target}$`));
    }
    await page.getByTestId('top-row-back').click();
    await expect(page).toHaveURL(/\/fitting-room$/);
    const continueButton = page.getByRole('button', { name: 'Continue', exact: true });
    await expect(continueButton).toBeVisible();
    await continueButton.click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/1$/);
    await expect(page.getByRole('button', { name: 'Next: To try on', exact: true })).toBeEnabled();
    await page.getByRole('button', { name: 'Next: To try on', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Selected T-Shirt', exact: true })).toBeVisible();

    // A cold/direct wizard step without a draft replaces to the hub with a passive notice.
    await page.goto('/fitting-room/wizard/3');
    await expect(page).toHaveURL(/\/fitting-room$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Fitting Room', exact: true })).toBeVisible();
    await expect(page.getByText('Start a try-on from the Fitting Room hub to continue.')).toBeVisible();
    await expect(page.getByTestId('top-row-back')).toHaveCount(0);
  });

  test('Step 3 Next stays enabled without a photo; Save stays on Compose and a 400 stays on Step 4', async ({ page }) => {
    const state = makeState({ basePhotos: [] });
    await setupPhone(page, state);
    await page.goto('/fitting-room');
    await page.getByRole('button', { name: 'Start', exact: true }).click();
    await page.getByRole('button', { name: 'Add T-Shirt to try on', exact: true }).click();
    await page.getByRole('button', { name: 'Next: To try on', exact: true }).click();
    await page.getByRole('button', { name: 'Select T-Shirt', exact: true }).click();
    await page.getByRole('button', { name: 'Next: Choose base photo', exact: true }).click();
    const next3 = page.getByRole('button', { name: 'Next: Compose outfit', exact: true });
    await expect(next3).toBeEnabled();
    await next3.click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/4$/);

    // A missing photo gates try-on only here; the free Save path stays reachable.
    const generate = page.getByRole('button', { name: 'Generate try-on', exact: true });
    await expect(generate).toBeDisabled();
    await expect(page.getByText('Select a base photo to start')).toBeVisible();
    await page.getByRole('switch', { name: 'Try it on now (1 credit)', exact: true }).click();
    const save = page.getByRole('button', { name: 'Save outfit', exact: true });
    await expect(save).toBeEnabled();
    await save.click();
    await expect.poll(() => state.mutations.filter((entry) => entry.path === '/outfits')).toHaveLength(1);
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/4$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Compose your outfit' })).toBeVisible();
  });

  test('a 400 refusal from Generate untickes the named rows and keeps the draft on Step 4', async ({ page }) => {
    const state = makeState();
    state.generationRefusal = {
      status: 400,
      body: { code: 'VALIDATION_ERROR', message: 'Some pieces changed', details: { archivedItemIds: [ITEM_ID] } },
    };
    await setupPhone(page, state);
    await page.goto('/fitting-room');
    await page.getByRole('button', { name: 'Start', exact: true }).click();
    await page.getByRole('button', { name: 'Add T-Shirt to try on', exact: true }).click();
    await page.getByRole('button', { name: 'Next: To try on', exact: true }).click();
    await page.getByRole('button', { name: 'Select T-Shirt', exact: true }).click();
    await page.getByRole('button', { name: 'Next: Choose base photo', exact: true }).click();
    await page.getByRole('button', { name: 'Next: Compose outfit', exact: true }).click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/4$/);
    await page.getByRole('button', { name: 'Generate try-on', exact: true }).click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/4$/);
    await expect(page.getByText(/Nothing was sent: 1 piece is in the Storage Box/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Generate try-on', exact: true })).toBeDisabled();
    await expect(page.getByText('Add pieces to To try on, then select at least one.')).toBeVisible();
    expect(state.generationIds).toEqual([]);
  });

  test('a phone full page keeps its phone chrome and state when the window is widened', async ({ page }) => {
    await setupPhone(page);
    await page.goto('/wardrobe/add-photo');
    await expect(page.getByTestId('top-row-back')).toHaveCount(0);
    await page.locator('#add-photo-image').setInputFiles([{ name: 'persist.png', mimeType: 'image/png', buffer: TINY_PNG }]);
    await expect(page.getByRole('list', { name: 'Added photos' })).toContainText('persist.png');
    await page.setViewportSize({ width: 1024, height: 800 });
    await expect(page).toHaveURL(/\/wardrobe\/add-photo$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Add wardrobe photo' })).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Mobile navigation' })).toBeVisible();
    await expect(page.getByRole('list', { name: 'Added photos' })).toContainText('persist.png');
    await expect(page.getByRole('navigation', { name: 'Primary navigation' })).toHaveCount(0);
    await page.getByRole('navigation', { name: 'Mobile navigation' })
      .getByRole('link', { name: 'Wardrobe', exact: true }).click();
    await expect(page).toHaveURL(/\/wardrobe$/);
    await expect(page.getByRole('navigation', { name: 'Primary navigation' })).toBeVisible();
    await expect(page.getByRole('heading', { level: 1, name: 'Wardrobe' })).toBeVisible();
  });

  test('hub room controls use an inline New room form, a Rename Drawer and Delete Dialog; room change resets the draft', async ({ page }) => {
    const state = makeState();
    state.rooms.push({ id: ROOM_ID_2, name: 'Second room' });
    await setupPhone(page, state);
    await page.goto('/fitting-room');
    await expect(page.getByRole('button', { name: /Second room/ })).toBeVisible();

    // Inline creation — page-owned form, not a dialog or drawer.
    await page.getByRole('button', { name: 'New room', exact: true }).click();
    const nameInput = page.getByLabel('Room name', { exact: true });
    await expect(nameInput).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.locator('[data-slot="drawer-content"]')).toHaveCount(0);
    await nameInput.fill('Third room');
    await page.getByRole('button', { name: 'Create room', exact: true }).click();
    await expect(page.getByRole('button', { name: /Third room/ })).toBeVisible();
    await expect(page.getByRole('button', { name: /Third room/ })).toHaveAttribute('aria-pressed', 'true');

    // Rename stays a Drawer on phone.
    await page.getByRole('button', { name: 'Rename', exact: true }).click();
    const renameDialog = page.getByRole('dialog', { name: 'Rename fitting room' });
    await expect(renameDialog).toBeVisible();
    await expect(page.locator('[data-slot="drawer-content"]')).toBeVisible();
    await page.getByLabel('Room name', { exact: true }).fill('Renamed room');
    await page.getByRole('button', { name: 'Save name', exact: true }).click();
    await expect(renameDialog).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Renamed room/ })).toHaveAttribute('aria-pressed', 'true');

    // Delete is the registered destructive confirmation Dialog.
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(page.getByRole('dialog', { name: /Delete Renamed room\?/ })).toBeVisible();
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(page.getByRole('dialog', { name: /Delete Renamed room\?/ })).toHaveCount(0);
  });
});

test.describe('phone full-page Edit Outfit and Dialog register', () => {
  test('the full page stays mounted under the Generate Look Dialog; cancel sends nothing and restores focus', async ({ page }) => {
    const state = await setupPhone(page);
    state.outfits = [structuredClone(outfit)];
    await page.goto('/wardrobe');
    await page.getByRole('tab', { name: 'My Outfits', exact: true }).click();
    await page.getByRole('button', { name: 'Edit Weekend Casual', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/wardrobe/outfits/${OUTFIT_ID}$`));
    await expect(page.getByRole('heading', { level: 1, name: 'Edit Outfit', exact: true })).toBeVisible();
    await expect(page.getByRole('dialog', { name: 'Edit Outfit', exact: true })).toHaveCount(0);
    const lookAction = page.getByTestId('outfit-look-action');
    await expect(lookAction).toHaveText('Generate look');
    await lookAction.click();
    const confirmation = page.getByRole('dialog', { name: 'Generate a look?', exact: true });
    await expect(confirmation).toBeVisible();
    // The modal traps AT, so the mounted page behind it is attached but hidden.
    await expect(page.locator('h1', { hasText: 'Edit Outfit' })).toBeAttached();
    await expect(page).toHaveURL(new RegExp(`/wardrobe/outfits/${OUTFIT_ID}$`));
    await confirmation.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(confirmation).toHaveCount(0);
    await expect(lookAction).toBeFocused();
    expect(state.mutations).toEqual([]);

    await lookAction.click();
    await expect(confirmation).toBeVisible();
    await confirmation.getByRole('button', { name: 'Generate look (1 credit)', exact: true }).click();
    await expect(confirmation).toHaveCount(0);
    await expect.poll(() => state.mutations.filter((entry) => entry.path === '/vto/generations')).toHaveLength(1);
    expect(state.mutations.find((entry) => entry.path === '/vto/generations')?.body).toEqual({ outfit_id: OUTFIT_ID });
    // Phone post-202 return: chronological return to Wardrobe, focus the
    // originating outfit card, and the accepted look latch keeps polling.
    await expect(page).toHaveURL(/\/wardrobe$/);
    await expect(page.getByRole('button', { name: 'Edit Weekend Casual', exact: true })).toBeFocused();
    await expect(page.getByTestId(`outfit-status-row-${OUTFIT_ID}`)).toContainText('Generating');
    await expect(page.getByTestId('top-row-back')).toHaveCount(0);
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });
});

async function walkToCompose(page: Page) {
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await expect(page).toHaveURL(/\/fitting-room\/wizard\/1$/);
  await page.getByRole('button', { name: 'Add T-Shirt to try on', exact: true }).click();
  await page.getByRole('button', { name: 'Next: To try on', exact: true }).click();
  await page.getByRole('button', { name: 'Select T-Shirt', exact: true }).click();
  await page.getByRole('button', { name: 'Next: Choose base photo', exact: true }).click();
  await page.getByRole('button', { name: 'Next: Compose outfit', exact: true }).click();
  await expect(page).toHaveURL(/\/fitting-room\/wizard\/4$/);
  await expect(page.getByText('Step 4 of 5')).toBeVisible();
}

test.describe('desktop direct-ID surfaces stay desktop and keep Dialog-over-Wardrobe', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('cold item and outfit URLs resolve by id into existing Dialogs, close to the list without history changes or Back', async ({ page }) => {
    const state = makeState();
    state.outfits = [structuredClone(outfit)];
    await setupPhone(page, state);
    await page.setViewportSize({ width: 1440, height: 900 });

    await page.goto(`/wardrobe/items/${ITEM_ID}`);
    const itemDialog = page.getByRole('dialog', { name: 'Item Details', exact: true });
    await expect(itemDialog).toBeVisible();
    await expect(page.locator('h1', { hasText: 'Wardrobe' }).first()).toBeAttached();
    await expect(page.getByTestId('top-row-back')).toHaveCount(0);
    // The official modal hides the rest of the app from AT while open.
    await expect(page.locator('nav[aria-label="Primary navigation"]')).toHaveCount(1);
    await expect(page.getByRole('navigation', { name: 'Mobile navigation' })).toHaveCount(0);
    // The Wardrobe list behind the Dialog is inert for pointer/AT interaction.
    const backgroundState = await page.evaluate(() => {
      const button = document.querySelector('[role="button"][aria-label="View T-Shirt details"]');
      if (!(button instanceof HTMLElement)) return { found: false, hidden: false, inert: false };
      let hidden = false;
      let inert = false;
      for (let element: Element | null = button; element !== null; element = element.parentElement) {
        if (element.getAttribute('aria-hidden') === 'true') hidden = true;
        if (element.hasAttribute('inert')) inert = true;
      }
      return { found: true, hidden, inert };
    });
    expect(backgroundState.found).toBe(true);
    expect(backgroundState.hidden || backgroundState.inert).toBe(true);
    const beforeItemClose = await page.evaluate(() => history.length);
    await itemDialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(page).toHaveURL(/\/wardrobe$/);
    await expect(page.getByRole('dialog', { name: 'Item Details', exact: true })).toHaveCount(0);
    await expect(page.getByRole('heading', { level: 1, name: 'Wardrobe', exact: true })).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Primary navigation' })).toBeVisible();
    expect(await page.evaluate(() => history.length)).toBe(beforeItemClose);
    await expect(page.getByTestId('top-row-back')).toHaveCount(0);

    await page.goto(`/wardrobe/outfits/${OUTFIT_ID}`);
    const outfitDialog = page.getByRole('dialog', { name: 'Edit Outfit', exact: true });
    await expect(outfitDialog).toBeVisible();
    await expect(page.locator('h1', { hasText: 'Wardrobe' }).first()).toBeAttached();
    await expect(page.getByTestId('top-row-back')).toHaveCount(0);
    await expect(page.getByRole('navigation', { name: 'Mobile navigation' })).toHaveCount(0);
    const beforeOutfitClose = await page.evaluate(() => history.length);
    await outfitDialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(page).toHaveURL(/\/wardrobe$/);
    await expect(page.getByRole('dialog', { name: 'Edit Outfit', exact: true })).toHaveCount(0);
    await expect(page.getByRole('heading', { level: 1, name: 'Wardrobe', exact: true })).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Active', exact: true })).toHaveAttribute('aria-selected', 'true');
    expect(await page.evaluate(() => history.length)).toBe(beforeOutfitClose);
    await expect(page.getByTestId('top-row-back')).toHaveCount(0);
  });

  test('desktop add-photo and wizard direct URLs replace into the existing desktop surfaces', async ({ page }) => {
    await setupPhone(page);
    await page.setViewportSize({ width: 1440, height: 900 });

    await page.goto('/wardrobe/add-photo');
    await expect(page).toHaveURL(/\/wardrobe$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Wardrobe', exact: true })).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Mobile navigation' })).toHaveCount(0);
    await expect(page.getByRole('heading', { level: 1, name: 'Add wardrobe photo' })).toHaveCount(0);
    await expect(page.getByRole('dialog', { name: 'Add Wardrobe Item' })).toHaveCount(0);

    await page.goto('/fitting-room/wizard/3');
    await expect(page).toHaveURL(/\/fitting-room$/);
    await expect(page.getByRole('heading', { level: 2, name: 'To try on', exact: true })).toBeVisible();
    await expect(page.getByText('Step 3 of 5')).toHaveCount(0);
    await expect(page.getByRole('navigation', { name: 'Mobile navigation' })).toHaveCount(0);
    await expect(page.getByTestId('top-row-back')).toHaveCount(0);
  });

  test('desktop direct outfit Generate Look uses one modal at a time and cancel restores the editor and focus', async ({ page }) => {
    const state = makeState();
    state.outfits = [structuredClone(outfit)];
    await setupPhone(page, state);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/wardrobe/outfits/${OUTFIT_ID}`);
    const editor = page.getByRole('dialog', { name: 'Edit Outfit', exact: true });
    await expect(editor).toBeVisible();
    await expect(editor.getByLabel('Outfit Name (optional)')).toHaveValue('Weekend Casual');
    const lookAction = editor.getByTestId('outfit-look-action');
    await expect(lookAction).toHaveText('Generate look');

    await lookAction.click();
    await expect(page.getByRole('dialog')).toHaveCount(1);
    const confirmation = page.getByRole('dialog', { name: 'Generate a look?', exact: true });
    await expect(confirmation).toBeVisible();
    await expect(editor).toHaveCount(0);
    await expect(confirmation.getByRole('button', { name: 'Cancel', exact: true })).toBeEnabled();
    await expect(confirmation.getByRole('button', { name: 'Generate look (1 credit)', exact: true })).toBeEnabled();
    await confirmation.getByRole('button', { name: 'Cancel', exact: true }).click();

    await expect(page.getByRole('dialog')).toHaveCount(1);
    await expect(editor).toBeVisible();
    await expect(editor.getByLabel('Outfit Name (optional)')).toHaveValue('Weekend Casual');
    await expect(editor.getByTestId('outfit-look-action')).toBeFocused();
    expect(state.mutations).toEqual([]);

    await editor.getByTestId('outfit-look-action').click();
    await expect(page.getByRole('dialog')).toHaveCount(1);
    await expect(confirmation).toBeVisible();
    await confirmation.getByRole('button', { name: 'Generate look (1 credit)', exact: true }).click();
    await expect.poll(() => state.mutations.filter((entry) => entry.path === '/vto/generations')).toHaveLength(1);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(state.mutations.find((entry) => entry.path === '/vto/generations')?.body).toEqual({ outfit_id: OUTFIT_ID });
    await expect(page).toHaveURL(/\/wardrobe$/);
    await expect(page.getByRole('button', { name: 'Edit Weekend Casual', exact: true })).toBeFocused();
    await expect(page.getByTestId(`outfit-status-row-${OUTFIT_ID}`)).toContainText('Generating');
    await expect(page.getByRole('dialog')).toHaveCount(0);
  });

  test('desktop navigation gets no app-owned transition class, animation or heading focus on click or browser Back', async ({ page }) => {
    await setupPhone(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/dashboard');
    await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();
    await page.evaluate(() => {
      Reflect.set(window, '__desktopTransitionLog', [] as string[]);
      const element = document.querySelector('[data-testid="route-region"]') as HTMLElement;
      new MutationObserver(() => {
        const log = Reflect.get(window, '__desktopTransitionLog') as string[];
        for (const name of ['anywear-screen-forward', 'anywear-screen-back']) {
          if (element.classList.contains(name) && log[log.length - 1] !== name) log.push(name);
        }
      }).observe(element, { attributes: true, attributeFilter: ['class'] });
    });

    await page.getByRole('navigation', { name: 'Primary navigation' })
      .getByRole('link', { name: 'Wardrobe', exact: true }).click();
    await expect(page).toHaveURL(/\/wardrobe$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Wardrobe', exact: true })).toBeVisible();
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => Reflect.get(window, '__desktopTransitionLog'))).toEqual([]);
    expect(await page.getByTestId('route-region').evaluate((element) => getComputedStyle(element).animationName)).toBe('none');
    expect(await page.evaluate(() => (document.activeElement as HTMLElement | null)?.tagName ?? null)).not.toBe('H1');

    await page.goBack();
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => Reflect.get(window, '__desktopTransitionLog'))).toEqual([]);
    expect(await page.evaluate(() => (document.activeElement as HTMLElement | null)?.tagName ?? null)).not.toBe('H1');
  });

  test('desktop auth transitions stay instant and un-animated while phone auth keeps the directional classes', async ({ page }) => {
    await mockClientBoundaries(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/login');
    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
    await page.evaluate(() => {
      Reflect.set(window, '__authTransitionLog', [] as string[]);
      const element = document.querySelector('main > div') as HTMLElement;
      new MutationObserver(() => {
        const log = Reflect.get(window, '__authTransitionLog') as string[];
        for (const name of ['anywear-screen-forward', 'anywear-screen-back']) {
          if (element.classList.contains(name) && log[log.length - 1] !== name) log.push(name);
        }
      }).observe(element, { attributes: true, attributeFilter: ['class'] });
    });
    await page.getByRole('link', { name: "Don't have an account? Sign up" }).click();
    await expect(page).toHaveURL(/\/register$/);
    await page.waitForTimeout(300);
    expect(await page.evaluate(() => Reflect.get(window, '__authTransitionLog'))).toEqual([]);
    await expect(page.locator('main > div').first()).not.toHaveClass(/anywear-screen/);
  });

  test('phone-opened Item Details stays the same full page when widened, while its Back/root chrome stays usable', async ({ page }) => {
    await setupPhone(page);
    await page.goto('/wardrobe');
    await page.getByRole('button', { name: 'View T-Shirt details', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/wardrobe/items/${ITEM_ID}$`));
    await expect(page.getByRole('heading', { level: 1, name: 'Item Details', exact: true })).toBeVisible();
    await page.setViewportSize({ width: 1024, height: 800 });
    await expect(page).toHaveURL(new RegExp(`/wardrobe/items/${ITEM_ID}$`));
    await expect(page.getByRole('heading', { level: 1, name: 'Item Details', exact: true })).toBeVisible();
    await expect(page.getByRole('dialog', { name: 'Item Details', exact: true })).toHaveCount(0);
    await expect(page.getByRole('navigation', { name: 'Mobile navigation' })).toBeVisible();
    await expect(page.getByTestId('top-row-back')).toHaveAccessibleName('Back');
    await expect(page.getByRole('navigation', { name: 'Primary navigation' })).toHaveCount(0);
    await page.getByTestId('top-row-back').click();
    await expect(page).toHaveURL(/\/wardrobe$/);
    await expect(page.getByRole('navigation', { name: 'Primary navigation' })).toBeVisible();
  });
});

test.describe('phone wizard review fixes', () => {
  test('accepted pending generation survives room switch/create/delete; View current result never rewrites the reset draft', async ({ page }) => {
    const state = makeState({ generationStatus: 'Pending' });
    state.rooms.push({ id: ROOM_ID_2, name: 'Second room' });
    await setupPhone(page, state);
    await page.goto('/fitting-room');
    await walkToCompose(page);
    await page.getByLabel('Describe optional style preferences').fill('first room prompt');
    await page.getByRole('button', { name: 'Generate try-on', exact: true }).click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/5$/);
    await expect(page.getByText('Step 5 of 5')).toBeVisible();
    await expect(page.getByText(/Creating your preview/)).toBeVisible();

    // Back to Compose, then walk back to the hub while the accepted run is pending.
    await page.getByTestId('top-row-back').click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/4$/);
    await page.getByLabel('Describe optional style preferences').fill('unsaved draft prompt');
    for (const step of [3, 2, 1]) {
      await page.getByTestId('top-row-back').click();
      await expect(page).toHaveURL(new RegExp(`/fitting-room/wizard/${step}$`));
    }
    await page.getByTestId('top-row-back').click();
    await expect(page).toHaveURL(/\/fitting-room$/);

    // 202 already accepted: room controls are NOT locked by polling.
    const viewResult = page.getByRole('button', { name: 'View current result', exact: true });
    await expect(viewResult).toBeVisible();
    await expect(viewResult).toBeEnabled();
    for (const name of ['New room', 'Rename', 'Delete']) {
      await expect(page.getByRole('button', { name, exact: true })).toBeEnabled();
    }
    await expect(page.getByRole('button', { name: /Second room/ })).toBeEnabled();
    await expect(page.getByRole('button', { name: /Default Fitting Room/ })).toBeEnabled();

    // Room switch resets the draft but leaves the accepted outcome visible.
    await page.getByRole('button', { name: /Second room/ }).click();
    await expect(page.getByRole('button', { name: /Second room/ })).toHaveAttribute('aria-pressed', 'true');
    await expect(viewResult).toBeVisible();
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/1$/);
    await expect(page.getByText('Step 1 of 5')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Next: To try on', exact: true })).toBeEnabled();
    await page.getByTestId('top-row-back').click();
    await expect(page).toHaveURL(/\/fitting-room$/);

    // Viewing the accepted result must not turn the reset draft back into Step 5.
    await viewResult.click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/5$/);
    await expect(page.getByText('Step 5 of 5')).toBeVisible();
    await expect(page.getByText(/Creating your preview/)).toBeVisible();
    await page.getByTestId('top-row-back').click();
    await expect(page).toHaveURL(/\/fitting-room$/);
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/1$/);
    await expect(page.getByText('Step 1 of 5')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Next: To try on', exact: true })).toBeEnabled();
    await page.getByTestId('top-row-back').click();
    await expect(page).toHaveURL(/\/fitting-room$/);

    // Create while the accepted run is pending: creation is guarded while pending
    // and View current result is disabled by the same route-leave guard.
    const createGate = deferred();
    state.roomCreateWait = createGate.promise;
    await page.getByRole('button', { name: 'New room', exact: true }).click();
    await page.getByLabel('Room name', { exact: true }).fill('Third room');
    await page.getByRole('button', { name: 'Create room', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Creating...', exact: true })).toBeVisible();
    await expect(viewResult).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Cancel', exact: true })).toBeDisabled();
    await expect(page).toHaveURL(/\/fitting-room$/);
    createGate.resolve();
    await expect(page.getByRole('button', { name: /Third room/ })).toHaveAttribute('aria-pressed', 'true');
    await expect(viewResult).toBeEnabled();
    await expect(page.getByRole('button', { name: 'Continue', exact: true })).toBeEnabled();
    await expect(viewResult).toBeVisible();

    // Deleting that new room resets the draft only; the accepted outcome stays.
    await page.getByRole('button', { name: 'Delete', exact: true }).click();
    const deleteDialog = page.getByRole('dialog', { name: 'Delete Third room?' });
    await expect(deleteDialog).toBeVisible();
    await deleteDialog.getByRole('button', { name: 'Delete room', exact: true }).click();
    await expect(deleteDialog).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Third room/ })).toHaveCount(0);
    await expect(viewResult).toBeVisible();
    await expect(viewResult).toBeEnabled();
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/1$/);
  });

  test('room switch resets prompt, ticks, switch and base selection; completed outcome remains detached', async ({ page }) => {
    const state = makeState();
    state.rooms.push({ id: ROOM_ID_2, name: 'Second room' });
    await setupPhone(page, state);
    await page.goto('/fitting-room');
    await walkToCompose(page);
    await page.getByRole('button', { name: 'Generate try-on', exact: true }).click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/5$/);
    await expect(page.getByRole('img', { name: 'Try-on result' })).toBeVisible();
    // Compose is reachable again after the terminal outcome and accepts edits.
    await page.getByTestId('top-row-back').click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/4$/);
    await page.getByLabel('Describe optional style preferences').fill('changed before reset');
    const trySwitch = page.getByRole('switch', { name: 'Try it on now (1 credit)', exact: true });
    await expect(trySwitch).toHaveAttribute('aria-checked', 'true');
    await trySwitch.click();
    await expect(trySwitch).toHaveAttribute('aria-checked', 'false');
    for (const step of [3, 2, 1]) {
      await page.getByTestId('top-row-back').click();
      await expect(page).toHaveURL(new RegExp(`/fitting-room/wizard/${step}$`));
    }
    await page.getByTestId('top-row-back').click();
    await expect(page).toHaveURL(/\/fitting-room$/);

    await page.getByRole('button', { name: /Second room/ }).click();
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/1$/);
    await expect(page.getByRole('button', { name: 'Next: To try on', exact: true })).toBeEnabled();
    await page.getByRole('button', { name: 'Add T-Shirt to try on', exact: true }).click();
    await page.getByRole('button', { name: 'Next: To try on', exact: true }).click();
    await page.getByRole('button', { name: 'Select T-Shirt', exact: true }).click();
    await page.getByRole('button', { name: 'Next: Choose base photo', exact: true }).click();
    await expect(page.getByText('Step 3 of 5')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Selected base photo 1, default', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Next: Compose outfit', exact: true }).click();
    await expect(page.getByLabel('Describe optional style preferences')).toHaveValue('');
    await expect(page.getByRole('switch', { name: 'Try it on now (1 credit)', exact: true }))
      .toHaveAttribute('aria-checked', 'true');
  });

  test('duplicate Generate is single-flight; Back/revisit cannot post twice; rooms unlock after 202 not while posting', async ({ page }) => {
    const state = makeState();
    await setupPhone(page, state);
    await page.goto('/fitting-room');
    await walkToCompose(page);
    const gate = deferred();
    state.generationWait = gate.promise;
    // The lookup/initial query can still be settling under suite load; the
    // same-tick double click must target an actually enabled Generate control.
    await expect(page.getByRole('button', { name: 'Generate try-on', exact: true })).toBeEnabled();

    await page.evaluate(() => {
      const button = Array.from(document.querySelectorAll('button'))
        .find((candidate) => candidate.textContent?.trim() === 'Generate try-on');
      if (!(button instanceof HTMLButtonElement)) throw new Error('Generate try-on is missing');
      button.click();
      button.click();
    });
    await expect.poll(() => state.mutations.filter((entry) => entry.path === '/vto/generations')).toHaveLength(1);
    expect(state.generationIds).toEqual([]);
    await expect(page.getByRole('button', { name: 'Generating...', exact: true })).toBeDisabled();

    // Leave Compose and come back while the POST is held: no second request.
    await page.getByTestId('top-row-back').click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/3$/);
    await page.getByRole('button', { name: 'Next: Compose outfit', exact: true }).click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/4$/);
    await expect(page.getByRole('button', { name: 'Generating...', exact: true })).toBeDisabled();
    await page.evaluate(() => {
      const button = Array.from(document.querySelectorAll('button'))
        .find((candidate) => candidate.textContent?.trim() === 'Generating...');
      if (button instanceof HTMLButtonElement) button.click();
    });
    expect(state.mutations.filter((entry) => entry.path === '/vto/generations')).toHaveLength(1);

    // In flight: hub room controls are locked. Back out to the hub while held.
    for (const step of [3, 2, 1]) {
      await page.getByTestId('top-row-back').click();
      await expect(page).toHaveURL(new RegExp(`/fitting-room/wizard/${step}$`));
    }
    await page.getByTestId('top-row-back').click();
    await expect(page).toHaveURL(/\/fitting-room$/);
    await expect(page.getByRole('button', { name: 'New room', exact: true })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Rename', exact: true })).toBeDisabled();
    await expect(page.getByRole('button', { name: /Default Fitting Room/ })).toBeDisabled();

    gate.resolve();
    await expect(page.getByRole('button', { name: 'New room', exact: true })).toBeEnabled();
    await expect(page.getByRole('button', { name: 'View current result', exact: true })).toBeVisible();
    await expect(page).toHaveURL(/\/fitting-room$/);
    expect(state.mutations.filter((entry) => entry.path === '/vto/generations')).toHaveLength(1);
    expect(state.generationIds).toHaveLength(1);

    // Visiting the accepted result and returning never creates another POST.
    await page.getByRole('button', { name: 'View current result', exact: true }).click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/5$/);
    await page.getByTestId('top-row-back').click();
    await expect(page).toHaveURL(/\/fitting-room$/);
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/5$/);
    expect(state.mutations.filter((entry) => entry.path === '/vto/generations')).toHaveLength(1);
    expect(state.generationIds).toHaveLength(1);
  });

  test('a held profile refetch does not delay the accepted 202 push to Step 5', async ({ page }) => {
    const state = makeState();
    await setupPhone(page, state);
    await page.goto('/fitting-room');
    await walkToCompose(page);
    const heldRefetch = deferred();
    state.userMeWait = heldRefetch.promise;
    await page.getByRole('button', { name: 'Generate try-on', exact: true }).click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/5$/);
    await expect(page.getByText('Step 5 of 5')).toBeVisible();
    await expect(page.getByRole('img', { name: 'Try-on result' })).toBeVisible();
    heldRefetch.resolve();
  });

  test('Step 3 Next stays disabled while a base-photo upload is unresolved and enables when it settles', async ({ page }) => {
    const state = makeState({ basePhotos: [] });
    await setupPhone(page, state);
    await page.goto('/fitting-room');
    await page.getByRole('button', { name: 'Start', exact: true }).click();
    await page.getByRole('button', { name: 'Add T-Shirt to try on', exact: true }).click();
    await page.getByRole('button', { name: 'Next: To try on', exact: true }).click();
    await page.getByRole('button', { name: 'Select T-Shirt', exact: true }).click();
    await page.getByRole('button', { name: 'Next: Choose base photo', exact: true }).click();
    await expect(page.getByText('Step 3 of 5')).toBeVisible();
    const next3 = page.getByRole('button', { name: 'Next: Compose outfit', exact: true });
    await expect(next3).toBeEnabled();
    const uploadGate = deferred();
    state.basePhotoUploadUrlWait = uploadGate.promise;
    const fileInput = page.locator('input[type="file"][accept="image/jpeg,image/png,image/webp"]');
    await expect(fileInput).toHaveCount(1);
    await fileInput.setInputFiles([{ name: 'base.png', mimeType: 'image/png', buffer: TINY_PNG }]);
    await expect(page.getByText('Wait for the base photo upload to finish')).toBeVisible();
    await expect(next3).toBeDisabled();
    uploadGate.resolve();
    await expect(page.getByText('Wait for the base photo upload to finish')).toHaveCount(0);
    await expect(next3).toBeEnabled();
    await next3.click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/4$/);
    await expect(page.getByRole('button', { name: 'Generate try-on', exact: true })).toBeEnabled();
  });

  test('pending inline room creation refuses button-driven route changes and recovery restores navigation', async ({ page }) => {
    const state = makeState({ generations: [structuredClone(historyRow)] });
    await setupPhone(page, state);
    await page.goto('/fitting-room');
    await page.getByRole('button', { name: 'New room', exact: true }).click();
    await page.getByLabel('Room name', { exact: true }).fill('Guarded room');
    const createGate = deferred();
    state.roomCreateWait = createGate.promise;
    await page.getByRole('button', { name: 'Create room', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Creating...', exact: true })).toBeVisible();

    // Button/link-driven route changes are refused while the protected create is pending.
    await page.getByRole('link', { name: 'Ask Stylist', exact: true }).click();
    await page.waitForTimeout(200);
    await expect(page).toHaveURL(/\/fitting-room$/);
    expect(state.mutations.filter((entry) => /\/items$/.test(entry.path))).toHaveLength(0);
    await bar(page).getByRole('link', { name: 'Wardrobe', exact: true }).click();
    await page.waitForTimeout(100);
    await expect(page).toHaveURL(/\/fitting-room$/);
    await expect(page.getByRole('button', { name: 'Creating...', exact: true })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Cancel', exact: true })).toBeDisabled();

    createGate.resolve();
    await expect(page.getByRole('button', { name: /Guarded room/ })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('button', { name: 'Creating...', exact: true })).toHaveCount(0);
    // Resolution restores normal navigation: the wizard entry pushes Step 1.
    await page.getByRole('button', { name: 'Start', exact: true }).click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/1$/);
    await expect(page.getByText('Step 1 of 5')).toBeVisible();
  });
});

test.describe('post-audit fixes', () => {
  test('a base-photo upload survives Back/revisit and resolves into the same draft', async ({ page }) => {
    const state = await setupPhone(page);
    await page.goto('/fitting-room');
    await page.getByRole('button', { name: 'Start', exact: true }).click();
    await page.getByRole('button', { name: 'Add T-Shirt to try on', exact: true }).click();
    await page.getByRole('button', { name: 'Next: To try on', exact: true }).click();
    await page.getByRole('button', { name: 'Select T-Shirt', exact: true }).click();
    await page.getByRole('button', { name: 'Next: Choose base photo', exact: true }).click();
    const next3 = page.getByRole('button', { name: 'Next: Compose outfit', exact: true });
    const gate = deferred();
    state.basePhotoUploadUrlWait = gate.promise;
    const fileInput = page.locator('input[type="file"][accept="image/jpeg,image/png,image/webp"]');
    await fileInput.setInputFiles([{ name: 'survivor.png', mimeType: 'image/png', buffer: TINY_PNG }]);
    await expect(page.getByText('Wait for the base photo upload to finish')).toBeVisible();
    await expect(next3).toBeDisabled();

    // Leaving Step 3 does not abort or forget the in-flight controller work.
    await page.getByTestId('top-row-back').click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/2$/);
    await page.getByTestId('top-row-back').click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/1$/);
    await page.getByRole('button', { name: 'Next: To try on', exact: true }).click();
    await page.getByRole('button', { name: 'Next: Choose base photo', exact: true }).click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/3$/);
    await expect(page.getByText('Wait for the base photo upload to finish')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Next: Compose outfit', exact: true })).toBeDisabled();

    gate.resolve();
    await expect(page.getByText('Wait for the base photo upload to finish')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Next: Compose outfit', exact: true })).toBeEnabled();
    await expect(page.getByRole('button', { name: 'Selected base photo 2', exact: true })).toBeVisible();
  });

  test('a room switch during a base-photo upload keeps the replacement draft default and ignores the late result', async ({ page }) => {
    const state = makeState();
    state.rooms.push({ id: ROOM_ID_2, name: 'Second room' });
    await setupPhone(page, state);
    await page.goto('/fitting-room');
    await page.getByRole('button', { name: 'Start', exact: true }).click();
    await page.getByRole('button', { name: 'Add T-Shirt to try on', exact: true }).click();
    await page.getByRole('button', { name: 'Next: To try on', exact: true }).click();
    await page.getByRole('button', { name: 'Select T-Shirt', exact: true }).click();
    await page.getByRole('button', { name: 'Next: Choose base photo', exact: true }).click();
    const gate = deferred();
    state.basePhotoUploadUrlWait = gate.promise;
    const fileInput = page.locator('input[type="file"][accept="image/jpeg,image/png,image/webp"]');
    await fileInput.setInputFiles([{ name: 'old-room.png', mimeType: 'image/png', buffer: TINY_PNG }]);
    await expect(page.getByText('Wait for the base photo upload to finish')).toBeVisible();

    for (const step of [2, 1]) {
      await page.getByTestId('top-row-back').click();
      await expect(page).toHaveURL(new RegExp(`/fitting-room/wizard/${step}$`));
    }
    await page.getByTestId('top-row-back').click();
    await expect(page).toHaveURL(/\/fitting-room$/);
    await page.getByRole('button', { name: /Second room/ }).click();
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await page.getByRole('button', { name: 'Add T-Shirt to try on', exact: true }).click();
    await page.getByRole('button', { name: 'Next: To try on', exact: true }).click();
    await page.getByRole('button', { name: 'Select T-Shirt', exact: true }).click();
    await page.getByRole('button', { name: 'Next: Choose base photo', exact: true }).click();
    await expect(page.getByText('Wait for the base photo upload to finish')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Selected base photo 1, default', exact: true })).toBeVisible();
    const next3 = page.getByRole('button', { name: 'Next: Compose outfit', exact: true });
    await expect(next3).toBeEnabled();

    gate.resolve();
    // The confirmed upload invalidates the user-level gallery even though its
    // originating draft was replaced: the new photo is offered, unselected.
    await expect(page.getByRole('button', { name: 'Select base photo 2', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Selected base photo 2', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Selected base photo 1, default', exact: true })).toBeVisible();
    await expect(page.getByText('Wait for the base photo upload to finish')).toHaveCount(0);
    await expect(next3).toBeEnabled();
    await expect(page.getByRole('button', { name: 'Selected base photo 2', exact: true })).toHaveCount(0);
  });

  test('Top Back and link route-leaving are refused while a full-page item archive is pending and its late settlement navigates once', async ({ page }) => {
    const state = await setupPhone(page);
    await page.goto('/wardrobe');
    await page.getByRole('button', { name: 'View T-Shirt details', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/wardrobe/items/${ITEM_ID}$`));
    await expect(page.getByRole('heading', { level: 1, name: 'Item Details', exact: true })).toBeVisible();
    const archiveGate = deferred();
    state.archiveWait = archiveGate.promise;
    await page.getByTestId('item-lifecycle-action').click();
    await expect(page.getByRole('button', { name: 'Archiving...', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Cancel', exact: true })).toBeDisabled();

    // Both the one top-row Back and a root link are refused while pending.
    await page.getByTestId('top-row-back').click();
    await page.waitForTimeout(150);
    await expect(page).toHaveURL(new RegExp(`/wardrobe/items/${ITEM_ID}$`));
    await bar(page).getByRole('link', { name: 'Settings', exact: true }).click();
    await page.waitForTimeout(100);
    await expect(page).toHaveURL(new RegExp(`/wardrobe/items/${ITEM_ID}$`));
    await expect(page.getByRole('button', { name: 'Archiving...', exact: true })).toBeVisible();

    archiveGate.resolve();
    await expect(page).toHaveURL(/\/wardrobe$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Wardrobe', exact: true })).toBeVisible();
    // The late onDeleted callback did not pop a second entry back to Dashboard.
    await expect(page.getByTestId('top-row-back')).toHaveCount(0);
    expect(state.mutations.filter((entry) => /\/archive$/.test(entry.path))).toHaveLength(1);
  });

  test('a free Save held across a room switch never leaks its notice into the replacement draft', async ({ page }) => {
    const state = makeState();
    state.rooms.push({ id: ROOM_ID_2, name: 'Second room' });
    await setupPhone(page, state);
    await page.goto('/fitting-room');
    await walkToCompose(page);
    await page.getByRole('switch', { name: 'Try it on now (1 credit)', exact: true }).click();
    const saveGate = deferred();
    state.saveOutfitWait = saveGate.promise;
    await page.getByRole('button', { name: 'Save outfit', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Saving...', exact: true })).toBeDisabled();
    for (const step of [3, 2, 1]) {
      await page.getByTestId('top-row-back').click();
      await expect(page).toHaveURL(new RegExp(`/fitting-room/wizard/${step}$`));
    }
    await page.getByTestId('top-row-back').click();
    await expect(page).toHaveURL(/\/fitting-room$/);
    await page.getByRole('button', { name: /Second room/ }).click();
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/1$/);
    const savedNotice = page.getByText(/Weekend Casual is saved in My Outfits/);
    await expect(savedNotice).toHaveCount(0);

    saveGate.resolve();
    await page.waitForTimeout(500);
    // The old completion updated only its originating (now replaced) draft.
    await expect(savedNotice).toHaveCount(0);
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/1$/);
    await expect(page.getByText('Step 1 of 5')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Next: To try on', exact: true })).toBeEnabled();
  });

  for (const width of [360, 390]) {
    test(`long and unbroken room names stay contained on the hub and Delete dialog at ${width}px`, async ({ page }) => {
      const state = makeState();
      const longName = `Room-${'W'.repeat(110)}${'室'.repeat(70)}`;
      state.rooms[0].name = longName;
      await setupPhone(page, state);
      await page.setViewportSize({ width, height: 800 });
      await page.goto('/fitting-room');
      await expect(page.getByRole('heading', { level: 1, name: 'Fitting Room', exact: true })).toBeVisible();
      const roomButton = page.locator('[role="group"][aria-label="Fitting rooms"] button').first();
      await expect(roomButton).toBeVisible();
      const roomFit = await roomButton.evaluate((element) => {
        const name = element.querySelector('[data-room-name]') as HTMLElement | null;
        const rect = element.getBoundingClientRect();
        const nameRect = name?.getBoundingClientRect();
        return {
          buttonWidth: rect.width,
          buttonRight: rect.right,
          buttonHeight: rect.height,
          buttonScrollWidth: element.scrollWidth,
          buttonClientWidth: element.clientWidth,
          nameText: name?.textContent ?? '',
          nameScrollWidth: name?.scrollWidth ?? 0,
          nameClientWidth: name?.clientWidth ?? 0,
          nameRight: nameRect?.right ?? 0,
          viewport: window.innerWidth,
          documentScrollWidth: document.documentElement.scrollWidth,
          documentClientWidth: document.documentElement.clientWidth,
        };
      });
      expect(roomFit.nameText).toBe(longName);
      expect(roomFit.buttonHeight).toBeGreaterThanOrEqual(44);
      expect(roomFit.buttonRight).toBeLessThanOrEqual(width + 1);
      expect(roomFit.nameRight).toBeLessThanOrEqual(width + 1);
      expect(roomFit.buttonScrollWidth).toBeLessThanOrEqual(roomFit.buttonClientWidth + 1);
      expect(roomFit.nameScrollWidth).toBeLessThanOrEqual(roomFit.nameClientWidth + 1);
      expect(roomFit.documentScrollWidth).toBeLessThanOrEqual(roomFit.documentClientWidth);

      await page.getByRole('button', { name: 'Delete', exact: true }).click();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toBeVisible();
      await page.waitForTimeout(350);
      const dialogFit = await dialog.evaluate((element) => {
        const title = element.querySelector('[data-slot="dialog-title"]') as HTMLElement | null;
        const rect = element.getBoundingClientRect();
        const titleRect = title?.getBoundingClientRect();
        return {
          right: rect.right,
          left: rect.left,
          titleText: title?.textContent ?? '',
          titleScrollWidth: title?.scrollWidth ?? 0,
          titleClientWidth: title?.clientWidth ?? 0,
          titleRight: titleRect?.right ?? 0,
          documentScrollWidth: document.documentElement.scrollWidth,
          documentClientWidth: document.documentElement.clientWidth,
        };
      });
      expect(dialogFit.titleText).toContain('Room-WWWW');
      expect(dialogFit.titleText).toContain('室');
      expect(dialogFit.left).toBeGreaterThanOrEqual(-1);
      expect(dialogFit.right).toBeLessThanOrEqual(width + 1);
      expect(dialogFit.titleRight).toBeLessThanOrEqual(width + 1);
      expect(dialogFit.titleScrollWidth).toBeLessThanOrEqual(dialogFit.titleClientWidth + 1);
      expect(dialogFit.documentScrollWidth).toBeLessThanOrEqual(dialogFit.documentClientWidth);
      for (const name of ['Cancel', 'Delete room']) {
        const control = dialog.getByRole('button', { name, exact: true });
        await expect(control).toBeVisible();
        const box = await control.boundingBox();
        expect(box!.width, `${name} width`).toBeGreaterThanOrEqual(44);
        expect(box!.height, `${name} height`).toBeGreaterThanOrEqual(44);
        expect(box!.x + box!.width).toBeLessThanOrEqual(width + 1);
      }
    });
  }

  test('the Add photo page advances rows through the live wardrobe tagging stream and retries a failed photo', async ({ page }) => {
    const state = makeState({ createdItemStatus: 'processing' });
    state.uploadUrlFailuresRemaining = 1;
    const streamGate = deferred();
    state.statusStreamGate = streamGate.promise;
    await setupPhone(page, state);
    await page.goto('/wardrobe/add-photo');
    const fileInput = page.locator('#add-photo-image');
    await fileInput.setInputFiles([
      { name: 'live-one.png', mimeType: 'image/png', buffer: TINY_PNG },
      { name: 'live-two.png', mimeType: 'image/png', buffer: TINY_PNG },
    ]);
    await page.getByRole('button', { name: 'Add 2 items', exact: true }).click();
    await expect(page.getByText('1 item added, 1 failed')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Retry failed', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Retry failed', exact: true }).click();
    await expect(page.getByText('2 items added, 0 failed')).toBeVisible();
    await expect(page.getByText('Tagging processing').first()).toBeVisible();
    await expect.poll(() => state.statusStreamRequested === true).toBe(true);
    streamGate.resolve();
    await expect(page.getByText('Tagging ready').first()).toBeVisible();
    await expect(page.getByRole('list', { name: 'Added photos' })).toContainText('live-one.png');
    await expect(page.getByRole('list', { name: 'Added photos' })).toContainText('live-two.png');
    await expect(page).toHaveURL(/\/wardrobe\/add-photo$/);
  });

  test('narrow fine-pointer stylist controls size the edit composer and Export menu to 44px', async ({ page }) => {
    await setupPhone(page);
    await expect.poll(() => page.evaluate(() => matchMedia('(any-pointer: coarse)').matches)).toBe(false);
    const THREAD_ID = '12121212-1212-4121-8121-121212121212';
    let seq = 0;
    await page.route('http://localhost:3000/chat', (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      const runId = '22222222-2222-4222-8222-222222222222';
      const events = [
        { type: 'RUN_STARTED', threadId: THREAD_ID, runId },
        { type: 'TEXT_MESSAGE_START', messageId: 'm1', role: 'assistant' },
        { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: 'A calm reply.' },
        { type: 'TEXT_MESSAGE_END', messageId: 'm1' },
        { type: 'RUN_FINISHED', threadId: THREAD_ID, runId, outcome: { type: 'success' } },
      ];
      const body = events.map((event) => {
        seq += 1;
        return `data: ${JSON.stringify({ ...event, metadata: { anywear: { seq } } })}\n\n`;
      }).join('');
      return route.fulfill({ contentType: 'text/event-stream', body });
    });
    await page.goto('/stylist');
    const input = page.getByRole('textbox', { name: 'Message input', exact: true });
    await input.fill('Hello stylist');
    await page.getByRole('button', { name: 'Send message', exact: true }).click();
    await expect(page.getByText('A calm reply.', { exact: true })).toBeVisible();

    const more = page.getByRole('button', { name: 'More', exact: true });
    await expect(more).toBeVisible();
    await more.click();
    const exportItem = page.locator('.aui-action-bar-more-item');
    await expect(exportItem).toBeVisible();
    await page.waitForTimeout(350);
    const exportBox = await exportItem.boundingBox();
    expect(exportBox!.width, 'Export as Markdown width').toBeGreaterThanOrEqual(44);
    expect(exportBox!.height, 'Export as Markdown height').toBeGreaterThanOrEqual(44);
    await page.keyboard.press('Escape');
    await expect(exportItem).toHaveCount(0);

    // A non-last user message reveals its official action bar on hover; Edit
    // opens the official edit composer with its Cancel/Update footer.
    await page.getByText('Hello stylist', { exact: true }).hover();
    const edit = page.getByRole('button', { name: 'Edit', exact: true });
    await expect(edit).toBeVisible();
    await edit.click();
    const footer = page.locator('.aui-edit-composer-footer');
    await expect(footer).toBeVisible();
    const controls = await footer.locator('button').all();
    expect(controls.length).toBeGreaterThanOrEqual(2);
    for (const control of controls) {
      const box = await control.boundingBox();
      expect(box!.width, `${await control.innerText()} width`).toBeGreaterThanOrEqual(44);
      expect(box!.height, `${await control.innerText()} height`).toBeGreaterThanOrEqual(44);
    }
  });

  test('trailing-slash URLs keep root cues and the Settings strip', async ({ page }) => {
    await setupPhone(page);
    await page.goto('/wardrobe/');
    await expect(page.getByRole('heading', { level: 1, name: 'Wardrobe', exact: true })).toBeVisible();
    await expect(bar(page).getByRole('link', { name: 'Wardrobe', exact: true })).toHaveAttribute('aria-current', 'page');
    await expect(page.getByTestId('top-row-back')).toHaveCount(0);

    await page.goto('/settings/account/');
    await expect(page.getByRole('heading', { level: 1, name: 'Account information', exact: true })).toBeVisible();
    const strip = page.getByRole('navigation', { name: 'Section navigation' });
    await expect(strip).toBeVisible();
    await expect(strip.getByRole('link', { name: 'Account', exact: true })).toHaveAttribute('aria-current', 'page');
    await expect(strip.getByRole('link')).toHaveCount(3);
    await expect(page.getByTestId('top-row-back')).toHaveAccessibleName('Back to All settings');
    await expect(bar(page).getByRole('link', { name: 'Settings', exact: true })).toHaveAttribute('aria-current', 'location');
  });
});

test.describe('final re-audit fixes', () => {
  test('a desktop direct Item Details Dialog stays the same mounted Dialog when narrowed below 768', async ({ page }) => {
    await setupPhone(page);
    await page.setViewportSize({ width: 1440, height: 500 });
    await page.goto(`/wardrobe/items/${ITEM_ID}`);
    const dialog = page.getByRole('dialog', { name: 'Item Details', exact: true });
    await expect(dialog).toBeVisible();
    const name = dialog.getByLabel('Name', { exact: true });
    await name.fill('Unsaved narrow draft');
    await name.evaluate((element) => element.setAttribute('data-resize-probe', 'kept'));
    await expect(name).toBeFocused();
    const body = dialog.locator('[data-app-overlay-body]');
    const scrollBefore = await body.evaluate((element) => {
      element.scrollTop = 64;
      return element.scrollTop;
    });
    expect(scrollBefore).toBeGreaterThan(0);

    await page.setViewportSize({ width: 390, height: 500 });
    await page.waitForTimeout(300);
    // The surface latch keeps the Dialog over Wardrobe: no phone full page,
    // no remount, draft/focus/scroll intact.
    await expect(dialog).toBeVisible();
    await expect(dialog.getByLabel('Name', { exact: true })).toHaveValue('Unsaved narrow draft');
    await expect(dialog.getByLabel('Name', { exact: true })).toBeFocused();
    expect(await dialog.getByLabel('Name', { exact: true }).getAttribute('data-resize-probe')).toBe('kept');
    await expect(page.getByRole('heading', { level: 1, name: 'Item Details', exact: true })).toHaveCount(0);
    expect(await body.evaluate((element) => element.scrollTop)).toBe(scrollBefore);
    await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toBeVisible();
    await expect(page.locator('h1', { hasText: 'Wardrobe' }).first()).toBeAttached();
  });

  test('a desktop direct Edit Outfit Dialog retains its draft and focus when narrowed below 768', async ({ page }) => {
    const state = await setupPhone(page);
    state.outfits = [structuredClone(outfit)];
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/wardrobe/outfits/${OUTFIT_ID}`);
    const dialog = page.getByRole('dialog', { name: 'Edit Outfit', exact: true });
    await expect(dialog).toBeVisible();
    const name = dialog.getByLabel('Outfit Name (optional)', { exact: true });
    await name.fill('Narrow outfit draft');
    await name.evaluate((element) => element.setAttribute('data-resize-probe', 'kept'));
    await expect(name).toBeFocused();

    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(300);
    await expect(dialog).toBeVisible();
    await expect(dialog.getByLabel('Outfit Name (optional)', { exact: true })).toHaveValue('Narrow outfit draft');
    await expect(dialog.getByLabel('Outfit Name (optional)', { exact: true })).toBeFocused();
    expect(await dialog.getByLabel('Outfit Name (optional)', { exact: true }).getAttribute('data-resize-probe')).toBe('kept');
    await expect(page.getByRole('heading', { level: 1, name: 'Edit Outfit', exact: true })).toHaveCount(0);
  });

  test('an unresolved Generate Look attempt survives leaving the phone editor and recovery reuses its Idempotency-Key', async ({ page }) => {
    const state = await setupPhone(page, makeState({ outfits: [structuredClone(outfit)] }));
    const gate = deferred();
    state.generationWait = gate.promise;
    state.generationFailuresRemaining = 1;
    await page.goto('/wardrobe');
    await page.getByRole('tab', { name: 'My Outfits', exact: true }).click();
    await page.getByRole('button', { name: 'Edit Weekend Casual', exact: true }).click();
    const lookAction = page.getByTestId('outfit-look-action');
    await expect(lookAction).toHaveText('Generate look');
    await lookAction.click();
    const confirmation = page.getByRole('dialog', { name: 'Generate a look?', exact: true });
    await confirmation.getByRole('button', { name: 'Generate look (1 credit)', exact: true }).click();
    await expect.poll(() => state.mutations.filter((entry) => entry.path === '/vto/generations')).toHaveLength(1);
    const firstKey = state.mutations.find((entry) => entry.path === '/vto/generations')?.idempotencyKey;
    expect(firstKey).toBeTruthy();

    gate.resolve();
    await expect(confirmation).toBeVisible();
    await expect(confirmation.getByTestId('generate-look-recovery')).toBeVisible();
    await confirmation.getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.getByTestId('top-row-back').click();
    await expect(page).toHaveURL(/\/wardrobe$/);
    await page.getByRole('tab', { name: 'My Outfits', exact: true }).click();

    // Reopening the same outfit offers the unresolved request again, with the
    // original key/body preserved through the page swap.
    await page.getByRole('button', { name: 'Edit Weekend Casual', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Edit Outfit', exact: true })).toBeVisible();
    const recovery = page.getByTestId('outfit-look-recovery');
    await expect(recovery).toBeVisible();
    await recovery.click();
    const recoveryDialog = page.getByRole('dialog', { name: 'Generate a look?', exact: true });
    await expect(recoveryDialog.getByTestId('generate-look-recovery')).toBeVisible();
    await recoveryDialog.getByRole('button', { name: 'Generate look (1 credit)', exact: true }).click();
    await expect.poll(() => state.mutations.filter((entry) => entry.path === '/vto/generations')).toHaveLength(2);
    const posts = state.mutations.filter((entry) => entry.path === '/vto/generations');
    expect(posts[1]?.idempotencyKey).toBe(firstKey);
    expect(posts[1]?.body).toEqual({ outfit_id: OUTFIT_ID });
    await expect(page).toHaveURL(/\/wardrobe$/);
  });

  test('a desktop direct look acceptance consumes its landing skip so a later phone Back still lands on the heading', async ({ page }) => {
    const state = makeState();
    state.outfits = [structuredClone(outfit)];
    await setupPhone(page, state);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/wardrobe/outfits/${OUTFIT_ID}`);
    const editor = page.getByRole('dialog', { name: 'Edit Outfit', exact: true });
    await editor.getByTestId('outfit-look-action').click();
    const confirmation = page.getByRole('dialog', { name: 'Generate a look?', exact: true });
    await confirmation.getByRole('button', { name: 'Generate look (1 credit)', exact: true }).click();
    await expect(page).toHaveURL(/\/wardrobe$/);
    await expect(page.getByRole('button', { name: 'Edit Weekend Casual', exact: true })).toBeFocused();

    await page.getByRole('navigation', { name: 'Primary navigation' })
      .getByRole('link', { name: 'Settings', exact: true }).click();
    await expect(page).toHaveURL(/\/settings$/);
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByTestId('top-row-back')).toHaveCount(0);
    await page.getByRole('link', { name: /^Account information/ }).click();
    await expect(page).toHaveURL(/\/settings\/account$/);
    await page.getByTestId('top-row-back').click();
    await expect(page).toHaveURL(/\/settings$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Settings', exact: true })).toBeFocused();
  });

  test('view-only Step 5 Retry keeps its latch/error outcome-owned and leaves the replacement room draft at Step 1', async ({ page }) => {
    const state = await setupPhone(page, makeState({ generationStatus: 'Processing' }));
    state.rooms.push({ id: ROOM_ID_2, name: 'Second room' });
    const streamGate = deferred();
    state.vtoStreamGate = streamGate.promise;
    await page.goto('/fitting-room');
    await walkToCompose(page);
    await page.getByRole('button', { name: 'Generate try-on', exact: true }).click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/5$/);
    await expect(page.getByText(/Creating your preview/)).toBeVisible();
    for (const step of [4, 3, 2, 1]) {
      await page.getByTestId('top-row-back').click();
      await expect(page).toHaveURL(new RegExp(`/fitting-room/wizard/${step}$`));
    }
    await page.getByTestId('top-row-back').click();
    await expect(page).toHaveURL(/\/fitting-room$/);
    await page.getByRole('button', { name: /Second room/ }).click();
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/1$/);

    await page.getByTestId('top-row-back').click();
    await expect(page).toHaveURL(/\/fitting-room$/);
    const viewResult = page.getByRole('button', { name: 'View current result', exact: true });
    await expect(viewResult).toBeVisible();
    await viewResult.click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/5$/);
    state.generationStatus = 'Failed';
    state.generationStateVersion = 2;
    streamGate.resolve();
    const retry = page.getByRole('button', { name: 'Retry', exact: true });
    await expect(retry).toBeVisible();

    const retryGate = deferred();
    state.generationWait = retryGate.promise;
    state.generationFailuresRemaining = 1;
    await retry.click();
    await expect.poll(() => state.mutations.filter((entry) => entry.path === '/vto/generations')).toHaveLength(2);
    await expect(page.getByText('Starting a new look…')).toBeVisible();
    await expect(retry).toBeDisabled();

    // One shared generation latch locks the hub's room/continue controls while
    // the retry is pending, and unlocks them when its outcome settles.
    await page.getByTestId('top-row-back').click();
    await expect(page).toHaveURL(/\/fitting-room$/);
    await expect(page.getByRole('button', { name: 'Continue', exact: true })).toBeDisabled();
    await expect(page.getByRole('button', { name: /Second room/ })).toBeDisabled();
    await page.goForward();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/5$/);
    await expect(page.getByText('Starting a new look…')).toBeVisible();

    retryGate.resolve();
    await expect(page.getByText('Look request could not be confirmed')).toBeVisible();
    await expect(page.getByText('Starting a new look…')).toHaveCount(0);

    await page.getByTestId('top-row-back').click();
    await expect(page).toHaveURL(/\/fitting-room$/);
    await expect(page.getByRole('button', { name: 'Continue', exact: true })).toBeEnabled();
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/1$/);
    await expect(page.getByRole('button', { name: 'Next: To try on', exact: true })).toBeEnabled();
    await expect(page.getByText('Look request could not be confirmed')).toHaveCount(0);
  });

  test('desktop direct Item Details shows a modal loading Dialog and blocks another dialog while the read is held', async ({ page }) => {
    const state = await setupPhone(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    const gate = deferred();
    state.itemReadWait = gate.promise;
    await page.goto(`/wardrobe/items/${ITEM_ID}`);
    const dialog = page.getByRole('dialog', { name: 'Item Details', exact: true });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByLabel('Loading item')).toBeVisible();
    const background = await page.evaluate(() => {
      const button = document.querySelector('[role="button"][aria-label="View T-Shirt details"]');
      if (!(button instanceof HTMLElement)) return { found: false, hidden: false, inert: false };
      let hidden = false;
      let inert = false;
      for (let element: Element | null = button; element !== null; element = element.parentElement) {
        if (element.getAttribute('aria-hidden') === 'true') hidden = true;
        if (element.hasAttribute('inert')) inert = true;
      }
      return { found: true, hidden, inert };
    });
    expect(background.found).toBe(true);
    expect(background.hidden || background.inert).toBe(true);
    gate.resolve();
    await expect(dialog.getByLabel('Name', { exact: true })).toHaveValue('T-Shirt');
    await expect(dialog.getByLabel('Loading item')).toHaveCount(0);
    await expect(dialog.getByLabel('Name', { exact: true })).toBeVisible();
  });

  test('post-accept return to router-accepted /wardrobe/ still focuses the originating outfit card', async ({ page }) => {
    const state = await setupPhone(page, makeState({ outfits: [structuredClone(outfit)] }));
    await page.goto('/wardrobe/');
    await expect(page.getByRole('heading', { level: 1, name: 'Wardrobe', exact: true })).toBeVisible();
    await page.getByRole('tab', { name: 'My Outfits', exact: true }).click();
    await page.getByRole('button', { name: 'Edit Weekend Casual', exact: true }).click();
    await page.getByTestId('outfit-look-action').click();
    const confirmation = page.getByRole('dialog', { name: 'Generate a look?', exact: true });
    await confirmation.getByRole('button', { name: 'Generate look (1 credit)', exact: true }).click();
    await expect.poll(() => state.mutations.filter((entry) => entry.path === '/vto/generations')).toHaveLength(1);
    await expect(page).toHaveURL(/\/wardrobe\/$/);
    await expect(page.getByRole('button', { name: 'Edit Weekend Casual', exact: true })).toBeFocused();
    await expect(page.getByTestId(`outfit-status-row-${OUTFIT_ID}`)).toContainText('Generating');
  });

  test('case-insensitive router URLs keep settings/shell cues, Back fallbacks and the case-sensitive item id', async ({ page }) => {
    const mixedId = 'Item-Case-Sensitive-AbC';
    const state = makeState();
    state.items.push({ ...structuredClone(itemOne), id: mixedId, name: 'Mixed-case item' });
    await setupPhone(page, state);
    await page.goto('/Settings/Account/');
    await expect(page.getByRole('heading', { level: 1, name: 'Account information', exact: true })).toBeVisible();
    const strip = page.getByRole('navigation', { name: 'Section navigation' });
    await expect(strip).toBeVisible();
    await expect(strip.getByRole('link', { name: 'Account', exact: true })).toHaveAttribute('aria-current', 'page');
    await expect(strip.getByRole('link')).toHaveCount(3);
    await expect(page.getByTestId('top-row-back')).toHaveAccessibleName('Back to All settings');
    await expect(bar(page).getByRole('link', { name: 'Settings', exact: true })).toHaveAttribute('aria-current', 'location');

    await page.goto('/Wardrobe/');
    await expect(page.getByRole('heading', { level: 1, name: 'Wardrobe', exact: true })).toBeVisible();
    await expect(bar(page).getByRole('link', { name: 'Wardrobe', exact: true })).toHaveAttribute('aria-current', 'page');

    await page.goto(`/Wardrobe/Items/${mixedId}/`);
    await expect(page.getByRole('heading', { level: 1, name: 'Item Details', exact: true })).toBeVisible();
    await expect(page.getByLabel('Name', { exact: true })).toHaveValue('Mixed-case item');
    await expect(page.getByTestId('top-row-back')).toHaveAccessibleName('Back to Wardrobe');
    await expect(bar(page).getByRole('link', { name: 'Wardrobe', exact: true })).toHaveAttribute('aria-current', 'location');
  });
});

test.describe('independent Development review remediation', () => {
  test('an ambiguous Compose start keeps its Idempotency-Key and body for the explicit retry', async ({ page }) => {
    const state = await setupPhone(page);
    await page.goto('/fitting-room');
    await walkToCompose(page);
    const firstGate = deferred();
    state.generationWait = firstGate.promise;
    state.generationFailuresRemaining = 1;
    const generate = page.getByRole('button', { name: 'Generate try-on', exact: true });
    await generate.click();
    await expect.poll(() => state.mutations.filter((entry) => entry.path === '/vto/generations')).toHaveLength(1);
    const first = state.mutations.find((entry) => entry.path === '/vto/generations');
    expect(first?.idempotencyKey).toBeTruthy();
    firstGate.resolve();
    await expect(generate).toBeEnabled();

    const secondGate = deferred();
    state.generationWait = secondGate.promise;
    await generate.click();
    await expect.poll(() => state.mutations.filter((entry) => entry.path === '/vto/generations')).toHaveLength(2);
    const posts = state.mutations.filter((entry) => entry.path === '/vto/generations');
    expect(posts[1]?.idempotencyKey).toBe(first?.idempotencyKey);
    expect(posts[1]?.body).toEqual(first?.body);
    secondGate.resolve();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/5$/);
  });

  test('a late 202 after logout and same-document login cannot mutate the new session or poll the old generation', async ({ page }) => {
    const state = await setupPhone(page);
    await page.goto('/fitting-room');
    await walkToCompose(page);
    const gate = deferred();
    state.generationWait = gate.promise;
    await page.getByRole('button', { name: 'Generate try-on', exact: true }).click();
    await expect.poll(() => state.mutations.filter((entry) => entry.path === '/vto/generations')).toHaveLength(1);
    for (const step of [3, 2, 1]) {
      await page.getByTestId('top-row-back').click();
      await expect(page).toHaveURL(new RegExp(`/fitting-room/wizard/${step}$`));
    }
    await page.getByTestId('top-row-back').click();
    await expect(page).toHaveURL(/\/fitting-room$/);

    await bar(page).getByRole('link', { name: 'Settings', exact: true }).click();
    await expect(page).toHaveURL(/\/settings$/);
    await page.getByRole('button', { name: 'Log out', exact: true }).click();
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByRole('heading', { name: 'Sign in', exact: true })).toBeVisible();

    // Mocked same-document sign-in: flip the existing auth mirror without a reload.
    await page.evaluate(async () => {
      const mod = await import('/src/store/authStore.ts');
      mod.useAuthStore.getState().setAuthenticated(true);
    });
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();

    gate.resolve();
    await expect.poll(() => state.generationIds.length).toBe(1);
    await page.waitForTimeout(200);
    expect(state.generationReads ?? []).toEqual([]);
    await expect(page).toHaveURL(/\/dashboard$/);
    await bar(page).getByRole('link', { name: 'Fitting Room', exact: true }).click();
    await expect(page).toHaveURL(/\/fitting-room$/);
    await expect(page.getByRole('button', { name: 'Start', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'View current result', exact: true })).toHaveCount(0);
  });

  test('pending Item Details update refuses Cancel until the write settles', async ({ page }) => {
    const state = await setupPhone(page);
    await page.goto('/wardrobe');
    await page.getByRole('button', { name: 'View T-Shirt details', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/wardrobe/items/${ITEM_ID}$`));
    await page.getByLabel('Name', { exact: true }).fill('Pending rename');
    const gate = deferred();
    state.itemPatchWait = gate.promise;
    await page.getByRole('button', { name: 'Save Changes', exact: true }).click();
    await expect.poll(() => state.mutations.some(
      (entry) => entry.method === 'PATCH' && entry.path === `/wardrobe/items/${ITEM_ID}`,
    )).toBe(true);
    await expect(page.getByRole('button', { name: 'Saving...', exact: true })).toBeDisabled();
    const cancel = page.getByRole('button', { name: 'Cancel', exact: true });
    await expect(cancel).toBeDisabled();
    await cancel.evaluate((element) => {
      const button = element as HTMLButtonElement;
      button.disabled = false;
      button.click();
    });
    await expect(page).toHaveURL(new RegExp(`/wardrobe/items/${ITEM_ID}$`));
    await expect(page.getByRole('heading', { level: 1, name: 'Item Details', exact: true })).toBeVisible();
    gate.resolve();
    await expect(page.getByRole('button', { name: 'Saving...', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Cancel', exact: true })).toBeEnabled();
    await expect(page).toHaveURL(new RegExp(`/wardrobe/items/${ITEM_ID}$`));
  });

  test('pending Item Details re-tag refuses Cancel until the write settles', async ({ page }) => {
    const state = await setupPhone(page);
    state.retagStatus = 'ready';
    await page.goto('/wardrobe');
    await page.getByRole('button', { name: 'View T-Shirt details', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/wardrobe/items/${ITEM_ID}$`));
    const gate = deferred();
    state.retagWait = gate.promise;
    await page.getByRole('button', { name: 'Re-tag', exact: true }).click();
    await expect.poll(() => state.mutations.some((entry) => entry.path.endsWith('/retag'))).toBe(true);
    await expect(page.getByRole('button', { name: 'Re-tagging...', exact: true })).toBeDisabled();
    const cancel = page.getByRole('button', { name: 'Cancel', exact: true });
    await expect(cancel).toBeDisabled();
    await cancel.evaluate((element) => {
      const button = element as HTMLButtonElement;
      button.disabled = false;
      button.click();
    });
    await expect(page).toHaveURL(new RegExp(`/wardrobe/items/${ITEM_ID}$`));
    await expect(page.getByRole('heading', { level: 1, name: 'Item Details', exact: true })).toBeVisible();
    gate.resolve();
    await expect(page.getByRole('button', { name: 'Re-tagging...', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Cancel', exact: true })).toBeEnabled();
    await expect(page).toHaveURL(new RegExp(`/wardrobe/items/${ITEM_ID}$`));
  });

  test('pending Item Details add-image refuses Cancel until the upload settles', async ({ page }) => {
    const state = await setupPhone(page);
    await page.goto('/wardrobe');
    await page.getByRole('button', { name: 'View T-Shirt details', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/wardrobe/items/${ITEM_ID}$`));
    const gate = deferred();
    state.itemImageUploadUrlWait = gate.promise;
    const fileInput = page.locator('input[type="file"][accept="image/jpeg,image/png,image/webp"]');
    await fileInput.setInputFiles([{ name: 'item-extra.png', mimeType: 'image/png', buffer: TINY_PNG }]);
    await expect(page.getByRole('button', { name: 'Add image', exact: true })).toBeDisabled();
    await expect.poll(() => state.mutations.some(
      (entry) => entry.path === `/wardrobe/items/${ITEM_ID}/upload-url`,
    )).toBe(true);
    const cancel = page.getByRole('button', { name: 'Cancel', exact: true });
    await expect(cancel).toBeDisabled();
    await cancel.evaluate((element) => {
      const button = element as HTMLButtonElement;
      button.disabled = false;
      button.click();
    });
    await expect(page).toHaveURL(new RegExp(`/wardrobe/items/${ITEM_ID}$`));
    await expect(page.getByRole('heading', { level: 1, name: 'Item Details', exact: true })).toBeVisible();
    gate.resolve();
    await expect(page.getByRole('button', { name: 'Add image', exact: true })).toBeEnabled();
    await expect(page.getByRole('button', { name: 'Cancel', exact: true })).toBeEnabled();
    await expect(page).toHaveURL(new RegExp(`/wardrobe/items/${ITEM_ID}$`));
  });

  test('leaving a held Look POST never lets the late 202 hijack the current route or focus', async ({ page }) => {
    const state = await setupPhone(page, makeState({ outfits: [structuredClone(outfit)] }));
    await page.goto('/wardrobe');
    await page.getByRole('tab', { name: 'My Outfits', exact: true }).click();
    await page.getByRole('button', { name: 'Edit Weekend Casual', exact: true }).click();
    await page.getByTestId('outfit-look-action').click();
    const confirmation = page.getByRole('dialog', { name: 'Generate a look?', exact: true });
    const gate = deferred();
    state.generationWait = gate.promise;
    await confirmation.getByRole('button', { name: 'Generate look (1 credit)', exact: true }).click();
    await expect.poll(() => state.mutations.filter((entry) => entry.path === '/vto/generations')).toHaveLength(1);

    await page.goBack();
    await expect(page).toHaveURL(/\/wardrobe$/);
    await bar(page).getByRole('link', { name: 'Dashboard', exact: true }).click();
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();
    gate.resolve();
    await expect.poll(() => state.generationIds.length).toBe(1);
    await page.waitForTimeout(150);
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();

    // The late accepted outcome still reaches Wardrobe without navigating.
    await bar(page).getByRole('link', { name: 'Wardrobe', exact: true }).click();
    await expect(page).toHaveURL(/\/wardrobe$/);
    await page.getByRole('tab', { name: 'My Outfits', exact: true }).click();
    await expect(page.getByTestId(`outfit-status-row-${OUTFIT_ID}`)).toContainText('Generating');
    await expect(page.getByRole('button', { name: 'Edit Weekend Casual', exact: true })).not.toBeFocused();
  });

  test('reopening while a Look POST is held keeps the submitting key and recovery replays it after an ambiguous failure', async ({ page }) => {
    const state = await setupPhone(page, makeState({ outfits: [structuredClone(outfit)] }));
    await page.goto('/wardrobe');
    await page.getByRole('tab', { name: 'My Outfits', exact: true }).click();
    await page.getByRole('button', { name: 'Edit Weekend Casual', exact: true }).click();
    await page.getByTestId('outfit-look-action').click();
    const firstDialog = page.getByRole('dialog', { name: 'Generate a look?', exact: true });
    const gate = deferred();
    state.generationWait = gate.promise;
    state.generationFailuresRemaining = 1;
    await firstDialog.getByRole('button', { name: 'Generate look (1 credit)', exact: true }).click();
    await expect.poll(() => state.mutations.filter((entry) => entry.path === '/vto/generations')).toHaveLength(1);
    const firstKey = state.mutations.find((entry) => entry.path === '/vto/generations')?.idempotencyKey;
    expect(firstKey).toBeTruthy();

    await page.goBack();
    await expect(page).toHaveURL(/\/wardrobe$/);
    await page.getByRole('tab', { name: 'My Outfits', exact: true }).click();
    await page.getByRole('button', { name: 'Edit Weekend Casual', exact: true }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Edit Outfit', exact: true })).toBeVisible();
    // The reopened page is still submitting the original key, so no fresh action.
    await expect(page.getByTestId('outfit-look-action')).toHaveCount(0);
    expect(state.mutations.filter((entry) => entry.path === '/vto/generations')).toHaveLength(1);

    gate.resolve();
    const recovery = page.getByTestId('outfit-look-recovery');
    await expect(recovery).toBeVisible();
    await recovery.click();
    const secondDialog = page.getByRole('dialog', { name: 'Generate a look?', exact: true });
    await expect(secondDialog.getByTestId('generate-look-recovery')).toBeVisible();
    await secondDialog.getByRole('button', { name: 'Generate look (1 credit)', exact: true }).click();
    await expect.poll(() => state.mutations.filter((entry) => entry.path === '/vto/generations')).toHaveLength(2);
    const posts = state.mutations.filter((entry) => entry.path === '/vto/generations');
    expect(posts[1]?.idempotencyKey).toBe(firstKey);
    expect(posts[1]?.body).toEqual({ outfit_id: OUTFIT_ID });
    await expect(page).toHaveURL(/\/wardrobe$/);
  });

  test('phone Try-on details Retry is single-flight, guards dismissal while pending and navigates on acceptance', async ({ page }) => {
    const state = await setupPhone(page, makeState({
      generations: [{ ...structuredClone(historyRow), status: 'Failed' }],
    }));
    await page.goto('/fitting-room');
    await expect(page.getByRole('heading', { level: 1, name: 'Fitting Room', exact: true })).toBeVisible();
    const gate = deferred();
    state.generationWait = gate.promise;
    await page.getByRole('button', { name: /^Open try-on details/ }).first().click();
    const details = page.getByRole('dialog', { name: 'Try-on details', exact: true });
    await details.getByRole('button', { name: 'Retry', exact: true }).click();
    await expect.poll(() => state.mutations.filter((entry) => entry.path === '/vto/generations')).toHaveLength(1);
    await expect(details.getByRole('button', { name: 'Retrying…', exact: true })).toHaveAttribute('aria-disabled', 'true');
    // A second attempt while the first is in flight sends nothing.
    await details.getByRole('button', { name: 'Retrying…', exact: true }).dispatchEvent('click');
    expect(state.mutations.filter((entry) => entry.path === '/vto/generations')).toHaveLength(1);
    // Dismissal is guarded only while the finite submission is pending.
    await page.keyboard.press('Escape');
    await expect(details).toBeVisible();
    await expect(page).toHaveURL(/\/fitting-room$/);
    gate.resolve();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/5$/);
    await expect(page.getByText('Step 5 of 5')).toBeVisible();
  });

  test('a held incomplete base-photo gallery refetch keeps Next blocked until the confirmed photo is selectable', async ({ page }) => {
    const state = await setupPhone(page);
    state.basePhotoListOmitUploaded = true;
    await page.goto('/fitting-room');
    await page.getByRole('button', { name: 'Start', exact: true }).click();
    await page.getByRole('button', { name: 'Add T-Shirt to try on', exact: true }).click();
    await page.getByRole('button', { name: 'Next: To try on', exact: true }).click();
    await page.getByRole('button', { name: 'Select T-Shirt', exact: true }).click();
    await page.getByRole('button', { name: 'Next: Choose base photo', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Selected base photo 1, default', exact: true })).toBeVisible();
    await expect.poll(() => state.basePhotoListRequests ?? 0).toBeGreaterThan(0);
    const requestsBefore = state.basePhotoListRequests ?? 0;
    const gate = deferred();
    state.basePhotoListWait = gate.promise;
    const fileInput = page.locator('input[type="file"][accept="image/jpeg,image/png,image/webp"]');
    await fileInput.setInputFiles([{ name: 'pending-gallery.png', mimeType: 'image/png', buffer: TINY_PNG }]);
    await expect.poll(() => state.mutations.some((entry) => entry.path === '/vto/base-photos/upload')).toBe(true);
    await expect.poll(() => state.basePhotoListRequests ?? 0).toBeGreaterThan(requestsBefore);
    const next = page.getByRole('button', { name: 'Next: Compose outfit', exact: true });
    await expect(page.getByText('Wait for the base photo upload to finish')).toBeVisible();
    await expect(next).toBeDisabled();
    gate.resolve();
    await expect(page.getByRole('button', { name: 'Selected base photo 2', exact: true })).toBeVisible();
    await expect(page.getByText('Wait for the base photo upload to finish')).toHaveCount(0);
    await expect(next).toBeEnabled();
    await next.click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/4$/);
    await page.getByRole('button', { name: 'Generate try-on', exact: true }).click();
    await expect.poll(() => state.mutations.filter((entry) => entry.path === '/vto/generations')).toHaveLength(1);
    expect(state.mutations.find((entry) => entry.path === '/vto/generations')?.body).toMatchObject({
      base_photo_id: 'uploaded-base-photo',
    });
  });

  test('phone Item Details follows the tagging stream from processing to ready and re-enables actions', async ({ page }) => {
    const state = await setupPhone(page);
    const streamGate = deferred();
    state.statusStreamGate = streamGate.promise;
    await page.goto('/wardrobe');
    await page.getByRole('button', { name: 'View T-Shirt details', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/wardrobe/items/${ITEM_ID}$`));
    await expect(page.getByRole('button', { name: 'Re-tag', exact: true })).toBeEnabled();
    await page.getByRole('button', { name: 'Re-tag', exact: true }).click();
    await expect.poll(() => state.mutations.some((entry) => entry.path.endsWith('/retag'))).toBe(true);
    await expect(page.getByText('Analyzing...', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Save Changes', exact: true })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Re-tag', exact: true })).toBeDisabled();
    await expect.poll(() => state.statusStreamRequested === true).toBe(true);
    state.items = state.items.map((item) => (
      item.id === ITEM_ID ? { ...item, taggingStatus: 'ready', taggingStateVersion: 3 } : item
    ));
    streamGate.resolve();
    await expect(page.getByText('Analyzing...', { exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Save Changes', exact: true })).toBeEnabled();
    await expect(page.getByRole('button', { name: 'Re-tag', exact: true })).toBeEnabled();
  });
});

test.describe('focused final remediation', () => {
  test('a held phone Look POST is visible to a widened desktop Wardrobe dialog and its recovery reuses the key', async ({ page }) => {
    const state = await setupPhone(page, makeState({ outfits: [structuredClone(outfit)] }));
    await page.goto('/wardrobe');
    await page.getByRole('tab', { name: 'My Outfits', exact: true }).click();
    await page.getByRole('button', { name: 'Edit Weekend Casual', exact: true }).click();
    await page.getByTestId('outfit-look-action').click();
    const confirmation = page.getByRole('dialog', { name: 'Generate a look?', exact: true });
    const gate = deferred();
    state.generationWait = gate.promise;
    state.generationFailuresRemaining = 1;
    await confirmation.getByRole('button', { name: 'Generate look (1 credit)', exact: true }).click();
    await expect.poll(() => state.mutations.filter((entry) => entry.path === '/vto/generations')).toHaveLength(1);
    const firstKey = state.mutations.find((entry) => entry.path === '/vto/generations')?.idempotencyKey;
    expect(firstKey).toBeTruthy();

    await page.goBack();
    await expect(page).toHaveURL(/\/wardrobe$/);
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(page.getByRole('heading', { level: 1, name: 'Wardrobe', exact: true })).toBeVisible();
    await page.getByRole('tab', { name: 'My Outfits', exact: true }).click();
    await page.getByRole('button', { name: 'Edit Weekend Casual', exact: true }).click();
    const editor = page.getByRole('dialog', { name: 'Edit Outfit', exact: true });
    await expect(editor).toBeVisible();
    // Shared store shows the held attempt: no idle Generate-look action and no second POST.
    await expect(page.getByTestId('outfit-look-action')).toHaveCount(0);
    expect(state.mutations.filter((entry) => entry.path === '/vto/generations')).toHaveLength(1);

    gate.resolve();
    const recovery = page.getByTestId('outfit-look-recovery');
    await expect(recovery).toBeVisible();
    await recovery.click();
    const secondDialog = page.getByRole('dialog', { name: 'Generate a look?', exact: true });
    await expect(secondDialog.getByTestId('generate-look-recovery')).toBeVisible();
    await secondDialog.getByRole('button', { name: 'Generate look (1 credit)', exact: true }).click();
    await expect.poll(() => state.mutations.filter((entry) => entry.path === '/vto/generations')).toHaveLength(2);
    const posts = state.mutations.filter((entry) => entry.path === '/vto/generations');
    expect(posts[1]?.idempotencyKey).toBe(firstKey);
    expect(posts[1]?.body).toEqual(posts[0]?.body);
    await expect(page).toHaveURL(/\/wardrobe$/);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByTestId(`outfit-status-row-${OUTFIT_ID}`)).toContainText('Generating');
  });

  test('Step 5 Retry ambiguous scope is replayed by hub History Retry for the same generation', async ({ page }) => {
    const generatedId = `${GENERATION_ID}-1`;
    const state = await setupPhone(page, makeState({
      generations: [{ ...structuredClone(historyRow), id: generatedId, status: 'Failed' }],
      generationStatus: 'Failed',
    }));
    await page.goto('/fitting-room');
    await walkToCompose(page);
    await page.getByRole('button', { name: 'Generate try-on', exact: true }).click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/5$/);
    const retry = page.getByRole('button', { name: 'Retry', exact: true });
    await expect(retry).toBeVisible();
    const firstGate = deferred();
    state.generationWait = firstGate.promise;
    state.generationFailuresRemaining = 1;
    await retry.click();
    await expect.poll(() => state.mutations.filter((entry) => entry.path === '/vto/generations')).toHaveLength(2);
    const firstRetry = state.mutations.filter((entry) => entry.path === '/vto/generations')[1];
    expect(firstRetry?.idempotencyKey).toBeTruthy();
    firstGate.resolve();
    await expect(retry).toBeEnabled();

    for (const step of [4, 3, 2, 1]) {
      await page.getByTestId('top-row-back').click();
      await expect(page).toHaveURL(new RegExp(`/fitting-room/wizard/${step}$`));
    }
    await page.getByTestId('top-row-back').click();
    await expect(page).toHaveURL(/\/fitting-room$/);
    const secondGate = deferred();
    state.generationWait = secondGate.promise;
    await page.getByRole('button', { name: /^Open try-on details/ }).first().click();
    const secondDetails = page.getByRole('dialog', { name: 'Try-on details', exact: true });
    await secondDetails.getByRole('button', { name: 'Retry', exact: true }).click();
    await expect.poll(() => state.mutations.filter((entry) => entry.path === '/vto/generations')).toHaveLength(3);
    const posts = state.mutations.filter((entry) => entry.path === '/vto/generations');
    expect(posts[2]?.idempotencyKey).toBe(firstRetry?.idempotencyKey);
    expect(posts[2]?.body).toEqual(firstRetry?.body);
    secondGate.resolve();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/5$/);
  });

  test('hub History Retry for a different generation never replays an ambiguous Compose request', async ({ page }) => {
    const state = await setupPhone(page, makeState({
      generations: [{
        ...structuredClone(historyRow),
        status: 'Failed',
        items: [{ id: ITEM_ID_2, name: 'Jeans', category: 'Bottom', images: itemTwo.images }],
      }],
      generationFailuresRemaining: 1,
    }));
    await page.goto('/fitting-room');
    await walkToCompose(page);
    await page.getByRole('button', { name: 'Generate try-on', exact: true }).click();
    await expect.poll(() => state.mutations.filter((entry) => entry.path === '/vto/generations')).toHaveLength(1);
    const composePost = state.mutations.find((entry) => entry.path === '/vto/generations');
    expect(composePost?.idempotencyKey).toBeTruthy();
    for (const step of [3, 2, 1]) {
      await page.getByTestId('top-row-back').click();
      await expect(page).toHaveURL(new RegExp(`/fitting-room/wizard/${step}$`));
    }
    await page.getByTestId('top-row-back').click();
    await expect(page).toHaveURL(/\/fitting-room$/);

    const gate = deferred();
    state.generationWait = gate.promise;
    await page.getByRole('button', { name: /^Open try-on details/ }).first().click();
    const hubDetails = page.getByRole('dialog', { name: 'Try-on details', exact: true });
    await hubDetails.getByRole('button', { name: 'Retry', exact: true }).click();
    await expect.poll(() => state.mutations.filter((entry) => entry.path === '/vto/generations')).toHaveLength(2);
    const posts = state.mutations.filter((entry) => entry.path === '/vto/generations');
    expect(posts[1]?.idempotencyKey).toBeTruthy();
    expect(posts[1]?.idempotencyKey).not.toBe(composePost?.idempotencyKey);
    expect(posts[1]?.body).toMatchObject({ wearable_item_ids: [ITEM_ID_2] });
    expect(posts[1]?.body).not.toEqual(composePost?.body);
    gate.resolve();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/5$/);
    const retained = await page.evaluate(async () => {
      const session = await import('/src/mobile/fittingRoomSession.ts');
      return Object.values(session.getFittingRoomSession().unresolvedGenerationAttempts)
        .map((attempt) => ({
          idempotencyKey: attempt.idempotencyKey,
          body: attempt.body,
          scopeKey: attempt.scopeKey,
        }));
    });
    const original = retained.find((attempt) => attempt.idempotencyKey === composePost?.idempotencyKey);
    expect(original?.body).toEqual(composePost?.body);
    expect(original?.scopeKey).toMatch(/^compose:/);
  });

  test('browser Forward to Compose while the base-photo upload is unresolved refuses Generate until the confirmed photo is selected', async ({ page }) => {
    const state = await setupPhone(page, makeState({ lookupOutfit: structuredClone(outfit) }));
    state.basePhotoListOmitUploaded = true;
    await page.goto('/fitting-room');
    await walkToCompose(page);
    await page.getByTestId('top-row-back').click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/3$/);
    await expect(page.getByRole('button', { name: 'Selected base photo 1, default', exact: true })).toBeVisible();
    await expect.poll(() => state.basePhotoListRequests ?? 0).toBeGreaterThan(0);
    const requestsBefore = state.basePhotoListRequests ?? 0;
    const uploadGate = deferred();
    state.basePhotoUploadUrlWait = uploadGate.promise;
    const galleryGate = deferred();
    state.basePhotoListWait = galleryGate.promise;
    const fileInput = page.locator('input[type="file"][accept="image/jpeg,image/png,image/webp"]');
    await fileInput.setInputFiles([{ name: 'forward-held.png', mimeType: 'image/png', buffer: TINY_PNG }]);
    await expect.poll(() => state.mutations.filter(
      (entry) => entry.path === '/vto/base-photos/upload-url',
    )).toHaveLength(1);
    await expect(page.getByRole('button', { name: 'Next: Compose outfit', exact: true })).toBeDisabled();

    await page.goForward();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/4$/);
    await expect(page.getByTestId('outfit-lookup-hit')).toBeVisible();
    const generate = page.getByRole('button', { name: 'Generate try-on', exact: true });
    await expect(generate).toBeDisabled();
    await expect(page.getByText('Wait for the base photo upload to finish')).toBeVisible();
    await generate.evaluate((element) => {
      const button = element as HTMLButtonElement;
      button.disabled = false;
      button.click();
      button.disabled = true;
    });
    expect(state.mutations.filter((entry) => entry.path === '/vto/generations')).toHaveLength(0);

    // Release the upload: its confirmation lands, but the gallery refetch is
    // still held, so Compose must remain refused through that interval too.
    uploadGate.resolve();
    await expect.poll(() => state.mutations.some(
      (entry) => entry.path === '/vto/base-photos/upload',
    )).toBe(true);
    await expect.poll(() => state.basePhotoListRequests ?? 0).toBeGreaterThan(requestsBefore);
    await expect(generate).toBeDisabled();
    await expect(page.getByText('Wait for the base photo upload to finish')).toBeVisible();
    await generate.evaluate((element) => {
      const button = element as HTMLButtonElement;
      button.disabled = false;
      button.click();
      button.disabled = true;
    });
    expect(state.mutations.filter((entry) => entry.path === '/vto/generations')).toHaveLength(0);

    galleryGate.resolve();
    await expect(generate).toBeEnabled();
    await expect(page.getByText('Wait for the base photo upload to finish')).toHaveCount(0);
    await generate.click();
    await expect.poll(() => state.mutations.filter((entry) => entry.path === '/vto/generations')).toHaveLength(1);
    expect(state.mutations.find((entry) => entry.path === '/vto/generations')?.body).toMatchObject({
      base_photo_id: 'uploaded-base-photo',
    });
  });
});

test.describe('final re-review: session boundary and desktop dialog contract', () => {
  test('logout clears pending accepted-look handoff, return-focus intent and shared attempts before the next session', async ({ page }) => {
    const state = await setupPhone(page, makeState({ outfits: [structuredClone(outfit)] }));
    await page.goto('/wardrobe');
    await page.getByRole('tab', { name: 'My Outfits', exact: true }).click();
    await page.getByRole('button', { name: 'Edit Weekend Casual', exact: true }).click();
    await page.getByTestId('outfit-look-action').click();
    const confirmation = page.getByRole('dialog', { name: 'Generate a look?', exact: true });
    const gate = deferred();
    state.generationWait = gate.promise;
    await confirmation.getByRole('button', { name: 'Generate look (1 credit)', exact: true }).click();
    await expect.poll(() => state.mutations.filter((entry) => entry.path === '/vto/generations')).toHaveLength(1);
    await page.goBack();
    await expect(page).toHaveURL(/\/wardrobe$/);
    await page.getByRole('tab', { name: 'My Outfits', exact: true }).click();
    gate.resolve();
    await expect.poll(() => state.generationIds.length).toBe(1);
    await expect(page.getByTestId(`outfit-status-row-${OUTFIT_ID}`)).toContainText('Generating');

    const pending = await page.evaluate(async () => {
      const handoff = await import('/src/mobile/outfitLookHandoff.ts');
      const focus = await import('/src/mobile/outfitReturnFocus.ts');
      const attempts = await import('/src/mobile/outfitLookAttemptStore.ts');
      focus.requestOutfitReturnFocus('outfit-1');
      attempts.rememberOutfitLookAttempt({
        outfitId: 'outfit-other',
        idempotencyKey: 'key-other',
        body: { outfit_id: 'outfit-other' },
        phase: 'unresolved',
        baselineLatestGenerationId: null,
      });
      return {
        handoffs: Object.keys(handoff.peekAcceptedOutfitLookHandoffs()),
        focus: focus.peekOutfitReturnFocus()?.outfitId ?? null,
        attempts: Object.keys(attempts.peekOutfitLookAttempts()),
      };
    });
    expect(pending.handoffs).toContain(OUTFIT_ID);
    expect(pending.focus).toBe('outfit-1');
    expect(pending.attempts).toContain('outfit-other');

    await bar(page).getByRole('link', { name: 'Settings', exact: true }).click();
    await expect(page).toHaveURL(/\/settings$/);
    await page.getByRole('button', { name: 'Log out', exact: true }).click();
    await expect(page).toHaveURL(/\/login$/);
    const cleared = await page.evaluate(async () => {
      const handoff = await import('/src/mobile/outfitLookHandoff.ts');
      const focus = await import('/src/mobile/outfitReturnFocus.ts');
      const attempts = await import('/src/mobile/outfitLookAttemptStore.ts');
      return {
        handoffs: Object.keys(handoff.peekAcceptedOutfitLookHandoffs()),
        focus: focus.peekOutfitReturnFocus(),
        attempts: Object.keys(attempts.peekOutfitLookAttempts()),
      };
    });
    expect(cleared).toEqual({ handoffs: [], focus: null, attempts: [] });

    await page.evaluate(async () => {
      const mod = await import('/src/store/authStore.ts');
      mod.useAuthStore.getState().setAuthenticated(true);
    });
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();
    await bar(page).getByRole('link', { name: 'Wardrobe', exact: true }).click();
    await expect(page).toHaveURL(/\/wardrobe$/);
    await page.getByRole('tab', { name: 'My Outfits', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Edit Weekend Casual', exact: true })).toBeVisible();
    await expect(page.getByTestId(`outfit-status-row-${OUTFIT_ID}`)).toHaveCount(0);
  });

  test('desktop Item Details Dialog Cancel still closes during a held save', async ({ page }) => {
    const state = await setupPhone(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/wardrobe');
    await expect(page.getByRole('heading', { level: 1, name: 'Wardrobe', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'View T-Shirt details', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Item Details', exact: true });
    await expect(dialog).toBeVisible();
    await dialog.getByLabel('Name', { exact: true }).fill('Desktop held rename');
    const gate = deferred();
    state.itemPatchWait = gate.promise;
    await dialog.getByRole('button', { name: 'Save Changes', exact: true }).click();
    await expect.poll(() => state.mutations.some(
      (entry) => entry.method === 'PATCH' && entry.path === `/wardrobe/items/${ITEM_ID}`,
    )).toBe(true);
    await expect(dialog.getByRole('button', { name: 'Saving...', exact: true })).toBeDisabled();
    const cancel = dialog.getByRole('button', { name: 'Cancel', exact: true });
    await expect(cancel).toBeEnabled();
    await cancel.click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page).toHaveURL(/\/wardrobe$/);
    gate.resolve();
    await expect.poll(() => state.items.find((item) => item.id === ITEM_ID)?.name).toBe('Desktop held rename');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page).toHaveURL(/\/wardrobe$/);
  });

  test('desktop Item Details Dialog Escape still closes during a held re-tag', async ({ page }) => {
    const state = await setupPhone(page);
    state.retagStatus = 'ready';
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/wardrobe');
    await expect(page.getByRole('heading', { level: 1, name: 'Wardrobe', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'View T-Shirt details', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Item Details', exact: true });
    await expect(dialog).toBeVisible();
    const gate = deferred();
    state.retagWait = gate.promise;
    await dialog.getByRole('button', { name: 'Re-tag', exact: true }).click();
    await expect.poll(() => state.mutations.some((entry) => entry.path.endsWith('/retag'))).toBe(true);
    await expect(dialog.getByRole('button', { name: 'Re-tagging...', exact: true })).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page).toHaveURL(/\/wardrobe$/);
    gate.resolve();
    await expect.poll(() => state.items.find((item) => item.id === ITEM_ID)?.taggingStatus).toBe('ready');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page).toHaveURL(/\/wardrobe$/);
  });

  test('desktop Item Details Dialog close control still closes during a held add-image upload', async ({ page }) => {
    const state = await setupPhone(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto('/wardrobe');
    await expect(page.getByRole('heading', { level: 1, name: 'Wardrobe', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'View T-Shirt details', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Item Details', exact: true });
    await expect(dialog).toBeVisible();
    const gate = deferred();
    state.itemImageUploadUrlWait = gate.promise;
    const fileInput = dialog.locator('input[type="file"][accept="image/jpeg,image/png,image/webp"]');
    await fileInput.setInputFiles([{ name: 'desktop-extra.png', mimeType: 'image/png', buffer: TINY_PNG }]);
    await expect(dialog.getByRole('button', { name: 'Add image', exact: true })).toBeDisabled();
    await expect.poll(() => state.mutations.some(
      (entry) => entry.path === `/wardrobe/items/${ITEM_ID}/upload-url`,
    )).toBe(true);
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page).toHaveURL(/\/wardrobe$/);
    gate.resolve();
    await expect.poll(() => state.mutations.some(
      (entry) => entry.path === `/wardrobe/items/${ITEM_ID}/upload`,
    )).toBe(true);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page).toHaveURL(/\/wardrobe$/);
  });
});
