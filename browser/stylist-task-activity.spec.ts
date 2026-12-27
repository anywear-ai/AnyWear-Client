// Browser regression for #559 O7 compact subagent tool activity.
//
// The accepted artifact, live running→done/failed rows, capability-missing
// summary-only fallback, and terminal snapshots without an artifact are all
// rendered by the real pinned runtime through StylistConversation.

import { test, expect, type Page } from '@playwright/test';

test.use({ video: 'on' });

const FIRST = '00000000-0000-4000-8000-000000000001';
const SECOND = '00000000-0000-4000-8000-000000000002';

type TaskActivityHarnessWindow = Window & {
  __taskActivitySamples?: {
    readonly rows: number;
    readonly cards: number;
    readonly states: readonly string[];
  }[];
  __taskActivityHarness: {
    readonly state: {
      readonly awaitingMid: boolean;
      readonly awaitingFinish: boolean;
      readonly doneSent: boolean;
      readonly requests: readonly string[];
    };
    waitingForMid: () => boolean;
    releaseMid: () => boolean;
    waitingForFinish: () => boolean;
    releaseFinish: () => boolean;
  };
};

async function installSampler(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const samples: { rows: number; cards: number; states: string[] }[] = [];
    (window as unknown as TaskActivityHarnessWindow).__taskActivitySamples = samples;
    const tick = (): void => {
      samples.push({
        rows: document.querySelectorAll('[data-slot="stylist-task-activity-row"]').length,
        cards: document.querySelectorAll('[data-slot="task-card"]').length,
        states: [...document.querySelectorAll<HTMLElement>('[data-slot="stylist-task-activity-row"]')]
          .map((row) => row.dataset.state ?? ''),
      });
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

async function expandTask(page: Page): Promise<void> {
  const button = page.locator('[data-slot="task-card"] button').first();
  await expect(button).toBeVisible();
  if (await button.getAttribute('aria-expanded') !== 'true') await button.click();
  await expect(button).toHaveAttribute('aria-expanded', 'true');
}

async function expectTerminalRows(page: Page): Promise<void> {
  const rows = page.locator('[data-slot="stylist-task-activity-row"]');
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toHaveAttribute('data-activity-id', FIRST);
  await expect(rows.nth(0)).toHaveAttribute('data-tool-name', 'query_wardrobe');
  await expect(rows.nth(0)).toHaveAttribute('data-state', 'done');
  await expect(rows.nth(1)).toHaveAttribute('data-activity-id', SECOND);
  await expect(rows.nth(1)).toHaveAttribute('data-tool-name', 'get_weather');
  await expect(rows.nth(1)).toHaveAttribute('data-state', 'failed');
  await expect(rows.nth(0)).toContainText('query_wardrobe');
  await expect(rows.nth(0)).toContainText('done');
  await expect(rows.nth(1)).toContainText('get_weather');
  await expect(rows.nth(1)).toContainText('failed');
}

async function expectNoActivity(page: Page): Promise<void> {
  await expect(page.locator('[data-slot="stylist-task-activity-row"]')).toHaveCount(0);
  await expect(page.locator('[data-slot="stylist-task-activity"]')).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText('query_wardrobe');
  await expect(page.locator('body')).not.toContainText('get_weather');
}

for (const viewport of [
  { label: 'desktop', width: 1280, height: 800 },
  { label: 'phone', width: 390, height: 844 },
] as const) {
  test(`accepted O7 tool_activity rows stay inside the TaskCard and survive reload/new page at ${viewport.label} ${viewport.width}px`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.goto('/browser/stylist-task-activity-harness.html');
    await expect(page.locator('[data-message-id]')).toHaveCount(2);
    await expect(page.locator('[data-slot="task-card"]')).toHaveCount(1);
    await expect(page.getByText('Two coats are available.')).toHaveCount(0);
    await expandTask(page);
    await expectTerminalRows(page);
    await expect(page.getByText('Two coats are available.')).toBeVisible();
    await expect(page.locator('[data-slot="stylist-task-activity"] button')).toHaveCount(0);
    await expect(page.locator('body')).not.toContainText('args');
    await expect(page.locator('body')).not.toContainText('result');
    const bounds = await page.evaluate(() => {
      const card = document.querySelector('[data-slot="task-card"]') as HTMLElement;
      const rect = card.getBoundingClientRect();
      return { left: rect.left, right: rect.right, width: window.innerWidth };
    });
    expect(bounds.left).toBeGreaterThanOrEqual(-1);
    expect(bounds.right).toBeLessThanOrEqual(bounds.width + 1);

    await page.reload();
    await expect(page.locator('[data-message-id]')).toHaveCount(2);
    await expandTask(page);
    await expectTerminalRows(page);

    const newPage = await page.context().newPage();
    await newPage.setViewportSize({ width: viewport.width, height: viewport.height });
    await newPage.goto('/browser/stylist-task-activity-harness.html');
    await expandTask(newPage);
    await expectTerminalRows(newPage);
    await newPage.close();
  });

  test(`live O7 rows show running→done/failed before done and hand off without duplicates/flicker at ${viewport.label} ${viewport.width}px`, async ({ page }) => {
    await installSampler(page);
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.goto('/browser/stylist-task-activity-harness.html?stream');
    await expect(page.locator('[data-message-id]')).toHaveCount(2);
    await page.evaluate(() => {
      (window as unknown as TaskActivityHarnessWindow).__taskActivitySamples!.length = 0;
    });
    const composer = page.getByRole('textbox', { name: 'Message input', exact: true });
    await composer.fill('Find something warm to wear.');
    await page.getByRole('button', { name: 'Send message', exact: true }).click();
    await expect.poll(() => page.evaluate(
      () => (window as unknown as TaskActivityHarnessWindow).__taskActivityHarness.waitingForMid(),
    )).toBe(true);
    await expandTask(page);
    const rows = page.locator('[data-slot="stylist-task-activity-row"]');
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toHaveAttribute('data-state', 'running');
    await expect(rows.nth(1)).toHaveAttribute('data-state', 'running');
    await expect(page.locator('body')).not.toContainText('args');
    await expect(page.locator('body')).not.toContainText('secret');

    expect(await page.evaluate(
      () => (window as unknown as TaskActivityHarnessWindow).__taskActivityHarness.releaseMid(),
    )).toBe(true);
    await expect.poll(() => page.evaluate(
      () => (window as unknown as TaskActivityHarnessWindow).__taskActivityHarness.waitingForFinish(),
    )).toBe(true);
    await expectTerminalRows(page);
    expect(await page.evaluate(
      () => (window as unknown as TaskActivityHarnessWindow).__taskActivityHarness.state.doneSent,
    )).toBe(false);

    expect(await page.evaluate(
      () => (window as unknown as TaskActivityHarnessWindow).__taskActivityHarness.releaseFinish(),
    )).toBe(true);
    await expect.poll(() => page.evaluate(
      () => (window as unknown as TaskActivityHarnessWindow).__taskActivityHarness.state.doneSent,
    )).toBe(true);
    await expect(page.locator('[data-message-id]')).toHaveCount(5);
    await expect(page.locator('[data-slot="aui_assistant-message-indicator"]')).toHaveCount(0);
    await expectTerminalRows(page);
    await expect(page.locator('[data-slot="task-card"] button').first()).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByText('Two coats are available.')).toBeVisible();
    await expect(page.locator('body')).not.toContainText('"version":1');
    await page.waitForTimeout(250);
    const samples = await page.evaluate(
      () => (window as unknown as TaskActivityHarnessWindow).__taskActivitySamples ?? [],
    );
    const firstRows = samples.findIndex((sample) => sample.rows === 2);
    expect(firstRows).toBeGreaterThanOrEqual(0);
    for (const sample of samples.slice(firstRows)) {
      expect(sample.rows, 'live rows stay two across the atomic accepted handoff').toBe(2);
      expect(sample.cards, 'the existing TaskCard stays mounted').toBe(1);
    }

    await page.reload();
    await expect(page.locator('[data-message-id]')).toHaveCount(4);
    await expandTask(page);
    await expectTerminalRows(page);
    const newPage = await page.context().newPage();
    await newPage.goto('/browser/stylist-task-activity-harness.html?stream');
    await expect(newPage.locator('[data-message-id]')).toHaveCount(4);
    await expandTask(newPage);
    await expectTerminalRows(newPage);
    await newPage.close();
  });
}

test('capability-missing keeps the summary-only TaskCard fallback for accepted and live O7 rows', async ({ page }) => {
  await page.goto('/browser/stylist-task-activity-harness.html?capability=missing');
  await expect(page.locator('[data-message-id]')).toHaveCount(2);
  await expandTask(page);
  await expect(page.getByText('Two coats are available.')).toBeVisible();
  await expectNoActivity(page);
});

test('capability-missing ignores live task_activity and still settles to summary-only', async ({ page }) => {
  await page.goto('/browser/stylist-task-activity-harness.html?stream&capability=missing');
  await expect(page.locator('[data-message-id]')).toHaveCount(2);
  await page.getByRole('textbox', { name: 'Message input', exact: true }).fill('Find something warm to wear.');
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  await expect.poll(() => page.evaluate(
    () => (window as unknown as TaskActivityHarnessWindow).__taskActivityHarness.waitingForMid(),
  )).toBe(true);
  await page.evaluate(() => (window as unknown as TaskActivityHarnessWindow).__taskActivityHarness.releaseMid());
  await expect.poll(() => page.evaluate(
    () => (window as unknown as TaskActivityHarnessWindow).__taskActivityHarness.waitingForFinish(),
  )).toBe(true);
  await expectNoActivity(page);
  await page.evaluate(() => (window as unknown as TaskActivityHarnessWindow).__taskActivityHarness.releaseFinish());
  await expect(page.locator('[data-message-id]')).toHaveCount(4);
  await expandTask(page);
  await expect(page.getByText('Two coats are available.')).toBeVisible();
  await expectNoActivity(page);
});

for (const mode of ['failed', 'cancelled'] as const) {
  test(`authoritative ${mode} snapshot fabricates no task activity rows`, async ({ page }) => {
    await page.goto(`/browser/stylist-task-activity-harness.html?mode=${mode}`);
    await expect(page.locator('[data-message-id]')).toHaveCount(2);
    const card = page.locator('[data-slot="task-card"] button').first();
    if (mode === 'failed') {
      await expect(card).toBeVisible();
      await expect(page.locator('[data-slot="task-card"]')).toHaveAttribute('data-state', 'failed');
    }
    await expectNoActivity(page);
    await expect(page.locator('[data-slot="task-card"]')).toHaveCount(mode === 'failed' ? 1 : 0);
  });
}

test('a valid zero-row O7 envelope still shows truncated/incomplete disclosures without fabricating rows', async ({ page }) => {
  await page.goto('/browser/stylist-task-activity-harness.html?mode=empty');
  await expect(page.locator('[data-message-id]')).toHaveCount(2);
  await expandTask(page);
  await expect(page.locator('[data-slot="stylist-task-activity-row"]')).toHaveCount(0);
  await expect(page.locator('[data-slot="stylist-task-activity-truncated"]')).toHaveText('More activity not shown.');
  await expect(page.locator('[data-slot="stylist-task-activity-incomplete"]')).toHaveText('Activity is incomplete.');
  await expect(page.getByText('Two coats are available.')).toBeVisible();
  await expect(page.locator('[data-slot="task-card"]')).toHaveAttribute('data-state', 'done');
  await expect(page.locator('body')).not.toContainText('query_wardrobe');
  await expect(page.locator('body')).not.toContainText('get_weather');
});
