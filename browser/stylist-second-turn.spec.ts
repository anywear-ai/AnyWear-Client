import { test, expect, type Page } from '@playwright/test';
import { mockAmplifySession } from './auth-session';
import {
  CHAT_CAPABILITIES,
  expectOnlyMockedCalls,
  mockClientBoundaries,
  mockFittingRoom,
} from './mock-boundaries';
import { WEATHER_CURRENT_FIXTURE } from './fixtures';
import { waitForCanonicalSettle } from './stylist-layer-harness';

// Issue #517 follow-up — a second ordinary user turn in the summoned Stylist layer.
//
// The #139 delivery closed its own checks without a browser turn after the
// first admitted run. This spec drives the real session layer: open it on an
// empty list (fresh draft), send the first turn through the real AG-UI stream,
// wait for the admitted reply, then submit a second ordinary turn and require
// a second POST /chat and the second reply with no page error / alert.

const CONVERSATIONS_CAPABILITIES = {
  ...CHAT_CAPABILITIES,
  conversations: { version: 1, enabled: true },
};

const ROOM_ID = '99999999-9999-4999-8999-999999999999';

interface StoredThread {
  thread_id: string;
  title: string;
  latest_run: { run_id: string; status: string; terminal: boolean } | null;
}

interface StoredRun {
  run_id: string;
  thread_id: string;
  events: Array<Record<string, unknown>>;
}

interface State {
  threads: StoredThread[];
  runs: Record<string, StoredRun>;
  posts: Array<{ threadId: string; body: Record<string, unknown> }>;
  requests: Array<{ method: string; path: string }>;
}

function json(body: unknown, status = 200): { status: number; contentType: string; body: string } {
  return { status, contentType: 'application/json', body: JSON.stringify(body) };
}

function summary(thread: StoredThread) {
  return {
    thread_id: thread.thread_id,
    title: thread.title,
    title_source: 'auto',
    title_version: 1,
    created_at: new Date().toISOString(),
    last_activity_at: new Date().toISOString(),
    latest_run: thread.latest_run,
  };
}

function event(seq: number, payload: Record<string, unknown>) {
  return { ...payload, metadata: { anywear: { seq } } };
}

function sse(events: readonly Record<string, unknown>[]): {
  status: number;
  contentType: string;
  body: string;
} {
  return {
    status: 200,
    contentType: 'text/event-stream',
    body: events.map((payload) => `data: ${JSON.stringify(payload)}\n\n`).join(''),
  };
}

async function installService(page: Page, state: State) {
  await mockClientBoundaries(page);
  await mockAmplifySession(page);
  await mockFittingRoom(page, { id: ROOM_ID, name: 'Default Fitting Room' });

  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.origin !== 'http://localhost:3000') return;
    state.requests.push({ method: request.method(), path: url.pathname });
  });

  await page.route('http://localhost:3000/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const method = request.method();
    const accept = request.headers().accept ?? '';
    const fulfillJson = (value: unknown, status = 200) => route.fulfill(json(value, status));

    if (path === '/chat/capabilities' && method === 'GET') return fulfillJson(CONVERSATIONS_CAPABILITIES);
    if (path === '/chat/threads' && method === 'GET') {
      return fulfillJson({
        threads: state.threads.map(summary),
        next_cursor: null,
      });
    }
    const historyMatch = /^\/chat\/threads\/([^/]+)\/messages$/.exec(path);
    if (historyMatch !== null && method === 'GET') {
      const threadId = historyMatch[1]!;
      const messages = Object.values(state.runs)
        .filter((run) => run.thread_id === threadId)
        .flatMap((run) => run.events
          .filter((entry) => entry.type === 'TEXT_MESSAGE_CONTENT')
          .map((entry) => ({
            run_id: run.run_id,
            message: { id: `history:${run.run_id}:0`, role: 'assistant', content: entry.delta },
          })));
      return fulfillJson({ thread_id: threadId, messages, next_cursor: null });
    }
    const threadMatch = /^\/chat\/threads\/([^/]+)$/.exec(path);
    if (threadMatch !== null && method === 'GET') {
      const found = state.threads.find((thread) => thread.thread_id === threadMatch[1]);
      return found === undefined ? fulfillJson({ error: 'not_found' }, 404) : fulfillJson({ thread: summary(found) });
    }
    const runEventsMatch = /^\/chat\/runs\/([^/]+)\/events$/.exec(path);
    if (runEventsMatch !== null && method === 'GET') {
      const run = state.runs[runEventsMatch[1]!];
      if (run === undefined) return fulfillJson({ error: 'not_found' }, 404);
      if (accept.includes('text/event-stream')) return route.fulfill(sse(run.events));
      const last = run.events[run.events.length - 1];
      return fulfillJson({
        run_id: run.run_id,
        status: 'succeeded',
        terminal: true,
        last_seq: last?.metadata && typeof last.metadata === 'object'
          ? ((last.metadata as { anywear?: { seq?: number } }).anywear?.seq ?? 0)
          : 0,
        events: run.events.map((payload, index) => ({
          seq: index + 1,
          kind: String(payload.type),
          payload,
        })),
        replacement: { version: 1, kind: 'ordinary', target: null },
      });
    }
    if (path === '/chat' && method === 'POST') {
      const body = JSON.parse(request.postData() ?? '{}') as {
        threadId?: string;
        messages?: Array<{ role?: string; content?: unknown }>;
      };
      const threadId = String(body.threadId);
      const firstUser = (body.messages ?? []).find((message) => message.role === 'user');
      const firstText = typeof firstUser?.content === 'string'
        ? firstUser.content
        : JSON.stringify(firstUser?.content ?? '');
      const index = state.posts.length + 1;
      const runId = `22222222-2222-4222-8222-22222222222${index}`;
      state.posts.push({ threadId, body: body as Record<string, unknown> });
      const events = [
        event(1, { type: 'RUN_STARTED', threadId, runId: `${runId}#1` }),
        event(2, { type: 'TEXT_MESSAGE_START', messageId: `m${index}`, role: 'assistant' }),
        event(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: `m${index}`, delta: `Reply ${index}.` }),
        event(4, { type: 'TEXT_MESSAGE_END', messageId: `m${index}` }),
        event(5, {
          type: 'RUN_FINISHED',
          threadId,
          runId: `${runId}#1`,
          outcome: { type: 'success' },
        }),
      ];
      state.runs[runId] = { run_id: runId, thread_id: threadId, events };
      const existing = state.threads.find((thread) => thread.thread_id === threadId);
      if (existing === undefined) {
        state.threads.push({
          thread_id: threadId,
          title: firstText.slice(0, 60) || 'New chat',
          latest_run: { run_id: runId, status: 'succeeded', terminal: true },
        });
      } else {
        existing.latest_run = { run_id: runId, status: 'succeeded', terminal: true };
      }
      return route.fulfill(sse(events));
    }
    if (path === '/chat/approvals' && method === 'GET') return fulfillJson({ approvals: [] });
    if (path === '/chat/deletions' && method === 'GET') return fulfillJson({ deletions: [], next_cursor: null });
    if (method === 'GET') {
      if (path === '/users/me') {
        return fulfillJson({
          id: 'test-user-id',
          email: 'test@anywear.local',
          dailyCredits: 10,
          locationProvider: null,
          locationTimezone: null,
        });
      }
      if (path === '/wardrobe') return fulfillJson([]);
      if (path === '/wardrobe/categories') return fulfillJson({ categories: [] });
      if (path === '/outfits') return fulfillJson({ outfits: [] });
      if (path === '/weather/current') return fulfillJson(WEATHER_CURRENT_FIXTURE);
      if (path === '/weather/top-cities') return fulfillJson({ locations: [], refer: null });
      if (path === '/vto/base-photos') return fulfillJson([]);
      if (path === '/vto/generations') return fulfillJson({ generations: [], total: 0, page: 1, limit: 12, nextPage: null });
    }
    return route.fallback();
  });
}

test.afterEach(({ page }) => expectOnlyMockedCalls(page));

test.describe('summoned layer — a second ordinary turn', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('emits a second POST /chat after a completed first turn, with no page error', async ({ page }) => {
    const state: State = { threads: [], runs: {}, posts: [], requests: [] };
    const errors: string[] = [];
    await page.addInitScript(() => {
      const captured: Array<{ message: string; stack: string | null }> = [];
      (window as unknown as { __capturedErrors: typeof captured }).__capturedErrors = captured;
      window.addEventListener('error', (event) => {
        captured.push({ message: event.message, stack: event.error?.stack ?? null });
      });
      window.addEventListener('unhandledrejection', (event) => {
        captured.push({
          message: String((event.reason as { message?: string })?.message ?? event.reason),
          stack: (event.reason as { stack?: string })?.stack ?? null,
        });
      });
    });
    page.on('pageerror', (error) => errors.push(error.stack ?? String(error)));
    await installService(page, state);

    await page.goto('/dashboard');
    await page.getByRole('button', { name: 'Ask Stylist' }).click();
    await expect(page.getByRole('heading', { level: 3, name: 'New chat' })).toBeVisible();

    const input = page.getByRole('textbox', { name: 'Message input', exact: true });
    await input.fill('What should I wear for a rainy date?');
    await page.getByRole('button', { name: 'Send message', exact: true }).click();
    await expect(page.getByText('Reply 1.', { exact: true })).toBeVisible({ timeout: 15_000 });
    await expect.poll(() => state.posts.length, { timeout: 15_000 }).toBe(1);

    // The admitted first turn is now the selected list-backed conversation; the
    // mounted runtime stayed alive and the composer is usable again.
    await expect(page.getByRole('heading', { level: 3, name: 'What should I wear for a rainy date?' }))
      .toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole('button', { name: 'What should I wear for a rainy date?', exact: true })).toBeVisible();

    // The admitted first turn must not leave a failed reply banner or a stack-overflow alert.
    await expect(page.getByText('Maximum call stack size exceeded')).toHaveCount(0);
    await expect(page.getByText('The reply failed.')).toHaveCount(0);

    await input.fill('Please try on the outfit I saved.');
    await expect(page.getByRole('button', { name: 'Send message', exact: true })).toBeEnabled({ timeout: 15_000 });
    await page.getByRole('button', { name: 'Send message', exact: true }).click();
    await expect.poll(() => state.posts.length, { timeout: 15_000 }).toBe(2);
    await expect(page.getByText('Reply 2.', { exact: true })).toBeVisible({ timeout: 15_000 });
    expect(state.posts[1]?.threadId).toBe(state.posts[0]?.threadId);
    expect(JSON.stringify(state.posts[1]?.body)).toContain('Please try on the outfit I saved.');
    expect(errors).toEqual([]);
    expect(await page.evaluate(() => (window as unknown as { __capturedErrors?: unknown[] }).__capturedErrors ?? []))
      .toEqual([]);
    await expect(page.getByText('Maximum call stack size exceeded')).toHaveCount(0);
    await expect(page.getByText('The reply failed.')).toHaveCount(0);
  });
});

test.describe('summoned layer — desktop action-bar focus reveal', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('keeps earlier Copy hidden at rest, reveals it on message-root keyboard focus and hover, and never surfaces #528 controls', async ({ page }) => {
    const state: State = { threads: [], runs: {}, posts: [], requests: [] };
    await installService(page, state);
    await page.goto('/dashboard');
    await page.getByRole('button', { name: 'Ask Stylist' }).click();
    await expect(page.getByRole('heading', { level: 3, name: 'New chat' })).toBeVisible();

    const input = page.getByRole('textbox', { name: 'Message input', exact: true });
    for (const [index, text] of ['First question', 'Second question', 'Third question'].entries()) {
      await input.fill(text);
      await page.getByRole('button', { name: 'Send message', exact: true }).click();
      await expect.poll(() => state.posts.length, { timeout: 15_000 }).toBe(index + 1);
      await expect(page.getByText(`Reply ${index + 1}.`, { exact: true })).toBeVisible({ timeout: 15_000 });
      await expect(page.getByRole('button', { name: 'Send message', exact: true })).toBeVisible({ timeout: 15_000 });
    }

    const roots = page.locator('[data-slot="aui_assistant-message-root"][data-role="assistant"]');
    await expect(roots).toHaveCount(3);
    await waitForCanonicalSettle(page);
    const actionBar = (index: number) => roots.nth(index).locator('.aui-assistant-action-bar-root');
    const assertNoWithdrawnControls = async (index: number) => {
      for (const name of ['Edit', 'Refresh', 'Reload', 'Previous', 'Next', 'More']) {
        await expect(roots.nth(index).getByRole('button', { name, exact: true })).toHaveCount(0);
      }
      await expect(roots.nth(index).locator('.aui-branch-picker-root')).toHaveCount(0);
      await expect(roots.nth(index).getByText(/branch/i)).toHaveCount(0);
      await expect(roots.nth(index).getByText('Export as Markdown')).toHaveCount(0);
    };

    // Approved desktop behavior: at rest only the latest reply exposes Copy.
    await expect(page.getByRole('button', { name: 'Copy', exact: true })).toHaveCount(1);
    await expect(actionBar(0)).toHaveCount(0);
    await expect(actionBar(1)).toHaveCount(0);
    await expect(actionBar(2)).toHaveCount(1);

    // Keyboard focus on an earlier message root reveals its Copy; Tab reaches it.
    await roots.nth(0).focus();
    const firstCopy = roots.nth(0).getByRole('button', { name: 'Copy', exact: true });
    await expect(firstCopy).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(firstCopy).toBeFocused();
    await assertNoWithdrawnControls(0);

    // Leaving the root hides its action bar again; the latest Copy is still the only one at rest.
    await page.locator('[data-slot="conversation-title"]').focus();
    await expect(actionBar(0)).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Copy', exact: true })).toHaveCount(1);

    // Hover reveal on the other earlier reply, then hide when the pointer leaves it.
    await roots.nth(1).hover();
    await expect(actionBar(1)).toHaveCount(1);
    await expect(roots.nth(1).getByRole('button', { name: 'Copy', exact: true })).toBeVisible();
    await assertNoWithdrawnControls(1);
    await page.locator('[data-slot="conversation-title"]').hover();
    await expect(actionBar(1)).toHaveCount(0);
  });
});

test.describe('summoned layer — phone action bars', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 1 });

  test('phone keeps every visible Copy at rest with 44px targets and no withdrawn controls', async ({ page }) => {
    const state: State = { threads: [], runs: {}, posts: [], requests: [] };
    await installService(page, state);
    await page.goto('/dashboard');
    await page.getByRole('button', { name: 'Ask Stylist' }).click();
    await expect(page.getByRole('heading', { level: 3, name: 'New chat' })).toBeVisible();

    const input = page.getByRole('textbox', { name: 'Message input', exact: true });
    for (const [index, text] of ['First phone question', 'Second phone question'].entries()) {
      await input.fill(text);
      await page.getByRole('button', { name: 'Send message', exact: true }).click();
      await expect.poll(() => state.posts.length, { timeout: 15_000 }).toBe(index + 1);
      await expect(page.getByText(`Reply ${index + 1}.`, { exact: true })).toBeVisible({ timeout: 15_000 });
      await expect(page.getByRole('button', { name: 'Send message', exact: true })).toBeVisible({ timeout: 15_000 });
    }
    const roots = page.locator('[data-slot="aui_assistant-message-root"][data-role="assistant"]');
    await expect(roots).toHaveCount(2);
    await waitForCanonicalSettle(page);
    // Phone #521 behavior: every visible action is shown at rest (autohide="never").
    await expect(page.getByRole('button', { name: 'Copy', exact: true })).toHaveCount(2);
    for (let index = 0; index < 2; index += 1) {
      const copy = roots.nth(index).getByRole('button', { name: 'Copy', exact: true });
      await expect(copy).toBeVisible();
      const box = await copy.boundingBox();
      expect(box?.width ?? 0).toBeGreaterThanOrEqual(44);
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
      for (const name of ['Edit', 'Refresh', 'Reload', 'Previous', 'Next', 'More']) {
        await expect(roots.nth(index).getByRole('button', { name, exact: true })).toHaveCount(0);
      }
      await expect(roots.nth(index).locator('.aui-branch-picker-root')).toHaveCount(0);
    }
  });
});
