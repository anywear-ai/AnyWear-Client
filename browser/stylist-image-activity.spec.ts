// Browser regression for #559 show_wardrobe_images image activities.
//
// Default mode serves a real accepted assistant message with text, a
// show_wardrobe_images tool_call/tool_result and image_activity (4 refs).
// `?stream` emits a live SSE tool end frame with the same refs before done and
// then replaces the ephemeral state with the accepted snapshot.

import { test, expect, type Page } from '@playwright/test';

test.use({ video: 'on' });

const IMAGE_IDS = [
  '77777777-7777-4777-8777-777777777777',
  '88888888-8888-4888-8888-888888888888',
  '99999999-9999-4999-8999-999999999999',
  'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
] as const;
const IMAGE_NAMES = ['Wool coat', 'Leather boots', 'Silk scarf', 'Cotton shirt'] as const;

type ImageHarnessWindow = Window & {
  __imageActivitySamples: { readonly items: number; readonly activities: number }[];
  __imageActivityHarness: {
    readonly state: {
      readonly imageUrlRequests: readonly (readonly string[])[];
      readonly toolEndSent: boolean;
      readonly doneSent: boolean;
      readonly requests: readonly string[];
    };
    waitingForFinish: () => boolean;
    releaseFinish: () => boolean;
    waitingForInitialHistory: () => boolean;
    releaseInitialHistory: () => void;
  };
};

function normalizeText(value: string): string {
  return value.replaceAll('●', '').replace(/\s+/g, ' ').trim();
}

async function installImageSampler(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const samples: { items: number; activities: number }[] = [];
    (window as unknown as ImageHarnessWindow).__imageActivitySamples = samples;
    const tick = (): void => {
      samples.push({
        items: document.querySelectorAll('[data-slot="anywear-image-item"]').length,
        activities: document.querySelectorAll('[data-slot="anywear-image-activity"]').length,
      });
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

async function routeSignedImages(page: Page): Promise<void> {
  await page.route('https://signed.example.test/**', (route) => route.fulfill({
    status: 200,
    contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"></svg>',
  }));
}

async function expectResolvedImages(page: Page): Promise<void> {
  const items = page.locator('[data-slot="anywear-image-item"]');
  await expect(items).toHaveCount(4);
  for (let index = 0; index < IMAGE_IDS.length; index += 1) {
    const imageId = IMAGE_IDS[index]!;
    const item = page.locator(`[data-slot="anywear-image-item"][data-image-id="${imageId}"]`);
    await expect(item).toHaveCount(1);
    await expect(item.locator('img')).toHaveAttribute('src', `https://signed.example.test/display/${imageId}.svg`);
    await expect(item).toContainText(IMAGE_NAMES[index]!);
  }
}

async function expectNoSignedUrlsInStorage(page: Page): Promise<void> {
  const storage = await page.evaluate(() => JSON.stringify({
    local: { ...localStorage },
    session: { ...sessionStorage },
  }));
  expect(storage).not.toContain('signed.example.test');
}

async function expectOwnerScopedResolve(page: Page): Promise<void> {
  const requests = await page.evaluate(
    () => (window as unknown as ImageHarnessWindow).__imageActivityHarness.state.imageUrlRequests,
  );
  expect(requests.length).toBeGreaterThan(0);
  expect(requests.flat()).toEqual(expect.arrayContaining([...IMAGE_IDS]));
  expect((await page.evaluate(
    () => (window as unknown as ImageHarnessWindow).__imageActivityHarness.state.requests,
  )).filter((entry) => entry === 'POST /images/urls').length).toBeGreaterThan(0);
}

async function expectToolUiPreserved(page: Page): Promise<void> {
  const group = page.getByRole('button', { name: '1 tool call', exact: true });
  await expect(group).toBeVisible();
  // The existing official tool disclosure still opens and names the tool.
  await group.click();
  await expect(page.getByText('show_wardrobe_images')).toBeVisible();
}

async function assistantTextOrder(page: Page): Promise<{ readonly text: number; readonly tool: number }> {
  const text = normalizeText(await page.locator('[data-slot="aui_assistant-message-root"]').last().innerText());
  return {
    text: text.indexOf('Here are four pieces from your wardrobe.'),
    tool: text.indexOf('1 tool call'),
  };
}

test('an existing thread shows the history skeleton during the gated initial history read, not welcome suggestions', async ({ page }) => {
  await routeSignedImages(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/browser/stylist-image-activity-harness.html?gated');
  await expect.poll(() => page.evaluate(
    () => (window as unknown as ImageHarnessWindow).__imageActivityHarness.waitingForInitialHistory(),
  )).toBe(true);
  await expect(page.locator('[data-slot="aui_thread-history-skeleton"]')).toBeVisible();
  await expect(page.locator('.aui-thread-welcome-root')).toHaveCount(0);
  await expect(page.locator('[data-message-id]')).toHaveCount(0);

  await page.evaluate(() => (window as unknown as ImageHarnessWindow).__imageActivityHarness.releaseInitialHistory());
  await expectResolvedImages(page);
  await expect(page.locator('[data-slot="aui_thread-history-skeleton"]')).toHaveCount(0);
  await expect(page.locator('.aui-thread-welcome-root')).toHaveCount(0);
});

for (const viewport of [
  { label: 'desktop', width: 1280, height: 800 },
  { label: 'phone', width: 390, height: 844 },
] as const) {
  test(`accepted image_activity renders resolved wardrobe images with its tool-call UI at ${viewport.label} ${viewport.width}px and survives reload`, async ({ page }) => {
    await routeSignedImages(page);
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.goto('/browser/stylist-image-activity-harness.html');
    await expect(page.locator('[data-message-id]')).toHaveCount(2);

    await expectResolvedImages(page);
    await expectOwnerScopedResolve(page);
    await expect(page.locator('[data-slot="anywear-image-activity"]')).toBeVisible();
    await expectToolUiPreserved(page);
    await expect(page.getByText('Here are four pieces from your wardrobe.')).toBeVisible();
    await expect(page.getByText('Choose any piece to style.')).toBeVisible();
    await expectNoSignedUrlsInStorage(page);

    const layout = await page.evaluate(() => {
      const activity = document.querySelector('[data-slot="anywear-image-activity"]') as HTMLElement;
      const rect = activity.getBoundingClientRect();
      return { left: rect.left, right: rect.right, width: window.innerWidth };
    });
    expect(layout.right).toBeLessThanOrEqual(layout.width + 1);
    expect(layout.left).toBeGreaterThanOrEqual(-1);

    await page.reload();
    await expectResolvedImages(page);
    await expectOwnerScopedResolve(page);
    await expect(page.getByRole('button', { name: '1 tool call', exact: true })).toBeVisible();
    await expectNoSignedUrlsInStorage(page);
  });

  for (const order of ['text-first', 'tool-first'] as const) {
  test(`live tool-end images render before done, preserve ${order} arrival order, and the accepted snapshot replaces them without loss at ${viewport.label} ${viewport.width}px`, async ({ page }) => {
    await routeSignedImages(page);
    await installImageSampler(page);
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.goto(`/browser/stylist-image-activity-harness.html?stream${order === 'tool-first' ? '&order=tool-first' : ''}`);
    await expect(page.locator('[data-message-id]')).toHaveCount(2);
    await page.evaluate(() => {
      (window as unknown as ImageHarnessWindow).__imageActivitySamples.length = 0;
    });

    const composer = page.getByRole('textbox', { name: 'Message input', exact: true });
    await composer.fill('Show me some wardrobe images.');
    await page.getByRole('button', { name: 'Send message', exact: true }).click();

    await expect.poll(() => page.evaluate(
      () => (window as unknown as ImageHarnessWindow).__imageActivityHarness.waitingForFinish(),
    )).toBe(true);
    expect(await page.evaluate(
      () => (window as unknown as ImageHarnessWindow).__imageActivityHarness.state.doneSent,
    )).toBe(false);

    // Images resolve and paint from the validated tool end event before done.
    await expectResolvedImages(page);
    await expectOwnerScopedResolve(page);
    await expect(page.getByRole('button', { name: '1 tool call', exact: true })).toBeVisible();
    await expect(page.getByText('Here are four pieces from your wardrobe.')).toBeVisible();
    await expectNoSignedUrlsInStorage(page);
    const streamOrder = await assistantTextOrder(page);
    expect(streamOrder.text).toBeGreaterThanOrEqual(0);
    expect(streamOrder.tool).toBeGreaterThanOrEqual(0);
    if (order === 'text-first') expect(streamOrder.text).toBeLessThan(streamOrder.tool);
    else expect(streamOrder.tool).toBeLessThan(streamOrder.text);

    expect(await page.evaluate(
      () => (window as unknown as ImageHarnessWindow).__imageActivityHarness.releaseFinish(),
    )).toBe(true);
    await expect.poll(() => page.evaluate(
      () => (window as unknown as ImageHarnessWindow).__imageActivityHarness.state.doneSent,
    )).toBe(true);
    await expect(page.locator('[data-message-id]')).toHaveCount(4);
    await expect(page.locator('[data-slot="aui_assistant-message-indicator"]')).toHaveCount(0);
    await expectResolvedImages(page);
    await expect(page.locator('[data-slot="anywear-image-activity"]')).toHaveCount(1);
    const acceptedOrder = await assistantTextOrder(page);
    expect(acceptedOrder.text).toBeGreaterThanOrEqual(0);
    expect(acceptedOrder.tool).toBeGreaterThan(acceptedOrder.text);
    await expectToolUiPreserved(page);
    await expect(page.getByText('Choose any piece to style.')).toBeVisible();
    await expectNoSignedUrlsInStorage(page);
    await page.waitForTimeout(250);
    const samples = await page.evaluate(
      () => (window as unknown as ImageHarnessWindow).__imageActivitySamples,
    );
    const first = samples.findIndex((sample) => sample.items === 4);
    expect(first).toBeGreaterThanOrEqual(0);
    for (const sample of samples.slice(first)) {
      expect(sample.items, 'the streamed image handoff must never drop or duplicate images').toBe(4);
      expect(sample.activities, 'one image activity stays mounted through the handoff').toBe(1);
    }
  });
  }
}
