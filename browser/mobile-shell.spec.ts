import { test, expect, type Page } from '@playwright/test';
import type { GetWardrobe200Item } from '../src/api/model/getWardrobe200Item';
import { mockClientBoundaries, expectOnlyMockedCalls } from './mock-boundaries';
import { mockAmplifySession } from './auth-session';

const ITEM_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const mockItems: GetWardrobe200Item[] = [
  {
    id: ITEM_ID,
    ownerId: 'test-user-id',
    name: 'T-Shirt',
    category: 'Top',
    images: [{ imageId: 'image-tshirt', url: 'https://example.com/tshirt.jpg', view: null, isPrimary: true }],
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
  },
];

async function setupMocks(page: Page) {
  await mockClientBoundaries(page);
  await mockAmplifySession(page);
  await page.route('http://localhost:3000/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    const responses: Record<string, unknown> = {
      '/users/me': {
        id: 'test-user-id',
        email: 'test@anywear.local',
        dailyCredits: 10,
        locationProvider: null,
        locationTimezone: null,
      },
      '/wardrobe': mockItems,
      '/wardrobe/categories': { categories: ['Top', 'Bottom'] },
      '/outfits': { outfits: [] },
      '/vto/base-photos': [],
      '/vto/generations': { generations: [], total: 0, page: 1, limit: 12, nextPage: null },
      [`/wardrobe/items/${ITEM_ID}`]: mockItems[0],
    };
    if (path in responses) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(responses[path]) });
    } else {
      await route.fallback();
    }
  });
}

test('the 390 px shell uses the icon-only five-slot bar, full pages and carries the touch layer', async ({ page }) => {
  await setupMocks(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/wardrobe');
  await expect(page.getByRole('button', { name: 'View T-Shirt details' })).toBeVisible();

  // The viewport opts into the notch area; the Android shell consumes the inset
  // (MainActivity padding), so CSS has no `env(safe-area-inset-*)` duplicate.
  await expect(page.locator('meta[name="viewport"]')).toHaveAttribute('content', /viewport-fit=cover/);

  const mobileNav = page.getByRole('navigation', { name: 'Mobile navigation' });
  await expect(mobileNav).toBeVisible();
  await expect(mobileNav.getByRole('link')).toHaveCount(4);
  await expect(mobileNav.getByRole('button', { name: 'Add wardrobe photo', exact: true })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Primary navigation' })).toBeHidden();
  await expect(page.getByRole('button', { name: 'Toggle Sidebar' })).toHaveCount(0);
  await expect(page.getByRole('dialog', { name: 'Sidebar' })).toHaveCount(0);
  await expect(mobileNav.getByRole('link', { name: 'Wardrobe', exact: true }))
    .toHaveAttribute('aria-current', 'page');

  // Controls drop the double-tap zoom and the tap delay.
  await expect
    .poll(() => page.getByRole('button', { name: 'View T-Shirt details' }).evaluate((element) => getComputedStyle(element).touchAction))
    .toBe('manipulation');

  // Wardrobe imagery cannot be selected or long-pressed into a callout; the
  // editable fields on the full Item Details page keep text selection.
  await expect.poll(() => page.locator('img').first().evaluate((element) => getComputedStyle(element).userSelect)).toBe('none');

  await page.getByRole('button', { name: 'View T-Shirt details' }).click();
  await expect(page).toHaveURL(new RegExp(`/wardrobe/items/${ITEM_ID}$`));
  await expect(page.getByRole('heading', { level: 1, name: 'Item Details' })).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Item Details' })).toHaveCount(0);
  await expect(page.getByTestId('top-row-back')).toHaveAccessibleName('Back');
  await expect
    .poll(() => page.getByRole('textbox', { name: 'Name' }).evaluate((element) => getComputedStyle(element).userSelect))
    .toBe('text');
  await page.getByTestId('top-row-back').click();
  await expect(page).toHaveURL(/\/wardrobe$/);

  // Add is a dedicated signed-in phone page, not a Drawer or Dialog. This web
  // build is upload-only: the Android pair belongs to the Android app.
  await page.getByRole('button', { name: 'Add Item', exact: true }).click();
  await expect(page).toHaveURL(/\/wardrobe\/add-photo$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Add wardrobe photo' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Choose image to upload', exact: true })).toBeVisible();
  await expect(page.getByText('Take photo', { exact: true })).toHaveCount(0);
  await expect(page.locator('input[type="file"][accept="image/jpeg,image/png,image/webp"]')).toHaveCount(1);
  await expect(page.locator('input[type="file"][accept="image/*"]')).toHaveCount(0);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('[data-slot="drawer-content"]')).toHaveCount(0);
});

test.afterEach(({ page }) => expectOnlyMockedCalls(page));
