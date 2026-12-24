import { expect, test, type Page } from './fixtures';
import type { Locator } from '@playwright/test';
import {
  LAYER_CAPABILITIES,
  installLayerRoutes,
  openStylistLayer,
} from './stylist-layer-harness';

// #529 Client browser integration: the app-owned try-on summary and picker
// beside the byte-identical official ToolFallback. Service, Agent and cloud
// boundaries are mocked; no real model, Service or database is involved.

const THREAD_ID = '11111111-1111-4111-8111-111111111111';
const RUN_ID = '22222222-2222-4222-8222-222222222222';
const OUTFIT_1 = 'a1111111-1111-4111-8111-111111111111';
const OUTFIT_2 = 'b2222222-2222-4222-8222-222222222222';
const OUTFIT_3 = 'b3333333-3333-4333-8333-333333333333';
const ITEM_1 = 'c1111111-1111-4111-8111-111111111111';
const ITEM_2 = 'c2222222-2222-4222-8222-222222222222';
const ITEM_3 = 'c3333333-3333-4333-8333-333333333333';
const ITEM_4 = 'c4444444-4444-4444-8444-444444444444';
const ITEM_5 = 'c5555555-5555-4555-8555-555555555555';
const FUTURE = '2030-01-01T00:00:00.000Z';

const SELECTION_CAPABILITIES = {
  ...LAYER_CAPABILITIES,
  try_on_selection: { version: 1, min_client_version: 24 },
};

interface VtoGate {
  readonly id: string;
  readonly toolCallId: string;
  readonly message: string;
  readonly args: Record<string, unknown>;
  readonly expiresAt?: string;
  readonly toolName?: string;
}

interface VtoServer {
  gate: VtoGate;
  siblings: readonly VtoGate[];
}

function event(seq: number, body: Record<string, unknown>): Record<string, unknown> {
  return { ...body, metadata: { anywear: { seq } } };
}

function sse(events: readonly Record<string, unknown>[]): string {
  return events.map((payload) => `data: ${JSON.stringify(payload)}\n\n`).join('');
}

function outfitMessage(name: string, members: readonly string[]): string {
  const count = members.length;
  return `Try on saved Outfit "${name}" — ${count} ${count === 1 ? 'garment' : 'garments'}: ${members.join(', ')}. `
    + 'One daily AI credit is the estimated cost when you choose Allow. '
    + 'The virtual try-on starts only when you choose Allow. '
    + 'Nothing is generated or charged without your approval.';
}

function garmentsMessage(members: readonly string[]): string {
  const count = members.length;
  return `Try on ${count} selected ${count === 1 ? 'garment' : 'garments'}: ${members.join(', ')}. `
    + 'After you choose Allow, the existing Service reuses a matching saved Outfit if one exists; '
    + 'otherwise it creates and saves a new Outfit, then starts one try-on generation. '
    + 'One daily AI credit is the estimated cost when you choose Allow. '
    + 'The virtual try-on starts only when you choose Allow. '
    + 'Nothing is generated or charged without your approval.';
}

const WEEKEND = ['White Shirt', 'Blue Jeans'] as const;
const EVENING = ['White Shirt'] as const;

function gate(overrides: Partial<VtoGate> = {}): VtoGate {
  return {
    id: 'approval-vto-1',
    toolCallId: 'call-vto',
    message: outfitMessage('Weekend Casual', WEEKEND),
    args: { outfit_id: OUTFIT_1 },
    expiresAt: FUTURE,
    ...overrides,
  };
}

const OUTFITS_BODY = {
  outfits: [
    {
      id: OUTFIT_1,
      userId: 'test-user-id',
      name: 'Weekend Casual',
      createdAt: '2026-01-01T00:00:00.000Z',
      wearableItems: [
        { id: ITEM_1, name: 'White Shirt', category: 'Top', images: [{ imageId: 'image-1' }], archivedAt: null },
        { id: ITEM_2, name: 'Blue Jeans', category: 'Bottom', images: [{ imageId: 'image-2' }], archivedAt: null },
      ],
    },
    {
      id: OUTFIT_2,
      userId: 'test-user-id',
      name: 'Evening Look',
      createdAt: '2026-01-02T00:00:00.000Z',
      wearableItems: [
        { id: ITEM_1, name: 'White Shirt', category: 'Top', images: [{ imageId: 'image-1' }], archivedAt: null },
      ],
    },
    {
      id: OUTFIT_3,
      userId: 'test-user-id',
      name: 'Archived Look',
      createdAt: '2026-01-03T00:00:00.000Z',
      wearableItems: [
        {
          id: ITEM_2,
          name: 'Blue Jeans',
          category: 'Bottom',
          images: [{ imageId: 'image-2' }],
          archivedAt: '2026-02-01T00:00:00.000Z',
        },
      ],
    },
  ],
};

function garment(id: string, name: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    ownerId: 'test-user-id',
    name,
    images: [{ imageId: `image-${id}`, url: 'https://example.test/image' }],
    category: 'Top',
    taggingStatus: 'ready',
    taggingStateVersion: 1,
    taggingErrorCode: null,
    taggingErrorMessage: null,
    weatherTags: null,
    styleAttributes: null,
    isPublic: false,
    imageEmbedding: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    archivedAt: null,
    ...extra,
  };
}

const WARDROBE_ACTIVE = [
  garment(ITEM_1, 'White Shirt'),
  garment(ITEM_2, 'Blue Jeans'),
  garment(ITEM_3, 'Blazer'),
  garment(ITEM_4, 'Image-less coat', { images: [] }),
];

const WARDROBE_ARCHIVED = [
  garment(ITEM_5, 'Archived jacket', { archivedAt: '2026-02-01T00:00:00.000Z' }),
];

function signalGate(g: VtoGate): Record<string, unknown> {
  return {
    id: g.id,
    reason: 'tool_call',
    message: g.message,
    toolCallId: g.toolCallId,
    expiresAt: g.expiresAt ?? FUTURE,
    responseSchema: {
      type: 'object',
      properties: { approved: { type: 'boolean' }, reason: { type: 'string' } },
      required: ['approved'],
    },
  };
}

function journal(state: VtoServer): string {
  const all = [state.gate, ...state.siblings];
  return sse([
    event(1, { type: 'RUN_STARTED', threadId: THREAD_ID, runId: `${RUN_ID}#1` }),
    event(2, {
      type: 'MESSAGES_SNAPSHOT',
      messages: [
        { id: 'u-vto', role: 'user', content: 'Try on my Weekend Casual outfit.' },
        {
          id: 'a-vto',
          role: 'assistant',
          content: 'Let me check your selection.',
          toolCalls: all.map((g) => ({
            id: g.toolCallId,
            type: 'function',
            function: { name: g.toolName ?? 'start_vto', arguments: JSON.stringify(g.args) },
          })),
        },
      ],
    }),
    event(3, {
      type: 'RUN_FINISHED',
      threadId: THREAD_ID,
      runId: `${RUN_ID}#1`,
      outcome: { type: 'interrupt', interrupts: all.map(signalGate) },
    }),
  ]);
}

function summaryFor(
  g: VtoGate,
  kind: 'outfit' | 'garments',
  name: string | null,
  items: readonly { readonly id: string; readonly name: string }[],
) {
  return {
    kind,
    outfit_name: kind === 'outfit' ? name : null,
    outfit_display_name: kind === 'outfit' ? name : null,
    items: items.map((item) => ({
      id: item.id,
      name: item.name,
      display_name: item.name,
      category: 'Top',
      archived: false,
      has_image: true,
    })),
    item_count: items.length,
    reuse: kind === 'outfit' ? 'saved_outfit' : 'existing_or_new_outfit',
    credit_cost: 'one daily AI credit',
    message: g.message,
  };
}

function revisionBody(g: VtoGate, summary: unknown) {
  return {
    approval_id: g.id,
    tool_call_id: g.toolCallId,
    summary,
    credit_cost: 'one daily AI credit',
    expires_at: g.expiresAt ?? FUTURE,
    last_seq: 5,
  };
}

/**
 * The owner reads and the current-gate projection for one parked explicit
 * selection proposal. `current()` is re-evaluated per request so a test can
 * make the server state advance after a revision outcome.
 */
async function installVtoReads(page: Page, current: () => VtoServer): Promise<void> {
  await page.route('http://localhost:3000/chat/capabilities', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(SELECTION_CAPABILITIES),
  }));
  await page.route('http://localhost:3000/chat/approvals', (route) => {
    const now = current();
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        approvals: [now.gate, ...now.siblings].map((g) => ({
          id: g.id,
          run_id: RUN_ID,
          child_run_id: null,
          specialist: null,
          tool_name: g.toolName ?? 'start_vto',
          args_hash: 'hash',
          expires_at: g.expiresAt ?? FUTURE,
        })),
      }),
    });
  });
  await page.route(/http:\/\/localhost:3000\/chat\/runs\/[^/]+\/events/, (route) => {
    const now = current();
    if ((route.request().headers().accept ?? '').includes('text/event-stream')) {
      return route.fulfill({ contentType: 'text/event-stream', body: journal(now) });
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        replacement: { version: 1, kind: 'ordinary', target: null },
        run_id: RUN_ID,
        status: 'waiting_approval',
        terminal: false,
        last_seq: 3,
        events: [],
      }),
    });
  });
  await page.route(/http:\/\/localhost:3000\/chat\/threads\/[^/]+\/messages/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      thread_id: THREAD_ID,
      transcript_revision: '1',
      operations: { send: false, edit: false, retry: false },
      messages: [{
        run_id: RUN_ID,
        message: { id: `history:${RUN_ID}:0`, role: 'assistant', content: 'placeholder' },
      }],
      next_cursor: null,
    }),
  }));
  await page.route(new RegExp(`/chat/threads/${THREAD_ID}(\\?.*)?$`), (route) => route.fulfill({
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
        latest_run: { run_id: RUN_ID, status: 'waiting_approval', terminal: false },
      },
    }),
  }));
  await page.route('http://localhost:3000/outfits', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(OUTFITS_BODY),
  }));
  await page.route(/http:\/\/localhost:3000\/wardrobe(\?.*)?$/, (route) => {
    const url = new URL(route.request().url());
    const archived = url.searchParams.get('archive_status') === 'archived';
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(archived ? WARDROBE_ARCHIVED : WARDROBE_ACTIVE),
    });
  });
}

async function expectTouchTarget(locator: Locator): Promise<void> {
  // Settled geometry only: poll until the rendered box is at least 44x44
  // instead of sampling a transient animation frame.
  await expect.poll(async () => {
    const box = await locator.boundingBox();
    if (box === null) return 0;
    return Math.round(Math.min(box.width, box.height));
  }).toBeGreaterThanOrEqual(44);
}

async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  expect(await page.evaluate(
    () => document.documentElement.scrollWidth <= window.innerWidth,
  )).toBe(true);
  expect(await page.evaluate(
    () => document.body.scrollWidth <= window.innerWidth,
  )).toBe(true);
}

const VIEWPORTS = [
  { name: 'desktop 1024', viewport: { width: 1024, height: 800 }, touch: false },
  { name: 'phone 390', viewport: { width: 390, height: 844 }, touch: true },
  { name: 'narrow stress 320', viewport: { width: 320, height: 568 }, touch: true },
] as const;

for (const entry of VIEWPORTS) {
  test.describe(`#529 try-on selection — ${entry.name}`, () => {
    test.use({
      viewport: entry.viewport,
      ...(entry.touch ? { hasTouch: true, isMobile: true, deviceScaleFactor: 1 } : {}),
    });

    test('a 200 selection revision repaints the current gate, keeps focus/status, and never branches', async ({
      authenticatedPage: page,
    }) => {
      await installLayerRoutes(page, { threadId: THREAD_ID });
      let state: VtoServer = { gate: gate(), siblings: [] };
      await installVtoReads(page, () => state);
      const winner = gate({
        id: 'approval-vto-2',
        message: outfitMessage('Evening Look', EVENING),
      });
      const revisionBodies: Array<Record<string, unknown>> = [];
      await page.route(
        /http:\/\/localhost:3000\/chat\/runs\/[^/]+\/approvals\/[^/]+\/selection$/,
        (route) => {
          const body = route.request().postDataJSON() as Record<string, unknown>;
          revisionBodies.push(body);
          state = { ...state, gate: winner };
          return route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify(revisionBody(
              winner,
              summaryFor(winner, 'outfit', 'Evening Look', [{ id: ITEM_1, name: 'White Shirt' }]),
            )),
          });
        },
      );
      const chatPosts: unknown[] = [];
      await page.route('http://localhost:3000/chat', (route) => {
        if (route.request().method() !== 'POST') return route.fallback();
        chatPosts.push(route.request().postDataJSON());
        return route.fulfill({
          contentType: 'text/event-stream',
          body: sse([
            event(10, { type: 'RUN_STARTED', threadId: THREAD_ID, runId: `${RUN_ID}#2` }),
            event(11, { type: 'TEXT_MESSAGE_START', messageId: 'm-vto-done', role: 'assistant' }),
            event(12, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm-vto-done', delta: 'Try-on started.' }),
            event(13, { type: 'TEXT_MESSAGE_END', messageId: 'm-vto-done' }),
            event(14, {
              type: 'RUN_FINISHED', threadId: THREAD_ID, runId: `${RUN_ID}#2`, outcome: { type: 'success' },
            }),
          ]),
        });
      });

      await openStylistLayer(page);
      const summary = page.getByRole('group', { name: 'Try-on selection summary' });
      await expect(summary).toBeVisible();
      await expect(summary).toContainText('Weekend Casual');
      await expect(summary).toContainText('2 garments: White Shirt, Blue Jeans');
      await expect(summary).toContainText(/one daily AI credit/i);
      await expect(summary).toContainText('starts only when you choose Allow');
      await expect(summary).toContainText('Nothing is generated or charged without your approval.');
      await expect(summary.getByRole('button', { name: 'Change selection', exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Allow', exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Deny', exact: true })).toBeVisible();
      await expectNoHorizontalOverflow(page);
      const messageIdsBefore = await page.locator('[data-message-id]').evaluateAll(
        (nodes) => nodes.map((node) => node.getAttribute('data-message-id')),
      );
      const userRootsBefore = await page.locator('[data-slot="aui_user-message-root"]').count();
      const assistantRootsBefore = await page.locator(
        '[data-slot="aui_assistant-message-root"][data-role="assistant"]',
      ).count();
      expect(await page.locator('.aui-branch-picker-root').count()).toBe(0);

      if (entry.touch) {
        await expectTouchTarget(page.getByRole('button', { name: 'Change selection', exact: true }));
        await expectTouchTarget(page.getByRole('button', { name: 'Allow', exact: true }));
        await expectTouchTarget(page.getByRole('button', { name: 'Deny', exact: true }));
      }

      // Keyboard reveals the inline picker inside the pending reply and lands
      // focus inside it. No modal Dialog, backdrop or portal is involved.
      const change = page.getByRole('button', { name: 'Change selection', exact: true });
      await change.focus();
      await page.keyboard.press('Enter');
      const dialog = page.getByRole('group', { name: 'Change try-on selection' });
      await expect(dialog).toBeVisible();
      expect(await dialog.evaluate((node) => node.contains(document.activeElement))).toBe(true);
      expect(await page.getByRole('dialog').count()).toBe(0);
      expect(await page.locator('[data-slot="dialog-overlay"]').count()).toBe(0);
      expect(await page.locator(
        '[data-slot="stylist-vto-gate"] [data-slot="stylist-vto-selection-picker"]',
      ).count()).toBe(1);
      expect(await dialog.evaluate(
        (node) => node.scrollWidth <= node.clientWidth,
      )).toBe(true);
      await expectNoHorizontalOverflow(page);

      const evening = dialog.getByRole('radio', { name: 'Evening Look, 1 garment' });
      const archived = dialog.getByRole('radio', {
        name: 'Archived Look, 1 garment, unavailable: This outfit includes an archived piece.',
      });
      await expect(archived).toHaveAttribute('aria-disabled', 'true');
      await expect(dialog.getByText('This outfit includes an archived piece.')).toBeVisible();
      if (entry.touch) {
        await expectTouchTarget(evening);
        await expectTouchTarget(archived);
        await expectTouchTarget(dialog.getByRole('button', { name: 'Update selection', exact: true }));
        await expectTouchTarget(dialog.getByRole('button', { name: 'Cancel', exact: true }));
      }
      if (entry.touch) {
        // Real touch activation at the phone widths (after geometry settles).
        await evening.tap();
      } else {
        await evening.focus();
        await page.keyboard.press('Space');
      }
      await expect(evening).toHaveAttribute('aria-checked', 'true');
      const submit = dialog.getByRole('button', { name: 'Update selection', exact: true });
      await submit.focus();
      await page.keyboard.press('Enter');

      await expect.poll(() => revisionBodies.length).toBe(1);
      expect(revisionBodies[0]).toEqual({ mode: 'outfit', outfit_id: OUTFIT_2 });
      expect(Object.keys(revisionBodies[0]!).sort()).toEqual(['mode', 'outfit_id']);
      await expect(dialog).toHaveCount(0);
      await expect(summary).toContainText(winner.message);
      await expect(summary).toContainText('Evening Look');
      await expect(summary).toBeFocused();
      await expect(page.getByText(gate().message, { exact: true })).toHaveCount(0);
      await expect(page.locator('[data-slot="stylist-vto-selection-status"]'))
        .toHaveText('Selection updated. Review the new try-on summary, then choose Allow or Deny.');
      await expect(summary).toContainText('starts only when you choose Allow');
      await expect(page.getByRole('button', { name: 'Allow', exact: true })).toBeEnabled();
      await expect(page.getByRole('button', { name: 'Deny', exact: true })).toBeEnabled();

      // #528: one canonical linear transcript/current run; no user/assistant
      // message was added and no branch/branch picker exists.
      await expect.poll(async () => page.locator('[data-message-id]').evaluateAll(
        (nodes) => nodes.map((node) => node.getAttribute('data-message-id')),
      )).toEqual(messageIdsBefore);
      await expect(page.locator('[data-slot="aui_user-message-root"]')).toHaveCount(userRootsBefore);
      await expect(page.locator('[data-slot="aui_assistant-message-root"][data-role="assistant"]'))
        .toHaveCount(assistantRootsBefore);
      await expect(page.locator('.aui-branch-picker-root')).toHaveCount(0);
      await expect(page.locator('[data-slot="aui_branch-picker-root"]')).toHaveCount(0);
      expect(chatPosts).toHaveLength(0);
      await expectNoHorizontalOverflow(page);
      // No base-photo, Style Prompt or room/session control exists.
      await expect(page.getByText(/Style Prompt/i)).toHaveCount(0);
      await expect(page.getByRole('button', { name: /base photo|style prompt|room/i })).toHaveCount(0);

      // The unchanged official Allow seam still answers the new public approval
      // id after the revision repaint; no selection is smuggled through it.
      await page.getByRole('button', { name: 'Allow', exact: true }).click();
      await expect.poll(() => chatPosts.length).toBe(1);
      expect((chatPosts[0] as { resume?: unknown }).resume).toEqual([
        { interruptId: 'approval-vto-2', status: 'resolved', payload: { approved: true } },
      ]);
    });
  });
}

test.describe('#529 try-on selection — revisions and shared-run state', () => {
  test('a 409 conflict re-reads and shows the server winner, never the refused selector', async ({
    authenticatedPage: page,
  }) => {
    await installLayerRoutes(page, { threadId: THREAD_ID });
    const winner = gate({
      id: 'approval-vto-winner',
      message: outfitMessage('Evening Look', EVENING),
    });
    let state: VtoServer = { gate: gate(), siblings: [] };
    await installVtoReads(page, () => state);
    await page.route(
      /http:\/\/localhost:3000\/chat\/runs\/[^/]+\/approvals\/[^/]+\/selection$/,
      (route) => {
        state = { ...state, gate: winner };
        return route.fulfill({
          status: 409,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'selection_conflict', reason: 'approval_superseded' }),
        });
      },
    );
    await openStylistLayer(page);
    const summary = page.getByRole('group', { name: 'Try-on selection summary' });
    await expect(summary).toContainText('Weekend Casual');
    await page.getByRole('button', { name: 'Change selection', exact: true }).click();
    const dialog = page.getByRole('group', { name: 'Change try-on selection' });
    await dialog.getByRole('radio', { name: 'Evening Look, 1 garment' }).click();
    await dialog.getByRole('button', { name: 'Update selection', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(summary).toContainText(winner.message);
    await expect(summary).toBeFocused();
    await expect(page.getByText(gate().message, { exact: true })).toHaveCount(0);
    await expect(page.locator('[data-slot="stylist-vto-selection-status"]'))
      .toHaveText('This try-on proposal changed. The latest proposal is shown.');
    await expect(page.getByRole('button', { name: 'Allow', exact: true })).toBeEnabled();
  });

  test('a lost revision response re-reads and shows only the server state', async ({
    authenticatedPage: page,
  }) => {
    await installLayerRoutes(page, { threadId: THREAD_ID });
    const winner = gate({
      id: 'approval-vto-3',
      message: garmentsMessage(['Blue Jeans', 'White Shirt']),
      args: { wearable_item_ids: [ITEM_2, ITEM_1] },
    });
    let state: VtoServer = { gate: gate(), siblings: [] };
    await installVtoReads(page, () => state);
    await page.route(
      /http:\/\/localhost:3000\/chat\/runs\/[^/]+\/approvals\/[^/]+\/selection$/,
      (route) => {
        state = { ...state, gate: winner };
        return route.abort('failed');
      },
    );
    await openStylistLayer(page);
    const summary = page.getByRole('group', { name: 'Try-on selection summary' });
    await expect(summary).toContainText('Weekend Casual');
    await page.getByRole('button', { name: 'Change selection', exact: true }).click();
    const dialog = page.getByRole('group', { name: 'Change try-on selection' });
    await dialog.getByRole('tab', { name: 'Garments' }).click();
    await dialog.getByRole('checkbox', { name: 'White Shirt' }).click();
    await dialog.getByRole('button', { name: 'Update selection', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(summary).toContainText(winner.message);
    await expect(summary).toBeFocused();
    await expect(page.getByText(gate().message, { exact: true })).toHaveCount(0);
    await expect(page.locator('[data-slot="stylist-vto-selection-status"]'))
      .toHaveText('We couldn’t confirm the change. The latest try-on proposal is shown.');
    await expect(page.getByText('Approved by user')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Change selection', exact: true })).toBeEnabled();
  });

  test('cold reload shows only the current gate; a same-run sibling gate stays untouched', async ({
    authenticatedPage: page,
  }) => {
    await installLayerRoutes(page, { threadId: THREAD_ID });
    const current = gate({
      id: 'approval-vto-current',
      message: outfitMessage('Evening Look', EVENING),
    });
    const sibling: VtoGate = {
      id: 'approval-vto-sibling',
      toolCallId: 'call-vto-sibling',
      toolName: 'add_wardrobe_item',
      args: { imageId: 'image-1' },
      message: 'approval required for add_wardrobe_item',
    };
    await installVtoReads(page, () => ({ gate: current, siblings: [sibling] }));
    await openStylistLayer(page);

    const summary = page.getByRole('group', { name: 'Try-on selection summary' });
    await expect(summary).toHaveCount(1);
    await expect(summary).toContainText(current.message);
    await expect(page.getByText(gate().message, { exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Allow', exact: true })).toHaveCount(2);
    await expect(page.getByRole('button', { name: 'Deny', exact: true })).toHaveCount(2);
    await expect(page.getByRole('button', { name: 'Change selection', exact: true })).toHaveCount(1);
    await expect(page.getByText(sibling.message)).toBeVisible();
    await expect(page.locator('.aui-branch-picker-root')).toHaveCount(0);
  });

  const closedCapabilities: Array<[string, unknown]> = [
    ['missing', LAYER_CAPABILITIES],
    ['wrong-version', { ...LAYER_CAPABILITIES, try_on_selection: { version: 2, min_client_version: 24 } }],
    ['below-minimum', { ...LAYER_CAPABILITIES, try_on_selection: { version: 1, min_client_version: 25 } }],
    ['malformed', { ...LAYER_CAPABILITIES, try_on_selection: { version: 1, min_client_version: '24' } }],
  ];
  for (const [label, capability] of closedCapabilities) {
    test(`fails closed for a ${label} capability while official Allow/Deny stays`, async ({
      authenticatedPage: page,
    }) => {
      await installLayerRoutes(page, { threadId: THREAD_ID });
      await installVtoReads(page, () => ({ gate: gate(), siblings: [] }));
      await page.route('http://localhost:3000/chat/capabilities', (route) => route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(capability),
      }));
      await openStylistLayer(page);
      await expect(page.getByRole('button', { name: 'Allow', exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Deny', exact: true })).toBeVisible();
      await expect(page.getByRole('group', { name: 'Try-on selection summary' })).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Change selection', exact: true })).toHaveCount(0);
    });
  }

  test('a legacy {} gate gets no summary or picker; official Allow/Deny remain', async ({
    authenticatedPage: page,
  }) => {
    await installLayerRoutes(page, { threadId: THREAD_ID });
    await installVtoReads(page, () => ({
      gate: gate({
        id: 'approval-legacy',
        message: 'approval required for start_vto',
        args: {},
      }),
      siblings: [],
    }));
    await openStylistLayer(page);
    await expect(page.getByRole('button', { name: 'Allow', exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Deny', exact: true })).toBeVisible();
    await expect(page.getByRole('group', { name: 'Try-on selection summary' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Change selection', exact: true })).toHaveCount(0);
  });

  test('an expired gate gets no summary, picker or official live action', async ({
    authenticatedPage: page,
  }) => {
    await installLayerRoutes(page, { threadId: THREAD_ID });
    await installVtoReads(page, () => ({
      gate: gate({ expiresAt: '2000-01-01T00:00:00.000Z' }),
      siblings: [],
    }));
    await openStylistLayer(page);
    await expect(page.getByRole('group', { name: 'Try-on selection summary' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Change selection', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Allow', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Deny', exact: true })).toHaveCount(0);
  });

  test('a gate that expires while mounted loses official Allow/Deny and Change selection after a projection re-read', async ({
    authenticatedPage: page,
  }) => {
    await installLayerRoutes(page, { threadId: THREAD_ID });
    const eventReads: string[] = [];
    page.on('request', (request) => {
      if (request.url().includes('/chat/runs/') && request.url().includes('/events')) {
        eventReads.push(request.url());
      }
    });
    const expiring = gate({ expiresAt: new Date(Date.now() + 6000).toISOString() });
    await installVtoReads(page, () => ({ gate: expiring, siblings: [] }));
    await openStylistLayer(page);

    const summary = page.getByRole('group', { name: 'Try-on selection summary' });
    const allow = page.getByRole('button', { name: 'Allow', exact: true });
    const deny = page.getByRole('button', { name: 'Deny', exact: true });
    await expect(summary).toBeVisible();
    await expect(allow).toBeEnabled();
    await expect(deny).toBeEnabled();
    await expect(page.getByRole('button', { name: 'Change selection', exact: true })).toBeVisible();
    const readsBefore = eventReads.length;

    // The timer re-reads the authoritative journal at expiry; local history
    // filters the expired interrupt, so the official controls leave too.
    await expect(allow).toHaveCount(0, { timeout: 12000 });
    await expect(deny).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Change selection', exact: true })).toHaveCount(0);
    await expect(summary).toHaveCount(0);
    expect(eventReads.length).toBeGreaterThan(readsBefore);
    await expect(page.getByText('Let me check your selection.', { exact: true })).toBeVisible();
  });

  test('the picker supports keyboard tabs, checkboxes, order/remove and Escape restore at 1024', async ({
    authenticatedPage: page,
  }) => {
    await page.setViewportSize({ width: 1024, height: 800 });
    await installLayerRoutes(page, { threadId: THREAD_ID });
    await installVtoReads(page, () => ({ gate: gate(), siblings: [] }));
    await page.route(
      /http:\/\/localhost:3000\/chat\/runs\/[^/]+\/approvals\/[^/]+\/selection$/,
      (route) => route.fulfill({
        status: 400,
        contentType: 'application/json',
        body: JSON.stringify({
          error: 'selection_invalid',
          reason: 'garment_archived',
          message: 'Garment "Blue Jeans" is archived and cannot be tried on.',
        }),
      }),
    );
    await openStylistLayer(page);
    const change = page.getByRole('button', { name: 'Change selection', exact: true });
    await change.click();
    const dialog = page.getByRole('group', { name: 'Change try-on selection' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('tab', { name: 'Saved Outfits' }))
      .toHaveAttribute('aria-selected', 'true');

    const garmentsTab = dialog.getByRole('tab', { name: 'Garments' });
    await garmentsTab.focus();
    await page.keyboard.press('Enter');
    await expect(garmentsTab).toHaveAttribute('aria-selected', 'true');

    const shirt = dialog.getByRole('checkbox', { name: 'White Shirt' });
    const jeans = dialog.getByRole('checkbox', { name: 'Blue Jeans' });
    await shirt.focus();
    await page.keyboard.press('Space');
    await expect(shirt).toHaveAttribute('aria-checked', 'true');
    await jeans.focus();
    await page.keyboard.press('Space');
    await expect(jeans).toHaveAttribute('aria-checked', 'true');
    await expect(dialog.getByText('Selected order · 2 of 5')).toBeVisible();
    await expect(dialog.getByRole('list', { name: 'Selected garment order' }))
      .toContainText('1. White Shirt2. Blue Jeans');

    const moveUp = dialog.getByRole('button', { name: 'Move Blue Jeans up' });
    await moveUp.focus();
    await page.keyboard.press('Enter');
    await expect(dialog.getByRole('list', { name: 'Selected garment order' }))
      .toContainText('1. Blue Jeans2. White Shirt');

    // Invalid choices stay visible and disabled with their reason.
    await expect(dialog.getByRole('checkbox', { name: 'Image-less coat, unavailable: This piece has no image yet.' }))
      .toHaveAttribute('aria-disabled', 'true');
    await expect(dialog.getByRole('checkbox', { name: 'Archived jacket, unavailable: This piece is in the Storage Box.' }))
      .toHaveAttribute('aria-disabled', 'true');
    await expect(dialog.getByText('This piece has no image yet.')).toBeVisible();
    await expect(dialog.getByText('This piece is in the Storage Box.')).toBeVisible();

    // Submit sends only the typed, ordered selector; a 400 stays in the
    // dialog's official alert and clears when the selection is edited.
    await dialog.getByRole('button', { name: 'Update selection', exact: true }).click();
    const alert = dialog.getByRole('alert');
    await expect(alert).toHaveText('Garment "Blue Jeans" is archived and cannot be tried on.');
    await expect(dialog).toBeVisible();
    await expect(alert).toBeFocused();

    await jeans.focus();
    await page.keyboard.press('Space');
    await expect(alert).toHaveCount(0);

    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(change).toBeFocused();
    await expect(change).toHaveAttribute('aria-expanded', 'false');
    const layer = page.getByRole('region', { name: 'Stylist' });
    await expect(layer).toBeVisible();
    await expect(page.getByRole('button', { name: 'Allow', exact: true })).toBeEnabled();
    await expect(page.getByRole('group', { name: 'Try-on selection summary' }))
      .toContainText('Weekend Casual');

    // The collapse consumed only the first Escape; with the picker closed,
    // the layer's own dismissal step owns the next Escape.
    await page.keyboard.press('Escape');
    await expect(layer).toBeHidden();
  });
});
