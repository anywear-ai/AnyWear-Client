import { expect, test } from './fixtures';

const THREAD_ID = '11111111-1111-4111-8111-111111111111';
const FIRST_RUN = '22222222-2222-4222-8222-222222222222';
const REPLACING_RUN = '33333333-3333-4333-8333-333333333333';

function sse(events: readonly Record<string, unknown>[], startSeq: number): string {
  return events.map((event, index) => (
    `data: ${JSON.stringify({ ...event, metadata: { anywear: { seq: startSeq + index } } })}\n\n`
  )).join('');
}

function successEvents(runId: string, messageId: string, text: string) {
  return [
    { type: 'RUN_STARTED', threadId: THREAD_ID, runId: `${runId}#1` },
    { type: 'TEXT_MESSAGE_START', messageId, role: 'assistant' },
    { type: 'TEXT_MESSAGE_CONTENT', messageId, delta: text },
    { type: 'TEXT_MESSAGE_END', messageId },
    { type: 'RUN_FINISHED', threadId: THREAD_ID, runId: `${runId}#1`, outcome: { type: 'success' } },
  ];
}

/**
 * The whole visible reply Refresh (#508) through a real browser runtime: the
 * Refresh action sends the corrected forwardedProps.runConfig anchor as a new
 * turn, the old reply and tail are withheld from view while the replacement
 * POST is pending, and only the canonical history read after success promotes
 * the new reply at that position.
 *
 * Service and Agent boundaries are mocked (Client-owned browser integration);
 * no real model, Service, or database is involved.
 */
test('Refresh withholds the old whole reply until canonical success replaces it', async ({
  authenticatedPage: page,
}) => {
  const posts: Array<Record<string, any>> = [];
  let releaseReplacement: (() => void) | null = null;
  const replacementGate = new Promise<void>((resolve) => { releaseReplacement = resolve; });

  await page.route('http://localhost:3000/chat', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    const body = route.request().postDataJSON() as Record<string, any>;
    posts.push(body);
    if (posts.length === 1) {
      return route.fulfill({
        contentType: 'text/event-stream',
        body: sse(successEvents(FIRST_RUN, 'm1', 'Old reply.'), 1),
      });
    }
    await replacementGate;
    return route.fulfill({
      contentType: 'text/event-stream',
      body: sse(successEvents(REPLACING_RUN, 'm2', 'New reply.'), 30),
    });
  });
  // Canonical GET after activation: the replacing run's committed root reply.
  await page.route('http://localhost:3000/chat/threads/**', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      thread_id: THREAD_ID,
      messages: [{
        run_id: REPLACING_RUN,
        message: {
          id: `history:${REPLACING_RUN}:1`,
          role: 'assistant',
          content: 'New reply.',
        },
      }],
      next_cursor: null,
    }),
  }));

  await page.goto('/stylist');
  const input = page.getByRole('textbox', { name: 'Message input', exact: true });
  const send = page.getByRole('button', { name: 'Send message', exact: true });
  await input.fill('What should I wear?');
  await send.click();
  await expect(page.getByText('Old reply.', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect(page.locator('[data-slot="aui_assistant-message-pending"]')).toBeVisible();
  await expect(page.locator('[data-slot="aui_reply-refresh-pending"]')).toHaveCount(0);
  await expect(page.getByText('Refreshing the reply...', { exact: true })).toHaveCount(0);
  await expect.poll(() => posts.length).toBe(2);

  const reload = posts[1];
  expect(reload.threadId).toBe(posts[0].threadId);
  expect(reload.resume).toBeUndefined();
  expect(reload.forwardedProps.turnId).toBeTruthy();
  expect(reload.forwardedProps.turnId).not.toBe(posts[0].forwardedProps.turnId);
  // The pinned controller forwards runConfig.custom as forwardedProps.runConfig;
  // there is no extra `.custom` level between runConfig and anywear.
  expect(reload.forwardedProps.runConfig).toEqual({
    anywear: { reloadTarget: { version: 1, targetAssistantId: 'm1' } },
  });

  // While the replacement POST is pending, the old reply is withheld and the
  // one pending slot sits at the target position.
  await expect(page.getByText('Old reply.', { exact: true })).toHaveCount(0);
  await expect(page.locator('[data-slot="aui_assistant-message-pending"]')).toBeVisible();
  await expect(page.getByText('Updating this reply — not applied yet.', { exact: true })).toBeVisible();
  await expect(page.getByText('New reply.', { exact: true })).toHaveCount(0);

  releaseReplacement!();
  await expect(page.getByText('New reply.', { exact: true })).toBeVisible();
  await expect(page.getByText('Old reply.', { exact: true })).toHaveCount(0);
  await expect(page.locator('[data-slot="aui_assistant-message-pending"]')).toHaveCount(0);
  await expect(page.locator('[data-slot="aui_reply-refresh-pending"]')).toHaveCount(0);
  await expect(page.getByText('Refreshing the reply...', { exact: true })).toHaveCount(0);
  await expect(page.getByText('What should I wear?', { exact: true })).toBeVisible();
});
