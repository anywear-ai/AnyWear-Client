import { expect, test } from './fixtures';

test('the /stylist surface mounts the official Thread and answers through the official composer', async ({
  authenticatedPage: page,
}) => {
  const threadId = '11111111-1111-4111-8111-111111111111';
  const runId = '22222222-2222-4222-8222-222222222222#1';
  const delta = 'A **warm** coat\nfor *rain*.';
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

  const thread = page.locator('.aui-thread-root');
  const viewport = thread.locator('[data-slot="aui_thread-viewport"]');
  await expect(thread).toHaveCount(1);
  await expect(viewport).toHaveCount(1);
  await expect(page.getByText('How can I help you today?')).toBeVisible();
  await expect(page.getByRole('button', { name: /What should I wear for a date night/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /Find me a casual weekend outfit/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /I need something warm for a rainy day/ })).toBeVisible();

  // The official composer: `Message input`, `Send message` and only the
  // official geometry (D4/D5/D13).
  const input = page.getByRole('textbox', { name: 'Message input', exact: true });
  const send = page.getByRole('button', { name: 'Send message', exact: true });
  await expect(input).toHaveAttribute('placeholder', 'Send a message...');
  await input.fill('What should I wear?');
  await send.click();

  const assistant = page.locator('[data-slot="aui_assistant-message-root"][data-role="assistant"]').first();
  const paragraph = assistant.locator('.aui-md p').first();
  await expect(paragraph).toHaveText(/^A warm coat\s+for rain\.$/);
  await expect(assistant.locator('strong')).toHaveText('warm');
  await expect(assistant.locator('em')).toHaveText('rain');
  await expect(page.getByText('What should I wear?')).toBeVisible();

  // The official controls are present, not hidden by CSS (D6/D9/D20).
  await expect(page.getByRole('button', { name: /Add Attachment|Attachment/ }).first()).toBeVisible();
  await expect(page.getByRole('button', { name: /Copy/ }).first()).toBeAttached();
});
