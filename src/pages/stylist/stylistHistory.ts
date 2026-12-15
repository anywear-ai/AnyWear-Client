import type { Message } from '@ag-ui/client';
import type { ThreadMessageLike } from '@assistant-ui/react';
import { fromAgUiMessages } from '@assistant-ui/react-ag-ui';

import {
  historyEntriesExcludingRun,
  hydrateMessageImages,
  type ThreadHistoryEntry,
} from '../../lib/chat/history';
import type { ChatImageUrlLookup } from '../../lib/chat/image-service';
import { settleUnattachedActionState } from '../../lib/chat/local-history';

export type StylistThreadMessage = ReturnType<typeof fromAgUiMessages>[number];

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
  const { messages } = await hydrateMessageImages(
    [...priorRaw, ...currentRaw],
    input.resolveImages,
  );
  const priorHydrated = messages.slice(0, priorRaw.length);
  const currentHydrated = messages.slice(priorRaw.length);
  const priorThread = settleUnattachedActionState(
    fromAgUiMessages(priorHydrated, { showThinking: input.showThinking }),
  );
  const prepared = input.prepareCurrent === undefined
    ? currentHydrated
    : input.prepareCurrent(currentHydrated);
  const currentThread = settleUnattachedActionState(
    fromAgUiMessages(prepared, { showThinking: input.showThinking }),
  );
  return mergeThreadMessages(priorThread, currentThread) as StylistThreadMessage[];
}

/** Converts only the prior runs' messages (the retry path after a history read failed). */
export async function buildPriorHistory(
  historyEntries: readonly ThreadHistoryEntry[],
  currentRunId: string | null,
  showThinking: boolean,
  resolveImages: (imageIds: readonly string[]) => Promise<ChatImageUrlLookup>,
): Promise<StylistThreadMessage[]> {
  const entries = historyEntriesExcludingRun(historyEntries, currentRunId);
  const raw = entries.map((entry) => entry.message);
  if (raw.length === 0) return [];
  const { messages } = await hydrateMessageImages(raw, resolveImages);
  return settleUnattachedActionState(
    fromAgUiMessages(messages, { showThinking }),
  ) as StylistThreadMessage[];
}
