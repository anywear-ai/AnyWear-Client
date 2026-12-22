import { test, expect, type Locator, type Page } from '@playwright/test';
import type { GetVtoGenerations200GenerationsItem } from '../src/api/model/getVtoGenerations200GenerationsItem';
import { mockClientBoundaries, mockFittingRoom, expectOnlyMockedCalls } from './mock-boundaries';
import { mockAmplifySession } from './auth-session';

const UNRATED_ID = '11111111-1111-4111-8111-111111111111';
const RATED_ID = '22222222-2222-4222-8222-222222222222';
const FAILED_ID = '33333333-3333-4333-8333-333333333333';
const ZERO_ID = '44444444-4444-4444-8444-444444444444';
const RESULT_URL = 'https://example.com/vto-result.png';
const FITTING_ROOM_ID = '99999999-9999-4999-8999-999999999999';

const STAR_NAMES = ['1 star', '2 stars', '3 stars', '4 stars', '5 stars'] as const;

const ITEMS = [
  { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'T-Shirt', category: 'Top', images: [] },
  { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', name: 'Jeans', category: 'Bottom', images: [] },
];

/**
 * The card root is two levels above the action overlay: overlay → media →
 * card (`div.relative`). The official controls carry no custom `.group` class.
 */
const CARD_ROOT = 'xpath=../..';

/**
 * Four history rows, in render order: the unrated `Complete` row carries both a
 * `url` and items, so `View Full` and `Delete` co-render; the second row is
 * saved with rating 4; the `Failed` row carries no image, so `Retry` renders and
 * `View Full` cannot; the last row is stored with rating 0. The list is the order
 * the mock returns, so index 0/1/2/3 are these rows.
 */
function historyRows(): GetVtoGenerations200GenerationsItem[] {
  return [
    {
      id: UNRATED_ID,
      createdAt: '2026-11-06T10:00:00.000Z',
      status: 'Complete',
      imageId: 'image-unrated',
      url: RESULT_URL,
      rating: null,
      promptUsed: null,
      advancedSettings: null,
      items: structuredClone(ITEMS),
    },
    {
      id: RATED_ID,
      createdAt: '2026-11-06T09:00:00.000Z',
      status: 'Complete',
      imageId: 'image-rated',
      url: RESULT_URL,
      rating: 4,
      promptUsed: null,
      advancedSettings: null,
      items: structuredClone(ITEMS),
    },
    {
      id: FAILED_ID,
      createdAt: '2026-11-06T08:00:00.000Z',
      status: 'Failed',
      imageId: null,
      url: null,
      rating: null,
      promptUsed: null,
      advancedSettings: null,
      items: structuredClone(ITEMS),
    },
    {
      id: ZERO_ID,
      createdAt: '2026-11-06T07:00:00.000Z',
      status: 'Complete',
      imageId: 'image-zero',
      url: RESULT_URL,
      rating: 0,
      promptUsed: null,
      advancedSettings: null,
      items: structuredClone(ITEMS),
    },
  ];
}

interface RatingRequest {
  method: string;
  path: string;
  body: unknown;
}

interface Deferred {
  promise: Promise<void>;
  release: () => void;
}

function createDeferred(): Deferred {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

interface FittingRoomState {
  generations: GetVtoGenerations200GenerationsItem[];
  ratingRequests: RatingRequest[];
  /** When set, the next PATCH answers only after this gate resolves. */
  patchGate: Deferred | null;
  /** When set, list reads wait on this gate before answering. */
  listGate: Deferred | null;
  /** Fail the next PATCH with this HTTP status, then clear it. */
  failNextPatch: number | null;
  /** Fail every history-list read after the flag is raised. */
  failListReads: boolean;
  listReadCount: number;
  listReadsCompleted: number;
  listFailureCount: number;
}

function createState(): FittingRoomState {
  return {
    generations: historyRows(),
    ratingRequests: [],
    patchGate: null,
    listGate: null,
    failNextPatch: null,
    failListReads: false,
    listReadCount: 0,
    listReadsCompleted: 0,
    listFailureCount: 0,
  };
}

/**
 * The `/fitting-room` surface, mocked after `mockClientBoundaries`.
 *
 * The rating route is registered first: the list route is registered after it
 * and therefore answers first, so it must fall back for the rating path instead
 * of swallowing it. The stateful rating route stores the value it received, and
 * the list route then returns it, which is what the card's refetch reads.
 *
 * `state.patchGate` / `state.listGate` hold a response unresolved so a scenario
 * can observe what the card shows before that response settles; `failNextPatch`
 * and `failListReads` inject a rejected write or refetch.
 */
async function setupFittingRoom(page: Page, state: FittingRoomState) {
  await mockClientBoundaries(page);
  // Issue 313 — the Fitting Room's two room reads.
  await mockFittingRoom(page, { id: FITTING_ROOM_ID });

  await page.route('http://localhost:3000/**', async (route, request) => {
    const path = new URL(request.url()).pathname;
    const ratedId = request.method() === 'PATCH'
      ? path.match(/^\/vto\/generations\/([^/]+)\/rating$/)?.[1]
      : undefined;
    if (!ratedId) return route.fallback();
    const body = request.postDataJSON() as { rating: number };
    state.ratingRequests.push({ method: request.method(), path, body });
    if (state.patchGate) {
      const gate = state.patchGate;
      state.patchGate = null;
      await gate.promise;
    }
    if (state.failNextPatch !== null) {
      const status = state.failNextPatch;
      state.failNextPatch = null;
      return route.fulfill({
        status,
        contentType: 'application/json',
        body: JSON.stringify({ message: 'rating write rejected' }),
      });
    }
    const row = state.generations.find((generation) => generation.id === ratedId);
    if (row) row.rating = body.rating;
    return route.fulfill({ status: 204 });
  });

  await page.route('http://localhost:3000/**', async (route, request) => {
    if (request.method() !== 'GET') return route.fallback();
    const path = new URL(request.url()).pathname;
    const json = async (body: unknown) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(body),
      });
    };
    if (path === '/users/me') {
      return json({
        id: 'test-user-id',
        email: 'test@anywear.local',
        dailyCredits: 10,
        locationProvider: null,
        locationTimezone: null,
      });
    }
    if (path === '/wardrobe' || path === '/outfits' || path === '/vto/base-photos') return json([]);
    if (path === '/wardrobe/categories') return json({ categories: ['Top', 'Bottom'] });
    if (path === '/vto/generations') {
      state.listReadCount += 1;
      if (state.listGate) await state.listGate.promise;
      if (state.failListReads) {
        state.listFailureCount += 1;
        return route.fulfill({
          status: 500,
          contentType: 'application/json',
          body: JSON.stringify({ message: 'history unavailable' }),
        });
      }
      await json({
        generations: state.generations,
        total: state.generations.length,
        page: 1,
        limit: 12,
        nextPage: null,
      });
      state.listReadsCompleted += 1;
      return undefined;
    }
    return route.fallback();
  });
}

/** The actions overlay of the card at `index`, in list order. */
function rowOverlay(page: Page, index: number): Locator {
  return page.getByTestId('vto-history-actions').nth(index);
}

/** The card root of the card at `index`, found from its overlay so it survives a rating update. */
function rowCard(page: Page, index: number): Locator {
  return rowOverlay(page, index).locator(CARD_ROOT);
}

/** The media wrapper of the card at `index`. */
function rowMedia(page: Page, index: number): Locator {
  return page.getByTestId('vto-history-media').nth(index);
}

/** The card root of the card at `index`, derived from its media wrapper. */
function cardAt(page: Page, index: number): Locator {
  return rowMedia(page, index).locator('xpath=..');
}

async function overlayOpacity(overlay: Locator): Promise<string> {
  return overlay.evaluate((element) => getComputedStyle(element).opacity);
}

async function filledStarCount(card: Locator): Promise<number> {
  return card.locator('svg.lucide-star.fill-primary').count();
}

async function outlineStarCount(card: Locator): Promise<number> {
  return card.locator('svg.lucide-star.text-muted-foreground').count();
}

interface HitResult {
  tag: string;
  overlay: boolean;
  radio: string | null;
  button: boolean;
  media: boolean;
}

/** What `document.elementFromPoint` resolves to at a viewport point. */
async function hitTest(page: Page, point: { x: number; y: number }): Promise<HitResult | null> {
  return page.evaluate(({ x, y }) => {
    const element = document.elementFromPoint(x, y);
    if (!element) return null;
    return {
      tag: element.tagName,
      overlay: element.closest('[data-testid="vto-history-actions"]') !== null,
      radio: element.closest('[role="radio"]')?.getAttribute('aria-label') ?? null,
      button: element.closest('button') !== null,
      media: element.closest('[data-testid="vto-history-media"]') !== null,
    };
  }, point);
}

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

async function starBoxes(card: Locator): Promise<Box[]> {
  return card.locator('svg.lucide-star').evaluateAll((stars) =>
    stars.map((star) => {
      const rect = star.getBoundingClientRect();
      return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    }),
  );
}

async function radioBoxes(card: Locator): Promise<Box[]> {
  return card.locator('[role="radio"]').evaluateAll((radios) =>
    radios.map((radio) => {
      const rect = radio.getBoundingClientRect();
      return { x: rect.x, y: rect.y, width: rect.width, height: rect.height };
    }),
  );
}

async function expectStarsOnOneRow(card: Locator) {
  const stars = await starBoxes(card);
  expect(stars).toHaveLength(5);
  for (const box of stars) {
    expect(box.width, 'star icon has width').toBeGreaterThan(0);
    expect(box.height, 'star icon has height').toBeGreaterThan(0);
  }
  const starCentresY = stars.map((box) => box.y + box.height / 2);
  expect(Math.max(...starCentresY) - Math.min(...starCentresY), 'the five stars share one row')
    .toBeLessThanOrEqual(1);
  for (let index = 1; index < stars.length; index += 1) {
    expect(stars[index].x, 'stars are laid out left to right').toBeGreaterThan(stars[index - 1].x);
  }
  const radios = await radioBoxes(card);
  expect(radios).toHaveLength(5);
  const radioCentresY = radios.map((box) => box.y + box.height / 2);
  expect(Math.max(...radioCentresY) - Math.min(...radioCentresY), 'the five radios share one row')
    .toBeLessThanOrEqual(1);
}

/** Every star icon's centre hit-tests to that star's own radio control. */
async function expectEachStarHitsItsOwnRadio(page: Page, card: Locator) {
  const centres = await card.locator('svg.lucide-star').evaluateAll((stars) =>
    stars.map((star) => {
      const rect = star.getBoundingClientRect();
      return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
    }),
  );
  expect(centres).toHaveLength(5);
  for (let index = 0; index < centres.length; index += 1) {
    const hit = await hitTest(page, centres[index]);
    expect(hit, `hit test at star ${index + 1} returned no element`).not.toBeNull();
    expect(hit!.radio, `star ${index + 1} centre resolves to its own radio`).toBe(STAR_NAMES[index]);
    expect(hit!.overlay, 'the actions overlay does not cover the star').toBe(false);
  }
}

interface RadioChrome {
  label: string | null;
  checked: string | null;
  tabIndex: string | null;
  borderWidths: string[];
  borderRadius: string;
  backgroundColor: string;
  boxShadow: string;
  outlineStyle: string;
  indicatorCount: number;
  indicatorDisplays: string[];
  starWrapperBoxShadow: string | null;
  starFill: string | null;
  starWrapperPointerEvents: string | null;
}

async function readRadioChrome(card: Locator): Promise<RadioChrome[]> {
  return card.evaluate((root) =>
    Array.from(root.querySelectorAll('[role="radio"]')).map((radio) => {
      const style = getComputedStyle(radio);
      const star = radio.querySelector('svg.lucide-star');
      const wrapper = star?.parentElement ?? null;
      const indicators = Array.from(radio.querySelectorAll('[data-slot="radio-group-indicator"]'));
      return {
        label: radio.getAttribute('aria-label'),
        checked: radio.getAttribute('aria-checked'),
        tabIndex: radio.getAttribute('tabindex'),
        borderWidths: [style.borderTopWidth, style.borderRightWidth, style.borderBottomWidth, style.borderLeftWidth],
        borderRadius: [
          style.borderTopLeftRadius,
          style.borderTopRightRadius,
          style.borderBottomRightRadius,
          style.borderBottomLeftRadius,
        ].join(' '),
        backgroundColor: style.backgroundColor,
        boxShadow: style.boxShadow,
        outlineStyle: style.outlineStyle,
        indicatorCount: indicators.length,
        indicatorDisplays: indicators.map((indicator) => getComputedStyle(indicator).display),
        starWrapperBoxShadow: wrapper ? getComputedStyle(wrapper).boxShadow : null,
        starFill: star ? getComputedStyle(star).fill : null,
        starWrapperPointerEvents: wrapper ? getComputedStyle(wrapper).pointerEvents : null,
      };
    }),
  );
}

/** True when the computed shadow has any non-zero length; zero-length rings are invisible. */
function shadowHasNonZeroLength(shadow: string | null): boolean {
  if (!shadow || shadow === 'none') return false;
  return (shadow.match(/-?\d+(?:\.\d+)?px/g) ?? []).some((length) => Number.parseFloat(length) !== 0);
}

function expectCircleFreeChrome(radios: RadioChrome[]) {
  for (const radio of radios) {
    expect(radio.borderWidths, `${radio.label} has no root border`).toEqual(['0px', '0px', '0px', '0px']);
    expect(radio.borderRadius, `${radio.label} is not a rounded radio`).toBe('0px 0px 0px 0px');
    expect(radio.backgroundColor, `${radio.label} has no root fill`).toBe('rgba(0, 0, 0, 0)');
    expect(shadowHasNonZeroLength(radio.boxShadow), `${radio.label} has no visible root ring: ${radio.boxShadow}`)
      .toBe(false);
    expect(radio.outlineStyle, `${radio.label} has no outline`).toBe('none');
    for (const display of radio.indicatorDisplays) {
      expect(display, `${radio.label} dot indicator is not painted`).toBe('none');
    }
  }
}

test.describe('VTO history rating overlay (mocked Client integration)', () => {
  test.beforeEach(async ({ page }) => {
    await mockAmplifySession(page);
  });
  test.afterEach(({ page }) => expectOnlyMockedCalls(page));

  test('the actions are hidden at rest, revealed by image hover or keyboard focus, and kept open through delete confirmation', async ({ page }) => {
    const state = createState();
    await setupFittingRoom(page, state);
    await page.goto('/fitting-room');

    const card = rowCard(page, 0);
    const media = rowMedia(page, 0);
    const overlay = rowOverlay(page, 0);
    await expect(media.locator('img')).toBeVisible();
    await card.evaluate((element) => element.scrollIntoView({ block: 'center' }));

    // At rest: pointer away, focus outside. The overlay is transparent and
    // pointer-transparent; a hit at the image centre is the image itself.
    await page.mouse.move(1, 1);
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur();
    });
    await expect.poll(() => overlayOpacity(overlay)).toBe('0');
    const mediaBox = await media.boundingBox();
    expect(mediaBox, 'the media wrapper has a layout box').not.toBeNull();
    const restingHit = await hitTest(page, {
      x: mediaBox!.x + mediaBox!.width / 2,
      y: mediaBox!.y + mediaBox!.height / 2,
    });
    expect(restingHit, 'elementFromPoint returned no element at the image centre').not.toBeNull();
    expect(restingHit!.tag).toBe('IMG');
    expect(restingHit!.media).toBe(true);
    expect(restingHit!.overlay).toBe(false);
    expect(restingHit!.button).toBe(false);
    expect(restingHit!.radio).toBeNull();

    // Hovering the image reveals this card's overlay, and it receives pointer input.
    await media.hover();
    await expect.poll(() => overlayOpacity(overlay)).toBe('1');
    await expect.poll(() => overlayOpacity(rowOverlay(page, 1))).toBe('0');
    await expectEachStarHitsItsOwnRadio(page, card);

    // Leaving the image with focus outside hides the actions again.
    await page.mouse.move(1, 1);
    await expect.poll(() => overlayOpacity(overlay)).toBe('0');

    // Every available action stays in the DOM, focusable and unblocked while
    // hidden; focusing it with the pointer away reveals its card's overlay.
    const actionChecks: [number, string[]][] = [
      [0, ['View Full', 'Delete']],
      [2, ['Retry', 'Delete']],
    ];
    for (const [index, names] of actionChecks) {
      for (const name of names) {
        const control = rowCard(page, index).getByRole('button', { name, exact: true });
        await page.mouse.move(1, 1);
        await page.evaluate(() => {
          (document.activeElement as HTMLElement | null)?.blur();
        });
        await expect.poll(() => overlayOpacity(rowOverlay(page, index))).toBe('0');
        const controlState = await control.evaluate((element) => ({
          hidden: element.hasAttribute('hidden'),
          ariaHidden: element.getAttribute('aria-hidden'),
          disabled: (element as HTMLButtonElement).disabled,
          tabIndex: (element as HTMLElement).tabIndex,
          display: getComputedStyle(element).display,
          visibility: getComputedStyle(element).visibility,
        }));
        expect(controlState.hidden, `${name} has no hidden attribute`).toBe(false);
        expect(controlState.ariaHidden, `${name} is not aria-hidden`).toBeNull();
        expect(controlState.disabled, `${name} is not disabled`).toBe(false);
        expect(controlState.tabIndex, `${name} stays in the tab order`).toBeGreaterThanOrEqual(0);
        expect(controlState.display, `${name} is not display:none`).not.toBe('none');
        expect(controlState.visibility, `${name} is not visibility:hidden`).not.toBe('hidden');
        await control.focus();
        await expect(control).toBeFocused();
        await expect.poll(() => overlayOpacity(rowOverlay(page, index))).toBe('1');
      }
    }

    // Opening Delete forces the overlay visible even with the pointer away and
    // focus blurred; Cancel restores focus to that card's Delete control.
    const deleteButton = card.getByRole('button', { name: 'Delete', exact: true });
    await deleteButton.focus();
    await deleteButton.click();
    await expect(card.getByText('Delete this try-on?', { exact: true })).toBeVisible();
    await page.mouse.move(1, 1);
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur();
    });
    await expect.poll(() => overlayOpacity(overlay)).toBe('1');
    await expect(overlay.getByRole('button', { name: 'Cancel', exact: true })).toBeVisible();
    await card.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(deleteButton).toBeFocused();
    await page.mouse.move(1, 1);
    await expect.poll(() => overlayOpacity(overlay)).toBe('1');
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur();
    });
    await expect.poll(() => overlayOpacity(overlay)).toBe('0');
  });

  test('an unrated Complete card renders five empty lucide stars in one row, each hit-testing to its own circle-free radio with star focus', async ({ page }) => {
    const state = createState();
    await setupFittingRoom(page, state);
    await page.goto('/fitting-room');

    const card = rowCard(page, 0);
    await card.evaluate((element) => element.scrollIntoView({ block: 'center' }));
    await page.mouse.move(1, 1);

    await expect(card.getByRole('radiogroup', { name: 'Rate this result' })).toHaveAttribute('data-slot', 'radio-group');
    await expect(card.getByRole('radio')).toHaveCount(5);
    for (const name of STAR_NAMES) {
      await expect(card.getByRole('radio', { name, exact: true }), `radio ${name}`).toBeVisible();
    }
    await expect(card.locator('svg.lucide-star')).toHaveCount(5);
    expect(await filledStarCount(card), 'unrated stars are outlines').toBe(0);
    expect(await outlineStarCount(card), 'five outline stars').toBe(5);

    const resting = await readRadioChrome(card);
    expect(resting).toHaveLength(5);
    expect(resting.map((radio) => radio.label)).toEqual([...STAR_NAMES]);
    expect(resting.every((radio) => radio.checked === 'false'), 'no star is checked yet').toBe(true);
    expect(resting.every((radio) => radio.starFill === 'none'), 'outline stars are not filled').toBe(true);
    expectCircleFreeChrome(resting);
    await expectStarsOnOneRow(card);
    await expectEachStarHitsItsOwnRadio(page, card);

    // Keyboard focus lands on the official radio, shows its indication on the
    // star wrapper, and adds no circular chrome to the radio root.
    await page.keyboard.press('Tab');
    const focusedRadio = card.getByRole('radio', { name: '3 stars', exact: true });
    await focusedRadio.focus();
    await expect(focusedRadio).toBeFocused();
    await expect.poll(() => focusedRadio.evaluate((element) => element.matches(':focus-visible'))).toBe(true);
    const focused = (await readRadioChrome(card)).find((radio) => radio.label === '3 stars');
    expect(focused, 'the focused radio is present').toBeDefined();
    expectCircleFreeChrome([focused!]);
    expect(shadowHasNonZeroLength(focused!.starWrapperBoxShadow), `star focus ring: ${focused!.starWrapperBoxShadow}`)
      .toBe(true);
    expect(focused!.starWrapperPointerEvents, 'the star wrapper lets the radio below receive the hit').toBe('none');
  });

  test('a saved-4 Complete card shows four filled stars, one outline and an interactive checked circle-free radio', async ({ page }) => {
    const state = createState();
    await setupFittingRoom(page, state);
    await page.goto('/fitting-room');

    const card = rowCard(page, 1);
    await card.evaluate((element) => element.scrollIntoView({ block: 'center' }));
    await page.mouse.move(1, 1);

    await expect(card.getByRole('radiogroup', { name: 'Rate this result' })).toBeVisible();
    await expect(card.getByRole('radio')).toHaveCount(5);
    for (const name of STAR_NAMES) {
      await expect(card.getByRole('radio', { name, exact: true }), `radio ${name}`).toBeVisible();
    }
    await expect(card.getByRole('radio', { name: '4 stars', exact: true })).toHaveAttribute('aria-checked', 'true');
    for (const name of ['1 star', '2 stars', '3 stars', '5 stars'] as const) {
      await expect(card.getByRole('radio', { name, exact: true })).toHaveAttribute('aria-checked', 'false');
    }
    await expect(card.getByText('Your rating: 4/5', { exact: true })).toBeVisible();
    await expect(card.locator('svg.lucide-star')).toHaveCount(5);
    expect(await filledStarCount(card), 'four filled stars').toBe(4);
    expect(await outlineStarCount(card), 'one outline star').toBe(1);

    const saved = await readRadioChrome(card);
    expect(saved).toHaveLength(5);
    expect(saved.filter((radio) => radio.starFill !== 'none' && radio.starFill !== 'rgba(0, 0, 0, 0)'))
      .toHaveLength(4);
    expect(saved.filter((radio) => radio.starFill === 'none')).toHaveLength(1);
    const checked = saved.find((radio) => radio.checked === 'true');
    expect(checked?.label).toBe('4 stars');
    expect(checked?.indicatorCount, 'the official checked indicator is mounted').toBe(1);
    expectCircleFreeChrome(saved);
    await expectStarsOnOneRow(card);
    await expectEachStarHitsItsOwnRadio(page, card);
  });

  test('a stored-rating-0 Complete card keeps five empty outlines and can replace 0 with a star', async ({ page }) => {
    const state = createState();
    await setupFittingRoom(page, state);
    await page.goto('/fitting-room');

    const card = rowCard(page, 3);
    await card.evaluate((element) => element.scrollIntoView({ block: 'center' }));
    await page.mouse.move(1, 1);

    await expect(card.getByText('Your rating: 0/5', { exact: true })).toBeVisible();
    await expect(card.getByText('Your rating: 0 out of 5', { exact: true })).toBeAttached();
    await expect(card.getByRole('radio')).toHaveCount(5);
    for (const name of STAR_NAMES) {
      await expect(card.getByRole('radio', { name, exact: true })).toHaveAttribute('aria-checked', 'false');
    }
    await expect(card.locator('svg.lucide-star')).toHaveCount(5);
    expect(await filledStarCount(card)).toBe(0);
    expect(await outlineStarCount(card)).toBe(5);
    expectCircleFreeChrome(await readRadioChrome(card));
    await expectStarsOnOneRow(card);

    await card.getByRole('radio', { name: '3 stars', exact: true }).click();
    await expect.poll(() => state.ratingRequests).toEqual([
      { method: 'PATCH', path: `/vto/generations/${ZERO_ID}/rating`, body: { rating: 3 } },
    ]);
    await expect(card.getByRole('radio', { name: '3 stars', exact: true })).toHaveAttribute('aria-checked', 'true');
    await expect(card.getByText('Your rating: 3/5', { exact: true })).toBeVisible();
    expect(await filledStarCount(card)).toBe(3);
  });

  test('an unforced click on the fourth star sends the rating and the card keeps the acknowledged value while the list refetch is held', async ({ page }) => {
    const state = createState();
    await setupFittingRoom(page, state);
    await page.goto('/fitting-room');

    const card = rowCard(page, 0);
    const star = card.getByRole('radio', { name: '4 stars', exact: true });
    await expect(star).toBeVisible();
    await card.evaluate((element) => element.scrollIntoView({ block: 'center' }));

    const listGate = createDeferred();
    state.listGate = listGate;
    const listReadsBefore = state.listReadCount;
    const listCompletedBefore = state.listReadsCompleted;

    await star.click();
    await expect(star).toBeFocused();
    await expect.poll(() => state.ratingRequests).toEqual([
      { method: 'PATCH', path: `/vto/generations/${UNRATED_ID}/rating`, body: { rating: 4 } },
    ]);
    await expect.poll(() => state.listReadCount).toBeGreaterThan(listReadsBefore);

    // The PATCH settled 200; the invalidated history-list read is still held,
    // yet the card already shows the acknowledged rating, not the echo.
    await expect(card.getByText('Your rating: 4/5', { exact: true })).toBeVisible();
    await expect(card.getByRole('radio', { name: '4 stars', exact: true })).toHaveAttribute('aria-checked', 'true');
    await expect(card.getByText('4 of 5 selected', { exact: true })).toHaveCount(0);
    expect(await filledStarCount(card)).toBe(4);
    expect(await outlineStarCount(card)).toBe(1);
    expect(state.listReadsCompleted).toBe(listCompletedBefore);

    state.listGate = null;
    listGate.release();
    await expect.poll(() => state.listReadsCompleted).toBeGreaterThan(listCompletedBefore);
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
    await expect(card.getByText('Your rating: 4/5', { exact: true })).toBeVisible();
    await expect(card.getByRole('radio', { name: '4 stars', exact: true })).toHaveAttribute('aria-checked', 'true');
    await expect(card.getByRole('radio')).toHaveCount(5);
    expect(await filledStarCount(card)).toBe(4);
  });

  test('choosing 2 stars on the saved-4 card shows the acknowledged 2 before the held history-list read resolves', async ({ page }) => {
    const state = createState();
    await setupFittingRoom(page, state);
    await page.goto('/fitting-room');

    const card = rowCard(page, 1);
    const twoStars = card.getByRole('radio', { name: '2 stars', exact: true });
    await expect(card.getByRole('radio', { name: '4 stars', exact: true })).toHaveAttribute('aria-checked', 'true');
    await card.evaluate((element) => element.scrollIntoView({ block: 'center' }));

    const patchGate = createDeferred();
    const listGate = createDeferred();
    state.patchGate = patchGate;
    state.listGate = listGate;
    const listReadsBefore = state.listReadCount;
    const listCompletedBefore = state.listReadsCompleted;

    await twoStars.click();
    await expect.poll(() => state.ratingRequests).toEqual([
      { method: 'PATCH', path: `/vto/generations/${RATED_ID}/rating`, body: { rating: 2 } },
    ]);

    // While the PATCH is unsettled the widget shows the pending echo, not a stored value.
    await expect(card.getByText('2 of 5 selected', { exact: true })).toBeVisible();
    await expect(twoStars).toHaveAttribute('aria-checked', 'true');
    expect(await filledStarCount(card)).toBe(2);

    patchGate.release();
    await expect.poll(() => state.listReadCount).toBeGreaterThan(listReadsBefore);
    expect(state.listReadsCompleted).toBe(listCompletedBefore);

    // The PATCH resolved 200 and the invalidated history-list read is still held:
    // the card already shows the acknowledged value from the cache write.
    await expect(card.getByText('2 of 5 selected', { exact: true })).toHaveCount(0);
    await expect(card.getByText('Your rating: 2/5', { exact: true })).toBeVisible();
    await expect(card.getByRole('radio', { name: '2 stars', exact: true })).toHaveAttribute('aria-checked', 'true');
    await expect(card.getByRole('radio', { name: '4 stars', exact: true })).toHaveAttribute('aria-checked', 'false');
    expect(await filledStarCount(card)).toBe(2);
    expect(await outlineStarCount(card)).toBe(3);

    state.listGate = null;
    listGate.release();
    await expect.poll(() => state.listReadsCompleted).toBeGreaterThan(listCompletedBefore);
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
    await expect(card.getByText('Your rating: 2/5', { exact: true })).toBeVisible();
    await expect(card.getByRole('radio', { name: '2 stars', exact: true })).toHaveAttribute('aria-checked', 'true');
    await expect(card.getByText('2 of 5 selected', { exact: true })).toHaveCount(0);
    expect(await filledStarCount(card)).toBe(2);
  });

  test('a saved-rating acknowledgement stays on the card when the invalidated history-list read fails', async ({ page }) => {
    const state = createState();
    await setupFittingRoom(page, state);
    await page.goto('/fitting-room');

    const card = rowCard(page, 1);
    await expect(card.getByRole('radio', { name: '4 stars', exact: true })).toHaveAttribute('aria-checked', 'true');
    await card.evaluate((element) => element.scrollIntoView({ block: 'center' }));
    state.failListReads = true;

    await card.getByRole('radio', { name: '2 stars', exact: true }).click();
    await expect.poll(() => state.ratingRequests).toEqual([
      { method: 'PATCH', path: `/vto/generations/${RATED_ID}/rating`, body: { rating: 2 } },
    ]);
    await expect.poll(() => state.listFailureCount).toBeGreaterThan(0);
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));

    await expect(card.getByText('Your rating: 2/5', { exact: true })).toBeVisible();
    await expect(card.getByRole('radio', { name: '2 stars', exact: true })).toHaveAttribute('aria-checked', 'true');
    await expect(card.getByText('2 of 5 selected', { exact: true })).toHaveCount(0);
    expect(await filledStarCount(card)).toBe(2);
    expect(await outlineStarCount(card)).toBe(3);
    await expect(card.getByRole('alert')).toHaveCount(0);
  });

  test('a failed saved-rating PATCH keeps the stored 4 stars, shows the existing alert, and still allows another star', async ({ page }) => {
    const state = createState();
    await setupFittingRoom(page, state);
    await page.goto('/fitting-room');

    const card = rowCard(page, 1);
    await expect(card.getByRole('radio', { name: '4 stars', exact: true })).toHaveAttribute('aria-checked', 'true');
    await card.evaluate((element) => element.scrollIntoView({ block: 'center' }));
    const listReadsBefore = state.listReadCount;

    state.failNextPatch = 500;
    await card.getByRole('radio', { name: '2 stars', exact: true }).click();
    await expect.poll(() => state.ratingRequests.length).toBe(1);
    await expect(card.getByRole('alert')).toContainText("Couldn't save your rating. Choose a star to try again.");
    await expect(card.getByRole('radio', { name: '4 stars', exact: true })).toHaveAttribute('aria-checked', 'true');
    await expect(card.getByRole('radio', { name: '2 stars', exact: true })).toHaveAttribute('aria-checked', 'false');
    await expect(card.getByText('2 of 5 selected', { exact: true })).toHaveCount(0);
    await expect(card.getByText('Your rating: 4/5', { exact: true })).toBeVisible();
    expect(await filledStarCount(card)).toBe(4);
    expect(state.listReadCount, 'a failed write invalidates nothing').toBe(listReadsBefore);
    await expect(rowMedia(page, 1).locator('[role="alert"]')).toHaveCount(0);

    state.failNextPatch = 404;
    await card.getByRole('radio', { name: '1 star', exact: true }).click();
    await expect.poll(() => state.ratingRequests.length).toBe(2);
    await expect(card.getByRole('alert')).toContainText('This try-on no longer exists, so your rating was not saved.');
    await expect(card.getByRole('radio', { name: '4 stars', exact: true })).toHaveAttribute('aria-checked', 'true');
    expect(await filledStarCount(card)).toBe(4);

    // Another star can be chosen after the failure; its success replaces the
    // stored rating and clears the alert.
    await card.getByRole('radio', { name: '5 stars', exact: true }).click();
    await expect.poll(() => state.ratingRequests.length).toBe(3);
    expect(state.ratingRequests[2]).toEqual({
      method: 'PATCH',
      path: `/vto/generations/${RATED_ID}/rating`,
      body: { rating: 5 },
    });
    await expect(card.getByRole('alert')).toHaveCount(0);
    await expect(card.getByRole('radio', { name: '5 stars', exact: true })).toHaveAttribute('aria-checked', 'true');
    await expect(card.getByText('Your rating: 5/5', { exact: true })).toBeVisible();
    expect(await filledStarCount(card)).toBe(5);
  });

  test('the official RadioGroup arrow keys select a star and send the rating request', async ({ page }) => {
    const state = createState();
    await setupFittingRoom(page, state);
    await page.goto('/fitting-room');

    const star = rowCard(page, 0).getByRole('radio', { name: '4 stars', exact: true });
    await expect(star).toBeVisible();
    await star.focus();
    await page.keyboard.press('ArrowRight');
    await expect(rowCard(page, 0).getByRole('radio', { name: '5 stars', exact: true }))
      .toHaveAttribute('aria-checked', 'true');
    await expect.poll(() => state.ratingRequests).toEqual([
      { method: 'PATCH', path: `/vto/generations/${UNRATED_ID}/rating`, body: { rating: 5 } },
    ]);
  });

  for (const width of [390, 1440]) {
    test.describe(`action geometry at ${width} px`, () => {
      if (width < 768) test.use({ hasTouch: true });
      test(`the action set stays bounded at ${width} px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      const state = createState();
      await setupFittingRoom(page, state);
      await page.goto('/fitting-room');

      if (width < 768) {
        // #521: phone History shows no action buttons at rest. The whole media
        // region is one native button that opens the Try-on details Dialog.
        await expect(page.getByTestId('vto-history-actions')).toHaveCount(0);
        await expect(page.getByRole('button', { name: 'Reuse Outfit', exact: true })).toHaveCount(0);
        for (const index of [0, 1, 2]) {
          const card = cardAt(page, index);
          const media = rowMedia(page, index);
          await expect(media).toBeVisible();
          expect(await media.evaluate((element) => element.tagName)).toBe('BUTTON');
          await expect(media).toHaveAttribute('aria-haspopup', 'dialog');
          await expect(media).toHaveAttribute('aria-label', /Open try-on details/);
          const box = await media.boundingBox();
          expect(box, `row ${index} media trigger box`).not.toBeNull();
          expect(box!.width, `row ${index} media trigger width`).toBeGreaterThanOrEqual(44);
          expect(box!.height, `row ${index} media trigger height`).toBeGreaterThanOrEqual(44);
          for (const name of ['View Full', 'Delete', 'Retry', 'Reuse Outfit']) {
            await expect(card.getByRole('button', { name, exact: true })).toHaveCount(0);
          }
          await expect(media.locator('[role="radio"]')).toHaveCount(0);
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

        await rowMedia(page, 0).click();
        const dialog = page.getByRole('dialog', { name: 'Try-on details', exact: true });
        await expect(dialog).toBeVisible();
        await expect(page.getByRole('dialog')).toHaveCount(1);
        await page.keyboard.press('Escape');
        await expect(dialog).not.toBeVisible();
      } else {
        const expectedActions = [
          ['View Full', 'Delete'],
          ['View Full', 'Delete'],
          ['Retry', 'Delete'],
        ];

        for (const index of [0, 1, 2]) {
          const overlay = rowOverlay(page, index);
          const media = rowMedia(page, index);
          await expect(overlay).toBeAttached();
          await expect(media).toBeAttached();

          const labels = (await overlay.locator('button').allTextContents()).map((label) => label.trim());
          expect(labels, `row ${index} actions`).toEqual(expectedActions[index]);
          expect(labels.length, `row ${index} never holds four actions`).toBeLessThan(4);
          await expect(overlay.getByRole('button', { name: 'Reuse Outfit', exact: true })).toHaveCount(0);

          const overlayBox = await overlay.boundingBox();
          const mediaBox = await media.boundingBox();
          expect(overlayBox, `row ${index} overlay has no layout box`).not.toBeNull();
          expect(mediaBox, `row ${index} media has no layout box`).not.toBeNull();
          for (const edge of ['x', 'y', 'width', 'height'] as const) {
            expect(overlayBox![edge], `row ${index} overlay ${edge} matches the media ${edge}`)
              .toBeCloseTo(mediaBox![edge], 2);
          }
          const lowest = await overlay.locator('button').last().boundingBox();
          expect(lowest, `row ${index} lowest action has no layout box`).not.toBeNull();
          expect(lowest!.y + lowest!.height, `row ${index} lowest action sits above the media box's bottom`)
            .toBeLessThan(mediaBox!.y + mediaBox!.height);
        }

        // The failed row renders no star, so its geometry is not an artefact of the
        // complete rows' rating control.
        await expect(rowMedia(page, 2).locator('[role="radio"]')).toHaveCount(0);
      }
      });
    });
  }

  test.describe('coarse-pointer star geometry at 320 px', () => {
    test.use({ hasTouch: true });
    test('the five star controls fit inside the card at 320 px', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 900 });
    const state = createState();
    await setupFittingRoom(page, state);
    await page.goto('/fitting-room');

    const card = cardAt(page, 0);
    const fifthStar = card.getByRole('radio', { name: '5 stars', exact: true });
    await expect(fifthStar).toBeVisible();
    await card.evaluate((element) => element.scrollIntoView({ block: 'center' }));

    const cardBox = await card.boundingBox();
    expect(cardBox, 'the card has no layout box').not.toBeNull();
    const boxes = await radioBoxes(card);
    expect(boxes).toHaveLength(5);
    for (const [index, box] of boxes.entries()) {
      expect(box.width, `star control ${index + 1} has a real 44 px width`).toBeGreaterThanOrEqual(44);
      expect(box.height, `star control ${index + 1} has a real 44 px height`).toBeGreaterThanOrEqual(44);
      expect(box.x, `star control ${index + 1} starts inside the card`).toBeGreaterThanOrEqual(cardBox!.x - 0.5);
      expect(box.x + box.width, `star control ${index + 1} ends inside the card`)
        .toBeLessThanOrEqual(cardBox!.x + cardBox!.width + 0.5);
      expect(box.y, `star control ${index + 1} starts inside the card vertically`)
        .toBeGreaterThanOrEqual(cardBox!.y - 0.5);
      expect(box.y + box.height, `star control ${index + 1} ends inside the card vertically`)
        .toBeLessThanOrEqual(cardBox!.y + cardBox!.height + 0.5);
    }
    for (let index = 1; index < boxes.length; index += 1) {
      expect(boxes[index].x, 'the five controls sit side by side at 320 px')
        .toBeGreaterThan(boxes[index - 1].x);
    }
    });
  });
});
