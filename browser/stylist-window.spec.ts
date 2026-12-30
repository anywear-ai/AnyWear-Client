import { test, expect, type Page } from '@playwright/test';

import { mockAmplifySession } from './auth-session';
import { WEATHER_CURRENT_FIXTURE } from './fixtures';
import { expectOnlyMockedCalls, mockClientBoundaries } from './mock-boundaries';
import { LAYER_CAPABILITIES } from './stylist-layer-harness';

const SAVED = '11111111-1111-4111-8111-111111111111';
const RUN_REPLY = '22222222-2222-4222-8222-222222222222';
const RUN_MESSAGE = '33333333-3333-4333-8333-333333333333';
const TS = '2026-12-22T10:00:00.000Z';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

interface ThreadSeed {
  readonly threadId: string;
  readonly title: string;
  readonly runStatus?: string;
}

interface ChatRequest {
  readonly method: string;
  readonly path: string;
}

function threadSummary(seed: ThreadSeed): Record<string, unknown> {
  return {
    thread_id: seed.threadId,
    title: seed.title,
    title_source: 'auto',
    title_version: 1,
    created_at: TS,
    last_activity_at: TS,
    default_head_id: null,
    latest_reply: seed.runStatus === undefined
      ? null
      : {
          reply_id: RUN_REPLY,
          assistant_message_id: RUN_MESSAGE,
          status: seed.runStatus,
          terminal: false,
        },
  };
}

async function installMocks(page: Page, options: { readonly threads?: readonly ThreadSeed[] } = {}) {
  await mockClientBoundaries(page);
  await mockAmplifySession(page);
  const state = {
    threads: (options.threads ?? [{ threadId: SAVED, title: 'Saved conversation' }])
      .map(threadSummary),
    deleteRequests: 0,
  };
  const chatRequests: ChatRequest[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.port === '3000' && url.pathname.startsWith('/chat')) {
      chatRequests.push({ method: request.method(), path: `${url.pathname}${url.search}` });
    }
  });

  await page.route('http://localhost:3000/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const method = request.method();

    if (method === 'GET') {
      if (path === '/chat/capabilities') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(LAYER_CAPABILITIES),
        });
      }
      if (path === '/chat/threads') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ threads: state.threads, next_cursor: null }),
        });
      }
      const history = /^\/chat\/threads\/([^/]+)\/history$/.exec(path);
      if (history !== null) {
        const id = decodeURIComponent(history[1] ?? '');
        if (!state.threads.some((thread) => thread.thread_id === id)) {
          return route.fulfill({
            status: 404,
            contentType: 'application/json',
            body: JSON.stringify({ error: 'not_found' }),
          });
        }
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            conversation_id: id,
            view_checkpoint_id: 'checkpoint-empty',
            default_head_id: null,
            messages: [],
            next_cursor: null,
          }),
        });
      }
      const detail = /^\/chat\/threads\/([^/]+)$/.exec(path);
      if (detail !== null) {
        const id = decodeURIComponent(detail[1] ?? '');
        const thread = state.threads.find((entry) => entry.thread_id === id);
        if (thread === undefined) {
          return route.fulfill({
            status: 404,
            contentType: 'application/json',
            body: JSON.stringify({ error: 'not_found' }),
          });
        }
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ thread }),
        });
      }
      if (path === '/chat/deletions') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ deletions: [], next_cursor: null }),
        });
      }
      if (path === '/chat/actions/open-summaries') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ open: [] }),
        });
      }
      const common: Record<string, unknown> = {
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
      };
      if (path in common) {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(common[path]),
        });
      }
    }

    if (method === 'DELETE') {
      const detail = /^\/chat\/threads\/([^/]+)$/.exec(path);
      if (detail !== null) {
        const id = decodeURIComponent(detail[1] ?? '');
        state.deleteRequests += 1;
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            thread_id: id,
            deleted: true,
            deleted_at: TS,
            outcome: 'deleted',
            cleanup: { state: 'complete', retryable: false, next_retry_at: null },
          }),
        });
      }
    }

    return route.fallback();
  });
  return { state, chatRequests };
}

async function openLayer(page: Page) {
  await page.goto('/dashboard');
  await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Ask Stylist', exact: true }).click();
  const layer = page.getByRole('region', { name: 'Stylist' });
  await expect(layer).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Message input', exact: true })).toBeVisible();
  return layer;
}

async function readChatRecord(page: Page): Promise<Record<string, unknown>> {
  const record = await page.evaluate(() => {
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith('anywear-chat:v5:')) continue;
      try {
        return JSON.parse(localStorage.getItem(key) ?? '{}') as Record<string, unknown>;
      } catch {
        // Ignore an unrelated or malformed record.
      }
    }
    return null;
  });
  expect(record, 'the per-subject chat record exists').not.toBeNull();
  return record ?? {};
}

async function geometry(page: Page) {
  return page.getByRole('region', { name: 'Stylist' }).evaluate((element) => {
    const rect = element.getBoundingClientRect();
    const style = getComputedStyle(element);
    return {
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
      borderRadius: style.borderRadius,
      boxShadow: style.boxShadow,
      transitionDuration: style.transitionDuration,
      role: element.getAttribute('role'),
      ariaModal: element.getAttribute('aria-modal'),
      closestInert: element.closest('[inert]') !== null,
    };
  });
}

async function workbench(page: Page) {
  return page.locator('[data-slot="workbench-shell"]');
}

async function expectNormalGeometry(
  page: Page,
  viewport: { readonly width: number; readonly height: number },
  expectedWidth: number,
) {
  const actual = await geometry(page);
  expect(actual.x).toBeCloseTo(viewport.width - 16 - expectedWidth, 1);
  expect(actual.y).toBeCloseTo(16, 1);
  expect(actual.width).toBeCloseTo(expectedWidth, 1);
  expect(actual.height).toBeCloseTo(viewport.height - 32, 1);
  expect(actual.borderRadius).not.toBe('0px');
  expect(actual.boxShadow).not.toBe('none');
  expect(actual.closestInert).toBe(false);
  expect(actual.role).toBeNull();
  expect(actual.ariaModal).toBeNull();
}

async function expectMaximizedGeometry(
  page: Page,
  viewport: { readonly width: number; readonly height: number },
) {
  const actual = await geometry(page);
  expect(actual.x).toBeCloseTo(0, 1);
  expect(actual.y).toBeCloseTo(0, 1);
  expect(actual.width).toBeCloseTo(viewport.width, 1);
  expect(actual.height).toBeCloseTo(viewport.height, 1);
  expect(actual.borderRadius).toBe('0px');
  expect(actual.boxShadow).toBe('none');
  expect(actual.closestInert).toBe(false);
  expect(actual.role).toBeNull();
  expect(actual.ariaModal).toBeNull();
  const shell = await workbench(page);
  await expect(shell).toHaveAttribute('inert');
  expect(await shell.evaluate((element) => {
    const layer = document.querySelector('[data-slot="stylist-layer"]');
    return element.contains(layer);
  })).toBe(false);
}

async function expectGripAbsent(page: Page) {
  await expect(page.getByRole('separator', {
    name: 'Resize Stylist window',
  })).toHaveCount(0);
  await expect(page.locator('[data-slot="stylist-resize-grip"]')).toHaveCount(0);
}

async function expectPhoneLayer(
  page: Page,
  viewport: { readonly width: number; readonly height: number },
) {
  const layer = page.getByRole('region', { name: 'Stylist' });
  const box = await layer.boundingBox();
  expect(box, 'the phone layer has geometry').not.toBeNull();
  if (box === null) throw new Error('phone layer has no box');
  expect(Math.abs(box.x)).toBeLessThan(1.5);
  expect(Math.abs(box.width - viewport.width)).toBeLessThan(1.5);
  expect(Math.abs(box.y - viewport.height * 0.04)).toBeLessThan(1.5);
  expect(Math.abs(box.y + box.height - viewport.height)).toBeLessThan(1.5);
  const radius = await layer.evaluate((element) => getComputedStyle(element).borderTopLeftRadius);
  expect(radius).not.toBe('0px');
  await expect(page.getByRole('button', { name: 'Maximize Stylist window' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Restore Stylist window' })).toHaveCount(0);
  await expectGripAbsent(page);
  const close = page.getByRole('button', { name: 'Close Stylist', exact: true });
  const minimize = page.getByRole('button', { name: 'Minimize', exact: true });
  await expect(close).toBeVisible();
  await expect(minimize).toBeVisible();
  const closeBox = await close.boundingBox();
  expect(closeBox).not.toBeNull();
  expect((closeBox?.width ?? 0)).toBeGreaterThanOrEqual(44);
  expect((closeBox?.height ?? 0)).toBeGreaterThanOrEqual(44);
  await expect(layer.getByRole('navigation', { name: 'Mobile navigation' })).toHaveCount(0);
  const topRow = page.getByTestId('shell-top-row');
  await expect(topRow).toBeVisible();
  const topBox = await topRow.boundingBox();
  expect(topBox).not.toBeNull();
  expect((topBox?.y ?? 0)).toBeLessThan(box.y);
}

async function dispatchBack(page: Page): Promise<string> {
  return page.evaluate(async () => {
    const module = await import('/src/mobile/backCoordinator.ts');
    return module.performBackAction({ exitApp: () => undefined });
  });
}

async function expectNoCancellation(requests: readonly ChatRequest[], deletes = 0) {
  expect(requests.some((request) => request.method === 'DELETE')).toBe(false);
  expect(requests.some((request) => /\/stop$|\/cancel$/i.test(request.path))).toBe(false);
  expect(deletes).toBe(0);
}

test.describe('desktop Stylist window geometry and controls', () => {
  const viewports = [
    { width: 768, height: 900, max: 640 },
    { width: 1024, height: 900, max: 864 },
    { width: 1440, height: 900, max: 1280 },
    { width: 1920, height: 900, max: 1280 },
  ];

  for (const viewport of viewports) {
    test(`normal window, bounds, Maximize/Restore and inert Workbench at ${viewport.width}x${viewport.height}`, async ({ page }) => {
      const { chatRequests, state } = await installMocks(page);
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      const layer = await openLayer(page);
      const initialWidth = Math.min(800, viewport.max);
      await expectNormalGeometry(page, viewport, initialWidth);
      await expect(await workbench(page)).not.toHaveAttribute('inert');

      const grip = page.getByRole('separator', { name: 'Resize Stylist window' });
      await expect(grip).toBeVisible();
      await expect(grip).toHaveAttribute('aria-orientation', 'vertical');
      await expect(grip).toHaveAttribute('aria-valuemin', '640');
      await expect(grip).toHaveAttribute('aria-valuemax', String(viewport.max));
      await expect(grip).toHaveAttribute('aria-valuenow', String(initialWidth));
      await expect(grip).toHaveAttribute('aria-controls', 'stylist-layer');

      await grip.focus();
      await page.keyboard.press('Home');
      await expect(grip).toHaveAttribute('aria-valuenow', '640');
      await expectNormalGeometry(page, viewport, 640);
      if (viewport.max > 640) {
        await page.keyboard.press('ArrowLeft');
        await expect(grip).toHaveAttribute('aria-valuenow', '656');
        await expectNormalGeometry(page, viewport, 656);
        await page.keyboard.press('ArrowRight');
        await expect(grip).toHaveAttribute('aria-valuenow', '640');
      }
      await page.keyboard.press('End');
      await expect(grip).toHaveAttribute('aria-valuenow', String(viewport.max));
      await expectNormalGeometry(page, viewport, viewport.max);
      if (viewport.width === 1440) {
        const keyboardMaximize = page.getByRole('button', { name: 'Maximize Stylist window' });
        await keyboardMaximize.focus();
        await page.keyboard.press('Enter');
        const keyboardRestore = page.getByRole('button', { name: 'Restore Stylist window' });
        await expect(keyboardRestore).toBeFocused();
        await page.keyboard.press('Space');
        await expect(page.getByRole('button', { name: 'Maximize Stylist window' })).toBeFocused();
        await expectNormalGeometry(page, viewport, viewport.max);
      }

      const maximize = page.getByRole('button', { name: 'Maximize Stylist window' });
      await expect(maximize).toHaveAttribute('aria-pressed', 'false');
      await maximize.focus();
      await maximize.click();
      const restore = page.getByRole('button', { name: 'Restore Stylist window' });
      await expect(restore).toHaveAttribute('aria-pressed', 'true');
      await expect(restore).toBeFocused();
      await expect(layer).toHaveAttribute('data-state', 'summoned');
      await expectMaximizedGeometry(page, viewport);
      await expectGripAbsent(page);

      const shell = await workbench(page);
      for (let step = 0; step < 6; step += 1) {
        await page.keyboard.press('Tab');
        expect(await page.evaluate(() => {
          const active = document.activeElement;
          return active instanceof Element
            && active.closest('[data-slot="workbench-shell"]') !== null;
        })).toBe(false);
      }
      const composer = page.getByRole('textbox', { name: 'Message input', exact: true });
      await composer.fill('Composer remains operable while maximized');
      await expect(composer).toHaveValue('Composer remains operable while maximized');

      await restore.click();
      const maximizeAgain = page.getByRole('button', { name: 'Maximize Stylist window' });
      await expect(maximizeAgain).toHaveAttribute('aria-pressed', 'false');
      await expect(maximizeAgain).toBeFocused();
      await expect(shell).not.toHaveAttribute('inert');
      await expectNormalGeometry(page, viewport, viewport.max);
      await expect(grip).toBeVisible();
      await expect(composer).toHaveValue('Composer remains operable while maximized');
      await expectNoCancellation(chatRequests, state.deleteRequests);
      expectOnlyMockedCalls(page);
    });
  }
});

test('maximized viewport resize stays full-viewport and Restore clamps the remembered normal width', async ({ page }) => {
  const { chatRequests, state } = await installMocks(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  const layer = await openLayer(page);
  const grip = page.getByRole('separator', { name: 'Resize Stylist window' });
  await grip.focus();
  await page.keyboard.press('End');
  await expectNormalGeometry(page, { width: 1440, height: 900 }, 1280);

  await page.getByRole('button', { name: 'Maximize Stylist window' }).click();
  await expectMaximizedGeometry(page, { width: 1440, height: 900 });
  await page.setViewportSize({ width: 1024, height: 900 });
  await expectMaximizedGeometry(page, { width: 1024, height: 900 });
  await expect(layer).toBeVisible();
  await expectGripAbsent(page);

  await page.getByRole('button', { name: 'Restore Stylist window' }).click();
  await expectNormalGeometry(page, { width: 1024, height: 900 }, 864);
  await expect(await workbench(page)).not.toHaveAttribute('inert');
  await expect(grip).toHaveAttribute('aria-valuenow', '864');
  await expect(grip).toHaveAttribute('aria-valuemax', '864');
  await expect(page.getByRole('button', { name: 'Maximize Stylist window' })).toHaveAttribute('aria-pressed', 'false');

  await page.setViewportSize({ width: 1440, height: 900 });
  await expectNormalGeometry(page, { width: 1440, height: 900 }, 1280);
  await expectNoCancellation(chatRequests, state.deleteRequests);
  expectOnlyMockedCalls(page);
});

test('geometry survives Minimize, hide, route change and Close; reload resets it and storage/URL carry none', async ({ page }) => {
  const { chatRequests, state } = await installMocks(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  const layer = await openLayer(page);
  const grip = page.getByRole('separator', { name: 'Resize Stylist window' });
  await grip.focus();
  await page.keyboard.press('End');
  await expectNormalGeometry(page, { width: 1440, height: 900 }, 1280);

  const primaryNav = page.getByRole('navigation', { name: 'Primary navigation' });
  const wardrobe = primaryNav.getByRole('link', { name: 'Wardrobe', exact: true });
  await wardrobe.focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/wardrobe$/);
  await expect(layer).toBeVisible();
  await expectNormalGeometry(page, { width: 1440, height: 900 }, 1280);
  await expect(await workbench(page)).not.toHaveAttribute('inert');

  await page.getByRole('button', { name: 'Maximize Stylist window' }).click();
  await expectMaximizedGeometry(page, { width: 1440, height: 900 });
  await page.getByRole('button', { name: 'Restore Stylist window' }).focus();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Ask Stylist', exact: true })).toBeVisible();
  await expect(await workbench(page)).not.toHaveAttribute('inert');
  await page.getByRole('button', { name: 'Ask Stylist', exact: true }).click();
  await expectMaximizedGeometry(page, { width: 1440, height: 900 });
  await expect(page.getByRole('button', { name: 'Restore Stylist window' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Minimize', exact: true }).click();
  const pill = page.locator('[data-slot="stylist-pill"]');
  await expect(pill).toBeVisible();
  await expect(await workbench(page)).not.toHaveAttribute('inert');
  await pill.click();
  await expectMaximizedGeometry(page, { width: 1440, height: 900 });
  await expect(page.getByRole('button', { name: 'Restore Stylist window' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Restore Stylist window' }).click();
  await expectNormalGeometry(page, { width: 1440, height: 900 }, 1280);

  await page.getByRole('button', { name: 'Minimize', exact: true }).click();
  await expect(pill).toBeVisible();
  await pill.click();
  await expectNormalGeometry(page, { width: 1440, height: 900 }, 1280);
  const composer = page.getByRole('textbox', { name: 'Message input', exact: true });
  await composer.fill('Preserved across geometry transitions');
  await composer.focus();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Ask Stylist', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Ask Stylist', exact: true }).click();
  await expectNormalGeometry(page, { width: 1440, height: 900 }, 1280);
  await expect(composer).toHaveValue('Preserved across geometry transitions');

  await page.getByRole('button', { name: 'Maximize Stylist window' }).click();
  await expectMaximizedGeometry(page, { width: 1440, height: 900 });
  await page.getByRole('button', { name: 'Close Stylist', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Ask Stylist', exact: true })).toBeVisible();
  await expect(await workbench(page)).not.toHaveAttribute('inert');
  await page.getByRole('button', { name: 'Ask Stylist', exact: true }).click();
  await expectMaximizedGeometry(page, { width: 1440, height: 900 });
  await expect(page.getByRole('button', { name: 'Restore Stylist window' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Restore Stylist window' }).click();
  await expectNormalGeometry(page, { width: 1440, height: 900 }, 1280);

  const currentUrl = new URL(page.url());
  expect(currentUrl.pathname).toBe('/wardrobe');
  expect(currentUrl.search).toBe('');
  expect(currentUrl.hash).toBe('');
  const geometryStorage = await page.evaluate(() => {
    return Object.entries(localStorage).some(([key, value]) =>
      /desktopWidth|desktopMaximized|windowWidth|maximizedWidth|stylistWidth/i.test(`${key}=${value}`),
    );
  });
  expect(geometryStorage).toBe(false);

  await page.reload();
  await expect(page.getByRole('button', { name: 'Ask Stylist', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Ask Stylist', exact: true }).click();
  await expectNormalGeometry(page, { width: 1440, height: 900 }, 800);
  await expect(page.getByRole('button', { name: 'Maximize Stylist window' })).toHaveAttribute('aria-pressed', 'false');
  await expect(await workbench(page)).not.toHaveAttribute('inert');
  await expect(grip).toBeVisible();
  await expectNoCancellation(chatRequests, state.deleteRequests);
  expectOnlyMockedCalls(page);
});

test('grip is a >=24px full-height zone with computed emphasis, focus ring, Chats hit-testing and drag cleanup', async ({ page }) => {
  const { chatRequests, state } = await installMocks(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  const layer = await openLayer(page);
  const grip = page.getByRole('separator', { name: 'Resize Stylist window' });
  const handle = page.locator('[data-slot="stylist-resize-handle"]');
  const handleStyle = () => handle.evaluate((element) => {
    const style = getComputedStyle(element);
    return {
      width: Number.parseFloat(style.width),
      height: Number.parseFloat(style.height),
      backgroundColor: style.backgroundColor,
      transitionDuration: style.transitionDuration,
      transitionProperty: style.transitionProperty,
    };
  });
  const currentWidth = async () => Number(await grip.getAttribute('aria-valuenow'));

  const gripBox = await grip.boundingBox();
  const layerBox = await layer.boundingBox();
  expect(gripBox).not.toBeNull();
  expect(layerBox).not.toBeNull();
  expect((gripBox?.width ?? 0)).toBeGreaterThanOrEqual(24);
  expect(Math.abs((gripBox?.height ?? 0) - (layerBox?.height ?? 0))).toBeLessThan(1.5);
  expect(Math.abs((gripBox?.y ?? 0) - (layerBox?.y ?? 0))).toBeLessThan(1.5);

  const rest = await handleStyle();
  expect(rest.width).toBeGreaterThan(0);
  expect(rest.height).toBeGreaterThan(0);
  await grip.hover();
  await expect.poll(async () => (await handleStyle()).height).toBeGreaterThanOrEqual(56);
  await expect.poll(async () => (await handleStyle()).width).toBeGreaterThanOrEqual(8);
  const hover = await handleStyle();
  expect(hover.width).toBeGreaterThan(rest.width);
  expect(hover.height).toBeGreaterThan(rest.height);
  expect(hover.backgroundColor).not.toBe(rest.backgroundColor);

  await page.mouse.move(5, 5);
  await page.evaluate(() => {
    const active = document.activeElement;
    if (active instanceof HTMLElement) active.blur();
  });
  let focusedGrip = false;
  for (let step = 0; step < 40; step += 1) {
    await page.keyboard.press('Tab');
    focusedGrip = await page.evaluate(() => (
      document.activeElement?.getAttribute('data-slot') === 'stylist-resize-grip'
    ));
    if (focusedGrip) break;
  }
  expect(focusedGrip, 'keyboard Tab reaches the grip').toBe(true);
  await expect.poll(async () => (await handleStyle()).height).toBeGreaterThanOrEqual(64);
  await expect.poll(async () => (await handleStyle()).width).toBeGreaterThanOrEqual(10);
  const focused = await handleStyle();
  expect(focused.height).toBeGreaterThan(rest.height);
  expect(focused.width).toBeGreaterThan(rest.width);
  const focusRing = await grip.evaluate((element) => getComputedStyle(element).boxShadow);
  expect(focusRing).not.toBe('none');
  expect(focusRing).not.toBe('');

  const dragBox = await grip.boundingBox();
  if (dragBox === null) throw new Error('grip has no box');
  await page.mouse.move(dragBox.x + dragBox.width / 2, dragBox.y + dragBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(dragBox.x + dragBox.width / 2 - 80, dragBox.y + dragBox.height / 2);
  await expect(grip).toHaveAttribute('data-dragging', 'true');
  await expect.poll(async () => (await handleStyle()).height).toBeGreaterThanOrEqual(80);
  await expect.poll(async () => (await handleStyle()).width).toBeGreaterThanOrEqual(10);
  const dragging = await handleStyle();
  expect(dragging.height).toBeGreaterThan(focused.height);
  expect(dragging.width).toBeGreaterThanOrEqual(focused.width);
  await page.mouse.up();
  await expect(grip).toHaveAttribute('data-dragging', 'false');
  const afterDrag = await currentWidth();
  expect(afterDrag).toBeGreaterThan(800);

  const refresh = page.getByRole('button', { name: 'Refresh chats', exact: true });
  const refreshBox = await refresh.boundingBox();
  if (refreshBox === null) throw new Error('Refresh chats has no box');
  const refreshPoint = { x: refreshBox.x + 2, y: refreshBox.y + refreshBox.height / 2 };
  expect(await page.evaluate(({ x, y }) => {
    const hit = document.elementFromPoint(x, y);
    return hit?.closest('[aria-label="Refresh chats"]') !== null;
  }, refreshPoint)).toBe(true);
  await page.mouse.click(refreshPoint.x, refreshPoint.y);

  const headerNewChat = page.locator('[data-slot="chat-directory"]')
    .getByRole('button', { name: 'New chat', exact: true });
  const newChatBox = await headerNewChat.boundingBox();
  if (newChatBox === null) throw new Error('New chat has no box');
  const newChatPoint = { x: newChatBox.x + 2, y: newChatBox.y + newChatBox.height / 2 };
  expect(await page.evaluate(({ x, y }) => {
    const hit = document.elementFromPoint(x, y);
    return hit?.closest('button') !== null;
  }, newChatPoint)).toBe(true);
  await page.mouse.click(newChatPoint.x, newChatPoint.y);
  await expect(page.locator('[data-slot="conversation-title"]')).toHaveText('New chat');

  const rowButton = page.locator('[data-slot="chat-row"]')
    .filter({ hasText: 'Saved conversation' })
    .getByRole('button', { name: 'Saved conversation', exact: true });
  const rowBox = await rowButton.boundingBox();
  if (rowBox === null) throw new Error('Chat row button has no box');
  const rowPoint = { x: rowBox.x + 2, y: rowBox.y + rowBox.height / 2 };
  expect(await page.evaluate(({ x, y }) => {
    const hit = document.elementFromPoint(x, y);
    return hit?.closest('[data-slot="chat-row"] button') !== null;
  }, rowPoint)).toBe(true);
  await page.mouse.click(rowPoint.x, rowPoint.y);
  await expect(rowButton).toHaveAttribute('aria-current', 'true');
  await expect(page.locator('[data-slot="conversation-title"]')).toHaveText('Saved conversation');

  // Pointer cancel ends the drag and freezes the last valid width.
  await page.evaluate(() => {
    Reflect.set(window, '__stylistPointerId', 0);
    window.addEventListener('pointerdown', (event) => {
      Reflect.set(window, '__stylistPointerId', event.pointerId);
    }, { capture: true, once: true });
  });
  const cancelBox = await grip.boundingBox();
  if (cancelBox === null) throw new Error('grip has no box');
  await page.mouse.move(cancelBox.x + cancelBox.width / 2, cancelBox.y + cancelBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(cancelBox.x + cancelBox.width / 2 - 40, cancelBox.y + cancelBox.height / 2);
  const cancelledWidth = await currentWidth();
  await page.evaluate(() => {
    const id = Number(Reflect.get(window, '__stylistPointerId'));
    document.querySelector('[data-slot="stylist-resize-grip"]')?.dispatchEvent(
      new PointerEvent('pointercancel', { pointerId: id, bubbles: true, cancelable: true, isPrimary: true }),
    );
  });
  await page.mouse.up();
  await expect(grip).toHaveAttribute('data-dragging', 'false');
  const cancelMove = await grip.boundingBox();
  if (cancelMove === null) throw new Error('grip has no box');
  await page.mouse.move(cancelMove.x - 60, cancelMove.y + cancelMove.height / 2);
  expect(await currentWidth()).toBe(cancelledWidth);

  // Lost pointer capture ends the drag and freezes the last valid width.
  await page.evaluate(() => {
    Reflect.set(window, '__stylistPointerId', 0);
    window.addEventListener('pointerdown', (event) => {
      Reflect.set(window, '__stylistPointerId', event.pointerId);
    }, { capture: true, once: true });
  });
  const lostBox = await grip.boundingBox();
  if (lostBox === null) throw new Error('grip has no box');
  await page.mouse.move(lostBox.x + lostBox.width / 2, lostBox.y + lostBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(lostBox.x + lostBox.width / 2 + 30, lostBox.y + lostBox.height / 2);
  const lostWidth = await currentWidth();
  await page.evaluate(() => {
    const id = Number(Reflect.get(window, '__stylistPointerId'));
    document.querySelector('[data-slot="stylist-resize-grip"]')?.dispatchEvent(
      new PointerEvent('lostpointercapture', { pointerId: id, bubbles: true, cancelable: true, isPrimary: true }),
    );
  });
  await page.mouse.up();
  await expect(grip).toHaveAttribute('data-dragging', 'false');
  expect(await currentWidth()).toBe(lostWidth);

  // Window blur ends the drag mid-pointer and keeps the last width.
  await page.evaluate(() => {
    Reflect.set(window, '__stylistPointerId', 0);
    window.addEventListener('pointerdown', (event) => {
      Reflect.set(window, '__stylistPointerId', event.pointerId);
    }, { capture: true, once: true });
  });
  const blurBox = await grip.boundingBox();
  if (blurBox === null) throw new Error('grip has no box');
  await page.mouse.move(blurBox.x + blurBox.width / 2, blurBox.y + blurBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(blurBox.x + blurBox.width / 2 - 50, blurBox.y + blurBox.height / 2);
  const blurredWidth = await currentWidth();
  await page.evaluate(() => { window.dispatchEvent(new Event('blur')); });
  await expect(grip).toHaveAttribute('data-dragging', 'false');
  await page.mouse.move(blurBox.x - 120, blurBox.y + blurBox.height / 2);
  expect(await currentWidth()).toBe(blurredWidth);
  await page.mouse.up();

  // Live drag clamping at both bounds keeps the final valid width on release.
  const clampBox = await grip.boundingBox();
  if (clampBox === null) throw new Error('grip has no box');
  await page.mouse.move(clampBox.x + clampBox.width / 2, clampBox.y + clampBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(1, clampBox.y + clampBox.height / 2);
  await expect(grip).toHaveAttribute('aria-valuenow', '1280');
  await page.mouse.move(1430, clampBox.y + clampBox.height / 2);
  await expect(grip).toHaveAttribute('aria-valuenow', '640');
  await page.mouse.up();
  await expect(grip).toHaveAttribute('data-dragging', 'false');
  await expect(grip).toHaveAttribute('aria-valuenow', '640');
  await expectNormalGeometry(page, { width: 1440, height: 900 }, 640);
  await expectNoCancellation(chatRequests, state.deleteRequests);
  expectOnlyMockedCalls(page);
});

test('reduced motion keeps grip emphasis instant/static with the same semantics', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const { chatRequests, state } = await installMocks(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openLayer(page);
  const grip = page.getByRole('separator', { name: 'Resize Stylist window' });
  const handle = page.locator('[data-slot="stylist-resize-handle"]');
  const style = () => handle.evaluate((element) => {
    const computed = getComputedStyle(element);
    return {
      width: Number.parseFloat(computed.width),
      height: Number.parseFloat(computed.height),
      transitionDuration: computed.transitionDuration,
      transitionProperty: computed.transitionProperty,
    };
  });
  const rest = await style();
  await grip.hover();
  await expect.poll(async () => (await style()).height).toBeGreaterThan(rest.height);
  const hovered = await style();
  expect(hovered.transitionProperty === 'none' || hovered.transitionDuration === '0s').toBe(true);
  expect(hovered.width).toBeGreaterThan(rest.width);

  await page.getByRole('button', { name: 'Maximize Stylist window' }).click();
  const layerGeometry = await geometry(page);
  expect(layerGeometry.transitionDuration).toBe('0s');
  await expectMaximizedGeometry(page, { width: 1440, height: 900 });
  await page.getByRole('button', { name: 'Restore Stylist window' }).click();
  await expectNormalGeometry(page, { width: 1440, height: 900 }, 800);
  await expectNoCancellation(chatRequests, state.deleteRequests);
  expectOnlyMockedCalls(page);
});

test('Close, Minimize, Escape and outside-pointer differentiate sessions and preserve saved composer drafts', async ({ page }) => {
  const { chatRequests, state } = await installMocks(page, {
    threads: [{ threadId: SAVED, title: 'Saved conversation', runStatus: 'running' }],
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await openLayer(page);
  const composer = page.getByRole('textbox', { name: 'Message input', exact: true });
  const row = page.locator('[data-slot="chat-row"]').filter({ hasText: 'Saved conversation' });
  const rowButton = row.getByRole('button', { name: /^Saved conversation/ });
  await expect(rowButton).toHaveAttribute('aria-current', 'true');
  await expect(row).toContainText('Working');
  await composer.fill('saved conversation draft');

  await page.locator('[data-slot="chat-directory"]')
    .getByRole('button', { name: 'New chat', exact: true }).click();
  await expect(composer).toHaveValue('');
  const draftBeforeClose = await readChatRecord(page);
  expect(draftBeforeClose.draftThreadId).toMatch(UUID);
  await composer.fill('abandoned scratch draft');
  await page.getByRole('button', { name: 'Close Stylist', exact: true }).click();
  const launcher = page.getByRole('button', { name: 'Ask Stylist', exact: true });
  await expect(launcher).toBeVisible();

  const closedRecord = await readChatRecord(page);
  expect(closedRecord.selectedThreadId).toBeNull();
  expect(closedRecord.draftThreadId).toMatch(UUID);
  expect(closedRecord.draftThreadId).not.toBe(draftBeforeClose.draftThreadId);
  expect(Object.keys(closedRecord).sort()).toEqual(['draftThreadId', 'selectedThreadId', 'thinkingVisible']);
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('abandoned scratch draft');
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('saved conversation draft');

  await launcher.click();
  await expect(composer).toHaveValue('');
  await expect(page.locator('[data-slot="conversation-title"]')).toHaveText('New chat');
  await expect(page.locator('[data-slot="aui_user-message-root"]')).toHaveCount(0);
  await expect(row).toContainText('Working');
  await rowButton.click();
  await expect(composer).toHaveValue('saved conversation draft');

  await page.getByRole('button', { name: 'Close Stylist', exact: true }).click();
  await expect(launcher).toBeVisible();
  await launcher.click();
  await expect(composer).toHaveValue('');
  await rowButton.click();
  await expect(composer).toHaveValue('saved conversation draft');

  await page.getByRole('button', { name: 'Minimize', exact: true }).click();
  const pill = page.locator('[data-slot="stylist-pill"]');
  await expect(pill).toBeVisible();
  await pill.click();
  await expect(composer).toHaveValue('saved conversation draft');
  await expect(rowButton).toHaveAttribute('aria-current', 'true');

  await composer.focus();
  await page.keyboard.press('Escape');
  await expect(launcher).toBeVisible();
  await launcher.click();
  await expect(composer).toHaveValue('saved conversation draft');

  const dashboardLink = page.getByRole('navigation', { name: 'Primary navigation' })
    .getByRole('link', { name: 'Dashboard', exact: true });
  await dashboardLink.click();
  await expect(pill).toBeVisible();
  await expect(dashboardLink).toBeFocused();
  await pill.click();
  await expect(composer).toHaveValue('saved conversation draft');

  await page.getByRole('button', { name: 'Close Stylist', exact: true }).click();
  const finalRecord = await readChatRecord(page);
  expect(finalRecord.selectedThreadId).toBeNull();
  expect(finalRecord.draftThreadId).toMatch(UUID);
  await page.reload();
  await expect(launcher).toBeVisible();
  await launcher.click();
  await expect(composer).toHaveValue('');
  await expect(page.locator('[data-slot="conversation-title"]')).toHaveText('New chat');
  expect(await readChatRecord(page)).toEqual(finalRecord);
  await expect(row).toContainText('Working');
  await expectNoCancellation(chatRequests, state.deleteRequests);
  expectOnlyMockedCalls(page);
});

test('row Delete opens the official confirmation Dialog and Cancel sends no DELETE', async ({ page }) => {
  const { chatRequests, state } = await installMocks(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openLayer(page);
  const row = page.locator('[data-slot="chat-row"]').filter({ hasText: 'Saved conversation' });
  await row.hover();
  await row.getByRole('button', { name: 'Chat actions for Saved conversation', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Delete', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Delete this chat?', exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('Saved conversation');
  await expect(dialog).toHaveAttribute('data-slot', 'dialog-content');
  await expect(dialog.getByRole('button', { name: 'Cancel', exact: true })).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(dialog).toBeHidden();
  expect(state.deleteRequests).toBe(0);
  await expectNoCancellation(chatRequests, state.deleteRequests);
  expectOnlyMockedCalls(page);
});

test.describe('phone Stylist layer (coarse pointer)', () => {
  test.use({ hasTouch: true, isMobile: true });

  for (const viewport of [{ width: 390, height: 844 }, { width: 320, height: 568 }]) {
    test(`phone ${viewport.width}x${viewport.height} has no maximize/grip/outside-minimize and separates Close from Back/Minimize`, async ({ page }) => {
      const { chatRequests, state } = await installMocks(page);
      await page.setViewportSize(viewport);
      await openLayer(page);
      await expectPhoneLayer(page, viewport);
      expect(await page.evaluate(() => matchMedia('(any-pointer: coarse)').matches)).toBe(true);

      const composer = page.getByRole('textbox', { name: 'Message input', exact: true });
      const row = page.locator('[data-slot="chat-row"]').filter({ hasText: 'Saved conversation' });
      const rowButton = row.getByRole('button', { name: 'Saved conversation', exact: true });
      await composer.fill('phone session draft');

      const layer = page.getByRole('region', { name: 'Stylist' });
      const layerBox = await layer.boundingBox();
      if (layerBox === null) throw new Error('phone layer has no box');
      await page.mouse.click(5, Math.max(1, layerBox.y - 4));
      await expect(page.locator('[data-slot="stylist-pill"]')).toHaveCount(0);
      await expect(layer).toBeVisible();

      await page.getByRole('button', { name: 'History', exact: true }).click();
      await expect(rowButton).toHaveAttribute('aria-current', 'true');
      await expect(page.getByRole('button', { name: 'Back to chat', exact: true })).toBeVisible();
      expect(await dispatchBack(page)).toBe('layer');
      await expect(page.getByRole('button', { name: 'Back to chat', exact: true })).toHaveCount(0);
      await expect(layer).toBeVisible();
      await expect(composer).toHaveValue('phone session draft');

      await page.getByRole('button', { name: 'Minimize', exact: true }).click();
      const pill = page.locator('[data-slot="stylist-pill"]');
      await expect(pill).toBeVisible();
      await pill.click();
      await expect(composer).toHaveValue('phone session draft');

      await page.getByRole('button', { name: 'History', exact: true }).click();
      expect(await dispatchBack(page)).toBe('layer');
      await expect(page.getByRole('button', { name: 'Back to chat', exact: true })).toHaveCount(0);
      await expect(layer).toBeVisible();
      expect(await dispatchBack(page)).toBe('layer');
      const launcher = page.getByRole('button', { name: 'Ask Stylist', exact: true });
      await expect(launcher).toBeVisible();

      await launcher.click();
      await expect(composer).toHaveValue('phone session draft');
      await page.getByRole('button', { name: 'Close Stylist', exact: true }).click();
      await expect(launcher).toBeVisible();
      const closedRecord = await readChatRecord(page);
      expect(closedRecord.selectedThreadId).toBeNull();
      expect(closedRecord.draftThreadId).toMatch(UUID);
      await launcher.click();
      await expect(composer).toHaveValue('');
      await expect(page.locator('[data-slot="conversation-title"]')).toHaveText('New chat');
      await page.getByRole('button', { name: 'History', exact: true }).click();
      await expect(rowButton).toBeVisible();
      await expectNoCancellation(chatRequests, state.deleteRequests);
      expectOnlyMockedCalls(page);
    });
  }
});

test.describe('narrow fine-pointer phone mode', () => {
  for (const viewport of [{ width: 390, height: 844 }, { width: 767, height: 844 }]) {
    test(`narrow fine-pointer ${viewport.width}x${viewport.height} stays a phone layer without maximize or grip`, async ({ page }) => {
      const { chatRequests, state } = await installMocks(page);
      await page.setViewportSize(viewport);
      await openLayer(page);
      expect(await page.evaluate(() => matchMedia('(any-pointer: coarse)').matches)).toBe(false);
      await expectPhoneLayer(page, viewport);
      await expectNoCancellation(chatRequests, state.deleteRequests);
      expectOnlyMockedCalls(page);
    });
  }
});

test('a late first-send admission after Close cannot reselect the old thread or paint into the fresh draft', async ({ page }) => {
  await mockAmplifySession(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/browser/stylist-draft-handoff-harness.html');
  await page.getByRole('button', { name: 'Ask Stylist', exact: true }).click();
  const composer = page.getByRole('textbox', { name: 'Message input', exact: true });
  await expect(composer).toBeVisible();
  await expect.poll(async () => page.evaluate(() => (
    window.__draftHandoffHarness.layerSelection()?.kind
  ))).toBe('draft');
  const abandonedDraftId = await page.evaluate(() => (
    window.__draftHandoffHarness.layerSelection()?.id ?? null
  ));
  if (abandonedDraftId === null) throw new Error('draft selection was not created');
  await page.evaluate(() => window.__draftHandoffHarness.setHoldAdmission(true));
  await composer.fill('Abandoned first draft message');
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  await expect.poll(async () => page.evaluate(() => (
    window.__draftHandoffHarness.admissionPendingCount()
  ))).toBe(1);

  await page.getByRole('button', { name: 'Close Stylist', exact: true }).click();
  const launcher = page.getByRole('button', { name: 'Ask Stylist', exact: true });
  await expect(launcher).toBeVisible();
  const afterClose = await page.evaluate(() => ({
    selection: window.__draftHandoffHarness.layerSelection(),
    persisted: window.__draftHandoffHarness.persisted(),
  }));
  expect(afterClose.selection?.kind).toBe('draft');
  expect(afterClose.selection?.id).not.toBe(abandonedDraftId);
  expect(afterClose.persisted).toEqual({
    selectedThreadId: null,
    draftThreadId: afterClose.selection?.id ?? null,
  });
  const freshDraftId = afterClose.selection?.id ?? null;

  await page.evaluate(() => window.__draftHandoffHarness.releaseAdmission());
  await expect.poll(async () => page.evaluate(() => (
    window.__draftHandoffHarness.state.requests.filter((entry) => entry.startsWith('GET /chat/threads')).length
  ))).toBeGreaterThan(0);

  await launcher.click();
  await expect(composer).toBeVisible();
  await expect.poll(async () => page.evaluate(() => (
    window.__draftHandoffHarness.layerSelection()?.id ?? null
  ))).toBe(freshDraftId);
  await expect(composer).toHaveValue('');
  await expect(page.locator('[data-slot="aui_user-message-root"]')).toHaveCount(0);
  await expect(page.locator('[data-slot="chat-row"]')).toHaveCount(1);
  await expect(page.locator('[data-slot="chat-row"]')).toContainText('New chat');
  expect(await page.evaluate(() => ({
    selection: window.__draftHandoffHarness.layerSelection(),
    persisted: window.__draftHandoffHarness.persisted(),
  }))).toEqual({
    selection: { kind: 'draft', id: freshDraftId },
    persisted: { selectedThreadId: null, draftThreadId: freshDraftId },
  });
  const requests = await page.evaluate(() => window.__draftHandoffHarness.state.requests);
  expect(requests.some((entry) => /DELETE|\/stop|\/cancel/i.test(entry))).toBe(false);
});
