// The parented thread-tree history read (native thread-tree contract §3.3).
//
// `GET /chat/threads/{threadId}/tree` replaces the retired linear `/messages`
// projection. Every node is one durable turn record: a user node carries the
// admitted AG-UI user message; an assistant node groups the AG-UI wire records
// of one folded reply and carries the terminal `status` the runtime's converter
// cannot restore on its own.

/** The one pagination limit the tree route accepts. */
export const THREAD_TREE_PAGE_LIMIT = 100;

/** The terminal status the server stores on an assistant node. */
export type TreeAssistantStatus =
  | { readonly type: 'complete'; readonly reason?: 'unknown' | 'stop' }
  | { readonly type: 'incomplete'; readonly reason: 'cancelled' | 'error'; readonly error?: string };

/** One stored node's payload: server-neutral AG-UI wire records. */
export interface TreePayload {
  readonly version: 1;
  readonly messages: readonly unknown[];
  readonly status?: TreeAssistantStatus;
}

/** One `chat.thread_nodes` row as the HTTP read returns it. */
export interface ThreadTreeNode {
  readonly nodeId: string;
  readonly parentId: string | null;
  readonly ordinal: string;
  readonly kind: 'user' | 'assistant';
  readonly runId: string;
  readonly payload: TreePayload;
  readonly createdAt: string | null;
}

/** The active run a fresh tree read can resume. */
export interface TreeResume {
  readonly runId: string;
  readonly status: string;
  readonly lastEventSeq: number;
}

/** One page of the tree read. */
export interface ThreadTreePage {
  readonly threadId: string;
  readonly snapshotOrdinal: string;
  readonly headId: string | null;
  readonly nodes: readonly ThreadTreeNode[];
  readonly nextCursor: string | null;
  readonly resume: TreeResume | null;
}

/** A refused tree read; `code` is the server's `error` member when it named one. */
export class TreeReadError extends Error {
  readonly status: number;
  readonly code: string | null;

  constructor(status: number, code: string | null) {
    super(`The conversation tree read failed (${status}${code === null ? '' : ` ${code}`})`);
    this.name = 'TreeReadError';
    this.status = status;
    this.code = code;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function decimalString(value: unknown): string | null {
  if (typeof value === 'string' && /^(?:0|[1-9][0-9]*)$/.test(value)) return value;
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return String(value);
  return null;
}

/** The tree read path for one thread and one opaque cursor. */
export function threadTreePath(
  threadId: string,
  after: string | null = null,
  limit: number = THREAD_TREE_PAGE_LIMIT,
): string {
  const bounded = Number.isSafeInteger(limit) ? Math.min(Math.max(limit, 1), 100) : THREAD_TREE_PAGE_LIMIT;
  const query = new URLSearchParams();
  if (after !== null && after !== '') query.set('after', after);
  query.set('limit', String(bounded));
  return `/chat/threads/${encodeURIComponent(threadId)}/tree?${query.toString()}`;
}

function parseStatus(value: unknown): TreeAssistantStatus | undefined {
  if (!isRecord(value) || typeof value.type !== 'string') return undefined;
  if (value.type === 'complete') {
    return value.reason === 'stop'
      ? { type: 'complete', reason: 'stop' }
      : { type: 'complete', reason: 'unknown' };
  }
  if (value.type === 'incomplete' && (value.reason === 'cancelled' || value.reason === 'error')) {
    return {
      type: 'incomplete',
      reason: value.reason,
      ...(typeof value.error === 'string' ? { error: value.error } : {}),
    };
  }
  return undefined;
}

/** Parses one node, or throws when the server payload breaks the tree contract. */
function parseNode(value: unknown): ThreadTreeNode {
  if (!isRecord(value)) throw new Error('A tree node is not an object');
  const nodeId = nonEmptyString(value.node_id);
  const ordinal = decimalString(value.ordinal);
  const kind = value.kind === 'user' || value.kind === 'assistant' ? value.kind : null;
  const runId = nonEmptyString(value.run_id);
  const payload = value.payload;
  if (nodeId === null || ordinal === null || kind === null || runId === null || !isRecord(payload)) {
    throw new Error('A tree node is missing its identity, ordinal, kind, run or payload');
  }
  const parentId = value.parent_id === null || value.parent_id === undefined
    ? null
    : nonEmptyString(value.parent_id);
  if (value.parent_id !== null && value.parent_id !== undefined && parentId === null) {
    throw new Error('A tree node has an invalid parent id');
  }
  if (parentId === nodeId) throw new Error('A tree node cannot be its own parent');
  if (payload.version !== 1 || !Array.isArray(payload.messages)) {
    throw new Error('A tree node payload is not version 1 AG-UI wire records');
  }
  const status = parseStatus(payload.status);
  if (kind === 'assistant' && status === undefined) {
    throw new Error('An assistant tree node carries no terminal status');
  }
  const createdAt = typeof value.created_at === 'string' ? value.created_at : null;
  return {
    nodeId,
    parentId,
    ordinal,
    kind,
    runId,
    payload: {
      version: 1,
      messages: payload.messages,
      ...(kind === 'assistant' && status !== undefined ? { status } : {}),
    },
    createdAt,
  };
}

function parseResume(value: unknown): TreeResume | null {
  if (!isRecord(value)) return null;
  const runId = nonEmptyString(value.run_id);
  const status = nonEmptyString(value.status);
  if (runId === null || status === null) return null;
  const lastSeq = value.last_event_seq;
  return {
    runId,
    status,
    lastEventSeq: typeof lastSeq === 'number' && Number.isSafeInteger(lastSeq) && lastSeq >= 0 ? lastSeq : 0,
  };
}

/** Parses one tree page defensively; malformed nodes fail rather than being guessed. */
export function parseThreadTreePage(body: unknown, fallbackThreadId = ''): ThreadTreePage {
  if (!isRecord(body)) throw new Error('The conversation tree page is not a JSON object');
  if (!Array.isArray(body.nodes)) throw new Error('The conversation tree page carries no nodes array');
  const snapshotOrdinal = decimalString(body.snapshot_ordinal) ?? '0';
  const headId = body.head_id === null || body.head_id === undefined ? null : nonEmptyString(body.head_id);
  if (body.head_id !== null && body.head_id !== undefined && headId === null) {
    throw new Error('The conversation tree page has an invalid head id');
  }
  return {
    threadId: nonEmptyString(body.thread_id) ?? fallbackThreadId,
    snapshotOrdinal,
    headId,
    nodes: body.nodes.map(parseNode),
    nextCursor: typeof body.next_cursor === 'string' && body.next_cursor !== '' ? body.next_cursor : null,
    resume: parseResume(body.resume),
  };
}

/** Orders nodes by the server's per-thread ordinal (decimal string, bigint-safe). */
export function compareOrdinal(left: string, right: string): number {
  const a = BigInt(left);
  const b = BigInt(right);
  return a < b ? -1 : a > b ? 1 : 0;
}
