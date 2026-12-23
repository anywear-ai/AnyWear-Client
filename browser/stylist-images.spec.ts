import { expect, test } from './fixtures';
import { installLayerRoutes, openStylistLayer, waitForCanonicalSettle } from './stylist-layer-harness';

// Client-owned browser coverage for #500: real Chromium decode/dimension checks,
// the official composer attachment flow, the official ToolFallback approval gate
// and the app-owned anywear.image data renderer. Service, S3, the CDN and the
// Agent stay mocked; no running backend or database is required.

const PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAGQAAABkCAIAAAD/gAIDAAAA6klEQVR4nO3SMREAIRAEQXiZKEEYAt/CTd4dbzS1+92zmPmGO8RqPCsQKxArECsQKxArECsQKxArECsQKxArECsQKxArECsQKxArECsQKxArECsQKxArECsQKxArECsQKxArECsQKxArECsQKxArECsQKxArECsQKxArECsQKxArECsQKxArECsQKxArECsQKxArECsQKxArECsQKxArECsQKxArECsQKxArECsQKxArECsQKxArECsQKxArECsQKxArECsQKxArECsQKxArECsQKxArECsQKxArECsQKxArECsQKxArEGvN/Y1ZAk4L8Kb1AAAAAElFTkSuQmCC';
const PNG = Buffer.from(PNG_BASE64, 'base64');

const RUN_BASE = '22222222-2222-4222-8222-222222222222';
const CHAT_IMAGE = '33333333-3333-4333-8333-333333333333';
const WARDROBE_IMAGE = '66666666-6666-4666-8666-666666666666';
const CHAT_DISPLAY = 'https://cdn.anywear.test/chat-display.png';
const WARDROBE_DISPLAY = 'https://cdn.anywear.test/wardrobe-display.png';

function event(seq: number, body: Record<string, unknown>): Record<string, unknown> {
  return { ...body, metadata: { anywear: { seq } } };
}

function sse(events: readonly Record<string, unknown>[]): string {
  return events.map((payload) => `data: ${JSON.stringify(payload)}\n\n`).join('');
}

async function mockImages(page: import('@playwright/test').Page, state = { unavailable: false }) {
  const urlRequests: string[][] = [];
  await page.route('http://localhost:3000/images/upload-url', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      reservationId: '44444444-4444-4444-8444-444444444444',
      expiresAt: '2030-01-01T00:00:00.000Z',
      upload: {
        url: 'https://bucket.anywear.test/s3',
        fields: { key: 'chat-attachments/u/res.png', policy: 'signed' },
      },
    }),
  }));
  await page.route('https://bucket.anywear.test/s3', (route) => route.fulfill({ status: 204 }));
  await page.route('http://localhost:3000/images/upload', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ imageId: CHAT_IMAGE, contentType: 'image/png', byteSize: PNG.length }),
  }));
  await page.route('http://localhost:3000/images/urls', (route) => {
    const body = route.request().postDataJSON() as { imageIds: string[] };
    urlRequests.push(body.imageIds);
    const items = body.imageIds.map((imageId) => {
      if (state.unavailable) return { imageId, status: 'unavailable' };
      if (imageId === CHAT_IMAGE) {
        return { imageId, status: 'ok', urls: { original: CHAT_DISPLAY, display: CHAT_DISPLAY } };
      }
      if (imageId === WARDROBE_IMAGE) {
        return { imageId, status: 'ok', urls: { original: WARDROBE_DISPLAY, display: WARDROBE_DISPLAY } };
      }
      return { imageId, status: 'unavailable' };
    });
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ items }) });
  });
  await page.route('https://cdn.anywear.test/**', (route) => route.fulfill({
    status: 200,
    contentType: 'image/png',
    body: PNG,
  }));
  return { urlRequests };
}

async function expectImageLoaded(locator: import('@playwright/test').Locator, src: string) {
  await expect(locator).toHaveAttribute('src', src);
  await expect.poll(async () => locator.evaluate((element) => {
    const image = element as HTMLImageElement;
    return image.complete && image.naturalWidth > 0;
  })).toBe(true);
}

test('attaches and sends a real PNG, loads the user bubble and Agent image, then reloads both runs with signed URLs', async ({
  authenticatedPage: page,
}) => {
  await installLayerRoutes(page, { threadId: '11111111-1111-4111-8111-111111111111' });
  const { urlRequests } = await mockImages(page);
  const chatBodies: Array<Record<string, unknown>> = [];
  let liveUserMessage: Record<string, unknown> | undefined;

  const journalEvents = (userMessage: Record<string, unknown>) => {
    const normalizedUser = {
      ...userMessage,
      content: ((userMessage.content as Array<Record<string, unknown>>) ?? []).map((part) => (
        part.type === 'image'
          ? { ...part, source: { ...(part.source as Record<string, unknown>), value: `anywear-image:${CHAT_IMAGE}` } }
          : part
      )),
    };
    return [
      event(1, { type: 'RUN_STARTED', threadId: 'thread', runId: `${RUN_BASE}#1` }),
      event(2, { type: 'CUSTOM', name: 'anywear.user_message', value: { message: normalizedUser } }),
      event(3, { type: 'TEXT_MESSAGE_START', messageId: 'm1', role: 'assistant' }),
      event(4, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: 'Here is your coat.' }),
      event(5, { type: 'TEXT_MESSAGE_END', messageId: 'm1' }),
      event(6, {
        type: 'ACTIVITY_SNAPSHOT', messageId: 'm1:image', activityType: 'anywear.image', replace: true,
        content: { version: 1, images: [{ imageId: WARDROBE_IMAGE, itemId: 'item-w', name: 'Wool Coat' }] },
      }),
      event(7, { type: 'RUN_FINISHED', threadId: 'thread', runId: `${RUN_BASE}#1`, outcome: { type: 'success' } }),
    ];
  };

  await page.route('http://localhost:3000/chat', (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    const body = route.request().postDataJSON() as Record<string, unknown>;
    chatBodies.push(body);
    const messages = body.messages as Array<Record<string, unknown>>;
    liveUserMessage = [...messages].reverse().find((message) => message.role === 'user');
    const events = [
      event(1, { type: 'RUN_STARTED', threadId: body.threadId, runId: `${RUN_BASE}#1` }),
      event(2, { type: 'TEXT_MESSAGE_START', messageId: 'm1', role: 'assistant' }),
      event(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: 'Here is your coat.' }),
      event(4, { type: 'TEXT_MESSAGE_END', messageId: 'm1' }),
      event(5, {
        type: 'ACTIVITY_SNAPSHOT', messageId: 'm1:image', activityType: 'anywear.image', replace: true,
        content: { version: 1, images: [{ imageId: WARDROBE_IMAGE, itemId: 'item-w', name: 'Wool Coat' }] },
      }),
      event(6, { type: 'RUN_FINISHED', threadId: body.threadId, runId: `${RUN_BASE}#1`, outcome: { type: 'success' } }),
    ];
    return route.fulfill({ contentType: 'text/event-stream', body: sse(events) });
  });

  await openStylistLayer(page);
  const addAttachment = page.getByRole('button', { name: 'Add Attachment', exact: true });
  await expect(addAttachment).toBeEnabled();
  const chooserPromise = page.waitForEvent('filechooser');
  await addAttachment.click();
  const chooser = await chooserPromise;
  await chooser.setFiles({ name: 'coat.png', mimeType: 'image/png', buffer: PNG });

  await expect(page.getByRole('button', { name: /Preview coat\.png/ })).toBeVisible();
  const input = page.getByRole('textbox', { name: 'Message input', exact: true });
  await input.fill('Add this coat to my wardrobe.');
  await page.getByRole('button', { name: 'Send message', exact: true }).click();

  await expect(page.getByText('Here is your coat.', { exact: true })).toBeVisible();
  expect(chatBodies).toHaveLength(1);
  const sentUser = [...(chatBodies[0].messages as Array<Record<string, unknown>>)].reverse()
    .find((message) => message.role === 'user')!;
  const content = sentUser.content as Array<Record<string, unknown>>;
  const imagePart = content.find((part) => part.type === 'image')!;
  expect((imagePart.source as { value: string }).value).toBe(CHAT_DISPLAY);
  expect((imagePart.metadata as { anywear: { imageId: string } }).anywear.imageId).toBe(CHAT_IMAGE);
  expect(JSON.stringify(chatBodies[0])).not.toMatch(/base64|data:image/);

  const userImage = page.locator('[data-slot="aui_user-message-root"] img').first();
  await expectImageLoaded(userImage, CHAT_DISPLAY);
  const assistantImage = page.locator('[data-slot="aui_assistant-message-root"] [data-slot="anywear-image-item"] img').first();
  await expectImageLoaded(assistantImage, WARDROBE_DISPLAY);
  await expect(page.getByText('Wool Coat', { exact: true })).toBeVisible();
  expect(urlRequests.flat()).toContain(WARDROBE_IMAGE);
  expect(await page.evaluate(() => localStorage.getItem('anywear-chat') ?? '')).not.toContain('https://');
  await waitForCanonicalSettle(page);

  // Reload: the history read returns a prior run, the current durable run comes from its journal.
  await page.route(/http:\/\/localhost:3000\/chat\/threads\/[^/]+\/messages/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      thread_id: 'thread',
      transcript_revision: '2',
      operations: { send: true, edit: true, retry: true },
      messages: [
        { run_id: 'run-prior', message: { id: 'history:prior:0', role: 'assistant', content: 'Earlier reply.' } },
        { run_id: 'run-prior', message: { id: 'history:prior:0:image', role: 'activity', activityType: 'anywear.image', content: { version: 1, images: [{ imageId: WARDROBE_IMAGE, name: 'Silk Scarf' }] } } },
        // #528 Option B: the canonical user occurrence is the history page's
        // row for the current run; its reply/activity come from the journal.
        {
          run_id: RUN_BASE,
          message: {
            ...liveUserMessage!,
            id: `user:${RUN_BASE}:0`,
            content: ((liveUserMessage!.content as Array<Record<string, unknown>>) ?? []).map((part) => (
              part.type === 'image'
                ? { ...part, source: { ...(part.source as Record<string, unknown>), value: `anywear-image:${CHAT_IMAGE}` } }
                : part
            )),
          },
          occurrence_id: `user:${RUN_BASE}:0`,
        },
        { run_id: RUN_BASE, message: { id: `history:${RUN_BASE}:0`, role: 'assistant', content: 'SHOULD NOT APPEAR' } },
      ],
      next_cursor: null,
    }),
  }));
  await page.route(/http:\/\/localhost:3000\/chat\/runs\/[^/]+\/events/, (route) => {
    const accept = route.request().headers().accept ?? '';
    if (accept.includes('text/event-stream')) {
      return route.fulfill({ contentType: 'text/event-stream', body: sse(journalEvents(liveUserMessage!)) });
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ run_id: RUN_BASE, status: 'succeeded', terminal: true, last_seq: 7, events: [] }),
    });
  });
  await page.route('http://localhost:3000/chat/approvals', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ approvals: [] }),
  }));
  // The layer reads the server latest_run before mounting the restored runtime.
  await page.route(/\/chat\/threads\/11111111-1111-4111-8111-111111111111$/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      thread: {
        thread_id: '11111111-1111-4111-8111-111111111111',
        title: 'Layer conversation',
        title_source: 'auto',
        title_version: 1,
        created_at: new Date().toISOString(),
        last_activity_at: new Date().toISOString(),
        latest_run: { run_id: RUN_BASE, status: 'succeeded', terminal: true },
      },
    }),
  }));

  await page.reload();
  await page.getByRole('button', { name: 'Ask Stylist', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Stylist' })).toBeVisible();

  await expect(page.getByText('Earlier reply.', { exact: true })).toBeVisible();
  await expect(page.getByText('Silk Scarf', { exact: true })).toBeVisible();
  await expect(page.getByText('Here is your coat.', { exact: true })).toBeVisible();
  await expect(page.getByText('SHOULD NOT APPEAR')).toHaveCount(0);
  await expectImageLoaded(page.locator('[data-slot="aui_user-message-root"] img').first(), CHAT_DISPLAY);
  await expect(page.getByText('Wool Coat', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain('https://');
});

test('renders the official ToolFallback Allow gate for add_wardrobe_item and loads the new wardrobe image after Allow', async ({
  authenticatedPage: page,
}) => {
  await installLayerRoutes(page, { threadId: '11111111-1111-4111-8111-111111111111' });
  await mockImages(page);
  const chatBodies: Array<Record<string, unknown>> = [];
  let posts = 0;
  await page.route('http://localhost:3000/chat', (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    const body = route.request().postDataJSON() as Record<string, unknown>;
    chatBodies.push(body);
    posts += 1;
    const threadId = body.threadId as string;
    if (posts === 1) {
      return route.fulfill({
        contentType: 'text/event-stream',
        body: sse([
          event(1, { type: 'RUN_STARTED', threadId, runId: `${RUN_BASE}#1` }),
          event(2, { type: 'TEXT_MESSAGE_START', messageId: 'a1', role: 'assistant' }),
          event(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'a1', delta: 'I can add that coat.' }),
          event(4, { type: 'TEXT_MESSAGE_END', messageId: 'a1' }),
          event(5, { type: 'TOOL_CALL_START', toolCallId: 'call-add', toolCallName: 'add_wardrobe_item' }),
          event(6, { type: 'TOOL_CALL_ARGS', toolCallId: 'call-add', delta: JSON.stringify({ imageId: CHAT_IMAGE }) }),
          event(7, { type: 'TOOL_CALL_END', toolCallId: 'call-add' }),
          event(8, {
            type: 'RUN_FINISHED', threadId, runId: `${RUN_BASE}#1`,
            outcome: {
              type: 'interrupt',
              interrupts: [{
                id: 'approval-add', reason: 'tool_call', message: 'approval required for add_wardrobe_item',
                toolCallId: 'call-add', expiresAt: '2030-01-01T00:00:00.000Z',
                responseSchema: { type: 'object', properties: { approved: { type: 'boolean' } }, required: ['approved'] },
              }],
            },
          }),
        ]),
      });
    }
    return route.fulfill({
      contentType: 'text/event-stream',
      body: sse([
        event(20, { type: 'RUN_STARTED', threadId, runId: `${RUN_BASE}#2` }),
        event(21, { type: 'TEXT_MESSAGE_START', messageId: 'a2', role: 'assistant' }),
        event(22, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'a2', delta: 'Added to your wardrobe.' }),
        event(23, { type: 'TEXT_MESSAGE_END', messageId: 'a2' }),
        event(24, {
          type: 'ACTIVITY_SNAPSHOT', messageId: 'a2:image', activityType: 'anywear.image', replace: true,
          content: { version: 1, images: [{ imageId: WARDROBE_IMAGE, itemId: 'item-new', name: 'New Wool Coat' }] },
        }),
        event(25, { type: 'RUN_FINISHED', threadId, runId: `${RUN_BASE}#2`, outcome: { type: 'success' } }),
      ]),
    });
  });
  await page.route(/http:\/\/localhost:3000\/chat\/threads\/[^/]+\/messages/, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      thread_id: 'thread',
      messages: posts >= 2
        ? [{
            run_id: RUN_BASE,
            message: { id: `history:${RUN_BASE}:2`, role: 'assistant', content: 'Added to your wardrobe.' },
          }]
        : [],
      next_cursor: null,
    }),
  }));

  await openStylistLayer(page);
  const input = page.getByRole('textbox', { name: 'Message input', exact: true });
  await input.fill('Add the coat from the picture to my wardrobe.');
  await page.getByRole('button', { name: 'Send message', exact: true }).click();

  await expect(page.getByRole('button', { name: 'Allow', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Deny', exact: true })).toBeVisible();
  await expect(page.getByText('approval required for add_wardrobe_item')).toBeVisible();
  await page.getByRole('button', { name: 'Allow', exact: true }).click();

  await expect(page.getByText('Added to your wardrobe.', { exact: true })).toBeVisible();
  await expect(page.getByText('New Wool Coat', { exact: true })).toBeVisible();
  await expectImageLoaded(
    page.locator('[data-slot="aui_assistant-message-root"] [data-slot="anywear-image-item"] img').first(),
    WARDROBE_DISPLAY,
  );
  expect(chatBodies).toHaveLength(2);
  expect(chatBodies[1].resume).toEqual([
    { interruptId: 'approval-add', status: 'resolved', payload: { approved: true } },
  ]);
});

test('shows the explicit Image unavailable placeholder with Retry when signing fails, and re-signs after Retry', async ({
  authenticatedPage: page,
}) => {
  const state = { unavailable: true };
  await installLayerRoutes(page, { threadId: '11111111-1111-4111-8111-111111111111' });
  const { urlRequests } = await mockImages(page, state);
  await page.route('http://localhost:3000/chat', (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    const body = route.request().postDataJSON() as Record<string, unknown>;
    return route.fulfill({
      contentType: 'text/event-stream',
      body: sse([
        event(1, { type: 'RUN_STARTED', threadId: body.threadId, runId: `${RUN_BASE}#1` }),
        event(2, { type: 'TEXT_MESSAGE_START', messageId: 'a1', role: 'assistant' }),
        event(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'a1', delta: 'Here is that item.' }),
        event(4, { type: 'TEXT_MESSAGE_END', messageId: 'a1' }),
        event(5, {
          type: 'ACTIVITY_SNAPSHOT', messageId: 'a1:image', activityType: 'anywear.image', replace: true,
          content: { version: 1, images: [{ imageId: WARDROBE_IMAGE, itemId: 'item-w', name: 'Deleted Coat' }] },
        }),
        event(6, { type: 'RUN_FINISHED', threadId: body.threadId, runId: `${RUN_BASE}#1`, outcome: { type: 'success' } }),
      ]),
    });
  });

  await openStylistLayer(page);
  const input = page.getByRole('textbox', { name: 'Message input', exact: true });
  await input.fill('Show me my coat.');
  await page.getByRole('button', { name: 'Send message', exact: true }).click();

  await expect(page.getByText('Image unavailable', { exact: true })).toBeVisible();
  await expect(page.getByText('Deleted Coat', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Retry', exact: true })).toBeVisible();
  // The canonical settle re-hydrates the committed reply; wait for it before
  // flipping signing so both the placeholder and the retry target the settled
  // repository rather than the live paint.
  await waitForCanonicalSettle(page);

  state.unavailable = false;
  await page.getByRole('button', { name: 'Retry', exact: true }).click();

  await expectImageLoaded(
    page.locator('[data-slot="aui_assistant-message-root"] [data-slot="anywear-image-item"] img').first(),
    WARDROBE_DISPLAY,
  );
  await expect(page.getByText('Image unavailable', { exact: true })).toHaveCount(0);
  expect(urlRequests.filter((ids) => ids.includes(WARDROBE_IMAGE)).length).toBeGreaterThanOrEqual(2);
});

test.describe('phone coarse-pointer official ImageZoom', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test('sizes the official trigger and Close zoomed image at 44 px and restores focus', async ({
    authenticatedPage: page,
  }) => {
    await installLayerRoutes(page, { threadId: '11111111-1111-4111-8111-111111111111' });
    await mockImages(page);
    await page.route('http://localhost:3000/chat', (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      const body = route.request().postDataJSON() as Record<string, unknown>;
      return route.fulfill({
        contentType: 'text/event-stream',
        body: sse([
          event(1, { type: 'RUN_STARTED', threadId: body.threadId, runId: `${RUN_BASE}#1` }),
          event(2, { type: 'TEXT_MESSAGE_START', messageId: 'm1', role: 'assistant' }),
          event(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: 'Here is your coat.' }),
          event(4, { type: 'TEXT_MESSAGE_END', messageId: 'm1' }),
          event(5, {
            type: 'ACTIVITY_SNAPSHOT', messageId: 'm1:image', activityType: 'anywear.image', replace: true,
            content: { version: 1, images: [{ imageId: CHAT_IMAGE, name: 'Mobile Coat' }] },
          }),
          event(6, { type: 'RUN_FINISHED', threadId: body.threadId, runId: `${RUN_BASE}#1`, outcome: { type: 'success' } }),
        ]),
      });
    });
    await openStylistLayer(page);
    const input = page.getByRole('textbox', { name: 'Message input', exact: true });
    await input.fill('Show my coat.');
    await page.getByRole('button', { name: 'Send message', exact: true }).click();
    const image = page.locator('[data-slot="anywear-image-item"] img').first();
    await expectImageLoaded(image, CHAT_DISPLAY);
    await waitForCanonicalSettle(page);
    const trigger = page.getByRole('button', { name: 'Click to zoom image', exact: true });
    await expect(trigger).toBeVisible();
    const triggerBox = await trigger.boundingBox();
    expect(triggerBox!.width).toBeGreaterThanOrEqual(44);
    expect(triggerBox!.height).toBeGreaterThanOrEqual(44);
    await trigger.click();
    const overlay = page.locator('[data-slot="image-zoom-overlay"]');
    await expect(overlay).toBeVisible();
    const close = overlay.getByRole('button', { name: 'Close zoomed image', exact: true });
    const closeBox = await close.boundingBox();
    expect(closeBox!.width).toBeGreaterThanOrEqual(44);
    expect(closeBox!.height).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await close.click();
    await expect(overlay).toHaveCount(0);
    await expect(trigger).toBeFocused();
  });

  test('sizes the official Path A Allow and Deny controls at 44 px', async ({
    authenticatedPage: page,
  }) => {
    await installLayerRoutes(page, { threadId: '11111111-1111-4111-8111-111111111111' });
    await mockImages(page);
    const chatBodies: Array<Record<string, unknown>> = [];
    await page.route('http://localhost:3000/chat', (route) => {
      if (route.request().method() !== 'POST') return route.fallback();
      const body = route.request().postDataJSON() as Record<string, unknown>;
      chatBodies.push(body);
      if (chatBodies.length === 1) {
        return route.fulfill({
          contentType: 'text/event-stream',
          body: sse([
            event(1, { type: 'RUN_STARTED', threadId: body.threadId, runId: `${RUN_BASE}#1` }),
            event(2, { type: 'TEXT_MESSAGE_START', messageId: 'a1', role: 'assistant' }),
            event(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'a1', delta: 'I can add that coat.' }),
            event(4, { type: 'TEXT_MESSAGE_END', messageId: 'a1' }),
            event(5, { type: 'TOOL_CALL_START', toolCallId: 'call-add', toolCallName: 'add_wardrobe_item' }),
            event(6, { type: 'TOOL_CALL_ARGS', toolCallId: 'call-add', delta: JSON.stringify({ imageId: CHAT_IMAGE }) }),
            event(7, { type: 'TOOL_CALL_END', toolCallId: 'call-add' }),
            event(8, {
              type: 'RUN_FINISHED', threadId: body.threadId, runId: `${RUN_BASE}#1`,
              outcome: {
                type: 'interrupt',
                interrupts: [{
                  id: 'approval-add', reason: 'tool_call', message: 'approval required for add_wardrobe_item',
                  toolCallId: 'call-add', expiresAt: '2030-01-01T00:00:00.000Z',
                  responseSchema: { type: 'object', properties: { approved: { type: 'boolean' } }, required: ['approved'] },
                }],
              },
            }),
          ]),
        });
      }
      return route.fulfill({
        contentType: 'text/event-stream',
        body: sse([
          event(20, { type: 'RUN_STARTED', threadId: body.threadId, runId: `${RUN_BASE}#2` }),
          event(21, { type: 'TEXT_MESSAGE_START', messageId: 'a2', role: 'assistant' }),
          event(22, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'a2', delta: 'Approval handled.' }),
          event(23, { type: 'TEXT_MESSAGE_END', messageId: 'a2' }),
          event(24, { type: 'RUN_FINISHED', threadId: body.threadId, runId: `${RUN_BASE}#2`, outcome: { type: 'success' } }),
        ]),
      });
    });

    await page.route(/http:\/\/localhost:3000\/chat\/threads\/[^/]+\/messages/, (route) => route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        thread_id: 'thread',
        messages: chatBodies.length >= 2
          ? [{
              run_id: RUN_BASE,
              message: { id: `history:${RUN_BASE}:2`, role: 'assistant', content: 'Approval handled.' },
            }]
          : [],
        next_cursor: null,
      }),
    }));

    await openStylistLayer(page);
    const input = page.getByRole('textbox', { name: 'Message input', exact: true });
    await input.fill('Add the coat.');
    await page.getByRole('button', { name: 'Send message', exact: true }).click();
    const allow = page.getByRole('button', { name: 'Allow', exact: true });
    const deny = page.getByRole('button', { name: 'Deny', exact: true });
    await expect(allow).toBeVisible();
    await expect(deny).toBeVisible();
    await waitForCanonicalSettle(page);
    for (const control of [allow, deny]) {
      const box = await control.boundingBox();
      // Chromium can report the 44 CSS px control a few millionths short.
      expect(Math.round(box!.width)).toBeGreaterThanOrEqual(44);
      expect(Math.round(box!.height)).toBeGreaterThanOrEqual(44);
    }
    await expect(allow).toBeInViewport();
    await expect(deny).toBeInViewport();
    await deny.click();
    await expect(page.getByText('Approval handled.', { exact: true })).toBeVisible();
    expect(chatBodies[1]?.resume).toEqual([
      { interruptId: 'approval-add', status: 'resolved', payload: { approved: false } },
    ]);
  });
});

test('keeps the text and uploaded attachment after a 422 image_unavailable admission refusal and sends the restored draft on retry', async ({
  authenticatedPage: page,
}) => {
  await installLayerRoutes(page, { threadId: '11111111-1111-4111-8111-111111111111' });
  await mockImages(page);
  const chatBodies: Array<Record<string, unknown>> = [];
  let posts = 0;
  await page.route('http://localhost:3000/chat', (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    const body = route.request().postDataJSON() as Record<string, unknown>;
    chatBodies.push(body);
    posts += 1;
    if (posts === 1) {
      return route.fulfill({
        status: 422,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'image_unavailable', detail: 'one or more image references are unavailable' }),
      });
    }
    return route.fulfill({
      contentType: 'text/event-stream',
      body: sse([
        event(1, { type: 'RUN_STARTED', threadId: body.threadId, runId: `${RUN_BASE}#1` }),
        event(2, { type: 'TEXT_MESSAGE_START', messageId: 'm1', role: 'assistant' }),
        event(3, { type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: 'Added.' }),
        event(4, { type: 'TEXT_MESSAGE_END', messageId: 'm1' }),
        event(5, { type: 'RUN_FINISHED', threadId: body.threadId, runId: `${RUN_BASE}#1`, outcome: { type: 'success' } }),
      ]),
    });
  });

  await openStylistLayer(page);
  const addAttachment = page.getByRole('button', { name: 'Add Attachment', exact: true });
  await expect(addAttachment).toBeEnabled();
  const chooserPromise = page.waitForEvent('filechooser');
  await addAttachment.click();
  const chooser = await chooserPromise;
  await chooser.setFiles({ name: 'coat.png', mimeType: 'image/png', buffer: PNG });
  await expect(page.getByRole('button', { name: /Preview coat\.png/ })).toBeVisible();
  const input = page.getByRole('textbox', { name: 'Message input', exact: true });
  await input.fill('Add this coat to my wardrobe.');
  await page.getByRole('button', { name: 'Send message', exact: true }).click();

  const banner = page.getByText('The message could not be sent. Image unavailable.', { exact: true });
  await expect(banner).toBeVisible();
  await expect(input).toHaveValue('Add this coat to my wardrobe.');
  const composer = page.locator('.aui-composer-root');
  await expect(composer.getByRole('button', { name: /Preview coat\.png/ })).toBeVisible();
  const send = page.getByRole('button', { name: 'Send message', exact: true });
  await expect(send).toBeEnabled();
  expect(posts).toBe(1);

  await send.click();
  await expect(page.getByText('Added.', { exact: true })).toBeVisible();
  await expect(banner).toHaveCount(0);
  expect(posts).toBe(2);
  const resent = [...(chatBodies[1].messages as Array<Record<string, unknown>>)].reverse()
    .find((message) => message.role === 'user')!;
  const imagePart = (resent.content as Array<Record<string, unknown>>).find((part) => part.type === 'image')!;
  expect((imagePart.metadata as { anywear: { imageId: string } }).anywear.imageId).toBe(CHAT_IMAGE);
});
