// Browser regression for the #559 §6.1 VTO outcome projection.
//
// The harness renders a real accepted Stylist message whose submitted VTO
// action carries the Agent's effect_id. The browser reads the existing
// owner-scoped Service generation GET through the shared Axios interceptor,
// shows the fresh signed result image in the same immutable card, and does not
// append a message, re-POST Allow or persist the signed URL.

import { test, expect } from '@playwright/test';
import { mockAmplifySession } from './auth-session';

const EFFECT = '77777777-7777-4777-8777-777777777777';
const IMAGE = 'image-result-1';
const URL1 = 'https://signed.example.test/vto-result-1?token=fresh-browser-secret-1';
const URL2 = 'https://signed.example.test/vto-result-2?token=fresh-browser-secret-2';

test('submitted VTO card projects the Service outcome in the same card, survives reload, and never persists the signed URL', async ({ page }) => {
  await mockAmplifySession(page);
  await page.route('https://signed.example.test/**', (route) => route.fulfill({
    status: 200,
    contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"></svg>',
  }));

  let reads = 0;
  let currentUrl = URL1;
  const apiRequests: { method: string; url: string; auth: string | undefined; version: string | undefined }[] = [];
  page.on('request', (request) => {
    if (request.url().startsWith('http://localhost:3000/')) {
      const headers = request.headers();
      apiRequests.push({
        method: request.method(),
        url: request.url(),
        auth: headers.authorization,
        version: headers['x-anywear-client-version'],
      });
    }
  });
  await page.route(`**/vto/generations/${EFFECT}`, async (route) => {
    reads += 1;
    if (route.request().method() !== 'GET') {
      await route.fulfill({ status: 405, contentType: 'application/json', body: '{}' });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        generation_id: EFFECT,
        status: 'Complete',
        state_version: 2,
        imageId: IMAGE,
        url: currentUrl,
        urls: null,
        error_message: null,
        created_at: '2026-12-26T15:00:00.000Z',
        prompt_used: null,
        rating: null,
      }),
    });
  });

  await page.goto('/browser/stylist-scroll-harness.html?vto');
  await expect(page.locator('[data-slot="aui_thread-viewport"]')).toBeVisible();
  await expect(page.locator('[data-message-id]')).toHaveCount(12);
  const card = page.locator('[data-slot="stylist-action-card"]');
  await expect(card).toHaveAttribute('data-action-state', 'submitted');
  await expect(card).toContainText('AnyWear accepted this request');
  await expect(page.locator('[data-slot="stylist-vto-outcome"]')).toHaveAttribute('data-phase', 'complete');

  const image = page.locator('[data-slot="stylist-vto-result-image"]');
  await expect(image).toHaveAttribute('src', URL1);
  await expect(image).toHaveAttribute('data-image-id', IMAGE);
  await expect(card.locator('[data-slot="stylist-vto-result-image"]')).toHaveCount(1);
  await expect(card.locator('button')).toHaveCount(0);
  await expect(card).not.toContainText(/refund/i);
  await expect(page.locator('[data-message-id]')).toHaveCount(12);

  expect(reads).toBeGreaterThanOrEqual(1);
  expect(apiRequests.length).toBeGreaterThanOrEqual(1);
  expect(apiRequests.every((request) => request.method === 'GET')).toBe(true);
  expect(apiRequests.every((request) => request.url.endsWith(`/vto/generations/${EFFECT}`))).toBe(true);
  expect(apiRequests.every((request) => (request.auth ?? '').startsWith('Bearer '))).toBe(true);
  expect(apiRequests.every((request) => /^\d+$/.test(request.version ?? ''))).toBe(true);

  const storageDump = await page.evaluate(() => JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } }));
  expect(storageDump).not.toContain('fresh-browser-secret');

  // Reload/new device: a fresh read recovers the current Service result and a
  // newly signed URL without appending a message or replaying Allow.
  currentUrl = URL2;
  await page.reload();
  await expect(page.locator('[data-message-id]')).toHaveCount(12);
  await expect(page.locator('[data-slot="stylist-vto-outcome"]')).toHaveAttribute('data-phase', 'complete');
  await expect(image).toHaveAttribute('src', URL2);
  await expect(image).toHaveAttribute('data-image-id', IMAGE);
  expect(reads).toBeGreaterThanOrEqual(2);
  expect(apiRequests.every((request) => request.method === 'GET')).toBe(true);
  const storageAfterReload = await page.evaluate(() => JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage } }));
  expect(storageAfterReload).not.toContain('fresh-browser-secret');
  expect(apiRequests.every((request) => request.url.endsWith(`/vto/generations/${EFFECT}`))).toBe(true);
});
