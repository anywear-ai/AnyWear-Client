import { test, expect } from './fixtures';

// `/mirror` and `/stylist` are referenced intentionally: these retired paths
// must render no redirect and no page, exactly like a path the router has never
// known. The guard route was removed, so `/stylist` is not special in any
// capability state.
const RETIRED_PATH = '/mirror';
const REMOVED_GUARD_PATH = '/stylist';
const UNKNOWN_PATH = '/this-path-does-not-exist-408';

/**
 * The Fitting Room is the only try-on route.
 *
 * `/mirror` retired without a redirect, so it and a path the router has never
 * known must land on the same unmatched-route result: the auth bootstrap
 * settles, the route tree renders no page at all, and the URL stays put.
 */
test('the retired /mirror and removed-guard /stylist paths render the same unmatched result as an unknown path', async ({ authenticatedPage: page }) => {
  async function visit(path: string): Promise<string> {
    await page.goto(path);
    // `Setting up your wardrobe...` is the bootstrap's full-page loading screen.
    // Waiting for it to clear, plus one frame, leaves time for a redirect to
    // happen before the assertions below read the page.
    await expect(page.getByText('Setting up your wardrobe...', { exact: true })).toHaveCount(0);
    await page.evaluate(() => new Promise<void>((resolve) => {
      requestAnimationFrame(() => resolve());
    }));

    // A redirect would replace the URL and mount the Fitting Room's shell.
    await expect(page).toHaveURL(new RegExp(`${path}$`));
    await expect(page.locator('main')).toHaveCount(0);
    await expect(page.locator('nav')).toHaveCount(0);
    await expect(page.getByRole('heading', { name: /fitting room/i })).toHaveCount(0);

    return page.locator('#root').innerHTML();
  }

  const retiredHtml = await visit(RETIRED_PATH);
  const removedGuardHtml = await visit(REMOVED_GUARD_PATH);
  const unknownHtml = await visit(UNKNOWN_PATH);

  // All three are the empty unmatched-route result: nothing declared a page for them.
  expect(retiredHtml).toBe(unknownHtml);
  expect(removedGuardHtml).toBe(unknownHtml);
});
