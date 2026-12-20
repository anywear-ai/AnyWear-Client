import { test, expect, type Page } from '@playwright/test';
import { mockClientBoundaries, expectOnlyMockedCalls, CHAT_CAPABILITIES } from './mock-boundaries';
import { mockAmplifySession } from './auth-session';

const ITEM_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ITEM_ID_2 = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const OUTFIT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ROOM_ID = '11111111-1111-4111-8111-111111111111';
const ROOM_ID_2 = '22222222-2222-4222-8222-222222222222';
const ROOM_ID_3 = '33333333-3333-4333-8333-333333333333';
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
  mutations: Array<{ method: string; path: string; body: unknown }>;
  generationIds: string[];
  generationRefusal?: { status: number; body: unknown };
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
    state_version: 1,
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
      state.mutations.push({ method, path, body });
    }

    const json = (value: unknown, status = 200) => route.fulfill({
      status,
      contentType: 'application/json',
      body: JSON.stringify(value),
    });
    const empty = () => route.fulfill({ status: 204, body: '' });

    if (method === 'GET') {
      if (path === '/users/me') {
        return json({ id: 'test-user-id', email: 'test@anywear.local', dailyCredits: state.credits });
      }
      if (path === '/wardrobe') return json(state.items);
      if (path === '/wardrobe/categories') return json({ categories: [] });
      if (path === '/outfits') return json({ outfits: state.outfits });
      if (path === '/outfits/lookup') return json({ outfit: state.lookupOutfit });
      if (path === '/vto/base-photos') return json(state.basePhotos);
      if (path === '/vto/generations') {
        return json({ generations: state.generations, total: state.generations.length, page: 1, limit: 12, nextPage: null });
      }
      if (/^\/vto\/generations\/[^/]+\/stream$/.test(path)) {
        const id = path.split('/')[3]!;
        return route.fulfill({
          status: 200,
          contentType: 'text/event-stream',
          body: `event: status\ndata: ${JSON.stringify(statusBody(state, id))}\n\n`,
        });
      }
      if (/^\/vto\/generations\/[^/]+$/.test(path)) {
        return json(statusBody(state, path.split('/')[3]!));
      }
      if (path.startsWith('/wardrobe/items/')) {
        const item = state.items.find((candidate) => candidate.id === path.split('/')[3]);
        return item ? json(item) : json({ code: 'NOT_FOUND', message: 'Not found' }, 404);
      }
      if (/^\/outfits\/[^/]+$/.test(path)) {
        const saved = state.outfits.find((candidate) => (candidate as { id?: string }).id === path.split('/')[2])
          ?? (outfit.id === path.split('/')[2] ? outfit : null);
        return saved ? json(saved) : json({ code: 'NOT_FOUND', message: 'Not found' }, 404);
      }
      if (path === '/weather/current') return route.fulfill({ status: 200, contentType: 'application/json', body: 'null' });
      if (path === '/weather/top-cities') return json({ locations: [] });
      if (path === '/chat/capabilities') return json(CHAT_CAPABILITIES);
      if (path === '/fitting-rooms') {
        return json({
          fittingRooms: state.rooms.map((room) => ({
            id: room.id,
            userId: 'test-user-id',
            name: room.name,
            isDefault: room.id === ROOM_ID,
            itemCount: room.id === ROOM_ID ? state.stagedIds.length : 0,
            createdAt: '2026-05-01T00:00:00.000Z',
          })),
        });
      }
      if (/^\/fitting-rooms\/[^/]+$/.test(path)) {
        return json(fittingRoomDetail(state, path.split('/')[2]!));
      }
    }

    if (method === 'POST') {
      if (path === '/wardrobe/upload-url') {
        return json({ reservationId: 'reservation-1', upload: { url: 'https://upload.example/post', fields: { key: 'value' } } });
      }
      if (path === '/wardrobe/upload') {
        return json({ itemId: 'created-item', taggingStatus: 'ready' });
      }
      if (path === '/vto/generations') {
        if (state.generationRefusal) {
          return json(state.generationRefusal.body, state.generationRefusal.status);
        }
        const id = `${GENERATION_ID}-${state.generationIds.length + 1}`;
        state.generationIds.push(id);
        return json({ generation_id: id, outfit_id: OUTFIT_ID }, 202);
      }
      if (path === '/outfits') {
        return json({ ...outfit, id: OUTFIT_ID }, 201);
      }
      if (/^\/fitting-rooms\/[^/]+\/items$/.test(path)) {
        const ids = (body as { wearable_item_ids?: string[] } | null)?.wearable_item_ids ?? [];
        state.stagedIds = [...new Set([...state.stagedIds, ...ids])];
        return json(fittingRoomDetail(state, path.split('/')[2]!));
      }
      if (path === '/fitting-rooms') {
        const created = { id: ROOM_ID_3, name: (body as { name?: string } | null)?.name ?? 'Untitled Fitting Room' };
        if (!state.rooms.some((room) => room.id === ROOM_ID_3)) state.rooms.push(created);
        return json({ id: created.id, userId: 'test-user-id', name: created.name, isDefault: false, itemCount: 0, createdAt: '2026-06-01T00:00:00.000Z' }, 201);
      }
    }

    if (method === 'DELETE') {
      if (/^\/fitting-rooms\/[^/]+\/items\/[^/]+$/.test(path)) {
        const itemId = path.split('/')[5];
        state.stagedIds = state.stagedIds.filter((id) => id !== itemId);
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
    expect(await dashboard.locator('svg').getAttribute('fill')).toBe('currentColor');
    expect(await wardrobe.locator('svg').getAttribute('fill')).toBe('none');
    expect(await dashboard.evaluate((element) => getComputedStyle(element).color))
      .not.toBe(await wardrobe.evaluate((element) => getComputedStyle(element).color));

    // A different root pushes; it does not replace.
    const before = await page.evaluate(() => history.length);
    await wardrobe.click();
    await expect(page).toHaveURL(/\/wardrobe$/);
    await expect(page.getByTestId('top-row-back')).toHaveAccessibleName('Back');
    expect(await page.evaluate(() => history.length)).toBe(before + 1);
    await expect(wardrobe).toHaveAttribute('aria-current', 'page');

    // The cued root is a strict no-op: no route, history, slide or focus reset.
    const urlBefore = page.url();
    const historyBefore = await page.evaluate(() => history.length);
    await wardrobe.click();
    expect(page.url()).toBe(urlBefore);
    expect(await page.evaluate(() => history.length)).toBe(historyBefore);
    await expect(page.getByTestId('top-row-back')).toBeVisible();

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
  test('keeps 72×44 slot, 52px row, 16px gutters and 8px gaps stable when Back appears', async ({ page }) => {
    await setupPhone(page);
    await page.goto('/dashboard');
    await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();
    const header = page.getByTestId('shell-top-row');

    const measure = () => header.evaluate((element) => {
      const kids = Array.from(element.children) as HTMLElement[];
      const rect = (target: HTMLElement) => {
        const box = target.getBoundingClientRect();
        return { x: box.x, y: box.y, width: box.width, height: box.height, right: box.right, bottom: box.bottom };
      };
      return {
        header: rect(element),
        slot: rect(kids[0]!),
        title: rect(kids[1]!),
        ask: rect(kids[2]!),
        slotChildren: kids[0]!.children.length,
        back: element.querySelector('[data-testid="top-row-back"]') !== null,
      };
    });

    const cold = await measure();
    expect(Math.round(cold.header.height)).toBe(52);
    expect(Math.round(cold.slot.width)).toBe(72);
    expect(Math.round(cold.slot.height)).toBe(44);
    expect(Math.round(cold.title.x)).toBe(96);
    expect(Math.round(cold.ask.right)).toBe(374);
    expect(Math.round(cold.ask.height)).toBe(44);
    expect(Math.round(cold.title.x - cold.slot.right)).toBe(8);
    expect(Math.round(cold.ask.x - cold.title.right)).toBe(8);
    expect(cold.back).toBe(false);
    // The empty slot is absent from the accessibility tree and focus order.
    expect(await page.getByRole('button', { name: 'Back', exact: true }).count()).toBe(0);
    expect(await page.getByTestId('top-row-back-slot').getByRole('button').count()).toBe(0);
    expect(await page.getByTestId('top-row-back-slot').getAttribute('aria-hidden')).toBeNull();

    await bar(page).getByRole('link', { name: 'Wardrobe', exact: true }).click();
    await expect(page).toHaveURL(/\/wardrobe$/);
    const warm = await measure();
    expect(warm.back).toBe(true);
    expect(Math.round(warm.header.height)).toBe(52);
    expect(Math.round(warm.slot.width)).toBe(72);
    expect(Math.round(warm.slot.height)).toBe(44);
    expect(warm.title.x).toBe(cold.title.x);
    expect(warm.ask.x).toBe(cold.ask.x);
    expect(warm.ask.width).toBe(cold.ask.width);
    const back = page.getByTestId('top-row-back');
    await expect(back).toBeVisible();
    await expect(back).toHaveAccessibleName('Back');
    await expect(back).toHaveText('Back');
    const backBox = await back.boundingBox();
    expect(Math.round(backBox!.width)).toBe(72);
    expect(Math.round(backBox!.height)).toBe(44);
    expect(await back.locator('svg').getAttribute('aria-hidden')).toBe('true');
    await expect(back).not.toHaveAttribute('aria-current');
    await expect(back).not.toHaveAttribute('aria-pressed');
    await expect(back).not.toHaveAttribute('aria-selected');

    await back.click();
    await expect(page).toHaveURL(/\/dashboard$/);
    expect((await measure()).back).toBe(false);
  });

  test('pops chronologically to the actually displayed predecessor, even across roots and stylist', async ({ page }) => {
    await setupPhone(page);
    await page.goto('/dashboard');
    await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();
    const nav = bar(page);

    await nav.getByRole('link', { name: 'Wardrobe', exact: true }).click();
    await nav.getByRole('link', { name: 'Settings', exact: true }).click();
    await nav.getByRole('link', { name: 'Fitting Room', exact: true }).click();
    await expect(page).toHaveURL(/\/fitting-room$/);

    // Warm Fitting Room root Back returns to Settings, not to Dashboard.
    await page.getByTestId('top-row-back').click();
    await expect(page).toHaveURL(/\/settings$/);
    await page.getByTestId('top-row-back').click();
    await expect(page).toHaveURL(/\/wardrobe$/);
    await page.getByTestId('top-row-back').click();
    await expect(page).toHaveURL(/\/dashboard$/);
    expect(await page.getByTestId('top-row-back').count()).toBe(0);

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
    await expect(itemBack).toHaveText('Back');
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
    await expect(outfitBack).toHaveText('Back');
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
    await expect(settingsBack).toHaveText('Back');
    const settingsHistory = await page.evaluate(() => history.length);
    await installLog();
    await settingsBack.click();
    await expect(page).toHaveURL(/\/settings$/);
    expect(await page.evaluate(() => history.length)).toBe(settingsHistory);
    expect(await page.evaluate(() => Reflect.get(window, '__transitionLog'))).toEqual([]);
    await expect(page.getByTestId('top-row-back')).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => (document.activeElement as HTMLElement | null)?.textContent)).toBe('Settings');
  });

  test('fresh roots, cold /stylist and cold /wardrobe/add-photo have no Back; auth has no bar', async ({ page }) => {
    await setupPhone(page);
    for (const path of ['/dashboard', '/wardrobe', '/fitting-room', '/settings', '/stylist', '/wardrobe/add-photo']) {
      await page.goto(path);
      await expect(page.getByTestId('top-row-back-slot')).toBeVisible();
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
    await page.getByRole('link', { name: "Don't have an account? Sign up" }).click();
    await expect(page).toHaveURL(/\/register$/);
    await expect(page.getByRole('heading', { name: 'Create an account' })).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Mobile navigation' })).toHaveCount(0);
    await page.goBack();
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  });

  test('warm push and pop animate directionally; reduced motion makes them instant with same history', async ({ page }) => {
    await setupPhone(page);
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

    await bar(page).getByRole('link', { name: 'Wardrobe', exact: true }).click();
    await expect(page).toHaveURL(/\/wardrobe$/);
    await expect.poll(() => page.evaluate(() => Reflect.get(window, '__transitionLog'))).toContain('anywear-screen-forward');
    const animation = await page.getByTestId('route-region').evaluate((element) => ({
      name: getComputedStyle(element).animationName,
      duration: getComputedStyle(element).animationDuration,
    }));
    expect(animation.name).toBe('anywear-screen-forward');
    expect(animation.duration).not.toBe('0s');

    await page.getByTestId('top-row-back').click();
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect.poll(() => page.evaluate(() => Reflect.get(window, '__transitionLog'))).toContain('anywear-screen-back');

    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.goto('/dashboard');
    await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();
    await bar(page).getByRole('link', { name: 'Wardrobe', exact: true }).click();
    await expect(page).toHaveURL(/\/wardrobe$/);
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
    // Wardrobe itself was pushed from Dashboard, so its own chronological Back stays.
    await expect(page.getByTestId('top-row-back')).toHaveAccessibleName('Back');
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

test.describe('Active / Storage Box tabs fit at phone width', () => {
  for (const viewport of [{ width: 390, height: 844 }, { width: 360, height: 640 }]) {
    test(`keeps both labels inside equal controls with official tab semantics at ${viewport.width}`, async ({ page }) => {
      await setupPhone(page);
      await page.setViewportSize(viewport);
      await page.goto('/wardrobe');
      await expect(page.getByRole('heading', { name: 'Wardrobe', exact: true })).toBeVisible();

      const tablist = page.getByRole('tablist');
      await expect(tablist).toBeVisible();
      const active = page.getByRole('tab', { name: 'Active', exact: true });
      const storage = page.getByRole('tab', { name: 'Storage Box', exact: true });
      await expect(active).toHaveAttribute('aria-selected', 'true');
      await expect(storage).toHaveAttribute('aria-selected', 'false');
      await expect(page.getByRole('tabpanel')).toHaveCount(1);

      const measured = await tablist.evaluate((element) => {
        const tabs = Array.from(element.querySelectorAll('[role="tab"]')) as HTMLElement[];
        const box = (target: HTMLElement) => {
          const rect = target.getBoundingClientRect();
          return { x: rect.x, width: rect.width, height: rect.height, right: rect.right };
        };
        return {
          list: {
            width: element.getBoundingClientRect().width,
            scrollWidth: element.scrollWidth,
            clientWidth: element.clientWidth,
            overflowX: getComputedStyle(element).overflowX,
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
            fontWeight: getComputedStyle(tab).fontWeight,
            decoration: getComputedStyle(tab).textDecorationLine,
          })),
        };
      });
      expect(measured.list.overflowX).not.toBe('auto');
      expect(measured.list.scrollWidth).toBeLessThanOrEqual(measured.list.clientWidth + 1);
      expect(measured.tabs).toHaveLength(2);
      expect(Math.abs(measured.tabs[0]!.width - measured.tabs[1]!.width)).toBeLessThan(1);
      for (const tab of measured.tabs) {
        expect(tab.height).toBeGreaterThanOrEqual(44);
        expect(tab.width).toBeGreaterThanOrEqual(44);
        expect(tab.scrollWidth).toBeLessThanOrEqual(tab.clientWidth + 1);
        expect(tab.scrollHeight).toBeLessThanOrEqual(tab.clientHeight + 1);
        expect(tab.textOverflow).not.toBe('ellipsis');
        expect(tab.whiteSpace).not.toBe('nowrap');
      }
      expect(measured.tabs[0]!.fontWeight).not.toBe(measured.tabs[1]!.fontWeight);
      expect(measured.tabs[0]!.decoration).toContain('underline');
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);

      await storage.click();
      await expect(storage).toHaveAttribute('aria-selected', 'true');
      await expect(active).toHaveAttribute('aria-selected', 'false');
      await expect(page.getByRole('button', { name: 'Restore T-Shirt', exact: true })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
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
    await expect(next1).toBeDisabled();
    await expect(page.getByText('Stage at least one available piece to continue.')).toBeVisible();

    await page.getByRole('button', { name: 'Add T-Shirt to try on', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Remove T-Shirt from try on', exact: true })).toBeVisible();
    await expect(next1).toBeEnabled();
    await next1.click();

    await expect(page).toHaveURL(/\/fitting-room\/wizard\/2$/);
    await expect(page.getByText('Step 2 of 5')).toBeVisible();
    await expect(page.getByRole('heading', { level: 1, name: 'To try on' })).toBeVisible();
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

  test('History Reuse stages and ticks, then pushes Step 2 instead of generating', async ({ page }) => {
    const state = makeState({ generations: [structuredClone(historyRow)] });
    await setupPhone(page, state);
    await page.goto('/fitting-room');
    await expect(page.getByRole('heading', { level: 1, name: 'Fitting Room', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Reuse Outfit', exact: true }).click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard\/2$/);
    await expect(page.getByText('Step 2 of 5')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Selected T-Shirt', exact: true })).toBeVisible();
    expect(state.stagedIds).toContain(ITEM_ID);
    expect(state.mutations.some((entry) => entry.method === 'POST' && entry.path === `/fitting-rooms/${ROOM_ID}/items`)).toBe(true);
    expect(state.mutations.filter((entry) => entry.path === '/vto/generations')).toHaveLength(0);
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
    await expect(page).toHaveURL(new RegExp(`/wardrobe/outfits/${OUTFIT_ID}$`));
    await expect(page.getByTestId('outfit-look-status')).toContainText('Look started');
    await page.getByTestId('top-row-back').click();
    await expect(page).toHaveURL(/\/wardrobe$/);
    await expect(page.getByTestId('top-row-back')).toHaveCount(0);
  });
});
