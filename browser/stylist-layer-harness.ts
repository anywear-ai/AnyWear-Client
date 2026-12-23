import { expect, type Page } from '@playwright/test';

import { CHAT_CAPABILITIES } from './mock-boundaries';

export const LAYER_CAPABILITIES = {
  ...CHAT_CAPABILITIES,
  conversations: { version: 1, enabled: true },
};

const MOCK_ISSUER = 'https://cognito-idp.us-east-1.amazonaws.com/us-east-1_mockpool';

/** The per-subject v4 localStorage key for the fixture access token. */
export const MOCK_CHAT_V4_KEY = `anywear-chat:v4:${Buffer.from(MOCK_ISSUER).toString('base64url')}:test-user-id`;

export interface LayerThreadSeed {
  readonly threadId: string;
  readonly title?: string;
}

/** One journal row the in-page recorder captured from the Agent's stream. */
export interface LayerWireEvent {
  readonly seq: number;
  readonly kind: string;
  readonly payload: Record<string, unknown>;
}

/** One admitted run as the mocked Agent stored it. */
export interface LayerWireTurn {
  readonly runId: string;
  readonly threadId: string;
  readonly turnId: string | null;
  /** The canonical Option B user occurrence (id `user:<runId>:<index>`). */
  readonly user: Record<string, unknown> | null;
  readonly text: string;
  readonly images: readonly Record<string, unknown>[];
  readonly status: string;
  readonly terminal: boolean;
  readonly events: readonly LayerWireEvent[];
  readonly lastSeq: number;
}

/** The whole transcript the in-page fetch recorder has seen in this document. */
export interface LayerWireState {
  readonly turns: readonly LayerWireTurn[];
  readonly revision: number;
}

const EMPTY_WIRE: LayerWireState = { turns: [], revision: 0 };

/**
 * Installs the in-page Agent wire recorder. It wraps `window.fetch` so every
 * `POST /chat` the page makes is recorded: the admitted user message, the run's
 * id once `RUN_STARTED` names it, each committed assistant text delta, every
 * `anywear.image` activity and the terminal status. The browser-side recorder
 * is what lets `GET /chat/threads/{id}/messages` and
 * `GET /chat/runs/{id}/events` answer with the state the test's own `/chat`
 * stream produced (#528's canonical settle re-reads both after `RUN_FINISHED`).
 *
 * `installLayerRoutes` calls this before its routes. A spec that patches
 * `window.fetch` itself (a manually driven stream) calls it again *after* its
 * own patch so the recorder sits outermost; the guard prevents double records.
 */
export function browserStylistWireRecorder(): void {
  const w = window as unknown as {
    fetch: typeof window.fetch;
    __anywearStylistWire?: { turns: Record<string, unknown>[]; revision: number };
  };
  if (w.__anywearStylistWire === undefined) w.__anywearStylistWire = { turns: [], revision: 0 };
  const wire = w.__anywearStylistWire;
  const marked = w.fetch as unknown as { __anywearStylistRecorder?: boolean };
  if (marked.__anywearStylistRecorder === true) return;

  const original = w.fetch.bind(window);
  const seqOf = (event: Record<string, unknown>): number | null => {
    const metadata = event.metadata as Record<string, unknown> | undefined;
    const anywear = metadata?.anywear as Record<string, unknown> | undefined;
    const seq = anywear?.seq;
    return typeof seq === 'number' && Number.isSafeInteger(seq) && seq >= 0 ? seq : null;
  };
  let activeRunId: string | null = null;
  const record = (
    post: {
      threadId: string;
      turnId: string | null;
      lastUser: Record<string, unknown> | null;
      editTargetUserId: string | null;
      retryTargetAssistantId: string | null;
    },
    event: Record<string, unknown>,
  ): void => {
    const type = event.type;
    if (typeof type !== 'string') return;
    let turn: Record<string, unknown> | undefined;
    if (type === 'RUN_STARTED') {
      const runId = String(event.runId ?? '').split('#')[0];
      if (runId === '') return;
      turn = (wire.turns as Array<Record<string, unknown>>).find((candidate) => candidate.runId === runId);
      if (turn === undefined) {
        // #528 newest-leaf Retry: the candidate adds no user occurrence and,
        // on success, replaces the reply it targets (see RUN_FINISHED below).
        const retrying = post.retryTargetAssistantId !== null;
        // #528 destructive Edit: an accepted editTarget retires the target user
        // occurrence and every later canonical row before the new run's turn
        // is admitted. The new run then owns the edited occurrence only.
        if (post.editTargetUserId !== null) {
          const target = post.editTargetUserId;
          const at = (wire.turns as Array<Record<string, unknown>>).findIndex((candidate) => {
            const user = candidate.user as Record<string, unknown> | null | undefined;
            return user !== null && user !== undefined && user.id === target;
          });
          if (at >= 0) (wire.turns as Array<Record<string, unknown>>).splice(at);
        }
        turn = {
          runId,
          threadId: post.threadId,
          turnId: post.turnId,
          user: retrying || post.lastUser === null ? null : { ...post.lastUser, id: `user:${runId}:0` },
          retryTargetAssistantId: post.retryTargetAssistantId,
          text: '',
          images: [],
          status: 'running',
          terminal: false,
          lastSeq: 0,
          events: [],
        };
        wire.turns.push(turn);
        wire.revision += 1;
      }
      activeRunId = runId;
      // Another attempt of the same durable run (a resume) starts running again.
      if (turn.terminal === true) {
        turn.status = 'running';
        turn.terminal = false;
      }
    } else {
      if (activeRunId === null) return;
      turn = (wire.turns as Array<Record<string, unknown>>).find((candidate) => candidate.runId === activeRunId);
    }
    if (turn === undefined) return;
    if (type === 'CUSTOM' && event.name === 'anywear.user_message') {
      const value = event.value as Record<string, unknown> | undefined;
      const message = value?.message as Record<string, unknown> | undefined;
      if (message !== undefined && message !== null && typeof message === 'object' && message.role === 'user') {
        turn.user = { ...message, id: `user:${String(turn.runId)}:0` };
      }
    }
    if (type === 'TEXT_MESSAGE_CONTENT' && typeof event.delta === 'string' && event.subagentRunId === undefined) {
      turn.text = String(turn.text ?? '') + event.delta;
    }
    if (type === 'ACTIVITY_SNAPSHOT' && event.activityType === 'anywear.image') {
      const content = event.content as Record<string, unknown> | undefined;
      const images = Array.isArray(content?.images) ? content.images : [];
      const known = new Set((turn.images as Array<Record<string, unknown>>).map((image) => image.imageId));
      for (const image of images as Array<Record<string, unknown>>) {
        if (typeof image?.imageId === 'string' && !known.has(image.imageId)) {
          (turn.images as Array<Record<string, unknown>>).push(image);
          known.add(image.imageId);
        }
      }
    }
    if (type === 'RUN_FINISHED') {
      const outcome = event.outcome as Record<string, unknown> | undefined;
      if (outcome?.type === 'success') {
        if (typeof turn.retryTargetAssistantId === 'string') {
          // Success-only activation: clear the newest preceding committed
          // assistant reply's text/images; a failed candidate clears nothing.
          const turns = wire.turns as Array<Record<string, unknown>>;
          for (let index = turns.indexOf(turn) - 1; index >= 0; index -= 1) {
            const candidate = turns[index]!;
            if (String(candidate.text ?? '') !== ''
              || (Array.isArray(candidate.images) && candidate.images.length > 0)) {
              candidate.text = '';
              candidate.images = [];
              break;
            }
          }
        }
        turn.status = 'succeeded';
        turn.terminal = true;
      } else if (outcome?.type === 'interrupt') {
        turn.status = 'waiting_approval';
        turn.terminal = false;
      } else {
        turn.status = 'succeeded';
        turn.terminal = true;
      }
    }
    if (type === 'RUN_ERROR') {
      turn.status = 'failed';
      turn.terminal = true;
    }
    const seq = seqOf(event);
    if (seq !== null) {
      const events = turn.events as Array<Record<string, unknown>>;
      if (!events.some((entry) => entry.seq === seq)) events.push({ seq, kind: type, payload: event });
      if (seq > Number(turn.lastSeq ?? 0)) turn.lastSeq = seq;
    }
  };

  const wrappedFetch: typeof window.fetch = async (input, init) => {
    let url: string;
    try {
      url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    } catch {
      return original(input, init);
    }
    const method = (init?.method ?? (typeof input === 'object' && 'method' in input ? input.method : 'GET')).toUpperCase();
    let path: string;
    try {
      path = new URL(url, window.location.href).pathname;
    } catch {
      return original(input, init);
    }
    if (method === 'POST' && path.startsWith('/chat/runs/') && path.endsWith('/cancel')) {
      const runId = decodeURIComponent(path.slice('/chat/runs/'.length, -'/cancel'.length));
      const cancelled = await original(input, init);
      try {
        const outcome = await cancelled.clone().json() as Record<string, unknown>;
        const turn = (wire.turns as Array<Record<string, unknown>>).find((candidate) => candidate.runId === runId);
        if (cancelled.ok && turn !== undefined && typeof outcome.status === 'string') {
          turn.status = outcome.status;
          turn.terminal = outcome.terminal === true;
        }
      } catch {
        // A cancel without a JSON body is not a confirmed outcome.
      }
      return cancelled;
    }
    if (method !== 'POST' || path !== '/chat' || typeof init?.body !== 'string') return original(input, init);
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(init.body) as Record<string, unknown>;
    } catch {
      return original(input, init);
    }
    const messages = Array.isArray(body.messages) ? body.messages as Array<Record<string, unknown>> : [];
    const lastUser = [...messages].reverse().find((message) => message?.role === 'user') ?? null;
    const forwarded = (body.forwardedProps ?? {}) as Record<string, unknown>;
    const runConfig = (forwarded.runConfig ?? {}) as Record<string, unknown>;
    const anywearConfig = (runConfig.anywear ?? {}) as Record<string, unknown>;
    const editTarget = anywearConfig.editTarget as Record<string, unknown> | undefined;
    const retryTarget = anywearConfig.retryTarget as Record<string, unknown> | undefined;
    const post = {
      threadId: typeof body.threadId === 'string' ? body.threadId : '',
      turnId: typeof forwarded.turnId === 'string' ? forwarded.turnId : null,
      lastUser,
      editTargetUserId: editTarget !== undefined && editTarget !== null
        && typeof editTarget.targetUserId === 'string'
        ? editTarget.targetUserId
        : null,
      retryTargetAssistantId: retryTarget !== undefined && retryTarget !== null
        && typeof retryTarget.targetAssistantId === 'string'
        ? retryTarget.targetAssistantId
        : null,
    };
    const response = await original(input, init);
    const contentType = response.headers.get('content-type') ?? '';
    if (!response.ok || !contentType.includes('text/event-stream') || response.body === null) return response;
    const decoder = new TextDecoder();
    let buffer = '';
    const consume = (text: string, flush: boolean): void => {
      buffer += text;
      let boundary = buffer.search(/\r?\n\r?\n/);
      while (boundary >= 0) {
        const frame = buffer.slice(0, boundary);
        const skip = buffer.slice(boundary).startsWith('\r\n\r\n') ? 4 : 2;
        buffer = buffer.slice(boundary + skip);
        const data = frame.split(/\r?\n/)
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trimStart())
          .join('\n');
        if (data !== '') {
          try {
            const event = JSON.parse(data) as Record<string, unknown>;
            if (event !== null && typeof event === 'object') record(post, event);
          } catch {
            // A malformed frame is not a committed event.
          }
        }
        boundary = buffer.search(/\r?\n\r?\n/);
      }
      if (flush && buffer.trim() !== '') {
        const data = buffer.split(/\r?\n/)
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trimStart())
          .join('\n');
        buffer = '';
        if (data !== '') {
          try {
            const event = JSON.parse(data) as Record<string, unknown>;
            if (event !== null && typeof event === 'object') record(post, event);
          } catch {
            // Ignore a truncated trailing frame.
          }
        }
      }
    };
    const transform = new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        consume(decoder.decode(chunk, { stream: true }), false);
        controller.enqueue(chunk);
      },
      flush() {
        consume(decoder.decode(), true);
      },
    });
    return new Response(response.body.pipeThrough(transform), {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  };
  (wrappedFetch as unknown as { __anywearStylistRecorder?: boolean }).__anywearStylistRecorder = true;
  w.fetch = wrappedFetch;
}

/**
 * Installs the wire recorder after a spec's own `window.fetch` patch so it sits
 * outermost for the manually driven stream specs.
 */
export async function installStylistWireRecorder(page: Page): Promise<void> {
  await page.addInitScript(browserStylistWireRecorder);
}

async function readWire(page: Page): Promise<LayerWireState> {
  const value = await page.evaluate(() => {
    const state = (window as unknown as { __anywearStylistWire?: unknown }).__anywearStylistWire;
    return state === undefined ? null : JSON.parse(JSON.stringify(state)) as unknown;
  });
  // The recorder flags its in-flight `__attached` latch on the same objects;
  // only the declared transcript fields cross into the envelope.
  if (value === null || typeof value !== 'object') return EMPTY_WIRE;
  const raw = value as { turns?: unknown[]; revision?: unknown };
  const turns: LayerWireTurn[] = [];
  for (const entry of Array.isArray(raw.turns) ? raw.turns : []) {
    if (entry === null || typeof entry !== 'object') continue;
    const turn = entry as Record<string, unknown>;
    if (typeof turn.runId !== 'string' || typeof turn.threadId !== 'string') continue;
    turns.push({
      runId: turn.runId,
      threadId: turn.threadId,
      turnId: typeof turn.turnId === 'string' ? turn.turnId : null,
      user: turn.user !== null && typeof turn.user === 'object' ? turn.user as Record<string, unknown> : null,
      text: typeof turn.text === 'string' ? turn.text : '',
      images: Array.isArray(turn.images) ? turn.images as Record<string, unknown>[] : [],
      status: typeof turn.status === 'string' ? turn.status : 'unknown',
      terminal: turn.terminal === true,
      events: Array.isArray(turn.events) ? turn.events as LayerWireEvent[] : [],
      lastSeq: typeof turn.lastSeq === 'number' ? turn.lastSeq : 0,
    });
  }
  return { turns, revision: typeof raw.revision === 'number' ? raw.revision : 0 };
}

/** The canonical assistant/activity rows a run's journal-folded steps expose. */
export function canonicalAssistantRows(turn: LayerWireTurn): Record<string, unknown>[] {
  // Only a run that reached a successful terminal state owns canonical reply
  // rows. A cancelled/failed/partial run contributes its admitted user
  // occurrence and nothing else; its partial journal output is not a reply.
  if (turn.status !== 'succeeded') return [];
  if (turn.text === '' && turn.images.length === 0) return [];
  return [
    { id: `history:${turn.runId}:0`, role: 'assistant', content: turn.text },
    ...(turn.images.length === 0 ? [] : [{
      id: `history:${turn.runId}:0:image`,
      role: 'activity',
      activityType: 'anywear.image',
      content: { version: 1, images: turn.images },
    }]),
  ];
}

/** The #528 canonical page for one thread, from the recorded wire. */
export function canonicalHistoryPage(wire: LayerWireState, threadId: string): Record<string, unknown> {
  const turns = wire.turns.filter((turn) => turn.threadId === threadId);
  const messages: Array<Record<string, unknown>> = [];
  for (const turn of turns) {
    if (turn.user !== null) {
      messages.push({ run_id: turn.runId, message: turn.user, occurrence_id: turn.user.id });
    }
    for (const message of canonicalAssistantRows(turn)) messages.push({ run_id: turn.runId, message });
  }
  const blocked = turns.some((turn) => !turn.terminal);
  const hasOccurrence = turns.some((turn) => turn.user !== null);
  const last = messages[messages.length - 1];
  const retry = !blocked && last !== undefined
    && (last.message as Record<string, unknown>).role === 'assistant';
  return {
    thread_id: threadId,
    transcript_revision: String(wire.revision),
    operations: { send: !blocked, edit: !blocked && hasOccurrence, retry },
    messages,
    next_cursor: null,
  };
}

function sse(events: readonly Record<string, unknown>[]): string {
  return events.map((payload) => `data: ${JSON.stringify(payload)}\n\n`).join('');
}

/**
 * Browser-only layer harness for specs that exercise the summoned layer. It
 * makes the signed-in Workbench capability-enabled, seeds one server-backed
 * thread so the shared summoned-layer conversation runtime mounts with that
 * thread selected, and answers the canonical #528 reads from the wire the
 * spec's own `/chat` stream produced.
 *
 * Register this BEFORE the spec's own mock routes: Playwright resolves routes
 * last-registered-first, so the spec's `/chat` / events / approvals / messages
 * handlers keep precedence.
 */
export async function installLayerRoutes(page: Page, seed: LayerThreadSeed): Promise<void> {
  await page.addInitScript(browserStylistWireRecorder);
  const now = new Date().toISOString();
  const summary = {
    thread_id: seed.threadId,
    title: seed.title ?? 'Layer conversation',
    title_source: 'auto',
    title_version: 1,
    created_at: now,
    last_activity_at: now,
    latest_run: null,
  };
  await page.route('http://localhost:3000/chat/capabilities', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify(LAYER_CAPABILITIES),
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
  await page.route(new RegExp(`/chat/threads/${seed.threadId}(\\?.*)?$`), (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ thread: summary }),
  }));
  await page.route(new RegExp(`/chat/threads/${seed.threadId}/messages(\\?.*)?$`), async (route) => {
    const wire = await readWire(page);
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(canonicalHistoryPage(wire, seed.threadId)),
    });
  });
  await page.route(/\/chat\/runs\/[^/]+\/events(\?.*)?$/, async (route) => {
    const url = new URL(route.request().url());
    const runId = decodeURIComponent(/\/chat\/runs\/([^/]+)\/events/.exec(url.pathname)?.[1] ?? '');
    const wire = await readWire(page);
    const turn = wire.turns.find((candidate) => candidate.runId === runId);
    if (turn === undefined) {
      return route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: 'not_found' }) });
    }
    const accept = route.request().headers().accept ?? '';
    if (accept.includes('text/event-stream')) {
      return route.fulfill({
        status: 200,
        contentType: 'text/event-stream',
        body: sse(turn.events.map((entry) => entry.payload)),
      });
    }
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        run_id: turn.runId,
        status: turn.status,
        terminal: turn.terminal,
        last_seq: turn.lastSeq,
        events: turn.events,
        replacement: { version: 1, kind: 'ordinary', target: null },
      }),
    });
  });
  await page.route('http://localhost:3000/chat/approvals', (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ approvals: [] }),
  }));
}

/** Navigate to the Workbench and summon the capability-enabled Stylist layer. */
export async function openStylistLayer(page: Page): Promise<void> {
  await page.goto('/dashboard');
  await page.getByRole('button', { name: 'Ask Stylist', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Stylist' })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Message input', exact: true })).toBeVisible();
}

/**
 * Waits until the canonical settle that follows `RUN_FINISHED` has no request
 * still in flight. The live runtime paints the answer first and the settled
 * whole-chain rebuild then replaces those DOM nodes; a spec that measures or
 * clicks a node from the live paint would race the replacement.
 */
export async function waitForCanonicalSettle(page: Page): Promise<void> {
  await page.waitForLoadState('networkidle');
}

/** Seed the per-subject v4 thinking preference before the document boots. */
export async function seedThinkingVisible(page: Page, thinkingVisible: boolean): Promise<void> {
  await page.addInitScript(({ key, value }) => {
    localStorage.setItem(key, JSON.stringify({
      thinkingVisible: value,
      selectedThreadId: null,
      pointers: {},
    }));
  }, { key: MOCK_CHAT_V4_KEY, value: thinkingVisible });
}
