import { expect, test } from './fixtures';

test('Stylist registry renders Markdown and scrolls back to the latest reply', async ({
  authenticatedPage: page,
}) => {
  const threadId = '11111111-1111-4111-8111-111111111111';
  const runId = '22222222-2222-4222-8222-222222222222#1';
  const delta = 'A **warm** coat\nfor *rain*.\n\n' + 'Add a waterproof layer.\n'.repeat(48);
  const events = [
    { type: 'RUN_STARTED', threadId, runId },
    { type: 'TEXT_MESSAGE_START', messageId: 'm1', role: 'assistant' },
    { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta },
    { type: 'TEXT_MESSAGE_END', messageId: 'm1' },
    { type: 'RUN_FINISHED', threadId, runId, outcome: { type: 'success' } },
  ];
  await page.route('http://localhost:3000/chat', (route) => route.fulfill({
    contentType: 'text/event-stream',
    body: events.map((event, i) => {
      const metadata = { anywear: { seq: i + 1 } };
      return `data: ${JSON.stringify({ ...event, metadata })}\n\n`;
    }).join(''),
  }));

  await page.goto('/stylist');
  const thread = page.locator('.aui-thread-root[data-chat-transcript]');
  const viewport = thread.locator('[data-slot="aui_thread-viewport"]');
  const messages = viewport.locator('[data-slot="aui_message-group"]');
  const composer = viewport.locator('.aui-composer-root[data-chat-composer]');
  await expect(thread).toHaveCount(1);
  await expect(viewport).toHaveCount(1);
  await expect(messages).toHaveCount(1);
  await expect(composer).toHaveCount(1);

  const input = composer.getByRole('textbox', { name: 'Chat message', exact: true });
  const send = composer.getByRole('button', { name: 'Send', exact: true });
  const inputHeight = () => input.evaluate((el) => el.getBoundingClientRect().height);
  const overflows = () => input.evaluate((el) => el.scrollHeight > el.clientHeight);
  const emptyHeight = await inputHeight();
  expect(emptyHeight).toBeGreaterThanOrEqual(44);
  expect(emptyHeight).toBeLessThanOrEqual(48);
  const sendBox = await send.boundingBox();
  expect(sendBox?.width).toBeGreaterThanOrEqual(44);
  expect(sendBox?.height).toBeGreaterThanOrEqual(44);
  const wrapper = composer.locator(':scope > div');
  await expect(wrapper).toHaveClass(/env\(safe-area-inset-bottom\)/);
  const bottomPadding = await wrapper.evaluate(
    (el) => Number.parseFloat(getComputedStyle(el).paddingBottom),
  );
  expect(bottomPadding).toBeGreaterThanOrEqual(8);

  // The field grows to four rows, then scrolls internally instead of pushing the thread up.
  await input.fill('one\ntwo\nthree\nfour');
  await expect.poll(inputHeight).toBeGreaterThan(48);
  const fourRows = await inputHeight();
  expect(fourRows).toBeLessThanOrEqual(96);
  expect(await overflows()).toBe(false);
  await input.fill('one\ntwo\nthree\nfour\nfive\nsix\nseven\neight');
  expect(await inputHeight()).toBe(fourRows);
  expect(await overflows()).toBe(true);
  await input.clear();
  await expect.poll(inputHeight).toBe(emptyHeight);

  await input.fill('What should I wear?');
  await send.click();

  const firstParagraph = messages.locator('[data-message-role="assistant"] .aui-md p').first();
  await expect(firstParagraph).toHaveText(/^A warm coat\nfor rain\.$/, { useInnerText: true });

  // Start at the end even when the thread initially anchors the new turn at the top.
  const remaining = () => viewport.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop);
  const jump = viewport.getByRole('button', { name: 'Scroll to bottom', exact: true });
  await viewport.evaluate((el) => el.scrollTo({ top: el.scrollHeight, behavior: 'instant' }));
  await expect.poll(remaining).toBeLessThanOrEqual(1);
  await expect(jump).toBeHidden();
  await viewport.hover();
  await page.mouse.wheel(0, -500);
  await expect.poll(remaining).toBeGreaterThanOrEqual(499);
  await expect(composer).not.toBeInViewport();
  await expect(jump).toBeVisible();
  await expect(jump).toBeInViewport({ ratio: 1 });
  await jump.click();
  await expect.poll(remaining).toBeLessThanOrEqual(1);
  await expect(composer).toBeInViewport();
  await expect(jump).toBeHidden();
});
