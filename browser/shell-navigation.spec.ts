import { test, expect, type Page } from '@playwright/test';
import { mockClientBoundaries, expectOnlyMockedCalls, CHAT_CAPABILITIES } from './mock-boundaries';
import { mockAmplifySession } from './auth-session';
import { WEATHER_CURRENT_FIXTURE } from './fixtures';
import { installLayerRoutes } from './stylist-layer-harness';

/**
 * The signed-in shell in a real browser: the official shadcn `Sidebar`, its own
 * mobile `Sheet` (D14), the `Ctrl+/` accelerator, the account names other
 * repos locate, and the chat card fitting the viewport.
 */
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

function primaryNav(page: Page) {
  return page.getByRole('navigation', { name: 'Primary navigation' });
}

function sidebarToggle(page: Page) {
  return page.getByRole('button', { name: 'Toggle Sidebar' });
}

function chatEntry(page: Page) {
  return page.getByRole('link', { name: 'Ask Stylist', exact: true });
}

test.afterEach(({ page }) => expectOnlyMockedCalls(page));

test.describe('phone five-slot navigation', () => {
  test('the 320px shell shows the persistent bar with every root and no mobile Sheet', async ({ page }) => {
    await mockService(page);
    await page.setViewportSize({ width: 320, height: 568 });
    await page.goto('/settings');
    await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();

    const mobileNav = page.getByRole('navigation', { name: 'Mobile navigation' });
    await expect(mobileNav).toBeVisible();
    await expect(primaryNav(page)).toBeHidden();
    await expect(sidebarToggle(page)).toHaveCount(0);
    await expect(page.getByRole('dialog', { name: 'Sidebar' })).toHaveCount(0);
    for (const label of ['Dashboard', 'Wardrobe', 'Fitting Room', 'Settings']) {
      await expect(mobileNav.getByRole('link', { name: label, exact: true })).toBeVisible();
    }
    await expect(mobileNav.getByRole('button', { name: 'Add wardrobe photo', exact: true })).toBeVisible();
    await expect(mobileNav.getByRole('link', { name: 'Settings', exact: true }))
      .toHaveAttribute('aria-current', 'page');

    // Choosing a destination navigates in the same document; the bar persists.
    await mobileNav.getByRole('link', { name: 'Wardrobe', exact: true }).click();
    await expect(page).toHaveURL(/\/wardrobe$/);
    await expect(page.getByRole('heading', { name: 'Wardrobe', exact: true })).toBeVisible();
    await expect(mobileNav).toBeVisible();

    await expect.poll(async () => page.evaluate(() => ({
      scroll: document.documentElement.scrollWidth,
      client: document.documentElement.clientWidth,
    }))).toEqual({ scroll: 320, client: 320 });
  });
});

test.describe('the Ctrl+/ accelerator', () => {
  test('Ctrl+/ summons the layer without navigation and yields to an editable field or an open dialog', async ({ page }) => {
    await mockService(page);
    await installLayerRoutes(page, { threadId: '11111111-1111-4111-8111-111111111111' });
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto('/dashboard');
    await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();

    // The retired top-row chat entry does not exist in any state; the app-shell
    // launcher is the only entry and owns the inherited Ctrl+/ hint.
    await expect(chatEntry(page)).toHaveCount(0);
    const launcher = page.getByRole('button', { name: 'Ask Stylist', exact: true });
    await expect(launcher).toHaveAttribute('aria-keyshortcuts', 'Control+/');

    // Records whether the event arrived already cancelled by the layer's handler.
    await page.evaluate(() => {
      Reflect.set(window, '__shortcutPrevented', [] as boolean[]);
      window.addEventListener('keydown', (event) => {
        if ((event.ctrlKey || event.metaKey) && (event.key === '/' || event.code === 'Slash')) {
          (Reflect.get(window, '__shortcutPrevented') as boolean[]).push(event.defaultPrevented);
        }
      });
    });

    await page.keyboard.press('Control+/');
    await expect(page.getByRole('region', { name: 'Stylist' })).toBeVisible();
    await expect(page).toHaveURL(/\/dashboard$/);
    expect(await page.evaluate(() => Reflect.get(window, '__shortcutPrevented'))).toEqual([true]);

    // The official composer textarea owns the chord: the handler returns before
    // it cancels, so the layer stays open and the keystroke is not swallowed.
    const composer = page.getByRole('textbox', { name: 'Message input', exact: true });
    await composer.focus();
    await page.keyboard.press('Control+/');
    await expect(page).toHaveURL(/\/dashboard$/);
    await expect(composer).toBeFocused();
    expect(await page.evaluate(() => Reflect.get(window, '__shortcutPrevented'))).toEqual([true, false]);

    // An open official Dialog takes the chord too: no summon and no swallowed keystroke.
    await page.goto('/wardrobe');
    await expect(page.getByRole('heading', { name: 'Wardrobe', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Add Item' }).click();
    const dialog = page.getByRole('dialog', { name: 'Add Wardrobe Item' });
    await expect(dialog).toBeVisible();
    await page.evaluate(() => {
      Reflect.set(window, '__shortcutPrevented', [] as boolean[]);
      window.addEventListener('keydown', (event) => {
        if ((event.ctrlKey || event.metaKey) && (event.key === '/' || event.code === 'Slash')) {
          (Reflect.get(window, '__shortcutPrevented') as boolean[]).push(event.defaultPrevented);
        }
      });
    });
    await page.keyboard.press('Control+/');
    await expect(page).toHaveURL(/\/wardrobe$/);
    await expect(dialog).toBeVisible();
    await expect(page.getByRole('region', { name: 'Stylist' })).toHaveCount(0);
    expect(await page.evaluate(() => Reflect.get(window, '__shortcutPrevented'))).toEqual([false]);
  });
});

test.describe('aria-current names one level at a time', () => {
  test('there is no chat entry and /settings/account marks the root and its tab', async ({ page }) => {
    await mockService(page);
    await page.setViewportSize({ width: 1280, height: 720 });

    await page.goto('/dashboard');
    await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();
    await expect(page.locator('[data-slot="chat-capability-notice"]')).toHaveAttribute('data-state', 'unavailable');
    await expect(page.getByText('Stylist is unavailable')).toBeVisible();
    await expect(chatEntry(page)).toHaveCount(0);
    await expect(page.getByRole('textbox', { name: 'Message input', exact: true })).toHaveCount(0);
    await expect(page.getByRole('navigation', { name: 'Section navigation' })).toHaveCount(0);
    await expect(primaryNav(page).getByRole('link', { name: 'Dashboard', exact: true }))
      .toHaveAttribute('aria-current', 'page');

    await page.goto('/settings/account');
    await expect(page.getByRole('heading', { level: 1, name: 'Account information' })).toBeVisible();
    await expect(chatEntry(page)).toHaveCount(0);

    const strip = page.getByRole('navigation', { name: 'Section navigation' });
    await expect(strip.getByRole('link', { name: 'Account', exact: true }))
      .toHaveAttribute('aria-current', 'page');
    await expect(primaryNav(page).getByRole('link', { name: 'Settings', exact: true }))
      .toHaveAttribute('aria-current', 'page');

    // The strip is three links to routes, not ARIA tabs.
    await expect(strip.locator('a')).toHaveCount(3);
    await expect(page.locator('[role="tablist"], [role="tab"], [role="tabpanel"]')).toHaveCount(0);
  });
});

test.describe('the account names the cross-repository scenarios keep', () => {
  test('Logout and Account settings at 1280, Settings then Log out on phone', async ({ page }) => {
    await mockService(page);
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto('/dashboard');
    await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();

    await expect(page.getByRole('link', { name: 'Account settings', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Logout', exact: true })).toBeVisible();

    // Phone uses Settings then its live Log out entry; the bar persists.
    await page.setViewportSize({ width: 320, height: 568 });
    await expect(page.getByRole('link', { name: 'Account settings', exact: true })).toBeHidden();
    await expect(page.getByRole('button', { name: 'Logout', exact: true })).toBeHidden();
    await page.getByRole('navigation', { name: 'Mobile navigation' })
      .getByRole('link', { name: 'Settings', exact: true }).click();
    await expect(page).toHaveURL(/\/settings$/);

    await page.getByRole('button', { name: 'Log out' }).click();
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  });
});

test.describe('the inline capability notice fits an ordinary Workbench route inside the shell', () => {
  for (const viewport of [
    { width: 1280, height: 720 },
    { width: 640, height: 720 },
    { width: 390, height: 844 },
    { width: 320, height: 568 },
  ]) {
    test(`the capability notice fits ${viewport.width}x${viewport.height}`, async ({ page }) => {
      await mockService(page);
      await page.setViewportSize(viewport);
      await page.goto('/dashboard');
      await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();
      await expect(page.locator('[data-slot="chat-capability-notice"]')).toHaveAttribute('data-state', 'unavailable');
      await expect(page.getByText('Stylist is unavailable')).toBeVisible();
      await expect(page.getByRole('textbox', { name: 'Message input', exact: true })).toHaveCount(0);
      await expect(page.locator('[data-slot="stylist-layer"]')).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Refresh', exact: true })).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    });
  }
});
