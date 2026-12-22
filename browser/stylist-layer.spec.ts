import { test, expect, type Page } from '@playwright/test';
import { mockAmplifySession } from './auth-session';
import {
  CHAT_CAPABILITIES,
  expectOnlyMockedCalls,
  mockClientBoundaries,
  mockFittingRoom,
} from './mock-boundaries';
import { WEATHER_CURRENT_FIXTURE } from './fixtures';

// Issue #517 — the summoned Stylist layer over the Workbench.
//
// Client-owned browser evidence at the two captured viewports: the desktop
// 1440×900 fine-pointer window and the phone 390×844 coarse/touch/no-hover
// bottom layer, plus the phone-width fine-pointer geometry check. Every Service
// and Agent boundary is mocked here; no real deployment is claimed.

const THREAD_A = '11111111-1111-4111-8111-111111111111';
const THREAD_B = '22222222-2222-4222-8222-222222222222';
const RUN_A = '33333333-3333-4333-8333-333333333333';
const ROOM_ID = '99999999-9999-4999-8999-999999999999';

const CONVERSATIONS_CAPABILITIES = {
  ...CHAT_CAPABILITIES,
  conversations: { version: 1, enabled: true },
};

interface BrowserThread {
  id: string;
  title: string;
  lastActivity: string;
  latestRun?: { run_id: string; status: string; terminal: boolean } | null;
  history?: unknown[];
}

interface LayerState {
  threads: BrowserThread[];
  deletions: unknown[];
  patchConflictOnce?: boolean;
  deleteCleanupState?: 'pending_cleanup' | 'failed';
  deletedCleanupState?: string;
  versions?: Record<string, number>;
  requests: Array<{ method: string; path: string; body: string | null }>;
}

function todayIso(): string {
  return new Date().toISOString();
}

function yesterdayIso(): string {
  return new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
}

function summaryOf(thread: BrowserThread) {
  return {
    thread_id: thread.id,
    title: thread.title,
    title_source: 'auto',
    title_version: 1,
    created_at: thread.lastActivity,
    last_activity_at: thread.lastActivity,
    latest_run: thread.latestRun ?? null,
  };
}

function defaultState(): LayerState {
  return {
    threads: [
      { id: THREAD_A, title: 'Alpha chat', lastActivity: todayIso() },
      { id: THREAD_B, title: 'Beta chat', lastActivity: yesterdayIso() },
    ],
    deletions: [],
    requests: [],
  };
}

async function installService(
  page: Page,
  state: LayerState,
  capabilities: unknown = CONVERSATIONS_CAPABILITIES,
) {
  await mockClientBoundaries(page);
  await mockAmplifySession(page);
  await mockFittingRoom(page, { id: ROOM_ID, name: 'Default Fitting Room' });

  page.on('request', (request) => {
    const url = request.url();
    if (!url.startsWith('http://localhost:3000')) return;
    state.requests.push({
      method: request.method(),
      path: new URL(url).pathname,
      body: request.postData(),
    });
  });

  await page.route('http://localhost:3000/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const method = request.method();
    const body = request.postData();
    const json = (value: unknown, status = 200) => route.fulfill({
      status,
      contentType: 'application/json',
      body: JSON.stringify(value),
    });

    if (method === 'GET') {
      if (path === '/chat/capabilities') return json(capabilities);
      if (path === '/chat/threads') {
        return json({ threads: state.threads.map(summaryOf), next_cursor: null });
      }
      const threadMatch = /^\/chat\/threads\/([^/]+)$/.exec(path);
      if (threadMatch !== null) {
        const found = state.threads.find((thread) => thread.id === threadMatch[1]);
        return found === undefined ? json({ error: 'not_found' }, 404) : json({ thread: summaryOf(found) });
      }
      const historyMatch = /^\/chat\/threads\/([^/]+)\/messages$/.exec(path);
      if (historyMatch !== null) {
        const found = state.threads.find((thread) => thread.id === historyMatch[1]);
        return json({
          thread_id: historyMatch[1],
          messages: found?.history ?? [],
          next_cursor: null,
        });
      }
      if (path === '/chat/approvals') return json({ approvals: [] });
      if (path === '/chat/deletions') return json({ deletions: state.deletions, next_cursor: null });
      if (path === '/users/me') {
        return json({
          id: 'test-user-id',
          email: 'test@anywear.local',
          dailyCredits: 10,
          locationProvider: null,
          locationTimezone: null,
        });
      }
      if (path === '/wardrobe') return json([]);
      if (path === '/wardrobe/categories') return json({ categories: [] });
      if (path === '/outfits') return json({ outfits: [] });
      if (path === '/weather/current') return json(WEATHER_CURRENT_FIXTURE);
      if (path === '/weather/top-cities') return json({ locations: [], refer: null });
      if (path === '/vto/base-photos') return json([]);
      if (path === '/vto/generations') return json({ generations: [], total: 0, page: 1, limit: 12, nextPage: null });
      return route.fallback();
    }

    if (method === 'PATCH') {
      const threadMatch = /^\/chat\/threads\/([^/]+)$/.exec(path);
      if (threadMatch === null) return json({ error: 'not_found' }, 404);
      const thread = state.threads.find((candidate) => candidate.id === threadMatch[1]);
      if (thread === undefined) return json({ error: 'not_found' }, 404);
      const payload = JSON.parse(body ?? '{}') as { title?: string; expected_title_version?: number };
      state.versions ??= {};
      if (state.patchConflictOnce === true) {
        state.patchConflictOnce = false;
        thread.title = 'Other device title';
        state.versions[thread.id] = 4;
        return json({
          error: 'title_conflict',
          thread: { ...summaryOf(thread), title_version: 4 },
        }, 409);
      }
      thread.title = payload.title ?? thread.title;
      state.versions[thread.id] = (state.versions[thread.id] ?? 1) + 1;
      return json({
        thread: {
          ...summaryOf(thread),
          title: thread.title,
          title_source: 'manual',
          title_version: state.versions[thread.id]!,
        },
      });
    }

    if (method === 'DELETE') {
      const threadMatch = /^\/chat\/threads\/([^/]+)$/.exec(path);
      if (threadMatch === null) return json({ error: 'not_found' }, 404);
      state.threads = state.threads.filter((candidate) => candidate.id !== threadMatch[1]);
      const cleanupState = state.deleteCleanupState ?? 'pending_cleanup';
      if (cleanupState === 'failed') {
        state.deletions = [{
          thread_id: threadMatch[1],
          deleted_at: todayIso(),
          cleanup: { state: 'failed', retryable: true, next_retry_at: todayIso() },
        }];
      }
      return json({
        thread_id: threadMatch[1],
        deleted: true,
        deleted_at: todayIso(),
        outcome: 'deleted',
        cleanup: { state: cleanupState, retryable: false, next_retry_at: todayIso() },
      });
    }

    if (method === 'POST') {
      const retryMatch = /^\/chat\/deletions\/([^/]+)\/retry$/.exec(path);
      if (retryMatch !== null) {
        const receipt = {
          thread_id: retryMatch[1],
          deleted_at: todayIso(),
          cleanup: { state: 'pending_cleanup', retryable: false, next_retry_at: todayIso() },
        };
        state.deletions = [receipt];
        return json({ deletion: receipt });
      }
      return json({ error: 'not_found' }, 404);
    }
    return route.fallback();
  });
}

function layerRegion(page: Page) {
  return page.getByRole('region', { name: 'Stylist' });
}

async function summon(page: Page) {
  await page.getByRole('button', { name: 'Ask Stylist' }).click();
  await expect(layerRegion(page)).toBeVisible();
}

async function openRowMenu(page: Page, title: string) {
  const row = page.locator('[data-slot="chat-row"]').filter({ hasText: title });
  await row.hover();
  await page.getByRole('button', { name: `Chat actions for ${title}` }).click();
}

async function boxOf(locator: ReturnType<Page['locator']>) {
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  return box!;
}

test.afterEach(({ page }) => expectOnlyMockedCalls(page));

test.describe('desktop 1440×900 — the summoned right-hand window', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('launcher on every signed-in Workbench route, window geometry, no navigation or Workbench remount', async ({ page }) => {
    const state = defaultState();
    await installService(page, state);

    // Every signed-in Workbench root (and a Settings child) shows the one floating launcher.
    for (const path of ['/dashboard', '/wardrobe', '/fitting-room', '/settings', '/settings/account']) {
      await page.goto(path);
      await expect(page.getByRole('button', { name: 'Ask Stylist' })).toBeVisible();
      await expect(page.getByRole('link', { name: 'Ask Stylist', exact: true })).toHaveCount(0);
    }

    await page.goto('/dashboard');
    await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();
    await page.evaluate(() => {
      const marker = document.querySelector('[data-testid="route-region"]');
      (window as unknown as { __workbenchMarker?: Element | null }).__workbenchMarker = marker;
    });
    const before = await page.evaluate(() => ({
      href: location.href,
      length: history.length,
      hash: location.hash,
    }));

    await summon(page);
    await expect(page.getByRole('heading', { level: 3, name: 'Alpha chat' })).toBeVisible();

    // No route/URL/history change and the same Workbench DOM instance remains mounted.
    const after = await page.evaluate(() => ({
      href: location.href,
      length: history.length,
      hash: location.hash,
      sameRegion: (window as unknown as { __workbenchMarker?: Element | null }).__workbenchMarker
        === document.querySelector('[data-testid="route-region"]'),
      connected: (window as unknown as { __workbenchMarker?: Element | null }).__workbenchMarker?.isConnected === true,
    }));
    expect(after).toEqual({ ...before, sameRegion: true, connected: true });

    // 1440×900: 800×868 at 16px top/right/bottom, 272px history beside 528px conversation.
    const layer = await boxOf(layerRegion(page));
    expect(layer.width).toBeCloseTo(800, 0);
    expect(layer.height).toBeCloseTo(868, 0);
    expect(layer.x).toBeCloseTo(624, 0);
    expect(layer.y).toBeCloseTo(16, 0);
    expect(layer.x + layer.width).toBeCloseTo(1424, 0);
    expect(layer.y + layer.height).toBeCloseTo(884, 0);

    const history = await boxOf(page.locator('[data-slot="stylist-history-surface"]'));
    const pane = await boxOf(page.locator('[data-slot="stylist-conversation-pane"]'));
    expect(history.width).toBeCloseTo(272, 0);
    expect(pane.width).toBeCloseTo(528, 0);

    // The desktop layer is non-modal and undimmed: no dialog role, no overlay.
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.locator('[data-slot="dialog-overlay"]')).toHaveCount(0);

    // Workbench stays operable behind the window; its state changes and the layer stays open.
    const sidebar = page.getByRole('navigation', { name: 'Primary navigation' });
    const widthBefore = await boxOf(sidebar);
    await page.getByRole('button', { name: 'Toggle Sidebar' }).click();
    await expect.poll(async () => (await sidebar.boundingBox())?.width ?? 0).toBeLessThan(widthBefore.width - 20);
    await expect(layerRegion(page)).toBeVisible();
    await expect(page.getByRole('heading', { level: 3, name: 'Alpha chat' })).toBeVisible();
    await expect(page).toHaveURL(/\/dashboard$/);

    // Minimize → floating Stylist pill; reopen restores the selection; dismiss → launcher.
    await page.getByRole('button', { name: 'Minimize' }).click();
    await expect(layerRegion(page)).toBeHidden();
    await expect(page.getByRole('button', { name: /^Stylist/ })).toBeVisible();
    await page.getByRole('button', { name: /^Stylist/ }).click();
    await expect(layerRegion(page)).toBeVisible();
    await expect(page.getByRole('heading', { level: 3, name: 'Alpha chat' })).toBeVisible();
    await page.getByRole('button', { name: 'Dismiss' }).click();
    await expect(page.getByRole('button', { name: 'Ask Stylist' })).toBeVisible();
    await expect(layerRegion(page)).toBeHidden();

    // Desktop Escape only dismisses while focus is inside the layer.
    await page.getByRole('button', { name: 'Ask Stylist' }).click();
    await expect(layerRegion(page)).toBeVisible();
    await page.getByRole('button', { name: 'Toggle Sidebar' }).focus();
    await page.keyboard.press('Escape');
    await expect(layerRegion(page)).toBeVisible();
    await page.locator('[data-slot="stylist-layer"] h2').focus();
    await page.keyboard.press('Escape');
    await expect(layerRegion(page)).toBeHidden();

    // Ctrl+/ is an accelerator that also summons without navigation, and yields to an editable field.
    await page.keyboard.press('Control+/');
    await expect(layerRegion(page)).toBeVisible();
    await expect(page).toHaveURL(/\/dashboard$/);
    await page.locator('[data-slot="stylist-layer"] h2').focus();
    await page.keyboard.press('Escape');
    await expect(layerRegion(page)).toBeHidden();

    // With the conversations capability serving, `/stylist` is no longer a chat destination.
    await page.goto('/stylist');
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Stylist' })).toHaveCount(0);
  });

  test('trustworthy rename conflict, deferred delete Dialog and cleanup retry through the history column', async ({ page }) => {
    const state = defaultState();
    state.patchConflictOnce = true;
    state.deleteCleanupState = 'failed';
    await installService(page, state);
    await page.goto('/dashboard');
    await expect(page.getByText('Future context hook · …')).toHaveCount(0);
    await summon(page);
    await expect(page.getByRole('heading', { level: 3, name: 'Alpha chat' })).toBeVisible();
    const layer = layerRegion(page);
    await expect(layer.getByText('Today', { exact: true })).toBeVisible();
    await expect(layer.getByText('Yesterday', { exact: true })).toBeVisible();
    await expect(layer.getByRole('button', { name: 'Cleanup issues' })).toBeVisible();

    // Row menu → inline Rename → 409 title_conflict shows the other device's title and requires re-applying.
    await openRowMenu(page, 'Alpha chat');
    await page.getByRole('menuitem', { name: 'Rename' }).click();
    const input = page.getByRole('textbox', { name: 'Chat title' });
    await input.fill('Gamma chat');
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByText('Title changed on another device')).toBeVisible();
    await expect(page.getByText('Current title: Other device title')).toBeVisible();
    await expect(page.getByText('Other device title', { exact: true }).first()).toBeVisible();
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(layer.getByRole('heading', { level: 3, name: 'Gamma chat' })).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Chat title' })).toHaveCount(0);

    // Delete: the official Dialog only, truthful copy, Escape sends no request.
    const deletesBefore = state.requests.filter((request) => request.method === 'DELETE').length;
    await openRowMenu(page, 'Beta chat');
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    for (const copy of [
      'Beta chat',
      'Messages and reply history will be removed',
      'Uploaded images, wardrobe items and actions that already completed',
      'safety and audit records may be kept',
      'notice with Retry will appear in Chats',
    ]) {
      await expect(dialog).toContainText(copy);
    }
    await expect(dialog).not.toContainText('permanently erased');
    await expect(dialog).not.toContainText('active or parked reply');
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    expect(state.requests.filter((request) => request.method === 'DELETE').length).toBe(deletesBefore);
    await expect(layer.getByRole('button', { name: /^Beta chat/ })).toBeVisible();

    // Confirmed delete: row gone, exact success copy, cleanup failure remains visible and retryable.
    await openRowMenu(page, 'Beta chat');
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete chat' }).click();
    await expect(page.getByText('Chat deleted. Uploaded images and wardrobe items were not deleted.')).toBeVisible();
    await expect(layer.getByRole('button', { name: /^Beta chat/ })).toHaveCount(0);
    expect(state.requests.filter((request) => request.method === 'DELETE').length).toBe(deletesBefore + 1);

    await layer.getByRole('button', { name: 'Cleanup issues' }).click();
    await expect(page.getByText('Cleanup failed')).toBeVisible();
    await expect(page.getByText('Deleted chat')).toBeVisible();
    await page.getByRole('button', { name: 'Retry cleanup' }).click();
    await expect(page.getByText('Cleanup pending')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Retry cleanup' })).toHaveCount(0);
    await expect(page.getByText('Beta chat')).toHaveCount(0);

    // Reload starts closed; the per-subject record restores the selected conversation.
    await page.reload();
    await expect(layerRegion(page)).toBeHidden();
    await expect(page.getByRole('button', { name: 'Ask Stylist' })).toBeVisible();
    await page.getByRole('button', { name: 'Ask Stylist' }).click();
    await expect(page.getByRole('heading', { level: 3, name: 'Gamma chat' })).toBeVisible();
  });

  test('New chat is an unsaved draft, its text survives switching, and #528 controls are absent', async ({ page }) => {
    const state = defaultState();
    state.threads[0]!.history = [
      { run_id: '99999999-9999-4999-8999-999999999999', message: { id: 'h1', role: 'user', content: 'What should I wear?' } },
      { run_id: '99999999-9999-4999-8999-999999999999', message: { id: 'h2', role: 'assistant', content: 'A warm coat.' } },
    ];
    await installService(page, state);
    await page.goto('/dashboard');
    await summon(page);
    await expect(page.getByText('A warm coat.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Copy' }).first()).toBeVisible();

    // #528 excluded controls are not rendered at all (not covered, not merely hidden visually).
    await expect(page.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Refresh', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Reload', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Previous', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Next', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'More', exact: true })).toHaveCount(0);
    await expect(page.locator('.aui-branch-picker-root')).toHaveCount(0);
    await expect(page.locator('.aui-user-action-edit')).toHaveCount(0);
    await expect(page.getByText(/branch/i)).toHaveCount(0);
    await expect(page.getByText(/temporarily hidden/)).toHaveCount(0);
    expect(state.requests.filter((request) => request.method === 'POST').length).toBe(0);

    // New chat: official welcome/suggestions, no request, fresh draft in memory only.
    const postsBefore = state.requests.filter((request) => request.method === 'POST').length;
    await layerRegion(page).getByRole('button', { name: 'New chat' }).click();
    await expect(page.getByRole('heading', { level: 3, name: 'New chat' })).toBeVisible();
    await expect(page.getByText('How can I help you today?')).toBeVisible();
    const composer = page.getByRole('textbox', { name: 'Message input' });
    await composer.fill('unsent draft words');
    expect(state.requests.filter((request) => request.method === 'POST').length).toBe(postsBefore);

    await page.getByRole('button', { name: /^Alpha chat/ }).click();
    await expect(page.getByRole('heading', { level: 3, name: 'Alpha chat' })).toBeVisible();
    await layerRegion(page).getByRole('button', { name: 'New chat' }).click();
    await expect(page.getByRole('textbox', { name: 'Message input' })).toHaveValue('unsent draft words');

    // Only the bounded per-subject session record is in localStorage: no title,
    // transcript, signed URL or draft text.
    const storage = await page.evaluate(() => {
      const keys = Object.keys(localStorage).filter((key) => key.startsWith('anywear-chat'));
      return {
        keys,
        values: keys.map((key) => localStorage.getItem(key) ?? ''),
      };
    });
    expect(storage.keys).toHaveLength(1);
    expect(storage.keys[0]).toMatch(/^anywear-chat:v4:[A-Za-z0-9_-]+:test-user-id$/);
    const parsed = JSON.parse(storage.values[0]!) as Record<string, unknown>;
    expect(Object.keys(parsed).sort()).toEqual(['pointers', 'selectedThreadId', 'thinkingVisible']);
    const serialized = storage.values[0]!;
    expect(serialized).not.toContain('A warm coat.');
    expect(serialized).not.toContain('Alpha chat');
    expect(serialized).not.toContain('unsent draft words');
    expect(serialized).not.toContain('http');
  });

  test('legacy anywear-chat pointer is server-verified; durableRunId only when latest_run matches; turnId never', async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem('anywear-chat', JSON.stringify({
        state: {
          thinkingVisible: true,
          threadId: '11111111-1111-4111-8111-111111111111',
          durableRunId: '33333333-3333-4333-8333-333333333333',
          turnId: 'legacy-turn-id',
        },
        version: 3,
      }));
    });
    const state = defaultState();
    state.threads[0]!.latestRun = { run_id: RUN_A, status: 'running', terminal: false };
    await installService(page, state);
    await page.goto('/dashboard');
    await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();

    await expect.poll(async () => page.evaluate(() => localStorage.getItem('anywear-chat'))).toBeNull();
    const stored = await page.evaluate(() => {
      const key = Object.keys(localStorage).find((candidate) => candidate.startsWith('anywear-chat:v4:'));
      return key === undefined ? null : JSON.parse(localStorage.getItem(key) ?? '{}');
    });
    expect(stored.selectedThreadId).toBe(THREAD_A);
    expect(stored.pointers[THREAD_A].durableRunId).toBe(RUN_A);
    expect(stored.pointers[THREAD_A].turnId).toBeNull();
  });

  test('capability absent keeps the delivered single-thread /stylist route and top-row link', async ({ page }) => {
    const state = defaultState();
    await installService(page, state, CHAT_CAPABILITIES);
    await page.goto('/dashboard');
    await expect(page.getByRole('link', { name: 'Ask Stylist', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Ask Stylist' })).toHaveCount(0);
    await page.getByRole('link', { name: 'Ask Stylist', exact: true }).click();
    await expect(page).toHaveURL(/\/stylist$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Stylist' })).toBeAttached();
    expect(state.requests.filter((request) => request.path === '/chat/threads')).toHaveLength(0);
  });
});

test.describe('phone 390×844 — touch/coarse/no-hover bottom layer', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 1 });

  test('near-full-height layer, 44px header controls, inert Workbench, HistoryView/Back and resize continuity', async ({ page }) => {
    const state = defaultState();
    await installService(page, state);
    await page.goto('/dashboard');
    await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();
    expect(await page.evaluate(() => ({
      coarse: matchMedia('(any-pointer: coarse)').matches,
      noHover: matchMedia('(hover: none)').matches,
    }))).toEqual({ coarse: true, noHover: true });

    // The launcher floats above the Workbench bottom bar.
    const launcher = page.getByRole('button', { name: 'Ask Stylist' });
    const launcherBox = await boxOf(launcher);
    const nav = page.getByRole('navigation', { name: 'Mobile navigation' });
    const navBox = await boxOf(nav);
    expect(launcherBox.y + launcherBox.height).toBeLessThanOrEqual(navBox.y + 1);
    await expect(page.getByRole('link', { name: 'Ask Stylist', exact: true })).toHaveCount(0);

    await launcher.click();
    const layer = layerRegion(page);
    await expect(layer).toBeVisible();
    await expect(page.getByRole('heading', { level: 3, name: 'Alpha chat' })).toBeVisible();

    // Starts at 4dvh, bottom-anchored, rounded at the top, leaves the top row above it.
    const layerBox = await boxOf(layer);
    expect(layerBox.y).toBeCloseTo(844 * 0.04, 0);
    expect(layerBox.height).toBeCloseTo(844 - 844 * 0.04, 0);
    expect(layerBox.x).toBeCloseTo(0, 0);
    expect(layerBox.width).toBeCloseTo(390, 0);
    expect(await layer.evaluate((element) => parseFloat(getComputedStyle(element).borderTopLeftRadius))).toBeGreaterThan(0);
    await expect(page.getByTestId('shell-top-row')).toBeVisible();
    await expect(layer.locator('nav[aria-label="Mobile navigation"]')).toHaveCount(0);

    // Phone Workbench is inert; its scroll position is untouched.
    expect(await page.locator('[data-slot="workbench-shell"]').getAttribute('inert')).not.toBeNull();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    const scrollOwners = await page.evaluate(() => {
      const layerElement = document.querySelector('[data-slot="stylist-layer"]');
      const viewport = layerElement?.querySelector('[data-slot="aui_thread-viewport"]');
      return {
        layerOverflow: layerElement === null ? null : getComputedStyle(layerElement).overflowY,
        threadOverflow: viewport === null || viewport === undefined ? null : getComputedStyle(viewport).overflowY,
      };
    });
    expect(scrollOwners.layerOverflow).toBe('hidden');
    expect(scrollOwners.threadOverflow).toMatch(/auto|scroll/);

    // Header controls are real 44×44 targets; the context chip is display-only.
    const header = layer.locator('[data-slot="stylist-layer-header"]');
    for (const name of ['History', 'Minimize', 'Dismiss']) {
      const box = await boxOf(header.getByRole('button', { name }));
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.height).toBeGreaterThanOrEqual(44);
    }
    const newChatBox = await boxOf(header.getByRole('button', { name: 'New chat' }));
    expect(newChatBox.width).toBeGreaterThanOrEqual(44);
    expect(newChatBox.height).toBeGreaterThanOrEqual(44);
    await expect(page.getByText('Future context hook · …')).toBeVisible();

    // HistoryView inside the same layer: Back to chat, New chat, rows, cleanup footer.
    await header.getByRole('button', { name: 'History' }).click();
    await expect(page.getByRole('button', { name: 'Back to chat', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Cleanup issues' })).toBeVisible();
    await expect(page.getByText('Future context hook · …')).toBeVisible();
    await expect(layer.getByRole('button', { name: /^Beta chat/ })).toBeVisible();
    await page.getByRole('button', { name: 'Back to chat', exact: true }).click();
    await expect(page.getByRole('heading', { level: 3, name: 'Alpha chat' })).toBeVisible();

    // Selecting a row from the phone history returns to that conversation.
    await header.getByRole('button', { name: 'History' }).click();
    await layer.getByRole('button', { name: /^Beta chat/ }).click();
    await expect(page.getByRole('heading', { level: 3, name: 'Beta chat' })).toBeVisible();

    // Resize continuity across 768 preserves selection and the unsent composer draft.
    const composer = page.getByRole('textbox', { name: 'Message input' });
    await composer.fill('draft survives resize');
    await page.setViewportSize({ width: 1024, height: 800 });
    await expect.poll(async () => (await boxOf(layer)).width).toBeCloseTo(800, 0);
    await expect.poll(async () => (await boxOf(layer)).x).toBeCloseTo(208, 0);
    await expect(page.getByRole('heading', { level: 3, name: 'Beta chat' })).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Message input' })).toHaveValue('draft survives resize');
    const historyBox = await boxOf(page.locator('[data-slot="stylist-history-surface"]'));
    expect(historyBox.width).toBeCloseTo(272, 0);

    await page.setViewportSize({ width: 390, height: 844 });
    await expect.poll(async () => (await boxOf(layer)).y).toBeCloseTo(844 * 0.04, 0);
    await expect(page.getByRole('textbox', { name: 'Message input' })).toHaveValue('draft survives resize');
    await expect(page.getByRole('heading', { level: 3, name: 'Beta chat' })).toBeVisible();

    // Escape order: phone history first, then the layer dismissal; the Workbench never loses its route.
    await header.getByRole('button', { name: 'History' }).click();
    await expect(page.getByRole('button', { name: 'Back to chat', exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('heading', { level: 3, name: 'Beta chat' })).toBeVisible();
    await expect(layer).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(layer).toBeHidden();
    await expect(page.getByRole('button', { name: 'Ask Stylist' })).toBeVisible();
    await expect(page).toHaveURL(/\/dashboard$/);
  });

  test('open Delete chat Dialog and inline rename survive crossing 768 px', async ({ page }) => {
    const state = defaultState();
    await installService(page, state);
    await page.goto('/dashboard');
    await summon(page);
    await expect(page.getByRole('heading', { level: 3, name: 'Alpha chat' })).toBeVisible();
    await layerRegion(page).getByRole('button', { name: 'History' }).click();
    await expect(page.getByRole('button', { name: 'Back to chat', exact: true })).toBeVisible();

    await openRowMenu(page, 'Beta chat');
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);

    await openRowMenu(page, 'Alpha chat');
    await page.getByRole('menuitem', { name: 'Rename' }).click();
    const input = page.getByRole('textbox', { name: 'Chat title' });
    await input.fill('Renamed during resize');
    await page.setViewportSize({ width: 1024, height: 800 });
    await expect(page.getByRole('textbox', { name: 'Chat title' })).toHaveValue('Renamed during resize');
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByRole('textbox', { name: 'Chat title' })).toHaveValue('Renamed during resize');
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(page.getByRole('textbox', { name: 'Chat title' })).toHaveCount(0);
  });
});

test.describe('phone-width fine pointer geometry check', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: false, isMobile: false, deviceScaleFactor: 1 });

  test('the width decides the bottom layer even when the pointer is fine', async ({ page }) => {
    const state = defaultState();
    await installService(page, state);
    await page.goto('/dashboard');
    expect(await page.evaluate(() => matchMedia('(any-pointer: fine)').matches)).toBe(true);
    await summon(page);
    const layer = layerRegion(page);
    const box = await boxOf(layer);
    expect(box.y).toBeCloseTo(844 * 0.04, 0);
    expect(box.x).toBeCloseTo(0, 0);
    expect(box.width).toBeCloseTo(390, 0);
    const header = layer.locator('[data-slot="stylist-layer-header"]');
    for (const name of ['History', 'Minimize', 'Dismiss']) {
      const control = await boxOf(header.getByRole('button', { name }));
      expect(control.width).toBeGreaterThanOrEqual(44);
      expect(control.height).toBeGreaterThanOrEqual(44);
    }
    await expect(page.getByRole('textbox', { name: 'Message input' })).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
});
