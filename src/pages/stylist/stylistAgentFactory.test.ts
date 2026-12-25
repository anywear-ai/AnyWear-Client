// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';

vi.mock('aws-amplify/auth', () => ({
  fetchAuthSession: vi.fn(async () => ({
    tokens: { accessToken: { toString: () => 'factory-token' } },
  })),
  signOut: vi.fn(),
}));

import { CLIENT_VERSION } from '../../lib/client-version';
import type { ChatPointerHost } from '../../lib/chat/chat-pointer-host';
import {
  createChatSessionClient,
  createStylistAgent,
  createStylistImageService,
  createStylistVtoSelectionClient,
} from './stylistAgent';

const THREAD = '11111111-1111-4111-8111-111111111111';
const RUN = '22222222-2222-4222-8222-222222222222';
const APPROVAL = '33333333-3333-4333-8333-333333333333';
const OUTFIT = '44444444-4444-4444-8444-444444444444';
const encoder = new TextEncoder();

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function sse(body: readonly Record<string, unknown>[]): Response {
  return new Response(new ReadableStream({
    start(controller) {
      for (const payload of body) controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
      controller.close();
    },
  }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

describe('the production stylist factories announce the one compiled Client version on every stateful request', () => {
  it('agent, conversation session, image service and #529 selection revision all send X-AnyWear-Client-Version: 25 with the bearer', async () => {
    expect(CLIENT_VERSION).toBe(25);
    const requests: Array<{ url: string; method: string; headers: Headers }> = [];
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      requests.push({ url, method: init.method ?? 'GET', headers: new Headers(init.headers) });
      if (url.endsWith('/chat')) {
        return sse([
          { type: 'RUN_STARTED', threadId: THREAD, runId: `${RUN}#1` },
          { type: 'RUN_FINISHED', threadId: THREAD, runId: `${RUN}#1`, outcome: { type: 'success' } },
        ]);
      }
      if (url.includes('/approvals/') && url.endsWith('/selection')) {
        return json({ error: 'selection_conflict', reason: 'approval_superseded' }, 409);
      }
      if (url.endsWith('/chat/capabilities')) {
        return json({ image_input: { available: false }, image_output: { max_images_per_message: 4 } });
      }
      return json({ threads: [], next_cursor: null });
    });
    const pointers = {
      ensureThreadId: () => THREAD,
      setDurableRunId: vi.fn(),
    } as unknown as ChatPointerHost;

    const agent = createStylistAgent(pointers, fetchImpl);
    expect(agent.clientVersion).toBe(25);
    await agent.runAgent({});

    const session = createChatSessionClient(fetchImpl);
    await session.capabilities();

    const images = createStylistImageService(fetchImpl);
    await images.capabilities();

    const revision = createStylistVtoSelectionClient(fetchImpl);
    await revision.revise(RUN, APPROVAL, { mode: 'outfit', outfit_id: OUTFIT });

    expect(requests).toHaveLength(4);
    for (const request of requests) {
      expect(request.headers.get('x-anywear-client-version')).toBe('25');
      expect(request.headers.get('authorization')).toBe('Bearer factory-token');
    }
    expect(requests.map((request) => `${request.method} ${new URL(request.url).pathname}`)).toEqual([
      'POST /chat',
      'GET /chat/capabilities',
      'GET /chat/capabilities',
      `POST /chat/runs/${RUN}/approvals/${APPROVAL}/selection`,
    ]);
  });
});
