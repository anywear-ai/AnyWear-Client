import { expect, test, type Page } from './fixtures';
import { openStylistLayer } from './stylist-layer-harness';
import { CHAT_CAPABILITIES } from './mock-boundaries';

// #549 dual-viewport browser verification: the server parented tree is read
// through the pinned assistant-ui runtime; the official BranchPicker, Edit and
// Reload actions are visible at desktop and phone; the #529 parked approval is
// restored from stored events; a live #509 delegated task still renders; and a
// 400 CLIENT_VERSION_UNSUPPORTED capability read shows the honest unavailable
// state with Refresh and no legacy chat. Service and Agent are mocked; no
// deployment or real model is claimed.

const THREAD_ID = '11111111-1111-4111-8111-111111111111';
const RUN_ID = '22222222-2222-4222-8222-222222222222';
const TITLE = 'Native tree conversation';

interface WorldOptions {
  readonly nodes?: readonly Record<string, unknown>[];
  readonly headId?: string | null;
  readonly resume?: Record<string, unknown> | null;
  readonly events?: readonly Record<string, unknown>[];
  readonly tryOnSelection?: boolean;
}

const CAPABILITIES = {
  ...CHAT_CAPABILITIES,
  conversations: { version: 1, enabled: true },
  native_thread_tree: { version: 1, min_client_version: 25 },
};

function wireNode(
  nodeId: string,
  parentId: string | null,
  ordinal: number,
  kind: 'user' | 'assistant',
  messages: readonly Record<string, unknown>[],
  status?: Record<string, unknown>,
): Record<string, unknown> {
  return {
    node_id: nodeId,
    parent_id: parentId,
    ordinal: String(ordinal),
    kind,
    run_id: RUN_ID,
    payload: {
      version: 1,
      messages,
      ...(kind === 'assistant' ? { status: status ?? { type: 'complete', reason: 'unknown' } } : {}),
    },
    created_at: '2026-12-25T00:00:00.000Z',
  };
}

function historyNodes(): Record<string, unknown>[] {
  return [
    wireNode('U1', null, 1, 'user', [{ id: 'U1', role: 'user', content: 'What should I wear?' }]),
    wireNode('A1', 'U1', 2, 'assistant', [
      { id: 'r1', role: 'reasoning', content: 'Check the forecast first.' },
      { id: 'A1', role: 'assistant', content: 'Stored reply A1' },
    ]),
    wireNode('A2', 'U1', 3, 'assistant', [
      { id: 'A2', role: 'assistant', content: 'Stored reply A2' },
    ]),
  ];
}

async function installWorld(page: Page, options: WorldOptions = {}): Promise<{ posts: string[] }> {
  const posts: string[] = [];
  const nodes = options.nodes ?? [];
  const summary = {
    thread_id: THREAD_ID,
    title: TITLE,
    title_source: 'auto',
    title_version: 1,
    created_at: '2026-12-25T00:00:00.000Z',
    last_activity_at: '2026-12-25T00:00:00.000Z',
    latest_run: null,
  };
  await page.route('http://localhost:3000/chat/capabilities', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      ...CAPABILITIES,
      ...(options.tryOnSelection === true
        ? { try_on_selection: { version: 1, min_client_version: 24 } }
        : {}),
    }),
  }));
  await page.route(/\/chat\/threads(\?.*)?$/, (route) => {
    const url = new URL(route.request().url());
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(url.searchParams.has('after')
        ? { threads: [], next_cursor: null }
        : { threads: [summary], next_cursor: null }),
    });
  });
  await page.route(new RegExp(`/chat/threads/${THREAD_ID}(\\?.*)?$`), (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ thread: summary }),
  }));
  await page.route(new RegExp(`/chat/threads/${THREAD_ID}/tree(\\?.*)?$`), (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      thread_id: THREAD_ID,
      snapshot_ordinal: String(nodes.length),
      head_id: options.headId ?? null,
      nodes,
      next_cursor: null,
      resume: options.resume ?? null,
    }),
  }));
  const storedEvents = options.events ?? [];
  await page.route(/\/chat\/runs\/[^/]+\/events(\?.*)?$/, (route) => {
    const url = new URL(route.request().url());
    const accept = route.request().headers().accept ?? '';
    if (accept.includes('text/event-stream')) {
      const after = Number(url.searchParams.get('after_seq') ?? '0');
      const delivered = storedEvents.filter((entry) => {
        const seq = ((entry.metadata as { anywear?: { seq?: number } } | undefined)?.anywear?.seq) ?? 0;
        return seq > after;
      });
      return route.fulfill({
        status: 200,
        contentType: 'text/event-stream',
        body: delivered.map((payload) => `data: ${JSON.stringify(payload)}\n\n`).join(''),
      });
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        run_id: RUN_ID,
        status: options.resume?.status ?? 'succeeded',
        terminal: options.resume === undefined || options.resume === null,
        last_seq: 0,
        events: [],
      }),
    });
  });
  await page.route('http://localhost:3000/chat/approvals', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ approvals: [] }),
  }));
  await page.route('http://localhost:3000/chat', (route) => {
    posts.push(route.request().postData() ?? '');
    return route.fulfill({
      status: 200,
      contentType: 'text/event-stream',
      body: '',
    });
  });
  return { posts };
}

function seq(at: number, body: Record<string, unknown>): Record<string, unknown> {
  return { ...body, metadata: { anywear: { seq: at } } };
}

test('desktop 1440×900: server default head, BranchPicker, Edit and Reload over the stored tree', async ({
  authenticatedPage: page,
}) => {
  const { posts } = await installWorld(page, { nodes: historyNodes(), headId: 'A1' });
  await openStylistLayer(page);

  await expect(page.getByText('Stored reply A1', { exact: true })).toBeVisible();
  await expect(page.getByText('Stored reply A2', { exact: true })).toHaveCount(0);
  await expect(page.getByText(TITLE, { exact: true }).first()).toBeVisible();

  // The server default head A1 is not the highest ordinal A2; the official
  // BranchPicker moves to the stored sibling locally.
  const next = page.getByRole('button', { name: 'Next', exact: true }).first();
  await expect(next).toBeVisible();
  await next.click();
  await expect(page.getByText('Stored reply A2', { exact: true })).toBeVisible();

  // The official Reload action is present on the assistant reply.
  await expect(page.getByRole('button', { name: 'Reload', exact: true }).first()).toBeVisible();
  // Desktop reveals Edit through hover on the user message.
  await page.locator('[data-slot="aui_user-message-root"]').first().hover();
  await expect(page.getByRole('button', { name: 'Edit', exact: true }).first()).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Message input', exact: true })).toBeVisible();
  // Branch browsing and the tree read made no write and no second run.
  expect(posts).toHaveLength(0);
});

test.describe('phone 390×844 — touch/coarse/no-hover', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 1 });

  test('phone: native Edit, Reload and BranchPicker are visible and the #517 history view opens', async ({
    authenticatedPage: page,
  }) => {
    const { posts } = await installWorld(page, { nodes: historyNodes(), headId: 'A1' });
    await openStylistLayer(page);

    await expect(page.getByText('Stored reply A1', { exact: true })).toBeVisible();
    // Phone reveals Edit without hover through the official autohide prop.
    await expect(page.getByRole('button', { name: 'Edit', exact: true }).first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Reload', exact: true }).first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Next', exact: true }).first()).toBeVisible();
    await page.getByRole('button', { name: 'Next', exact: true }).first().click();
    await expect(page.getByText('Stored reply A2', { exact: true })).toBeVisible();
    expect(posts).toHaveLength(0);

    // #517 conversation directory: the phone History view lists the thread and
    // returns to the conversation.
    await page.getByRole('button', { name: 'History', exact: true }).click();
    await expect(page.getByText(TITLE, { exact: true }).first()).toBeVisible();
    await page.getByRole('button', { name: 'Back to chat', exact: true }).click();
    await expect(page.getByText('Stored reply A2', { exact: true })).toBeVisible();
  });
});

test('desktop: a parked #529 approval is restored from stored run events beside the summary', async ({
  authenticatedPage: page,
}) => {
  const expired = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const interrupt = {
    id: 'approval-1',
    reason: 'tool_call',
    toolCallId: 'call-1',
    message: 'Run try-on?',
    expiresAt: expired,
  };
  const events = [
    seq(1, { type: 'RUN_STARTED', threadId: THREAD_ID, runId: `${RUN_ID}#1` }),
    seq(2, { type: 'TOOL_CALL_START', toolCallId: 'call-1', toolCallName: 'start_vto' }),
    seq(3, { type: 'TOOL_CALL_ARGS', toolCallId: 'call-1', delta: '{"outfit_id":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"}' }),
    seq(4, { type: 'TOOL_CALL_END', toolCallId: 'call-1' }),
    seq(5, { type: 'RUN_FINISHED', threadId: THREAD_ID, runId: `${RUN_ID}#1`, outcome: { type: 'interrupt', interrupts: [interrupt] } }),
  ];
  const { posts } = await installWorld(page, {
    nodes: [wireNode('U1', null, 1, 'user', [{ id: 'U1', role: 'user', content: 'Show me a try-on' }])],
    headId: 'U1',
    resume: { run_id: RUN_ID, status: 'waiting_approval', last_event_seq: 0 },
    events,
    tryOnSelection: true,
  });
  await openStylistLayer(page);

  await expect(page.getByRole('button', { name: 'Allow', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Deny', exact: true })).toBeVisible();
  await expect(page.getByRole('group', { name: 'Try-on selection summary' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Change selection', exact: true })).toBeVisible();
  expect(posts).toHaveLength(0);
});

test('desktop: #509 delegated task and reasoning render from the live AG-UI stream', async ({
  authenticatedPage: page,
}) => {
  await installWorld(page, { nodes: [], headId: null });
  const runId = `${RUN_ID}#1`;
  const events = [
    seq(1, { type: 'RUN_STARTED', threadId: THREAD_ID, runId }),
    seq(2, { type: 'TEXT_MESSAGE_START', messageId: 'm1', role: 'assistant' }),
    seq(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: 'Let me check your wardrobe.' }),
    seq(4, { type: 'TEXT_MESSAGE_END', messageId: 'm1' }),
    seq(5, { type: 'TOOL_CALL_START', toolCallId: 'tc-task', toolCallName: 'task', parentMessageId: 'm1' }),
    seq(6, { type: 'TOOL_CALL_ARGS', toolCallId: 'tc-task', delta: '{"subagent_type":"wardrobe_scout"}' }),
    seq(7, { type: 'TOOL_CALL_END', toolCallId: 'tc-task' }),
    seq(8, { type: 'SUBAGENT_STARTED', subagentRunId: 'child-1', name: 'wardrobe_scout', parentToolCallId: 'tc-task' }),
    seq(9, { type: 'TEXT_MESSAGE_START', messageId: 'cm1', role: 'assistant', subagentRunId: 'child-1' }),
    seq(10, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'cm1', delta: 'Child found the coat.', subagentRunId: 'child-1' }),
    seq(11, { type: 'TEXT_MESSAGE_END', messageId: 'cm1', subagentRunId: 'child-1' }),
    seq(12, { type: 'SUBAGENT_FINISHED', subagentRunId: 'child-1' }),
    seq(13, { type: 'TOOL_CALL_RESULT', messageId: 'tc-task:result', toolCallId: 'tc-task', content: 'null' }),
    seq(14, { type: 'TEXT_MESSAGE_START', messageId: 'm2', role: 'assistant' }),
    seq(15, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm2', delta: 'Wear the coat with the boots.' }),
    seq(16, { type: 'TEXT_MESSAGE_END', messageId: 'm2' }),
    seq(17, { type: 'RUN_FINISHED', threadId: THREAD_ID, runId, outcome: { type: 'success' } }),
  ];
  await page.route('http://localhost:3000/chat', (route) => route.fulfill({
    status: 200,
    contentType: 'text/event-stream',
    body: events.map((payload) => `data: ${JSON.stringify(payload)}\n\n`).join(''),
  }));
  await openStylistLayer(page);
  const input = page.getByRole('textbox', { name: 'Message input', exact: true });
  await input.fill('Show me my clothes');
  await page.getByRole('button', { name: 'Send message', exact: true }).click();

  await expect(page.locator('[data-slot="task-card"]')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText('Let me check your wardrobe.', { exact: true })).toBeVisible();
  await expect(page.getByText('Wear the coat with the boots.', { exact: true })).toBeVisible();
});

test('capabilities 400 CLIENT_VERSION_UNSUPPORTED: honest unavailable with Refresh and no legacy chat', async ({
  authenticatedPage: page,
}) => {
  let refuse = true;
  await page.route('http://localhost:3000/chat/capabilities', (route) => route.fulfill({
    status: refuse ? 400 : 200,
    contentType: 'application/json',
    body: JSON.stringify(refuse
      ? { error: 'CLIENT_VERSION_UNSUPPORTED', minimum_client_version: 25, received_client_version: 24 }
      : { ...CAPABILITIES, conversations: { version: 1, enabled: true } }),
  }));
  await page.goto('/dashboard');
  await expect(page.getByText('Stylist is unavailable', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Refresh', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Ask Stylist', exact: true })).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: 'Message input', exact: true })).toHaveCount(0);
  await expect(page.locator('[data-slot="stylist-layer"]')).toHaveCount(0);

  refuse = false;
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Ask Stylist', exact: true })).toBeVisible();
  await expect(page.getByText('Stylist is unavailable', { exact: true })).toHaveCount(0);
});
