import { test, expect, type Locator, type Page } from '@playwright/test';
import { mockAmplifySession } from './auth-session';
import {
  CHAT_CAPABILITIES,
  expectOnlyMockedCalls,
  mockClientBoundaries,
  mockFittingRoom,
} from './mock-boundaries';
import { WEATHER_CURRENT_FIXTURE } from './fixtures';
import { MOCK_CHAT_V4_KEY } from './stylist-layer-harness';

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
  detailNotFound?: string[];
  listHasMore?: boolean;
  onDetailRequest?: (threadId: string) => void;
  onHistoryRequest?: (threadId: string) => Promise<number | void> | number | void;
  onRetryRequest?: () => Promise<void> | void;
  completeCleanupOnRetry?: boolean;
  wardrobeItems?: unknown[];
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
        const after = url.searchParams.get('after');
        if (state.listHasMore === true) {
          return json(after === null
            ? { threads: state.threads.map(summaryOf), next_cursor: 'cursor-1' }
            : { threads: [], next_cursor: null });
        }
        return json({ threads: state.threads.map(summaryOf), next_cursor: null });
      }
      const threadMatch = /^\/chat\/threads\/([^/]+)$/.exec(path);
      if (threadMatch !== null) {
        state.onDetailRequest?.(threadMatch[1]!);
        if (state.detailNotFound?.includes(threadMatch[1]!) === true) {
          return json({ error: 'not_found' }, 404);
        }
        const found = state.threads.find((thread) => thread.id === threadMatch[1]);
        return found === undefined ? json({ error: 'not_found' }, 404) : json({ thread: summaryOf(found) });
      }
      const historyMatch = /^\/chat\/threads\/([^/]+)\/messages$/.exec(path);
      if (historyMatch !== null) {
        const gate = state.onHistoryRequest === undefined ? undefined : await state.onHistoryRequest(historyMatch[1]!);
        if (gate === 404) return json({ error: 'not_found' }, 404);
        const found = state.threads.find((thread) => thread.id === historyMatch[1]);
        return json({
          thread_id: historyMatch[1],
          messages: found?.history ?? [],
          next_cursor: null,
        });
      }
      const runEventsMatch = /^\/chat\/runs\/([^/]+)\/events$/.exec(path);
      if (runEventsMatch !== null) {
        const accept = request.headers().accept ?? '';
        if (accept.includes('text/event-stream')) {
          return route.fulfill({ status: 200, contentType: 'text/event-stream', body: '' });
        }
        return json({
          replacement: { version: 1, kind: 'ordinary', target: null },
          run_id: runEventsMatch[1],
          status: 'succeeded',
          terminal: true,
          last_seq: 0,
          events: [],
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
      if (path === '/wardrobe') return json(state.wardrobeItems ?? []);
      if (path === '/wardrobe/categories') return json({ categories: [] });
      const wardrobeItemMatch = /^\/wardrobe\/items\/([^/]+)$/.exec(path);
      if (wardrobeItemMatch !== null) {
        const item = (state.wardrobeItems ?? []).find(
          (candidate) => (candidate as { id?: string }).id === wardrobeItemMatch[1],
        );
        return item === undefined ? json({ error: 'not_found' }, 404) : json(item);
      }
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
        if (state.onRetryRequest !== undefined) await state.onRetryRequest();
        const receipt = {
          thread_id: retryMatch[1],
          deleted_at: todayIso(),
          cleanup: { state: 'pending_cleanup', retryable: false, next_retry_at: todayIso() },
        };
        state.deletions = state.completeCleanupOnRetry === true ? [] : [receipt];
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

const CAPABILITY_NOTICE = '[data-slot="chat-capability-notice"]';

const NOTICE_ROUTES = [
  { path: '/dashboard', heading: 'Today' },
  { path: '/wardrobe', heading: 'Wardrobe' },
  { path: '/fitting-room', heading: 'Fitting Rooms' },
  { path: '/settings', heading: 'Settings' },
  { path: '/settings/account', heading: 'Account information' },
] as const;

/** No Thread, composer, launcher, layer or old single-thread UI is mounted. */
async function expectNoChatSurface(page: Page) {
  await expect(page.getByRole('link', { name: 'Ask Stylist', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Ask Stylist', exact: true })).toHaveCount(0);
  await expect(page.locator('[data-slot="stylist-launcher"]')).toHaveCount(0);
  await expect(page.locator('[data-slot="stylist-layer"]')).toHaveCount(0);
  await expect(page.locator('[data-slot="aui_thread-viewport"]')).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: 'Message input', exact: true })).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 1, name: 'Stylist', exact: true })).toHaveCount(0);
}

interface MeasuredControl {
  readonly tag: string;
  readonly label: string;
  readonly width: number;
  readonly height: number;
}

/** Every visible interactive control inside one scope (layer, dialog, menu). */
async function visibleControls(scope: Locator): Promise<MeasuredControl[]> {
  return scope.evaluate((root) => [...root.querySelectorAll<HTMLElement>(
    'button, input, textarea, select, a[href], [role="button"], [role="menuitem"]',
  )].flatMap((element) => {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    if (rect.width === 0 || rect.height === 0 || style.visibility === 'hidden' || style.display === 'none') return [];
    if (element.closest('[hidden]') !== null) return [];
    if (element.closest('.sr-only, [aria-hidden="true"]') !== null) return [];
    return [{
      tag: element.tagName.toLowerCase(),
      label: (element.getAttribute('aria-label') ?? element.textContent ?? element.getAttribute('name') ?? '')
        .trim().replace(/\s+/g, ' ').slice(0, 60),
      width: rect.width,
      height: rect.height,
    }];
  }));
}

async function expectPhoneControls(scope: Locator, context: string): Promise<void> {
  const controls = await visibleControls(scope);
  expect(controls.length, `${context}: there are visible controls`).toBeGreaterThan(0);
  const undersized = controls.filter((control) => control.width < 43.5 || control.height < 43.5);
  expect(undersized, `${context}: every visible phone control is at least 44×44`).toEqual([]);
  expect(await scope.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    `${context}: no page-level horizontal overflow`).toBe(true);
}

async function expectNoWithdrawnControls(scope: Locator, context: string): Promise<void> {
  for (const name of ['Edit', 'Refresh', 'Reload', 'Previous', 'Next', 'More', 'Undo', 'Rollback', 'View original']) {
    await expect(scope.getByRole('button', { name, exact: true }), `${context}: no withdrawn ${name}`).toHaveCount(0);
  }
  await expect(scope.getByRole('button', { name: /branch/i }), `${context}: no branch action`).toHaveCount(0);
  await expect(scope.locator('.aui-branch-picker-root'), `${context}: no branch picker`).toHaveCount(0);
  await expect(scope.locator('.aui-user-action-edit'), `${context}: no earlier-user edit`).toHaveCount(0);
  await expect(scope.getByText('Export as Markdown'), `${context}: no export reveal`).toHaveCount(0);
  await expect(scope.getByText(/temporarily hidden|view original|rollback|undo/i),
    `${context}: no rollback/view-original reveal`).toHaveCount(0);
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
    await page.getByRole('button', { name: 'Toggle Sidebar' }).focus();
    await page.keyboard.press('Enter');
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

    // With the conversations capability serving, `/stylist` is not a route:
    // no redirect, shell, guard notice or chat surface appears there.
    await page.goto('/stylist');
    await expect(page).toHaveURL(/\/stylist$/);
    await expect(page.locator('main')).toHaveCount(0);
    await expect(page.locator('nav')).toHaveCount(0);
    await expect(page.locator(CAPABILITY_NOTICE)).toHaveCount(0);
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
    await expect(dialog).toContainText('Delete this chat?');
    for (const copy of [
      'Beta chat',
      'will be removed from your chats on all your signed-in devices and can’t be reopened.',
      'Messages and reply history are removed from AnyWear’s chat records.',
      'Limited internal safety and audit records may be kept.',
      'Uploaded images, wardrobe items and actions that already completed are not deleted or undone.',
      'If cleanup doesn’t finish, a notice with Retry will appear in Chats.',
    ]) {
      await expect(dialog).toContainText(copy);
    }
    await expect(dialog).not.toContainText('permanently erased');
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
    expect(storage.keys[0]).toMatch(/^anywear-chat:v5:[A-Za-z0-9_-]+:test-user-id$/);
    const parsed = JSON.parse(storage.values[0]!) as Record<string, unknown>;
    expect(Object.keys(parsed).sort()).toEqual(['pointers', 'selectedThreadId', 'thinkingVisible']);
    const serialized = storage.values[0]!;
    expect(serialized).not.toContain('A warm coat.');
    expect(serialized).not.toContain('Alpha chat');
    expect(serialized).not.toContain('unsent draft words');
    expect(serialized).not.toContain('http');
  });

  test('the one-way v4→v5 upgrade drops old chat selection/pointers while preserving thinkingVisible and auth', async ({ page }) => {
    const LEGACY_RUN = '44444444-4444-4444-8444-444444444444';
    await page.addInitScript(({ v4Key }) => {
      localStorage.setItem('anywear-chat', JSON.stringify({
        state: {
          thinkingVisible: true,
          threadId: '11111111-1111-4111-8111-111111111111',
          durableRunId: '44444444-4444-4444-8444-444444444444',
          turnId: 'legacy-turn-id',
        },
        version: 3,
      }));
      localStorage.setItem(v4Key, JSON.stringify({
        thinkingVisible: false,
        selectedThreadId: '11111111-1111-4111-8111-111111111111',
        pointers: {
          '11111111-1111-4111-8111-111111111111': {
            durableRunId: '44444444-4444-4444-8444-444444444444',
            turnId: 'legacy-turn-id',
          },
        },
      }));
    }, { v4Key: MOCK_CHAT_V4_KEY });
    const state = defaultState();
    state.threads[0]!.latestRun = { run_id: RUN_A, status: 'succeeded', terminal: true };
    state.threads[0]!.history = [{
      run_id: RUN_A,
      message: { id: `history:${RUN_A}:0`, role: 'assistant', content: 'Earlier reply.' },
    }];
    await installService(page, state);
    await page.goto('/dashboard');
    await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();
    const authBefore = await page.evaluate(() => Object.fromEntries(
      Object.keys(localStorage)
        .filter((key) => key.startsWith('CognitoIdentityServiceProvider.'))
        .map((key) => [key, localStorage.getItem(key)]),
    ));

    // Both old records are removed, and the upgrade adopts neither pointer:
    // no server read is made for the legacy thread or its durable run.
    await expect.poll(async () => page.evaluate(() => localStorage.getItem('anywear-chat'))).toBeNull();
    await expect.poll(async () => page.evaluate((key) => localStorage.getItem(key), MOCK_CHAT_V4_KEY)).toBeNull();
    expect(state.requests.filter((request) => request.path === `/chat/threads/${THREAD_A}`)).toHaveLength(0);
    expect(state.requests.filter((request) => request.path === `/chat/threads/${THREAD_A}/messages`)).toHaveLength(0);
    const stored = await page.evaluate(() => {
      const key = Object.keys(localStorage).find((candidate) => candidate.startsWith('anywear-chat:v5:'));
      return key === undefined ? null : JSON.parse(localStorage.getItem(key) ?? '{}');
    });
    expect(stored.thinkingVisible).toBe(false);
    expect(stored.selectedThreadId).toBeNull();
    expect(stored.pointers).toEqual({});
    expect(await page.evaluate(() => Object.fromEntries(
      Object.keys(localStorage)
        .filter((key) => key.startsWith('CognitoIdentityServiceProvider.'))
        .map((key) => [key, localStorage.getItem(key)]),
    ))).toEqual(authBefore);
    expect(Object.keys(authBefore).length).toBeGreaterThan(0);

    // Selecting the chat afterwards uses the server list/detail, and the
    // durable pointer comes only from the server's latest_run (RUN_A), never
    // from the legacy RUN id or turn id.
    await page.getByRole('button', { name: 'Ask Stylist' }).click();
    await expect(page.locator('[data-slot="stylist-layer"]')).toBeVisible();
    await expect(page.getByRole('heading', { level: 3, name: 'Alpha chat' })).toBeVisible();
    await expect.poll(async () => page.evaluate(() => {
      const key = Object.keys(localStorage).find((candidate) => candidate.startsWith('anywear-chat:v5:'));
      return key === undefined ? null : JSON.parse(localStorage.getItem(key) ?? '{}').selectedThreadId;
    })).toBe(THREAD_A);
    const opened = await page.evaluate(() => {
      const key = Object.keys(localStorage).find((candidate) => candidate.startsWith('anywear-chat:v5:'));
      return key === undefined ? null : JSON.parse(localStorage.getItem(key) ?? '{}');
    });
    expect(opened.pointers[THREAD_A].durableRunId).toBe(RUN_A);
    expect(opened.pointers[THREAD_A].durableRunId).not.toBe(LEGACY_RUN);
    expect(opened.pointers[THREAD_A].turnId).toBeNull();
  });

  test('capability absent shows the inline non-chat notice on Workbench and /stylist is simply unmatched', async ({ page }) => {
    const state = defaultState();
    await installService(page, state, CHAT_CAPABILITIES);
    await page.goto('/dashboard');
    await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();
    const notice = page.locator(CAPABILITY_NOTICE);
    await expect(notice).toHaveAttribute('data-state', 'unavailable');
    await expect(notice.getByText('Stylist is unavailable', { exact: true })).toBeVisible();
    await expect(notice.getByRole('button', { name: 'Refresh', exact: true })).toBeVisible();
    await expectNoChatSurface(page);
    await page.keyboard.press('Control+/');
    await expect(page.locator('[data-slot="stylist-layer"]')).toHaveCount(0);
    await expect(page).toHaveURL(/\/dashboard$/);

    // Removing the route means `/stylist` is not a guard page either: it lands
    // on the normal empty unmatched-route result in every capability state.
    await page.goto('/stylist');
    await expect(page).toHaveURL(/\/stylist$/);
    await expect(page.locator('main')).toHaveCount(0);
    await expect(page.locator('nav')).toHaveCount(0);
    await expect(page.locator(CAPABILITY_NOTICE)).toHaveCount(0);
    await expect(page.getByText('Stylist is unavailable')).toHaveCount(0);
    await expect(page.getByText('Checking Stylist…')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Refresh', exact: true })).toHaveCount(0);
    await expect(page.getByRole('heading', { level: 1, name: 'Stylist', exact: true })).toHaveCount(0);
    await expect(page.getByRole('textbox', { name: 'Message input', exact: true })).toHaveCount(0);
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
    await expect.poll(async () => (await boxOf(layer)).width).toBeCloseTo(752, 0);
    await expect.poll(async () => (await boxOf(layer)).x).toBeCloseTo(256, 0);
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

  test('open Delete chat Dialog and inline rename survive crossing 768 px in both directions', async ({ page }) => {
    const state = defaultState();
    await installService(page, state);
    await page.goto('/dashboard');
    await summon(page);
    await expect(page.getByRole('heading', { level: 3, name: 'Alpha chat' })).toBeVisible();
    const beforeResize = await page.evaluate(() => ({ href: location.href, length: history.length }));
    const deletesBefore = state.requests.filter((request) => request.method === 'DELETE').length;
    await layerRegion(page).getByRole('button', { name: 'History' }).click();
    await expect(page.getByRole('button', { name: 'Back to chat', exact: true })).toBeVisible();

    await openRowMenu(page, 'Beta chat');
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('Delete this chat?');
    await page.setViewportSize({ width: 1024, height: 800 });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('Delete this chat?');
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('Beta chat');
    await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(state.requests.filter((request) => request.method === 'DELETE').length).toBe(deletesBefore);
    await page.waitForTimeout(250);

    await layerRegion(page).getByRole('button', { name: 'History' }).click();
    await expect(page.getByRole('button', { name: 'Back to chat', exact: true })).toBeVisible();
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
    await expect(page.getByRole('button', { name: 'Back to chat', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Back to chat', exact: true }).click();
    await expect(page.getByRole('heading', { level: 3, name: 'Alpha chat' })).toBeVisible();
    expect(await page.evaluate(() => ({ href: location.href, length: history.length }))).toEqual(beforeResize);
    expect(state.requests.some((request) => request.path.includes('/cancel'))).toBe(false);
  });
});

test.describe('phone-width fine pointer geometry check', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: false, isMobile: false, deviceScaleFactor: 1 });

  test('the width decides the bottom layer even when the pointer is fine', async ({ page }) => {
    const state = defaultState();
    state.listHasMore = true;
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
    await expectPhoneControls(layer, 'fine-pointer phone chat view');
    await layer.getByRole('button', { name: 'History' }).click();
    await expect(page.getByRole('button', { name: 'Back to chat', exact: true })).toBeVisible();
    await expectPhoneControls(layer, 'fine-pointer phone history view');
  });
});

test.describe('acceptance — phone 390×844 controls and delete notice', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 1 });
  const DELETED_ID = '55555555-5555-4555-8555-555555555555';

  test('every visible phone layer control is a 44×44 target across chat, history, rename, cleanup and dialog states', async ({ page }) => {
    const state = defaultState();
    state.listHasMore = true;
    state.deletions = [{
      thread_id: DELETED_ID,
      deleted_at: todayIso(),
      cleanup: { state: 'failed', retryable: true, next_retry_at: todayIso() },
    }];
    state.threads[0]!.history = [
      { run_id: '66666666-6666-4666-8666-666666666666', message: { id: 'h-u', role: 'user', content: 'What should I wear?' } },
      { run_id: '66666666-6666-4666-8666-666666666666', message: { id: 'h-a', role: 'assistant', content: 'A warm coat.' } },
    ];
    await installService(page, state);
    await page.goto('/dashboard');
    await summon(page);
    const layer = layerRegion(page);
    await expect(page.getByText('A warm coat.')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole('button', { name: 'Copy', exact: true }).first()).toBeVisible();
    await expectPhoneControls(layer, 'phone chat view');
    await expectNoWithdrawnControls(layer, 'phone chat view');

    await layer.getByRole('button', { name: 'History' }).click();
    await expect(page.getByRole('button', { name: 'Back to chat', exact: true })).toBeVisible();
    await expect(layer.getByRole('button', { name: 'Show more' })).toBeVisible();
    await expectPhoneControls(layer, 'phone history view');
    // The row ellipsis is visible without hover on phone.
    const ellipsis = layer.getByRole('button', { name: 'Chat actions for Beta chat' });
    await expect(ellipsis).toBeVisible();
    expect(await ellipsis.evaluate((element) => getComputedStyle(element).opacity)).toBe('1');
    await expectNoWithdrawnControls(layer, 'phone history view');

    await ellipsis.click();
    const menu = page.getByRole('menu');
    await expect(menu).toBeVisible();
    await page.waitForTimeout(300);
    const menuItemBoxes = await visibleControls(menu);
    expect(menuItemBoxes.length).toBeGreaterThanOrEqual(2);
    expect(menuItemBoxes.filter((box) => box.width < 43.5 || box.height < 43.5)).toEqual([]);
    await page.getByRole('menuitem', { name: 'Rename' }).click();
    const renameInput = page.getByRole('textbox', { name: 'Chat title' });
    await expect(renameInput).toBeVisible();
    expect((await boxOf(renameInput)).height).toBeGreaterThanOrEqual(44);
    await expectPhoneControls(layer, 'phone inline rename');
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(renameInput).toHaveCount(0);

    await layer.getByRole('button', { name: 'Cleanup issues' }).click();
    await expect(page.getByText('Cleanup failed')).toBeVisible();
    await expect(layer.getByRole('button', { name: 'Retry cleanup' })).toBeVisible();
    await expectPhoneControls(layer, 'phone cleanup issues receipt');
    await layer.getByRole('button', { name: 'Cleanup issues' }).click();
    await expect(page.getByText('Cleanup failed')).toHaveCount(0);

    await openRowMenu(page, 'Beta chat');
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('Delete this chat?');
    await page.waitForTimeout(300);
    await expectPhoneControls(dialog, 'phone Delete chat dialog');
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toHaveCount(0);
    await expectPhoneControls(layer, 'phone history view after dialog');
  });

  test('phone delete-success notice stays visible after the selected chat is deleted', async ({ page }) => {
    const state = defaultState();
    await installService(page, state);
    await page.goto('/dashboard');
    await summon(page);
    await expect(page.getByRole('heading', { level: 3, name: 'Alpha chat' })).toBeVisible();
    const layer = layerRegion(page);

    // Select Beta from the phone history, open its menu and delete it.
    await layer.getByRole('button', { name: 'History' }).click();
    await expect(page.getByRole('button', { name: 'Back to chat', exact: true })).toBeVisible();
    await layer.getByRole('button', { name: /^Beta chat/ }).click();
    await expect(page.getByRole('heading', { level: 3, name: 'Beta chat' })).toBeVisible();
    await layer.getByRole('button', { name: 'History' }).click();
    await openRowMenu(page, 'Beta chat');
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete chat' }).click();

    const notice = layer.getByText('Chat deleted. Uploaded images and wardrobe items were not deleted.');
    await expect(notice).toBeVisible({ timeout: 15_000 });
    // The phone history view has closed (next selection is shown) yet the notice remains.
    await expect(page.getByRole('button', { name: 'Back to chat', exact: true })).toHaveCount(0);
    await expect(page.getByRole('heading', { level: 3, name: 'Alpha chat' })).toBeVisible();
    await page.waitForTimeout(250);
    await expect(notice).toBeVisible();
    await expect(page.getByRole('region', { name: 'Stylist' }).getByRole('status').filter({ hasText: 'Chat deleted.' })).toHaveCount(1);
  });

  test('a selected Wardrobe item detail stays selected across summon, conversation switching and New chat', async ({ page }) => {
    const state = defaultState();
    state.wardrobeItems = [wardrobeItem(1)];
    await installService(page, state);
    await page.goto('/wardrobe');
    await expect(page.getByRole('heading', { name: 'Wardrobe', exact: true })).toBeVisible({ timeout: 15_000 });
    await page.getByRole('button', { name: 'View Wardrobe piece 1 details', exact: true }).click();
    await expect(page).toHaveURL(new RegExp('/wardrobe/items/[0-9a-f-]+$'));
    const itemUrl = page.url();
    await expect(page.getByRole('heading', { name: 'Item Details', exact: true })).toBeVisible();
    const nameInput = page.getByRole('textbox', { name: 'Name' });
    await expect(nameInput).toHaveValue('Wardrobe piece 1');
    const before = await page.evaluate(() => ({ href: location.href, length: history.length }));
    await page.evaluate(() => {
      (window as unknown as { __wb?: Element | null }).__wb = document.querySelector('[data-testid="route-region"]');
    });
    const sameWorkbenchRegion = () => page.evaluate(() => (
      (window as unknown as { __wb?: Element | null }).__wb === document.querySelector('[data-testid="route-region"]')
      && (window as unknown as { __wb?: Element | null }).__wb?.isConnected === true
    ));

    await summon(page);
    const layer = layerRegion(page);
    await expect(page.getByRole('heading', { level: 3, name: 'Alpha chat' })).toBeVisible();
    expect(page.url()).toBe(itemUrl);
    await expect(page.getByRole('heading', { name: 'Item Details', exact: true })).toBeVisible();
    await expect(nameInput).toHaveValue('Wardrobe piece 1');
    expect(await sameWorkbenchRegion()).toBe(true);

    await layer.getByRole('button', { name: 'History' }).click();
    await layer.getByRole('button', { name: /^Beta chat/ }).click();
    await expect(page.getByRole('heading', { level: 3, name: 'Beta chat' })).toBeVisible();
    await layer.getByRole('button', { name: 'New chat' }).click();
    await expect(page.getByRole('heading', { level: 3, name: 'New chat' })).toBeVisible();
    expect(page.url()).toBe(itemUrl);
    await expect(page.getByRole('heading', { name: 'Item Details', exact: true })).toBeVisible();
    await expect(nameInput).toHaveValue('Wardrobe piece 1');
    expect(await sameWorkbenchRegion()).toBe(true);
    expect(await page.evaluate(() => ({ href: location.href, length: history.length }))).toEqual(before);
    await layer.getByRole('button', { name: 'Dismiss' }).click();
    await expect(layer).toBeHidden();
    expect(page.url()).toBe(itemUrl);
    await expect(page.getByRole('heading', { name: 'Item Details', exact: true })).toBeVisible();
  });
});

test.describe('acceptance — desktop 1440×900 missing, race, cleanup, focus and scroll evidence', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('row-click detail 404 shows the explicit missing state and never paints another conversation', async ({ page }) => {
    const state = defaultState();
    state.detailNotFound = [THREAD_B];
    state.onDetailRequest = (id) => {
      if (id === THREAD_B) state.threads = state.threads.filter((thread) => thread.id !== THREAD_B);
    };
    await installService(page, state);
    await page.goto('/dashboard');
    await summon(page);
    const layer = layerRegion(page);
    await expect(page.getByRole('heading', { level: 3, name: 'Alpha chat' })).toBeVisible();

    await layer.getByRole('button', { name: /^Beta chat/ }).click();
    await expect(page.getByText('This chat is no longer available.')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText('Loading this chat…')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Back to chats' })).toBeVisible();
    await expect(page.getByRole('heading', { level: 3, name: 'Alpha chat' })).toHaveCount(0);
    await expect(layer.getByRole('button', { name: /^Beta chat/ })).toHaveCount(0);
    const stored = await page.evaluate(() => {
      const key = Object.keys(localStorage).find((candidate) => candidate.startsWith('anywear-chat:v5:'));
      return key === undefined ? null : JSON.parse(localStorage.getItem(key) ?? '{}');
    });
    expect(stored.selectedThreadId).toBeNull();
    expect(stored.pointers[THREAD_B]).toBeUndefined();
  });

  test('a late 404 from the old runtime cannot clear the newly selected conversation', async ({ page }) => {
    const state = defaultState();
    let releaseA!: () => void;
    const gateA = new Promise<void>((resolve) => { releaseA = resolve; });
    let aHistoryReleased = false;
    state.onHistoryRequest = async (id) => {
      if (id !== THREAD_A) return undefined;
      await gateA;
      aHistoryReleased = true;
      return 404;
    };
    await installService(page, state);
    await page.goto('/dashboard');
    await summon(page);
    const layer = layerRegion(page);
    await expect(page.getByRole('heading', { level: 3, name: 'Alpha chat' })).toBeVisible();
    await expect.poll(() => state.requests.some((request) => request.path === `/chat/threads/${THREAD_A}/messages`))
      .toBe(true);

    // Select B while A's runtime history read is still pending, then let A's read answer 404.
    await layer.getByRole('button', { name: /^Beta chat/ }).click();
    await expect(page.getByRole('heading', { level: 3, name: 'Beta chat' })).toBeVisible();
    releaseA();
    await expect.poll(() => aHistoryReleased).toBe(true);
    await page.waitForTimeout(400);
    await expect(page.getByRole('heading', { level: 3, name: 'Beta chat' })).toBeVisible();
    await expect(page.getByText('This chat is no longer available.')).toHaveCount(0);
    await expect(layer.getByRole('button', { name: /^Beta chat/ })).toBeVisible();
  });

  test('Cleanup failed → Retry cleanup → the issue disappears only after the retry succeeds', async ({ page }) => {
    const state = defaultState();
    state.deleteCleanupState = 'failed';
    let releaseRetry!: () => void;
    const retryGate = new Promise<void>((resolve) => { releaseRetry = resolve; });
    state.onRetryRequest = () => retryGate;
    state.completeCleanupOnRetry = true;
    await installService(page, state);
    await page.goto('/dashboard');
    await summon(page);
    const layer = layerRegion(page);
    await expect(page.getByRole('heading', { level: 3, name: 'Alpha chat' })).toBeVisible();

    await openRowMenu(page, 'Beta chat');
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Delete chat' }).click();
    await expect(page.getByText('Chat deleted. Uploaded images and wardrobe items were not deleted.')).toBeVisible();
    await layer.getByRole('button', { name: 'Cleanup issues' }).click();
    await expect(page.getByText('Cleanup failed')).toBeVisible();
    const deletionReadsBefore = state.requests.filter((request) => request.method === 'GET' && request.path === '/chat/deletions').length;
    const retriesBefore = state.requests.filter((request) => request.method === 'POST' && request.path.includes('/retry')).length;

    await layer.getByRole('button', { name: 'Retry cleanup' }).click();
    await expect.poll(() => state.requests.filter((request) => request.method === 'POST' && request.path.includes('/retry')).length)
      .toBe(retriesBefore + 1);
    // While the retry is in flight the failed receipt is still shown — no premature removal.
    await page.waitForTimeout(200);
    await expect(page.getByText('Cleanup failed')).toBeVisible();
    await expect(page.getByText('Deleted chat')).toBeVisible();
    releaseRetry();
    await expect(page.getByText('Deleted chat')).toHaveCount(0, { timeout: 15_000 });
    await expect(page.getByText('Cleanup failed')).toHaveCount(0);
    await expect.poll(() => state.requests.filter((request) => request.method === 'GET' && request.path === '/chat/deletions').length)
      .toBeGreaterThan(deletionReadsBefore);
    await expect(page.getByText('No cleanup issues')).toBeVisible();
  });
});

function wardrobeItem(index: number) {
  const id = `77000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
  return {
    id,
    ownerId: 'test-user-id',
    name: `Wardrobe piece ${index}`,
    category: 'Top',
    images: [{ imageId: `image-${id}`, url: `https://example.com/${id}.jpg`, view: null, isPrimary: true }],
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
  };
}

test.describe('acceptance — Workbench state retention and desktop scroll/focus', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('Wardrobe view selection, document scroll and DOM survive summon, conversation switching and New chat', async ({ page }) => {
    const state = defaultState();
    state.wardrobeItems = Array.from({ length: 24 }, (_, index) => wardrobeItem(index + 1));
    await installService(page, state);
    await page.goto('/wardrobe');
    await expect(page.getByRole('heading', { name: 'Wardrobe', exact: true })).toBeVisible({ timeout: 15_000 });
    const storageTab = page.getByRole('tab', { name: 'Storage Box' });
    await storageTab.click();
    await expect(storageTab).toHaveAttribute('aria-selected', 'true');
    await page.evaluate(() => window.scrollTo(0, 350));
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
    const scrollBefore = await page.evaluate(() => window.scrollY);
    const before = await page.evaluate(() => ({ href: location.href, length: history.length }));
    await page.evaluate(() => {
      (window as unknown as { __wb?: Element | null }).__wb = document.querySelector('[data-testid="route-region"]');
    });

    await summon(page);
    await expect(page.getByRole('heading', { level: 3, name: 'Alpha chat' })).toBeVisible();
    expect(await page.evaluate(() => window.scrollY)).toBe(scrollBefore);
    await expect(storageTab).toHaveAttribute('aria-selected', 'true');
    expect(await page.evaluate(() => (
      (window as unknown as { __wb?: Element | null }).__wb === document.querySelector('[data-testid="route-region"]')
      && (window as unknown as { __wb?: Element | null }).__wb?.isConnected === true
    ))).toBe(true);

    await page.getByRole('button', { name: /^Beta chat/ }).click();
    await expect(page.getByRole('heading', { level: 3, name: 'Beta chat' })).toBeVisible();
    await page.getByRole('button', { name: 'New chat', exact: true }).click();
    await expect(page.getByRole('heading', { level: 3, name: 'New chat' })).toBeVisible();
    await page.getByRole('button', { name: /^Alpha chat/ }).click();
    await expect(page.getByRole('heading', { level: 3, name: 'Alpha chat' })).toBeVisible();
    expect(await page.evaluate(() => window.scrollY)).toBe(scrollBefore);
    expect(await page.evaluate(() => ({ href: location.href, length: history.length }))).toEqual(before);
    await expect(storageTab).toHaveAttribute('aria-selected', 'true');

    // A Workbench control behind the non-modal window changes state; the layer stays open.
    await page.getByRole('tab', { name: 'Active' }).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('tab', { name: 'Active' })).toHaveAttribute('aria-selected', 'true');
    await expect(layerRegion(page)).toBeVisible();
    await expect(page.getByRole('heading', { level: 3, name: 'Alpha chat' })).toBeVisible();
    const scrollAfterWorkbenchAction = await page.evaluate(() => window.scrollY);

    await page.getByRole('button', { name: 'Dismiss' }).click();
    await expect(layerRegion(page)).toBeHidden();
    expect(await page.evaluate(() => window.scrollY)).toBe(scrollAfterWorkbenchAction);
  });

  test('Fitting Room prompt draft and switch state survive summon, conversation switching and New chat', async ({ page }) => {
    const state = defaultState();
    state.wardrobeItems = [wardrobeItem(1), wardrobeItem(2)];
    await installService(page, state);
    await page.goto('/fitting-room');
    await expect(page.getByRole('heading', { level: 1, name: 'Fitting Rooms', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Start try-on', exact: true }).click();
    await expect(page).toHaveURL(/\/fitting-room\/wizard$/);
    await expect(page.getByRole('heading', { level: 1, name: 'Default Fitting Room', exact: true })).toBeVisible({ timeout: 15_000 });
    const prompt = page.getByLabel('Describe optional style preferences');
    await prompt.fill('unsaved fitting room draft');
    const trySwitch = page.getByRole('switch', { name: 'Try it on now (1 credit)' });
    await expect(trySwitch).toBeChecked();
    await trySwitch.click();
    await expect(trySwitch).not.toBeChecked();
    const before = await page.evaluate(() => ({ href: location.href, length: history.length }));
    await page.evaluate(() => {
      (window as unknown as { __wb?: Element | null }).__wb = document.querySelector('[data-testid="route-region"]');
    });

    await summon(page);
    await expect(page.getByRole('heading', { level: 3, name: 'Alpha chat' })).toBeVisible();
    await expect(prompt).toHaveValue('unsaved fitting room draft');
    await expect(trySwitch).not.toBeChecked();
    await page.getByRole('button', { name: /^Beta chat/ }).click();
    await expect(page.getByRole('heading', { level: 3, name: 'Beta chat' })).toBeVisible();
    await page.getByRole('button', { name: 'New chat', exact: true }).click();
    await expect(page.getByRole('heading', { level: 3, name: 'New chat' })).toBeVisible();
    await page.getByRole('button', { name: /^Alpha chat/ }).click();
    await expect(page.getByRole('heading', { level: 3, name: 'Alpha chat' })).toBeVisible();
    await expect(prompt).toHaveValue('unsaved fitting room draft');
    await expect(trySwitch).not.toBeChecked();
    expect(await page.evaluate(() => ({ href: location.href, length: history.length }))).toEqual(before);
    expect(await page.evaluate(() => (
      (window as unknown as { __wb?: Element | null }).__wb === document.querySelector('[data-testid="route-region"]')
      && (window as unknown as { __wb?: Element | null }).__wb?.isConnected === true
    ))).toBe(true);
    await page.getByRole('button', { name: 'Dismiss' }).click();
    await expect(layerRegion(page)).toBeHidden();
    await expect(prompt).toHaveValue('unsaved fitting room draft');
  });

  test('Escape performs one step in order (menu → Dialog → inline rename → layer) and restores focus; desktop is non-modal', async ({ page }) => {
    const state = defaultState();
    await installService(page, state);
    await page.goto('/dashboard');
    await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();
    await page.keyboard.press('Control+/');
    const layer = layerRegion(page);
    await expect(layer).toBeVisible();
    await expect(page.getByRole('heading', { level: 3, name: 'Alpha chat' })).toBeVisible();
    await expect.poll(() => page.evaluate(() => (
      document.querySelector('[data-slot="stylist-layer"]')?.contains(document.activeElement) === true
    ))).toBe(true);

    // 1. the transient row menu closes first; the layer stays summoned.
    await openRowMenu(page, 'Alpha chat');
    await expect(page.getByRole('menu')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('menu')).toHaveCount(0);
    await expect(layer).toBeVisible();

    // 2. the official Dialog closes next; no DELETE.
    await openRowMenu(page, 'Alpha chat');
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(layer).toBeVisible();
    expect(state.requests.some((request) => request.method === 'DELETE')).toBe(false);

    // 3. inline rename cancels without PATCH; focus returns to the row action.
    await openRowMenu(page, 'Alpha chat');
    await page.getByRole('menuitem', { name: 'Rename' }).click();
    const renameInput = page.getByRole('textbox', { name: 'Chat title' });
    await expect(renameInput).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(renameInput).toHaveCount(0);
    await expect(layer).toBeVisible();
    expect(state.requests.some((request) => request.method === 'PATCH')).toBe(false);
    await expect(page.getByRole('button', { name: 'Chat actions for Alpha chat' })).toBeFocused();

    // 5. desktop Escape dismisses only with focus inside the layer; focus returns to the launcher.
    await page.locator('[data-slot="stylist-layer"] h2').focus();
    await page.keyboard.press('Escape');
    await expect(layer).toBeHidden();
    const launcher = page.getByRole('button', { name: 'Ask Stylist' });
    await expect(launcher).toBeVisible();
    await expect(launcher).toBeFocused();
    await expect(page).toHaveURL(/\/dashboard$/);

    // Minimize returns focus to the pill; reopening/selecting lands focus in the layer heading.
    await page.keyboard.press('Control+/');
    await expect(layer).toBeVisible();
    await page.getByRole('button', { name: 'Minimize' }).click();
    await expect(layer).toBeHidden();
    const pill = page.getByRole('button', { name: /^Stylist/ });
    await expect(pill).toBeVisible();
    await expect(pill).toBeFocused();
    await pill.click();
    await expect(layer).toBeVisible();
    await page.getByRole('button', { name: /^Beta chat/ }).click();
    await expect(page.getByRole('heading', { level: 3, name: 'Beta chat' })).toBeVisible();
    await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute('data-slot') === 'conversation-title'))
      .toBe(true);
  });

  test('desktop Workbench document scroll, history column and Thread viewport scroll independently', async ({ page }) => {
    const state = defaultState();
    state.wardrobeItems = Array.from({ length: 24 }, (_, index) => wardrobeItem(index + 1));
    state.listHasMore = true;
    state.threads = [
      state.threads[0]!,
      state.threads[1]!,
      ...Array.from({ length: 28 }, (_, index) => ({
        id: `78000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
        title: `Extra chat ${index + 1}`,
        lastActivity: yesterdayIso(),
      })),
    ];
    state.threads[0]!.history = Array.from({ length: 22 }, (_, index) => ({
      run_id: `79000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
      message: { id: `h-${index}`, role: 'assistant', content: `History paragraph ${index + 1}.` },
    }));
    await installService(page, state);
    await page.goto('/wardrobe');
    await expect(page.getByRole('heading', { name: 'Wardrobe', exact: true })).toBeVisible({ timeout: 15_000 });
    await page.evaluate(() => window.scrollTo(0, 240));
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
    const docScroll = await page.evaluate(() => window.scrollY);

    await summon(page);
    const layer = layerRegion(page);
    await expect(page.getByRole('heading', { level: 3, name: 'Alpha chat' })).toBeVisible();
    await expect(page.getByText('History paragraph 22.', { exact: true })).toBeVisible({ timeout: 15_000 });
    const scrollGeometry = await page.evaluate(() => {
      const historyList = document.querySelector('[data-slot="chat-directory-list"]');
      const threadViewport = document.querySelector('[data-slot="aui_thread-viewport"]');
      const doc = document.documentElement;
      return {
        documentScrollable: doc.scrollHeight > window.innerHeight,
        historyScrollable: historyList instanceof HTMLElement && historyList.scrollHeight > historyList.clientHeight,
        threadScrollable: threadViewport instanceof HTMLElement && threadViewport.scrollHeight > threadViewport.clientHeight,
        historyOwns: historyList instanceof HTMLElement && getComputedStyle(historyList).overflowY,
        threadOwns: threadViewport instanceof HTMLElement && getComputedStyle(threadViewport).overflowY,
      };
    });
    expect(scrollGeometry.documentScrollable).toBe(true);
    expect(scrollGeometry.historyScrollable).toBe(true);
    expect(scrollGeometry.threadScrollable).toBe(true);
    expect(scrollGeometry.historyOwns).toMatch(/auto|scroll/);
    expect(scrollGeometry.threadOwns).toMatch(/auto|scroll/);
    const initialLayerScrolls = await page.evaluate(() => ({
      history: (document.querySelector('[data-slot="chat-directory-list"]') as HTMLElement | null)?.scrollTop ?? 0,
      thread: (document.querySelector('[data-slot="aui_thread-viewport"]') as HTMLElement | null)?.scrollTop ?? 0,
    }));

    // Scrolling inside the layer does not move the Workbench document or the sibling scroller.
    await page.evaluate(() => {
      const historyList = document.querySelector('[data-slot="chat-directory-list"]') as HTMLElement | null;
      if (historyList) historyList.scrollTop = 140;
    });
    const afterHistory = await page.evaluate(() => ({
      doc: window.scrollY,
      history: (document.querySelector('[data-slot="chat-directory-list"]') as HTMLElement | null)?.scrollTop ?? 0,
      thread: (document.querySelector('[data-slot="aui_thread-viewport"]') as HTMLElement | null)?.scrollTop ?? 0,
    }));
    expect(afterHistory.doc).toBe(docScroll);
    expect(afterHistory.history).toBeGreaterThan(0);
    expect(afterHistory.thread).toBe(initialLayerScrolls.thread);
    const threadViewport = page.locator('[data-slot="aui_thread-viewport"]');
    await threadViewport.hover();
    await page.mouse.wheel(0, -320);
    await expect.poll(async () => threadViewport.evaluate((element) => element.scrollTop))
      .toBeLessThan(initialLayerScrolls.thread);
    const afterThread = await page.evaluate(() => ({
      doc: window.scrollY,
      history: (document.querySelector('[data-slot="chat-directory-list"]') as HTMLElement | null)?.scrollTop ?? 0,
      thread: (document.querySelector('[data-slot="aui_thread-viewport"]') as HTMLElement | null)?.scrollTop ?? 0,
    }));
    expect(afterThread.doc).toBe(docScroll);
    expect(afterThread.history).toBe(afterHistory.history);
    expect(afterThread.thread).not.toBe(initialLayerScrolls.thread);
    await page.getByRole('button', { name: 'Dismiss' }).click();
    await expect(layer).toBeHidden();
    expect(await page.evaluate(() => window.scrollY)).toBe(docScroll);
  });
});

test.describe('acceptance — phone one scroller, no bottom bar, composer/IME clearance', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 1 });

  test('one vertical scroller per phone view and the composer stays above a shortened IME viewport', async ({ page }) => {
    const state = defaultState();
    state.listHasMore = true;
    state.threads = [
      state.threads[0]!,
      state.threads[1]!,
      ...Array.from({ length: 24 }, (_, index) => ({
        id: `7b000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
        title: `Phone chat ${index + 1}`,
        lastActivity: yesterdayIso(),
      })),
    ];
    state.threads[0]!.history = Array.from({ length: 22 }, (_, index) => ({
      run_id: `7a000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
      message: { id: `p-${index}`, role: 'assistant', content: `Phone history paragraph ${index + 1}.` },
    }));
    await installService(page, state);
    await page.goto('/dashboard');
    await summon(page);
    const layer = layerRegion(page);
    await expect(page.getByText('Phone history paragraph 22.', { exact: true })).toBeVisible({ timeout: 15_000 });
    const scrollers = () => page.evaluate(() => [...document.querySelectorAll(
      '[data-slot="stylist-layer"] *',
    )].flatMap((element) => {
      if (!(element instanceof HTMLElement)) return [];
      const style = getComputedStyle(element);
      if (!/(auto|scroll)/.test(style.overflowY)) return [];
      if (element.scrollHeight <= element.clientHeight + 1) return [];
      return [{ slot: element.getAttribute('data-slot'), className: element.className.slice(0, 80).toString() }];
    }));
    const chatScrollers = await scrollers();
    expect(chatScrollers).toHaveLength(1);
    expect(chatScrollers[0]?.slot).toBe('aui_thread-viewport');
    await expect(layer.locator('nav[aria-label="Mobile navigation"]')).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

    const input = page.getByRole('textbox', { name: 'Message input', exact: true });
    await expect(input).toBeInViewport({ ratio: 1 });
    const footerGeometry = await page.evaluate(() => {
      const footer = document.querySelector('.aui-thread-viewport-footer');
      const box = footer?.getBoundingClientRect();
      return { bottom: box?.bottom ?? 0, innerHeight: window.innerHeight };
    });
    expect(footerGeometry.bottom).toBeLessThanOrEqual(footerGeometry.innerHeight);

    // Simulate an IME/dynamic viewport shrink: the phone layer follows 4dvh and the composer stays fully visible.
    await page.setViewportSize({ width: 390, height: 480 });
    await expect.poll(async () => (await boxOf(layer)).y).toBeCloseTo(480 * 0.04, 0);
    await expect(input).toBeInViewport({ ratio: 1 });
    const shrunk = await page.evaluate(() => {
      const footer = document.querySelector('.aui-thread-viewport-footer');
      const box = footer?.getBoundingClientRect();
      return {
        bottom: box?.bottom ?? 0,
        innerHeight: window.innerHeight,
        horizontalOverflow: document.documentElement.scrollWidth > window.innerWidth,
      };
    });
    expect(shrunk.bottom).toBeLessThanOrEqual(shrunk.innerHeight);
    expect(shrunk.horizontalOverflow).toBe(false);
    expect((await scrollers()).length).toBe(1);
    await page.setViewportSize({ width: 390, height: 844 });
    await expect.poll(async () => (await boxOf(layer)).y).toBeCloseTo(844 * 0.04, 0);

    await layer.getByRole('button', { name: 'History' }).click();
    await expect(page.getByRole('button', { name: 'Back to chat', exact: true })).toBeVisible();
    const historyScrollers = await scrollers();
    expect(historyScrollers).toHaveLength(1);
    expect(historyScrollers[0]?.slot).toBe('chat-directory-list');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
});

test.describe('acceptance — inline capability notice on ordinary Workbench routes and no /stylist route', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('/stylist is unmatched with no shell, capability notice or chat request for enabled, disabled and pending capabilities', async ({ page }) => {
    const state = defaultState();
    await installService(page, state);
    let mode: 'enabled' | 'disabled' | 'pending' = 'enabled';
    let releasePending!: () => void;
    const pendingGate = new Promise<void>((resolve) => { releasePending = resolve; });
    await page.route('http://localhost:3000/chat/capabilities', async (route) => {
      if (mode === 'pending') await pendingGate;
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(mode === 'disabled'
          ? { ...CHAT_CAPABILITIES, conversations: { version: 1, enabled: false } }
          : CONVERSATIONS_CAPABILITIES),
      });
    });

    for (const nextMode of ['enabled', 'disabled', 'pending'] as const) {
      mode = nextMode;
      await page.goto('/stylist');
      await page.waitForTimeout(100);
      await expect(page, nextMode).toHaveURL(/\/stylist$/);
      await expect(page.locator('main')).toHaveCount(0);
      await expect(page.locator('nav')).toHaveCount(0);
      await expect(page.getByRole('heading')).toHaveCount(0);
      await expect(page.locator(CAPABILITY_NOTICE)).toHaveCount(0);
      await expect(page.getByText('Stylist is unavailable')).toHaveCount(0);
      await expect(page.getByText('Checking Stylist…')).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Refresh', exact: true })).toHaveCount(0);
      await expect(page.getByRole('textbox', { name: 'Message input', exact: true })).toHaveCount(0);
    }
    expect(state.requests.filter((request) => request.path.startsWith('/chat/'))).toEqual([]);
    releasePending();
  });

  test('a delayed capability shows a non-chat checking notice on every ordinary Workbench route, which stays usable with no chat surface or request', async ({ page }) => {
    const state = defaultState();
    const releases: Array<() => void> = [];
    await installService(page, state);
    await page.route('http://localhost:3000/chat/capabilities', async (route) => {
      await new Promise<void>((resolve) => { releases.push(resolve); });
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(CONVERSATIONS_CAPABILITIES),
      });
    });

    for (const route of NOTICE_ROUTES) {
      await page.goto(route.path);
      const notice = page.locator(CAPABILITY_NOTICE);
      await expect(notice, route.path).toHaveAttribute('data-state', 'checking');
      await expect(notice.getByText('Checking Stylist…', { exact: true })).toBeVisible();
      await expect(page.getByRole('heading', { name: route.heading, exact: true })).toBeVisible();
      await expect(notice.getByRole('button', { name: 'Refresh', exact: true })).toHaveCount(0);
      await expectNoChatSurface(page);
      await expect(page.getByRole('button', { name: 'Toggle Sidebar' })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), route.path).toBe(true);
      expect(releases.length, route.path).toBeGreaterThan(0);
      releases.shift()?.();
      await expect(notice).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Ask Stylist', exact: true })).toBeVisible();
      await expect(page).toHaveURL(new RegExp(`${route.path}$`));
    }

    // Workbench controls work while the capability is still pending.
    await page.goto('/dashboard');
    const notice = page.locator(CAPABILITY_NOTICE);
    await expect(notice).toHaveAttribute('data-state', 'checking');
    await page.getByRole('navigation', { name: 'Primary navigation' })
      .getByRole('link', { name: 'Wardrobe', exact: true }).click();
    await expect(page).toHaveURL(/\/wardrobe$/);
    await expect(page.getByRole('heading', { name: 'Wardrobe', exact: true })).toBeVisible();
    await expect(notice).toHaveAttribute('data-state', 'checking');
    await expectNoChatSurface(page);
    expect(releases.length).toBeGreaterThan(0);
    releases.shift()?.();
    await expect(notice).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Ask Stylist', exact: true })).toBeVisible();
    await expect(page).toHaveURL(/\/wardrobe$/);
    expect(state.requests.filter((request) => request.path.startsWith('/chat/') && request.path !== '/chat/capabilities'))
      .toEqual([]);
  });

  test('absent, false, unsupported, network and 5xx capabilities show the unavailable notice; Workbench stays usable and Refresh re-reads to enable on the same route', async ({ page }) => {
    const state = defaultState();
    await installService(page, state);
    let mode: 'absent' | 'false' | 'unsupported' | 'network' | '500' | 'enabled' = 'absent';
    let capabilityReads = 0;
    let enabledGate: Promise<void> | null = null;
    await page.route('http://localhost:3000/chat/capabilities', async (route) => {
      capabilityReads += 1;
      if (mode === 'network') return route.abort('failed');
      if (mode === '500') return route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"internal"}' });
      if (mode === 'enabled' && enabledGate !== null) await enabledGate;
      const body = mode === 'absent'
        ? CHAT_CAPABILITIES
        : mode === 'false'
          ? { ...CHAT_CAPABILITIES, conversations: { version: 1, enabled: false } }
          : mode === 'unsupported'
            ? { ...CHAT_CAPABILITIES, conversations: { version: 2, enabled: true } }
            : CONVERSATIONS_CAPABILITIES;
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    });

    const notice = page.locator(CAPABILITY_NOTICE);
    for (const nextMode of ['absent', 'false', 'unsupported', 'network', '500'] as const) {
      mode = nextMode;
      await page.goto('/dashboard');
      await expect(notice, nextMode).toHaveAttribute('data-state', 'unavailable');
      await expect(notice.getByText('Stylist is unavailable', { exact: true })).toBeVisible();
      await expect(notice.getByRole('button', { name: 'Refresh', exact: true })).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();
      await expectNoChatSurface(page);
      await expect(page.getByRole('button', { name: 'Toggle Sidebar' })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), nextMode).toBe(true);
    }
    expect(state.requests.filter((request) => request.path.startsWith('/chat/') && request.path !== '/chat/capabilities'))
      .toEqual([]);

    // Workbench navigation and Ctrl+/ remain usable with the notice visible.
    mode = 'absent';
    await page.goto('/dashboard');
    await expect(notice).toHaveAttribute('data-state', 'unavailable');
    await page.getByRole('navigation', { name: 'Primary navigation' })
      .getByRole('link', { name: 'Wardrobe', exact: true }).click();
    await expect(page).toHaveURL(/\/wardrobe$/);
    await expect(page.getByRole('heading', { name: 'Wardrobe', exact: true })).toBeVisible();
    await expect(notice).toHaveAttribute('data-state', 'unavailable');
    await page.keyboard.press('Control+/');
    await expect(page.locator('[data-slot="stylist-layer"]')).toHaveCount(0);
    await expect(page).toHaveURL(/\/wardrobe$/);

    // The re-read is a loading/checking state, then enables the launcher on the same route without navigation.
    let releaseEnabled!: () => void;
    enabledGate = new Promise<void>((resolve) => { releaseEnabled = resolve; });
    mode = 'enabled';
    const readsBefore = capabilityReads;
    await notice.getByRole('button', { name: 'Refresh', exact: true }).click();
    await expect.poll(() => capabilityReads).toBeGreaterThan(readsBefore);
    await expect(notice).toHaveAttribute('data-state', 'checking');
    await expect(notice.getByText('Checking Stylist…', { exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Wardrobe', exact: true })).toBeVisible();
    await expectNoChatSurface(page);
    await expect(page).toHaveURL(/\/wardrobe$/);
    releaseEnabled();
    enabledGate = null;
    await expect(notice).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Ask Stylist', exact: true })).toBeVisible();
    await expect(page).toHaveURL(/\/wardrobe$/);
  });

  test('losing the capability after enabling shows the unavailable notice on the current Workbench route, unmounts the launcher/layer, and keeps Workbench usable', async ({ page }) => {
    const state = defaultState();
    await installService(page, state);
    let enabled = true;
    await page.route('http://localhost:3000/chat/capabilities', (route) => route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(enabled
        ? CONVERSATIONS_CAPABILITIES
        : { ...CHAT_CAPABILITIES, conversations: { version: 1, enabled: false } }),
    }));

    await page.goto('/dashboard');
    await expect(page.getByRole('button', { name: 'Ask Stylist', exact: true })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();
    const notice = page.locator(CAPABILITY_NOTICE);
    await expect(notice).toHaveCount(0);
    await page.getByRole('button', { name: 'Ask Stylist', exact: true }).click();
    await expect(layerRegion(page)).toBeVisible();
    await expect(page.getByRole('heading', { level: 3, name: 'Alpha chat' })).toBeVisible();

    // The initial read has settled (the launcher/layer are visible), so this
    // focus starts a fresh read for the changed capability.
    enabled = false;
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(notice).toHaveAttribute('data-state', 'unavailable');
    await expect(notice.getByText('Stylist is unavailable', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Ask Stylist', exact: true })).toHaveCount(0);
    await expect(page.locator('[data-slot="stylist-layer"]')).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();
    await expect(page).toHaveURL(/\/dashboard$/);
    await expectNoChatSurface(page);

    await page.getByRole('navigation', { name: 'Primary navigation' })
      .getByRole('link', { name: 'Wardrobe', exact: true }).click();
    await expect(page).toHaveURL(/\/wardrobe$/);
    await expect(page.getByRole('heading', { name: 'Wardrobe', exact: true })).toBeVisible();
    await expect(notice).toHaveAttribute('data-state', 'unavailable');
    await expect(notice.getByRole('button', { name: 'Refresh', exact: true })).toBeVisible();
    await page.keyboard.press('Control+/');
    await expect(page.locator('[data-slot="stylist-layer"]')).toHaveCount(0);

    // With capability disabled, `/stylist` is still the normal unmatched path.
    await page.goto('/stylist');
    await expect(page).toHaveURL(/\/stylist$/);
    await expect(page.locator('main')).toHaveCount(0);
    await expect(page.locator('nav')).toHaveCount(0);
    await expect(page.locator(CAPABILITY_NOTICE)).toHaveCount(0);
    await expect(page.getByText('Stylist is unavailable')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Refresh', exact: true })).toHaveCount(0);
    await expect(page.locator('[data-slot="stylist-layer"]')).toHaveCount(0);
  });

  test('the unavailable notice fits every ordinary signed-in Workbench route without horizontal overflow', async ({ page }) => {
    await installService(page, defaultState(), CHAT_CAPABILITIES);
    for (const route of NOTICE_ROUTES) {
      await page.goto(route.path);
      const notice = page.locator(CAPABILITY_NOTICE);
      await expect(notice, route.path).toHaveAttribute('data-state', 'unavailable');
      await expect(notice.getByText('Stylist is unavailable', { exact: true })).toBeVisible();
      await expect(notice.getByRole('button', { name: 'Refresh', exact: true })).toBeVisible();
      await expect(page.getByRole('heading', { name: route.heading, exact: true })).toBeVisible();
      await expectNoChatSurface(page);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), route.path).toBe(true);
      const box = await boxOf(notice);
      expect(box.x, route.path).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width, route.path).toBeLessThanOrEqual(1440);
    }
  });
});

test.describe('phone 390×844 — inline capability notice on ordinary Workbench routes', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 1 });

  test('a delayed capability shows a checking notice on every ordinary phone route; the bottom bar stays usable and enables the launcher there', async ({ page }) => {
    const state = defaultState();
    const releases: Array<() => void> = [];
    await installService(page, state);
    await page.route('http://localhost:3000/chat/capabilities', async (route) => {
      await new Promise<void>((resolve) => { releases.push(resolve); });
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(CONVERSATIONS_CAPABILITIES),
      });
    });

    for (const route of NOTICE_ROUTES) {
      await page.goto(route.path);
      const notice = page.locator(CAPABILITY_NOTICE);
      await expect(notice, route.path).toHaveAttribute('data-state', 'checking');
      await expect(notice.getByText('Checking Stylist…', { exact: true })).toBeVisible();
      await expect(page.getByRole('heading', { name: route.heading, exact: true })).toBeVisible();
      await expectNoChatSurface(page);
      await expect(page.getByRole('navigation', { name: 'Mobile navigation' })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), route.path).toBe(true);
      const box = await boxOf(notice);
      expect(box.x, route.path).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width, route.path).toBeLessThanOrEqual(390);
      expect(releases.length, route.path).toBeGreaterThan(0);
      releases.shift()?.();
      await expect(notice).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Ask Stylist', exact: true })).toBeVisible();
      await expect(page).toHaveURL(new RegExp(`${route.path}$`));
    }

    // The phone bottom bar is usable while the capability is still pending.
    await page.goto('/dashboard');
    const notice = page.locator(CAPABILITY_NOTICE);
    await expect(notice).toHaveAttribute('data-state', 'checking');
    await page.getByRole('navigation', { name: 'Mobile navigation' })
      .getByRole('link', { name: 'Wardrobe', exact: true }).click();
    await expect(page).toHaveURL(/\/wardrobe$/);
    await expect(page.getByRole('heading', { name: 'Wardrobe', exact: true })).toBeVisible();
    await expect(notice).toHaveAttribute('data-state', 'checking');
    await expectNoChatSurface(page);
    expect(releases.length).toBeGreaterThan(0);
    releases.shift()?.();
    await expect(notice).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Ask Stylist', exact: true })).toBeVisible();
    await expect(page).toHaveURL(/\/wardrobe$/);
    expect(state.requests.filter((request) => request.path.startsWith('/chat/') && request.path !== '/chat/capabilities'))
      .toEqual([]);
  });

  test('every ordinary phone route fits the unavailable notice with a >=44px Refresh; absent/false/unsupported/network/5xx all stay honest and Refresh enables', async ({ page }) => {
    const state = defaultState();
    await installService(page, state);
    let mode: 'absent' | 'false' | 'unsupported' | 'network' | '500' | 'enabled' = 'absent';
    await page.route('http://localhost:3000/chat/capabilities', (route) => {
      if (mode === 'network') return route.abort('failed');
      if (mode === '500') return route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"internal"}' });
      const body = mode === 'absent'
        ? CHAT_CAPABILITIES
        : mode === 'false'
          ? { ...CHAT_CAPABILITIES, conversations: { version: 1, enabled: false } }
          : mode === 'unsupported'
            ? { ...CHAT_CAPABILITIES, conversations: { version: 2, enabled: true } }
            : CONVERSATIONS_CAPABILITIES;
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    });
    const notice = page.locator(CAPABILITY_NOTICE);
    const refresh = notice.getByRole('button', { name: 'Refresh', exact: true });

    for (const nextMode of ['absent', 'false', 'unsupported', 'network', '500'] as const) {
      mode = nextMode;
      await page.goto('/dashboard');
      await expect(notice, nextMode).toHaveAttribute('data-state', 'unavailable');
      await expect(notice.getByText('Stylist is unavailable', { exact: true })).toBeVisible();
      await expect(refresh).toBeVisible();
      const refreshBox = await boxOf(refresh);
      expect(refreshBox.width, nextMode).toBeGreaterThanOrEqual(43.5);
      expect(refreshBox.height, nextMode).toBeGreaterThanOrEqual(43.5);
      await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();
      await expectNoChatSurface(page);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), nextMode).toBe(true);
    }
    expect(state.requests.filter((request) => request.path.startsWith('/chat/') && request.path !== '/chat/capabilities'))
      .toEqual([]);

    mode = 'absent';
    for (const route of NOTICE_ROUTES) {
      await page.goto(route.path);
      await expect(notice, route.path).toHaveAttribute('data-state', 'unavailable');
      await expect(page.getByRole('heading', { name: route.heading, exact: true })).toBeVisible();
      await expect(refresh).toBeVisible();
      const refreshBox = await boxOf(refresh);
      expect(refreshBox.width, route.path).toBeGreaterThanOrEqual(43.5);
      expect(refreshBox.height, route.path).toBeGreaterThanOrEqual(43.5);
      await expectNoChatSurface(page);
      await expect(page.getByRole('navigation', { name: 'Mobile navigation' })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), route.path).toBe(true);
      const box = await boxOf(notice);
      expect(box.x, route.path).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width, route.path).toBeLessThanOrEqual(390);
    }

    // Refresh on the current route enables the floating launcher without navigation.
    mode = 'enabled';
    await refresh.click();
    await expect(notice).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Ask Stylist', exact: true })).toBeVisible();
    await expect(page).toHaveURL(/\/settings\/account$/);
  });
});

test.describe('acceptance — desktop window resize and Maximize/Restore', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('left-edge grip resize, keyboard and drag, Maximize/Restore, clamping, phone non-applicability and memory-only state', async ({ page }) => {
    const state = defaultState();
    await installService(page, state);
    await page.goto('/dashboard');
    await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();
    await summon(page);
    const layer = layerRegion(page);
    await expect(page.getByRole('heading', { level: 3, name: 'Alpha chat' })).toBeVisible();
    const width = async () => (await boxOf(layer)).width;
    expect(await width()).toBeCloseTo(800, 0);
    const composer = page.getByRole('textbox', { name: 'Message input', exact: true });
    await composer.fill('resize draft');

    const grip = layer.getByRole('separator', { name: 'Resize Stylist window', exact: true });
    await expect(grip).toBeVisible();
    await expect(grip).toHaveAttribute('aria-orientation', 'vertical');
    await expect(grip).toHaveAttribute('aria-valuemin', '640');
    await expect(grip).toHaveAttribute('aria-valuenow', '800');
    await expect(grip).toHaveAttribute('aria-valuemax', '1120');

    // Keyboard steps: ArrowLeft widens, ArrowRight narrows by 16px.
    await grip.focus();
    await page.keyboard.press('ArrowLeft');
    await expect.poll(width).toBeCloseTo(816, 0);
    await expect(grip).toHaveAttribute('aria-valuenow', '816');
    await page.keyboard.press('ArrowRight');
    await expect.poll(width).toBeCloseTo(800, 0);

    // Primary pointer drag: capture stays live outside the grip; left widens, right narrows.
    const gripBox = await boxOf(grip);
    const gx = gripBox.x + gripBox.width / 2;
    const gy = gripBox.y + gripBox.height / 2;
    await page.mouse.move(gx, gy);
    await page.mouse.down();
    await page.mouse.move(gx - 80, gy, { steps: 6 });
    await expect.poll(width).toBeCloseTo(880, 0);
    await expect(grip).toHaveAttribute('aria-valuenow', '880');
    await page.mouse.move(gx + 120, gy, { steps: 6 });
    await expect.poll(width).toBeCloseTo(680, 0);
    await page.mouse.up();
    await expect.poll(width).toBeCloseTo(680, 0);
    await expect(composer).toHaveValue('resize draft');

    // Home/End reach the 1440x900 bounds: 640 keeps the 272 history + 368 pane; 1120 leaves a 304 strip.
    await grip.focus();
    await page.keyboard.press('End');
    await expect.poll(width).toBeCloseTo(1120, 0);
    expect((await boxOf(layer)).x).toBeCloseTo(304, 0);
    await page.keyboard.press('Home');
    await expect.poll(width).toBeCloseTo(640, 0);
    expect((await boxOf(layer)).x).toBeCloseTo(784, 0);
    expect((await boxOf(layer.locator('[data-slot="stylist-history-surface"]'))).width).toBeCloseTo(272, 0);
    const paneAtMin = await boxOf(layer.locator('[data-slot="stylist-conversation-pane"]'));
    expect(paneAtMin.width).toBeGreaterThanOrEqual(368);
    for (let index = 0; index < 5; index += 1) await page.keyboard.press('ArrowLeft');
    await expect.poll(width).toBeCloseTo(720, 0);
    await expect(grip).toHaveAttribute('aria-valuenow', '720');

    // The native Maximize/Restore button sits immediately before Minimize.
    const maximizeButton = layer.getByRole('button', { name: 'Maximize Stylist window', exact: true });
    expect(await maximizeButton.evaluate((element) => element.nextElementSibling?.getAttribute('aria-label')))
      .toBe('Minimize');
    await expect(maximizeButton).toHaveAttribute('aria-pressed', 'false');
    await maximizeButton.focus();
    await page.keyboard.press('Enter');
    await expect.poll(width).toBeCloseTo(1120, 0);
    const restoreButton = layer.getByRole('button', { name: 'Restore Stylist window', exact: true });
    await expect(restoreButton).toBeFocused();
    await expect(restoreButton).toHaveAttribute('aria-pressed', 'true');
    await expect(grip).toHaveCount(0);
    expect((await boxOf(layer)).x).toBeCloseTo(304, 0);
    await expect(composer).toHaveValue('resize draft');

    // Space restores the exact prior normal width (720) and keeps focus on the same button.
    await page.keyboard.press('Space');
    await expect.poll(width).toBeCloseTo(720, 0);
    await expect(layer.getByRole('button', { name: 'Maximize Stylist window', exact: true })).toBeFocused();
    await expect(layer.getByRole('button', { name: 'Maximize Stylist window', exact: true }))
      .toHaveAttribute('aria-pressed', 'false');
    await expect(grip).toBeVisible();
    await expect(grip).toHaveAttribute('aria-valuenow', '720');

    // Normal width and the maximized flag survive minimize → reopen and dismiss → reopen.
    await page.keyboard.press('Enter');
    await expect.poll(width).toBeCloseTo(1120, 0);
    await layer.getByRole('button', { name: 'Minimize' }).click();
    const pill = page.locator('[data-slot="stylist-pill"]');
    await expect(pill).toBeVisible();
    await pill.click();
    await expect(layer).toBeVisible();
    await expect.poll(width).toBeCloseTo(1120, 0);
    await expect(layer.getByRole('button', { name: 'Restore Stylist window', exact: true }))
      .toHaveAttribute('aria-pressed', 'true');
    await layer.getByRole('button', { name: 'Dismiss' }).click();
    await expect(layer).toBeHidden();
    await page.getByRole('button', { name: 'Ask Stylist', exact: true }).click();
    await expect(layer).toBeVisible();
    await expect.poll(width).toBeCloseTo(1120, 0);
    await expect(layer.getByRole('button', { name: 'Restore Stylist window', exact: true }))
      .toHaveAttribute('aria-pressed', 'true');

    // Workbench route change via keyboard keeps the layer, selection, draft and maximized state.
    await page.getByRole('navigation', { name: 'Primary navigation' })
      .getByRole('link', { name: 'Wardrobe', exact: true }).focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/wardrobe$/);
    await expect(layer).toBeVisible();
    await expect.poll(width).toBeCloseTo(1120, 0);
    await expect(layer.getByRole('button', { name: 'Restore Stylist window', exact: true }))
      .toHaveAttribute('aria-pressed', 'true');
    await expect(composer).toHaveValue('resize draft');
    await layer.getByRole('button', { name: 'Restore Stylist window', exact: true }).click();
    await expect.poll(width).toBeCloseTo(720, 0);
    await expect(grip).toBeVisible();
    await expect(grip).toHaveAttribute('aria-valuenow', '720');

    // A chosen normal width clamps for the current viewport and returns when the viewport widens again.
    await grip.focus();
    await page.keyboard.press('End');
    await expect.poll(width).toBeCloseTo(1120, 0);
    await page.setViewportSize({ width: 1024, height: 800 });
    await expect.poll(width).toBeCloseTo(752, 0);
    expect((await boxOf(layer)).x).toBeCloseTo(256, 0);
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect.poll(width).toBeCloseTo(1120, 0);
    await page.setViewportSize({ width: 800, height: 600 });
    await expect.poll(width).toBeCloseTo(640, 0);
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect.poll(width).toBeCloseTo(1120, 0);

    // Boundary switch: the phone layer ignores width/maximize state and exposes no desktop controls.
    await page.setViewportSize({ width: 390, height: 844 });
    await expect.poll(width).toBeCloseTo(390, 0);
    expect((await boxOf(layer)).y).toBeCloseTo(844 * 0.04, 0);
    await expect(layer.getByRole('separator', { name: 'Resize Stylist window' })).toHaveCount(0);
    await expect(layer.getByRole('button', { name: /^(Maximize|Restore) Stylist window$/ })).toHaveCount(0);
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect.poll(width).toBeCloseTo(1120, 0);
    await expect(grip).toHaveAttribute('aria-valuenow', '1120');
    await expect(layer.getByRole('button', { name: 'Maximize Stylist window', exact: true }))
      .toHaveAttribute('aria-pressed', 'false');

    // Reload resets the memory-only window state to the 800px normal default, and no width/max field is persisted.
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Wardrobe', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Ask Stylist', exact: true }).click();
    await expect(layer).toBeVisible();
    await expect.poll(width).toBeCloseTo(800, 0);
    await expect(layer.getByRole('button', { name: 'Maximize Stylist window', exact: true }))
      .toHaveAttribute('aria-pressed', 'false');
    const stored = await page.evaluate(() => {
      const key = Object.keys(localStorage).find((candidate) => candidate.startsWith('anywear-chat:v5:'));
      return key === undefined ? null : JSON.parse(localStorage.getItem(key) ?? '{}');
    });
    expect(Object.keys(stored).sort()).toEqual(['pointers', 'selectedThreadId', 'thinkingVisible']);
    expect(JSON.stringify(stored)).not.toMatch(/desktopWidth|desktopMaximized|maximiz|width/i);
    expect(page.url()).not.toMatch(/width|maximiz/i);
  });

  test('outside primary pointerdown minimizes to the pill without cancelling Workbench click/focus; secondary, inside and maximized do not', async ({ page }) => {
    const state = defaultState();
    await installService(page, state);
    await page.goto('/dashboard');
    await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();
    await summon(page);
    const layer = layerRegion(page);
    const width = async () => (await boxOf(layer)).width;

    // Choose the normal width 720 and seed an unsent composer draft.
    const grip = layer.getByRole('separator', { name: 'Resize Stylist window', exact: true });
    await grip.focus();
    await page.keyboard.press('Home');
    for (let index = 0; index < 5; index += 1) await page.keyboard.press('ArrowLeft');
    await expect.poll(width).toBeCloseTo(720, 0);
    const composer = page.getByRole('textbox', { name: 'Message input', exact: true });
    await composer.fill('outside pointer draft');

    const toggle = page.getByRole('button', { name: 'Toggle Sidebar' });
    const sidebar = page.getByRole('navigation', { name: 'Primary navigation' });
    const sidebarWidthBefore = (await boxOf(sidebar)).width;
    await page.evaluate(() => {
      Reflect.set(window, '__outsidePointerPrevented', [] as boolean[]);
      window.addEventListener('pointerdown', (event) => {
        (Reflect.get(window, '__outsidePointerPrevented') as boolean[]).push(event.defaultPrevented);
      });
    });

    await toggle.click();
    const pill = page.locator('[data-slot="stylist-pill"]');
    await expect(pill).toBeVisible();
    await expect(layer).toBeHidden();
    await expect(toggle).toBeFocused();
    expect(await page.evaluate(() => Reflect.get(window, '__outsidePointerPrevented'))).toEqual([false]);
    await expect.poll(async () => (await boxOf(sidebar)).width).toBeLessThan(sidebarWidthBefore - 20);
    await expect(pill).not.toBeFocused();
    await expect(page.getByRole('button', { name: 'Ask Stylist', exact: true })).toHaveCount(0);

    // Reopening restores selection, draft, normal width and maximized=false.
    await pill.click();
    await expect(layer).toBeVisible();
    await expect(page.getByRole('heading', { level: 3, name: 'Alpha chat' })).toBeVisible();
    await expect(composer).toHaveValue('outside pointer draft');
    await expect.poll(width).toBeCloseTo(720, 0);
    await expect(layer.getByRole('button', { name: 'Maximize Stylist window', exact: true }))
      .toHaveAttribute('aria-pressed', 'false');

    // Secondary, non-primary and inside-Stylist pointerdowns never minimize.
    await page.evaluate(() => {
      const target = document.querySelector('[data-testid="route-region"]')!;
      target.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 2, isPrimary: true }));
      target.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, isPrimary: false }));
    });
    await expect(layer).toBeVisible();
    await expect(pill).toHaveCount(0);
    await layer.locator('[data-slot="stylist-layer-header"] h2').click();
    await expect(layer).toBeVisible();

    // While maximized a Workbench pointerdown neither minimizes nor dismisses; the Workbench click still works.
    await layer.getByRole('button', { name: 'Maximize Stylist window', exact: true }).click();
    await expect.poll(width).toBeCloseTo(1120, 0);
    const sidebarWidthMax = (await boxOf(sidebar)).width;
    await toggle.click();
    await expect(layer).toBeVisible();
    await expect.poll(async () => (await boxOf(sidebar)).width).not.toBeCloseTo(sidebarWidthMax, 0);
    await expect.poll(width).toBeCloseTo(1120, 0);
    await expect(page.locator('[data-slot="stylist-pill"]')).toHaveCount(0);
    await layer.getByRole('button', { name: 'Restore Stylist window', exact: true }).click();
    await expect.poll(width).toBeCloseTo(720, 0);
    await expect(composer).toHaveValue('outside pointer draft');
  });
});
