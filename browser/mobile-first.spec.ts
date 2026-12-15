import { test, expect, type Page } from '@playwright/test';
import { mockAmplifySession } from './auth-session';
import {
  CHAT_CAPABILITIES,
  expectOnlyMockedCalls,
  mockClientBoundaries,
  mockFittingRoom,
} from './mock-boundaries';

test.use({ hasTouch: true });

const WEATHER = {
  locationName: 'Hangzhou, Zhejiang',
  temperature: '22',
  feelsLike: '24',
  icon: '100',
  conditionText: 'Sunny',
  humidity: '45',
  windDir: 'North',
  windScale: '1',
  obsTime: '2026-11-10T10:00:00Z',
  stale: false,
  clothingIndex: { suggestion: 'Light clothing is enough.' },
};

async function mockService(page: Page) {
  await mockClientBoundaries(page);
  await mockAmplifySession(page);
  await mockFittingRoom(page, { id: '99999999-9999-4999-8999-999999999999' });
  await page.route('http://localhost:3000/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    const responses: Record<string, unknown> = {
      '/users/me': { id: 'test-user-id', email: 'test@anywear.local', dailyCredits: 10 },
      '/wardrobe': [],
      '/wardrobe/categories': { categories: [] },
      '/outfits': { outfits: [] },
      '/weather/current': WEATHER,
      '/weather/top-cities': { locations: [] },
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
    return {
      height: nav.getBoundingClientRect().height,
      columns: getComputedStyle(wrapper).gridTemplateColumns.split(' ').filter(Boolean),
      cellBoxes: cells.map((cell) => {
        const box = cell.getBoundingClientRect();
        return { width: box.width, height: box.height };
      }),
      slots: cells.map((cell) => cell.getAttribute('aria-label') ?? cell.textContent?.trim() ?? ''),
    };
  });
}

test.afterEach(({ page }) => expectOnlyMockedCalls(page));

for (const viewport of [{ width: 320, height: 568 }, { width: 390, height: 844 }]) {
  test(`the five-slot phone shell is persistent and exclusive at ${viewport.width}px`, async ({ page }) => {
    await mockService(page);
    await page.setViewportSize(viewport);
    await page.goto('/dashboard');
    await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();
    await expect.poll(() => page.evaluate(() => matchMedia('(any-pointer: coarse)').matches)).toBe(true);

    const bar = mobileNav(page);
    await expect(bar).toBeVisible();
    const measured = await measureBar(page);
    expect(measured.slots).toEqual(['Dashboard', 'Wardrobe', 'Add wardrobe photo', 'Fitting Room', 'Settings']);
    await expect(bar.getByRole('button', { name: 'Add wardrobe photo', exact: true })).toHaveText('Add');
    expect(measured.columns).toHaveLength(5);
    expect(measured.cellBoxes).toHaveLength(5);
    expect(measured.height).toBeGreaterThanOrEqual(64);
    for (const cell of measured.cellBoxes) {
      expect(cell.width).toBeGreaterThanOrEqual(44);
      expect(cell.height).toBeGreaterThanOrEqual(64);
      expect(Math.abs(cell.width - measured.cellBoxes[0]!.width)).toBeLessThan(1);
    }
    const fittingLabel = bar.getByRole('link', { name: 'Fitting Room', exact: true }).locator('span');
    expect(await fittingLabel.evaluate((element) => ({
      text: element.textContent,
      clipped: getComputedStyle(element).textOverflow === 'ellipsis' || getComputedStyle(element).overflow === 'hidden',
      widthFits: element.scrollWidth <= element.clientWidth + 1,
    }))).toEqual({ text: 'Fitting Room', clipped: false, widthFits: true });

    await expect(page.getByRole('navigation', { name: 'Primary navigation' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Toggle Sidebar' })).toHaveCount(0);
    await expect(page.getByRole('dialog', { name: 'Sidebar' })).toHaveCount(0);
    await expect(bar.getByRole('link', { name: 'Dashboard', exact: true })).toHaveAttribute('aria-current', 'page');

    const beforeGrowth = measured.height;
    await page.evaluate(() => { document.documentElement.style.fontSize = '24px'; });
    await expect.poll(async () => (await measureBar(page)).height).toBeGreaterThan(beforeGrowth);
    await page.evaluate(() => { document.documentElement.style.fontSize = ''; });

    // Root links replace; Settings marks its descendants; /stylist marks no root.
    for (const [label, path] of [['Wardrobe', '/wardrobe'], ['Fitting Room', '/fitting-room'], ['Settings', '/settings']] as const) {
      await bar.getByRole('link', { name: label, exact: true }).click();
      await expect(page).toHaveURL(new RegExp(`${path}$`));
      await expect(bar).toBeVisible();
      await expect(bar.getByRole('link', { name: label, exact: true })).toHaveAttribute('aria-current', 'page');
    }
    await page.goto('/settings/account');
    await expect(page.getByRole('heading', { level: 1, name: 'Account information' })).toBeVisible();
    await expect(bar.getByRole('link', { name: 'Settings', exact: true })).toHaveAttribute('aria-current', 'page');
    await page.goto('/stylist');
    await expect(page.getByRole('heading', { level: 1, name: 'Stylist' })).toBeAttached();
    await expect(bar).toBeVisible();
    await expect(bar.locator('[aria-current]')).toHaveCount(0);
    const ask = page.getByRole('link', { name: 'Ask Stylist', exact: true });
    await expect(ask).toBeVisible();
    await expect(ask).toHaveAttribute('aria-current', 'page');
    const askBox = await ask.boundingBox();
    expect(askBox!.width).toBeGreaterThanOrEqual(44);
    expect(askBox!.height).toBeGreaterThanOrEqual(44);

    // No page-level horizontal scroll across protected routes.
    for (const path of ['/dashboard', '/wardrobe', '/fitting-room', '/settings', '/settings/account', '/stylist']) {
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

  // Reverse order remains within the same bar.
  await page.keyboard.press('Shift+Tab');
  await expect.poll(() => page.evaluate(() => (document.activeElement as HTMLElement)?.textContent?.trim())).toContain('Fitting Room');

  // Enter on a root link and on Add.
  await page.goto('/dashboard');
  await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();
  await bar.getByRole('link', { name: 'Wardrobe', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/wardrobe$/);

  await bar.getByRole('link', { name: 'Dashboard', exact: true }).click();
  await expect(page).toHaveURL(/\/dashboard$/);
  const add = bar.getByRole('button', { name: 'Add wardrobe photo', exact: true });
  await add.focus();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Shift+Tab');
  await expect(add).toBeFocused();
  const focusBox = await add.boundingBox();
  expect(focusBox!.width).toBeGreaterThanOrEqual(44);
  expect(focusBox!.height).toBeGreaterThanOrEqual(64);
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/wardrobe$/);
  const addDialog = page.getByRole('dialog', { name: 'Add Wardrobe Item' });
  await expect(addDialog).toHaveCount(1);
  await expect(page.locator('[data-slot="drawer-content"]')).toBeVisible();
  const geometry = await page.evaluate(() => {
    const popup = document.querySelector('[data-slot="drawer-popup"]') as HTMLElement;
    const header = document.querySelector('[data-slot="drawer-header"]') as HTMLElement;
    const footer = document.querySelector('[data-slot="drawer-footer"]') as HTMLElement;
    const body = document.querySelector('[data-app-overlay-body]') as HTMLElement;
    return {
      popupBottom: popup.getBoundingClientRect().bottom,
      popupTop: popup.getBoundingClientRect().top,
      viewportHeight: window.innerHeight,
      headerOutside: !body.contains(header) && header.parentElement === body.parentElement,
      footerOutside: !body.contains(footer) && footer.parentElement === body.parentElement,
      bodyOverflow: getComputedStyle(body).overflowY,
      headerShrink: getComputedStyle(header).flexShrink,
      footerShrink: getComputedStyle(footer).flexShrink,
    };
  });
  expect(geometry.popupTop).toBeGreaterThanOrEqual(0);
  expect(geometry.popupBottom).toBeLessThanOrEqual(geometry.viewportHeight + 1);
  expect(geometry.headerOutside).toBe(true);
  expect(geometry.footerOutside).toBe(true);
  expect(geometry.bodyOverflow).toBe('auto');
  expect(geometry.headerShrink).toBe('0');
  expect(geometry.footerShrink).toBe('0');

  await addDialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Add Wardrobe Item' })).toHaveCount(0);
  // Reload and Back cannot replay the consumed nonce intent.
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Wardrobe', exact: true })).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Add Wardrobe Item' })).toHaveCount(0);
  await page.goBack();
  await expect(page).toHaveURL(/\/dashboard$/);
  await page.goForward();
  await expect(page).toHaveURL(/\/wardrobe$/);
  await expect(page.getByRole('dialog', { name: 'Add Wardrobe Item' })).toHaveCount(0);

  // On Wardrobe the centre action invokes the same owner without a history entry.
  const historyBefore = await page.evaluate(() => history.length);
  await mobileNav(page).getByRole('button', { name: 'Add wardrobe photo', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Add Wardrobe Item' })).toHaveCount(1);
  expect(await page.evaluate(() => history.length)).toBe(historyBefore);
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
