import { test, expect, type Locator, type Page } from '@playwright/test';
import { mockAmplifySession } from './auth-session';
import { expectOnlyMockedCalls, mockClientBoundaries } from './mock-boundaries';

/**
 * Issue 510 — bounded name presentation and the Edit Outfit Look section.
 *
 * Client-owned browser geometry: every Service and cloud boundary is mocked.
 * The mandatory gate is 360×480 CSS px at deviceScaleFactor 1; supporting cases
 * run at 390×844, 768×600 and 1280×800.
 */

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

/** Unbroken legacy-capable names: ASCII, CJK, astral emoji, ZWJ/combining, >200 units. */
const LONG_NAMES = [
  { key: 'ascii', name: 'A'.repeat(180) },
  { key: 'cjk', name: '服'.repeat(200) },
  { key: 'emoji', name: '👗'.repeat(100) },
  { key: 'zwj', name: '👩‍👩‍👧‍👦'.repeat(12) + 'e\u0301'.repeat(20) },
  { key: 'legacy', name: `Legacy-${'x'.repeat(260)}` },
];

const ROOM_ID = '11111111-1111-4111-8111-111111111111';

function wardrobeItem(id: string, name: string, options: { archived?: boolean; taggingStatus?: string } = {}) {
  return {
    id,
    ownerId: 'test-user-id',
    name,
    category: 'Top',
    images: [{
      imageId: `image-${id}`,
      url: `https://example.com/item-${id}.png`,
      urls: { original: `https://example.com/item-${id}.png` },
      view: null,
      isPrimary: true,
    }],
    taggingStatus: options.taggingStatus ?? 'ready',
    weatherTags: [],
    styleAttributes: {},
    isPublic: false,
    imageEmbedding: null,
    taggingStateVersion: 1,
    taggingErrorCode: null,
    taggingErrorMessage: null,
    createdAt: '2026-06-01T00:00:00.000Z',
    updatedAt: '2026-06-01T00:00:00.000Z',
    archivedAt: options.archived ? '2026-06-02T00:00:00.000Z' : null,
  };
}

const ACTIVE_ITEMS = LONG_NAMES.map((entry, index) => wardrobeItem(
  `item-active-${index}`,
  entry.name,
  { taggingStatus: index === 1 ? 'failed' : 'ready' },
));
const ARCHIVED_ITEMS = [wardrobeItem('item-archived', LONG_NAMES[4].name, { archived: true })];

const ROOM_ITEMS = [
  ...LONG_NAMES.map((entry, index) => ({
    ...wardrobeItem(`item-active-${index}`, entry.name),
    archivedAt: index === 1 ? '2026-06-02T00:00:00.000Z' : null,
    addedAt: `2026-06-01T00:00:0${index}.000Z`,
  })),
  {
    ...wardrobeItem('item-archived', LONG_NAMES[4].name, { archived: true }),
    addedAt: '2026-06-01T00:00:09.000Z',
  },
];

function olderLook(generationId: string) {
  const url = `https://example.com/long-look-${generationId}.png`;
  return {
    generationId,
    url,
    urls: { original: url, thumb: url },
    createdAt: '2026-06-01T00:00:00.000Z',
  };
}

const OUTFITS = LONG_NAMES.flatMap((entry, index) => {
  const members = LONG_NAMES.map((member, memberIndex) => ({
    id: `member-${index}-${memberIndex}`,
    name: member.name,
    category: 'Top',
    images: [{
      imageId: `member-image-${index}-${memberIndex}`,
      url: `https://example.com/member-${index}-${memberIndex}.png`,
      view: null,
      isPrimary: true,
    }],
    archivedAt: memberIndex === 1 ? '2026-06-02T00:00:00.000Z' : null,
  }));
  const base = {
    userId: 'test-user-id',
    name: entry.name,
    wearableItems: members,
    createdAt: '2026-06-01T00:00:00.000Z',
    generationCount: 2,
  };
  return [
    { ...base, id: `outfit-ref-${index}`, latestGeneration: null, look: null },
    {
      ...base,
      id: `outfit-failed-${index}`,
      latestGeneration: {
        id: `gen-failed-${index}`,
        status: 'Failed',
        errorCode: 'base_photo_unavailable',
        createdAt: '2026-06-03T00:00:00.000Z',
      },
      look: olderLook(`failed-${index}`),
    },
    {
      ...base,
      id: `outfit-pending-old-${index}`,
      latestGeneration: {
        id: `gen-pending-old-${index}`,
        status: 'Pending',
        errorCode: null,
        createdAt: '2026-06-03T00:00:00.000Z',
      },
      look: olderLook(`pending-old-${index}`),
    },
    {
      ...base,
      id: `outfit-pending-none-${index}`,
      latestGeneration: {
        id: `gen-pending-none-${index}`,
        status: 'Pending',
        errorCode: null,
        createdAt: '2026-06-03T00:00:00.000Z',
      },
      look: null,
    },
    {
      ...base,
      id: `outfit-processing-old-${index}`,
      latestGeneration: {
        id: `gen-processing-old-${index}`,
        status: 'Processing',
        errorCode: null,
        createdAt: '2026-06-03T00:00:00.000Z',
      },
      look: olderLook(`processing-old-${index}`),
    },
    {
      ...base,
      id: `outfit-processing-none-${index}`,
      latestGeneration: {
        id: `gen-processing-none-${index}`,
        status: 'Processing',
        errorCode: null,
        createdAt: '2026-06-03T00:00:00.000Z',
      },
      look: null,
    },
  ];
});

const LOOKUP_OUTFIT = {
  id: 'lookup-outfit',
  userId: 'test-user-id',
  name: LONG_NAMES[2].name,
  wearableItems: [],
  createdAt: '2026-06-01T00:00:00.000Z',
  latestGeneration: null,
  look: null,
  generationCount: 3,
};

async function setupGeometryMocks(page: Page) {
  await mockClientBoundaries(page);
  // Local isolation may run this suite on an explicit Playwright baseURL; let
  // that same-origin app server through the shared external-call blocker.
  const baseURL = test.info().project.use.baseURL;
  if (baseURL && baseURL !== 'http://localhost:1420') {
    await page.route(`${baseURL}/**`, (route) => route.continue());
  }
  await mockAmplifySession(page);
  // The look fixtures are real PNG bytes so CachedImage can decode them; the
  // shared boundary mock's SVG route stays for the other example.com images.
  await page.route(/^https:\/\/example\.com\/long-look-/, (route) => route.fulfill({
    status: 200,
    contentType: 'image/png',
    body: TINY_PNG,
  }));
  await page.route('http://localhost:3000/**', async (route, request) => {
    const url = new URL(request.url());
    const path = url.pathname;
    const method = request.method();
    const json = (body: unknown, status = 200) => route.fulfill({
      status,
      contentType: 'application/json',
      body: JSON.stringify(body),
    });
    if (method === 'GET' && path === '/users/me') {
      return json({
        id: 'test-user-id',
        email: 'test@anywear.local',
        dailyCredits: 10,
        locationProvider: null,
        locationTimezone: null,
      });
    }
    if (method === 'GET' && path === '/wardrobe') {
      const archived = url.searchParams.get('archive_status') === 'archived';
      return json(archived ? ARCHIVED_ITEMS : ACTIVE_ITEMS);
    }
    if (method === 'GET' && path === '/wardrobe/categories') return json({ categories: [] });
    if (method === 'GET' && path === '/outfits') return json({ outfits: OUTFITS });
    if (method === 'GET' && path === '/outfits/lookup') return json({ outfit: LOOKUP_OUTFIT });
    if (method === 'GET' && path === '/fitting-rooms') {
      return json({
        fittingRooms: [{
          id: ROOM_ID,
          userId: 'test-user-id',
          name: 'Fitting Room',
          isDefault: true,
          itemCount: ROOM_ITEMS.length,
          createdAt: '2026-06-01T00:00:00.000Z',
        }],
      });
    }
    if (method === 'GET' && path === `/fitting-rooms/${ROOM_ID}`) {
      return json({
        id: ROOM_ID,
        userId: 'test-user-id',
        name: 'Fitting Room',
        isDefault: true,
        itemCount: ROOM_ITEMS.length,
        createdAt: '2026-06-01T00:00:00.000Z',
        items: ROOM_ITEMS,
      });
    }
    if (method === 'GET' && path === '/vto/base-photos') return json([]);
    if (method === 'GET' && path === '/vto/generations') {
      return json({ generations: [], total: 0, page: 1, limit: 12, nextPage: null });
    }
    if (method === 'GET' && /^\/wardrobe\/items\/[^/]+$/.test(path)) {
      const id = path.split('/')[3];
      const found = [...ACTIVE_ITEMS, ...ARCHIVED_ITEMS].find((entry) => entry.id === id);
      return found ? json(found) : json({ message: 'Not found' }, 404);
    }
    if (method === 'GET' && /^\/outfits\/[^/]+$/.test(path)) {
      const id = path.split('/')[2];
      const found = OUTFITS.find((entry) => entry.id === id);
      return found ? json(found) : json({ message: 'Not found' }, 404);
    }
    const dependent = path.match(/^\/wardrobe\/items\/([^/]+)\/dependent-outfits$/);
    if (method === 'GET' && dependent) {
      return json({
        outfits: [{
          id: 'dependent-outfit-1',
          name: LONG_NAMES[3].name,
          generationCount: 2,
          hasActiveGeneration: false,
        }],
        total: 1,
      });
    }
    return route.fallback();
  });
}

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
  right: number;
  bottom: number;
  clientWidth: number;
  scrollWidth: number;
  clientHeight: number;
  scrollHeight: number;
  overflowY: string;
}

async function boxOf(locator: Locator): Promise<Box> {
  return locator.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const node = element as HTMLElement;
    return {
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
      right: rect.right,
      bottom: rect.bottom,
      clientWidth: node.clientWidth,
      scrollWidth: node.scrollWidth,
      clientHeight: node.clientHeight,
      scrollHeight: node.scrollHeight,
      overflowY: getComputedStyle(node).overflowY,
    };
  });
}

function overlaps(a: Box, b: Box): boolean {
  return a.x < b.right - 0.5 && a.right > b.x + 0.5 && a.y < b.bottom - 0.5 && a.bottom > b.y + 0.5;
}

async function expectNoDocumentOverflow(page: Page) {
  const widths = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
    bodyScrollWidth: document.body.scrollWidth,
    bodyClientWidth: document.body.clientWidth,
  }));
  expect(widths.scrollWidth, 'document scrolling width').toBeLessThanOrEqual(widths.clientWidth);
  expect(widths.bodyScrollWidth, 'body scrolling width').toBeLessThanOrEqual(widths.bodyClientWidth);
}

async function expectBoundedTitle(title: Locator, container: Locator, label: string) {
  const measured = await boxOf(title);
  const owner = await boxOf(container);
  expect(measured.width, `${label}: positive outer title width`).toBeGreaterThan(0);
  expect(measured.scrollWidth, `${label}: outer title scrollWidth <= clientWidth`).toBeLessThanOrEqual(measured.clientWidth);
  expect(measured.x, `${label}: title left inside owner`).toBeGreaterThanOrEqual(owner.x - 1);
  expect(measured.right, `${label}: title right inside owner`).toBeLessThanOrEqual(owner.right + 1);
  return measured;
}

async function expectHittableNow(locator: Locator, label: string) {
  await expect(locator, label).toBeVisible();
  const hit = await locator.evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const x = rect.left + rect.width / 2;
    const y = rect.top + rect.height / 2;
    const atPoint = document.elementFromPoint(x, y);
    return {
      width: rect.width,
      height: rect.height,
      inViewport: rect.top >= -0.5 && rect.left >= -0.5
        && rect.bottom <= window.innerHeight + 0.5 && rect.right <= window.innerWidth + 0.5,
      hit: atPoint === element || element.contains(atPoint) || (atPoint?.contains(element) ?? false),
      disabled: 'disabled' in element ? Boolean((element as HTMLButtonElement).disabled) : false,
    };
  });
  expect(hit.width, `${label}: width`).toBeGreaterThan(0);
  expect(hit.height, `${label}: height`).toBeGreaterThan(0);
  expect(hit.inViewport, `${label}: in viewport`).toBe(true);
  expect(hit.hit, `${label}: hit-tested`).toBe(true);
  expect(hit.disabled, `${label}: enabled`).toBe(false);
}

async function expectWrapperBounded(locator: Locator, label: string) {
  const measured = await boxOf(locator);
  expect(measured.scrollWidth, `${label}: wrapping copy scrollWidth <= clientWidth`).toBeLessThanOrEqual(measured.clientWidth);
  return measured;
}

async function runBoundedNameGate(page: Page) {
  test.setTimeout(180_000);
  await setupGeometryMocks(page);
  await page.goto('/wardrobe');
  await expect(page.getByRole('tab', { name: 'My Outfits', exact: true })).toBeVisible();
  await expectNoDocumentOverflow(page);

  // ---------------------------------------------------------------------
  // Wardrobe item grid
  // ---------------------------------------------------------------------
  for (const [index, entry] of LONG_NAMES.entries()) {
    const title = page.getByTestId(`wardrobe-item-title-item-active-${index}`);
    await expect(title).toHaveText(entry.name);
    const article = title.locator('xpath=ancestor::article[1]');
    const measured = await expectBoundedTitle(title, article, `wardrobe item ${entry.key}`);
    expect(measured.width, `wardrobe item ${entry.key}: positive usable title width`).toBeGreaterThan(0);
    const content = await boxOf(article.locator('[data-slot="item-content"]'));
    if (await article.locator('[data-slot="badge"]').count() === 0) {
      expect(Math.abs(measured.width - content.width), `wardrobe item ${entry.key}: title takes the content width`)
        .toBeLessThanOrEqual(1);
    }
    // Whole accessible name preserved.
    await expect(page.getByRole('button', { name: `View ${entry.name} details`, exact: true })).toHaveCount(1);
    // Tagging badge (for the failed fixture) is a non-shrinking sibling outside
    // the bounded title and never intersects it.
    const badge = article.locator('[data-slot="badge"]');
    if (await badge.count() > 0) {
      for (let badgeIndex = 0; badgeIndex < await badge.count(); badgeIndex += 1) {
        const badgeBox = await boxOf(badge.nth(badgeIndex));
        expect(overlaps(measured, badgeBox), `wardrobe item ${entry.key}: badge/title disjoint`).toBe(false);
        expect(badgeBox.right, `wardrobe item ${entry.key}: badge inside the article`)
          .toBeLessThanOrEqual((await boxOf(article)).right + 1);
      }
    }
    // The inner ellipsis text may be wider; the outer container is the measured one.
    const inner = title.locator('h3');
    expect(await inner.evaluate((element) => getComputedStyle(element).textOverflow)).toBe('ellipsis');
  }
  await expectNoDocumentOverflow(page);

  // #521: the three Wardrobe areas are peer tabs; My Outfits is now its own panel.
  await page.getByRole('tab', { name: 'My Outfits', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'My Outfits', exact: true })).toBeVisible();

  // ---------------------------------------------------------------------
  // My Outfits grid: title only, passive trailing footer/status row
  // ---------------------------------------------------------------------
  for (const [index, entry] of LONG_NAMES.entries()) {
    const refTitle = page.getByTestId(`outfit-title-outfit-ref-${index}`);
    const refArticle = refTitle.locator('xpath=ancestor::article[1]');
    const refBox = await expectBoundedTitle(refTitle, refArticle, `outfit ref ${entry.key}`);
    await expect(refTitle).toHaveText(entry.name);
    const refContent = await boxOf(refArticle.locator('[data-slot="item-content"]'));
    expect(Math.abs(refBox.width - refContent.width), `outfit ref ${entry.key}: title fills content width`)
      .toBeLessThanOrEqual(1);
    await expect(page.getByTestId(`outfit-status-row-outfit-ref-${index}`)).toHaveCount(0);
    // One badge-free reference, one Failed and four Pending/Processing cards
    // share this long name, so every state proves the same name is whole.
    await expect(page.getByRole('button', { name: `Edit ${entry.name}`, exact: true })).toHaveCount(6);
    await expect(refArticle.getByRole('button')).toHaveCount(1);

    // Failed: the badge is bottom-right, strictly below the full-width title.
    const failedTitle = page.getByTestId(`outfit-title-outfit-failed-${index}`);
    const failedArticle = failedTitle.locator('xpath=ancestor::article[1]');
    const failedTitleBox = await expectBoundedTitle(failedTitle, failedArticle, `outfit failed ${entry.key}`);
    expect(Math.abs(failedTitleBox.width - refBox.width), `outfit failed ${entry.key}: title width independent of status`)
      .toBeLessThanOrEqual(0.5);
    const failedRow = page.getByTestId(`outfit-status-row-outfit-failed-${index}`);
    await expect(failedRow).toBeVisible();
    const failedRowBox = await boxOf(failedRow);
    const failedBadge = failedRow.getByTestId('outfit-look-badge-failed');
    await expect(failedBadge).toBeVisible();
    const failedBadgeBox = await boxOf(failedBadge);
    const failedBox = await boxOf(failedArticle);
    const failedCountBox = await boxOf(failedArticle.locator('[data-slot="item-description"]').first());
    const failedCoverBox = await boxOf(failedArticle.locator('[data-outfit-opener] > div').first());
    expect(failedBadgeBox.y, `outfit failed ${entry.key}: badge below title`).toBeGreaterThanOrEqual(failedTitleBox.bottom - 0.5);
    expect(failedRowBox.y, `outfit failed ${entry.key}: row below title`).toBeGreaterThanOrEqual(failedTitleBox.bottom - 0.5);
    expect(failedRowBox.y, `outfit failed ${entry.key}: row below item count`).toBeGreaterThanOrEqual(failedCountBox.bottom - 0.5);
    expect(failedRowBox.y, `outfit failed ${entry.key}: row below cover`).toBeGreaterThanOrEqual(failedCoverBox.bottom - 0.5);
    expect(overlaps(failedBadgeBox, failedTitleBox), `outfit failed ${entry.key}: badge/title disjoint`).toBe(false);
    expect(overlaps(failedBadgeBox, failedCoverBox), `outfit failed ${entry.key}: badge/cover disjoint`).toBe(false);
    expect(failedBadgeBox.right, `outfit failed ${entry.key}: badge right edge at card right`)
      .toBeGreaterThanOrEqual(failedBox.right - 1);
    expect(failedBadgeBox.bottom, `outfit failed ${entry.key}: badge at card bottom`)
      .toBeGreaterThanOrEqual(failedBox.bottom - 1);
    expect(failedBadgeBox.x, `outfit failed ${entry.key}: badge in the right half`)
      .toBeGreaterThan(failedBox.x + failedBox.width / 2);
    await expect(failedArticle.getByRole('button')).toHaveCount(1);
    await expect(failedArticle.locator('[data-outfit-opener] [data-testid^="outfit-status-row"]')).toHaveCount(0);

    // Pending / Processing with and without an older look: badge + Generating…
    // share one passive trailing row strictly below the title and item count.
    for (const variant of ['pending-old', 'pending-none', 'processing-old', 'processing-none'] as const) {
      const isPending = variant.startsWith('pending');
      const title = page.getByTestId(`outfit-title-outfit-${variant}-${index}`);
      const article = title.locator('xpath=ancestor::article[1]');
      const titleBox = await expectBoundedTitle(title, article, `outfit ${variant} ${entry.key}`);
      expect(Math.abs(titleBox.width - refBox.width), `outfit ${variant} ${entry.key}: title width equals badge-free reference`)
        .toBeLessThanOrEqual(0.5);
      const row = page.getByTestId(`outfit-status-row-outfit-${variant}-${index}`);
      await expect(row).toBeVisible();
      const rowBox = await boxOf(row);
      const badge = row.getByTestId(`outfit-look-badge-${isPending ? 'pending' : 'processing'}`);
      await expect(badge).toBeVisible();
      const badgeBox = await boxOf(badge);
      const copy = row.getByText('Generating…', { exact: true });
      await expect(copy).toBeVisible();
      const copyBox = await boxOf(copy);
      const countBox = await boxOf(article.locator('[data-slot="item-description"]').first());
      const coverBox = await boxOf(article.locator('[data-outfit-opener] > div').first());
      const articleBox = await boxOf(article);
      expect(rowBox.y, `outfit ${variant} ${entry.key}: status row below title`).toBeGreaterThanOrEqual(titleBox.bottom - 0.5);
      expect(rowBox.y, `outfit ${variant} ${entry.key}: status row below item count`).toBeGreaterThanOrEqual(countBox.bottom - 0.5);
      expect(rowBox.y, `outfit ${variant} ${entry.key}: status row below cover`).toBeGreaterThanOrEqual(coverBox.bottom - 0.5);
      expect(rowBox.bottom, `outfit ${variant} ${entry.key}: row within card`).toBeLessThanOrEqual(articleBox.bottom + 1);
      for (const [name, box] of [['badge', badgeBox], ['copy', copyBox]] as const) {
        expect(overlaps(box, titleBox), `outfit ${variant} ${entry.key}: ${name}/title disjoint`).toBe(false);
        expect(overlaps(box, coverBox), `outfit ${variant} ${entry.key}: ${name}/cover disjoint`).toBe(false);
        expect(box.x, `outfit ${variant} ${entry.key}: ${name} inside row`).toBeGreaterThanOrEqual(rowBox.x - 1);
        expect(box.right, `outfit ${variant} ${entry.key}: ${name} inside row`).toBeLessThanOrEqual(rowBox.right + 1);
        expect(box.y, `outfit ${variant} ${entry.key}: ${name} inside row`).toBeGreaterThanOrEqual(rowBox.y - 1);
        expect(box.bottom, `outfit ${variant} ${entry.key}: ${name} inside row`).toBeLessThanOrEqual(rowBox.bottom + 1);
      }
      expect(overlaps(badgeBox, copyBox), `outfit ${variant} ${entry.key}: badge/copy disjoint`).toBe(false);
      expect(rowBox.right, `outfit ${variant} ${entry.key}: trailing row at card right`)
        .toBeGreaterThanOrEqual(articleBox.right - 1);
      expect(copyBox.right, `outfit ${variant} ${entry.key}: trailing copy right-aligned`)
        .toBeGreaterThanOrEqual(rowBox.right - 1);
      await expect(row.getByRole('button')).toHaveCount(0);
      await expect(title).not.toContainText('Generating…');
      await expect(article.locator('[data-bounded-title] [data-testid^="outfit-look-badge"]')).toHaveCount(0);
      await expect(article.locator('[data-outfit-opener] [data-testid^="outfit-look-badge"]')).toHaveCount(0);
      await expect(article.getByRole('button')).toHaveCount(1);
      await expect(article.getByRole('button', { name: /Generate look|New look|Retry/ })).toHaveCount(0);
    }
  }
  await expectNoDocumentOverflow(page);

  // ---------------------------------------------------------------------
  // Edit Outfit: five long-named members, compact Look preview + action at
  // initial body scrollTop = 0, bounded dialog body, one sequential confirmation
  // ---------------------------------------------------------------------
  const openOutfitEditor = async (id: string) => {
    await page.locator(`[data-outfit-opener="${id}"]`).click();
    const dialog = page.getByRole('dialog', { name: 'Edit Outfit', exact: true });
    await expect(dialog).toBeVisible();
    return dialog;
  };

  const expectEditorAtTop = async (dialog: Locator, actionLabel: string) => {
    const body = dialog.locator('[data-app-overlay-body]');
    expect(await body.evaluate((element) => element.scrollTop), 'dialog body scrollTop on open').toBe(0);
    const bodyBox = await boxOf(body);
    const preview = dialog.getByTestId('outfit-look-preview');
    await expect(preview).toBeVisible();
    const previewBox = await boxOf(preview);
    // Compact tile, not a hero; bounded inside the initially visible body.
    expect(previewBox.width, 'Look preview width').toBeGreaterThan(0);
    expect(previewBox.width, 'Look preview is compact, not a hero').toBeLessThan(110);
    expect(previewBox.height, 'Look preview height').toBeLessThan(120);
    expect(previewBox.y, 'Look preview visible at scrollTop 0').toBeGreaterThanOrEqual(bodyBox.y - 1);
    expect(previewBox.bottom, 'Look preview fully visible at scrollTop 0').toBeLessThanOrEqual(bodyBox.bottom + 1);
    await expect(preview.locator('img, [data-testid="outfit-cover-placeholder"]').first()).toBeVisible();

    const action = dialog.getByTestId('outfit-look-action');
    await expect(action).toHaveText(actionLabel);
    await expectHittableNow(action, `Edit Outfit ${actionLabel} at scrollTop 0`);
    const actionBox = await boxOf(action);
    expect(actionBox.bottom, 'Look action fully visible at scrollTop 0').toBeLessThanOrEqual(bodyBox.bottom + 1);
    expect(overlaps(actionBox, previewBox), 'Look action/preview disjoint').toBe(false);

    // Five long-named members, bounded titles with a non-overlapping Archived badge.
    const memberRows = dialog.locator('[data-testid="outfit-member"]');
    await expect(memberRows).toHaveCount(5);
    for (let index = 0; index < 5; index += 1) {
      const row = memberRows.nth(index);
      const title = row.locator('[data-bounded-title]');
      const titleBox = await expectBoundedTitle(title, row, `Edit Outfit member ${index}`);
      expect(await title.evaluate((element) => element.textContent), `Edit Outfit member ${index}: whole DOM name`)
        .toBe(LONG_NAMES[index].name);
      const archived = row.getByTestId('outfit-member-archived');
      if (await archived.count() > 0) {
        const badgeBox = await boxOf(archived);
        expect(overlaps(badgeBox, titleBox), `Edit Outfit member ${index}: Archived badge disjoint from title`).toBe(false);
        expect(badgeBox.right, `Edit Outfit member ${index}: badge inside row`).toBeLessThanOrEqual((await boxOf(row)).right + 1);
      }
    }

    // The fixed short overlay title never carries the variable outfit name.
    const dialogTitle = dialog.locator('[data-slot="dialog-title"]');
    if (await dialogTitle.count() > 0) {
      await expect(dialogTitle).toHaveText('Edit Outfit');
    }
    for (const name of LONG_NAMES) {
      await expect(dialogTitle).not.toContainText(name.name);
    }

    // Close, Cancel and Save are hit-testable at the top; the body may scroll.
    await expectHittableNow(dialog.getByRole('button', { name: 'Close', exact: true }), 'Edit Outfit Close');
    await expectHittableNow(dialog.getByRole('button', { name: 'Cancel', exact: true }), 'Edit Outfit Cancel');
    await expectHittableNow(dialog.getByRole('button', { name: 'Save Changes', exact: true }), 'Edit Outfit Save');
    expect(bodyBox.overflowY, 'dialog body is the bounded scroller').toBe('auto');

    const scrollMetrics = await body.evaluate((element) => ({
      scrollHeight: element.scrollHeight,
      clientHeight: element.clientHeight,
    }));
    if (scrollMetrics.scrollHeight > scrollMetrics.clientHeight) {
      await body.evaluate((element) => { element.scrollTop = element.scrollHeight; });
      expect(await body.evaluate((element) => element.scrollTop), 'bounded dialog body scroll is reachable')
        .toBeGreaterThan(0);
      // Pinned chrome stays hittable after scrolling the bounded body.
      await expectHittableNow(dialog.getByRole('button', { name: 'Close', exact: true }), 'Edit Outfit Close after scroll');
      await expectHittableNow(dialog.getByRole('button', { name: 'Cancel', exact: true }), 'Edit Outfit Cancel after scroll');
      await expectHittableNow(dialog.getByRole('button', { name: 'Save Changes', exact: true }), 'Edit Outfit Save after scroll');
      await body.evaluate((element) => { element.scrollTop = 0; });
      expect(await body.evaluate((element) => element.scrollTop), 'dialog body returns to the top').toBe(0);
      await expectHittableNow(action, 'Edit Outfit Look action after scroll back');
    }
    const dialogBox = await boxOf(dialog);
    expect(dialogBox.scrollWidth, 'dialog horizontal containment').toBeLessThanOrEqual(dialogBox.clientWidth);
    expect(await body.evaluate((element) => element.scrollWidth - element.clientWidth), 'dialog body horizontal overflow')
      .toBeLessThanOrEqual(0);
    await expectNoDocumentOverflow(page);
  };

  let editor = await openOutfitEditor('outfit-ref-0');
  await expectEditorAtTop(editor, 'Generate look');
  await expect(editor.getByTestId('outfit-look-caption')).toHaveText('No look yet');

  // Sequential hand-off: the editor closes and the fixed-title confirmation opens.
  await editor.getByTestId('outfit-look-action').click();
  const confirmation = page.getByRole('dialog', { name: 'Generate a look?', exact: true });
  await expect(confirmation).toBeVisible();
  await expect(editor).not.toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(1);
  await expect(confirmation.locator('[data-slot="dialog-title"]')).toHaveText('Generate a look?');
  const targetCopy = confirmation.getByTestId('generate-look-outfit');
  expect(await targetCopy.evaluate((element) => element.textContent)).toContain(LONG_NAMES[0].name);
  await expectWrapperBounded(targetCopy, 'Generate look target name');
  const confirmationBox = await boxOf(confirmation);
  expect(confirmationBox.scrollWidth, 'confirmation horizontal containment').toBeLessThanOrEqual(confirmationBox.clientWidth);
  await expectHittableNow(confirmation.getByRole('button', { name: 'Close', exact: true }), 'Confirmation Close');
  await expectHittableNow(confirmation.getByRole('button', { name: 'Cancel', exact: true }), 'Confirmation Cancel');
  await expectHittableNow(confirmation.getByRole('button', { name: 'Generate look (1 credit)', exact: true }), 'Confirmation confirm');
  await expect(confirmation.getByText('This uses 1 of your daily credits.')).toBeVisible();
  const confirmationBody = confirmation.locator('[data-app-overlay-body]');
  const confirmationScroll = await confirmationBody.evaluate((element) => ({
    scrollHeight: element.scrollHeight,
    clientHeight: element.clientHeight,
  }));
  if (confirmationScroll.scrollHeight > confirmationScroll.clientHeight) {
    await confirmationBody.evaluate((element) => { element.scrollTop = element.scrollHeight; });
    expect(await confirmationBody.evaluate((element) => element.scrollTop), 'confirmation body scroll is reachable')
      .toBeGreaterThan(0);
    await expectHittableNow(confirmation.getByRole('button', { name: 'Close', exact: true }), 'Confirmation Close after scroll');
    await expectHittableNow(confirmation.getByRole('button', { name: 'Cancel', exact: true }), 'Confirmation Cancel after scroll');
    await expectHittableNow(confirmation.getByRole('button', { name: 'Generate look (1 credit)', exact: true }), 'Confirmation confirm after scroll');
    await confirmationBody.evaluate((element) => { element.scrollTop = 0; });
  }
  await expectNoDocumentOverflow(page);
  await confirmation.getByRole('button', { name: 'Cancel', exact: true }).click();
  // Idle Cancel returns to the editor, with no request sent.
  editor = page.getByRole('dialog', { name: 'Edit Outfit', exact: true });
  await expect(editor).toBeVisible();
  await expect(editor.getByTestId('outfit-look-action')).toBeVisible();
  await editor.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Edit Outfit', exact: true })).toHaveCount(0);

  // Failed with an older signed look: the older thumbnail is labelled, Retry is
  // visible/hittable at scrollTop 0 with five members.
  editor = await openOutfitEditor('outfit-failed-0');
  await expectEditorAtTop(editor, 'Retry');
  await expect(editor.getByTestId('outfit-look-caption')).toHaveText('Last completed look');
  await expect(editor.getByTestId('outfit-look-badge-failed')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Edit Outfit', exact: true })).toHaveCount(0);

  // A variable outfit name in the inline delete-confirmation copy is bounded
  // wrapping body text, never fixed footer chrome.
  editor = await openOutfitEditor('outfit-pending-none-0');
  await editor.getByRole('button', { name: 'Delete Outfit', exact: true }).click();
  const deleteBlocker = editor.getByTestId('outfit-delete-blocker');
  await expect(deleteBlocker).toBeVisible();
  expect(await deleteBlocker.evaluate((element) => element.textContent)).toContain(LONG_NAMES[0].name);
  await expectWrapperBounded(deleteBlocker, 'Edit Outfit delete-confirmation blocker copy');
  const pendingDialogBox = await boxOf(editor);
  expect(pendingDialogBox.scrollWidth, 'pending Edit Outfit horizontal containment')
    .toBeLessThanOrEqual(pendingDialogBox.clientWidth);
  await expectNoDocumentOverflow(page);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Edit Outfit', exact: true })).toHaveCount(0);

  // ---------------------------------------------------------------------
  // Dependent-outfit delete rows and the fixed-title delete dialog
  // ---------------------------------------------------------------------
  await page.getByRole('tab', { name: 'Storage Box', exact: true }).click();
  const deleteOpener = page.getByRole('button', { name: `Delete ${LONG_NAMES[4].name} permanently`, exact: true });
  await expect(deleteOpener).toBeVisible();
  const storageTitle = page.getByTestId('wardrobe-item-title-item-archived');
  await expect(storageTitle).toHaveText(LONG_NAMES[4].name);
  await expectBoundedTitle(storageTitle, storageTitle.locator('xpath=ancestor::article[1]'), 'Storage Box item');
  await deleteOpener.click();
  const deleteDialog = page.getByRole('dialog', { name: 'Delete this item permanently?', exact: true });
  await expect(deleteDialog).toBeVisible();
  await expect(deleteDialog.locator('[data-slot="dialog-title"]')).toHaveText('Delete this item permanently?');
  const detail = deleteDialog.getByTestId('delete-item-detail');
  await expect(detail).toBeVisible();
  expect(await detail.evaluate((element) => element.textContent)).toContain(LONG_NAMES[4].name);
  await expectWrapperBounded(detail, 'Delete item detail copy');
  await expect(deleteDialog.locator('[data-testid="dependent-outfit"]')).toHaveCount(1);
  const dependentRow = deleteDialog.getByTestId('dependent-outfit').first();
  const dependentTitle = dependentRow.locator('[data-bounded-title]');
  const dependentTitleBox = await expectBoundedTitle(dependentTitle, dependentRow, 'dependent outfit row');
  expect(await dependentTitle.evaluate((element) => element.textContent), 'dependent outfit whole DOM name')
    .toBe(LONG_NAMES[3].name);
  const recordCount = dependentRow.getByTestId('dependent-outfit-record-count');
  const recordCountBox = await boxOf(recordCount);
  expect(overlaps(dependentTitleBox, recordCountBox), 'dependent outfit title/record count disjoint').toBe(false);
  const deleteDialogBox = await boxOf(deleteDialog);
  expect(deleteDialogBox.scrollWidth, 'delete dialog horizontal containment')
    .toBeLessThanOrEqual(deleteDialogBox.clientWidth);
  await expectHittableNow(deleteDialog.getByRole('button', { name: 'Close', exact: true }), 'Delete dialog Close');
  await expectHittableNow(deleteDialog.getByRole('button', { name: 'Cancel', exact: true }), 'Delete dialog Cancel');
  await expectHittableNow(deleteDialog.getByRole('button', { name: 'Delete permanently', exact: true }), 'Delete dialog confirm');
  await expectNoDocumentOverflow(page);
  await deleteDialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Delete this item permanently?', exact: true })).toHaveCount(0);

  // ---------------------------------------------------------------------
  // Add Item filename rows
  // ---------------------------------------------------------------------
  await page.getByRole('button', { name: 'Add Item', exact: true }).click();
  const addDialog = page.getByRole('dialog', { name: 'Add Wardrobe Item', exact: true });
  await expect(addDialog).toBeVisible();
  await addDialog.locator('#add-item-image').setInputFiles(LONG_NAMES.map((entry) => ({
    name: `${entry.name}.png`,
    mimeType: 'image/png',
    buffer: TINY_PNG,
  })));
  const filenameTitles = addDialog.locator('[data-bounded-title]');
  await expect(filenameTitles).toHaveCount(5);
  for (let index = 0; index < 5; index += 1) {
    const title = filenameTitles.nth(index);
    const row = title.locator('xpath=ancestor::li[1]');
    const titleBox = await expectBoundedTitle(title, row, `Add Item filename ${index}`);
    expect(await title.evaluate((element) => element.textContent), `Add Item filename ${index}: whole DOM name`)
      .toBe(`${LONG_NAMES[index].name}.png`);
    const remove = row.getByRole('button');
    const removeBox = await boxOf(remove);
    expect(overlaps(titleBox, removeBox), `Add Item filename ${index}: remove button disjoint from title`).toBe(false);
    expect(removeBox.right, `Add Item filename ${index}: remove button inside row`)
      .toBeLessThanOrEqual((await boxOf(row)).right + 1);
  }
  await expectHittableNow(addDialog.getByRole('button', { name: 'Close', exact: true }), 'Add Item Close');
  await expectHittableNow(addDialog.getByRole('button', { name: 'Cancel', exact: true }), 'Add Item Cancel');
  const addDialogBox = await boxOf(addDialog);
  expect(addDialogBox.scrollWidth, 'Add Item horizontal containment').toBeLessThanOrEqual(addDialogBox.clientWidth);
  await expectNoDocumentOverflow(page);
  await addDialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Add Wardrobe Item', exact: true })).toHaveCount(0);

  // ---------------------------------------------------------------------
  // Fitting Room pick list, To try on rows (Archived + Selected), lookup notice
  // ---------------------------------------------------------------------
  await page.goto('/fitting-room');
  await expect(page.getByRole('heading', { level: 1, name: 'Fitting Rooms', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Start try-on', exact: true }).click();
  await expect(page).toHaveURL(/\/fitting-room\/wizard$/);
  await expect(page.getByTestId('detail-context-label')).toHaveText('Fitting Room');
  const toTryOnRows = page.locator('[data-testid="to-try-on-row"]');
  await expect(toTryOnRows).toHaveCount(6);
  await expectNoDocumentOverflow(page);
  const wardrobeRegion = page.getByRole('region', { name: 'Wardrobe', exact: true });
  const pickGrid = wardrobeRegion.getByTestId('room-wardrobe-grid');
  await expect(pickGrid).toBeVisible();
  const pickTiles = pickGrid.locator('[role="button"]');
  // The pick list is the active picking surface: the archived staged member is
  // absent here and stays visible in To try on below.
  await expect(pickTiles).toHaveCount(5);
  for (let index = 0; index < 5; index += 1) {
    const tile = pickTiles.nth(index);
    const title = tile.locator('[data-bounded-title]');
    const titleBox = await expectBoundedTitle(title, tile, `Fitting Room pick tile ${index}`);
    expect(await title.evaluate((element) => element.textContent), `pick tile ${index}: whole DOM name`)
      .toMatch(/^(A|服|👗|👩|Legacy-)/);
    // Badges are outside the bounded title container and disjoint from it.
    await expect(title.locator('[data-slot="badge"]')).toHaveCount(0);
    const badges = tile.locator('[data-slot="badge"]');
    for (let badgeIndex = 0; badgeIndex < await badges.count(); badgeIndex += 1) {
      const badgeBox = await boxOf(badges.nth(badgeIndex));
      expect(overlaps(titleBox, badgeBox), `pick tile ${index}: badge/title disjoint`).toBe(false);
    }
  }
  for (let index = 0; index < 6; index += 1) {
    const row = toTryOnRows.nth(index);
    const title = row.locator('[data-bounded-title]');
    const titleBox = await expectBoundedTitle(title, row, `To try on row ${index}`);
    await expect(title.locator('[data-slot="badge"]')).toHaveCount(0);
    const badges = row.locator('[data-slot="badge"]');
    for (let badgeIndex = 0; badgeIndex < await badges.count(); badgeIndex += 1) {
      const badgeBox = await boxOf(badges.nth(badgeIndex));
      expect(overlaps(titleBox, badgeBox), `To try on row ${index}: badge/title disjoint`).toBe(false);
    }
  }
  // Archived is already visible on the archived staged item; tick a long-named
  // item so its Selected badge appears beside it and the lookup notice renders.
  await expect(toTryOnRows.nth(1).getByTestId('to-try-on-archived')).toBeVisible();
  await page.getByRole('button', { name: `Select ${LONG_NAMES[0].name}`, exact: true }).click();
  await expect(toTryOnRows.nth(0).locator('[data-slot="badge"]')).toHaveText('Selected');
  await expect(toTryOnRows.nth(1).getByTestId('to-try-on-archived')).toBeVisible();
  const lookupNotice = page.getByTestId('outfit-lookup-hit');
  await expect(lookupNotice).toBeVisible();
  const lookupTitle = lookupNotice.locator('[data-bounded-title]');
  await expectBoundedTitle(lookupTitle, lookupNotice, 'saved-outfit lookup notice');
  expect(await lookupTitle.evaluate((element) => element.textContent), 'lookup notice whole DOM name')
    .toBe(LONG_NAMES[2].name);
  await expectWrapperBounded(lookupNotice.getByText('These items already make up a saved outfit.', { exact: false }), 'lookup notice copy');
  await expectNoDocumentOverflow(page);

  expectOnlyMockedCalls(page);
}

/**
 * Phone widths use the #520 surfaces: Item Details and Edit Outfit are full
 * pages, Add is the dedicated capture page, and the Fitting Room is the
 * landing plus five pushed detail steps. The long-name assertions stay on every surface reachable
 * there; only the container changed.
 */
async function runPhoneBoundedNameGate(page: Page) {
  test.setTimeout(180_000);
  // Measure settled layout: reduced motion keeps the same history, focus and
  // states but skips the 220ms transform that would skew geometry readings.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await setupGeometryMocks(page);
  await page.goto('/wardrobe');
  await expect(page.getByRole('tab', { name: 'Active', exact: true })).toBeVisible();
  await expectNoDocumentOverflow(page);

  for (const [index, entry] of LONG_NAMES.entries()) {
    const title = page.getByTestId(`wardrobe-item-title-item-active-${index}`);
    await expect(title).toHaveText(entry.name);
    const article = title.locator('xpath=ancestor::article[1]');
    const measured = await expectBoundedTitle(title, article, `phone wardrobe item ${entry.key}`);
    expect(measured.width, `phone wardrobe item ${entry.key}: positive width`).toBeGreaterThan(0);
    await expect(page.getByRole('button', { name: `View ${entry.name} details`, exact: true })).toHaveCount(1);
  }
  await expectNoDocumentOverflow(page);

  await page.getByRole('tab', { name: 'My Outfits', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'My Outfits', exact: true })).toBeVisible();
  for (const [index, entry] of LONG_NAMES.entries()) {
    const refTitle = page.getByTestId(`outfit-title-outfit-ref-${index}`);
    await expectBoundedTitle(refTitle, refTitle.locator('xpath=ancestor::article[1]'), `phone outfit ref ${entry.key}`);
    await expect(page.getByRole('button', { name: `Edit ${entry.name}`, exact: true })).toHaveCount(6);
  }
  await expectNoDocumentOverflow(page);

  // Phone Edit Outfit is a non-modal full page; its long-name rows stay bounded.
  await page.locator('[data-outfit-opener="outfit-ref-0"]').click();
  await expect(page).toHaveURL(/\/wardrobe\/outfits\/outfit-ref-0$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Edit Outfit' })).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Edit Outfit' })).toHaveCount(0);
  const members = page.locator('[data-testid="outfit-member"]');
  await expect(members).toHaveCount(5);
  for (let index = 0; index < 5; index += 1) {
    const row = members.nth(index);
    const title = row.locator('[data-bounded-title]');
    await expectBoundedTitle(title, row, `phone Edit Outfit member ${index}`);
    expect(await title.evaluate((element) => element.textContent), `phone Edit Outfit member ${index}: whole name`)
      .toBe(LONG_NAMES[index].name);
  }
  await expectNoDocumentOverflow(page);
  await page.getByTestId('top-row-back').click();
  await expect(page).toHaveURL(/\/wardrobe$/);
  await expect(page.getByTestId('top-row-back')).toHaveCount(0);

  // Add Item is the dedicated phone page; long filenames stay bounded per row.
  await page.getByRole('button', { name: 'Add Item', exact: true }).click();
  await expect(page).toHaveURL(/\/wardrobe\/add-photo$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Add wardrobe photo' })).toBeVisible();
  await page.locator('#add-photo-image').setInputFiles(LONG_NAMES.map((entry) => ({
    name: `${entry.name}.png`,
    mimeType: 'image/png',
    buffer: TINY_PNG,
  })));
  const filenameTitles = page.locator('[data-bounded-title]');
  await expect(filenameTitles).toHaveCount(5);
  for (let index = 0; index < 5; index += 1) {
    const title = filenameTitles.nth(index);
    const row = title.locator('xpath=ancestor::li[1]');
    const titleBox = await expectBoundedTitle(title, row, `phone Add Item filename ${index}`);
    expect(await title.evaluate((element) => element.textContent), `phone Add Item filename ${index}: whole name`)
      .toBe(`${LONG_NAMES[index].name}.png`);
    const removeBox = await boxOf(row.getByRole('button'));
    expect(overlaps(titleBox, removeBox), `phone Add Item filename ${index}: remove disjoint`).toBe(false);
  }
  await expectNoDocumentOverflow(page);
  await page.getByTestId('top-row-back').click();
  await expect(page).toHaveURL(/\/wardrobe$/);

  // Phone Fitting Room: landing -> detail Step 1 pick list -> Step 2 rows -> Compose lookup.
  await page.goto('/fitting-room');
  await expect(page.getByRole('heading', { level: 1, name: 'Fitting Rooms', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Start try-on', exact: true }).click();
  await expect(page).toHaveURL(/\/fitting-room\/wizard\/1$/);
  await expect(page.getByText('Step 1 of 5')).toBeVisible();
  const pickGrid = page.getByTestId('room-wardrobe-grid');
  await expect(pickGrid).toBeVisible();
  const pickTiles = pickGrid.locator('[role="button"]');
  await expect(pickTiles).toHaveCount(5);
  for (let index = 0; index < 5; index += 1) {
    const tile = pickTiles.nth(index);
    const title = tile.locator('[data-bounded-title]');
    await expectBoundedTitle(title, tile, `phone pick tile ${index}`);
  }
  await expectNoDocumentOverflow(page);
  await page.getByRole('button', { name: 'Next: To try on', exact: true }).click();
  await expect(page.getByText('Step 2 of 5')).toBeVisible();
  const toTryOnRows = page.locator('[data-testid="to-try-on-row"]');
  await expect(toTryOnRows).toHaveCount(6);
  for (let index = 0; index < 6; index += 1) {
    const row = toTryOnRows.nth(index);
    await expectBoundedTitle(row.locator('[data-bounded-title]'), row, `phone To try on row ${index}`);
  }
  await expect(toTryOnRows.nth(1).getByTestId('to-try-on-archived')).toBeVisible();
  await expectNoDocumentOverflow(page);
  await page.getByRole('button', { name: `Select ${LONG_NAMES[0].name}`, exact: true }).click();
  await expect(page.getByRole('button', { name: `Selected ${LONG_NAMES[0].name}`, exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Next: Choose base photo', exact: true }).click();
  await expect(page.getByText('Step 3 of 5')).toBeVisible();
  await page.getByRole('button', { name: 'Next: Compose outfit', exact: true }).click();
  await expect(page.getByText('Step 4 of 5')).toBeVisible();
  const lookupNotice = page.getByTestId('outfit-lookup-hit');
  await expect(lookupNotice).toBeVisible();
  await expectBoundedTitle(lookupNotice.locator('[data-bounded-title]'), lookupNotice, 'phone saved-outfit lookup notice');
  await expectWrapperBounded(lookupNotice.getByText('These items already make up a saved outfit.', { exact: false }), 'phone lookup copy');
  await expectNoDocumentOverflow(page);

  expectOnlyMockedCalls(page);
}

test.describe('bounded names and Look geometry at 360x480 dsf 1 (mandatory gate)', () => {
  test.use({ viewport: { width: 360, height: 480 }, deviceScaleFactor: 1 });

  test('keeps every in-scope name bounded and the Look section usable at the mobile gate', async ({ page }) => {
    await runPhoneBoundedNameGate(page);
  });
});

for (const viewport of [
  { width: 390, height: 844, name: '390x844' },
  { width: 768, height: 600, name: '768x600' },
  { width: 1280, height: 800, name: '1280x800' },
]) {
  test.describe(`bounded names and Look geometry at ${viewport.name}`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height }, deviceScaleFactor: 1 });

    test('keeps every in-scope name bounded and the Look section usable', async ({ page }) => {
      if (viewport.width < 768) await runPhoneBoundedNameGate(page);
      else await runBoundedNameGate(page);
    });
  });
}
