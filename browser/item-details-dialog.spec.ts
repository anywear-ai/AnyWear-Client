import type { Page } from '@playwright/test';
import type { GetWardrobe200Item } from '../src/api/model/getWardrobe200Item';
import { expect, test } from './fixtures';

const ITEM_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const IMAGE_URL = 'https://example.com/item-details-large.svg';

/** A large square source: the image box is sized by the call-site classes. */
const LARGE_IMAGE = [
  '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="1200" viewBox="0 0 1200 1200">',
  '<rect width="1200" height="1200" fill="#334155" />',
  '<circle cx="600" cy="600" r="380" fill="#f59e0b" />',
  '</svg>',
].join('');

const mockItem: GetWardrobe200Item = {
  id: ITEM_ID,
  ownerId: 'test-user-id',
  name: 'Wool Coat',
  category: 'Outerwear',
  images: [{ imageId: 'image-coat', url: IMAGE_URL, view: null, isPrimary: true }],
  taggingStatus: 'ready',
  weatherTags: ['Cold', 'Windy'],
  styleAttributes: { color: 'Navy', material: 'Wool' },
  isPublic: false,
  imageEmbedding: null,
  taggingStateVersion: 1,
  taggingErrorCode: null,
  taggingErrorMessage: null,
  createdAt: '2026-05-05T00:00:00.000Z',
  updatedAt: '2026-05-05T00:00:00.000Z',
  archivedAt: null,
};

interface MockState {
  archiveRequests: Array<{ method: string; path: string }>;
  archived: boolean;
}

async function setupWardrobeMocks(page: Page, state: MockState) {
  await page.route('https://example.com/item-details-large.svg', (route) => route.fulfill({
    status: 200,
    contentType: 'image/svg+xml',
    body: LARGE_IMAGE,
  }));
  await page.route('http://localhost:3000/**', async (route, request) => {
    const path = new URL(request.url()).pathname;
    const method = request.method();
    const json = (body: unknown, status = 200) => route.fulfill({
      status,
      contentType: 'application/json',
      body: JSON.stringify(body),
    });
    if (method === 'GET' && path === '/wardrobe') return json(state.archived ? [] : [mockItem]);
    if (method === 'GET' && path === `/wardrobe/items/${ITEM_ID}`) {
      return json(state.archived ? { ...mockItem, archivedAt: '2026-12-15T12:00:00.000Z' } : mockItem);
    }
    if (method === 'GET' && path === '/wardrobe/categories') return json({ categories: ['Top', 'Outerwear'] });
    if (method === 'GET' && path === '/outfits') return json({ outfits: [] });
    if (method === 'POST' && path === `/wardrobe/items/${ITEM_ID}/archive`) {
      state.archiveRequests.push({ method, path });
      state.archived = true;
      return json({ ...mockItem, archivedAt: '2026-12-15T12:00:00.000Z' });
    }
    return route.fallback();
  });
}

async function openItemDetails(page: Page) {
  await page.goto('/wardrobe');
  await page.getByRole('button', { name: 'View Wool Coat details', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Item Details', exact: true });
  await expect(dialog).toBeVisible();
  return dialog;
}

/** The body row of the DialogContent grid: header is row 1, this is row 2. */
function dialogBody(dialog: ReturnType<Page['getByRole']>) {
  return dialog.locator(':scope > div.overflow-y-auto');
}

interface DialogGeometry {
  viewportWidth: number;
  viewportHeight: number;
  dialog: { x: number; y: number; width: number; height: number; right: number; bottom: number };
  close: { x: number; y: number; width: number; height: number; right: number; bottom: number };
  image: { width: number; height: number };
  body: { scrollHeight: number; clientHeight: number; scrollTop: number };
  bodyBox: { x: number; y: number; width: number; height: number; right: number; bottom: number };
  gridColumns: number;
  gallery: { x: number; y: number; right: number; bottom: number };
  form: { x: number; y: number; right: number; bottom: number };
}

async function measureDialog(page: Page, dialog: ReturnType<Page['getByRole']>): Promise<DialogGeometry> {
  return dialog.evaluate((element) => {
    const rect = (node: Element) => {
      const box = node.getBoundingClientRect();
      return {
        x: box.x,
        y: box.y,
        width: box.width,
        height: box.height,
        right: box.right,
        bottom: box.bottom,
      };
    };
    const body = element.querySelector(':scope > div.overflow-y-auto');
    const header = element.querySelector('[data-slot="dialog-header"]');
    const image = element.querySelector('img[alt="Item"]');
    // `data-slot="dialog-close"` is on both the action row's Cancel and the
    // dialog's default Close control; the default one is labelled `Close`.
    const close = Array.from(element.querySelectorAll('[data-slot="dialog-close"]'))
      .find((node) => node.textContent?.trim() === 'Close');
    const grid = body?.querySelector(':scope > div.grid');
    if (!(body instanceof HTMLElement) || !header || !(grid instanceof HTMLElement)) {
      throw new Error('The Item Details dialog is missing its body structure');
    }
    if (!(image instanceof HTMLElement) || !(close instanceof HTMLElement)) {
      throw new Error('The Item Details gallery image or Close control is missing');
    }
    const columns = grid.children;
    if (columns.length !== 2 || !(columns[0] instanceof HTMLElement) || !(columns[1] instanceof HTMLElement)) {
      throw new Error('The Item Details two-column grid does not have its gallery and form children');
    }
    return {
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      dialog: rect(element),
      close: rect(close),
      image: rect(image),
      body: {
        scrollHeight: body.scrollHeight,
        clientHeight: body.clientHeight,
        scrollTop: body.scrollTop,
      },
      bodyBox: rect(body),
      gridColumns: getComputedStyle(grid).gridTemplateColumns.split(' ').length,
      gallery: rect(columns[0]),
      form: rect(columns[1]),
    };
  });
}

async function scrollBodyToEnd(body: ReturnType<typeof dialogBody>) {
  await body.evaluate((element) => { element.scrollTop = element.scrollHeight; });
  await expect.poll(() => body.evaluate(
    (element) => element.scrollTop + element.clientHeight >= element.scrollHeight - 1,
  )).toBe(true);
}

const viewports = [
  { width: 390, height: 667, dialogWidth: 358, dialogHeight: 635, imageWidth: 326, imageHeight: 300 },
  { width: 640, height: 800, dialogWidth: 576, dialogHeight: 768, imageWidth: 544, imageHeight: 360 },
  { width: 768, height: 900, dialogWidth: 672, dialogHeight: 868, imageWidth: 640, imageHeight: 384 },
  { width: 1024, height: 600, dialogWidth: 896, dialogHeight: 568, imageWidth: 424, imageHeight: 270 },
  { width: 1280, height: 720, dialogWidth: 896, dialogHeight: 688, imageWidth: 424, imageHeight: 324 },
  { width: 1440, height: 900, dialogWidth: 896, dialogHeight: 868, imageWidth: 424, imageHeight: 384 },
];

for (const viewport of viewports) {
  test(`Item Details fits the viewport at ${viewport.width}x${viewport.height} and keeps its actions reachable`, async ({
    authenticatedPage: page,
  }) => {
    const state: MockState = { archiveRequests: [], archived: false };
    await setupWardrobeMocks(page, state);
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    if (viewport.width < 768) {
      // Phone: Item Details is the non-modal full page; the desktop Dialog
      // geometry below remains unchanged at >=768.
      await page.goto('/wardrobe');
      await page.getByRole('button', { name: 'View Wool Coat details', exact: true }).click();
      await expect(page).toHaveURL(new RegExp(`/wardrobe/items/${ITEM_ID}$`));
      await expect(page.getByRole('heading', { level: 1, name: 'Item Details', exact: true })).toBeVisible();
      await expect(page.getByRole('dialog', { name: 'Item Details', exact: true })).toHaveCount(0);
      const image = page.locator('img[alt="Item"]');
      await expect(image).toBeVisible();
      await expect.poll(() => image.evaluate((element) => element.naturalWidth > 0)).toBe(true);
      const measured = await page.evaluate(() => {
        const region = document.querySelector('[data-testid="route-region"]') as HTMLElement;
        const box = (element: Element) => {
          const rect = element.getBoundingClientRect();
          return { x: rect.x, y: rect.y, width: rect.width, height: rect.height, right: rect.right, bottom: rect.bottom };
        };
        return {
          scrollWidth: document.documentElement.scrollWidth,
          clientWidth: document.documentElement.clientWidth,
          region: { ...box(region), scrollHeight: region.scrollHeight, clientHeight: region.clientHeight, scrollTop: region.scrollTop, overflowY: getComputedStyle(region).overflowY },
          image: box(document.querySelector('img[alt="Item"]')!),
        };
      });
      expect(measured.scrollWidth).toBeLessThanOrEqual(measured.clientWidth);
      expect(measured.region.overflowY).toBe('auto');
      expect(measured.region.scrollHeight).toBeGreaterThan(measured.region.clientHeight);
      expect(measured.image.width).toBeGreaterThan(0);
      await page.getByTestId('route-region').evaluate((element) => { element.scrollTop = element.scrollHeight; });
      for (const name of ['Save Changes', 'Re-tag', 'Archive', 'Cancel']) {
        const action = page.getByRole('button', { name, exact: true });
        await expect(action, `${name} in viewport after scrolling to end`).toBeInViewport({ ratio: 0.99 });
        const box = await action.boundingBox();
        expect(box!.x).toBeGreaterThanOrEqual(-1);
        expect(box!.x + box!.width).toBeLessThanOrEqual(viewport.width + 1);
      }
      await page.getByRole('button', { name: 'Cancel', exact: true }).click();
      await expect(page).toHaveURL(/\/wardrobe$/);
      expect(state.archiveRequests).toEqual([]);
      return;
    }
    const dialog = await openItemDetails(page);
    const image = dialog.locator('img[alt="Item"]');
    await expect(image).toBeVisible();
    await expect.poll(() => image.evaluate((element) => element.naturalWidth > 0)).toBe(true);
    // The official DialogContent opens with a zoom-in animation; wait for its
    // box to settle before measuring the layout.
    await expect.poll(async () => {
      const box = await dialog.boundingBox();
      return box ? [Math.round(box.width), Math.round(box.height)] : null;
    }).toEqual([viewport.dialogWidth, viewport.dialogHeight]);

    const before = await measureDialog(page, dialog);
    console.info(`Item Details at ${viewport.width}x${viewport.height}:`, JSON.stringify(before));

    // The dialog rect sits inside the viewport at every tested size, at the
    // responsive width ladder and the height cap.
    expect(before.dialog.x, 'dialog left edge').toBeGreaterThanOrEqual(0);
    expect(before.dialog.y, 'dialog top edge').toBeGreaterThanOrEqual(0);
    expect(before.dialog.right, 'dialog right edge').toBeLessThanOrEqual(before.viewportWidth);
    expect(before.dialog.bottom, 'dialog bottom edge').toBeLessThanOrEqual(before.viewportHeight);
    expect(Math.round(before.dialog.width), 'dialog width').toBe(viewport.dialogWidth);
    expect(Math.round(before.dialog.height), 'dialog height').toBe(viewport.dialogHeight);

    // The body is the only scroll region and overflows at every tested size.
    expect(before.body.scrollHeight, 'body scrollable content').toBeGreaterThan(before.body.clientHeight);
    expect(before.body.scrollTop).toBe(0);

    // Gallery and form sit side by side from `lg`; below it they stack.
    if (viewport.width >= 1024) {
      expect(before.gridColumns, 'two-column grid at lg').toBe(2);
      expect(before.gallery.right, 'gallery is left of the form').toBeLessThanOrEqual(before.form.x + 1);
      expect(Math.abs(before.gallery.y - before.form.y), 'gallery and form start at the same row').toBeLessThanOrEqual(1);
    } else {
      expect(before.gridColumns, 'one-column grid below lg').toBe(1);
      expect(before.form.y, 'form is below the gallery').toBeGreaterThanOrEqual(before.gallery.bottom - 1);
    }

    // The rendered gallery image box is larger than the old fixed 205×256 cap.
    expect(Math.round(before.image.width), 'gallery image width').toBe(viewport.imageWidth);
    expect(Math.round(before.image.height), 'gallery image height').toBe(viewport.imageHeight);
    expect(before.image.width, 'gallery image width exceeds the old cap').toBeGreaterThan(205);
    expect(before.image.height, 'gallery image height exceeds the old cap').toBeGreaterThan(256);

    // The default Close control stays inside the viewport at the top while the
    // body scrolls.
    const close = dialog.getByRole('button', { name: 'Close', exact: true });
    await expect(close).toBeInViewport({ ratio: 1 });
    expect(before.close.y - before.dialog.y, 'Close sits at the dialog top').toBeLessThanOrEqual(16);

    const bodyLocator = dialogBody(dialog);
    await scrollBodyToEnd(bodyLocator);
    const after = await measureDialog(page, dialog);
    const actionBoxes = await dialog.evaluate((element) => ['Save Changes', 'Re-tag', 'Archive', 'Cancel']
      .map((name) => {
        const button = Array.from(element.querySelectorAll('button'))
          .find((candidate) => candidate.textContent?.trim() === name);
        if (!button) return { name, missing: true };
        const box = button.getBoundingClientRect();
        return { name, top: box.top, bottom: box.bottom, left: box.left, right: box.right };
      }));
    console.info(`Item Details actions at ${viewport.width}x${viewport.height} after scrolling:`, JSON.stringify(actionBoxes));

    expect(after.body.scrollTop, 'body scrolled to its end').toBeGreaterThan(0);
    expect(after.body.scrollHeight, 'scrolling the body does not resize it').toBe(before.body.scrollHeight);

    const actions = ['Save Changes', 'Re-tag', 'Archive', 'Cancel'];
    for (const name of actions) {
      const action = dialog.getByRole('button', { name, exact: true });
      // `45svh` at 667px is 300.15px, so a scrollable body can leave a
      // sub-pixel sliver of the last row outside its scrollport. Require full
      // visibility within a one-pixel rounding tolerance.
      await expect(action, `${name} in viewport after scrolling to end`)
        .toBeInViewport({ ratio: 0.99 });
      const box = await action.boundingBox();
      expect(box, `${name} bounding box`).not.toBeNull();
      expect(box!.x, `${name} left edge`).toBeGreaterThanOrEqual(after.bodyBox.x - 1);
      expect(box!.y, `${name} top edge`).toBeGreaterThanOrEqual(after.bodyBox.y - 1);
      expect(box!.x + box!.width, `${name} right edge`).toBeLessThanOrEqual(after.bodyBox.right + 1);
      expect(box!.y + box!.height, `${name} bottom edge`).toBeLessThanOrEqual(after.bodyBox.bottom + 1);
    }
    await expect(close).toBeInViewport({ ratio: 1 });
    expect(after.close.y, 'Close stays pinned at the top').toBeCloseTo(before.close.y, 0);
    expect(after.dialog.y, 'the dialog does not move while its body scrolls').toBeCloseTo(before.dialog.y, 0);

    // No lifecycle request was sent merely by opening and measuring the dialog.
    expect(state.archiveRequests).toEqual([]);
  });
}

/**
 * Regression evidence for the #480 attempt-2 E2E failure: that run failed at
 * AnyWear-E2E/tests/wardrobe.spec.ts:127 because the Item Details Archive
 * control (`item-lifecycle-action`) was visible and enabled but off-viewport,
 * so its click timed out (E2E main dd0dbcbb00d8e6d9402a3d8b7fe6159c803664a2,
 * line 281). The enlarged dialog keeps the action inside a scrollable body, so a
 * normal Playwright click auto-scrolls it into view and archives once.
 */
test('Item Details Archive is clickable through normal Playwright auto-scroll and sends one archive request', async ({
  authenticatedPage: page,
}) => {
  const state: MockState = { archiveRequests: [], archived: false };
  await setupWardrobeMocks(page, state);
  await page.setViewportSize({ width: 1280, height: 720 });
  const dialog = await openItemDetails(page);

  const archive = dialog.getByTestId('item-lifecycle-action');
  await expect(archive).toBeVisible();
  await expect(archive).toBeEnabled();
  await expect(archive).toHaveText('Archive');

  // No manual scroll: Playwright scrolls the dialog body to the control itself.
  await archive.click();
  await expect.poll(() => state.archiveRequests.length).toBe(1);
  expect(state.archiveRequests).toEqual([
    { method: 'POST', path: `/wardrobe/items/${ITEM_ID}/archive` },
  ]);
  await expect(dialog).not.toBeVisible();
});
