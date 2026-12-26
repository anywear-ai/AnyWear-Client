// Browser regression for the #559 post-send scroll jitter.
//
// The harness mounts the real Stylist thread (pinned assistant-ui
// ExternalStoreRuntime, SessionThread/ThreadPrimitive.Viewport) over a mocked
// HTTP boundary with six accepted turns. After sending, the viewport must stay
// at the bottom and every earlier message must stay rendered: the view must
// never jump back up to pin only the newest turn.

import { test, expect } from '@playwright/test';

interface ViewportSample {
  readonly t: number;
  readonly top: number;
  readonly distance: number;
  readonly count: number;
}

async function measure(page: import('@playwright/test').Page): Promise<ViewportSample> {
  return page.evaluate(() => {
    const el = document.querySelector('[data-slot="aui_thread-viewport"]') as HTMLElement;
    return {
      t: performance.now(),
      top: el.scrollTop,
      distance: el.scrollHeight - el.clientHeight - el.scrollTop,
      count: el.querySelectorAll('[data-message-id]').length,
    };
  });
}

test('multi-turn history stays bottom-anchored and fully rendered after sending', async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 720 });
  await page.goto('/browser/stylist-scroll-harness.html');

  const viewport = page.locator('[data-slot="aui_thread-viewport"]');
  await expect(viewport).toBeVisible();
  await expect(page.locator('[data-message-id]')).toHaveCount(12);
  await expect.poll(async () => (await measure(page)).distance, { timeout: 10_000 }).toBeLessThan(8);
  // The fixture is genuinely scrollable; this is not a viewport that cannot move.
  const before = await measure(page);
  expect(before.top).toBeGreaterThan(200);

  await page.evaluate(() => {
    const el = document.querySelector('[data-slot="aui_thread-viewport"]') as HTMLElement;
    const samples: ViewportSample[] = [];
    (window as unknown as { __scrollSamples: ViewportSample[] }).__scrollSamples = samples;
    const tick = (): void => {
      samples.push({
        t: performance.now(),
        top: el.scrollTop,
        distance: el.scrollHeight - el.clientHeight - el.scrollTop,
        count: el.querySelectorAll('[data-message-id]').length,
      });
      if ((window as unknown as { __scrollSampling?: boolean }).__scrollSampling !== false) {
        requestAnimationFrame(tick);
      }
    };
    (window as unknown as { __scrollSampling: boolean }).__scrollSampling = true;
    requestAnimationFrame(tick);
  });

  const composer = page.getByRole('textbox', { name: 'Message input', exact: true });
  await composer.fill('What should I wear this evening?');
  const send = page.getByRole('button', { name: 'Send message', exact: true });
  await expect(send).toBeEnabled();
  await send.click();

  await expect(page.getByText(/Answer 7: Here is the new recommendation/)).toBeVisible({ timeout: 15_000 });
  await expect.poll(async () => (await measure(page)).distance, { timeout: 10_000 }).toBeLessThan(8);
  await page.waitForTimeout(150);
  await page.evaluate(() => {
    (window as unknown as { __scrollSampling: boolean }).__scrollSampling = false;
  });
  const samples = await page.evaluate(
    () => (window as unknown as { __scrollSamples: ViewportSample[] }).__scrollSamples,
  );
  const after = await measure(page);
  const maxDistanceAfterSend = Math.max(...samples.map((sample) => sample.distance));
  const minCountAfterSend = Math.min(...samples.map((sample) => sample.count));
  console.log('scroll samples', {
    before,
    after,
    maxDistanceAfterSend,
    minCountAfterSend,
    sampleCount: samples.length,
    worst: samples.reduce((worst, sample) => (sample.distance > worst.distance ? sample : worst), samples[0]!),
  });

  // No top-anchor reserve / snapshot re-read may pull the viewport up away from
  // the bottom. (The bug pinned the newest user message to the top: hundreds of
  // pixels away from the bottom while the accepted reply arrived.)
  expect(maxDistanceAfterSend).toBeLessThan(150);

  // Every older turn stays in the rendered message list — never latest-only.
  expect(after.count).toBeGreaterThanOrEqual(14);
  expect(minCountAfterSend).toBeGreaterThanOrEqual(12);
  for (let turn = 1; turn <= 6; turn += 1) {
    await expect(page.locator(`[data-message-id="u-${turn}"]`)).toHaveCount(1);
    await expect(page.locator(`[data-message-id="a-${turn}"]`)).toHaveCount(1);
  }
  await expect(page.getByText(/Question 1: What should I wear/)).toBeAttached();
});
