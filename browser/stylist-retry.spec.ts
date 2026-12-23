import { expect, test } from './fixtures';
import {
  canonicalHistoryPage,
  installLayerRoutes,
  openStylistLayer,
  waitForCanonicalSettle,
  type LayerWireState,
} from './stylist-layer-harness';

// #528 browser flow: newest-leaf Retry through the real page.
// Two committed turns; only the newest committed assistant reply offers Retry.
// Confirming sends `retryTarget` (never `reloadTarget`) with the last read
// revision; the mocked server activates the retried reply and retires the old
// one. Service and Agent boundaries are mocked; no real model is involved.

const THREAD_ID = '11111111-1111-4111-8111-111111111111';
const RUN1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const RUN2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const RETRY_RUN = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

function event(seq: number, body: Record<string, unknown>): Record<string, unknown> {
  return { ...body, metadata: { anywear: { seq } } };
}

function sse(events: readonly Record<string, unknown>[]): string {
  return events.map((payload) => `data: ${JSON.stringify(payload)}\n\n`).join('');
}

function turnStream(runId: string, text: string): string {
  return sse([
    event(1, { type: 'RUN_STARTED', threadId: THREAD_ID, runId: `${runId}#1` }),
    event(2, { type: 'TEXT_MESSAGE_START', messageId: `m-${runId}`, role: 'assistant' }),
    event(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: `m-${runId}`, delta: text }),
    event(4, { type: 'TEXT_MESSAGE_END', messageId: `m-${runId}` }),
    event(5, { type: 'RUN_FINISHED', threadId: THREAD_ID, runId: `${runId}#1`, outcome: { type: 'success' } }),
  ]);
}

test('only the newest committed reply offers Retry; success swaps it in place with retryTarget and no new user occurrence', async ({
  authenticatedPage: page,
}) => {
  await installLayerRoutes(page, { threadId: THREAD_ID });
  const posts: Array<Record<string, unknown>> = [];
  await page.route('http://localhost:3000/chat', (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    const body = route.request().postDataJSON() as Record<string, unknown>;
    posts.push(body);
    const reply = posts.length === 1
      ? turnStream(RUN1, 'First reply.')
      : posts.length === 2
        ? turnStream(RUN2, 'Second reply.')
        : turnStream(RETRY_RUN, 'Retried reply.');
    return route.fulfill({ contentType: 'text/event-stream', body: reply });
  });

  await openStylistLayer(page);
  const input = page.getByRole('textbox', { name: 'Message input', exact: true });
  const send = page.getByRole('button', { name: 'Send message', exact: true });
  await input.fill('First question');
  await send.click();
  await expect(page.getByText('First reply.', { exact: true })).toBeVisible();
  await waitForCanonicalSettle(page);
  await input.fill('Second question');
  await send.click();
  await expect(page.getByText('Second reply.', { exact: true })).toBeVisible();
  await waitForCanonicalSettle(page);
  expect(posts).toHaveLength(2);

  const roots = page.locator('[data-slot="aui_assistant-message-root"][data-role="assistant"]');
  await expect(roots).toHaveCount(2);
  // Earlier reply: its action bar has no Retry even when revealed on hover.
  await roots.nth(0).hover();
  await expect(roots.nth(0).getByRole('button', { name: 'Retry', exact: true })).toHaveCount(0);
  // Newest reply: the only Retry on the page.
  const newestRetry = roots.nth(1).getByRole('button', { name: 'Retry', exact: true });
  await expect(newestRetry).toBeVisible();
  await expect(page.getByRole('button', { name: 'Retry', exact: true })).toHaveCount(1);
  for (const withdrawn of ['Refresh', 'Reload', 'Previous', 'Next']) {
    await expect(page.getByRole('button', { name: withdrawn, exact: true })).toHaveCount(0);
  }
  await expect(page.locator('.aui-branch-picker-root')).toHaveCount(0);

  await newestRetry.click();
  await expect.poll(() => posts.length).toBe(3);
  const retry = posts[2]!;
  const forwarded = retry.forwardedProps as { turnId?: unknown; runConfig?: { anywear?: Record<string, unknown> } };
  const anywear = forwarded.runConfig?.anywear ?? {};
  const retryTarget = anywear.retryTarget as { version?: number; targetAssistantId?: unknown };
  expect(retryTarget.version).toBe(1);
  expect(typeof retryTarget.targetAssistantId).toBe('string');
  expect((retryTarget.targetAssistantId as string).length).toBeGreaterThan(0);
  expect(anywear.expectedRevision).toBe('2');
  expect(anywear.reloadTarget).toBeUndefined();
  expect(typeof forwarded.turnId).toBe('string');
  // Retry never appends a user message: the request still carries two.
  const messages = (retry.messages ?? []) as Array<{ role?: string }>;
  expect(messages.filter((message) => message.role === 'user')).toHaveLength(2);

  // Success swaps the newest reply in place: the old reply is gone, the earlier
  // turn stays, the retried reply is once and there is no branch picker.
  await expect(page.getByText('Retried reply.', { exact: true })).toBeVisible();
  await waitForCanonicalSettle(page);
  await expect(page.getByText('Second reply.', { exact: true })).toHaveCount(0);
  await expect(page.getByText('First reply.', { exact: true })).toBeVisible();
  await expect(page.getByText('Retried reply.', { exact: true })).toBeVisible();
  await expect(page.getByText('First question', { exact: true })).toBeVisible();
  await expect(page.getByText('Second question', { exact: true })).toHaveCount(1);
  await expect(roots).toHaveCount(2);
  await expect(page.locator('.aui-branch-picker-root')).toHaveCount(0);
  expect(posts).toHaveLength(3);

  // The canonical projection holds the same chain and still exactly two user
  // occurrences: the retried run added only its reply.
  const wire = await page.evaluate(() => JSON.parse(JSON.stringify(
    (window as unknown as { __anywearStylistWire?: unknown }).__anywearStylistWire ?? null,
  ))) as LayerWireState | null;
  expect(wire).not.toBeNull();
  const envelope = canonicalHistoryPage(wire!, THREAD_ID);
  const entries = envelope.messages as Array<{ message: { id: string; role: string } }>;
  expect(entries.map((entry) => entry.message.id)).toEqual([
    `user:${RUN1}:0`,
    `history:${RUN1}:0`,
    `user:${RUN2}:0`,
    `history:${RETRY_RUN}:0`,
  ]);
  expect(entries.filter((entry) => entry.message.role === 'user')).toHaveLength(2);
});
