// Browser regression for #563 proposed garment previews: frozen frozen-order
// responsive strip, preview rendition resolution, partial Retry, real result
// load driven collapse, manual/keyboard re-expand, same-result URL renewal,
// reload/new page defaults, and no persisted signed URL.

import { test, expect, type BrowserContext, type Page } from '@playwright/test';

const EFFECT = '77777777-7777-4777-8777-777777777777';
const IMAGE_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const IMAGE_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const IMAGE_C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const IMAGE_D = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const IMAGE_E = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const ALL_IMAGES = [IMAGE_A, IMAGE_B, IMAGE_C, IMAGE_D, IMAGE_E];

type PreviewWindow = Window & {
  __garmentPreviewHarness: {
    readonly state: {
      readonly requests: readonly string[];
      readonly previewRequests: readonly (readonly string[])[];
    };
    waitingForPreview: () => boolean;
    releasePreview: () => boolean;
  };
};

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="100" viewBox="0 0 80 100"><rect width="80" height="100" fill="#d9d9e3"/></svg>';

async function routeSignedImages(context: BrowserContext): Promise<void> {
  await context.route('https://signed.example.test/**', async (route) => {
    await route.fulfill({ status: 200, contentType: 'image/svg+xml', body: SVG });
  });
}

async function storageDump(page: Page): Promise<string> {
  return page.evaluate(() => JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } }));
}

function previewImages(page: Page) {
  return page.locator('[data-slot="stylist-proposed-garment-image"]');
}

for (const viewport of [
  { label: 'desktop', width: 1024, height: 768, columns: 5 },
  { label: 'phone', width: 390, height: 844, columns: 3 },
  { label: 'narrow-phone', width: 320, height: 568, columns: 2 },
] as const) {
  test(`#563 preview strip uses responsive ${viewport.columns} columns without overflow at ${viewport.label} ${viewport.width}px`, async ({ page, context }) => {
    await routeSignedImages(context);
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.goto('/browser/stylist-garment-preview-harness.html?mode=open&preview=all');
    await expect(page.locator('[data-slot="stylist-proposed-garments"]')).toBeVisible();
    await expect(previewImages(page)).toHaveCount(5);
    await expect(page.locator('[data-slot="stylist-proposed-garment-tile"]')).toHaveCount(5);
    await expect(page.locator('[data-slot="stylist-proposed-garments-region"]')).toBeVisible();
    await expect(page.getByRole('button', { name: /proposed garments|change selection|selection/i })).toHaveCount(0);
    await expect(page.locator('[data-slot*="selection"]')).toHaveCount(0);

    const first = page.getByRole('img', { name: 'Proposed garment 1 of 5: Navy jacket' });
    await expect(first).toHaveAttribute('src', `https://signed.example.test/preview/${IMAGE_A}/attempt-0-thumb`);
    await expect(page.getByRole('img', { name: 'Proposed garment 2 of 5: White shirt' }))
      .toHaveAttribute('src', `https://signed.example.test/preview/${IMAGE_B}/attempt-0-display`);
    await expect(page.getByRole('img', { name: 'Proposed garment 3 of 5: A very long proposer garment name that wraps over two calm lines without overflow' }))
      .toHaveAttribute('src', `https://signed.example.test/preview/${IMAGE_C}/attempt-0-original`);
    await expect(page.getByText('Navy jacket', { exact: true })).toBeVisible();
    await expect(first).toHaveAttribute('loading', 'lazy');
    await expect(first).toHaveAttribute('decoding', 'async');
    await expect(first).toHaveAttribute('referrerpolicy', 'no-referrer');
    const style = await first.evaluate((image) => ({ fit: getComputedStyle(image).objectFit, parent: getComputedStyle(image.parentElement!).aspectRatio }));
    expect(style.fit).toBe('contain');
    expect(style.parent).toBe('4 / 5');

    const tops = await page.locator('[data-slot="stylist-proposed-garment-tile"]').evaluateAll((tiles) => (
      [...new Set(tiles.map((tile) => Math.round(tile.getBoundingClientRect().top)))]
    ));
    expect(tops).toHaveLength(Math.ceil(5 / viewport.columns));
    const frame = await page.locator('[data-slot="stylist-proposed-garment-frame"]').first().boundingBox();
    expect(Math.abs(frame!.width / frame!.height - 0.8)).toBeLessThan(0.03);
    const overflow = await page.evaluate(() => ({
      doc: document.documentElement.scrollWidth,
      body: document.body.scrollWidth,
      width: window.innerWidth,
    }));
    expect(overflow.doc).toBeLessThanOrEqual(overflow.width + 1);
    expect(overflow.body).toBeLessThanOrEqual(overflow.width + 1);
    const dump = await storageDump(page);
    expect(dump).not.toContain('signed.example.test');
    await expect(page.locator('body')).not.toContainText('signed.example.test');
  });
}

test('one-item preview remains a fixed 4:5 frame without overflow', async ({ page, context }) => {
  await routeSignedImages(context);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/browser/stylist-garment-preview-harness.html?mode=open&preview=all&items=1');
  await expect(page.locator('[data-slot="stylist-proposed-garment-tile"]')).toHaveCount(1);
  await expect(previewImages(page)).toHaveCount(1);
  const frame = await page.locator('[data-slot="stylist-proposed-garment-frame"]').first().boundingBox();
  expect(Math.abs(frame!.width / frame!.height - 0.8)).toBeLessThan(0.03);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(1);
});

test('loading is one group-level polite status and partial availability Retry re-signs only the failed id without actions', async ({ page, context }) => {
  await routeSignedImages(context);
  const vtoRequests: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/vto/generations/')) vtoRequests.push(request.url());
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/browser/stylist-garment-preview-harness.html?mode=open&preview=partial&hold');
  await expect.poll(() => page.evaluate(
    () => (window as unknown as PreviewWindow).__garmentPreviewHarness.waitingForPreview(),
  )).toBe(true);
  const region = page.locator('[data-slot="stylist-proposed-garments-region"]');
  await expect(region).toHaveAttribute('aria-busy', 'true');
  await expect(page.locator('[data-slot="stylist-proposed-garment-tile"][data-state="loading"]')).toHaveCount(5);
  await expect(page.locator('[data-slot="stylist-proposed-garments-status"]'))
    .toHaveText('Loading proposed garment images…');
  await expect(page.locator('[data-slot="stylist-proposed-garments-status"]')).toHaveAttribute('aria-live', 'polite');
  await expect(page.locator('[data-slot="stylist-proposed-garments"] [role="status"]')).toHaveCount(1);
  expect(await page.evaluate(
    () => (window as unknown as PreviewWindow).__garmentPreviewHarness.releasePreview(),
  )).toBe(true);
  await expect(previewImages(page)).toHaveCount(4);
  await expect(page.locator('[data-slot="stylist-proposed-garment-unavailable"]')).toHaveCount(1);
  await expect(page.locator('[data-slot="stylist-proposed-garments-retry"]')).toHaveCount(1);
  const retry = page.getByRole('button', { name: 'Retry' });
  const box = await retry.boundingBox();
  expect(box!.width).toBeGreaterThanOrEqual(44);
  expect(box!.height).toBeGreaterThanOrEqual(44);
  const requestsBefore = await page.evaluate(
    () => (window as unknown as PreviewWindow).__garmentPreviewHarness.state.previewRequests,
  );
  expect(requestsBefore).toHaveLength(1);
  expect(requestsBefore[0]).toEqual(ALL_IMAGES);
  await retry.click();
  await expect(previewImages(page)).toHaveCount(5);
  await expect(page.locator('[data-slot="stylist-proposed-garments-retry"]')).toHaveCount(0);
  await expect(page.locator('[data-slot="stylist-proposed-garment-unavailable"]')).toHaveCount(0);
  const requestsAfter = await page.evaluate(
    () => (window as unknown as PreviewWindow).__garmentPreviewHarness.state.previewRequests,
  );
  expect(requestsAfter).toHaveLength(2);
  expect(requestsAfter[1]).toEqual([IMAGE_D]);
  const harnessRequests = await page.evaluate(
    () => (window as unknown as PreviewWindow).__garmentPreviewHarness.state.requests,
  );
  expect(harnessRequests.filter((entry) => entry.includes('/actions'))).toEqual([]);
  expect(vtoRequests).toEqual([]);
  expect(await storageDump(page)).not.toContain('signed.example.test');
});

test('real Complete result image load collapses originals, manual/keyboard expansion survives same-result renewal, new result resets, reload/new page defaults collapsed and live announcement is one polite status', async ({ page, context }) => {
  let status: 'Pending' | 'Complete' = 'Pending';
  let stateVersion = 1;
  let imageId: string | null = null;
  let resultUrl: string | null = null;
  let holdResult = true;
  let releaseResult: (() => void) | null = null;
  let holdOutcome = false;
  let releaseOutcome: (() => void) | null = null;

  await context.route('https://signed.example.test/**', async (route) => {
    const url = route.request().url();
    if (url.includes('/result-') && holdResult) {
      await new Promise<void>((resolve) => { releaseResult = resolve; });
    }
    await route.fulfill({ status: 200, contentType: 'image/svg+xml', body: SVG });
  });
  await context.route(`**/vto/generations/${EFFECT}`, async (route) => {
    if (holdOutcome) {
      await new Promise<void>((resolve) => { releaseOutcome = resolve; });
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        generation_id: EFFECT,
        status,
        state_version: stateVersion,
        imageId,
        url: resultUrl,
        urls: null,
        error_message: null,
        created_at: '2026-12-27T10:00:00.000Z',
        prompt_used: null,
        rating: null,
      }),
    });
  });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/browser/stylist-garment-preview-harness.html?mode=submitted&preview=all');
  await expect(previewImages(page)).toHaveCount(5);
  await expect(page.locator('[data-slot="stylist-vto-outcome"]')).toHaveAttribute('data-phase', 'pending');
  await expect(page.locator('[data-slot="stylist-proposed-garments-region"]')).toBeVisible();
  await expect(page.getByRole('button', { name: /proposed garments/i })).toHaveCount(0);

  status = 'Complete';
  stateVersion = 2;
  imageId = 'result-1';
  resultUrl = 'https://signed.example.test/result-v1.svg';
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  const resultImage = page.locator('[data-slot="stylist-vto-result-image"]');
  await expect(resultImage).toHaveCount(1);
  await expect(resultImage).toHaveAttribute('src', resultUrl!);
  await expect(page.locator('[data-slot="stylist-vto-outcome"]')).toHaveAttribute('data-phase', 'complete');
  await resultImage.scrollIntoViewIfNeeded();
  await expect.poll(() => releaseResult !== null).toBe(true);
  // The result URL has not loaded yet: originals must still be visible and there is no disclosure control.
  await expect(page.locator('[data-slot="stylist-proposed-garments-region"]')).toBeVisible();
  await expect(page.getByRole('button', { name: /proposed garments/i })).toHaveCount(0);
  releaseResult!();
  releaseResult = null;
  holdResult = false;
  await expect(resultImage).toBeVisible();
  const disclosure = page.locator('[data-slot="stylist-proposed-garments-disclosure"]');
  await expect(disclosure).toHaveText('Show proposed garments (5)');
  await expect(disclosure).toHaveAttribute('aria-expanded', 'false');
  const collapsedRegionId = await disclosure.getAttribute('aria-controls');
  await expect(page.locator(`#${collapsedRegionId}`)).toHaveCount(1);
  await expect(page.locator(`#${collapsedRegionId}`)).toBeHidden();
  await expect(page.locator('[data-slot="stylist-proposed-garments-region"]')).toHaveCount(1);
  await expect(page.locator('[data-slot="stylist-proposed-garments-region"]')).toBeHidden();
  await expect(page.locator('[data-slot="stylist-proposed-garments-status"]'))
    .toHaveText('Try-on result loaded. Proposed garments collapsed.');
  await expect(page.locator('[data-slot="stylist-proposed-garments-status"]')).toHaveAttribute('aria-live', 'polite');

  await disclosure.click();
  await expect(disclosure).toHaveText('Hide proposed garments (5)');
  await expect(disclosure).toHaveAttribute('aria-expanded', 'true');
  const regionId = await disclosure.getAttribute('aria-controls');
  await expect(page.locator(`#${regionId}`)).toHaveAttribute('data-slot', 'stylist-proposed-garments-region');
  await expect(previewImages(page)).toHaveCount(5);
  const previewRequestsAfterShow = await page.evaluate(
    () => (window as unknown as PreviewWindow).__garmentPreviewHarness.state.previewRequests,
  );
  expect(previewRequestsAfterShow).toHaveLength(1);

  // Same logical result with a refreshed signed URL must keep manual expansion
  // and must not re-sign valid preview URLs.
  const renewedUrl = 'https://signed.example.test/result-v1-renewed.svg';
  resultUrl = renewedUrl;
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(resultImage).toHaveAttribute('src', renewedUrl);
  await expect(disclosure).toHaveText('Hide proposed garments (5)');
  await expect(page.locator('[data-slot="stylist-proposed-garments-region"]')).toBeVisible();
  await expect(page.locator('[data-slot="stylist-proposed-garments-status"]'))
    .toHaveText('Try-on result loaded. Proposed garments collapsed.');
  expect(await page.evaluate(
    () => (window as unknown as PreviewWindow).__garmentPreviewHarness.state.previewRequests,
  )).toHaveLength(1);

  // A new state_version/result image resets to the default collapsed state.
  stateVersion = 3;
  imageId = 'result-2';
  resultUrl = 'https://signed.example.test/result-v2.svg';
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(resultImage).toHaveAttribute('data-image-id', 'result-2');
  await expect(disclosure).toHaveText('Show proposed garments (5)');
  await expect(page.locator('[data-slot="stylist-proposed-garments-region"]')).toHaveCount(1);
  await expect(page.locator('[data-slot="stylist-proposed-garments-region"]')).toBeHidden();

  // Reload a Complete card: default collapsed only after its result actually loads;
  // no live-reload announcement, no persisted expansion, no signed URL in storage.
  // This is reload-style: the submitted card mounts with its accepted effect
  // already present, so its first Complete read is not a live loaded result.
  // The live Allow path whose first read is already Complete is covered by the
  // ActionCard regression in VtoOutcomeProjection.test.tsx and announces once.
  // The initial outcome read is held as well: the visible expanded preview must
  // resolve immediately while the outcome re-read is still unresolved.
  holdOutcome = true;
  releaseOutcome = null;
  await page.reload();
  await expect(page.locator('[data-slot="stylist-proposed-garment-tile"]')).toHaveCount(5);
  await expect(previewImages(page)).toHaveCount(5);
  expect(await page.evaluate(
    () => (window as unknown as PreviewWindow).__garmentPreviewHarness.state.previewRequests,
  )).toHaveLength(1);
  await expect(page.locator('[data-slot="stylist-vto-result-image"]')).toHaveCount(0);
  await expect(page.locator('[data-slot="stylist-proposed-garments-disclosure"]')).toHaveCount(0);
  await expect.poll(() => releaseOutcome !== null).toBe(true);
  holdOutcome = false;
  releaseOutcome!();
  releaseOutcome = null;
  await expect(page.locator('[data-slot="stylist-vto-result-image"]')).toBeVisible();
  await expect(page.locator('[data-slot="stylist-proposed-garments-disclosure"]'))
    .toHaveText('Show proposed garments (5)');
  await expect(page.locator('[data-slot="stylist-proposed-garments-region"]')).toHaveCount(1);
  await expect(page.locator('[data-slot="stylist-proposed-garments-region"]')).toBeHidden();
  await expect(page.locator('[data-slot="stylist-proposed-garments-status"]')).toHaveText('');
  await page.waitForTimeout(60);
  expect(await page.evaluate(
    () => (window as unknown as PreviewWindow).__garmentPreviewHarness.state.previewRequests,
  )).toHaveLength(1);
  expect(await storageDump(page)).not.toContain('signed.example.test');
  await expect(page.locator('body')).not.toContainText('signed.example.test');

  // New page (fresh memory state): expanded originals resolve while the new
  // outcome re-read is pending, then default collapse after the result loads;
  // manual Enter/Space expansion reuses the unexpired cache.
  const newPage = await context.newPage();
  await newPage.setViewportSize({ width: 390, height: 844 });
  holdOutcome = true;
  releaseOutcome = null;
  await newPage.goto('/browser/stylist-garment-preview-harness.html?mode=submitted&preview=all');
  await expect(newPage.locator('[data-slot="stylist-proposed-garment-tile"]')).toHaveCount(5);
  await expect(newPage.locator('[data-slot="stylist-proposed-garment-image"]')).toHaveCount(5);
  expect(await newPage.evaluate(
    () => (window as unknown as PreviewWindow).__garmentPreviewHarness.state.previewRequests,
  )).toHaveLength(1);
  await expect(newPage.locator('[data-slot="stylist-vto-result-image"]')).toHaveCount(0);
  await expect.poll(() => releaseOutcome !== null).toBe(true);
  holdOutcome = false;
  releaseOutcome!();
  releaseOutcome = null;
  await expect(newPage.locator('[data-slot="stylist-vto-result-image"]')).toBeVisible();
  const newDisclosure = newPage.locator('[data-slot="stylist-proposed-garments-disclosure"]');
  await expect(newDisclosure).toHaveText('Show proposed garments (5)');
  const newRegionId = await newDisclosure.getAttribute('aria-controls');
  await expect(newPage.locator(`#${newRegionId}`)).toHaveCount(1);
  await expect(newPage.locator(`#${newRegionId}`)).toBeHidden();
  await newDisclosure.focus();
  await expect(newDisclosure).toBeFocused();
  await newPage.keyboard.press('Enter');
  await expect(newDisclosure).toHaveAttribute('aria-expanded', 'true');
  await expect(newPage.locator('[data-slot="stylist-proposed-garments-region"]')).toBeVisible();
  await expect(newPage.locator('[data-slot="stylist-proposed-garment-image"]')).toHaveCount(5);
  expect(await newPage.evaluate(
    () => (window as unknown as PreviewWindow).__garmentPreviewHarness.state.previewRequests,
  )).toHaveLength(1);
  await expect(newDisclosure).toBeFocused();
  await newPage.keyboard.press('Space');
  await expect(newDisclosure).toHaveAttribute('aria-expanded', 'false');
  await expect(newPage.locator('[data-slot="stylist-proposed-garments-region"]')).toHaveCount(1);
  await expect(newPage.locator('[data-slot="stylist-proposed-garments-region"]')).toBeHidden();
  await expect(newPage.locator('[data-slot="stylist-proposed-garment-image"]')).toHaveCount(0);
  await expect(newDisclosure).toBeFocused();
  expect(await storageDump(newPage)).not.toContain('signed.example.test');
  await newPage.close();
});

test('originals stay expanded for declined, Failed, Complete-without-image and result-image load failure states', async ({ page, context }) => {
  let status: 'Failed' | 'Complete' = 'Failed';
  let stateVersion = 2;
  let imageId: string | null = null;
  let resultUrl: string | null = null;
  await context.route('https://signed.example.test/**', async (route) => {
    if (route.request().url().includes('/broken-result')) {
      await route.fulfill({ status: 404, contentType: 'text/plain', body: 'missing' });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'image/svg+xml', body: SVG });
  });
  await context.route(`**/vto/generations/${EFFECT}`, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        generation_id: EFFECT,
        status,
        state_version: stateVersion,
        imageId,
        url: resultUrl,
        urls: null,
        error_message: null,
        created_at: '2026-12-27T10:00:00.000Z',
        prompt_used: null,
        rating: null,
      }),
    });
  });

  await page.goto('/browser/stylist-garment-preview-harness.html?mode=declined&preview=all');
  await expect(previewImages(page)).toHaveCount(5);
  await expect(page.locator('[data-slot="stylist-proposed-garments-region"]')).toBeVisible();
  await expect(page.locator('[data-slot="stylist-proposed-garments-disclosure"]')).toHaveCount(0);
  await expect(page.locator('[data-slot="stylist-action-state"]')).toHaveCount(0);
  await expect(page.locator('[data-slot="stylist-action-card"]')).toHaveAttribute('data-action-state', 'declined');

  await page.goto('/browser/stylist-garment-preview-harness.html?mode=submitted&preview=all');
  await expect(page.locator('[data-slot="stylist-vto-outcome"]')).toHaveAttribute('data-phase', 'failed');
  await expect(previewImages(page)).toHaveCount(5);
  await expect(page.locator('[data-slot="stylist-proposed-garments-disclosure"]')).toHaveCount(0);
  await expect(page.locator('[data-slot="stylist-proposed-garments-region"]')).toBeVisible();

  status = 'Complete';
  stateVersion = 3;
  imageId = 'result-no-url';
  resultUrl = null;
  await page.goto('/browser/stylist-garment-preview-harness.html?mode=submitted&preview=all');
  await expect(page.locator('[data-slot="stylist-vto-outcome-text"]'))
    .toContainText('The try-on is complete, but its image is unavailable right now');
  await expect(previewImages(page)).toHaveCount(5);
  await expect(page.locator('[data-slot="stylist-proposed-garments-disclosure"]')).toHaveCount(0);
  await expect(page.locator('[data-slot="stylist-proposed-garments-region"]')).toBeVisible();

  stateVersion = 4;
  imageId = 'result-broken';
  resultUrl = 'https://signed.example.test/broken-result.svg';
  await page.goto('/browser/stylist-garment-preview-harness.html?mode=submitted&preview=all');
  await page.locator('[data-slot="stylist-vto-outcome"]').scrollIntoViewIfNeeded();
  await expect(page.locator('[data-slot="stylist-vto-outcome-text"]'))
    .toContainText('The try-on is complete, but its image is unavailable right now');
  await expect(previewImages(page)).toHaveCount(5);
  await expect(page.locator('[data-slot="stylist-proposed-garments-region"]')).toBeVisible();
  await expect(page.locator('[data-slot="stylist-proposed-garments-disclosure"]')).toHaveCount(0);
  await expect(page.locator('[data-slot="stylist-vto-outcome"]')).toHaveAttribute('data-phase', 'complete');
  await expect(page.locator('body')).not.toContainText(/could not be completed|refund/i);
});
