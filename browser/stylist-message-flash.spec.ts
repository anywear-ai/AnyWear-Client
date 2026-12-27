// Browser regression for the #559 assistant-message handoff flash.
//
// Drives the real StylistConversation / SessionThread over the pinned
// ExternalStoreRuntime. The fake Agent gates the admission response and both
// accepted history reads, and streams text that matches the accepted terminal
// text. A per-rAF sampler records the assistant bubble after it first appears
// through typing → accepted pending → streamed text → accepted complete, and
// across a full reload.

import { test, expect, type Page, type TestInfo } from '@playwright/test';

test.use({ video: 'on' });

interface FrameSample {
  readonly t: number;
  readonly count: number;
  readonly lastAssistantId: string | null;
  readonly indicator: boolean;
  readonly text: string;
  readonly nonEmpty: boolean;
  readonly lastUserId: string | null;
  readonly userNodeKey: number | null;
  readonly userText: string;
  readonly userNonEmpty: boolean;
}

interface FlashHarnessWindow {
  readonly state: { readonly requests: readonly string[] };
  setHoldHistory: (value: boolean) => void;
  releaseHistory: () => void;
  historyPendingCount: () => number;
  setHoldAdmission: (value: boolean) => void;
  releaseAdmission: () => void;
  admissionPendingCount: () => number;
}

type FlashWindow = Window & {
  __flashSamples: FrameSample[];
  __flashHarness: FlashHarnessWindow;
};

const INITIAL_ASSISTANT_IDS = new Set(['a-1', 'a-2', 'a-3', 'a-4', 'a-5', 'a-6']);

async function installSampler(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const samples: FrameSample[] = [];
    const userNodes = new WeakMap<Element, number>();
    let nextUserNodeKey = 1;
    (window as unknown as FlashWindow).__flashSamples = samples;
    const tick = (): void => {
      const roots = Array.from(
        document.querySelectorAll<HTMLElement>('[data-slot="aui_assistant-message-root"]'),
      );
      const last = roots.at(-1);
      const text = (last?.textContent ?? '').replaceAll('●', '').trim();
      const indicator = last?.querySelector('[data-slot="aui_assistant-message-indicator"]') !== null
        && last?.querySelector('[data-slot="aui_assistant-message-indicator"]') !== undefined;
      const userRoots = Array.from(
        document.querySelectorAll<HTMLElement>('[data-slot="aui_user-message-root"]'),
      );
      const lastUser = userRoots.at(-1);
      let userNodeKey: number | null = null;
      if (lastUser !== undefined) {
        const existing = userNodes.get(lastUser);
        if (existing === undefined) {
          userNodeKey = nextUserNodeKey;
          nextUserNodeKey += 1;
          userNodes.set(lastUser, userNodeKey);
        } else {
          userNodeKey = existing;
        }
      }
      const userText = (lastUser?.querySelector('.aui-user-message-content')?.textContent ?? '').trim();
      samples.push({
        t: Math.round(performance.now()),
        count: document.querySelectorAll('[data-message-id]').length,
        lastAssistantId: last?.getAttribute('data-message-id') ?? null,
        indicator,
        text: text.slice(0, 120),
        nonEmpty: indicator || text.length > 0,
        lastUserId: lastUser?.getAttribute('data-message-id') ?? null,
        userNodeKey,
        userText: userText.slice(0, 120),
        userNonEmpty: userText.length > 0,
      });
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

function assertUserMessageStayedMounted(
  samples: readonly FrameSample[],
  initialUserIds: ReadonlySet<string>,
): string {
  let seen = false;
  let firstViewId: string | null = null;
  let firstNodeKey: number | null = null;
  let textSeen = false;
  let firstFailure: FrameSample | null = null;
  let reason = '';
  for (const sample of samples) {
    const isNew = sample.lastUserId !== null && !initialUserIds.has(sample.lastUserId);
    if (!seen) {
      if (isNew) {
        seen = true;
        firstViewId = sample.lastUserId;
        firstNodeKey = sample.userNodeKey;
      }
      continue;
    }
    if (!isNew || sample.lastUserId !== firstViewId) {
      firstFailure = sample;
      reason = `the user bubble view id changed from ${firstViewId} to ${sample.lastUserId}`;
      break;
    }
    if (sample.userNodeKey === null || sample.userNodeKey !== firstNodeKey) {
      firstFailure = sample;
      reason = `the user bubble DOM node was replaced (${firstNodeKey} -> ${sample.userNodeKey})`;
      break;
    }
    if (!sample.userNonEmpty) {
      firstFailure = sample;
      reason = 'the user bubble rendered empty';
      break;
    }
    if (sample.userText.length > 0) textSeen = true;
    if (textSeen && sample.userText.length === 0) {
      firstFailure = sample;
      reason = 'the user message text was cleared';
      break;
    }
  }
  expect(seen, 'the new user bubble was observed').toBe(true);
  expect(firstViewId?.startsWith('optimistic:'), `stable view id was ${firstViewId}`).toBe(true);
  expect(
    firstFailure,
    `${reason}: ${JSON.stringify(firstFailure)} (first=${firstViewId}, total=${samples.length})`,
  ).toBeNull();
  if (firstViewId === null) throw new Error('the new user bubble had no view id');
  return firstViewId;
}

function assertAssistantStayedVisible(samples: readonly FrameSample[]): void {
  let seen = false;
  let textSeen = false;
  let firstFailure: FrameSample | null = null;
  let reason = '';
  for (const sample of samples) {
    const isNew = sample.lastAssistantId !== null
      && !INITIAL_ASSISTANT_IDS.has(sample.lastAssistantId);
    if (!seen) {
      if (isNew) seen = true;
      continue;
    }
    if (!isNew) {
      firstFailure = sample;
      reason = 'the assistant bubble disappeared';
      break;
    }
    if (!sample.nonEmpty) {
      firstFailure = sample;
      reason = 'the assistant region rendered empty';
      break;
    }
    if (sample.text.length > 0) textSeen = true;
    if (textSeen && sample.text.length === 0) {
      firstFailure = sample;
      reason = 'the streamed assistant text was cleared';
      break;
    }
  }
  expect(seen, 'the new assistant bubble was observed').toBe(true);
  expect(
    firstFailure,
    `${reason}: ${JSON.stringify(firstFailure)} (first=${JSON.stringify(samples.find((s) => s.lastAssistantId !== null))}, total=${samples.length})`,
  ).toBeNull();
}

async function screenshot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const path = testInfo.outputPath(`${name}.png`);
  await page.screenshot({ path });
  await testInfo.attach(name, { path, contentType: 'image/png' });
}

async function runFlashScenario(page: Page, testInfo: TestInfo, width: number, height: number): Promise<void> {
  await installSampler(page);
  await page.setViewportSize({ width, height });
  await page.goto('/browser/stylist-flash-harness.html');
  const viewport = page.locator('[data-slot="aui_thread-viewport"]');
  await expect(viewport).toBeVisible();
  await expect(page.locator('[data-message-id]')).toHaveCount(12);
  await expect(page.locator('[data-slot="aui_assistant-message-indicator"]')).toHaveCount(0);

  await page.evaluate(() => {
    const windowWithHarness = window as unknown as FlashWindow;
    windowWithHarness.__flashSamples.length = 0;
    const harness = windowWithHarness.__flashHarness;
    harness.setHoldAdmission(true);
    harness.setHoldHistory(true);
  });

  const composer = page.getByRole('textbox', { name: 'Message input', exact: true });
  await composer.fill('What should I wear this evening?');
  await page.getByRole('button', { name: 'Send message', exact: true }).click();

  const indicator = page.locator('[data-slot="aui_assistant-message-indicator"]');
  await expect(indicator).toBeVisible();
  await expect.poll(() => page.evaluate(
    () => (window as unknown as FlashWindow).__flashHarness.admissionPendingCount(),
  )).toBe(1);
  await screenshot(page, testInfo, '01-typing');

  // The admission has been accepted by the fake server but its receipt is held:
  // the optimistic typing bubble is still on screen. Releasing it makes the
  // hook read the accepted snapshot, which is also gated.
  await page.evaluate(() => (window as unknown as FlashWindow).__flashHarness.releaseAdmission());
  await expect.poll(() => page.evaluate(
    () => (window as unknown as FlashWindow).__flashHarness.historyPendingCount(),
  )).toBe(1);
  await screenshot(page, testInfo, '02-after-receipt-before-accepted-snapshot');

  await page.evaluate(() => (window as unknown as FlashWindow).__flashHarness.releaseHistory());
  const newAssistant = page.locator('[data-slot="aui_assistant-message-root"][data-message-id="a-7"]');
  await expect(newAssistant).toHaveCount(1);
  await expect(indicator).toBeVisible();
  await screenshot(page, testInfo, '03-accepted-pending');

  await expect(newAssistant).toContainText('Answer 7', { timeout: 8_000 });
  await screenshot(page, testInfo, '04-streamed-text');

  // The stream sends `done` after committing its terminal snapshot; the
  // accepted terminal read is gated again so the terminal handoff is visible.
  await expect.poll(() => page.evaluate(
    () => (window as unknown as FlashWindow).__flashHarness.historyPendingCount(),
  ), { timeout: 8_000 }).toBe(1);
  await screenshot(page, testInfo, '05-terminal-handoff');

  await page.evaluate(() => (window as unknown as FlashWindow).__flashHarness.releaseHistory());
  await expect(page.locator('[data-slot="aui_assistant-message-root"][data-message-id="a-7"]'))
    .toContainText('Answer 7', { timeout: 8_000 });
  await expect(indicator).toHaveCount(0);
  await screenshot(page, testInfo, '06-accepted-complete');
  await page.waitForTimeout(250);

  const samples = await page.evaluate(
    () => (window as unknown as FlashWindow).__flashSamples,
  );
  assertAssistantStayedVisible(samples);
  assertUserMessageStayedMounted(samples, new Set(['u-1', 'u-2', 'u-3', 'u-4', 'u-5', 'u-6']));
  const requestsBeforeReload = await page.evaluate(
    () => (window as unknown as FlashWindow).__flashHarness.state.requests,
  );
  // The only mutation was the one explicit send.
  expect(requestsBeforeReload.filter((entry) => entry.startsWith('POST ')).length).toBe(1);

  // Full page reload reads the same accepted terminal snapshot from the fake
  // server persisted across reloads by the harness only.
  await page.reload();
  await expect(page.locator('[data-message-id]')).toHaveCount(14);
  const reloadedAssistant = page.locator('[data-slot="aui_assistant-message-root"][data-message-id="a-7"]');
  await expect(reloadedAssistant).toContainText('Answer 7', { timeout: 8_000 });
  await expect(page.locator('[data-slot="aui_user-message-root"][data-message-id="u-7"]'))
    .toContainText('What should I wear this evening?');
  await screenshot(page, testInfo, '07-after-reload');
  await page.waitForTimeout(250);
  const reloadSamples = await page.evaluate(
    () => (window as unknown as FlashWindow).__flashSamples,
  );
  assertAssistantStayedVisible(reloadSamples);
  // A full reload is a fresh mount; the accepted user message must still show
  // under its accepted server id.
  await expect(page.locator('[data-slot="aui_user-message-root"][data-message-id="u-7"]'))
    .toContainText('What should I wear this evening?');

  const requests = await page.evaluate(
    () => (window as unknown as FlashWindow).__flashHarness.state.requests,
  );
  // Reload never sends again.
  expect(requests.filter((entry) => entry.startsWith('POST ')).length).toBe(0);
}

for (const viewport of [
  { label: 'desktop', width: 1280, height: 800 },
  { label: 'phone', width: 390, height: 844 },
] as const) {
  test(`assistant bubble stays visible through send, stream, completion and reload at ${viewport.label} ${viewport.width}px`, async ({ page }, testInfo) => {
    await runFlashScenario(page, testInfo, viewport.width, viewport.height);
  });
}
