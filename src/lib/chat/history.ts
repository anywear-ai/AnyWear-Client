import type { Message } from '@ag-ui/client';

import { chatImageUrlCache, type ImageUrlCache } from './image-url-cache';
import { imageIdFromRef } from './image-limits';
import type { ChatImageUrlLookup } from './image-service';

// Conversation-wide history assembly (#500).
//
// `GET /chat/threads/{threadId}/messages` pages the owner-scoped conversation
// across every run. The page drops the active durable run's entries (its own
// journal/snapshot read supplies them), converts the remaining AG-UI messages
// with the official `fromAgUiMessages`, and hydrates the stable image references
// through `POST /images/urls`. Signed display URLs live only in the page's
// memory — never in the journal, the stored chat pointer or localStorage.

/**
 * The app-owned data-part name for a user-message image the Service could not
 * sign. The history assembly replaces the unresolved attachment with this part
 * so an official `useAssistantDataUI` renderer shows an explicit "Image
 * unavailable" + Retry state instead of a broken attachment tile.
 */
export const ANYWEAR_USER_IMAGE_DATA_PART = 'anywear.user-image';

/** The payload of one {@link ANYWEAR_USER_IMAGE_DATA_PART} part. */
export interface AnywearUserImagePlaceholder {
  readonly imageId: string;
}

/** One history entry as the Agent read returns it: the run that owns the message. */
export interface ThreadHistoryEntry {
  readonly runId: string;
  readonly message: Message;
  /**
   * #528 Option B: the canonical admitted user-occurrence identity. Every
   * canonical user entry (text-only or image-bearing) exposes it; the Edit
   * action targets this value only.
   */
  readonly occurrenceId?: string | null;
}

/** What the server allows the conversation to do right now (#528). */
export interface ThreadHistoryOperations {
  readonly send: boolean;
  readonly edit: boolean;
  readonly retry: boolean;
}

/** The conservative answer when a server does not advertise operations. */
export const NO_HISTORY_OPERATIONS: ThreadHistoryOperations = Object.freeze({
  send: true,
  edit: false,
  retry: false,
});

/** One parsed page of the conversation-wide history read. */
export interface ThreadHistoryPage {
  readonly threadId: string;
  readonly entries: readonly ThreadHistoryEntry[];
  readonly nextCursor: string | null;
  /** The conversation's opaque `transcript_revision` decimal string. */
  readonly transcriptRevision: string | null;
  /** Server-advertised availability of send/edit/retry. */
  readonly operations: ThreadHistoryOperations | null;
}

/** A failed history read, with the HTTP status and error code the Agent named. */
export class HistoryReadError extends Error {
  readonly status: number;
  readonly code: string | null;
  /** `409 revision_conflict` carries the current transcript revision. */
  readonly transcriptRevision: string | null;

  constructor(status: number, code: string | null = null, transcriptRevision: string | null = null) {
    super(`The conversation history read failed with status ${status}${code === null ? '' : ` (${code})`}`);
    this.name = 'HistoryReadError';
    this.status = status;
    this.code = code;
    this.transcriptRevision = transcriptRevision;
  }
}

/** The path of the owner-scoped conversation history read. */
export function historyPath(threadId: string, after?: string | null, limit = 100): string {
  const params = new URLSearchParams({ limit: String(limit) });
  if (typeof after === 'string' && after !== '') params.set('after', after);
  return `/chat/threads/${encodeURIComponent(threadId)}/messages?${params.toString()}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function revisionText(value: unknown): string | null {
  if (typeof value === 'string' && /^(?:0|[1-9][0-9]*)$/.test(value)) return value;
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return String(value);
  return null;
}

function parseOperations(value: unknown): ThreadHistoryOperations | null {
  if (!isRecord(value)) return null;
  if (typeof value.send !== 'boolean' || typeof value.edit !== 'boolean' || typeof value.retry !== 'boolean') {
    return null;
  }
  return { send: value.send, edit: value.edit, retry: value.retry };
}

/** Parses one page defensively; malformed entries are skipped, never trusted. */
export function parseThreadHistoryPage(body: unknown, fallbackThreadId = ''): ThreadHistoryPage {
  if (!isRecord(body) || !Array.isArray(body.messages)) {
    throw new Error('The conversation history page is not a JSON object');
  }
  const entries: ThreadHistoryEntry[] = [];
  for (const raw of body.messages) {
    if (!isRecord(raw)) continue;
    const runId = typeof raw.run_id === 'string' ? raw.run_id : '';
    const message = raw.message;
    if (runId === '' || !isRecord(message)) continue;
    if (typeof message.role !== 'string' || typeof message.id !== 'string') continue;
    const occurrenceId = typeof raw.occurrence_id === 'string' && raw.occurrence_id !== ''
      ? raw.occurrence_id
      : null;
    entries.push({
      runId,
      message: message as unknown as Message,
      ...(occurrenceId === null ? {} : { occurrenceId }),
    });
  }
  const nextCursor = typeof body.next_cursor === 'string' && body.next_cursor !== '' ? body.next_cursor : null;
  return {
    threadId: typeof body.thread_id === 'string' ? body.thread_id : fallbackThreadId,
    entries: dedupeThreadHistoryEntries(entries),
    nextCursor,
    transcriptRevision: revisionText(body.transcript_revision),
    operations: parseOperations(body.operations),
  };
}

/** The identity of one history message across pages and reloads. */
export function historyEntryKey(entry: ThreadHistoryEntry): string {
  return `${entry.runId}\u0000${entry.message.id}`;
}

/**
 * Keeps the first occurrence of each `(run_id, message.id)` pair and each
 * canonical `occurrence_id`, in page order. Never dedupes by content.
 */
export function dedupeThreadHistoryEntries(entries: readonly ThreadHistoryEntry[]): ThreadHistoryEntry[] {
  const seen = new Set<string>();
  const seenOccurrences = new Set<string>();
  const kept: ThreadHistoryEntry[] = [];
  for (const entry of entries) {
    const key = historyEntryKey(entry);
    if (seen.has(key)) continue;
    if (typeof entry.occurrenceId === 'string' && entry.occurrenceId !== '') {
      if (seenOccurrences.has(entry.occurrenceId)) continue;
      seenOccurrences.add(entry.occurrenceId);
    }
    seen.add(key);
    kept.push(entry);
  }
  return kept;
}

/** Drops the messages of the run the current journal/snapshot rebuild supplies. */
export function historyEntriesExcludingRun(
  entries: readonly ThreadHistoryEntry[],
  currentRunId: string | null,
): ThreadHistoryEntry[] {
  if (currentRunId === null) return dedupeThreadHistoryEntries(entries);
  return dedupeThreadHistoryEntries(entries.filter((entry) => entry.runId !== currentRunId));
}

export interface HydratedMessageImages {
  /** The messages with their user-message image sources pointed at fresh signed URLs. */
  readonly messages: readonly Message[];
  /** The imageIds the Service could not sign; the renderer owns their placeholder. */
  readonly unavailable: ReadonlySet<string>;
}

function imageIdOfPart(part: unknown): string | null {
  if (!isRecord(part) || part.type !== 'image') return null;
  const metadata = isRecord(part.metadata) ? part.metadata : undefined;
  const anywear = metadata !== undefined && isRecord(metadata.anywear) ? metadata.anywear : undefined;
  if (typeof anywear?.imageId === 'string' && anywear.imageId !== '') return anywear.imageId;
  const source = isRecord(part.source) ? part.source : undefined;
  if (source !== undefined && source.type === 'url') return imageIdFromRef(source.value);
  return null;
}

/** Every imageId an AG-UI message references, in first-seen order. */
export function imageIdsInMessages(messages: readonly Message[]): string[] {
  const ids: string[] = [];
  const add = (id: string | null): void => {
    if (id !== null && !ids.includes(id)) ids.push(id);
  };
  for (const raw of messages) {
    const message = raw as unknown;
    if (!isRecord(message)) continue;
    if (message.role === 'user' && Array.isArray(message.content)) {
      for (const part of message.content) add(imageIdOfPart(part));
    }
    if (message.role === 'activity' && message.activityType === 'anywear.image' && isRecord(message.content)
      && Array.isArray(message.content.images)) {
      for (const image of message.content.images) {
        if (isRecord(image) && typeof image.imageId === 'string' && image.imageId !== '') add(image.imageId);
      }
    }
  }
  return ids;
}

/**
 * Resolves every referenced imageId through the supplied lookup (populating the
 * memory cache) and rewrites user-message ImagePart sources to fresh signed
 * display URLs. Assistant activity refs stay references: the renderer resolves
 * those at paint time from the same cache.
 */
export async function hydrateMessageImages(
  messages: readonly Message[],
  resolve: (imageIds: readonly string[]) => Promise<ChatImageUrlLookup>,
  cache: ImageUrlCache = chatImageUrlCache,
): Promise<HydratedMessageImages> {
  const ids = imageIdsInMessages(messages);
  const missing = ids.filter((id) => cache.get(id) === undefined);
  if (missing.length > 0) {
    try {
      const resolved = await resolve(missing);
      for (const id of missing) {
        const entry = resolved.get(id) ?? { status: 'unavailable' as const };
        if (entry.status === 'ok') cache.set(id, entry.url);
        else cache.delete(id);
      }
    } catch {
      for (const id of missing) cache.delete(id);
    }
  }
  const unavailable = new Set<string>();
  for (const id of ids) if (cache.get(id) === undefined) unavailable.add(id);

  const hydrated = messages.map((raw) => {
    const message = raw as unknown;
    if (!isRecord(message) || message.role !== 'user' || !Array.isArray(message.content)) return raw;
    let changed = false;
    const content = message.content.map((part) => {
      const imageId = imageIdOfPart(part);
      if (imageId === null || !isRecord(part) || !isRecord(part.source) || part.source.type !== 'url') return part;
      const url = cache.get(imageId);
      if (url === undefined || part.source.value === url) return part;
      changed = true;
      return { ...part, source: { ...part.source, value: url } };
    });
    return changed ? ({ ...message, content } as unknown as Message) : raw;
  });
  return { messages: hydrated, unavailable };
}

/** The imageId a single part source refers to; exported for the renderer's own resolution. */
export function imageIdOfAgUiImagePart(part: unknown): string | null {
  return imageIdOfPart(part);
}

/**
 * Rewrites the stable `anywear-image:<imageId>` source refs of a live
 * `MESSAGES_SNAPSHOT` into fresh signed display URLs from the memory-only cache.
 *
 * The Agent's park snapshot imports through the official AG-UI runtime
 * (`importMessagesSnapshot`), which turns the admitted user message's ImagePart
 * into an attachment without resolving its durable ref. This synchronous
 * pre-import rewrite (the attachment adapter cached the signed URL when it
 * uploaded the image, and every cold read hydrated it) keeps the user's bubble
 * on a usable URL while parked. References without a resolved URL are left
 * untouched; the renderer/cold-read path re-signs them.
 */
export function hydrateSnapshotImageRefs(
  messages: readonly unknown[],
  cache: ImageUrlCache = chatImageUrlCache,
): readonly unknown[] {
  let changedAny = false;
  const rewritten = messages.map((raw) => {
    if (!isRecord(raw) || raw.role !== 'user' || !Array.isArray(raw.content)) return raw;
    let changed = false;
    const content = raw.content.map((part) => {
      if (!isRecord(part) || part.type !== 'image' || !isRecord(part.source)) return part;
      if (part.source.type !== 'url') return part;
      const imageId = imageIdFromRef(part.source.value);
      if (imageId === null) return part;
      const url = cache.get(imageId);
      if (url === undefined) return part;
      changed = true;
      return { ...part, source: { ...part.source, value: url } };
    });
    if (!changed) return raw;
    changedAny = true;
    return { ...raw, content };
  });
  return changedAny ? rewritten : messages;
}
