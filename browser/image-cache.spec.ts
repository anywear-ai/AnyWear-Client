import { test, expect } from '@playwright/test';
import type { GetWardrobe200Item } from '../src/api/model/getWardrobe200Item';
import { expectOnlyMockedCalls, mockClientBoundaries } from './mock-boundaries';
import { mockAmplifySession } from './auth-session';

/**
 * Issue 366, AC-1 and AC-6 in a real browser: the web build paints each cache
 * key from the session store the second time it appears, so the signed URL is
 * fetched exactly once per page session and a return visit produces no request
 * at all.
 *
 * The count is taken at the network boundary, not from the application: the
 * assertion is that no HTTP request for that image is issued, whatever the cache
 * reports about itself.
 */

const ITEM_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const PRIMARY_IMAGE = 'https://example.com/wardrobe-coat.jpg';
const SECOND_IMAGE = 'https://example.com/wardrobe-jeans.jpg';

/** A 1x1 PNG, so the bytes a download carries are an image the browser decodes. */
const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

const wardrobeItems: GetWardrobe200Item[] = [
  {
    id: ITEM_ID,
    ownerId: 'test-user-id',
    name: 'Coat',
    category: 'Top',
    images: [{ imageId: 'image-coat', url: PRIMARY_IMAGE, view: null, isPrimary: true }],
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
  {
    id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    ownerId: 'test-user-id',
    name: 'Jeans',
    category: 'Bottom',
    images: [{ imageId: 'image-jeans', url: SECOND_IMAGE, view: null, isPrimary: true }],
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

test('the web build fetches a wardrobe image once per page session', async ({ page }) => {
  const imageRequests: string[] = [];
  await mockAmplifySession(page);
  // Order matters: Playwright matches the most recently registered route first,
  // so the shared catch-all goes down first and the two answerers on top of it.
  await mockClientBoundaries(page);
  await page.route('http://localhost:3000/**', async (route, request) => {
    const path = new URL(request.url()).pathname;
    const json = (body: unknown) => route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(body),
    });
    if (path === '/users/me') {
      return json({
        id: 'test-user-id',
        email: 'test@anywear.local',
        dailyCredits: 10,
        locationProvider: null,
        locationTimezone: null,
      });
    }
    if (path === '/wardrobe') return json(wardrobeItems);
    if (path === '/wardrobe/categories') return json({ categories: ['Top', 'Bottom'] });
    if (path === '/outfits') return json({ outfits: [] });
    if (path === '/weather/current') return json(null);
    return json({});
  });
  await page.route('https://example.com/**', (route, request) => {
    imageRequests.push(new URL(request.url()).pathname);
    return route.fulfill({ contentType: 'image/png', body: ONE_PIXEL_PNG });
  });

  await page.goto('/wardrobe');
  await expect(page.getByAltText('Top')).toHaveAttribute('src', /^blob:/);
  await expect(page.getByAltText('Bottom')).toHaveAttribute('src', /^blob:/);
  expect(imageRequests.filter((path) => path === '/wardrobe-coat.jpg')).toHaveLength(1);

  // Leave the page and come back inside the same document: the same cache keys
  // are painted again, and the count must not move.
  await page.getByRole('link', { name: 'Dashboard' }).first().click();
  await page.waitForURL('**/dashboard');
  await page.getByRole('link', { name: 'Wardrobe' }).first().click();
  await expect(page.getByAltText('Top')).toHaveAttribute('src', /^blob:/);

  expect(imageRequests.filter((path) => path === '/wardrobe-coat.jpg')).toHaveLength(1);
  expect(imageRequests.filter((path) => path === '/wardrobe-jeans.jpg')).toHaveLength(1);

  // Issue 27 — the cache's read-out and its two controls now live on the Device
  // page. Opening that page paints the same panel, and it asks for no image.
  await page.goto('/settings/device');
  await expect(page.getByRole('heading', { name: 'Device settings' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Image cache' })).toBeVisible();
  expect(imageRequests.filter((path) => path === '/wardrobe-coat.jpg')).toHaveLength(1);

  expectOnlyMockedCalls(page);
});
