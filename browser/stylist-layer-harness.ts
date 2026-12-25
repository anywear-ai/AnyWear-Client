import { expect, type Page } from '@playwright/test';

import { CHAT_CAPABILITIES } from './mock-boundaries';

export const LAYER_CAPABILITIES = {
  ...CHAT_CAPABILITIES,
  conversations: { version: 1, enabled: true },
  native_thread_tree: { version: 1, min_client_version: 25 },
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
  /** The newly admitted user wire message, or null for a reload. */
  readonly user: Record<string, unknown> | null;
  /** The branch parent of the turn's user node (deepest known node). */
  readonly userParentId: string | null;
  /** The user node a reload's assistant attempt branches from. */
  readonly parentUserId: string | null;
  readonly text: string;
  readonly textMessageId: string | null;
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
 * `POST /chat` the page makes is recorded: the admitted user wire message, the
 * run's id once `RUN_STARTED` names it, each committed assistant text delta,
 * every `anywear.image` activity and the terminal status. The tree read served
 * by `installLayerRoutes` is built from this recorded state, mirroring the
 * server-owned parented thread tree.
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

  const nodeIdsFor = (turns: Record<string, unknown>[], threadId: string): Set<string> => {
    const ids = new Set<string>();
    for (const turn of turns) {
      if (turn.threadId !== threadId) continue;
      const user = turn.user as Record<string, unknown> | null | undefined;
      if (user !== null && user !== undefined && typeof user.id === 'string') ids.add(user.id);
      if (typeof turn.textMessageId === 'string') ids.add(turn.textMessageId);
    }
    return ids;
  };

  let activeRunId: string | null = null;
  const record = (
    post: {
      threadId: string;
      turnId: string | null;
      lastUser: Record<string, unknown> | null;
      resuming: boolean;
      messageIds: string[];
    },
    event: Record<string, unknown>,
  ): void => {
    const type = event.type;
    if (typeof type !== 'string') return;
    const turns = wire.turns as Array<Record<string, unknown>>;
    let turn: Record<string, unknown> | undefined;
    if (type === 'RUN_STARTED') {
      const runId = String(event.runId ?? '').split('#')[0];
      if (runId === '') return;
      turn = turns.find((candidate) => candidate.runId === runId);
      if (turn === undefined) {
        const known = nodeIdsFor(turns, post.threadId);
        const lastUserId = post.lastUser !== null && typeof post.lastUser.id === 'string'
          ? post.lastUser.id
          : null;
        const newUser = !post.resuming
          && post.lastUser !== null
          && lastUserId !== null
          && !known.has(lastUserId);
        let deepestKnown: string | null = null;
        for (let index = post.messageIds.length - 1; index >= 0; index -= 1) {
          const id = post.messageIds[index]!;
          if (known.has(id)) { deepestKnown = id; break; }
        }
        const parentUserId = newUser ? null : lastUserId ?? deepestKnown;
        turn = {
          runId,
          threadId: post.threadId,
          turnId: post.turnId,
          user: newUser ? { ...post.lastUser } : null,
          userParentId: newUser ? deepestKnown : null,
          parentUserId,
          text: '',
          textMessageId: null,
          images: [],
          status: 'running',
          terminal: false,
          lastSeq: 0,
          events: [],
        };
        turns.push(turn);
        wire.revision += 1;
      } else if (turn.terminal === true) {
        turn.status = 'running';
        turn.terminal = false;
      }
      activeRunId = runId;
    } else {
      if (activeRunId === null) return;
      turn = turns.find((candidate) => candidate.runId === activeRunId);
    }
    if (turn === undefined) return;
    if (type === 'TEXT_MESSAGE_START' || type === 'TEXT_MESSAGE_CONTENT') {
      if (event.subagentRunId === undefined && typeof event.messageId === 'string' && event.messageId !== '') {
        if (typeof turn.textMessageId !== 'string') turn.textMessageId = event.messageId;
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
      if (outcome?.type === 'interrupt') {
        turn.status = 'waiting_approval';
        turn.terminal = false;
      } else if (outcome?.type === 'cancelled') {
        turn.status = 'cancelled';
        turn.terminal = true;
      } else if (outcome?.type === 'success') {
        turn.status = 'succeeded';
        turn.terminal = true;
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
    const messageIds = messages
      .map((message) => message?.id)
      .filter((id): id is string => typeof id === 'string');
    const forwarded = (body.forwardedProps ?? {}) as Record<string, unknown>;
    const post = {
      threadId: typeof body.threadId === 'string' ? body.threadId : '',
      turnId: typeof forwarded.turnId === 'string' ? forwarded.turnId : null,
      lastUser,
      resuming: Array.isArray(body.resume) && body.resume.length > 0,
      messageIds,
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
      userParentId: typeof turn.userParentId === 'string' ? turn.userParentId : null,
      parentUserId: typeof turn.parentUserId === 'string' ? turn.parentUserId : null,
      text: typeof turn.text === 'string' ? turn.text : '',
      textMessageId: typeof turn.textMessageId === 'string' ? turn.textMessageId : null,
      images: Array.isArray(turn.images) ? turn.images as Record<string, unknown>[] : [],
      status: typeof turn.status === 'string' ? turn.status : 'unknown',
      terminal: turn.terminal === true,
      events: Array.isArray(turn.events) ? turn.events as LayerWireEvent[] : [],
      lastSeq: typeof turn.lastSeq === 'number' ? turn.lastSeq : 0,
    });
  }
  return { turns, revision: typeof raw.revision === 'number' ? raw.revision : 0 };
}

/** The parented tree page for one thread, built from the recorded wire. */
export function wireTreePage(wire: LayerWireState, threadId: string): Record<string, unknown> {
  const nodes: Array<Record<string, unknown>> = [];
  const turns = wire.turns.filter((turn) => turn.threadId === threadId);
  for (const turn of turns) {
    const createdAt = '2026-12-25T00:00:00.000Z';
    if (turn.user !== null && typeof turn.user.id === 'string') {
      nodes.push({
        node_id: turn.user.id,
        parent_id: turn.userParentId,
        ordinal: String(nodes.length + 1),
        kind: 'user',
        run_id: turn.runId,
        payload: { version: 1, messages: [turn.user] },
        created_at: createdAt,
      });
    }
    const adopted = turn.terminal && typeof turn.textMessageId === 'string';
    if (adopted) {
      const messages: Array<Record<string, unknown>> = [
        { id: turn.textMessageId, role: 'assistant', content: turn.text },
      ];
      if (turn.images.length > 0) {
        messages.push({
          id: `${turn.textMessageId}:image`,
          role: 'activity',
          activityType: 'anywear.image',
          content: { version: 1, images: turn.images },
        });
      }
      nodes.push({
        node_id: turn.textMessageId,
        parent_id: turn.user !== null && typeof turn.user.id === 'string'
          ? turn.user.id
          : turn.parentUserId,
        ordinal: String(nodes.length + 1),
        kind: 'assistant',
        run_id: turn.runId,
        payload: {
          version: 1,
          messages,
          status: turn.status === 'failed'
            ? { type: 'incomplete', reason: 'error' }
            : turn.status === 'cancelled'
              ? { type: 'incomplete', reason: 'cancelled' }
              : { type: 'complete', reason: 'unknown' },
        },
        created_at: createdAt,
      });
    }
  }
  const headId = nodes.length === 0 ? null : String(nodes[nodes.length - 1]!.node_id);
  const active = [...turns].reverse().find((turn) => !turn.terminal);
  return {
    thread_id: threadId,
    snapshot_ordinal: String(nodes.length),
    head_id: headId,
    nodes,
    next_cursor: null,
    resume: active === undefined
      ? null
      : { run_id: active.runId, status: active.status, last_event_seq: active.lastSeq },
  };
}

function sse(events: readonly Record<string, unknown>[]): string {
  return events.map((payload) => `data: ${JSON.stringify(payload)}\n\n`).join('');
}

/**
 * Browser-only layer harness for specs that exercise the summoned layer. It
 * makes the signed-in Workbench capability-enabled, seeds one server-backed
 * thread so the shared summoned-layer conversation runtime mounts with that
 * thread selected, and answers the parented tree read from the wire the spec's
 * own `/chat` stream produced.
 *
 * Register this BEFORE the spec's own mock routes: Playwright resolves routes
 * last-registered-first, so the spec's `/chat` handlers keep precedence.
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
  await page.route(new RegExp(`/chat/threads/${seed.threadId}/tree(\\?.*)?$`), async (route) => {
    const wire = await readWire(page);
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(wireTreePage(wire, seed.threadId)),
    });
  });
  await page.route(/\/chat\/runs\/[^/]+\/events(\?.*)?$/, async (route) => {
    const url = new URL(route.request().url());
    const runId = decodeURIComponent(/\/chat\/runs\/([^/]+)\/events/.exec(url.pathname)?.[1] ?? '');
    const afterSeq = Number(url.searchParams.get('after_seq') ?? '0');
    const wire = await readWire(page);
    const turn = wire.turns.find((candidate) => candidate.runId === runId);
    if (turn === undefined) {
      return route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: 'not_found' }) });
    }
    const accept = route.request().headers().accept ?? '';
    const stored = turn.events.map((entry) => entry.payload);
    if (accept.includes('text/event-stream')) {
      const delivered = turn.events
        .filter((entry) => entry.seq > afterSeq)
        .map((entry) => entry.payload);
      void stored;
      return route.fulfill({
        status: 200,
        contentType: 'text/event-stream',
        body: sse(delivered),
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
 * Waits until the stored-tree reads have no request still in flight. The
 * native runtime no longer rebuilds the repository after settlement, so this
 * is only a network-idle settle for tests that measured during the old rebuild.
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
