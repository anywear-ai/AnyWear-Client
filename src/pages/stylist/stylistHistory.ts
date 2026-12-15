import type { Message } from '@ag-ui/client';
import type { ThreadMessageLike } from '@assistant-ui/react';
import { fromAgUiMessages } from '@assistant-ui/react-ag-ui';

import {
  ANYWEAR_USER_IMAGE_DATA_PART,
  historyEntriesExcludingRun,
  hydrateMessageImages,
  type AnywearUserImagePlaceholder,
  type ThreadHistoryEntry,
} from '../../lib/chat/history';
import type { ChatImageUrlLookup } from '../../lib/chat/image-service';
import { imageIdFromRef } from '../../lib/chat/image-limits';
import { settleUnattachedActionState } from '../../lib/chat/local-history';

export type StylistThreadMessage = ReturnType<typeof fromAgUiMessages>[number];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The imageIds an official converted user attachment carries. */
function attachmentImageIds(attachment: unknown): string[] {
  if (!isRecord(attachment) || !Array.isArray(attachment.content)) return [];
  const ids: string[] = [];
  for (const part of attachment.content) {
    if (!isRecord(part) || part.type !== 'image') continue;
    const provider = isRecord(part.providerMetadata) ? part.providerMetadata : undefined;
    const agui = provider !== undefined && isRecord(provider.agui) ? provider.agui : undefined;
    const anywear = agui !== undefined && isRecord(agui.anywear) ? agui.anywear : undefined;
    if (typeof anywear?.imageId === 'string' && anywear.imageId !== '') ids.push(anywear.imageId);
    else if (typeof part.image === 'string') {
      const imageId = imageIdFromRef(part.image);
      if (imageId !== null) ids.push(imageId);
    }
  }
  return ids;
}

/**
 * The user-message image refs a live thread still carries as the durable
 * `anywear-image:<imageId>` source. On the live parked `MESSAGES_SNAPSHOT`
 * import path the pinned runtime turns an uncached image part into an ordinary
 * attachment with that non-loadable source; the page reconciles those
 * attachments into `anywear.user-image` placeholders as soon as the thread
 * store changes (before React paints the imported message).
 */
export function unresolvedUserImageIds(messages: readonly unknown[]): Set<string> {
  const ids = new Set<string>();
  for (const raw of messages) {
    if (!isRecord(raw) || raw.role !== 'user') continue;
    if (Array.isArray(raw.attachments)) {
      for (const attachment of raw.attachments) {
        if (!isRecord(attachment) || !Array.isArray(attachment.content)) continue;
        for (const part of attachment.content) {
          if (!isRecord(part) || part.type !== 'image' || typeof part.image !== 'string') continue;
          const imageId = imageIdFromRef(part.image);
          if (imageId !== null) ids.add(imageId);
        }
      }
    }
    if (Array.isArray(raw.content)) {
      for (const part of raw.content) {
        if (!isRecord(part) || part.type !== 'image' || typeof part.image !== 'string') continue;
        const imageId = imageIdFromRef(part.image);
        if (imageId !== null) ids.add(imageId);
      }
    }
  }
  return ids;
}

/**
 * Replaces a user-message attachment the Service could not sign with the
 * app-owned `anywear.user-image` data part (rendered by
 * `AnywearUserImagePlaceholder`: explicit "Image unavailable" + Retry).
 *
 * The message text and every other image part stay untouched; only the failed
 * image's attachment is removed from the official attachment tile list. The
 * payload carries the stable `imageId` only — never a signed URL or bytes.
 */
export function withUnavailableUserImages(
  messages: readonly StylistThreadMessage[],
  unavailable: ReadonlySet<string>,
): readonly StylistThreadMessage[] {
  if (unavailable.size === 0) return messages;
  let changedAny = false;
  const transformed = messages.map((raw) => {
    if (!isRecord(raw) || raw.role !== 'user' || !Array.isArray(raw.attachments)) return raw;
    const lost: string[] = [];
    const kept: unknown[] = [];
    for (const attachment of raw.attachments) {
      const ids = attachmentImageIds(attachment);
      const failed = ids.filter((imageId) => unavailable.has(imageId));
      if (failed.length > 0) lost.push(...failed);
      else kept.push(attachment);
    }
    if (lost.length === 0) return raw;
    changedAny = true;
    const placeholders = [...new Set(lost)].map((imageId) => ({
      type: 'data',
      name: ANYWEAR_USER_IMAGE_DATA_PART,
      data: { imageId } satisfies AnywearUserImagePlaceholder,
    }));
    const content = raw.content;
    const nextContent = typeof content === 'string'
      ? [...(content === '' ? [] : [{ type: 'text', text: content }]), ...placeholders]
      : [...(Array.isArray(content) ? content : []), ...placeholders];
    return {
      ...raw,
      content: nextContent,
      ...(kept.length > 0 ? { attachments: kept } : { attachments: undefined }),
    };
  });
  return changedAny ? transformed as unknown as StylistThreadMessage[] : messages;
}

/**
 * Merges a freshly converted history projection into the live thread by
 * `(role, id)`: an incoming message replaces its existing counterpart in place
 * and a new one is appended. Everything the existing thread holds that the
 * projection does not name — earlier runs and the user's just-sent message —
 * stays where it is. This is the warm-repaint rule for #500: a cold read never
 * replaces the whole conversation with a suffix-only projection.
 */
export function mergeThreadMessages(
  existing: readonly ThreadMessageLike[],
  incoming: readonly ThreadMessageLike[],
): ThreadMessageLike[] {
  const merged = [...existing];
  for (const message of incoming) {
    const candidate = message as { id?: unknown; role?: unknown };
    const index = merged.findIndex((item) => {
      const current = item as { id?: unknown; role?: unknown };
      return current.id === candidate.id && current.role === candidate.role;
    });
    if (index >= 0) merged[index] = message;
    else merged.push(message);
  }
  return merged;
}

export interface ConversationHistoryInput {
  /** Every page of `GET /chat/threads/{threadId}/messages`, in order. */
  readonly historyEntries: readonly ThreadHistoryEntry[];
  /** The durable run the current journal/snapshot rebuild supplies (excluded from history). */
  readonly currentRunId: string | null;
  /** The current run's AG-UI messages (parked snapshot or settled journal fold). */
  readonly currentMessages: readonly unknown[];
  /** Applies the Client-side authoritative interrupt metadata to the hydrated current messages. */
  readonly prepareCurrent?: (messages: readonly Message[]) => readonly unknown[];
  readonly showThinking: boolean;
  readonly resolveImages: (imageIds: readonly string[]) => Promise<ChatImageUrlLookup>;
}

/**
 * Builds the conversation-wide official thread history:
 *
 *   1. drop every history entry of the current durable run;
 *   2. hydrate every image reference in prior and current messages through the
 *      Service (`POST /images/urls`) into the memory-only cache;
 *   3. convert the prior messages and the current run's messages with the
 *      official `fromAgUiMessages`;
 *   4. settle unattached action state and put the prior runs first.
 *
 * Text-only messages make no image request because they carry no image refs.
 */
export async function buildConversationHistory(
  input: ConversationHistoryInput,
): Promise<StylistThreadMessage[]> {
  const priorEntries = historyEntriesExcludingRun(input.historyEntries, input.currentRunId);
  const priorRaw: readonly Message[] = priorEntries.map((entry) => entry.message);
  const currentRaw = input.currentMessages as readonly Message[];
  const { messages, unavailable } = await hydrateMessageImages(
    [...priorRaw, ...currentRaw],
    input.resolveImages,
  );
  const priorHydrated = messages.slice(0, priorRaw.length);
  const currentHydrated = messages.slice(priorRaw.length);
  const priorThread = withUnavailableUserImages(settleUnattachedActionState(
    fromAgUiMessages(priorHydrated, { showThinking: input.showThinking }),
  ), unavailable);
  const prepared = input.prepareCurrent === undefined
    ? currentHydrated
    : input.prepareCurrent(currentHydrated);
  const currentThread = withUnavailableUserImages(settleUnattachedActionState(
    fromAgUiMessages(prepared, { showThinking: input.showThinking }),
  ), unavailable);
  return mergeThreadMessages(priorThread, currentThread) as StylistThreadMessage[];
}

/** Converts only the prior runs' messages (the retry path after a history read failed). */
export async function buildPriorHistory(
  historyEntries: readonly ThreadHistoryEntry[],
  currentRunId: string | null,
  showThinking: boolean,
  resolveImages: (imageIds: readonly string[]) => Promise<ChatImageUrlLookup>,
): Promise<readonly StylistThreadMessage[]> {
  const entries = historyEntriesExcludingRun(historyEntries, currentRunId);
  const raw = entries.map((entry) => entry.message);
  if (raw.length === 0) return [];
  const { messages, unavailable } = await hydrateMessageImages(raw, resolveImages);
  return withUnavailableUserImages(settleUnattachedActionState(
    fromAgUiMessages(messages, { showThinking }),
  ), unavailable);
}
