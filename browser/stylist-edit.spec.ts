import { expect, test } from './fixtures';
import {
  canonicalHistoryPage,
  installLayerRoutes,
  openStylistLayer,
  waitForCanonicalSettle,
  type LayerWireState,
} from './stylist-layer-harness';

// #528 browser flow: an earlier-prompt Edit through the real page.
// The mocked Agent is the canonical wire recorder in stylist-layer-harness:
// an accepted `editTarget` retires the target occurrence and every later row
// before the edited run's turn is admitted, so the canonical GET and the DOM
// are expected to agree on the single remaining chain. Service and Agent
// boundaries are mocked; no real model, Service or database is involved.

const THREAD_ID = '11111111-1111-4111-8111-111111111111';
const RUN1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const RUN2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const EDIT_RUN = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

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

test('earlier-prompt Edit after a turn shows the destructive Dialog, Cancel sends nothing and the confirmed cut is canonical', async ({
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
        : turnStream(EDIT_RUN, 'Edited reply.');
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

  // The operations read after the canonical settle offers Edit on every
  // canonical user occurrence. The earlier prompt reveals it on hover.
  const firstUser = page.locator('[data-slot="aui_user-message-root"]').filter({ hasText: 'First question' });
  await expect(firstUser).toHaveCount(1);
  await firstUser.hover();
  await firstUser.getByRole('button', { name: 'Edit', exact: true }).click();
  const editor = page.getByRole('textbox', { name: 'Edit message' });
  await expect(editor).toHaveValue('First question');
  await editor.fill('Edited first question');
  await page.getByRole('button', { name: 'Update', exact: true }).click();

  // Destructive Dialog exact copy; Cancel aborts before any POST.
  await expect(page.getByText('Replace this message?', { exact: true })).toBeVisible();
  await expect(page.getByText(
    'Editing replaces this message and everything after it. This cannot be undone.',
    { exact: true },
  )).toBeVisible();
  await expect(page.getByText('Actions that already completed are not undone.', { exact: true }))
    .toBeVisible();
  await expect(page.getByRole('button', { name: 'Replace message', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.getByText('Replace this message?', { exact: true })).toHaveCount(0);
  expect(posts).toHaveLength(2);

  // Confirm the same edit: the POST names the canonical occurrence and the
  // revision the page last read, with no withdrawn reloadTarget.
  await page.getByRole('button', { name: 'Update', exact: true }).click();
  await page.getByRole('button', { name: 'Replace message', exact: true }).click();
  await expect.poll(() => posts.length).toBe(3);
  const edit = posts[2]!;
  const forwarded = edit.forwardedProps as { turnId?: unknown; runConfig?: { anywear?: Record<string, unknown> } };
  const anywear = forwarded.runConfig?.anywear ?? {};
  expect(anywear.editTarget).toEqual({ version: 1, targetUserId: `user:${RUN1}:0` });
  expect(anywear.expectedRevision).toBe('2');
  expect(anywear.reloadTarget).toBeUndefined();
  expect(typeof forwarded.turnId).toBe('string');
  const editMessages = (edit.messages ?? []) as Array<{ role?: string; content?: unknown }>;
  expect(editMessages).toHaveLength(1);
  expect(editMessages[0]).toMatchObject({ role: 'user', content: 'Edited first question' });

  // The settlement rebuild shows only the edited occurrence and its reply:
  // the whole retired suffix is gone from the DOM and no branch picker exists.
  await expect(page.getByText('Edited reply.', { exact: true })).toBeVisible();
  await waitForCanonicalSettle(page);
  await expect(page.getByText('Edited first question', { exact: true })).toBeVisible();
  for (const retired of ['First question', 'First reply.', 'Second question', 'Second reply.']) {
    await expect(page.getByText(retired, { exact: true })).toHaveCount(0);
  }
  await expect(page.locator('[data-slot="aui_user-message-root"]')).toHaveCount(1);
  await expect(page.locator('[data-slot="aui_assistant-message-root"][data-role="assistant"]')).toHaveCount(1);
  await expect(page.locator('.aui-branch-picker-root')).toHaveCount(0);
  expect(posts).toHaveLength(3);

  // The canonical projection the page's GET serves is the single remaining
  // chain: the edited run's user occurrence then its committed reply only.
  const wire = await page.evaluate(() => JSON.parse(JSON.stringify(
    (window as unknown as { __anywearStylistWire?: unknown }).__anywearStylistWire ?? null,
  ))) as LayerWireState | null;
  expect(wire).not.toBeNull();
  const envelope = canonicalHistoryPage(wire!, THREAD_ID);
  const entries = envelope.messages as Array<{ message: { id: string; role: string } }>;
  expect(entries.map((entry) => entry.message.id)).toEqual([
    `user:${EDIT_RUN}:0`,
    `history:${EDIT_RUN}:0`,
  ]);
  expect(entries.map((entry) => entry.message.role)).toEqual(['user', 'assistant']);
});
