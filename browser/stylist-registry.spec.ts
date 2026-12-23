import { expect, test } from './fixtures';
import { installLayerRoutes, openStylistLayer, seedThinkingVisible } from './stylist-layer-harness';

const THREAD_ID = '11111111-1111-4111-8111-111111111111';
const RUN_ID = '22222222-2222-4222-8222-222222222222#1';

/** An official AG-UI stream with a reasoning message followed by the reply. */
function reasoningEvents() {
  return [
    { type: 'RUN_STARTED', threadId: THREAD_ID, runId: RUN_ID },
    { type: 'REASONING_START', messageId: 'r1' },
    { type: 'REASONING_MESSAGE_START', messageId: 'r1', role: 'reasoning' },
    { type: 'REASONING_MESSAGE_CONTENT', messageId: 'r1', delta: 'Check the forecast first.' },
    { type: 'REASONING_MESSAGE_END', messageId: 'r1' },
    { type: 'REASONING_END', messageId: 'r1' },
    { type: 'TEXT_MESSAGE_START', messageId: 'm1', role: 'assistant' },
    { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: 'A warm coat.' },
    { type: 'TEXT_MESSAGE_END', messageId: 'm1' },
    { type: 'RUN_FINISHED', threadId: THREAD_ID, runId: RUN_ID, outcome: { type: 'success' } },
  ];
}

async function answerWithReasoning(page: import('@playwright/test').Page) {
  const events = reasoningEvents();
  await page.route('http://localhost:3000/chat', (route) => route.fulfill({
    contentType: 'text/event-stream',
    body: events.map((event, i) => {
      const metadata = { anywear: { seq: i + 1 } };
      return `data: ${JSON.stringify({ ...event, metadata })}\n\n`;
    }).join(''),
  }));
  await installLayerRoutes(page, { threadId: THREAD_ID });
  await openStylistLayer(page);
  const input = page.getByRole('textbox', { name: 'Message input', exact: true });
  await input.fill('What should I wear?');
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
  await expect(page.getByText('A warm coat.', { exact: true })).toBeVisible();
  return page.locator('[data-slot="aui_assistant-message-root"][data-role="assistant"]').first();
}

test('the summoned Stylist layer mounts the official Thread and answers through the official composer', async ({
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

  await installLayerRoutes(page, { threadId });
  await openStylistLayer(page);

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

test('showThinking=true renders the official Reasoning component for reasoning parts', async ({
  authenticatedPage: page,
}) => {
  const assistant = await answerWithReasoning(page);
  const reasoning = assistant.locator('[data-slot="reasoning-root"]');

  await expect(reasoning).toBeVisible();
  await expect(reasoning.locator('[data-slot="reasoning-trigger"]')).toContainText('Reasoning');
  // The official disclosure is collapsed until opened; opening it reveals the
  // reasoning text through the official ReasoningContent.
  await reasoning.locator('[data-slot="reasoning-trigger"]').click();
  await expect(reasoning.getByText('Check the forecast first.', { exact: true })).toBeVisible();
  await expect(assistant.getByText('A warm coat.', { exact: true })).toBeVisible();
});

test('showThinking=false hides reasoning while keeping the final reply', async ({ authenticatedPage: page }) => {
  await seedThinkingVisible(page, false);

  const assistant = await answerWithReasoning(page);
  await expect(assistant.getByText('A warm coat.', { exact: true })).toBeVisible();
  await expect(assistant.locator('[data-slot="reasoning-root"]')).toHaveCount(0);
  await expect(assistant.locator('[data-slot="reasoning-trigger"]')).toHaveCount(0);
  await expect(page.getByText('Check the forecast first.', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Reasoning', { exact: true })).toHaveCount(0);
});
