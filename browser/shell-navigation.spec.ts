import { test, expect, type Page } from '@playwright/test';
import { mockClientBoundaries, expectOnlyMockedCalls, CHAT_CAPABILITIES } from './mock-boundaries';
import { mockAmplifySession } from './auth-session';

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
      '/users/me': { id: 'test-user-id', email: 'test@anywear.local', dailyCredits: 10 },
      '/wardrobe': [],
      '/wardrobe/categories': { categories: [] },
      '/outfits': { outfits: [] },
      '/weather/current': WEATHER,
      '/weather/top-cities': { locations: [] },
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

async function openMobileSidebar(page: Page) {
  await sidebarToggle(page).click();
  const sheet = page.getByRole('dialog', { name: 'Sidebar' });
  await expect(sheet).toBeVisible();
  return sheet;
}

async function waitForStylist(page: Page) {
  await expect(page.getByRole('heading', { level: 1, name: 'Stylist' })).toBeAttached();
  await expect(page.getByText('Checking your profile...', { exact: true })).toHaveCount(0);
}

test.afterEach(({ page }) => expectOnlyMockedCalls(page));

test.describe('official Sidebar + mobile Sheet navigation (D14)', () => {
  test('the 320px shell opens the official Sheet with every root and has no bottom bar', async ({ page }) => {
    await mockService(page);
    await page.setViewportSize({ width: 320, height: 568 });
    await page.goto('/settings');
    await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();

    // There is no bottom bar and no permanently visible navigation below `md`.
    await expect(page.getByRole('navigation', { name: 'Mobile navigation' })).toHaveCount(0);
    await expect(page.locator('nav[aria-label="Mobile navigation"]')).toHaveCount(0);
    await expect(primaryNav(page)).toBeHidden();
    await expect(sidebarToggle(page)).toBeVisible();

    const sheet = await openMobileSidebar(page);
    for (const label of ['Dashboard', 'Wardrobe', 'Fitting Room', 'Settings']) {
      await expect(sheet.getByRole('link', { name: label, exact: true })).toBeVisible();
    }
    await expect(sheet.getByRole('link', { name: 'Settings', exact: true }))
      .toHaveAttribute('aria-current', 'page');
    await expect(sheet.getByRole('link', { name: 'Account settings', exact: true })).toBeVisible();
    await expect(sheet.getByRole('button', { name: 'Logout', exact: true })).toBeVisible();

    // Choosing a destination navigates in the same document and closes the Sheet.
    await sheet.getByRole('link', { name: 'Wardrobe', exact: true }).click();
    await expect(page).toHaveURL(/\/wardrobe$/);
    await expect(page.getByRole('dialog', { name: 'Sidebar' })).toBeHidden();
    await expect(page.getByRole('heading', { name: 'Wardrobe', exact: true })).toBeVisible();

    await expect.poll(async () => page.evaluate(() => ({
      scroll: document.documentElement.scrollWidth,
      client: document.documentElement.clientWidth,
    }))).toEqual({ scroll: 320, client: 320 });
  });
});

test.describe('the Ctrl+/ accelerator', () => {
  test('opens /stylist and yields to an editable field or an open dialog', async ({ page }) => {
    await mockService(page);
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto('/dashboard');
    await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();

    // Records whether the event arrived already cancelled by the shell's handler.
    await page.evaluate(() => {
      Reflect.set(window, '__shortcutPrevented', [] as boolean[]);
      window.addEventListener('keydown', (event) => {
        if ((event.ctrlKey || event.metaKey) && (event.key === '/' || event.code === 'Slash')) {
          (Reflect.get(window, '__shortcutPrevented') as boolean[]).push(event.defaultPrevented);
        }
      });
    });

    await expect(chatEntry(page)).toHaveAttribute('aria-keyshortcuts', 'Control+/');

    await page.keyboard.press('Control+/');
    await expect(page).toHaveURL(/\/stylist$/);
    await waitForStylist(page);
    expect(await page.evaluate(() => Reflect.get(window, '__shortcutPrevented'))).toEqual([true]);

    // The official composer textarea owns the chord: the handler returns before
    // it cancels, so no navigation and no swallowed keystroke.
    const composer = page.getByRole('textbox', { name: 'Message input', exact: true });
    await composer.focus();
    await page.keyboard.press('Control+/');
    await expect(page).toHaveURL(/\/stylist$/);
    await expect(composer).toBeFocused();
    expect(await page.evaluate(() => Reflect.get(window, '__shortcutPrevented'))).toEqual([true, false]);

    // An open official Dialog takes the chord too.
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
    expect(await page.evaluate(() => Reflect.get(window, '__shortcutPrevented'))).toEqual([false]);
  });
});

test.describe('aria-current names one level at a time', () => {
  test('/stylist marks the entry only; /settings/account marks the root and its tab', async ({ page }) => {
    await mockService(page);
    await page.setViewportSize({ width: 1280, height: 720 });

    await page.goto('/stylist');
    await waitForStylist(page);

    await expect(chatEntry(page)).toHaveAttribute('aria-current', 'page');
    await expect(page.locator('span:text-is("Stylist")')).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Section navigation' })).toHaveCount(0);
    await expect(primaryNav(page).locator('a[aria-current]')).toHaveCount(0);

    await page.goto('/settings/account');
    await expect(page.getByRole('heading', { level: 1, name: 'Account information' })).toBeVisible();
    await expect(chatEntry(page)).toBeVisible();
    await expect(chatEntry(page)).not.toHaveAttribute('aria-current');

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
  test('Logout and Account settings at 1280, the Sheet path at 320', async ({ page }) => {
    await mockService(page);
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto('/dashboard');
    await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();

    await expect(page.getByRole('link', { name: 'Account settings', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Logout', exact: true })).toBeVisible();

    // Below `md` the official Sheet is the navigation: closed, neither name renders.
    await page.setViewportSize({ width: 320, height: 568 });
    await expect(page.getByRole('link', { name: 'Account settings', exact: true })).toBeHidden();
    await expect(page.getByRole('button', { name: 'Logout', exact: true })).toBeHidden();

    const sheet = await openMobileSidebar(page);
    await expect(sheet.getByRole('link', { name: 'Account settings', exact: true })).toBeVisible();
    await expect(sheet.getByRole('button', { name: 'Logout', exact: true })).toBeVisible();
    await sheet.getByRole('link', { name: 'Settings', exact: true }).click();
    await expect(page).toHaveURL(/\/settings$/);
    await expect(page.getByRole('dialog', { name: 'Sidebar' })).toBeHidden();

    await page.getByRole('button', { name: 'Log out' }).click();
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  });
});

test.describe('the stylist thread fits the viewport inside the shell', () => {
  for (const viewport of [
    { width: 1280, height: 720 },
    { width: 640, height: 720 },
    { width: 390, height: 844 },
    { width: 320, height: 568 },
  ]) {
    test(`the stylist card fits ${viewport.width}x${viewport.height}`, async ({ page }) => {
      await mockService(page);
      await page.setViewportSize(viewport);
      await page.goto('/stylist');
      await waitForStylist(page);

      const observed = await page.evaluate(() => {
        const main = document.querySelector('main');
        const card = main?.querySelector('h1')?.parentElement;
        if (!(main instanceof HTMLElement) || !(card instanceof HTMLElement)) {
          throw new Error('the stylist card did not render inside main');
        }
        const cardBox = card.getBoundingClientRect();
        const mainBox = main.getBoundingClientRect();
        return {
          cardHeight: cardBox.height,
          cardBottom: cardBox.bottom,
          mainWidth: mainBox.width,
          viewportHeight: window.innerHeight,
          viewportWidth: window.innerWidth,
          scrollWidth: document.documentElement.scrollWidth,
          clientWidth: document.documentElement.clientWidth,
        };
      });

      expect(observed.cardHeight).toBeGreaterThan(200);
      expect(observed.cardBottom).toBeLessThanOrEqual(observed.viewportHeight + 1);
      expect(observed.mainWidth).toBeGreaterThan(0);
      expect(observed.scrollWidth).toBe(observed.clientWidth);
      await expect(page.getByRole('textbox', { name: 'Message input' })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Send message' })).toBeVisible();
    });
  }
});
