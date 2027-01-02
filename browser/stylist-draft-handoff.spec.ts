// Browser regression for the #559 draft → list-backed thread handoff.
//
// Mounts the real StylistLayerHost (selection resolution, detail query and
// keyed SessionConversation) over the real StylistConversation / SessionThread
// / pinned ExternalStoreRuntime. The admission receipt, the thread-detail read
// and the accepted-history read are gated independently so each handoff frame
// is deterministic.

import { test, expect, type Page, type TestInfo } from '@playwright/test';
import { mockAmplifySession } from './auth-session';
import {
  continuitySnapshot,
  installAssistantContinuityProbe,
  waitForRootAnimations,
  type AssistantContinuitySnapshot,
} from './stylist-continuity-probe';

test.use({ video: 'on' });

interface DraftFrameSample {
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

type DraftSampleWindow = Window & { __draftSamples: DraftFrameSample[] };

async function installSampler(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const samples: DraftFrameSample[] = [];
    const userNodes = new WeakMap<Element, number>();
    let nextUserNodeKey = 1;
    (window as unknown as DraftSampleWindow).__draftSamples = samples;
    const tick = (): void => {
      const roots = Array.from(
        document.querySelectorAll<HTMLElement>('[data-slot="aui_assistant-message-root"]'),
      );
      const last = roots.at(-1);
      const text = (last?.textContent ?? '').replaceAll('●', '').trim();
      const indicator = Boolean(last?.querySelector('[data-slot="aui_assistant-message-indicator"]'));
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
  samples: readonly DraftFrameSample[],
  initialUserIds: ReadonlySet<string>,
  requireOptimisticViewId = true,
): void {
  let seen = false;
  let firstViewId: string | null = null;
  let firstNodeKey: number | null = null;
  let textSeen = false;
  let firstFailure: DraftFrameSample | null = null;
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
  expect(seen, 'the user bubble was observed').toBe(true);
  if (requireOptimisticViewId) {
    expect(firstViewId?.startsWith('optimistic:'), `stable view id was ${firstViewId}`).toBe(true);
  }
  expect(firstFailure, `${reason}: ${JSON.stringify(firstFailure)} (total=${samples.length})`).toBeNull();
}

function assertAssistantStayedVisible(samples: readonly DraftFrameSample[], initialAssistantIds: ReadonlySet<string>): void {
  let seen = false;
  let textSeen = false;
  let firstFailure: DraftFrameSample | null = null;
  let reason = '';
  for (const sample of samples) {
    const isNew = sample.lastAssistantId !== null && !initialAssistantIds.has(sample.lastAssistantId);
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
      reason = 'the assistant text was cleared';
      break;
    }
  }
  expect(seen, 'the assistant bubble was observed').toBe(true);
  expect(firstFailure, `${reason}: ${JSON.stringify(firstFailure)} (total=${samples.length})`).toBeNull();
}

async function harness(page: Page) {
  return page.evaluate(() => {
    const controls = window.__draftHandoffHarness;
    return {
      selection: controls.layerSelection(),
      persisted: controls.persisted(),
      admissionPending: controls.admissionPendingCount(),
      historyPending: controls.historyPendingCount(),
      detailPending: controls.detailPendingCount(),
    };
  });
}

async function requests(page: Page): Promise<readonly string[]> {
  return page.evaluate(() => window.__draftHandoffHarness.state.requests);
}

async function openDraft(page: Page): Promise<{ composer: ReturnType<Page['getByRole']>; draftId: string }> {
  await page.goto('/browser/stylist-draft-handoff-harness.html');
  await page.getByRole('button', { name: 'Ask Stylist', exact: true }).click();
  const composer = page.getByRole('textbox', { name: 'Message input', exact: true });
  await expect(composer).toBeVisible();
  await expect.poll(async () => (await harness(page)).selection?.kind).toBe('draft');
  const state = await harness(page);
  if (state.selection === null) throw new Error('draft selection was not created');
  expect(state.persisted.draftThreadId).toBe(state.selection.id);
  return { composer, draftId: state.selection.id };
}

async function screenshot(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  const path = testInfo.outputPath(`${name}.png`);
  await page.screenshot({ path });
  await testInfo.attach(name, { path, contentType: 'image/png' });
}

async function typeAndSend(page: Page, composer: ReturnType<Page['getByRole']>, text: string): Promise<void> {
  await composer.fill(text);
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
}

async function openThreadAfterReload(page: Page, threadId: string, expectedUserText: string): Promise<void> {
  await page.getByRole('button', { name: 'Ask Stylist', exact: true }).click();
  const composer = page.getByRole('textbox', { name: 'Message input', exact: true });
  await expect(composer).toBeVisible({ timeout: 8_000 });
  await expect.poll(async () => (await harness(page)).selection).toEqual({ kind: 'thread', id: threadId });
  await expect.poll(async () => (await harness(page)).persisted).toEqual({
    selectedThreadId: threadId,
    draftThreadId: null,
  });
  // Restored pending reply streams to its accepted terminal text.
  await expect(page.getByText(/Here is the new recommendation for your wardrobe/)).toBeVisible({ timeout: 8_000 });
  await expect(page.locator('[data-slot="aui_assistant-message-indicator"]')).toHaveCount(0, { timeout: 8_000 });
  await expect(page.locator('[data-slot="aui_user-message-root"]').last()).toContainText(expectedUserText);
}

async function expectSecondSendUsesSameConversation(page: Page, threadId: string): Promise<void> {
  const composer = page.getByRole('textbox', { name: 'Message input', exact: true });
  await composer.fill('A second explicit message');
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  await expect.poll(async () => (await requests(page)).filter((entry) => entry.startsWith('POST ')).length)
    .toBe(1);
  expect((await requests(page)).filter((entry) => entry.startsWith('POST '))[0])
    .toBe(`POST /chat/threads/${threadId}/messages`);
  expect(await page.evaluate(() => window.__draftHandoffHarness.state.conversationId)).toBe(threadId);
  expect((await harness(page)).persisted).toEqual({ selectedThreadId: threadId, draftThreadId: null });
}

test('draft first send persists the list-backed thread at the receipt, keeps the conversation mounted through gated history/detail, and completes', async ({ page }, testInfo) => {
  await mockAmplifySession(page);
  await installSampler(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  const { composer, draftId } = await openDraft(page);
  await installAssistantContinuityProbe(page);
  await page.evaluate(() => {
    const controls = window.__draftHandoffHarness;
    (window as unknown as DraftSampleWindow).__draftSamples.length = 0;
    window.__draftRoot = document.querySelector('[data-slot="stylist-conversation"]');
    controls.setHoldAdmission(true);
    controls.setHoldHistory(true);
    controls.setHoldDetail(true);
  });

  await typeAndSend(page, composer, 'First draft question');
  await expect.poll(async () => (await harness(page)).admissionPending).toBe(1);
  await expect(page.locator('[data-slot="aui_assistant-message-indicator"]')).toBeVisible();
  const typing = await continuitySnapshot(page);
  const firstId = typing.firstId;
  if (firstId === null) throw new Error('the first draft assistant root was not captured');
  await waitForRootAnimations(page, firstId);
  const typingProof = await continuitySnapshot(page);
  expect(typingProof.firstConnected).toBe(true);
  expect(typingProof.newRootCount).toBe(1);
  expect(typingProof.insertions).toEqual([firstId]);
  expect(typingProof.removals).toEqual([]);
  expect(typingProof.indicatorPresent).toBe(true);
  expect(typingProof.indicatorAriaLabel).toBe('Assistant is working');
  expect(typingProof.animationStarts).toBe(1);
  expect(typingProof.trackedAnimationStarts).toBe(1);
  expect(typingProof.animationTargets).toEqual([firstId]);
  await screenshot(page, testInfo, '01-draft-typing');

  // Admit it: the receipt itself must persist thread identity, before either
  // the history read or the detail read is allowed to resolve.
  await page.evaluate(() => window.__draftHandoffHarness.releaseAdmission());
  await expect.poll(async () => (await harness(page)).historyPending).toBe(1);
  await expect.poll(async () => (await harness(page)).detailPending).toBe(1);
  expect(await harness(page)).toMatchObject({
    selection: { kind: 'thread', id: draftId },
    persisted: { selectedThreadId: draftId, draftThreadId: null },
  });
  expect(await page.evaluate(() => window.__draftHandoffHarness.state.conversationId)).toBe(draftId);
  expect(await page.evaluate(() => window.__draftRoot === document.querySelector('[data-slot="stylist-conversation"]'))).toBe(true);
  await expect(page.getByText(/Loading (this chat|chats)/)).toHaveCount(0);
  await expect(page.locator('[data-slot="aui_assistant-message-indicator"]')).toBeVisible();
  const afterReceipt = await continuitySnapshot(page);
  expect(afterReceipt.firstConnected).toBe(true);
  expect(afterReceipt.firstIdStillPresent).toBe(true);
  expect(afterReceipt.newRootCount).toBe(1);
  expect(afterReceipt.insertions).toEqual([firstId]);
  expect(afterReceipt.removals).toEqual([]);
  expect(afterReceipt.indicatorPresent).toBe(true);
  await screenshot(page, testInfo, '02-receipt-thread-selected-history-and-detail-gated');

  // Even after the real detail read resolves, the same conversation instance
  // remains while the accepted history read is still held.
  await page.evaluate(() => {
    window.__draftHandoffHarness.setHoldDetail(false);
    window.__draftHandoffHarness.releaseDetail();
  });
  await expect.poll(async () => (await harness(page)).detailPending).toBe(0);
  expect(await page.evaluate(() => window.__draftRoot === document.querySelector('[data-slot="stylist-conversation"]'))).toBe(true);
  await expect(page.getByText(/Loading (this chat|chats)/)).toHaveCount(0);
  await screenshot(page, testInfo, '03-detail-resolved-history-still-gated');

  await page.evaluate(() => {
    window.__draftHandoffHarness.setHoldHistory(false);
    window.__draftHandoffHarness.releaseHistory();
  });
  await expect(page.getByText(/Here is the new recommendation for your wardrobe/)).toBeVisible({ timeout: 8_000 });
  await expect(page.locator('[data-slot="aui_assistant-message-indicator"]')).toHaveCount(0, { timeout: 8_000 });
  expect(await page.evaluate(() => window.__draftRoot === document.querySelector('[data-slot="stylist-conversation"]'))).toBe(true);
  expect(await harness(page)).toMatchObject({
    selection: { kind: 'thread', id: draftId },
    persisted: { selectedThreadId: draftId, draftThreadId: null },
  });
  await screenshot(page, testInfo, '04-accepted-complete');
  await page.waitForTimeout(250);
  const completed: AssistantContinuitySnapshot = await continuitySnapshot(page);
  // #580 red baseline: the runtime-owned working placeholder is replaced by
  // the accepted assistant root (a-1), so this proof fails on the replacement
  // and the replayed entry animation.
  expect({
    firstId: completed.firstId,
    firstConnected: completed.firstConnected,
    firstIdStillPresent: completed.firstIdStillPresent,
    newRootCount: completed.newRootCount,
    insertions: completed.insertions,
    removals: completed.removals,
    currentAssistantIds: completed.currentAssistantIds,
    animationStarts: completed.animationStarts,
    trackedAnimationStarts: completed.trackedAnimationStarts,
    animationTargets: completed.animationTargets,
  }, `draft assistant root continuity (expected one root ${firstId} with one entry animation)`).toEqual({
    firstId,
    firstConnected: true,
    firstIdStillPresent: true,
    newRootCount: 1,
    insertions: [firstId],
    removals: [],
    currentAssistantIds: [firstId],
    animationStarts: 1,
    trackedAnimationStarts: 1,
    animationTargets: [firstId],
  });
  expect(completed.indicatorPresent).toBe(false);
  const assistant = page.locator(
    `[data-slot="aui_assistant-message-root"][data-message-id="${firstId}"]`,
  );
  await expect(assistant).toHaveCount(1);
  const samples = await page.evaluate(() => (window as unknown as DraftSampleWindow).__draftSamples);
  assertAssistantStayedVisible(samples, new Set());
  assertUserMessageStayedMounted(samples, new Set());
});

test('direct-complete first draft reply mounts one answered assistant root', async ({ page }, testInfo) => {
  await mockAmplifySession(page);
  await installSampler(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  const { composer } = await openDraft(page);
  await installAssistantContinuityProbe(page);
  await page.evaluate(() => {
    const controls = window.__draftHandoffHarness;
    controls.setHoldAdmission(true);
    controls.setHoldHistory(true);
    controls.setHoldDetail(false);
    controls.setDirectComplete(true);
  });
  await typeAndSend(page, composer, 'Direct first draft question');
  await expect.poll(async () => (await harness(page)).admissionPending).toBe(1);
  await page.evaluate(() => window.__draftHandoffHarness.releaseAdmission());
  await expect.poll(async () => (await harness(page)).historyPending).toBe(1);
  await page.evaluate(() => window.__draftHandoffHarness.releaseHistory());
  await expect(page.getByText(/Here is the new recommendation for your wardrobe/)).toBeVisible({ timeout: 8_000 });
  await expect(page.locator('[data-slot="aui_assistant-message-indicator"]')).toHaveCount(0, { timeout: 8_000 });
  const before = await continuitySnapshot(page);
  const currentId = before.currentAssistantIds[0];
  if (currentId === undefined) throw new Error('the directly complete draft assistant root was not rendered');
  await waitForRootAnimations(page, currentId);
  const final = await continuitySnapshot(page);
  expect(final.newRootCount).toBe(1);
  expect(final.insertions).toHaveLength(1);
  expect(final.insertions).toEqual([currentId]);
  expect(final.removals).toEqual([]);
  expect(final.animationStarts).toBeLessThanOrEqual(1);
  expect(final.trackedAnimationStarts).toBeLessThanOrEqual(1);
  expect(final.firstId).toBe(currentId);
  expect(final.firstConnected).toBe(true);
  expect(final.firstIdStillPresent).toBe(true);
  expect(final.indicatorPresent).toBe(false);
  const assistant = page.locator(
    `[data-slot="aui_assistant-message-root"][data-message-id="${currentId}"]`,
  );
  await expect(assistant).toContainText('Here is the new recommendation for your wardrobe');
  await expect(page.locator('[data-slot="aui_assistant-message-root"]')).toHaveCount(1);
  const requests = await page.evaluate(() => window.__draftHandoffHarness.state.requests);
  expect(requests.filter((entry) => entry.startsWith('POST ')).length).toBe(1);
  expect(requests.some((entry) => entry.includes('/stream'))).toBe(false);
  await screenshot(page, testInfo, '05-direct-complete');
});

test('reload during the gated accepted history read lands on the thread and subsequent send uses the same conversation', async ({ page }, testInfo) => {
  await mockAmplifySession(page);
  await installSampler(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  const { composer, draftId } = await openDraft(page);
  await page.evaluate(() => {
    const controls = window.__draftHandoffHarness;
    controls.setHoldAdmission(true);
    controls.setHoldHistory(true);
    controls.setHoldDetail(true);
  });
  await typeAndSend(page, composer, 'Send, then reload while history is slow');
  await expect.poll(async () => (await harness(page)).admissionPending).toBe(1);
  await page.evaluate(() => window.__draftHandoffHarness.releaseAdmission());
  await expect.poll(async () => (await harness(page)).historyPending).toBe(1);
  expect((await harness(page)).persisted).toEqual({ selectedThreadId: draftId, draftThreadId: null });
  await screenshot(page, testInfo, '05-before-reload-during-history');

  // Reload while the accepted history response is still held. New page
  // controls are ungated; the fake-server state persists via its test-only
  // sessionStorage record.
  await page.reload();
  await openThreadAfterReload(page, draftId, 'Send, then reload while history is slow');
  expect(await page.evaluate(() => window.__draftHandoffHarness.state.conversationId)).toBe(draftId);
  await screenshot(page, testInfo, '06-reloaded-on-thread');
  await page.waitForTimeout(250);
  const reloadSamples = await page.evaluate(() => (window as unknown as DraftSampleWindow).__draftSamples);
  assertAssistantStayedVisible(reloadSamples, new Set());
  assertUserMessageStayedMounted(reloadSamples, new Set(), false);
  await expectSecondSendUsesSameConversation(page, draftId);
});

test('a failed accepted history read still persists the thread; reload loads that thread and the next send uses the same conversation', async ({ page }, testInfo) => {
  await mockAmplifySession(page);
  await installSampler(page);
  await page.setViewportSize({ width: 1280, height: 800 });
  const { composer, draftId } = await openDraft(page);
  await page.evaluate(() => {
    window.__draftHandoffHarness.setHistoryFailure(503);
    window.__draftRoot = document.querySelector('[data-slot="stylist-conversation"]');
  });
  await typeAndSend(page, composer, 'Send, then the history read fails');
  await expect(page.getByRole('alert')).toBeVisible({ timeout: 8_000 });
  expect(await harness(page)).toMatchObject({
    selection: { kind: 'thread', id: draftId },
    persisted: { selectedThreadId: draftId, draftThreadId: null },
  });
  expect(await page.evaluate(() => window.__draftRoot === document.querySelector('[data-slot="stylist-conversation"]'))).toBe(true);
  await expect(page.getByText(/Loading (this chat|chats)/)).toHaveCount(0);
  await screenshot(page, testInfo, '07-history-read-failed-thread-still-selected');

  await page.reload();
  await openThreadAfterReload(page, draftId, 'Send, then the history read fails');
  await screenshot(page, testInfo, '08-reloaded-after-history-failure');
  await page.waitForTimeout(250);
  const reloadSamples = await page.evaluate(() => (window as unknown as DraftSampleWindow).__draftSamples);
  assertAssistantStayedVisible(reloadSamples, new Set());
  assertUserMessageStayedMounted(reloadSamples, new Set(), false);
  await expectSecondSendUsesSameConversation(page, draftId);
});
