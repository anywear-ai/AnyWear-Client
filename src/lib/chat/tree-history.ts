import { fromAgUiMessages, fromAgUiSnapshotMessages } from '@assistant-ui/react-ag-ui';
import {
  fromThreadMessageLike,
  type ExportedMessageRepository,
  type MessageStatus,
  type ThreadHistoryAdapter,
  type ThreadMessage,
  type ThreadMessageLike,
} from '@assistant-ui/react';
import type { Message } from '@ag-ui/client';

import { CLIENT_VERSION_HEADER } from '../client-version';
import { hydrateMessageImages, withUnavailableUserImages } from './history';
import type { ChatImageUrlLookup } from './image-service';
import {
  compareOrdinal,
  parseThreadTreePage,
  threadTreePath,
  TreeReadError,
  type ThreadTreeNode,
  type ThreadTreePage,
  type TreeResume,
} from './tree';

// The pinned official converter restores content, parts and the metadata it
// supports from AG-UI wire records; it cannot restore the native message's
// `status` (assistant nodes store it beside `messages`) or a real `createdAt`.
// The adapter binds each converted node back to its durable identity and then
// leaves every write to the server: append/update/delete are no-ops, so the
// runtime never keeps a second local authority copy of the tree.

/** Fixed epoch used when a node carries no valid ISO `created_at`. */
export const TREE_EPOCH = new Date(0);

export interface TreeHistoryDependencies {
  /** The Agent origin, without a trailing slash. */
  readonly baseUrl: string;
  /** This compiled Client's announced version, sent on every tree read. */
  readonly clientVersion: number;
  /** The selected conversation's lowercase UUID. */
  readonly getThreadId: () => string;
  /** Resolves the Cognito access token for one request. */
  readonly getAuthToken: () => Promise<string>;
  /** Injectable transport; defaults to the platform fetch. */
  readonly fetch?: (url: string, init: RequestInit) => Promise<Response>;
  /** The current show-thinking preference, matching the live runtime option. */
  readonly getShowThinking: () => boolean;
  /** Resolves referenced user images to signed display URLs (memory-only). */
  readonly resolveImages?: (imageIds: readonly string[]) => Promise<ChatImageUrlLookup>;
  /** A 404 tree read: the selected conversation is gone. */
  readonly onNotFound?: () => void;
  /**
   * Whether the selected thread id can already have server history. A
   * client-minted New-chat draft returns false: the Agent answers its unknown
   * thread id with 404, which is an empty conversation, not a vanished one.
   * Absent means an existing conversation (a 404 reports the missing thread).
   */
  readonly hasConversation?: () => boolean;
  /** The first page's active-run resume, when the tree names one. */
  readonly onResume?: (resume: TreeResume | null) => void;
}

/** The converted repository plus the resume binding from the first page. */
export interface LoadedThreadTree {
  readonly threadId: string;
  readonly headId: string | null;
  readonly resume: TreeResume | null;
  readonly repository: ExportedMessageRepository;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validDate(value: string | null): Date {
  if (value === null) return TREE_EPOCH;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed) : TREE_EPOCH;
}

function nativeStatusOf(node: ThreadTreeNode): MessageStatus | undefined {
  return node.kind === 'assistant'
    ? node.payload.status as MessageStatus | undefined
    : undefined;
}

/**
 * The child-run parent links the Agent stores on an owning assistant record:
 * `metadata.custom.agui.subagentParentToolCallIds = { [subagentRunId]: parentToolCallId }`.
 * Only non-empty string values are links; anything malformed is ignored.
 */
function subagentParentLinksOf(messages: readonly unknown[]): Map<string, string> {
  const links = new Map<string, string>();
  for (const record of messages) {
    if (!isRecord(record) || !isRecord(record.metadata)) continue;
    const custom = record.metadata.custom;
    if (!isRecord(custom)) continue;
    const agui = custom.agui;
    if (!isRecord(agui)) continue;
    const stored = agui.subagentParentToolCallIds;
    if (!isRecord(stored)) continue;
    for (const [runId, parentToolCallId] of Object.entries(stored)) {
      if (runId === '' || typeof parentToolCallId !== 'string' || parentToolCallId === '') continue;
      links.set(runId, parentToolCallId);
    }
  }
  return links;
}

/**
 * Converts one tree node with the pinned official converter using the live
 * runtime's join/show-thinking options. One node yields exactly one native
 * message; the durable node id, real Date and explicit terminal status are
 * applied after conversion because the converter restores none of them.
 *
 * A delegated reply's node also carries its child-scoped AG-UI records
 * (`subagentRunId`) and the parent links the Agent encoded on the owning
 * record. `fromAgUiMessages` has no parent map and drops those records, so the
 * same pinned package's `fromAgUiSnapshotMessages(messages, options, links)`
 * is used when the payload names at least one link; that nests the child
 * transcript under the root `task` tool-call part, which is what the official
 * TaskCard renders. Without links the plain pinned `fromAgUiMessages` path is
 * unchanged.
 */
export function convertTreeNode(
  node: ThreadTreeNode,
  options: { readonly showThinking: boolean; readonly unavailable?: ReadonlySet<string> },
): ThreadMessage {
  const conversionOptions = {
    showThinking: options.showThinking,
    joinAdjacentAssistantMessages: true,
  };
  const parentLinks = subagentParentLinksOf(node.payload.messages);
  const converted = parentLinks.size === 0
    ? fromAgUiMessages(node.payload.messages, conversionOptions)
    : fromAgUiSnapshotMessages(node.payload.messages, conversionOptions, parentLinks);
  if (converted.length !== 1) {
    throw new Error(
      `Tree node ${node.nodeId} converted to ${converted.length} native messages instead of one`,
    );
  }
  const raw = converted[0];
  if (raw.role !== node.kind) {
    throw new Error(`Tree node ${node.nodeId} converted to role ${raw.role}, expected ${node.kind}`);
  }
  const placed = options.unavailable === undefined
    ? [raw]
    : withUnavailableUserImages([raw], options.unavailable);
  const like = placed[0] as ThreadMessageLike;
  const createdAt = validDate(node.createdAt);
  const status = nativeStatusOf(node);
  const messageLike: ThreadMessageLike = {
    ...like,
    id: node.nodeId,
    createdAt,
    ...(status === undefined ? {} : { status }),
  };
  return fromThreadMessageLike(
    messageLike,
    node.nodeId,
    status ?? { type: 'complete', reason: 'unknown' },
  );
}

async function readTreeBody(response: Response): Promise<{ code: string | null; body: unknown }> {
  let body: unknown;
  try {
    body = await response.clone().json();
  } catch {
    body = undefined;
  }
  return {
    code: isRecord(body) && typeof body.error === 'string' ? body.error : null,
    body,
  };
}

/**
 * Pages `GET /chat/threads/{threadId}/tree` until `next_cursor` is null and
 * returns one `ExportedMessageRepository` in ascending ordinal. A stale cursor
 * (`400 invalid_tree_cursor`) is discarded for exactly one fresh load.
 */
export async function loadThreadTree(deps: TreeHistoryDependencies): Promise<LoadedThreadTree> {
  const threadId = deps.getThreadId();
  const transport = deps.fetch ?? ((url: string, init: RequestInit) => fetch(url, init));
  const url = (path: string): string => `${deps.baseUrl.replace(/\/$/, '')}${path}`;
  const token = await deps.getAuthToken();
  const headers = {
    Authorization: `Bearer ${token}`,
    [CLIENT_VERSION_HEADER]: String(deps.clientVersion),
    Accept: 'application/json',
  };

  {
    const nodes: ThreadTreeNode[] = [];
    let headId: string | null = null;
    let resume: TreeResume | null = null;
    let after: string | null = null;
    let restarted = false;
    let firstPage = true;
    for (;;) {
      const response = await transport(url(threadTreePath(threadId, after)), {
        method: 'GET',
        headers,
      });
      if (!response.ok) {
        const { code } = await readTreeBody(response);
        if (response.status === 400 && code === 'invalid_tree_cursor' && after !== null && !restarted) {
          // Discard the cursor and every page read under it; start once fresh.
          restarted = true;
          nodes.length = 0;
          headId = null;
          resume = null;
          after = null;
          firstPage = true;
          continue;
        }
        if (response.status === 404) {
          // A New-chat draft is a client-minted id the server has never seen;
          // its 404 is the empty repository, never a vanished conversation.
          // A persisted thread's 404 still reports the missing conversation.
          if (deps.hasConversation !== undefined && !deps.hasConversation()) {
            deps.onResume?.(null);
            return {
              threadId,
              headId: null,
              resume: null,
              repository: { headId: null, messages: [] },
            };
          }
          deps.onNotFound?.();
        }
        throw new TreeReadError(response.status, code);
      }
      let page: ThreadTreePage;
      try {
        page = parseThreadTreePage(await response.json(), threadId);
      } catch (error) {
        if (error instanceof TreeReadError) throw error;
        throw new Error(
          `The conversation tree page was not readable: ${error instanceof Error ? error.message : String(error)}`,
          { cause: error },
        );
      }
      if (firstPage) {
        headId = page.headId;
        resume = page.resume;
        firstPage = false;
      }
      nodes.push(...page.nodes);
      if (page.nextCursor === null) break;
      if (page.nextCursor === after) throw new Error('The conversation tree cursor did not advance');
      after = page.nextCursor;
    }

    const ordered = [...nodes].sort((left, right) => compareOrdinal(left.ordinal, right.ordinal));
    const rawMessages = ordered.flatMap((node) => node.payload.messages) as readonly Message[];
    let unavailable: ReadonlySet<string> | undefined;
    if (deps.resolveImages !== undefined && rawMessages.length > 0) {
      const hydrated = await hydrateMessageImages(rawMessages, deps.resolveImages);
      if (hydrated.unavailable.size > 0) unavailable = hydrated.unavailable;
    }
    const messages = ordered.map((node) => ({
      parentId: node.parentId,
      message: convertTreeNode(node, {
        showThinking: deps.getShowThinking(),
        ...(unavailable === undefined ? {} : { unavailable }),
      }),
    }));
    deps.onResume?.(resume);
    return {
      threadId,
      headId,
      resume,
      repository: { headId, messages },
    };
  }
}

/**
 * The official `ThreadHistoryAdapter`: it hydrates the stored tree once and
 * makes no local writes. Server-admitted commands and terminal settlement are
 * the only persisted writers; the adapter sends no second write.
 */
export function createTreeHistoryAdapter(deps: TreeHistoryDependencies): ThreadHistoryAdapter {
  return {
    load: async () => {
      const tree = await loadThreadTree(deps);
      return {
        messages: tree.repository.messages,
        headId: tree.repository.headId,
        ...(tree.resume === null ? {} : { unstable_resume: true }),
      };
    },
    append: async () => undefined,
    update: async () => undefined,
    delete: async () => undefined,
  };
}
