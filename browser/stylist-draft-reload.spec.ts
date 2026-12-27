import { test, expect, type Page } from '@playwright/test';
import { mockClientBoundaries, expectOnlyMockedCalls, CHAT_CAPABILITIES } from './mock-boundaries';
import { mockAmplifySession } from './auth-session';
import { WEATHER_CURRENT_FIXTURE } from './fixtures';
import { installLayerRoutes } from './stylist-layer-harness';

const OTHER_THREAD = '44444444-4444-4444-8444-444444444444';

async function mockService(page: Page) {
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
      '/wardrobe': [],
      '/wardrobe/categories': { categories: [] },
      '/outfits': { outfits: [] },
      '/weather/current': WEATHER_CURRENT_FIXTURE,
      '/weather/top-cities': { locations: [], refer: null },
      '/chat/capabilities': CHAT_CAPABILITIES,
    };
    if (!(path in responses)) return route.fallback();
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(responses[path]),
    });
  });
}

test.afterEach(({ page }) => expectOnlyMockedCalls(page));

interface SendAttempt {
  readonly url: string;
  readonly key: string | null;
}

test('a lost first draft send survives reload with the same conversation UUID and Idempotency-Key; no send happens until explicit retry', async ({ page }) => {
  await mockService(page);
  await installLayerRoutes(page, { threadId: OTHER_THREAD });
  // No list-backed thread: the only conversation is the unsaved draft.
  await page.route('**/chat/threads?*', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ threads: [], next_cursor: null }),
  }));

  const sends: SendAttempt[] = [];
  await page.route(/\/chat\/threads\/[^/]+\/messages(?:\?.*)?$/, async (route) => {
    const request = route.request();
    if (request.method() !== 'POST') {
      await route.fallback();
      return;
    }
    sends.push({ url: request.url(), key: request.headers()['idempotency-key'] ?? null });
    // Simulated lost transport response: the browser sees no receipt.
    await route.abort('failed');
  });

  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto('/dashboard');
  await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Ask Stylist', exact: true }).click();
  const composer = page.getByRole('textbox', { name: 'Message input', exact: true });
  await expect(composer).toBeVisible();

  const draftId = await page.evaluate(() => {
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith('anywear-chat:v5:')) continue;
      try {
        const record = JSON.parse(localStorage.getItem(key) ?? '{}') as { draftThreadId?: unknown };
        if (typeof record.draftThreadId === 'string') return record.draftThreadId;
      } catch {
        // Ignore unrelated storage.
      }
    }
    return null;
  });
  expect(draftId).toMatch(/^[0-9a-f-]{36}$/);

  await composer.fill('Lost draft question');
  await page.getByRole('button', { name: 'Send message' }).click();
  await expect.poll(() => sends.length, { timeout: 8_000 }).toBe(3);
  expect(sends.every((send) => send.url.endsWith(`/chat/threads/${draftId}/messages`))).toBe(true);
  const failedKey = sends[0]?.key;
  expect(failedKey).not.toBeNull();
  expect(sends.every((send) => send.key === failedKey)).toBe(true);

  const stored = await page.evaluate(() => {
    let draftThreadId: string | null = null;
    let intents: { request_key?: string; conversation_id?: string }[] = [];
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith('anywear-chat:v5:')) continue;
      try {
        const record = JSON.parse(localStorage.getItem(key) ?? '{}') as {
          draftThreadId?: unknown;
          intents?: { request_key?: string; conversation_id?: string }[];
        };
        if (typeof record.draftThreadId === 'string') draftThreadId = record.draftThreadId;
        if (Array.isArray(record.intents)) intents = record.intents;
      } catch {
        // Ignore unrelated storage.
      }
    }
    return { draftThreadId, intents };
  });
  expect(stored.draftThreadId).toBe(draftId);
  expect(stored.intents.some((intent) => intent.request_key === failedKey
    && intent.conversation_id === draftId)).toBe(true);
  const localStorageDump = await page.evaluate(() => JSON.stringify(localStorage));
  expect(localStorageDump).not.toContain('Lost draft question');

  // Reload: the app rehydrates the active draft UUID from its per-subject chat
  // record. It must not send anything on mount, and must select that draft
  // ahead of a fresh one. The composer text itself is intentionally not stored.
  await page.reload();
  await expect(page.getByRole('button', { name: 'Ask Stylist', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Ask Stylist', exact: true }).click();
  await expect(composer).toBeVisible();
  await page.waitForTimeout(350);
  expect(sends.length).toBe(3);
  expect(await composer.inputValue()).toBe('');

  await composer.fill('Lost draft question');
  await page.getByRole('button', { name: 'Send message' }).click();
  await expect.poll(() => sends.length, { timeout: 8_000 }).toBe(4);
  expect(sends[3]?.url.endsWith(`/chat/threads/${draftId}/messages`)).toBe(true);
  expect(sends[3]?.key).toBe(failedKey);

  // Still no message text in storage after the retry.
  const afterRetryDump = await page.evaluate(() => JSON.stringify(localStorage));
  expect(afterRetryDump).not.toContain('Lost draft question');
});
