// Browser regression for the #559 handoff and the #580 assistant view identity.
//
// Drives the real StylistConversation / SessionThread over the pinned
// ExternalStoreRuntime. The fake Agent gates the admission response after its
// commit (so the accepted turn exists before the client has its receipt) and
// gates both accepted history reads, while the reply stream emits text that
// matches the accepted terminal text. A capture-phase animationstart listener
// and a MutationObserver prove the assistant root element, its data-message-id
// and its entry animation stay on the same bubble through the handoff.

import { test, expect, type Page, type TestInfo } from '@playwright/test';
import {
  assistantBox,
  continuitySnapshot,
  installAssistantContinuityProbe,
  waitForRootAnimations,
  type AssistantContinuitySnapshot,
} from './stylist-continuity-probe';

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
  setDirectComplete: (value: boolean) => void;
}

type FlashWindow = Window & {
  __flashSamples: FrameSample[];
  __flashHarness: FlashHarnessWindow;
};

const INITIAL_ASSISTANT_IDS = new Set(['a-1', 'a-2', 'a-3', 'a-4', 'a-5', 'a-6']);
const INITIAL_USER_IDS = new Set(['u-1', 'u-2', 'u-3', 'u-4', 'u-5', 'u-6']);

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

function collectProof(
  acceptedPending: AssistantContinuitySnapshot,
  streaming: AssistantContinuitySnapshot,
): Record<string, unknown> {
  return {
    firstId: acceptedPending.firstId,
    firstConnected: streaming.firstConnected,
    firstIdStillPresent: acceptedPending.firstIdStillPresent,
    newRootCount: streaming.newRootCount,
    insertions: streaming.insertions,
    removals: streaming.removals,
    currentAssistantIds: streaming.currentAssistantIds,
    animationStarts: streaming.animationStarts,
    trackedAnimationStarts: streaming.trackedAnimationStarts,
    animationTargets: streaming.animationTargets,
  };
}

async function expectStableRoot(
  page: Page,
  firstId: string,
  label: string,
  options: { readonly desktop: boolean; readonly indicator: boolean },
): Promise<AssistantContinuitySnapshot> {
  const snapshot = await continuitySnapshot(page);
  const context = JSON.stringify({
    firstId,
    firstConnected: snapshot.firstConnected,
    firstIdStillPresent: snapshot.firstIdStillPresent,
    newRootCount: snapshot.newRootCount,
    insertions: snapshot.insertions,
    removals: snapshot.removals,
    currentAssistantIds: snapshot.currentAssistantIds,
    animationStarts: snapshot.animationStarts,
    animationTargets: snapshot.animationTargets,
  });
  expect(snapshot.firstConnected, `${label}: the first assistant root stayed connected (${context})`).toBe(true);
  expect(snapshot.firstIdStillPresent, `${label}: the first assistant root id stayed rendered (${context})`).toBe(true);
  expect(snapshot.newRootCount, `${label}: exactly one new assistant root exists (${context})`).toBe(1);
  expect(snapshot.insertions, `${label}: exactly one assistant root insertion (${context})`).toEqual([firstId]);
  expect(snapshot.removals, `${label}: no assistant root removal (${context})`).toEqual([]);
  expect(snapshot.indicatorPresent, `${label}: the working indicator is present (${context})`).toBe(options.indicator);
  if (options.indicator) expect(snapshot.indicatorAriaLabel).toBe('Assistant is working');
  if (options.desktop) {
    expect(snapshot.activeElementIsFirst, `${label}: desktop focus stayed on the assistant root`).toBe(true);
  }
  return snapshot;
}

async function runFlashScenario(
  page: Page,
  testInfo: TestInfo,
  width: number,
  height: number,
  options: { readonly reducedMotion?: boolean } = {},
): Promise<void> {
  const reducedMotion = options.reducedMotion === true;
  const desktop = width >= 768;
  if (reducedMotion) await page.emulateMedia({ reducedMotion: 'reduce' });
  await installSampler(page);
  await page.setViewportSize({ width, height });
  await page.goto('/browser/stylist-flash-harness.html');
  const viewport = page.locator('[data-slot="aui_thread-viewport"]');
  await expect(viewport).toBeVisible();
  await expect(page.locator('[data-message-id]')).toHaveCount(12);
  const indicator = page.locator('[data-slot="aui_assistant-message-indicator"]');
  await expect(indicator).toHaveCount(0);
  await installAssistantContinuityProbe(page);

  await page.evaluate(() => {
    const windowWithHarness = window as unknown as FlashWindow;
    windowWithHarness.__flashSamples.length = 0;
    const harness = windowWithHarness.__flashHarness;
    harness.setHoldAdmission(true);
    harness.setHoldHistory(true);
    harness.setDirectComplete(false);
  });

  const composer = page.getByRole('textbox', { name: 'Message input', exact: true });
  await composer.fill('What should I wear this evening?');
  await page.getByRole('button', { name: 'Send message', exact: true }).click();

  await expect(indicator).toBeVisible();
  await expect.poll(() => page.evaluate(
    () => (window as unknown as FlashWindow).__flashHarness.admissionPendingCount(),
  )).toBe(1);
  const initial = await continuitySnapshot(page);
  const firstId = initial.firstId;
  if (firstId === null) throw new Error('the first assistant root was not captured');
  await waitForRootAnimations(page, firstId);
  const typing = await expectStableRoot(page, firstId, 'typing', { desktop: false, indicator: true });
  const expectedAnimationStarts = reducedMotion ? 0 : 1;
  expect(typing.animationStarts, `entry animation starts while typing (${JSON.stringify(typing)})`)
    .toBe(expectedAnimationStarts);
  expect(typing.trackedAnimationStarts).toBe(expectedAnimationStarts);
  expect(typing.animationTargets).toEqual(reducedMotion ? [] : [firstId]);
  if (reducedMotion) {
    expect(typing.currentRootAnimationName).toBe('none');
    expect(typing.currentIndicatorAnimationName).toBe('none');
  }
  if (!reducedMotion) await screenshot(page, testInfo, '01-typing');
  if (desktop) {
    await page.locator(
      `[data-slot="aui_assistant-message-root"][data-message-id="${firstId}"]`,
    ).focus();
    await expect.poll(async () => (await continuitySnapshot(page)).activeElementIsFirst).toBe(true);
  }
  const typingBox = await assistantBox(page, firstId);

  // The admission has been accepted by the fake server but its receipt is held:
  // the optimistic working bubble is still on screen.
  await page.evaluate(() => (window as unknown as FlashWindow).__flashHarness.releaseAdmission());
  await expect.poll(() => page.evaluate(
    () => (window as unknown as FlashWindow).__flashHarness.historyPendingCount(),
  )).toBe(1);
  if (!reducedMotion) await screenshot(page, testInfo, '02-after-receipt-before-accepted-snapshot');
  await expectStableRoot(page, firstId, 'after receipt', { desktop, indicator: true });

  await page.evaluate(() => (window as unknown as FlashWindow).__flashHarness.releaseHistory());
  await expect.poll(async () => (await page.evaluate(
    () => (window as unknown as FlashWindow).__flashHarness.state.requests,
  )).some((entry) => entry.includes('/stream'))).toBe(true);
  const acceptedPending = await continuitySnapshot(page);
  const acceptedPendingBox = acceptedPending.firstIdStillPresent
    ? await assistantBox(page, firstId)
    : null;
  if (!reducedMotion) await screenshot(page, testInfo, '03-accepted-pending');

  await expect(page.getByText(/Answer 7: Here is the new recommendation/).first())
    .toBeVisible({ timeout: 8_000 });
  const streaming = await continuitySnapshot(page);
  // #580 red baseline: the stock runtime-owned placeholder is replaced and its
  // entry animation replays on the accepted assistant root. The combined
  // proof makes both the DOM replacement and the entry-animation start visible.
  expect(
    collectProof(acceptedPending, streaming),
    `assistant root continuity at the optimistic-to-accepted handoff (expected one root ${firstId}, `
      + `one entry animation start ${expectedAnimationStarts})`,
  ).toEqual({
    firstId,
    firstConnected: true,
    firstIdStillPresent: true,
    newRootCount: 1,
    insertions: [firstId],
    removals: [],
    currentAssistantIds: [
      'a-1', 'a-2', 'a-3', 'a-4', 'a-5', 'a-6', firstId,
    ],
    animationStarts: expectedAnimationStarts,
    trackedAnimationStarts: expectedAnimationStarts,
    animationTargets: reducedMotion ? [] : [firstId],
  });
  await expectStableRoot(page, firstId, 'accepted pending/streamed', { desktop, indicator: true });
  expect(streaming.animationStarts).toBe(expectedAnimationStarts);
  expect(streaming.trackedAnimationStarts).toBe(expectedAnimationStarts);
  expect(streaming.animationTargets).toEqual(reducedMotion ? [] : [firstId]);
  if (acceptedPendingBox !== null) {
    // Equal-content handoff: empty working placeholder -> empty accepted
    // pending. After the initial entry finished, no geometry may jump.
    expect(Math.abs(acceptedPendingBox.width - typingBox.width)).toBeLessThanOrEqual(1);
    expect(Math.abs(acceptedPendingBox.height - typingBox.height)).toBeLessThanOrEqual(1);
    expect(Math.abs(acceptedPendingBox.viewportBottomDistance - typingBox.viewportBottomDistance))
      .toBeLessThanOrEqual(2);
  }
  if (!reducedMotion) await screenshot(page, testInfo, '04-streamed-text');

  // The stream sends `done` after committing its terminal snapshot; the
  // accepted terminal read is gated again so the terminal handoff is visible.
  await expect.poll(() => page.evaluate(
    () => (window as unknown as FlashWindow).__flashHarness.historyPendingCount(),
  ), { timeout: 8_000 }).toBe(1);
  if (!reducedMotion) await screenshot(page, testInfo, '05-terminal-handoff');
  await expectStableRoot(page, firstId, 'terminal handoff', { desktop, indicator: true });
  await waitForRootAnimations(page, firstId);
  const streamedBox = await assistantBox(page, firstId);

  await page.evaluate(() => (window as unknown as FlashWindow).__flashHarness.releaseHistory());
  const assistant = page.locator(
    `[data-slot="aui_assistant-message-root"][data-message-id="${firstId}"]`,
  );
  await expect(assistant).toContainText('Answer 7', { timeout: 8_000 });
  await expect(indicator).toHaveCount(0);
  await waitForRootAnimations(page, firstId);
  const complete = await expectStableRoot(page, firstId, 'accepted complete', { desktop, indicator: false });
  expect(complete.animationStarts).toBe(expectedAnimationStarts);
  expect(complete.trackedAnimationStarts).toBe(expectedAnimationStarts);
  expect(complete.animationTargets).toEqual(reducedMotion ? [] : [firstId]);
  const finalText = (await assistant.textContent()) ?? '';
  expect(finalText.match(/Answer 7:/g) ?? []).toHaveLength(1);
  const acceptedBox = await assistantBox(page, firstId);
  // Equal-content handoff: streamed final text -> identical accepted final
  // text. The working indicator dot is legitimately removed at completion and
  // the official scroll owner keeps the root bottom attached to the thread
  // footer, so the only allowed height change is that dot's line box.
  expect(streamedBox.indicatorHeight).toBeGreaterThan(0);
  expect(acceptedBox.indicatorHeight).toBe(0);
  expect(Math.abs(acceptedBox.width - streamedBox.width)).toBeLessThanOrEqual(1);
  expect(Math.abs(acceptedBox.contentWidth - streamedBox.contentWidth)).toBeLessThanOrEqual(1);
  const contentHeightChange = streamedBox.contentHeight - acceptedBox.contentHeight;
  expect(contentHeightChange).toBeGreaterThanOrEqual(0);
  const footerHeightChange = acceptedBox.footerHeight - streamedBox.footerHeight;
  expect(
    Math.abs((streamedBox.height - acceptedBox.height) - (contentHeightChange - footerHeightChange)),
    `only the working indicator removal and footer/action-bar appearance may explain the root height change: `
      + `streamed=${JSON.stringify(streamedBox)} accepted=${JSON.stringify(acceptedBox)}`,
  ).toBeLessThanOrEqual(1);
  expect(acceptedBox.footerTopDistance).toBeLessThanOrEqual(1);
  expect(Math.abs(acceptedBox.footerTopDistance - streamedBox.footerTopDistance)).toBeLessThanOrEqual(1);
  if (!reducedMotion) await screenshot(page, testInfo, '06-accepted-complete');

  const samples = await page.evaluate(
    () => (window as unknown as FlashWindow).__flashSamples,
  );
  assertAssistantStayedVisible(samples);
  assertUserMessageStayedMounted(samples, INITIAL_USER_IDS);
  const requestsBeforeReload = await page.evaluate(
    () => (window as unknown as FlashWindow).__flashHarness.state.requests,
  );
  // The only mutation was the one explicit send.
  expect(requestsBeforeReload.filter((entry) => entry.startsWith('POST ')).length).toBe(1);

  // Full page reload reads the same accepted terminal snapshot from the fake
  // server persisted across reloads by the harness only. The fresh mount uses
  // the accepted server ids and never sends again.
  await page.reload();
  await expect(page.locator('[data-message-id]')).toHaveCount(14);
  const reloadedAssistant = page.locator('[data-slot="aui_assistant-message-root"][data-message-id="a-7"]');
  await expect(reloadedAssistant).toContainText('Answer 7', { timeout: 8_000 });
  await expect(page.locator('[data-slot="aui_user-message-root"][data-message-id="u-7"]'))
    .toContainText('What should I wear this evening?');
  if (!reducedMotion) await screenshot(page, testInfo, '07-after-reload');
  const reloadSamples = await page.evaluate(
    () => (window as unknown as FlashWindow).__flashSamples,
  );
  assertAssistantStayedVisible(reloadSamples);
  await expect(page.locator('[data-slot="aui_user-message-root"][data-message-id="u-7"]'))
    .toContainText('What should I wear this evening?');

  const requests = await page.evaluate(
    () => (window as unknown as FlashWindow).__flashHarness.state.requests,
  );
  // Reload never sends again.
  expect(requests.filter((entry) => entry.startsWith('POST ')).length).toBe(0);
}

async function runDirectCompleteScenario(
  page: Page,
  testInfo: TestInfo,
  width: number,
  height: number,
): Promise<void> {
  await installSampler(page);
  await page.setViewportSize({ width, height });
  await page.goto('/browser/stylist-flash-harness.html');
  await expect(page.locator('[data-slot="aui_thread-viewport"]')).toBeVisible();
  await expect(page.locator('[data-message-id]')).toHaveCount(12);
  const indicator = page.locator('[data-slot="aui_assistant-message-indicator"]');
  await installAssistantContinuityProbe(page);
  await page.evaluate(() => {
    const windowWithHarness = window as unknown as FlashWindow;
    windowWithHarness.__flashSamples.length = 0;
    const harness = windowWithHarness.__flashHarness;
    harness.setHoldAdmission(true);
    harness.setHoldHistory(true);
    harness.setDirectComplete(true);
  });
  const composer = page.getByRole('textbox', { name: 'Message input', exact: true });
  await composer.fill('What should I wear this evening?');
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  await expect.poll(() => page.evaluate(
    () => (window as unknown as FlashWindow).__flashHarness.admissionPendingCount(),
  )).toBe(1);
  // The reply is already complete before the receipt is acknowledged.
  await page.evaluate(() => (window as unknown as FlashWindow).__flashHarness.releaseAdmission());
  await expect.poll(() => page.evaluate(
    () => (window as unknown as FlashWindow).__flashHarness.historyPendingCount(),
  )).toBe(1);
  await page.evaluate(() => (window as unknown as FlashWindow).__flashHarness.releaseHistory());
  await expect(page.getByText(/Answer 7: Here is the new recommendation/).first())
    .toBeVisible({ timeout: 8_000 });
  await expect(indicator).toHaveCount(0, { timeout: 8_000 });
  const before = await continuitySnapshot(page);
  const currentId = before.currentAssistantIds.find((id) => !INITIAL_ASSISTANT_IDS.has(id));
  if (currentId === undefined) throw new Error('the directly complete assistant root was not rendered');
  await waitForRootAnimations(page, currentId);
  const final = await continuitySnapshot(page);
  // The placeholder may never have painted. The bound is one answered bubble
  // with at most one entry animation start and no second blank assistant.
  expect(final.newRootCount, `direct-complete roots (${JSON.stringify(final)})`).toBe(1);
  expect(final.insertions, `direct-complete insertions (${JSON.stringify(final)})`).toHaveLength(1);
  expect(final.insertions).toEqual(final.currentAssistantIds.filter((id) => !INITIAL_ASSISTANT_IDS.has(id)));
  expect(final.removals, `direct-complete removals (${JSON.stringify(final)})`).toEqual([]);
  expect(final.animationStarts).toBeLessThanOrEqual(1);
  expect(final.trackedAnimationStarts).toBeLessThanOrEqual(1);
  expect(final.animationTargets.length).toBe(final.animationStarts);
  expect(final.firstConnected).toBe(true);
  expect(final.firstIdStillPresent).toBe(true);
  expect(final.firstId).toBe(currentId);
  expect(final.indicatorPresent).toBe(false);
  const root = page.locator(
    `[data-slot="aui_assistant-message-root"][data-message-id="${currentId}"]`,
  );
  await expect(root).toHaveCount(1);
  const text = (await root.textContent()) ?? '';
  expect(text.match(/Answer 7:/g) ?? []).toHaveLength(1);
  await expect(page.locator('[data-slot="aui_assistant-message-root"]')).toHaveCount(7);
  const requests = await page.evaluate(
    () => (window as unknown as FlashWindow).__flashHarness.state.requests,
  );
  expect(requests.filter((entry) => entry.startsWith('POST ')).length).toBe(1);
  expect(requests.some((entry) => entry.includes('/stream'))).toBe(false);
  await screenshot(page, testInfo, 'direct-complete');
}

for (const viewport of [
  { label: 'desktop', width: 1280, height: 800 },
  { label: 'phone', width: 390, height: 844 },
] as const) {
  test(`assistant root identity, entry animation, focus and layout stay continuous at ${viewport.label} ${viewport.width}px`, async ({ page }, testInfo) => {
    await runFlashScenario(page, testInfo, viewport.width, viewport.height);
  });

  test(`direct-complete reply mounts one answered assistant root at ${viewport.label} ${viewport.width}px`, async ({ page }, testInfo) => {
    await runDirectCompleteScenario(page, testInfo, viewport.width, viewport.height);
  });

  test(`reduced motion keeps the same assistant root and disables entry and dot animations at ${viewport.label} ${viewport.width}px`, async ({ page }, testInfo) => {
    await runFlashScenario(page, testInfo, viewport.width, viewport.height, { reducedMotion: true });
  });
}
