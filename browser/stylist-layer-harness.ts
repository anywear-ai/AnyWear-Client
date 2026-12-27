import { expect, type Page } from '@playwright/test';

import { CHAT_CAPABILITIES } from './mock-boundaries';

/** The exact #559 capability JSON, with the layer and checkpoint runtime enabled. */
export const LAYER_CAPABILITIES = {
  ...CHAT_CAPABILITIES,
  chat_protocol: 'durable-checkpoint-v1',
  min_client_version: 28,
  durable_checkpoint: { version: 1, min_client_version: 28 },
  checkpoint_memory: { version: 1, min_client_version: 28 },
  structured_proposals: { version: 1, min_client_version: 28 },
  task_activity: { version: 1, min_client_version: 28 },
  conversations: { version: 1, enabled: true },
  try_on_selection: { version: 1, min_client_version: 28 },
};

export interface LayerThreadSeed {
  readonly threadId: string;
  readonly title?: string;
}

function threadSummary(seed: LayerThreadSeed): Record<string, unknown> {
  return {
    thread_id: seed.threadId,
    title: seed.title ?? 'New chat',
    title_source: 'auto',
    title_version: 1,
    created_at: '2026-12-22T10:00:00.000Z',
    last_activity_at: '2026-12-22T10:00:00.000Z',
    default_head_id: null,
    latest_reply: null,
  };
}

/**
 * Installs the #559 conversation directory and accepted-history reads for a test
 * that only needs the summoned layer to open on one empty conversation.
 * Admission/reply/action flows are covered by the real-runtime unit tests and
 * the packaged Tauri gate.
 */
export async function installLayerRoutes(page: Page, seed: LayerThreadSeed): Promise<void> {
  const thread = threadSummary(seed);
  await page.route('**/chat/capabilities', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(LAYER_CAPABILITIES),
  }));
  await page.route('**/chat/deletions?*', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ deletions: [], next_cursor: null }),
  }));
  await page.route('**/chat/threads/*/history?*', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      conversation_id: seed.threadId,
      view_checkpoint_id: 'checkpoint-empty',
      default_head_id: null,
      messages: [],
      next_cursor: null,
    }),
  }));
  await page.route('**/chat/threads/*', (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === `/chat/threads/${seed.threadId}`) {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ thread }),
      });
    }
    return route.fallback();
  });
  await page.route('**/chat/threads?*', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ threads: [thread], next_cursor: null }),
  }));
}

/** Summons the layer through the capability-gated app-shell launcher. */
export async function openStylistLayer(page: Page): Promise<void> {
  await page.getByRole('button', { name: /Ask Stylist/ }).click();
  await expect(page.getByRole('region', { name: 'Stylist' })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Message input', exact: true })).toBeVisible();
}
