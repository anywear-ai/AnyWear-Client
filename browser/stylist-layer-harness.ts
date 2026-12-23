import { expect, type Page } from '@playwright/test';

import { CHAT_CAPABILITIES } from './mock-boundaries';

export const LAYER_CAPABILITIES = {
  ...CHAT_CAPABILITIES,
  conversations: { version: 1, enabled: true },
};

const MOCK_ISSUER = 'https://cognito-idp.us-east-1.amazonaws.com/us-east-1_mockpool';

/** The per-subject v4 localStorage key for the fixture access token. */
export const MOCK_CHAT_V4_KEY = `anywear-chat:v4:${Buffer.from(MOCK_ISSUER).toString('base64url')}:test-user-id`;

export interface LayerThreadSeed {
  readonly threadId: string;
  readonly title?: string;
}

/**
 * Browser-only layer harness for specs that previously opened the retired
 * `/stylist` page. It makes the signed-in Workbench capability-enabled and
 * seeds one server-backed thread so the shared summoned-layer conversation
 * runtime mounts with that thread selected (and the same conversation id).
 *
 * Register this BEFORE the spec's own mock routes: Playwright resolves routes
 * last-registered-first, so the spec's `/chat` / events / approvals / messages
 * handlers keep precedence.
 */
export async function installLayerRoutes(page: Page, seed: LayerThreadSeed): Promise<void> {
  const now = new Date().toISOString();
  const summary = {
    thread_id: seed.threadId,
    title: seed.title ?? 'Layer conversation',
    title_source: 'auto',
    title_version: 1,
    created_at: now,
    last_activity_at: now,
    latest_run: null,
  };
  await page.route('http://localhost:3000/chat/capabilities', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(LAYER_CAPABILITIES),
  }));
  await page.route(/\/chat\/threads(\?.*)?$/, (route) => {
    const url = new URL(route.request().url());
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(url.searchParams.has('after')
        ? { threads: [], next_cursor: null }
        : { threads: [summary], next_cursor: null }),
    });
  });
  await page.route(new RegExp(`/chat/threads/${seed.threadId}(\\?.*)?$`), (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ thread: summary }),
  }));
  await page.route(new RegExp(`/chat/threads/${seed.threadId}/messages(\\?.*)?$`), (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ thread_id: seed.threadId, messages: [], next_cursor: null }),
  }));
  await page.route('http://localhost:3000/chat/approvals', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ approvals: [] }),
  }));
}

/** Navigate to the Workbench and summon the capability-enabled Stylist layer. */
export async function openStylistLayer(page: Page): Promise<void> {
  await page.goto('/dashboard');
  await page.getByRole('button', { name: 'Ask Stylist', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Stylist' })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Message input', exact: true })).toBeVisible();
}

/** Seed the per-subject v4 thinking preference before the document boots. */
export async function seedThinkingVisible(page: Page, thinkingVisible: boolean): Promise<void> {
  await page.addInitScript(({ key, value }) => {
    localStorage.setItem(key, JSON.stringify({
      thinkingVisible: value,
      selectedThreadId: null,
      pointers: {},
    }));
  }, { key: MOCK_CHAT_V4_KEY, value: thinkingVisible });
}
