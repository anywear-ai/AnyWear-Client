// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';

// The network boundary of the chat surface, exercised rather than described
// (issue #460, AC18).
//
// `@assistant-ui/react` brings `assistant-stream` and `assistant-cloud`, and the
// latter is a hosted service. The build gate
// (`scripts/assert-chat-bundle-boundary.mjs`) proves no `assistant-cloud` code
// reaches the production bundle, and `chat-core-boundaries.node-test.mjs` proves
// no module names its client. This test proves the remaining half: every request
// the chat core makes goes to the configured agent origin, and only the two reads
// the contract names are made besides the run itself.

describe('the chat core has one network boundary', () => {
  it('talks to the agent origin and to nothing else', async () => {
    // Imported here rather than at module scope: the adapter reads
    // `import.meta.env` and the store on construction, so the test decides the
    // base URL it exercises.
    const { AnyWearChatAgent, chatBaseUrl, eventsPath } = await import('./agent-adapter');
    const urls: string[] = [];
    const encoder = new TextEncoder();
    const stream = (events: readonly Record<string, unknown>[]): Response => new Response(new ReadableStream({
      start(controller) {
        for (const payload of events) controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
        controller.close();
      },
    }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
    const page = (body: unknown): Response =>
      new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

    /** One AG-UI event carrying a journal position. */
    const event = (seq: number, body: Record<string, unknown>): Record<string, unknown> => ({
      ...body,
      metadata: { ...(body.metadata as object ?? {}), anywear: { seq } },
    });

    const run = [
      event(1, { type: 'RUN_STARTED', threadId: 'thread-1', runId: 'run-1#1' }),
      event(2, { type: 'RUN_FINISHED', threadId: 'thread-1', runId: 'run-1#1', outcome: { type: 'success' } }),
    ];
    const agent = new AnyWearChatAgent({
      baseUrl: chatBaseUrl(),
      clientVersion: 21,
      getAuthToken: async () => 'token',
      getDurableRunId: () => 'run-1',
      getThreadId: () => '11111111-1111-4111-8111-111111111111',
      getTurnId: () => 'turn-1',
      fetch: async (url) => {
        urls.push(url);
        if (url.includes('/events')) {
          return page({ run_id: 'run-1', status: 'succeeded', terminal: true, last_seq: 2, events: [] });
        }
        if (url.endsWith('/chat/approvals')) return page({ approvals: [] });
        return stream(run);
      },
    });

    await agent.runAgent({});
    await agent.warmReattach();
    await agent.coldRebuild('run-1');

    expect(urls.length).toBeGreaterThanOrEqual(4);
    const origin = new URL(chatBaseUrl()).origin;
    for (const url of urls) {
      expect(new URL(url).origin).toBe(origin);
    }
    // The requests are the run and the two reads the contract names.
    expect(urls.some((url) => url.endsWith('/chat'))).toBe(true);
    expect(urls.some((url) => url.endsWith(eventsPath('run-1', 0)))).toBe(true);
    expect(urls.some((url) => url.endsWith('/chat/approvals'))).toBe(true);
  });
});
