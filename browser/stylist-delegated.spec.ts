import { expect, test, type Page } from './fixtures';
import { installLayerRoutes, installStylistWireRecorder, openStylistLayer } from './stylist-layer-harness';

// Client-owned browser coverage for #509: the delegated reply through the shared
// session conversation runtime in Chromium. Service and Agent boundaries are mocked
// (Client-owned browser integration); no real model, Service or database runs.

const THREAD_ID = '11111111-1111-4111-8111-111111111111';
const RUN_ID = '22222222-2222-4222-8222-222222222222';
const REPLACING_RUN = '33333333-3333-4333-8333-333333333333';
const WARDROBE_IMAGE = '66666666-6666-4666-8666-666666666666';
const WARDROBE_DISPLAY = 'https://cdn.anywear.test/wardrobe-display.png';
const PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAGQAAABkCAIAAAD/gAIDAAAA6klEQVR4nO3SMREAIRAEQXiZKEEYAt/CTd4dbzS1+92zmPmGO8RqPCsQKxArECsQKxArECsQKxArECsQKxArECsQKxArECsQKxArECsQKxArECsQKxArECsQKxArECsQKxArECsQKxArECsQKxArECsQKxArECsQKxArECsQKxArECsQKxArECsQKxArECsQKxArECsQKxArECsQKxArECsQKxArECsQKxArECsQKxArECsQKxArECsQKxArECsQKxArECsQKxArECTgvwpvUAAAAAElFTkSuQmCC';
const PNG = Buffer.from(PNG_BASE64, 'base64');

function seq(at: number, body: Record<string, unknown>): Record<string, unknown> {
  return { ...body, metadata: { anywear: { seq: at } } };
}

function sse(events: readonly Record<string, unknown>[]): string {
  return events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('');
}

/**
 * The target deepagents wire for a delegated success: root preamble, the task
 * call, attributed child text/reasoning/tool, child finish, transport-only
 * task result, root show_wardrobe_images call/result + image activity, then
 * the root final text.
 */
function delegatedTerminalEvents(): Record<string, unknown>[] {
  let at = 0;
  const event = (body: Record<string, unknown>) => seq((at += 1), body);
  const child = { subagentRunId: 'child-1' };
  return [
    event({ type: 'RUN_STARTED', threadId: THREAD_ID, runId: `${RUN_ID}#1` }),
    event({ type: 'TEXT_MESSAGE_START', messageId: 'm1', role: 'assistant' }),
    event({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: 'Let me check your wardrobe.' }),
    event({ type: 'TEXT_MESSAGE_END', messageId: 'm1' }),
    event({ type: 'TOOL_CALL_START', toolCallId: 'tc-task', toolCallName: 'task', parentMessageId: 'm1' }),
    event({
      type: 'TOOL_CALL_ARGS', toolCallId: 'tc-task',
      delta: '{"subagent_type":"wardrobe_scout","description":"look up clothes"}',
    }),
    event({ type: 'TOOL_CALL_END', toolCallId: 'tc-task' }),
    event({
      type: 'SUBAGENT_STARTED', subagentRunId: 'child-1', name: 'wardrobe_scout',
      parentToolCallId: 'tc-task', parentMessageId: 'm1',
    }),
    event({ type: 'REASONING_START', messageId: 'child-reason', ...child }),
    event({ type: 'REASONING_MESSAGE_START', messageId: 'child-reason', role: 'reasoning', ...child }),
    event({ type: 'REASONING_MESSAGE_CONTENT', messageId: 'child-reason', delta: 'Child thought.', ...child }),
    event({ type: 'REASONING_MESSAGE_END', messageId: 'child-reason', ...child }),
    event({ type: 'REASONING_END', messageId: 'child-reason', ...child }),
    event({ type: 'TEXT_MESSAGE_START', messageId: 'child-text', role: 'assistant', ...child }),
    event({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'child-text', delta: 'CHILD CATALOG TEXT', ...child }),
    event({ type: 'TEXT_MESSAGE_END', messageId: 'child-text', ...child }),
    event({
      type: 'TOOL_CALL_START', toolCallId: 'tc-child', toolCallName: 'query_wardrobe',
      parentMessageId: 'child-text', ...child,
    }),
    event({ type: 'TOOL_CALL_ARGS', toolCallId: 'tc-child', delta: '{"query":"coats"}', ...child }),
    event({ type: 'TOOL_CALL_END', toolCallId: 'tc-child', ...child }),
    event({
      type: 'TOOL_CALL_RESULT', toolCallId: 'tc-child', content: '{"items":[{"name":"Navy coat"}]}',
      role: 'tool', messageId: 'tc-child:result', ...child,
    }),
    event({ type: 'SUBAGENT_FINISHED', subagentRunId: 'child-1' }),
    event({
      type: 'TOOL_CALL_RESULT', toolCallId: 'tc-task', content: 'null',
      role: 'tool', messageId: 'tc-task:result',
    }),
    event({ type: 'TOOL_CALL_START', toolCallId: 'tc-show', toolCallName: 'show_wardrobe_images', parentMessageId: 'm1' }),
    event({
      type: 'TOOL_CALL_ARGS', toolCallId: 'tc-show',
      delta: `[{"itemId":"item-w","imageId":"${WARDROBE_IMAGE}"}]`,
    }),
    event({ type: 'TOOL_CALL_END', toolCallId: 'tc-show' }),
    event({
      type: 'TOOL_CALL_RESULT', toolCallId: 'tc-show',
      content: `{"images":[{"imageId":"${WARDROBE_IMAGE}","itemId":"item-w","name":"Navy coat"}]}`,
      role: 'tool', messageId: 'tc-show:result',
    }),
    event({
      type: 'ACTIVITY_SNAPSHOT', messageId: 'img-activity', activityType: 'anywear.image', replace: true,
      content: { version: 1, images: [{ imageId: WARDROBE_IMAGE, itemId: 'item-w', name: 'Navy coat' }] },
    }),
    event({ type: 'TEXT_MESSAGE_START', messageId: 'm2', role: 'assistant' }),
    event({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'm2', delta: 'Wear the coat with the boots.' }),
    event({ type: 'TEXT_MESSAGE_END', messageId: 'm2' }),
    event({ type: 'RUN_FINISHED', threadId: THREAD_ID, runId: `${RUN_ID}#1`, outcome: { type: 'success' } }),
  ];
}

async function mockImages(page: Page): Promise<void> {
  await page.route('http://localhost:3000/images/urls', (route) => {
    const body = route.request().postDataJSON() as { imageIds: string[] };
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        items: body.imageIds.map((imageId) => ({
          imageId, status: 'ok', urls: { original: WARDROBE_DISPLAY, display: WARDROBE_DISPLAY },
        })),
      }),
    });
  });
  await page.route('https://cdn.anywear.test/**', (route) => route.fulfill({
    status: 200, contentType: 'image/png', body: PNG,
  }));
}

async function send(page: Page, text: string): Promise<void> {
  const input = page.getByRole('textbox', { name: 'Message input', exact: true });
  await input.fill(text);
  await page.getByRole('button', { name: 'Send message', exact: true }).click();
}

const assistantRoots = (page: Page) =>
  page.locator('[data-slot="aui_assistant-message-root"][data-role="assistant"]');
const pendingRoots = (page: Page) =>
  page.locator('[data-slot="aui_assistant-message-pending"][data-role="assistant"]');
const taskCard = (page: Page) => page.locator('[data-slot="task-card"]');
// The TaskCard header button is a direct child of the card; a pending gate's
// official ToolFallback trigger inside the action area also has aria-expanded.
const taskHeader = (page: Page) => page.locator('[data-slot="task-card"] > button[aria-expanded]');
const taskTrace = (page: Page) => page.locator('[data-slot="task-card-transcript"]');

/** Serve the terminal-success journal a reload of the delegated run reads. */
async function mockReloadReads(
  page: Page,
  events: readonly Record<string, unknown>[],
  includePlaceholder: () => boolean = () => true,
): Promise<void> {
  const last = events[events.length - 1] as { metadata: { anywear: { seq: number } } };
  await page.route(/http:\/\/localhost:3000\/chat\/runs\/[^/]+\/events/, (route) => {
    if ((route.request().headers().accept ?? '').includes('text/event-stream')) {
      return route.fulfill({ contentType: 'text/event-stream', body: sse(events) });
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        replacement: { version: 1, kind: 'ordinary', target: null }, run_id: RUN_ID, status: 'succeeded', terminal: true, last_seq: last.metadata.anywear.seq, events: [],
      }),
    });
  });
  await page.route('http://localhost:3000/chat/approvals', (route) => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify({ approvals: [] }),
  }));
  await page.route(/http:\/\/localhost:3000\/chat\/threads\/[^/]+\/messages/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      thread_id: THREAD_ID,
      messages: includePlaceholder() ? [{
        run_id: RUN_ID,
        message: { id: `history:${RUN_ID}:0`, role: 'assistant', content: 'placeholder' },
      }] : [],
      next_cursor: null,
    }),
  }));
}

async function mockReloadDetail(
  page: Page,
  latestRun: { run_id: string; status: string; terminal: boolean },
): Promise<void> {
  await page.route(new RegExp(`/chat/threads/${THREAD_ID}$`), (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      thread: {
        thread_id: THREAD_ID,
        title: 'Layer conversation',
        title_source: 'auto',
        title_version: 1,
        created_at: new Date().toISOString(),
        last_activity_at: new Date().toISOString(),
        latest_run: latestRun,
      },
    }),
  }));
}

test('a delegated reply is one root reply with one action bar, a keyboard task card and its root image/text together', async ({
  authenticatedPage: page,
}) => {
  await installLayerRoutes(page, { threadId: THREAD_ID });
  await mockImages(page);
  const events = delegatedTerminalEvents();
  await page.route('http://localhost:3000/chat', (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    return route.fulfill({ contentType: 'text/event-stream', body: sse(events) });
  });
  let includePlaceholder = false;
  await mockReloadReads(page, events, () => includePlaceholder);

  await openStylistLayer(page);
  await send(page, 'show me my clothes');

  await expect(page.getByText('Wear the coat with the boots.', { exact: true })).toBeVisible();
  await expect(assistantRoots(page)).toHaveCount(1);
  await expect(page.locator('.aui-assistant-action-bar-root')).toHaveCount(1);

  const card = taskCard(page);
  await expect(card).toHaveAttribute('data-state', 'done');
  await expect(taskHeader(page)).toContainText('Wardrobe scout');
  await expect(taskHeader(page)).toContainText('Done');
  await expect(taskHeader(page)).toHaveAttribute('aria-expanded', 'false');
  await expect(taskTrace(page)).toHaveCount(0);
  // Collapsed: the child text is not a visible second answer.
  await expect(page.getByText('CHILD CATALOG TEXT')).toHaveCount(0);

  // Root image and root final text live in the same single reply, after the
  // task card. The child trace owns neither of them.
  const root = assistantRoots(page).first();
  await expect(root.locator('[data-slot="anywear-image-item"] img')).toHaveAttribute('src', WARDROBE_DISPLAY);
  await expect(root.getByText('Navy coat', { exact: true })).toBeVisible();
  const order = await root.evaluate((element) => {
    const task = element.querySelector('[data-slot="stylist-task"]');
    const image = element.querySelector('[data-slot="anywear-image-activity"]');
    const paragraphs = [...element.querySelectorAll('.aui-md p')];
    const text = paragraphs.find((p) => p.textContent?.includes('Wear the coat with the boots.'));
    if (!task || !image || !text) return null;
    return Boolean(task.compareDocumentPosition(image) & Node.DOCUMENT_POSITION_FOLLOWING)
      && Boolean(image.compareDocumentPosition(text) & Node.DOCUMENT_POSITION_FOLLOWING);
  });
  expect(order).toBe(true);

  // Keyboard disclosure through the official TaskCard button.
  await taskHeader(page).focus();
  await taskHeader(page).press('Enter');
  await expect(taskHeader(page)).toHaveAttribute('aria-expanded', 'true');
  const trace = taskTrace(page);
  await expect(trace).toBeVisible();
  await expect(trace).toContainText('CHILD CATALOG TEXT');
  await expect(trace).toContainText('query_wardrobe');
  // Read-only trace: no child action bar, branch, composer or duplicate gate.
  await expect(trace.locator('.aui-assistant-action-bar-root')).toHaveCount(0);
  await expect(trace.locator('.aui-branch-picker-root')).toHaveCount(0);
  await expect(trace.getByRole('textbox')).toHaveCount(0);
  await expect(trace.getByRole('button', { name: 'Copy' })).toHaveCount(0);
  await expect(trace.getByRole('button', { name: 'Refresh' })).toHaveCount(0);
  await expect(page.locator('.aui-assistant-action-bar-root')).toHaveCount(1);

  // Child reasoning is an ordinary collapsed disclosure inside the trace.
  const childReasoning = trace.locator('[data-slot="reasoning-root"]');
  await expect(childReasoning).toBeVisible();
  await expect(childReasoning.locator('[data-slot="reasoning-trigger"]')).toHaveAttribute('aria-expanded', 'false');
  await childReasoning.locator('[data-slot="reasoning-trigger"]').click();
  await expect(childReasoning.getByText('Child thought.', { exact: true })).toBeVisible();
  // The child reasoning disclosure is inside the task card, never a root reply
  // reasoning block: the only reasoning in the (single) root reply is the one
  // inside its task card.
  expect(await root.evaluate((element) => [...element.querySelectorAll('[data-slot="reasoning-root"]')]
    .filter((reasoning) => reasoning.closest('[data-slot="task-card"]') === null).length)).toBe(0);

  await taskHeader(page).press('Space');
  await expect(taskHeader(page)).toHaveAttribute('aria-expanded', 'false');
  await expect(taskTrace(page)).toHaveCount(0);

  // Reload parity: one reply, the same final root text and root image, the
  // task card still nested under the root task call, never a child sibling.
  includePlaceholder = true;
  await mockReloadDetail(page, { run_id: RUN_ID, status: 'succeeded', terminal: true });
  await page.reload();
  await page.getByRole('button', { name: 'Ask Stylist', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Stylist' })).toBeVisible();
  await expect(page.getByText('Wear the coat with the boots.', { exact: true })).toBeVisible();
  await expect(assistantRoots(page)).toHaveCount(1);
  await expect(page.locator('.aui-assistant-action-bar-root')).toHaveCount(1);
  await expect(taskCard(page)).toHaveAttribute('data-state', 'done');
  await expect(taskHeader(page)).toHaveAttribute('aria-expanded', 'false');
  const reloaded = assistantRoots(page).first();
  await expect(reloaded.locator('[data-slot="anywear-image-item"] img')).toHaveAttribute('src', WARDROBE_DISPLAY);
  expect(await reloaded.textContent()).not.toContain('CHILD CATALOG TEXT');
  expect((await reloaded.textContent())?.match(/Wear the coat with the boots\./g)?.length).toBe(1);
});

test('a parked delegated reload shows Waiting for your approval and Allow resumes the same reply with one original-id resume entry', async ({
  authenticatedPage: page,
}) => {
  await installLayerRoutes(page, { threadId: THREAD_ID });
  await mockReloadDetail(page, { run_id: RUN_ID, status: 'waiting_approval', terminal: false });
  const GATE = {
    id: 'approval-1', reason: 'tool_call', message: 'approval required for start_vto',
    toolCallId: 'tc-gate', expiresAt: '2030-01-01T00:00:00.000Z',
    responseSchema: { type: 'object', properties: { approved: { type: 'boolean' } }, required: ['approved'] },
  };
  const snapshot = [
    { id: 'u1', role: 'user', content: 'show me my clothes' },
    {
      id: 'm1', role: 'assistant', content: 'Let me check your wardrobe.',
      toolCalls: [{ id: 'tc-task', type: 'function', function: { name: 'task', arguments: '{"subagent_type":"wardrobe_scout"}' } }],
    },
    {
      id: 'cm1', role: 'assistant', subagentRunId: 'child-1', content: '',
      toolCalls: [{ id: 'tc-gate', type: 'function', function: { name: 'start_vto', arguments: '{"item":"coat"}' } }],
    },
  ];
  const journal = [
    seq(1, { type: 'RUN_STARTED', threadId: THREAD_ID, runId: `${RUN_ID}#1` }),
    seq(2, { type: 'TOOL_CALL_START', toolCallId: 'tc-task', toolCallName: 'task', parentMessageId: 'm1' }),
    seq(3, { type: 'TOOL_CALL_ARGS', toolCallId: 'tc-task', delta: '{"subagent_type":"wardrobe_scout"}' }),
    seq(4, { type: 'TOOL_CALL_END', toolCallId: 'tc-task' }),
    seq(5, {
      type: 'SUBAGENT_STARTED', subagentRunId: 'child-1', name: 'wardrobe_scout',
      parentToolCallId: 'tc-task', parentMessageId: 'm1',
    }),
    seq(6, {
      type: 'TOOL_CALL_START', toolCallId: 'tc-gate', toolCallName: 'start_vto',
      parentMessageId: 'cm1', subagentRunId: 'child-1',
    }),
    seq(7, { type: 'TOOL_CALL_ARGS', toolCallId: 'tc-gate', delta: '{"item":"coat"}', subagentRunId: 'child-1' }),
    seq(8, { type: 'TOOL_CALL_END', toolCallId: 'tc-gate', subagentRunId: 'child-1' }),
    seq(9, { type: 'MESSAGES_SNAPSHOT', messages: snapshot }),
    seq(10, {
      type: 'RUN_FINISHED', threadId: THREAD_ID, runId: `${RUN_ID}#1`,
      outcome: { type: 'interrupt', interrupts: [GATE] },
    }),
  ];
  const resumed = [
    seq(20, { type: 'RUN_STARTED', threadId: THREAD_ID, runId: `${RUN_ID}#2` }),
    seq(21, {
      type: 'SUBAGENT_STARTED', subagentRunId: 'child-1', name: 'wardrobe_scout',
      parentToolCallId: 'tc-task', parentMessageId: 'm1',
    }),
    seq(22, {
      type: 'TOOL_CALL_RESULT', toolCallId: 'tc-gate', content: '{"started":true}',
      role: 'tool', messageId: 'tc-gate:result', subagentRunId: 'child-1',
    }),
    seq(23, { type: 'TEXT_MESSAGE_START', messageId: 'cm2', role: 'assistant', subagentRunId: 'child-1' }),
    seq(24, {
      type: 'TEXT_MESSAGE_CONTENT', messageId: 'cm2', delta: 'The virtual try-on is ready.', subagentRunId: 'child-1',
    }),
    seq(25, { type: 'TEXT_MESSAGE_END', messageId: 'cm2', subagentRunId: 'child-1' }),
    seq(26, { type: 'SUBAGENT_FINISHED', subagentRunId: 'child-1' }),
    seq(27, { type: 'TOOL_CALL_RESULT', toolCallId: 'tc-task', content: 'null', role: 'tool', messageId: 'tc-task:result' }),
    seq(28, { type: 'TEXT_MESSAGE_START', messageId: 'm2', role: 'assistant' }),
    seq(29, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm2', delta: 'Wear the coat with the boots.' }),
    seq(30, { type: 'TEXT_MESSAGE_END', messageId: 'm2' }),
    seq(31, { type: 'RUN_FINISHED', threadId: THREAD_ID, runId: `${RUN_ID}#2`, outcome: { type: 'success' } }),
  ];

  const posts: Array<Record<string, any>> = [];
  // #528: the canonical reads advance with the test. After the Allow resume
  // the run is terminal success, the gate is answered and the canonical user
  // occurrence + committed reply are what GET returns (no stale parked page).
  let resumedYet = false;
  await page.route('http://localhost:3000/chat', (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    posts.push(route.request().postDataJSON() as Record<string, any>);
    resumedYet = true;
    return route.fulfill({ contentType: 'text/event-stream', body: sse(resumed) });
  });
  await page.route(/http:\/\/localhost:3000\/chat\/runs\/[^/]+\/events/, (route) => {
    if ((route.request().headers().accept ?? '').includes('text/event-stream')) {
      return route.fulfill({
        contentType: 'text/event-stream',
        body: sse(resumedYet ? [...journal, ...resumed] : journal),
      });
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        replacement: { version: 1, kind: 'ordinary', target: null },
        run_id: RUN_ID,
        status: resumedYet ? 'succeeded' : 'waiting_approval',
        terminal: resumedYet,
        last_seq: resumedYet ? 31 : 10,
        events: [],
      }),
    });
  });
  await page.route('http://localhost:3000/chat/approvals', (route) => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({
      approvals: resumedYet
        ? []
        : [{ id: 'approval-1', run_id: RUN_ID, tool_name: 'start_vto', args_hash: 'h', expires_at: GATE.expiresAt }],
    }),
  }));
  await page.route(/http:\/\/localhost:3000\/chat\/threads\/[^/]+\/messages/, (route) => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({
      thread_id: THREAD_ID,
      transcript_revision: resumedYet ? '6' : '5',
      operations: resumedYet
        ? { send: true, edit: true, retry: true }
        : { send: false, edit: false, retry: false },
      messages: resumedYet
        ? [
          {
            run_id: RUN_ID,
            message: { id: `user:${RUN_ID}:0`, role: 'user', content: 'show me my clothes' },
            occurrence_id: `user:${RUN_ID}:0`,
          },
          { run_id: RUN_ID, message: { id: `history:${RUN_ID}:0`, role: 'assistant', content: 'Wear the coat with the boots.' } },
        ]
        : [{ run_id: RUN_ID, message: { id: `history:${RUN_ID}:0`, role: 'assistant', content: 'placeholder' } }],
      next_cursor: null,
    }),
  }));

  await openStylistLayer(page);
  await expect(taskCard(page)).toHaveAttribute('data-state', 'waiting');
  // The session layer renders the parked reply through the one assistant root
  // (no delivered pending slot/copy); the official ToolFallback still owns Allow/Deny.
  await expect(assistantRoots(page)).toHaveCount(1);
  await expect(pendingRoots(page)).toHaveCount(0);
  await expect(page.getByText('Waiting for approval — this reply is not finished yet.', { exact: true })).toHaveCount(0);
  await expect(page.locator('[data-slot="stylist-task-group"]')).toHaveCount(1);
  await expect(taskHeader(page)).toContainText('Waiting for your approval');
  await expect(taskHeader(page)).toHaveAttribute('aria-expanded', 'false');
  await expect(taskTrace(page)).toHaveCount(0);
  // Allow and Deny are visible without opening the trace.
  await expect(page.getByRole('button', { name: 'Allow', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Deny', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Allow', exact: true })).toHaveCount(1);

  // The read-only trace has no duplicate of the gate.
  await taskHeader(page).click();
  const trace = taskTrace(page);
  await expect(trace).toBeVisible();
  await expect(trace.getByRole('button', { name: 'Allow' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Allow', exact: true })).toHaveCount(1);

  await page.getByRole('button', { name: 'Allow', exact: true }).click();
  await expect.poll(() => posts.length).toBe(1);
  // The existing resume[] path: ONE entry with the original approval id.
  expect(posts[0].resume).toEqual([
    { interruptId: 'approval-1', status: 'resolved', payload: { approved: true } },
  ]);
  expect(posts[0].threadId).toBe(THREAD_ID);

  await expect(taskCard(page)).toHaveAttribute('data-state', 'done');
  await expect(assistantRoots(page)).toHaveCount(1);
  await expect(pendingRoots(page)).toHaveCount(0);
  await expect(assistantRoots(page).first()).toContainText('Wear the coat with the boots.');
  await expect(page.locator('.aui-assistant-action-bar-root')).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Allow' })).toHaveCount(0);
});

test('an explicit Stop during a live delegated run shows no error banner and discards the partial card', async ({
  authenticatedPage: page,
}) => {
  await installLayerRoutes(page, { threadId: THREAD_ID });
  interface Harness {
    controller: ReadableStreamDefaultController<Uint8Array> | null;
    cancelUrls: string[];
    abortedStreams: number;
  }
  await page.addInitScript((runId: string) => {
    const w = window as unknown as { fetch: typeof window.fetch; __delegatedHarness: Harness };
    const harness: Harness = { controller: null, cancelUrls: [], abortedStreams: 0 };
    w.__delegatedHarness = harness;
    const original = w.fetch.bind(window);
    w.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (init?.method === 'POST' && url.endsWith('/chat')) {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            harness.controller = controller;
            // The composer's cancel aborts the in-flight POST /chat fetch. Model
            // that transport failure: the pinned @ag-ui/client converts the
            // AbortError into a synthetic RUN_ERROR with code 'abort'.
            init.signal?.addEventListener('abort', () => {
              harness.abortedStreams += 1;
              try {
                controller.error(new DOMException('The operation was aborted.', 'AbortError'));
              } catch {
                // The stream already ended.
              }
            }, { once: true });
          },
        });
        return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
      }
      if (init?.method === 'POST' && url.endsWith(`/chat/runs/${runId}/cancel`)) {
        harness.cancelUrls.push(url);
        return new Response(JSON.stringify({
          run_id: runId, status: 'cancelled', terminal: true, outcome: 'cancelled',
          stop_reason: 'client_cancel', error_code: null, last_seq: 40,
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return original(input, init);
    };
  }, RUN_ID);
  await installStylistWireRecorder(page);

  await openStylistLayer(page);
  await send(page, 'show me my clothes');

  const emit = async (payload: Record<string, unknown>) => {
    await page.evaluate((event: Record<string, unknown>) => {
      const harness = (window as unknown as { __delegatedHarness: Harness }).__delegatedHarness;
      harness.controller?.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));
    }, payload);
  };
  let at = 0;
  const push = (body: Record<string, unknown>) => emit(seq((at += 1), body));
  await push({ type: 'RUN_STARTED', threadId: THREAD_ID, runId: `${RUN_ID}#1` });
  await push({ type: 'TEXT_MESSAGE_START', messageId: 'm1', role: 'assistant' });
  await push({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: 'Let me check your wardrobe.' });
  await push({ type: 'TEXT_MESSAGE_END', messageId: 'm1' });
  await push({ type: 'TOOL_CALL_START', toolCallId: 'tc-task', toolCallName: 'task', parentMessageId: 'm1' });
  await push({ type: 'TOOL_CALL_ARGS', toolCallId: 'tc-task', delta: '{"subagent_type":"wardrobe_scout"}' });
  await push({ type: 'TOOL_CALL_END', toolCallId: 'tc-task' });
  await push({
    type: 'SUBAGENT_STARTED', subagentRunId: 'child-1', name: 'wardrobe_scout',
    parentToolCallId: 'tc-task', parentMessageId: 'm1',
  });
  await push({ type: 'TEXT_MESSAGE_START', messageId: 'cm1', role: 'assistant', subagentRunId: 'child-1' });
  await push({ type: 'TEXT_MESSAGE_CONTENT', messageId: 'cm1', delta: 'Still looking...', subagentRunId: 'child-1' });

  await expect(taskCard(page)).toHaveAttribute('data-state', 'working');
  await expect(taskHeader(page)).toContainText('Wardrobe scout');
  await expect(taskHeader(page)).toContainText('Working');
  await expect(assistantRoots(page)).toHaveCount(1);

  const stop = page.getByRole('button', { name: 'Stop generating', exact: true });
  await expect(stop).toBeVisible();
  await stop.click();

  await expect.poll(async () => page.evaluate(() => (
    window as unknown as { __delegatedHarness: Harness }
  ).__delegatedHarness.cancelUrls.length)).toBe(1);
  // The cancel aborted the live POST /chat stream; its client-only synthetic
  // RUN_ERROR must not arm a second revision gate over the canonical reload.
  await expect.poll(async () => page.evaluate(() => (
    window as unknown as { __delegatedHarness: Harness }
  ).__delegatedHarness.abortedStreams)).toBe(1);
  // Confirmed cancellation is not a failure: #508's ordinary-run cleanup
  // discards the partial card and its reply, leaves the user occurrence once
  // and shows no error banner or fabricated terminal status.
  await expect(taskCard(page)).toHaveCount(0);
  await expect(assistantRoots(page)).toHaveCount(0);
  await expect(page.getByText('The reply failed.', { exact: true })).toHaveCount(0);
  await expect(page.getByText('show me my clothes', { exact: true })).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Send message', exact: true })).toBeVisible();
  // The user-only canonical page released the one cancellation gate, so a
  // follow-up draft can be sent again instead of being stuck disabled.
  await page.getByRole('textbox', { name: 'Message input', exact: true }).fill('show me a raincoat');
  await expect(page.getByRole('button', { name: 'Send message', exact: true })).toBeEnabled({ timeout: 15_000 });
});

test('last-turn history rebuild and the following cold reload keep the delegated image step on its text root', async ({
  authenticatedPage: page,
}) => {
  await installLayerRoutes(page, { threadId: THREAD_ID });
  await mockImages(page);
  const events = delegatedTerminalEvents();
  await page.route('http://localhost:3000/chat', (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    return route.fulfill({ contentType: 'text/event-stream', body: sse(events) });
  });
  let includePlaceholder = false;
  await mockReloadReads(page, events, () => includePlaceholder);

  await openStylistLayer(page);
  await send(page, 'show me my clothes');
  await expect(page.getByText('Wear the coat with the boots.', { exact: true })).toBeVisible();

  // A next user turn is still one reply per turn: reload first, then send.
  includePlaceholder = true;
  await mockReloadDetail(page, { run_id: RUN_ID, status: 'succeeded', terminal: true });
  await page.reload();
  await page.getByRole('button', { name: 'Ask Stylist', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Stylist' })).toBeVisible();
  await expect(page.getByText('Wear the coat with the boots.', { exact: true })).toBeVisible();
  const next = [
    seq(60, { type: 'RUN_STARTED', threadId: THREAD_ID, runId: `${REPLACING_RUN}#1` }),
    seq(61, { type: 'TEXT_MESSAGE_START', messageId: 'n1', role: 'assistant' }),
    seq(62, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'n1', delta: 'Anything else?' }),
    seq(63, { type: 'TEXT_MESSAGE_END', messageId: 'n1' }),
    seq(64, { type: 'RUN_FINISHED', threadId: THREAD_ID, runId: `${REPLACING_RUN}#1`, outcome: { type: 'success' } }),
  ];
  await page.route('http://localhost:3000/chat', (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    return route.fulfill({ contentType: 'text/event-stream', body: sse(next) });
  });
  await send(page, 'thanks');
  await expect(page.getByText('Anything else?', { exact: true })).toBeVisible();
  await expect(assistantRoots(page)).toHaveCount(2);
  const first = assistantRoots(page).nth(0);
  await expect(first).toContainText('Wear the coat with the boots.');
  await expect(first.locator('[data-slot="anywear-image-item"] img')).toHaveAttribute('src', WARDROBE_DISPLAY);
  expect(await first.textContent()).not.toContain('CHILD CATALOG TEXT');
  await expect(taskCard(page)).toHaveCount(1);

  // A second cold reload now serves run1 from canonical per-step history:
  // an empty image-carrier assistant step + its activity + the text step,
  // followed by run2's canonical text. The image step must remain on run1's
  // text root; it is not a third committed reply.
  await page.route(/http:\/\/localhost:3000\/chat\/runs\/[^/]+\/events/, (route) => {
    const firstRun = route.request().url().includes(RUN_ID);
    const runEvents = firstRun ? events : next;
    const last = runEvents[runEvents.length - 1] as { metadata: { anywear: { seq: number } } };
    if ((route.request().headers().accept ?? '').includes('text/event-stream')) {
      return route.fulfill({ contentType: 'text/event-stream', body: sse(runEvents) });
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        replacement: { version: 1, kind: 'ordinary', target: null },
        run_id: firstRun ? RUN_ID : REPLACING_RUN,
        status: 'succeeded',
        terminal: true,
        last_seq: last.metadata.anywear.seq,
        events: [],
      }),
    });
  });
  await page.route(/http:\/\/localhost:3000\/chat\/threads\/[^/]+\/messages/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      thread_id: THREAD_ID,
      messages: [
        { run_id: RUN_ID, message: { id: `history:${RUN_ID}:4`, role: 'assistant', content: '' } },
        {
          run_id: RUN_ID,
          message: {
            id: `history:${RUN_ID}:4:image`,
            role: 'activity',
            activityType: 'anywear.image',
            content: {
              version: 1,
              images: [{ imageId: WARDROBE_IMAGE, itemId: 'item-w', name: 'Navy coat' }],
            },
          },
        },
        {
          run_id: RUN_ID,
          message: { id: `history:${RUN_ID}:5`, role: 'assistant', content: 'Wear the coat with the boots.' },
        },
        {
          run_id: REPLACING_RUN,
          message: { id: `history:${REPLACING_RUN}:1`, role: 'assistant', content: 'Anything else?' },
        },
      ],
      next_cursor: null,
    }),
  }));

  await mockReloadDetail(page, { run_id: REPLACING_RUN, status: 'succeeded', terminal: true });
  await page.reload();
  await page.getByRole('button', { name: 'Ask Stylist', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Stylist' })).toBeVisible();
  await expect(page.getByText('Wear the coat with the boots.', { exact: true })).toBeVisible();
  await expect(page.getByText('Anything else?', { exact: true })).toBeVisible();
  await expect(assistantRoots(page)).toHaveCount(2);
  await expect(pendingRoots(page)).toHaveCount(0);
  // The official action bar autohides on the non-last root: only the new
  // follow-up reply keeps the committed Copy/Refresh/More controls.
  await expect(page.locator('.aui-assistant-action-bar-root')).toHaveCount(1);
  const coldFirst = assistantRoots(page).nth(0);
  await expect(coldFirst).toContainText('Wear the coat with the boots.');
  await expect(coldFirst.locator('[data-slot="anywear-image-item"] img')).toHaveAttribute('src', WARDROBE_DISPLAY);
  expect(await coldFirst.textContent()).not.toContain('CHILD CATALOG TEXT');
  expect(await coldFirst.evaluate((element) => {
    const image = element.querySelector('[data-slot="anywear-image-activity"]');
    const text = [...element.querySelectorAll('.aui-md p')]
      .find((node) => node.textContent?.includes('Wear the coat with the boots.'));
    return Boolean(image && text && (image.compareDocumentPosition(text) & Node.DOCUMENT_POSITION_FOLLOWING));
  })).toBe(true);
  const coldSecond = assistantRoots(page).nth(1);
  await expect(coldSecond).toContainText('Anything else?');
  await expect(coldSecond.locator('.aui-assistant-action-bar-root')).toHaveCount(1);
  await expect(coldFirst.locator('.aui-assistant-action-bar-root')).toHaveCount(0);
});

// Retired in the no-fallback revision: whole-reply Refresh is delivered-only (#528-excluded).
test.skip('Refresh on a delegated reply reloads the whole reply with the validated root anchor and swaps in the canonical replacement', async ({
  authenticatedPage: page,
}) => {
  await installLayerRoutes(page, { threadId: THREAD_ID });
  let releaseReplacement: (() => void) | null = null;
  const replacementGate = new Promise<void>((resolve) => { releaseReplacement = resolve; });
  const posts: Array<Record<string, any>> = [];
  const first = [
    seq(1, { type: 'RUN_STARTED', threadId: THREAD_ID, runId: `${RUN_ID}#1` }),
    seq(2, { type: 'TEXT_MESSAGE_START', messageId: 'm1', role: 'assistant' }),
    seq(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: 'Old delegated reply.' }),
    seq(4, { type: 'TEXT_MESSAGE_END', messageId: 'm1' }),
    seq(5, { type: 'TOOL_CALL_START', toolCallId: 'tc-task', toolCallName: 'task', parentMessageId: 'm1' }),
    seq(6, { type: 'TOOL_CALL_ARGS', toolCallId: 'tc-task', delta: '{"subagent_type":"wardrobe_scout"}' }),
    seq(7, { type: 'TOOL_CALL_END', toolCallId: 'tc-task' }),
    seq(8, {
      type: 'SUBAGENT_STARTED', subagentRunId: 'child-1', name: 'wardrobe_scout',
      parentToolCallId: 'tc-task', parentMessageId: 'm1',
    }),
    seq(9, { type: 'TEXT_MESSAGE_START', messageId: 'cm1', role: 'assistant', subagentRunId: 'child-1' }),
    seq(10, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'cm1', delta: 'Child old text.', subagentRunId: 'child-1' }),
    seq(11, { type: 'TEXT_MESSAGE_END', messageId: 'cm1', subagentRunId: 'child-1' }),
    seq(12, { type: 'SUBAGENT_FINISHED', subagentRunId: 'child-1' }),
    seq(13, { type: 'TOOL_CALL_RESULT', toolCallId: 'tc-task', content: 'null', role: 'tool', messageId: 'tc-task:result' }),
    seq(14, { type: 'RUN_FINISHED', threadId: THREAD_ID, runId: `${RUN_ID}#1`, outcome: { type: 'success' } }),
  ];
  const replacement = [
    seq(30, { type: 'RUN_STARTED', threadId: THREAD_ID, runId: `${REPLACING_RUN}#1` }),
    seq(31, { type: 'TEXT_MESSAGE_START', messageId: 'm2', role: 'assistant' }),
    seq(32, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm2', delta: 'New delegated reply.' }),
    seq(33, { type: 'TEXT_MESSAGE_END', messageId: 'm2' }),
    seq(34, { type: 'RUN_FINISHED', threadId: THREAD_ID, runId: `${REPLACING_RUN}#1`, outcome: { type: 'success' } }),
  ];
  await page.route('http://localhost:3000/chat', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    posts.push(route.request().postDataJSON() as Record<string, any>);
    if (posts.length === 1) return route.fulfill({ contentType: 'text/event-stream', body: sse(first) });
    await replacementGate;
    return route.fulfill({ contentType: 'text/event-stream', body: sse(replacement) });
  });
  await page.route(/http:\/\/localhost:3000\/chat\/threads\/[^/]+\/messages/, (route) => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({
      thread_id: THREAD_ID,
      messages: [{
        run_id: REPLACING_RUN,
        message: { id: `history:${REPLACING_RUN}:1`, role: 'assistant', content: 'New delegated reply.' },
      }],
      next_cursor: null,
    }),
  }));

  await openStylistLayer(page);
  await send(page, 'show me my clothes');
  await expect(taskCard(page)).toHaveAttribute('data-state', 'done');
  await expect(assistantRoots(page)).toHaveCount(1);
  await expect(page.locator('.aui-assistant-action-bar-root')).toHaveCount(1);

  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect(pendingRoots(page)).toHaveCount(1);
  await expect(page.locator('[data-slot="aui_reply-refresh-pending"]')).toHaveCount(0);
  await expect(page.getByText('Refreshing the reply...', { exact: true })).toHaveCount(0);
  await expect.poll(() => posts.length).toBe(2);
  const reload = posts[1];
  expect(reload.threadId).toBe(posts[0].threadId);
  expect(reload.resume).toBeUndefined();
  expect(reload.forwardedProps.turnId).not.toBe(posts[0].forwardedProps.turnId);
  expect(reload.forwardedProps.runConfig).toEqual({
    anywear: { reloadTarget: { version: 1, targetAssistantId: expect.any(String) } },
  });
  expect(String(reload.forwardedProps.runConfig.anywear.reloadTarget.targetAssistantId)).not.toBe('');

  // Pending replacement: the old delegated reply and tail are withheld from
  // view and the one pending slot sits at the target; the new reply is not
  // committed yet.
  await expect(page.getByText('Old delegated reply.', { exact: true })).toHaveCount(0);
  await expect(page.getByText('New delegated reply.', { exact: true })).toHaveCount(0);
  await expect(assistantRoots(page)).toHaveCount(0);
  await expect(pendingRoots(page)).toHaveCount(1);
  await expect(page.getByText('Updating this reply — not applied yet.', { exact: true })).toBeVisible();

  releaseReplacement!();
  await expect(page.getByText('New delegated reply.', { exact: true })).toBeVisible();
  await expect(page.getByText('Old delegated reply.', { exact: true })).toHaveCount(0);
  await expect(page.locator('[data-slot="aui_reply-refresh-pending"]')).toHaveCount(0);
  await expect(page.getByText('Refreshing the reply...', { exact: true })).toHaveCount(0);
  await expect(assistantRoots(page)).toHaveCount(1);
  await expect(page.locator('.aui-assistant-action-bar-root')).toHaveCount(1);
});

/**
 * The delegated wire up to a consumed task result (the prefix the live stream
 * painted before the drop).
 */
function delegatedConsumedPrefix(): Record<string, unknown>[] {
  return [
    seq(1, { type: 'RUN_STARTED', threadId: THREAD_ID, runId: `${RUN_ID}#1` }),
    seq(2, { type: 'TEXT_MESSAGE_START', messageId: 'm1', role: 'assistant' }),
    seq(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: 'Let me check your wardrobe.' }),
    seq(4, { type: 'TEXT_MESSAGE_END', messageId: 'm1' }),
    seq(5, { type: 'TOOL_CALL_START', toolCallId: 'tc-task', toolCallName: 'task', parentMessageId: 'm1' }),
    seq(6, { type: 'TOOL_CALL_ARGS', toolCallId: 'tc-task', delta: '{"subagent_type":"wardrobe_scout"}' }),
    seq(7, { type: 'TOOL_CALL_END', toolCallId: 'tc-task' }),
    seq(8, {
      type: 'SUBAGENT_STARTED', subagentRunId: 'child-1', name: 'wardrobe_scout',
      parentToolCallId: 'tc-task', parentMessageId: 'm1',
    }),
    seq(9, { type: 'TEXT_MESSAGE_START', messageId: 'cm1', role: 'assistant', subagentRunId: 'child-1' }),
    seq(10, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'cm1', delta: 'CHILD CATALOG TEXT', subagentRunId: 'child-1' }),
    seq(11, { type: 'TEXT_MESSAGE_END', messageId: 'cm1', subagentRunId: 'child-1' }),
    seq(12, { type: 'SUBAGENT_FINISHED', subagentRunId: 'child-1' }),
    seq(13, { type: 'TOOL_CALL_RESULT', toolCallId: 'tc-task', content: 'null', role: 'tool', messageId: 'tc-task:result' }),
  ];
}

/** The warm suffix from after_seq=13: it starts with the root's NEXT step. */
function delegatedWarmSuffix(): Record<string, unknown>[] {
  return [
    seq(14, { type: 'TEXT_MESSAGE_START', messageId: 'm2', role: 'assistant' }),
    seq(15, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm2', delta: 'One more check.' }),
    seq(16, { type: 'TEXT_MESSAGE_END', messageId: 'm2' }),
    seq(17, { type: 'TOOL_CALL_START', toolCallId: 'tc-task2', toolCallName: 'task', parentMessageId: 'm2' }),
    seq(18, { type: 'TOOL_CALL_ARGS', toolCallId: 'tc-task2', delta: '{"subagent_type":"wardrobe_scout"}' }),
    seq(19, { type: 'TOOL_CALL_END', toolCallId: 'tc-task2' }),
    seq(20, {
      type: 'SUBAGENT_STARTED', subagentRunId: 'child-2', name: 'wardrobe_scout',
      parentToolCallId: 'tc-task2', parentMessageId: 'm2',
    }),
    seq(21, { type: 'TEXT_MESSAGE_START', messageId: 'cm2', role: 'assistant', subagentRunId: 'child-2' }),
    seq(22, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'cm2', delta: 'SECOND CHILD ANSWER', subagentRunId: 'child-2' }),
    seq(23, { type: 'TEXT_MESSAGE_END', messageId: 'cm2', subagentRunId: 'child-2' }),
    seq(24, { type: 'SUBAGENT_FINISHED', subagentRunId: 'child-2' }),
    seq(25, { type: 'TOOL_CALL_RESULT', toolCallId: 'tc-task2', content: 'null', role: 'tool', messageId: 'tc-task2:result' }),
    seq(26, { type: 'TEXT_MESSAGE_START', messageId: 'm3', role: 'assistant' }),
    seq(27, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm3', delta: 'Wear the coat with the boots.' }),
    seq(28, { type: 'TEXT_MESSAGE_END', messageId: 'm3' }),
    seq(29, { type: 'RUN_FINISHED', threadId: THREAD_ID, runId: `${RUN_ID}#1`, outcome: { type: 'success' } }),
  ];
}

test('a dropped delegated stream reconciles a new-root-step warm suffix into the one durable reply', async ({
  authenticatedPage: page,
}) => {
  await installLayerRoutes(page, { threadId: THREAD_ID });
  interface Harness {
    controller: ReadableStreamDefaultController<Uint8Array> | null;
  }
  await page.addInitScript(() => {
    const w = window as unknown as { fetch: typeof window.fetch; __warmHarness: Harness };
    const harness: Harness = { controller: null };
    w.__warmHarness = harness;
    const original = w.fetch.bind(window);
    w.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (init?.method === 'POST' && url.endsWith('/chat')) {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) { harness.controller = controller; },
        });
        return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
      }
      return original(input, init);
    };
  });

  const prefix = delegatedConsumedPrefix();
  const suffix = delegatedWarmSuffix();
  // At the drop's error-resync the journal has the prefix only; by the time
  // Reconnect is pressed the run has produced the suffix that opens root m2.
  let suffixAvailable = false;
  await page.route(/http:\/\/localhost:3000\/chat\/runs\/[^/]+\/events/, (route) => {
    const accept = route.request().headers().accept ?? '';
    const after = Number(new URL(route.request().url()).searchParams.get('after_seq') ?? '0');
    if (accept.includes('text/event-stream')) {
      if (after === 0) {
        return route.fulfill({
          contentType: 'text/event-stream', body: sse(suffixAvailable ? [...prefix, ...suffix] : prefix),
        });
      }
      if (after === 13) return route.fulfill({ contentType: 'text/event-stream', body: sse(suffix) });
      return route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"unexpected_after"}' });
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        replacement: { version: 1, kind: 'ordinary', target: null },
        run_id: RUN_ID,
        status: suffixAvailable ? 'succeeded' : 'running',
        terminal: suffixAvailable,
        last_seq: suffixAvailable ? 29 : 13,
        events: [],
      }),
    });
  });
  await page.route('http://localhost:3000/chat/approvals', (route) => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify({ approvals: [] }),
  }));
  await page.route(/http:\/\/localhost:3000\/chat\/threads\/[^/]+\/messages/, (route) => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ thread_id: THREAD_ID, messages: suffixAvailable ? [{ run_id: RUN_ID, message: { id: 'history-current', role: 'assistant', content: 'Wear the coat with the boots.' } }] : [], next_cursor: null }),
  }));

  await openStylistLayer(page);
  await send(page, 'show me my clothes');
  const emit = async (event: Record<string, unknown>) => {
    await page.evaluate((payload: Record<string, unknown>) => {
      const harness = (window as unknown as { __warmHarness: Harness }).__warmHarness;
      harness.controller?.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(payload)}\n\n`));
    }, event);
  };
  for (const item of prefix) await emit(item);

  await expect(taskCard(page)).toHaveAttribute('data-state', 'done');
  await expect(assistantRoots(page)).toHaveCount(1);

  // The connection drops after the consumed task result, before root's m2.
  await page.evaluate(() => {
    const harness = (window as unknown as { __warmHarness: Harness }).__warmHarness;
    harness.controller?.error(new TypeError('network connection dropped'));
  });
  await expect(page.getByText('Connection lost.', { exact: true })).toBeVisible();
  await expect(assistantRoots(page)).toHaveCount(1);

  suffixAvailable = true;
  await page.getByRole('button', { name: 'Reconnect', exact: true }).click();
  await expect(page.getByText('Wear the coat with the boots.', { exact: true })).toBeVisible();
  await expect(page.getByText('Connection lost.', { exact: true })).toHaveCount(0);

  // ONE top-level root reply and ONE action bar: the suffix that starts the
  // root's next step reconciled into the same durable reply.
  await expect(assistantRoots(page)).toHaveCount(1);
  await expect(page.locator('.aui-assistant-action-bar-root')).toHaveCount(1);
  const root = assistantRoots(page).first();
  await expect(root).toContainText('Let me check your wardrobe.');
  await expect(root).toContainText('One more check.');
  await expect(root).toContainText('Wear the coat with the boots.');
  await expect(taskCard(page)).toHaveCount(2);
  await expect(taskCard(page).nth(0)).toHaveAttribute('data-state', 'done');
  await expect(taskCard(page).nth(1)).toHaveAttribute('data-state', 'done');

  // Child attribution is retained: both child texts live inside their own
  // task card trace, never as a top-level sibling bubble.
  await expect(taskCard(page).nth(0)).toContainText('Wardrobe scout');
  expect(await root.textContent()).not.toContain('CHILD CATALOG TEXT');
  expect(await root.textContent()).not.toContain('SECOND CHILD ANSWER');
  await taskCard(page).nth(0).locator('button[aria-expanded]').click();
  await taskCard(page).nth(1).locator('button[aria-expanded]').click();
  await expect(page.locator('[data-slot="task-card-transcript"]').nth(0)).toContainText('CHILD CATALOG TEXT');
  await expect(page.locator('[data-slot="task-card-transcript"]').nth(1)).toContainText('SECOND CHILD ANSWER');
});

/** Delegated wire while the child is still active: no terminal event, no task result. */
function activeDelegatedPrefix(): Record<string, unknown>[] {
  return [
    seq(1, { type: 'RUN_STARTED', threadId: THREAD_ID, runId: `${RUN_ID}#1` }),
    seq(2, { type: 'TEXT_MESSAGE_START', messageId: 'm1', role: 'assistant' }),
    seq(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: 'Let me check your wardrobe.' }),
    seq(4, { type: 'TEXT_MESSAGE_END', messageId: 'm1' }),
    seq(5, { type: 'TOOL_CALL_START', toolCallId: 'tc-task', toolCallName: 'task', parentMessageId: 'm1' }),
    seq(6, { type: 'TOOL_CALL_ARGS', toolCallId: 'tc-task', delta: '{"subagent_type":"wardrobe_scout"}' }),
    seq(7, { type: 'TOOL_CALL_END', toolCallId: 'tc-task' }),
    seq(8, {
      type: 'SUBAGENT_STARTED', subagentRunId: 'child-1', name: 'wardrobe_scout',
      parentToolCallId: 'tc-task', parentMessageId: 'm1',
    }),
    seq(9, { type: 'TEXT_MESSAGE_START', messageId: 'cm1', role: 'assistant', subagentRunId: 'child-1' }),
    seq(10, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'cm1', delta: 'Still looking for the coat.', subagentRunId: 'child-1' }),
  ];
}

/** The rest of the delegated turn: child finishes, task result, root final text. */
function activeDelegatedSuffix(): Record<string, unknown>[] {
  return [
    seq(11, { type: 'TEXT_MESSAGE_END', messageId: 'cm1', subagentRunId: 'child-1' }),
    seq(12, { type: 'SUBAGENT_FINISHED', subagentRunId: 'child-1' }),
    seq(13, { type: 'TOOL_CALL_RESULT', toolCallId: 'tc-task', content: 'null', role: 'tool', messageId: 'tc-task:result' }),
    seq(14, { type: 'TEXT_MESSAGE_START', messageId: 'm2', role: 'assistant' }),
    seq(15, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm2', delta: 'Wear the coat with the boots.' }),
    seq(16, { type: 'TEXT_MESSAGE_END', messageId: 'm2' }),
    seq(17, { type: 'RUN_FINISHED', threadId: THREAD_ID, runId: `${RUN_ID}#1`, outcome: { type: 'success' } }),
  ];
}

test('a stream drop while the delegated child is still active keeps the card Reconnecting…, then Reconnect resolves it to Done', async ({
  authenticatedPage: page,
}) => {
  await installLayerRoutes(page, { threadId: THREAD_ID });
  interface Harness {
    controller: ReadableStreamDefaultController<Uint8Array> | null;
  }
  await page.addInitScript(() => {
    const w = window as unknown as { fetch: typeof window.fetch; __activeHarness: Harness };
    const harness: Harness = { controller: null };
    w.__activeHarness = harness;
    const original = w.fetch.bind(window);
    w.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (init?.method === 'POST' && url.endsWith('/chat')) {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) { harness.controller = controller; },
        });
        return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
      }
      return original(input, init);
    };
  });
  await installStylistWireRecorder(page);

  const prefix = activeDelegatedPrefix();
  const suffix = activeDelegatedSuffix();
  let suffixAvailable = false;
  // The post-drop authoritative resync is a network read the test holds until
  // its Reconnecting… assertions are done, so the transient state is not raced.
  let resyncGate: Promise<void> | null = null;
  let releaseResync: (() => void) | null = null;
  await page.route(/http:\/\/localhost:3000\/chat\/runs\/[^/]+\/events/, async (route) => {
    const accept = route.request().headers().accept ?? '';
    const after = Number(new URL(route.request().url()).searchParams.get('after_seq') ?? '0');
    if (accept.includes('text/event-stream')) {
      if (resyncGate !== null) await resyncGate;
      if (after === 0) {
        return route.fulfill({
          contentType: 'text/event-stream', body: sse(suffixAvailable ? [...prefix, ...suffix] : prefix),
        });
      }
      if (after === 10) return route.fulfill({ contentType: 'text/event-stream', body: sse(suffix) });
      return route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"unexpected_after"}' });
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        replacement: { version: 1, kind: 'ordinary', target: null },
        run_id: RUN_ID,
        status: suffixAvailable ? 'succeeded' : 'running',
        terminal: suffixAvailable,
        last_seq: suffixAvailable ? 17 : 10,
        events: [],
      }),
    });
  });
  await page.route('http://localhost:3000/chat/approvals', (route) => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify({ approvals: [] }),
  }));
  await page.route(/http:\/\/localhost:3000\/chat\/threads\/[^/]+\/messages/, (route) => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ thread_id: THREAD_ID, messages: suffixAvailable ? [{ run_id: RUN_ID, message: { id: 'history-current', role: 'assistant', content: 'Wear the coat with the boots.' } }] : [], next_cursor: null }),
  }));

  await openStylistLayer(page);
  await send(page, 'show me my clothes');
  const emit = async (event: Record<string, unknown>) => {
    await page.evaluate((payload: Record<string, unknown>) => {
      const harness = (window as unknown as { __activeHarness: Harness }).__activeHarness;
      harness.controller?.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(payload)}\n\n`));
    }, event);
  };
  for (const item of prefix) await emit(item);

  // Live: the delegated child is still working (nested running) -> Working.
  await expect(taskCard(page)).toHaveAttribute('data-state', 'working');
  await expect(taskHeader(page)).toContainText('Working');
  await expect(assistantRoots(page)).toHaveCount(1);

  // The connection drops BEFORE any child terminal event and BEFORE the task
  // result. The authoritative resync read says the run is still running.
  resyncGate = new Promise<void>((resolve) => { releaseResync = resolve; });
  await page.evaluate(() => {
    const harness = (window as unknown as { __activeHarness: Harness }).__activeHarness;
    harness.controller?.error(new TypeError('network connection dropped'));
  });
  await expect(page.getByText('Connection lost.', { exact: true })).toBeVisible();
  await expect(taskHeader(page)).toContainText('Reconnecting…');
  await expect(taskCard(page)).toHaveAttribute('data-state', 'working');
  const headerText = await taskHeader(page).textContent();
  expect(headerText).not.toContain('Done');
  expect(headerText).not.toContain('Couldn’t finish');
  await expect(page.getByText('Done', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Couldn’t finish', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Allow' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Deny' })).toHaveCount(0);
  // Still ONE reply position after the resync rebuild. The session composition
  // renders the reconnecting reply through its one assistant root (no
  // delivered pending slot or delivered pending copy).
  await expect(assistantRoots(page)).toHaveCount(1);
  await expect(pendingRoots(page)).toHaveCount(0);
  // Let the held authoritative resync actually finish its canonical read
  // before the person presses Reconnect, so the two reads do not interleave.
  const resyncHistoryRead = page.waitForResponse((response) => (
    response.url().includes('/chat/threads/') && response.url().includes('/messages')
  ));
  releaseResync?.();
  resyncGate = null;
  await resyncHistoryRead;
  await page.waitForTimeout(50);

  // Authoritative state resolves: Reconnect reads the remainder of the turn.
  suffixAvailable = true;
  await page.getByRole('button', { name: 'Reconnect', exact: true }).click();
  await expect(page.getByText('Wear the coat with the boots.', { exact: true })).toBeVisible();
  await expect(page.getByText('Connection lost.', { exact: true })).toHaveCount(0);
  await expect(taskCard(page)).toHaveAttribute('data-state', 'done');
  await expect(taskHeader(page)).toContainText('Done');
  await expect(assistantRoots(page)).toHaveCount(1);
  await expect(page.locator('.aui-assistant-action-bar-root')).toHaveCount(1);
  // The delegated card stays nested in the one reply with its child trace.
  await expect(taskCard(page)).toHaveCount(1);
  await taskHeader(page).click();
  await expect(page.locator('[data-slot="task-card-transcript"]')).toContainText('Still looking for the coat.');
});
test('a held resync still shows Reconnecting… (Working) from the first post-drop render, never Couldn’t finish', async ({
  authenticatedPage: page,
}) => {
  await installLayerRoutes(page, { threadId: THREAD_ID });
  interface Harness {
    controller: ReadableStreamDefaultController<Uint8Array> | null;
  }
  await page.addInitScript(() => {
    const w = window as unknown as { fetch: typeof window.fetch; __activeHarness: Harness };
    const harness: Harness = { controller: null };
    w.__activeHarness = harness;
    const original = w.fetch.bind(window);
    w.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (init?.method === 'POST' && url.endsWith('/chat')) {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) { harness.controller = controller; },
        });
        return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
      }
      return original(input, init);
    };
  });
  await installStylistWireRecorder(page);

  const prefix = activeDelegatedPrefix();
  const suffix = activeDelegatedSuffix();
  let suffixAvailable = false;
  let releaseResync!: () => void;
  const resyncGate = new Promise<void>((resolve) => { releaseResync = resolve; });
  let resyncHeld = false;
  let statusServed = 0;
  await page.route(/http:\/\/localhost:3000\/chat\/runs\/[^/]+\/events/, async (route) => {
    const accept = route.request().headers().accept ?? '';
    const after = Number(new URL(route.request().url()).searchParams.get('after_seq') ?? '0');
    if (accept.includes('text/event-stream')) {
      if (after === 0) {
        // Hold the disconnect's authoritative resync read open.
        if (!resyncHeld) { resyncHeld = true; await resyncGate; }
        return route.fulfill({
          contentType: 'text/event-stream', body: sse(suffixAvailable ? [...prefix, ...suffix] : prefix),
        });
      }
      if (after === 10) return route.fulfill({ contentType: 'text/event-stream', body: sse(suffix) });
      return route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"unexpected_after"}' });
    }
    statusServed += 1;
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        replacement: { version: 1, kind: 'ordinary', target: null },
        run_id: RUN_ID,
        status: suffixAvailable ? 'succeeded' : 'running',
        terminal: suffixAvailable,
        last_seq: suffixAvailable ? 17 : 10,
        events: [],
      }),
    });
  });
  await page.route('http://localhost:3000/chat/approvals', (route) => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify({ approvals: [] }),
  }));
  await page.route(/http:\/\/localhost:3000\/chat\/threads\/[^/]+\/messages/, (route) => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ thread_id: THREAD_ID, messages: suffixAvailable ? [{ run_id: RUN_ID, message: { id: 'history-current', role: 'assistant', content: 'Wear the coat with the boots.' } }] : [], next_cursor: null }),
  }));

  await openStylistLayer(page);
  await send(page, 'show me my clothes');
  const emit = async (event: Record<string, unknown>) => {
    await page.evaluate((payload: Record<string, unknown>) => {
      const harness = (window as unknown as { __activeHarness: Harness }).__activeHarness;
      harness.controller?.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(payload)}\n\n`));
    }, event);
  };
  for (const item of prefix) await emit(item);
  await expect(taskCard(page)).toHaveAttribute('data-state', 'working');
  await expect(taskHeader(page)).toContainText('Working');

  // Drop the stream while the child is still active, with the resync held.
  await page.evaluate(() => {
    const harness = (window as unknown as { __activeHarness: Harness }).__activeHarness;
    harness.controller?.error(new TypeError('network connection dropped'));
  });
  await expect(page.getByText('Connection lost.', { exact: true })).toBeVisible();
  // The resync has not answered yet: this is the immediate post-drop state.
  // The resync request follows the connection-lost render by a task tick under load.
  await expect.poll(() => resyncHeld).toBe(true);
  expect(statusServed).toBe(0);
  await expect(taskHeader(page)).toContainText('Reconnecting…');
  await expect(taskCard(page)).toHaveAttribute('data-state', 'working');
  const immediateHeader = await taskHeader(page).textContent();
  expect(immediateHeader).not.toContain('Done');
  expect(immediateHeader).not.toContain('Couldn’t finish');
  await expect(page.getByText('Couldn’t finish', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Done', { exact: true })).toHaveCount(0);
  // Neither the synthetic transport text nor a synthetic message error block.
  await expect(page.getByText('network connection dropped', { exact: false })).toHaveCount(0);
  await expect(page.locator('.aui-message-error-root')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Allow' })).toHaveCount(0);
  await expect(assistantRoots(page)).toHaveCount(1);

  // Release the authoritative active resync: still Reconnecting…, never Done.
  releaseResync();
  await expect.poll(() => statusServed).toBeGreaterThan(0);
  await page.waitForTimeout(150);
  await expect(taskHeader(page)).toContainText('Reconnecting…');
  await expect(taskCard(page)).toHaveAttribute('data-state', 'working');
  await expect(page.getByText('Couldn’t finish', { exact: true })).toHaveCount(0);

  // The authoritative state then resolves to completion: Done.
  suffixAvailable = true;
  await page.getByRole('button', { name: 'Reconnect', exact: true }).click();
  await expect(page.getByText('Wear the coat with the boots.', { exact: true })).toBeVisible();
  await expect(page.getByText('Connection lost.', { exact: true })).toHaveCount(0);
  await expect(taskCard(page)).toHaveAttribute('data-state', 'done');
  await expect(taskHeader(page)).toContainText('Done');
  await expect(assistantRoots(page)).toHaveCount(1);
  await taskHeader(page).click();
  await expect(page.locator('[data-slot="task-card-transcript"]')).toContainText('Still looking for the coat.');
});
/** A warm suffix where the child fails after the drop, then the task result and root final arrive. */
function activeDelegatedFailureSuffix(): Record<string, unknown>[] {
  return [
    seq(11, { type: 'TEXT_MESSAGE_END', messageId: 'cm1', subagentRunId: 'child-1' }),
    seq(12, { type: 'SUBAGENT_ERROR', subagentRunId: 'child-1', message: 'Scout failed.', code: 'child_failed' }),
    seq(13, { type: 'TOOL_CALL_RESULT', toolCallId: 'tc-task', content: 'null', role: 'tool', messageId: 'tc-task:result' }),
    seq(14, { type: 'TEXT_MESSAGE_START', messageId: 'm2', role: 'assistant' }),
    seq(15, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm2', delta: 'I could not finish the wardrobe lookup.' }),
    seq(16, { type: 'TEXT_MESSAGE_END', messageId: 'm2' }),
    seq(17, { type: 'RUN_FINISHED', threadId: THREAD_ID, runId: `${RUN_ID}#1`, outcome: { type: 'success' } }),
  ];
}

test('a SUBAGENT_ERROR arriving only in the warm Reconnect suffix settles the delegated card to Couldn’t finish with the inline error', async ({
  authenticatedPage: page,
}) => {
  await installLayerRoutes(page, { threadId: THREAD_ID });
  interface Harness {
    controller: ReadableStreamDefaultController<Uint8Array> | null;
  }
  await page.addInitScript(() => {
    const w = window as unknown as { fetch: typeof window.fetch; __activeHarness: Harness };
    const harness: Harness = { controller: null };
    w.__activeHarness = harness;
    const original = w.fetch.bind(window);
    w.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (init?.method === 'POST' && url.endsWith('/chat')) {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) { harness.controller = controller; },
        });
        return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
      }
      return original(input, init);
    };
  });
  await installStylistWireRecorder(page);

  const prefix = activeDelegatedPrefix();
  const suffix = activeDelegatedFailureSuffix();
  let suffixAvailable = false;
  await page.route(/http:\/\/localhost:3000\/chat\/runs\/[^/]+\/events/, (route) => {
    const accept = route.request().headers().accept ?? '';
    const after = Number(new URL(route.request().url()).searchParams.get('after_seq') ?? '0');
    if (accept.includes('text/event-stream')) {
      if (after === 0) {
        return route.fulfill({
          contentType: 'text/event-stream', body: sse(suffixAvailable ? [...prefix, ...suffix] : prefix),
        });
      }
      if (after === 10) return route.fulfill({ contentType: 'text/event-stream', body: sse(suffix) });
      return route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"unexpected_after"}' });
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        replacement: { version: 1, kind: 'ordinary', target: null },
        run_id: RUN_ID,
        status: suffixAvailable ? 'succeeded' : 'running',
        terminal: suffixAvailable,
        last_seq: suffixAvailable ? 17 : 10,
        events: [],
      }),
    });
  });
  await page.route('http://localhost:3000/chat/approvals', (route) => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify({ approvals: [] }),
  }));
  await page.route(/http:\/\/localhost:3000\/chat\/threads\/[^/]+\/messages/, (route) => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ thread_id: THREAD_ID, messages: suffixAvailable ? [{ run_id: RUN_ID, message: { id: 'history-current', role: 'assistant', content: 'Wear the coat with the boots.' } }] : [], next_cursor: null }),
  }));

  await openStylistLayer(page);
  await send(page, 'show me my clothes');
  const emit = async (event: Record<string, unknown>) => {
    await page.evaluate((payload: Record<string, unknown>) => {
      const harness = (window as unknown as { __activeHarness: Harness }).__activeHarness;
      harness.controller?.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(payload)}\n\n`));
    }, event);
  };
  for (const item of prefix) await emit(item);
  await expect(taskCard(page)).toHaveAttribute('data-state', 'working');
  await expect(taskHeader(page)).toContainText('Working');

  // Drop while the child is still active: the resync prefix carries NO error.
  await page.evaluate(() => {
    const harness = (window as unknown as { __activeHarness: Harness }).__activeHarness;
    harness.controller?.error(new TypeError('network connection dropped'));
  });
  await expect(page.getByText('Connection lost.', { exact: true })).toBeVisible();
  await expect(taskHeader(page)).toContainText('Reconnecting…');
  await expect(page.getByText('Scout failed.', { exact: true })).toHaveCount(0);

  // While disconnected the child failed; the task result and root final also
  // arrived. The warm suffix carries the SUBAGENT_ERROR.
  suffixAvailable = true;
  await page.getByRole('button', { name: 'Reconnect', exact: true }).click();
  await expect(page.getByText('I could not finish the wardrobe lookup.', { exact: true })).toBeVisible();
  await expect(page.getByText('Connection lost.', { exact: true })).toHaveCount(0);
  await expect(taskCard(page)).toHaveAttribute('data-state', 'failed');
  await expect(taskHeader(page)).toContainText('Couldn’t finish');
  const headerText = await taskHeader(page).textContent();
  expect(headerText).not.toContain('Done');
  await expect(page.locator('[data-slot="task-card-result"]')).toContainText('Scout failed.');
  await expect(page.getByText('Done', { exact: true })).toHaveCount(0);
  await expect(assistantRoots(page)).toHaveCount(1);
  await expect(page.locator('.aui-assistant-action-bar-root')).toHaveCount(1);
  await taskHeader(page).click();
  await expect(taskTrace(page)).toContainText('Still looking for the coat.');
});
test('a held warm-suffix SUBAGENT_ERROR rebuild stays Reconnecting… (never Done), then shows Couldn’t finish with the inline error', async ({
  authenticatedPage: page,
}) => {
  await installLayerRoutes(page, { threadId: THREAD_ID });
  interface Harness {
    controller: ReadableStreamDefaultController<Uint8Array> | null;
  }
  await page.addInitScript(() => {
    const w = window as unknown as { fetch: typeof window.fetch; __activeHarness: Harness };
    const harness: Harness = { controller: null };
    w.__activeHarness = harness;
    const original = w.fetch.bind(window);
    w.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (init?.method === 'POST' && url.endsWith('/chat')) {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) { harness.controller = controller; },
        });
        return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
      }
      return original(input, init);
    };
  });
  await installStylistWireRecorder(page);

  const prefix = activeDelegatedPrefix();
  const suffix = activeDelegatedFailureSuffix();
  let suffixAvailable = false;
  let rebuildHeld = false;
  let held = false;
  let releaseRebuild!: () => void;
  const rebuildGate = new Promise<void>((resolve) => { releaseRebuild = resolve; });
  await page.route(/http:\/\/localhost:3000\/chat\/runs\/[^/]+\/events/, async (route) => {
    const accept = route.request().headers().accept ?? '';
    const after = Number(new URL(route.request().url()).searchParams.get('after_seq') ?? '0');
    if (accept.includes('text/event-stream')) {
      if (after === 0) {
        // Hold the warm-suffix child-error reconnect's coldRebuild read open.
        if (rebuildHeld) { held = true; await rebuildGate; }
        return route.fulfill({
          contentType: 'text/event-stream', body: sse(suffixAvailable ? [...prefix, ...suffix] : prefix),
        });
      }
      if (after === 10) return route.fulfill({ contentType: 'text/event-stream', body: sse(suffix) });
      return route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"unexpected_after"}' });
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        replacement: { version: 1, kind: 'ordinary', target: null },
        run_id: RUN_ID,
        status: suffixAvailable ? 'succeeded' : 'running',
        terminal: suffixAvailable,
        last_seq: suffixAvailable ? 17 : 10,
        events: [],
      }),
    });
  });
  await page.route('http://localhost:3000/chat/approvals', (route) => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify({ approvals: [] }),
  }));
  await page.route(/http:\/\/localhost:3000\/chat\/threads\/[^/]+\/messages/, (route) => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ thread_id: THREAD_ID, messages: suffixAvailable ? [{ run_id: RUN_ID, message: { id: 'history-current', role: 'assistant', content: 'Wear the coat with the boots.' } }] : [], next_cursor: null }),
  }));

  await openStylistLayer(page);
  await send(page, 'show me my clothes');
  const emit = async (event: Record<string, unknown>) => {
    await page.evaluate((payload: Record<string, unknown>) => {
      const harness = (window as unknown as { __activeHarness: Harness }).__activeHarness;
      harness.controller?.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(payload)}\n\n`));
    }, event);
  };
  for (const item of prefix) await emit(item);
  await expect(taskCard(page)).toHaveAttribute('data-state', 'working');
  await expect(taskHeader(page)).toContainText('Working');

  await page.evaluate(() => {
    const harness = (window as unknown as { __activeHarness: Harness }).__activeHarness;
    harness.controller?.error(new TypeError('network connection dropped'));
  });
  await expect(page.getByText('Connection lost.', { exact: true })).toBeVisible();
  await expect(taskHeader(page)).toContainText('Reconnecting…');

  // Reconnect's warm suffix carries the child error; its whole-journal rebuild
  // is held open. The pre-rebuild view must not read Done meanwhile.
  suffixAvailable = true;
  rebuildHeld = true;
  await page.getByRole('button', { name: 'Reconnect', exact: true }).click();
  await expect.poll(() => held).toBe(true);
  await expect(taskHeader(page)).toContainText('Reconnecting…');
  await expect(taskCard(page)).toHaveAttribute('data-state', 'working');
  const heldHeader = await taskHeader(page).textContent();
  expect(heldHeader).not.toContain('Done');
  await expect(page.getByText('Done', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Couldn’t finish', { exact: true })).toHaveCount(0);

  releaseRebuild();
  await expect(page.getByText('I could not finish the wardrobe lookup.', { exact: true })).toBeVisible();
  await expect(page.getByText('Connection lost.', { exact: true })).toHaveCount(0);
  await expect(taskCard(page)).toHaveAttribute('data-state', 'failed');
  await expect(taskHeader(page)).toContainText('Couldn’t finish');
  await expect(page.locator('[data-slot="task-card-result"]')).toContainText('Scout failed.');
  await expect(assistantRoots(page)).toHaveCount(1);
  await taskHeader(page).click();
  await expect(taskTrace(page)).toContainText('Still looking for the coat.');
});

test('an unreachable resync then a terminal RUN_ERROR reconnect is failed without the synthetic transport error as an inline child error', async ({
  authenticatedPage: page,
}) => {
  await installLayerRoutes(page, { threadId: THREAD_ID });
  interface Harness {
    controller: ReadableStreamDefaultController<Uint8Array> | null;
  }
  await page.addInitScript(() => {
    const w = window as unknown as { fetch: typeof window.fetch; __activeHarness: Harness };
    const harness: Harness = { controller: null };
    w.__activeHarness = harness;
    const original = w.fetch.bind(window);
    w.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (init?.method === 'POST' && url.endsWith('/chat')) {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) { harness.controller = controller; },
        });
        return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
      }
      return original(input, init);
    };
  });
  await installStylistWireRecorder(page);

  const prefix = activeDelegatedPrefix();
  let suffixAvailable = false;
  await page.route(/http:\/\/localhost:3000\/chat\/runs\/[^/]+\/events/, async (route) => {
    const accept = route.request().headers().accept ?? '';
    const after = Number(new URL(route.request().url()).searchParams.get('after_seq') ?? '0');
    if (accept.includes('text/event-stream')) {
      if (after === 0) {
        // The drop's resync read is unreachable; the runtime keeps its
        // synthetic transport error on the nested child message.
        return route.abort('failed');
      }
      if (after === 10 && suffixAvailable) {
        return route.fulfill({
          contentType: 'text/event-stream',
          body: sse([seq(11, { type: 'RUN_ERROR', message: 'The wardrobe scout failed.', code: 'child_failed' })]),
        });
      }
      return route.fulfill({ status: 500, contentType: 'application/json', body: '{"error":"unexpected_after"}' });
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        replacement: { version: 1, kind: 'ordinary', target: null },
        run_id: RUN_ID,
        status: suffixAvailable ? 'failed' : 'running',
        terminal: suffixAvailable,
        last_seq: 10,
        events: [],
      }),
    });
  });
  await page.route('http://localhost:3000/chat/approvals', (route) => route.fulfill({
    status: 200, contentType: 'application/json', body: JSON.stringify({ approvals: [] }),
  }));
  await page.route(/http:\/\/localhost:3000\/chat\/threads\/[^/]+\/messages/, (route) => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ thread_id: THREAD_ID, messages: suffixAvailable ? [{ run_id: RUN_ID, message: { id: 'history-current', role: 'assistant', content: 'Wear the coat with the boots.' } }] : [], next_cursor: null }),
  }));

  await openStylistLayer(page);
  await send(page, 'show me my clothes');
  const emit = async (event: Record<string, unknown>) => {
    await page.evaluate((payload: Record<string, unknown>) => {
      const harness = (window as unknown as { __activeHarness: Harness }).__activeHarness;
      harness.controller?.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(payload)}\n\n`));
    }, event);
  };
  for (const item of prefix) await emit(item);
  await expect(taskCard(page)).toHaveAttribute('data-state', 'working');

  await page.evaluate(() => {
    const harness = (window as unknown as { __activeHarness: Harness }).__activeHarness;
    harness.controller?.error(new TypeError('network connection dropped'));
  });
  await expect(page.getByText('Connection lost.', { exact: true })).toBeVisible();
  await expect(taskHeader(page)).toContainText('Reconnecting…');
  await expect(page.getByText('network connection dropped', { exact: false })).toHaveCount(0);

  // Authorized Reconnect ends terminal RUN_ERROR: failed card + run banner,
  // but the stale synthetic transport text is not an inline child error.
  suffixAvailable = true;
  await page.getByRole('button', { name: 'Reconnect', exact: true }).click();
  await expect(page.getByText('The reply failed.', { exact: true })).toBeVisible();
  await expect(page.getByText('Connection lost.', { exact: true })).toHaveCount(0);
  await expect(taskCard(page)).toHaveAttribute('data-state', 'failed');
  await expect(taskHeader(page)).toContainText('Couldn’t finish');
  const headerText = await taskHeader(page).textContent();
  expect(headerText).not.toContain('Done');
  await expect(page.locator('[data-slot="task-card-result"]')).toHaveCount(0);
  const cardText = await taskCard(page).textContent();
  expect(cardText).not.toContain('network connection dropped');
});
