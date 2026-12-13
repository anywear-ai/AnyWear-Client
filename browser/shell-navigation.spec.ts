import { test, expect, type Page } from '@playwright/test';
import { mockClientBoundaries, expectOnlyMockedCalls } from './mock-boundaries';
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
 * The two-level shell in a real browser: the five-slot bottom bar, the `Ctrl+/`
 * accelerator, the `aria-current` marker on each level, the names the
 * cross-repository scenarios keep, and the chrome arithmetic the routed page
 * consumes.
 *
 * Every Service and cloud boundary is mocked here, exactly like the neighbouring
 * specs; the session is the shared pair of unsigned synthetic tokens.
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

function mobileNav(page: Page) {
  return page.getByRole('navigation', { name: 'Mobile navigation' });
}

function chatEntry(page: Page) {
  return page.getByRole('link', { name: 'Ask Stylist', exact: true });
}

/** Waits for the profile read to settle, so its notice does not move the page card. */
async function waitForStylist(page: Page) {
  await expect(page.getByRole('heading', { level: 1, name: 'Stylist' })).toBeAttached();
  await expect(page.getByText('Checking your profile...', { exact: true })).toHaveCount(0);
}

test.afterEach(({ page }) => expectOnlyMockedCalls(page));

test.describe('the mobile root bar at 320px', () => {
  test('five 64px slots, the reserved centre, and no sideways scroll', async ({ page }) => {
    await mockService(page);
    await page.setViewportSize({ width: 320, height: 568 });
    await page.goto('/settings');
    await expect(page.getByRole('heading', { level: 1, name: 'Settings' })).toBeVisible();

    const bar = mobileNav(page);
    await expect(bar).toBeVisible();
    await expect(primaryNav(page)).toBeHidden();

    // Exactly five slots: the four roots and the reserved centre.
    const slots = bar.locator('> *');
    await expect(slots).toHaveCount(5);
    for (let index = 0; index < 5; index += 1) {
      const box = await slots.nth(index).boundingBox();
      expect(box, `slot ${index} has a box`).not.toBeNull();
      expect(Math.abs((box?.width ?? 0) - 64), `slot ${index} is a fifth of 320px`).toBeLessThanOrEqual(1);
    }

    // The centre is a placeholder, not a control.
    const centre = slots.nth(2);
    await expect(centre).toHaveAttribute('aria-hidden', 'true');
    await expect(centre.locator('a, button, input, [tabindex]')).toHaveCount(0);

    // Tab from Wardrobe skips the centre and lands on Fitting Room.
    await bar.getByRole('link', { name: 'Wardrobe', exact: true }).focus();
    await page.keyboard.press('Tab');
    await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute('href') ?? null))
      .toBe('/fitting-room');
    await expect(bar.getByRole('link', { name: 'Fitting Room', exact: true })).toBeFocused();

    // The document never scrolls sideways, and the bar fits inside the 96px
    // clearance `main` reserves for it.
    const widths = await page.evaluate(() => ({
      scroll: document.documentElement.scrollWidth,
      client: document.documentElement.clientWidth,
    }));
    expect(widths.scroll).toBe(widths.client);

    const barHeight = await bar.evaluate((element) => element.getBoundingClientRect().height);
    expect(barHeight).toBeGreaterThan(44);
    expect(barHeight).toBeLessThan(96);
    const mainPaddingBottom = await page.locator('main').evaluate(
      (element) => Number.parseFloat(getComputedStyle(element).paddingBottom),
    );
    expect(mainPaddingBottom).toBeGreaterThanOrEqual(barHeight);

    // `Fitting Room` wraps at its own space into two lines: no ellipsis, no
    // overlap with its neighbours.
    const label = bar.getByRole('link', { name: 'Fitting Room' }).locator('span');
    const metrics = await label.evaluate((element) => {
      const range = document.createRange();
      range.selectNodeContents(element);
      const lines = [...range.getClientRects()].length;
      const labelBox = element.getBoundingClientRect();
      const slotBox = element.closest('a')!.getBoundingClientRect();
      return {
        lines,
        textOverflow: getComputedStyle(element).textOverflow,
        labelWidth: labelBox.width,
        slotWidth: slotBox.width,
        slotHeight: slotBox.height,
      };
    });
    expect(metrics.lines).toBe(2);
    expect(metrics.textOverflow).not.toBe('ellipsis');
    expect(metrics.labelWidth).toBeLessThanOrEqual(metrics.slotWidth + 0.5);
    expect(metrics.slotHeight).toBeGreaterThanOrEqual(44);

    const slotBoxes = await slots.evaluateAll(
      (elements) => elements.map((element) => {
        const box = element.getBoundingClientRect();
        return { left: box.left, right: box.right };
      }),
    );
    for (let index = 0; index < slotBoxes.length - 1; index += 1) {
      expect(slotBoxes[index].right, `slot ${index} does not overlap slot ${index + 1}`)
        .toBeLessThanOrEqual(slotBoxes[index + 1].left + 0.5);
    }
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

    // The composer's textarea owns the chord: the handler returns before it
    // cancels, so no navigation and no swallowed keystroke.
    const composer = page.getByLabel('Chat message');
    await composer.focus();
    await page.keyboard.press('Control+/');
    await expect(page).toHaveURL(/\/stylist$/);
    await expect(composer).toBeFocused();
    expect(await page.evaluate(() => Reflect.get(window, '__shortcutPrevented'))).toEqual([true, false]);

    // An open dialog takes the chord too.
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

    // The entry is current and tinted; the row names Stylist with no tab strip.
    await expect(chatEntry(page)).toHaveAttribute('aria-current', 'page');
    const activeBackground = await chatEntry(page).evaluate((link) => getComputedStyle(link).backgroundColor);
    await expect(page.locator('span:text-is("Stylist")')).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Section navigation' })).toHaveCount(0);

    // No root item claims the chat route.
    await expect(primaryNav(page).locator('a[aria-current]')).toHaveCount(0);
    await expect(mobileNav(page).locator('a[aria-current]')).toHaveCount(0);

    await page.goto('/settings/account');
    await expect(page.getByRole('heading', { level: 1, name: 'Account information' })).toBeVisible();
    await expect(chatEntry(page)).toBeVisible();
    await expect(chatEntry(page)).not.toHaveAttribute('aria-current');
    await expect(chatEntry(page)).not.toHaveCSS('background-color', activeBackground);

    const strip = page.getByRole('navigation', { name: 'Section navigation' });
    await expect(strip.getByRole('link', { name: 'Account', exact: true }))
      .toHaveAttribute('aria-current', 'page');
    await expect(primaryNav(page).getByRole('link', { name: 'Settings', exact: true }))
      .toHaveAttribute('aria-current', 'true');

    // The strip is three links to routes, not ARIA tabs.
    await expect(strip.locator('a')).toHaveCount(3);
    await expect(page.locator('[role="tablist"], [role="tab"], [role="tabpanel"]')).toHaveCount(0);
  });
});

test.describe('the account names the cross-repository scenarios keep', () => {
  test('Logout and Account settings at 1280, the two-step path at 320', async ({ page }) => {
    await mockService(page);
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto('/dashboard');
    await expect(page.getByRole('heading', { name: 'Today', exact: true })).toBeVisible();

    await expect(page.getByRole('link', { name: 'Account settings', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Logout', exact: true })).toBeVisible();

    // Below `sm` the bar is the whole root navigation: neither control renders.
    await page.setViewportSize({ width: 320, height: 568 });
    await expect(page.getByRole('link', { name: 'Account settings', exact: true })).toBeHidden();
    await expect(page.getByRole('button', { name: 'Logout', exact: true })).toBeHidden();

    await mobileNav(page).getByRole('link', { name: 'Settings', exact: true }).click();
    await expect(page).toHaveURL(/\/settings$/);
    await page.getByRole('button', { name: 'Log out' }).click();
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  });
});

interface ChromeMeasurement {
  name: string;
  width: number;
  height: number;
  cardHeight: number;
  /** Only the viewports below `sm` have the fixed bar. */
  barGap?: number;
  /** The fixed bar's border-box height, border included. */
  barHeight?: number;
  /** Distance from the card's bottom edge to the viewport's bottom. */
  bottomGap?: number;
  columnWidth?: number;
  mainContentWidth?: number;
}

// The chrome arithmetic §7.1 fixes: `44 + 24 + 24` above `sm` and
// `44 + 24 + 96` below it, so the page card is exactly the viewport minus the
// shell. Every value below is a `getBoundingClientRect()` read, not a design
// estimate. The 1280 content width is not asserted: `lg:px-8` applies at that
// width, so the content box is 1072 - 64 = 1008px, not the 1024px that
// `sm:px-6` alone would leave.
const MEASUREMENTS: ChromeMeasurement[] = [
  { name: '1280x720', width: 1280, height: 720, cardHeight: 628, bottomGap: 24, columnWidth: 1072 },
  { name: '640x720', width: 640, height: 720, cardHeight: 628, columnWidth: 432, mainContentWidth: 384 },
  { name: '390x844', width: 390, height: 844, cardHeight: 680, barGap: 42, barHeight: 54 },
  { name: '320x568', width: 320, height: 568, cardHeight: 404, barGap: 26, barHeight: 70, mainContentWidth: 288 },
];

test.describe('the routed page consumes exactly the shell-adjusted budget', () => {
  for (const measurement of MEASUREMENTS) {
    test(`the stylist card fits ${measurement.name}`, async ({ page }) => {
      await mockService(page);
      await page.setViewportSize({ width: measurement.width, height: measurement.height });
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
        const mainStyle = getComputedStyle(main);
        const column = main.parentElement;
        const columnBox = column?.getBoundingClientRect();
        const bar = document.querySelector('nav[aria-label="Mobile navigation"]');
        return {
          cardHeight: cardBox.height,
          cardBottom: cardBox.bottom,
          viewportHeight: window.innerHeight,
          mainContentWidth: mainBox.width
            - Number.parseFloat(mainStyle.paddingLeft)
            - Number.parseFloat(mainStyle.paddingRight),
          columnWidth: columnBox?.width ?? 0,
          barTop: bar?.getBoundingClientRect().top ?? null,
          barHeight: bar?.getBoundingClientRect().height ?? null,
        };
      });

      expect(Math.abs(observed.cardHeight - measurement.cardHeight),
        `card height at ${measurement.name}`).toBeLessThanOrEqual(0.5);

      if (measurement.bottomGap !== undefined) {
        expect(Math.abs((observed.viewportHeight - observed.cardBottom) - measurement.bottomGap),
          `card bottom gap at ${measurement.name}`).toBeLessThanOrEqual(0.5);
      }
      if (measurement.barGap !== undefined) {
        expect(observed.barTop, 'the fixed bar is present below sm').not.toBeNull();
        expect(Math.abs(((observed.barTop ?? 0) - observed.cardBottom) - measurement.barGap),
          `clearance above the bar at ${measurement.name}`).toBeLessThanOrEqual(0.5);
      }
      if (measurement.barHeight !== undefined) {
        expect(Math.abs((observed.barHeight ?? 0) - measurement.barHeight),
          `bar height at ${measurement.name}`).toBeLessThanOrEqual(0.5);
      }
      if (measurement.mainContentWidth !== undefined) {
        expect(Math.abs(observed.mainContentWidth - measurement.mainContentWidth),
          `main content width at ${measurement.name}`).toBeLessThanOrEqual(0.5);
      }
      if (measurement.columnWidth !== undefined) {
        expect(Math.abs(observed.columnWidth - measurement.columnWidth),
          `content column width at ${measurement.name}`).toBeLessThanOrEqual(0.5);
      }
    });
  }
});
