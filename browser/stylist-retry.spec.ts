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

// #528 rewind: a newest-leaf Retry candidate that parks on a `start_vto`
// approval delivers a run-scoped `MESSAGES_SNAPSHOT` in its SSE stream. The
// canonical rebuild after that park must keep the old committed replies beside
// the one candidate gate, and Deny must use the official `approved:false`
// resume (never the whole-run cancel) so the old chain is what returns.
test('a parked Retry candidate keeps both old replies beside one gate; Deny resumes approved:false and restores the old chain', async ({
  authenticatedPage: page,
}) => {
  await installLayerRoutes(page, { threadId: THREAD_ID });
  const PRIOR = [
    {
      run_id: RUN1,
      message: { id: `user:${RUN1}:0`, role: 'user', content: 'First question' },
      occurrence_id: `user:${RUN1}:0`,
    },
    { run_id: RUN1, message: { id: `history:${RUN1}:0`, role: 'assistant', content: 'First reply.' } },
    {
      run_id: RUN2,
      message: { id: `user:${RUN2}:0`, role: 'user', content: 'Second question' },
      occurrence_id: `user:${RUN2}:0`,
    },
    { run_id: RUN2, message: { id: `history:${RUN2}:0`, role: 'assistant', content: 'Second reply.' } },
  ];
  const gate = {
    id: 'approval-retry',
    reason: 'tool_call',
    message: 'approval required for start_vto',
    toolCallId: 'call-retry',
    expiresAt: '2030-01-01T00:00:00.000Z',
    responseSchema: {
      type: 'object',
      properties: { approved: { type: 'boolean' } },
      required: ['approved'],
    },
  };
  const parkedEvents = [
    event(1, { type: 'RUN_STARTED', threadId: THREAD_ID, runId: `${RETRY_RUN}#1` }),
    event(2, { type: 'TEXT_MESSAGE_START', messageId: 'retry-message', role: 'assistant' }),
    event(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'retry-message', delta: 'Retry candidate draft.' }),
    event(4, { type: 'TEXT_MESSAGE_END', messageId: 'retry-message' }),
    event(5, { type: 'TOOL_CALL_START', toolCallId: 'call-retry', toolCallName: 'start_vto', parentMessageId: 'retry-message' }),
    event(6, { type: 'TOOL_CALL_ARGS', toolCallId: 'call-retry', delta: '{}' }),
    event(7, { type: 'TOOL_CALL_END', toolCallId: 'call-retry' }),
    event(8, {
      type: 'MESSAGES_SNAPSHOT',
      messages: [{
        id: 'retry-message', role: 'assistant', content: '',
        toolCalls: [{ id: 'call-retry', type: 'function', function: { name: 'start_vto', arguments: '{}' } }],
      }],
    }),
    event(9, {
      type: 'RUN_FINISHED', threadId: THREAD_ID, runId: `${RETRY_RUN}#1`,
      outcome: { type: 'interrupt', interrupts: [gate] },
    }),
  ];
  // The real Deny continuation replays the parked candidate stream and then
  // ends in a SECOND RUN_FINISHED for the same run (cancelled / retry_denied).
  const cancelledRetry = event(10, {
    type: 'RUN_FINISHED', threadId: THREAD_ID, runId: `${RETRY_RUN}#1`,
    outcome: { type: 'cancelled', stopReason: 'retry_denied' },
  });
  const deniedReplay = [...parkedEvents, cancelledRetry];
  // The real v2 Retry candidate descriptor: a `replacement` targeting the
  // newest old reply (anchor matches that canonical id, reply_run_id RUN2).
  const retryReplacement = {
    version: 1,
    kind: 'replacement',
    target: {
      anchor: `history:${RUN2}:0`,
      reply_run_id: RUN2,
      withhold_through_reply_run_id: RUN2,
    },
  };
  let parked = false;
  const posts: Array<Record<string, unknown>> = [];
  const cancels: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'POST'
      && /\/chat\/runs\/[^/]+\/cancel$/.test(new URL(request.url()).pathname)) {
      cancels.push(request.url());
    }
  });
  await page.route('http://localhost:3000/chat', (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    const body = route.request().postDataJSON() as Record<string, unknown>;
    posts.push(body);
    const resuming = Array.isArray(body.resume) && body.resume.length > 0;
    parked = !resuming;
    return route.fulfill({ contentType: 'text/event-stream', body: sse(resuming ? deniedReplay : parkedEvents) });
  });
  await page.route('http://localhost:3000/chat/approvals', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      approvals: parked ? [{
        id: 'approval-retry',
        run_id: RETRY_RUN,
        tool_name: 'start_vto',
        args_hash: 'hash',
        expires_at: '2030-01-01T00:00:00.000Z',
      }] : [],
    }),
  }));
  await page.route(/\/chat\/runs\/[^/]+\/events(\?.*)?$/, (route) => {
    if ((route.request().headers().accept ?? '').includes('text/event-stream')) {
      return route.fulfill({
        contentType: 'text/event-stream',
        body: sse(parked ? parkedEvents : deniedReplay),
      });
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        replacement: retryReplacement,
        run_id: RETRY_RUN,
        status: parked ? 'waiting_approval' : 'cancelled',
        terminal: !parked,
        last_seq: parked ? 9 : 10,
        events: [],
      }),
    });
  });
  await page.route(/\/chat\/threads\/[^/]+\/messages(\?.*)?$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      thread_id: THREAD_ID,
      transcript_revision: '5',
      // While the candidate waits on its gate the canonical page is blocked;
      // the denial commits the cancellation and opens it again.
      operations: parked
        ? { send: false, edit: false, retry: false }
        : { send: true, edit: true, retry: true },
      messages: PRIOR,
      next_cursor: null,
    }),
  }));

  await openStylistLayer(page);
  await expect(page.getByText('First reply.', { exact: true })).toBeVisible();
  await expect(page.getByText('Second reply.', { exact: true })).toBeVisible();
  const roots = page.locator('[data-slot="aui_assistant-message-root"][data-role="assistant"]');
  await expect(roots).toHaveCount(2);
  await expect(page.getByRole('button', { name: 'Retry', exact: true })).toHaveCount(1);

  await page.getByRole('button', { name: 'Retry', exact: true }).click();
  await expect.poll(() => posts.length).toBe(1);
  const retryForwarded = posts[0]?.forwardedProps as {
    runConfig?: { anywear?: Record<string, unknown> };
  } | undefined;
  const retryTarget = retryForwarded?.runConfig?.anywear?.retryTarget as {
    version?: unknown;
    targetAssistantId?: unknown;
  } | undefined;
  expect(retryTarget?.version).toBe(1);
  expect(retryTarget?.targetAssistantId).toBe(`history:${RUN2}:0`);

  // The run-scoped snapshot is the only reply the pinned controller would
  // leave behind. The canonical rebuild restores both old replies and appends
  // the one candidate gate after them — never a duplicate gate or reply.
  const deny = page.getByRole('button', { name: 'Deny', exact: true });
  await expect(deny).toBeVisible();
  await expect(page.getByRole('button', { name: 'Allow', exact: true })).toHaveCount(1);
  await expect(page.getByText('First reply.', { exact: true })).toHaveCount(1);
  await expect(page.getByText('Second reply.', { exact: true })).toHaveCount(1);
  await expect(roots).toHaveCount(3);
  await expect(roots.nth(0)).toContainText('First reply.');
  await expect(roots.nth(1)).toContainText('Second reply.');
  await expect(roots.nth(2)).toContainText('start_vto');
  await expect(roots.nth(2).getByRole('button', { name: 'Deny', exact: true })).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Retry', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Edit', exact: true })).toHaveCount(0);
  await expect(page.locator('.aui-branch-picker-root')).toHaveCount(0);

  await deny.click();
  await expect.poll(() => posts.length).toBe(2);
  expect(posts[1]?.resume).toEqual([
    { interruptId: 'approval-retry', status: 'resolved', payload: { approved: false } },
  ]);
  expect(cancels).toHaveLength(0);

  // `retry_denied` is a terminal cancellation, not a reply: the gate and the
  // candidate are gone, both canonical old replies are once, and the newest
  // old reply again owns the only Retry control.
  await expect(deny).toHaveCount(0);
  await expect(page.getByText('First reply.', { exact: true })).toHaveCount(1);
  await expect(page.getByText('Second reply.', { exact: true })).toHaveCount(1);
  await expect(roots).toHaveCount(2);
  await expect(page.locator('[data-message-id="retry-message"]')).toHaveCount(0);
  await expect(page.locator('.aui-branch-picker-root')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Retry', exact: true })).toHaveCount(1);
  // The validator rejects the replayed duplicate terminator; the authoritative
  // cancelled status must win over that synthetic failure and its blocked page
  // operations must be replaced by the canonical post-denial ones.
  await expect(page.getByRole('button', { name: 'Retry', exact: true })).toBeEnabled();
  await expect(page.getByText('The reply failed.', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Try again', exact: true })).toHaveCount(0);
  const newestUser = page.locator('[data-slot="aui_user-message-root"]')
    .filter({ hasText: 'Second question' });
  await newestUser.hover();
  await expect(newestUser.getByRole('button', { name: 'Edit', exact: true })).toBeEnabled();
  const composer = page.getByRole('textbox', { name: 'Message input', exact: true });
  await composer.fill('A follow-up after the denied Retry');
  await expect(page.getByRole('button', { name: 'Send message', exact: true })).toBeEnabled();
  expect(posts).toHaveLength(2);
});
