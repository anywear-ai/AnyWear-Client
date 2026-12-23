import { test, expect, type Page } from '@playwright/test';
import { mockAmplifySession } from './auth-session';
import {
  CHAT_CAPABILITIES,
  expectOnlyMockedCalls,
  mockClientBoundaries,
  mockFittingRoom,
} from './mock-boundaries';
import { WEATHER_CURRENT_FIXTURE } from './fixtures';

test.use({ hasTouch: true });

async function mockService(page: Page) {
  await mockClientBoundaries(page);
  await mockAmplifySession(page);
  await mockFittingRoom(page, { id: '99999999-9999-4999-8999-999999999999' });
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
      '/vto/base-photos': [],
      '/vto/generations': { generations: [], total: 0, page: 1, limit: 12, nextPage: null },
    };
    if (!(path in responses)) return route.fallback();
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(responses[path]) });
  });
}

function mobileNav(page: Page) {
  return page.getByRole('navigation', { name: 'Mobile navigation' });
}

async function measureBar(page: Page) {
  return mobileNav(page).evaluate((nav) => {
    const wrapper = nav.firstElementChild as HTMLElement;
    const cells = Array.from(wrapper.children) as HTMLElement[];
    const navStyle = getComputedStyle(nav);
    return {
      height: nav.getBoundingClientRect().height,
      columns: getComputedStyle(wrapper).gridTemplateColumns.split(' ').filter(Boolean),
      borderTopWidth: navStyle.borderTopWidth,
      boxShadow: navStyle.boxShadow,
      cells: cells.map((cell) => {
        const box = cell.getBoundingClientRect();
        const style = getComputedStyle(cell);
        return {
          width: box.width,
          height: box.height,
          backgroundColor: style.backgroundColor,
          borderTopWidth: style.borderTopWidth,
          boxShadow: style.boxShadow,
          text: cell.innerText.trim(),
        };
      }),
      slots: cells.map((cell) => cell.getAttribute('aria-label') ?? cell.textContent?.trim() ?? ''),
    };
  });
}

test.afterEach(({ page }) => expectOnlyMockedCalls(page));

for (const viewport of [{ width: 320, height: 568 }, { width: 390, height: 844 }]) {
  test(`the five-slot icon-only phone shell is persistent and exclusive at ${viewport.width}px`, async ({ page }) => {
    await mockService(page);
    await page.setViewportSize(viewport);
    await page.goto('/dashboard');
    await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();
    await expect.poll(() => page.evaluate(() => matchMedia('(any-pointer: coarse)').matches)).toBe(true);

    const bar = mobileNav(page);
    await expect(bar).toBeVisible();
    const measured = await measureBar(page);
    expect(measured.slots).toEqual(['Dashboard', 'Wardrobe', 'Add wardrobe photo', 'Fitting Room', 'Settings']);
    expect(measured.columns).toHaveLength(5);
    expect(measured.cells).toHaveLength(5);
    expect(measured.borderTopWidth).toBe('0px');
    expect(measured.boxShadow).toBe('none');
    for (const cell of measured.cells) {
      // Every cell is a real, disjoint full-cell target with no painted box.
      expect(cell.width).toBeGreaterThanOrEqual(44);
      expect(cell.height).toBeGreaterThanOrEqual(44);
      expect(Math.abs(cell.width - measured.cells[0]!.width)).toBeLessThan(1);
      expect(cell.backgroundColor).toBe('rgba(0, 0, 0, 0)');
      expect(cell.borderTopWidth).toBe('0px');
      expect(cell.boxShadow).toBe('none');
      expect(cell.text).toBe('');
    }
    expect(await bar.locator('span').count()).toBe(0);

    await expect(page.getByRole('navigation', { name: 'Primary navigation' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Toggle Sidebar' })).toHaveCount(0);
    await expect(page.getByRole('dialog', { name: 'Sidebar' })).toHaveCount(0);
    await expect(bar.getByRole('link', { name: 'Dashboard', exact: true })).toHaveAttribute('aria-current', 'page');
    await expect(bar.getByRole('button', { name: 'Add wardrobe photo', exact: true }))
      .not.toHaveAttribute('aria-current');

    // Roots push and become the cued exact page; the cued root is a no-op.
    for (const [label, path] of [['Wardrobe', '/wardrobe'], ['Fitting Room', '/fitting-room'], ['Settings', '/settings']] as const) {
      await bar.getByRole('link', { name: label, exact: true }).click();
      await expect(page).toHaveURL(new RegExp(`${path}$`));
      await expect(bar).toBeVisible();
      await expect(bar.getByRole('link', { name: label, exact: true })).toHaveAttribute('aria-current', 'page');
    }
    const cued = bar.getByRole('link', { name: 'Settings', exact: true });
    const urlBefore = page.url();
    const historyBefore = await page.evaluate(() => history.length);
    await cued.click();
    expect(page.url()).toBe(urlBefore);
    expect(await page.evaluate(() => history.length)).toBe(historyBefore);

    await page.goto('/settings/account');
    await expect(page.getByRole('heading', { level: 1, name: 'Account information' })).toBeVisible();
    await expect(bar.getByRole('link', { name: 'Settings', exact: true })).toHaveAttribute('aria-current', 'location');
    await expect(page.getByRole('button', { name: 'Back to All settings', exact: true })).toBeVisible();
    const strip = page.getByRole('navigation', { name: 'Section navigation' });
    await expect(strip.getByRole('link', { name: 'Account', exact: true })).toHaveAttribute('aria-current', 'page');
    await expect(strip.getByRole('link')).toHaveCount(3);

    // The signed-in Workbench route itself carries the non-chat capability notice.
    await expect(page.locator('[data-slot="chat-capability-notice"]')).toHaveAttribute('data-state', 'unavailable');
    await expect(page.getByText('Stylist is unavailable')).toBeVisible();
    await expect(bar).toBeVisible();
    await expect(bar.getByRole('link', { name: 'Settings', exact: true })).toHaveAttribute('aria-current', 'location');
    await expect(page.getByRole('link', { name: 'Ask Stylist', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Ask Stylist', exact: true })).toHaveCount(0);
    await expect(page.getByRole('textbox', { name: 'Message input', exact: true })).toHaveCount(0);

    // No page-level horizontal scroll across protected routes.
    for (const path of ['/dashboard', '/wardrobe', '/fitting-room', '/settings', '/settings/account']) {
      await page.goto(path);
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    }
  });
}

test('all five bar controls are keyboard reachable in sequence with visible focus and activate', async ({ page }) => {
  await mockService(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/dashboard');
  await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();
  const bar = mobileNav(page);

  const first = bar.getByRole('link', { name: 'Dashboard', exact: true });
  await first.focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab');
  const order: string[] = [];
  for (let index = 0; index < 5; index += 1) {
    const state = await page.evaluate(() => {
      const element = document.activeElement as HTMLElement | null;
      if (!element) return null;
      const box = element.getBoundingClientRect();
      const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      return {
        name: element.getAttribute('aria-label') ?? element.textContent?.trim() ?? '',
        focusVisible: element.matches(':focus-visible'),
        focusCue: getComputedStyle(element).boxShadow !== 'none' || getComputedStyle(element).outlineStyle !== 'none',
        unobscured: hit === element || element.contains(hit),
      };
    });
    expect(state, `slot ${index}`).not.toBeNull();
    order.push(state!.name);
    expect(state!.focusVisible, `slot ${state!.name} has focus-visible`).toBe(true);
    expect(state!.focusCue, `slot ${state!.name} has a visible cue`).toBe(true);
    expect(state!.unobscured, `slot ${state!.name} is unobscured`).toBe(true);
    if (index < 4) await page.keyboard.press('Tab');
  }
  expect(order).toEqual(['Dashboard', 'Wardrobe', 'Add wardrobe photo', 'Fitting Room', 'Settings']);

  await page.goto('/dashboard');
  await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();
  await bar.getByRole('link', { name: 'Wardrobe', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/wardrobe$/);
  // #521: a top-level root reached from another root shows no Back or slot.
  await expect(page.getByTestId('top-row-back')).toHaveCount(0);
  await expect(page.getByTestId('top-row-back-slot')).toHaveCount(0);
  await expect(page.getByRole('tab', { name: 'Active', exact: true })).toBeVisible();

  const add = bar.getByRole('button', { name: 'Add wardrobe photo', exact: true });
  await add.focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab');
  await expect(add).toBeFocused();
  const focusBox = await add.boundingBox();
  expect(focusBox!.width).toBeGreaterThanOrEqual(44);
  expect(focusBox!.height).toBeGreaterThanOrEqual(44);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/wardrobe\/add-photo$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Add wardrobe photo' })).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('[data-slot="drawer-content"]')).toHaveCount(0);
});

test('767/768 swap exclusive navigation siblings without a mobile Sheet', async ({ page }) => {
  await mockService(page);
  await page.setViewportSize({ width: 767, height: 720 });
  await page.goto('/dashboard');
  await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();
  await expect(mobileNav(page)).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Primary navigation' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Toggle Sidebar' })).toHaveCount(0);
  await expect(page.getByRole('dialog', { name: 'Sidebar' })).toHaveCount(0);

  await page.setViewportSize({ width: 768, height: 720 });
  await expect(page.getByRole('navigation', { name: 'Primary navigation' })).toBeVisible();
  await expect(mobileNav(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Toggle Sidebar' })).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Sidebar' })).toHaveCount(0);

  await page.setViewportSize({ width: 767, height: 720 });
  await expect(mobileNav(page)).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Primary navigation' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Toggle Sidebar' })).toHaveCount(0);
  await expect(page.getByRole('dialog', { name: 'Sidebar' })).toHaveCount(0);
});

test('phone login keeps its real touch targets and never mounts the signed-in bar', async ({ page }) => {
  await mockClientBoundaries(page);
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto('/login');
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await expect(mobileNav(page)).toHaveCount(0);
  const boxes = await Promise.all([
    page.getByLabel('Email').boundingBox(),
    page.locator('#login-password').boundingBox(),
    page.getByRole('button', { name: 'Show password' }).boundingBox(),
    page.getByRole('button', { name: 'Sign in', exact: true }).boundingBox(),
    page.getByRole('link', { name: "Don't have an account? Sign up" }).boundingBox(),
  ]);
  for (const box of boxes) {
    expect(box).not.toBeNull();
    expect(box!.width).toBeGreaterThanOrEqual(44);
    expect(box!.height).toBeGreaterThanOrEqual(44);
  }
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});
