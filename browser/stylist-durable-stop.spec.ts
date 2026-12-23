import { expect, test } from './fixtures';
import { installLayerRoutes, installStylistWireRecorder, openStylistLayer } from './stylist-layer-harness';

const THREAD_ID = '11111111-1111-4111-8111-111111111111';
const RUN_ID = '22222222-2222-4222-8222-222222222222';

interface StopHarness {
  controller: ReadableStreamDefaultController<Uint8Array> | null;
  cancelUrls: string[];
  releaseCancel: (() => void) | null;
}

/**
 * Durable Stop (#508) through a real browser runtime. The Agent boundary is a
 * manually driven SSE body: the first send stays pending before RUN_STARTED,
 * mouse Stop captures the official composer control into the pre-ID
 * `pendingStop`, RUN_STARTED names the run and issues the owner-scoped cancel
 * POST, and the confirmed 200 unwinds locally to the ordinary user-only view.
 *
 * Service and Agent boundaries are mocked; no real model, Service, or database
 * is involved.
 */
test('Stop before RUN_STARTED shows Stopping…, issues cancel only after the durable run id arrives, and confirms to the user-only view', async ({ authenticatedPage: page }) => {
  await installLayerRoutes(page, { threadId: THREAD_ID });
  await page.addInitScript((runId: string) => {
    const w = window as unknown as {
      fetch: typeof window.fetch;
      __stopHarness: StopHarness;
    };
    const harness: StopHarness = { controller: null, cancelUrls: [], releaseCancel: null };
    w.__stopHarness = harness;
    const original = w.fetch.bind(window);
    w.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (init?.method === 'POST' && url.endsWith('/chat')) {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            harness.controller = controller;
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        });
      }
      if (init?.method === 'POST' && url.endsWith(`/chat/runs/${runId}/cancel`)) {
        harness.cancelUrls.push(url);
        await new Promise<void>((resolve) => { harness.releaseCancel = resolve; });
        return new Response(JSON.stringify({
          run_id: runId,
          status: 'cancelled',
          terminal: true,
          outcome: 'cancelled',
          stop_reason: 'client_cancel',
          error_code: null,
          last_seq: 99,
        }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return original(input, init);
    };
  }, RUN_ID);
  await installStylistWireRecorder(page);

  await openStylistLayer(page);
  const input = page.getByRole('textbox', { name: 'Message input', exact: true });
  await input.fill('Can you stop this?');
  await page.getByRole('button', { name: 'Send message', exact: true }).click();

  // The generating request is pending and has not yet received RUN_STARTED.
  const stop = page.getByRole('button', { name: 'Stop generating', exact: true });
  await expect(stop).toBeVisible();
  await stop.click();
  await expect(page.getByText('Stopping…', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => (
    window as unknown as { __stopHarness: StopHarness }
  ).__stopHarness.cancelUrls)).toHaveLength(0);

  const emit = async (payload: Record<string, unknown>) => {
    await page.evaluate((event: Record<string, unknown>) => {
      const harness = (window as unknown as { __stopHarness: StopHarness }).__stopHarness;
      harness.controller?.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));
    }, payload);
  };
  const metadata = (seq: number) => ({ anywear: { seq } });
  await emit({
    type: 'RUN_STARTED', threadId: THREAD_ID, runId: `${RUN_ID}#1`, metadata: metadata(1),
  });
  await expect.poll(async () => page.evaluate(() => (
    window as unknown as { __stopHarness: StopHarness }
  ).__stopHarness.cancelUrls.length)).toBe(1);
  expect(await page.evaluate(() => (
    window as unknown as { __stopHarness: StopHarness }
  ).__stopHarness.cancelUrls[0])).toBe(`http://localhost:3000/chat/runs/${RUN_ID}/cancel`);

  await emit({ type: 'TEXT_MESSAGE_START', messageId: 'm1', role: 'assistant', metadata: metadata(2) });
  await emit({
    type: 'TEXT_MESSAGE_CONTENT', messageId: 'm1', delta: 'Partial answer.', metadata: metadata(3),
  });
  await expect(page.getByText('Partial answer.', { exact: true })).toBeVisible();
  await expect(page.getByText('Stopping…', { exact: true })).toBeVisible();

  await page.evaluate(() => {
    const harness = (window as unknown as { __stopHarness: StopHarness }).__stopHarness;
    harness.releaseCancel?.();
  });

  await expect(page.getByText('Partial answer.', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Can you stop this?', { exact: true })).toHaveCount(1);
  await expect(page.getByText('Stopping…', { exact: true })).toHaveCount(0);
  await expect(page.getByText('The reply failed.', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Send message', exact: true })).toBeVisible();
});
