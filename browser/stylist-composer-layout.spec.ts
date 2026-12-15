import type { Page } from '@playwright/test';
import { expect, test } from './fixtures';

const THREAD_ID = '11111111-1111-4111-8111-111111111111';
const RUN_BASE = '22222222-2222-4222-8222-222222222222';

/**
 * A reply taller than the /stylist chat column at both 1280×720 and 390×667.
 * Markdown renders the blank-line-separated lines as separate paragraphs.
 */
function longReply(turn: number): string {
  const paragraphs = Array.from({ length: 29 }, (_, index) =>
    `Turn ${turn} paragraph ${index + 1}: a warm wool coat, a scarf and waterproof boots keep the walk comfortable in cold rain.`);
  paragraphs.push(`Turn ${turn} complete.`);
  return paragraphs.join('\n\n');
}

/** Serve one complete AG-UI run per POST /chat, with a monotonic journal seq. */
async function mockChatReplies(page: Page) {
  let turn = 0;
  let seq = 0;
  await page.route('http://localhost:3000/chat', (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    turn += 1;
    const runId = `${RUN_BASE}#${turn}`;
    const messageId = `m${turn}`;
    const events = [
      { type: 'RUN_STARTED', threadId: THREAD_ID, runId },
      { type: 'TEXT_MESSAGE_START', messageId, role: 'assistant' },
      { type: 'TEXT_MESSAGE_CONTENT', messageId, delta: longReply(turn) },
      { type: 'TEXT_MESSAGE_END', messageId },
      { type: 'RUN_FINISHED', threadId: THREAD_ID, runId, outcome: { type: 'success' } },
    ];
    const body = events.map((event) => {
      seq += 1;
      return `data: ${JSON.stringify({ ...event, metadata: { anywear: { seq } } })}\n\n`;
    }).join('');
    return route.fulfill({ contentType: 'text/event-stream', body });
  });
  return { turnCount: () => turn };
}

/**
 * The shell bounds the /stylist chat column at the viewport height: the document
 * never grows with the reply, the Thread viewport scrolls internally, and the
 * sticky footer keeps the official composer on screen. All four geometry checks
 * fail on the pre-fix layout, where the document grows with the messages and the
 * footer sits below the viewport.
 */
async function expectComposerPinned(page: Page, turn: number) {
  const input = page.getByRole('textbox', { name: 'Message input', exact: true });
  const send = page.getByRole('button', { name: 'Send message', exact: true });
  const viewport = page.locator('[data-slot="aui_thread-viewport"]');

  await expect(page.getByText(`Turn ${turn} complete.`, { exact: true })).toBeVisible();
  await expect(input).toBeInViewport({ ratio: 1 });
  await expect(send).toBeInViewport({ ratio: 1 });

  await expect.poll(async () => viewport.evaluate(
    (element) => element.scrollHeight > element.clientHeight,
  ), { message: `turn ${turn}: the Thread viewport scrolls internally` }).toBe(true);

  const geometry = await page.evaluate(() => {
    const threadViewport = document.querySelector('[data-slot="aui_thread-viewport"]');
    const threadFooter = document.querySelector('.aui-thread-viewport-footer');
    if (!(threadViewport instanceof HTMLElement) || !(threadFooter instanceof HTMLElement)) {
      throw new Error('The Thread viewport or footer is missing');
    }
    const footerBox = threadFooter.getBoundingClientRect();
    return {
      documentScrollHeight: document.documentElement.scrollHeight,
      windowHeight: window.innerHeight,
      viewportScrollHeight: threadViewport.scrollHeight,
      viewportClientHeight: threadViewport.clientHeight,
      footerBottom: footerBox.bottom,
      footerTop: footerBox.top,
    };
  });

  expect(geometry.documentScrollHeight, `turn ${turn}: document height equals the viewport`).toBe(geometry.windowHeight);
  expect(geometry.viewportScrollHeight, `turn ${turn}: Thread viewport has scrollable content`).toBeGreaterThan(geometry.viewportClientHeight);
  expect(geometry.footerBottom, `turn ${turn}: composer footer bottom is on screen`).toBeLessThanOrEqual(geometry.windowHeight);
  expect(geometry.footerTop, `turn ${turn}: composer footer starts inside the viewport`).toBeGreaterThanOrEqual(0);

  return geometry;
}

for (const viewport of [
  { width: 1280, height: 720 },
  { width: 390, height: 667 },
]) {
  test(`/stylist keeps the composer on screen after the first and a later reply at ${viewport.width}x${viewport.height}`, async ({
    authenticatedPage: page,
  }) => {
    const chat = await mockChatReplies(page);
    await page.setViewportSize(viewport);
    await page.goto('/stylist');

    const input = page.getByRole('textbox', { name: 'Message input', exact: true });
    const send = page.getByRole('button', { name: 'Send message', exact: true });
    await expect(input).toBeVisible();

    await input.fill('What should I wear for a rainy day?');
    await send.click();
    await expectComposerPinned(page, 1);
    expect(chat.turnCount()).toBe(1);

    // The first turn's composer is still the live official composer: send a
    // follow-up through it without reloading.
    await input.fill('What about warmer layers for the evening?');
    await expect(send).toBeEnabled();
    await send.click();
    await expectComposerPinned(page, 2);
    expect(chat.turnCount()).toBe(2);
    await expect(page.getByText('What about warmer layers for the evening?', { exact: true })).toBeVisible();
  });
}
