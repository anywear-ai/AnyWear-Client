// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';

// The network boundary of the chat surface, exercised rather than described
// (issue #460, AC18). Every request the thin transport makes goes to the
// configured Agent origin: the run, the stored-event replay and the durable
// cancel route — nothing else.

describe('the chat core has one network boundary', () => {
  it('talks to the agent origin and to nothing else', async () => {
    const { AnyWearChatAgent, chatBaseUrl, eventsPath } = await import('./agent-adapter');
    const urls: string[] = [];
    const accepts: Array<string | null> = [];
    const versions: Array<string | null> = [];
    const encoder = new TextEncoder();
    const stream = (events: readonly Record<string, unknown>[]): Response => new Response(new ReadableStream({
      start(controller) {
        for (const payload of events) controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
        controller.close();
      },
    }), { status: 200, headers: { 'content-type': 'text/event-stream' } });
    const page = (body: unknown): Response =>
      new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });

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
      clientVersion: 25,
      getAuthToken: async () => 'token',
      getThreadId: () => '11111111-1111-4111-8111-111111111111',
      fetch: async (url, init) => {
        urls.push(url);
        accepts.push(new Headers(init.headers).get('accept'));
        versions.push(new Headers(init.headers).get('x-anywear-client-version'));
        if (url.includes('/events')) return stream(run);
        if (url.endsWith('/cancel')) {
          return page({
            run_id: 'run-1',
            status: 'cancelled',
            terminal: true,
            outcome: 'cancelled',
            last_seq: 3,
          });
        }
        return stream(run);
      },
    });

    await agent.runAgent({});
    agent.setResumeState({ runId: 'run-1', status: 'waiting_approval', lastEventSeq: 0 });
    await agent.connectAgent({});

    expect(urls).toHaveLength(2);
    expect(urls[0]).toBe(`${chatBaseUrl()}/chat`);
    // The same agent applied events up to seq 2 before connecting; a reconnect
    // continues from that applied position (meaningful resume state).
    expect(urls[1]).toBe(`${chatBaseUrl()}${eventsPath('run-1', 2)}`);
    expect(accepts).toEqual(['text/event-stream', 'text/event-stream']);
    expect(versions).toEqual(['25', '25']);

    agent.abortRun();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(urls).toHaveLength(3);
    expect(urls[2]).toBe(`${chatBaseUrl()}/chat/runs/run-1/cancel`);
    const origin = new URL(chatBaseUrl()).origin;
    for (const url of urls) expect(new URL(url).origin).toBe(origin);
  });
});
