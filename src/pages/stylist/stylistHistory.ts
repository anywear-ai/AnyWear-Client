import type { Message } from '@ag-ui/client';
import type { ThreadMessage, ThreadMessageLike } from '@assistant-ui/react';
import { fromAgUiMessages, fromAgUiSnapshotMessages } from '@assistant-ui/react-ag-ui';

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
import type { ColdRebuild } from '../../lib/chat/agent-adapter';
import {
  replacementWithheldRange,
  resolveActiveReplacementDescriptor,
  type ReplacementDescriptor,
} from '../../lib/chat/replacement-identity';

export type StylistThreadMessage = ReturnType<typeof fromAgUiMessages>[number];

/**
 * The child-run to spawning task-call linkage the existing journal's
 * `SUBAGENT_STARTED` events publish. The map-aware snapshot conversion needs
 * it to nest a known child under its task call instead of promoting it.
 */
export function subagentParentLinks(
  events: readonly { readonly payload: unknown }[],
): Map<string, string | undefined> {
  const links = new Map<string, string | undefined>();
  for (const { payload } of events) {
    if (!isRecord(payload) || payload.type !== 'SUBAGENT_STARTED') continue;
    const runId = payload.subagentRunId;
    if (typeof runId !== 'string' || runId === '') continue;
    links.set(runId, typeof payload.parentToolCallId === 'string' ? payload.parentToolCallId : undefined);
  }
  return links;
}

/**
 * The authoritative child-run errors the journal's `SUBAGENT_ERROR` events
 * publish, keyed by child run id. The journal fold carries text/tool rows but
 * no lifecycle status, so a rebuilt view must re-apply the failure the event
 * names — the same fact the live runtime's `SUBAGENT_ERROR` sets — to stay
 * truthful: `Couldn’t finish` with its inline error, not a settled Done (#509).
 */
export function subagentErrors(
  events: readonly { readonly payload: unknown }[],
): Map<string, string | undefined> {
  const errors = new Map<string, string | undefined>();
  for (const { payload } of events) {
    if (!isRecord(payload) || payload.type !== 'SUBAGENT_ERROR') continue;
    const runId = payload.subagentRunId;
    if (typeof runId !== 'string' || runId === '') continue;
    errors.set(runId, typeof payload.message === 'string' && payload.message !== '' ? payload.message : undefined);
  }
  return errors;
}

type RebuildPartShape = {
  readonly type?: unknown;
  readonly messages?: readonly ThreadMessage[];
};

/**
 * Re-applies those authoritative child errors to the nested messages of a
 * rebuilt (journal-folded) view. Only the nested child message whose id is the
 * failed run id gets `status: incomplete/error`; everything else is untouched.
 */
export function withSubagentErrors<T extends ThreadMessageLike>(
  messages: readonly T[],
  errors: ReadonlyMap<string, string | undefined>,
): T[] {
  if (errors.size === 0) return messages as T[];
  const fixNested = (message: ThreadMessage): ThreadMessage => {
    let changed = false;
    const content = message.content.map((part) => {
      const shape = part as unknown as RebuildPartShape;
      if (shape.type !== 'tool-call' || shape.messages === undefined) return part;
      const children = shape.messages.map((child) => {
        const next = fixNested(child);
        if (next !== child) changed = true;
        return next;
      });
      if (children.every((child, index) => child === shape.messages![index])) return part;
      return { ...part, messages: children } as typeof part;
    });
    if (errors.has(message.id)) {
      const error = errors.get(message.id);
      return {
        ...message,
        content: changed ? content : message.content,
        status: { type: 'incomplete', reason: 'error', ...(error !== undefined ? { error } : {}) },
      } as ThreadMessage;
    }
    return (changed ? { ...message, content } : message) as ThreadMessage;
  };
  let anyChanged = false;
  const fixed = messages.map((message) => {
    const content = message.content;
    if (typeof content === 'string') return message;
    let changed = false;
    const parts = content.map((part) => {
      const shape = part as unknown as RebuildPartShape;
      if (shape.type !== 'tool-call' || shape.messages === undefined) return part;
      const children = shape.messages.map(fixNested);
      if (children.every((child, index) => child === shape.messages![index])) return part;
      changed = true;
      return { ...part, messages: children } as typeof part;
    });
    if (!changed) return message;
    anyChanged = true;
    return { ...message, content: parts } as T;
  });
  return anyChanged ? fixed : (messages as T[]);
}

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

/**
 * The current turn's durable root reply: the last non-empty assistant message
 * after the last user message. A warm suffix that opens a new root step must
 * reconcile into this reply (same message identity) instead of appending a
 * second sibling reply (#509).
 */
export function currentRootReply(messages: readonly ThreadMessage[]): ThreadMessage | undefined {
  let start = 0;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index].role === 'user') {
      start = index + 1;
      break;
    }
  }
  for (let index = messages.length - 1; index >= start; index -= 1) {
    const message = messages[index];
    if (message.role === 'assistant' && message.content.length > 0) return message;
  }
  return undefined;
}

/**
 * Adopts the journal-rebuilt view of the current run into the visible thread
 * without opening a second sibling reply (#509): the rebuilt visible root
 * reply keeps the existing durable root reply's message identity and replaces
 * it in place. Every other rebuilt message merges by its own id.
 */
export function adoptRebuiltRootReply(
  messages: readonly ThreadMessage[],
  rebuilt: readonly ThreadMessageLike[],
): ReturnType<typeof mergeThreadMessages> {
  const owner = currentRootReply(messages);
  const replies = rebuilt.filter((message) => message.role === 'assistant' && message.content.length > 0);
  const reply = replies[replies.length - 1];
  // A rebuilt view carrying a user occurrence the visible thread does not know
  // would append that occurrence and move the turn boundary this adoption
  // relies on; keep the plain merge-by-id behavior for that case.
  const known = new Set(messages.map((message) => `${message.role}:${message.id}`));
  const addsUnknownUser = rebuilt.some((message) => message.role === 'user' && !known.has(`user:${message.id}`));
  if (owner === undefined || reply === undefined || addsUnknownUser) return mergeThreadMessages(messages, rebuilt);
  const adopted = rebuilt.map((message) => (message === reply ? { ...message, id: owner.id } : message));
  return mergeThreadMessages(messages, adopted);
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
  /** `SUBAGENT_STARTED.parentToolCallId` links from the current run's journal. */
  readonly currentParentToolCallIds?: ReadonlyMap<string, string | undefined>;
  /** `SUBAGENT_ERROR` child-run outcomes from the current run's journal. */
  readonly currentSubagentErrors?: ReadonlyMap<string, string | undefined>;
  readonly showThinking: boolean;
  readonly resolveImages: (imageIds: readonly string[]) => Promise<ChatImageUrlLookup>;
}

/**
 * Canonical history may omit text-only user rows, so two different runs'
 * assistant replies can sit next to each other in the returned list. Joining
 * is only for steps inside one durable run: convert each run's entries on its
 * own so a new turn always stays a separate top-level reply.
 */
function convertHistoryRuns(
  entries: readonly ThreadHistoryEntry[],
  hydrated: readonly Message[],
  showThinking: boolean,
): StylistThreadMessage[] {
  const converted: StylistThreadMessage[] = [];
  let start = 0;
  while (start < entries.length) {
    const runId = entries[start].runId;
    let end = start + 1;
    while (end < entries.length && entries[end].runId === runId) end += 1;
    converted.push(...coalesceActivityOnlyRunMessages(
      fromAgUiMessages(hydrated.slice(start, end), {
        showThinking,
        joinAdjacentAssistantMessages: true,
      }),
    ));
    start = end;
  }
  return converted;
}

function contentParts(message: StylistThreadMessage): readonly unknown[] {
  return Array.isArray(message.content) ? message.content : [];
}

/** A converted assistant carrying only activity/data parts, with no visible reply. */
function isActivityOnlyAssistant(message: StylistThreadMessage): boolean {
  if (message.role !== 'assistant') return false;
  const content = contentParts(message);
  return content.length > 0 && content.every((part) => isRecord(part) && part.type === 'data');
}

/** An assistant with visible text; data-only and tool-only fragments are not targets. */
function isTextBearingAssistant(message: StylistThreadMessage): boolean {
  return message.role === 'assistant' && contentParts(message).some((part) => (
    isRecord(part)
    && part.type === 'text'
    && typeof part.text === 'string'
    && part.text.trim() !== ''
  ));
}

const AGUI_METADATA_NAMESPACE = 'agui';

/**
 * The pinned converter stores its namespaced state at `metadata.custom.agui`.
 * These readers mirror `runtime/adapter/conversion-metadata.ts` from the pinned
 * `@assistant-ui/react-ag-ui` package without adding an app dependency on an
 * internal module path.
 */
function metadataCustom(metadata: unknown): Record<string, unknown> {
  if (!isRecord(metadata) || !isRecord(metadata.custom)) return {};
  return metadata.custom;
}

function metadataNamespace(metadata: unknown): Record<string, unknown> {
  const namespace = metadataCustom(metadata)[AGUI_METADATA_NAMESPACE];
  return isRecord(namespace) ? namespace : {};
}

function readPersistedInterrupts(metadata: unknown): readonly unknown[] | undefined {
  const value = metadataNamespace(metadata).interrupts;
  if (!Array.isArray(value)) return undefined;
  const valid = value.filter((entry) => (
    isRecord(entry) && typeof entry.id === 'string' && typeof entry.reason === 'string'
  ));
  return valid.length > 0 ? valid : undefined;
}

function readPersistedPendingToolCallIds(metadata: unknown): readonly string[] | undefined {
  const value = metadataNamespace(metadata).pendingToolCallIds;
  return Array.isArray(value) && value.length > 0 && value.every((id) => typeof id === 'string')
    ? value as readonly string[]
    : undefined;
}

interface OpaqueReasoningEntry {
  readonly id: string;
  readonly encryptedValue: string;
  readonly metadata?: Record<string, unknown>;
  readonly after?: true;
  readonly index?: number;
  readonly opensStep?: true;
}

function readOpaqueReasoning(metadata: unknown): OpaqueReasoningEntry[] {
  const entries = metadataNamespace(metadata).opaqueReasoning;
  if (!Array.isArray(entries)) return [];
  return entries.flatMap((entry) => {
    if (!isRecord(entry)) return [];
    const id = entry.id;
    const encryptedValue = entry.encryptedValue;
    if (typeof id !== 'string' || id.trim() === ''
      || typeof encryptedValue !== 'string' || encryptedValue.trim() === '') return [];
    const wireMetadata = isRecord(entry.metadata) ? { ...entry.metadata } : undefined;
    return [{
      id,
      encryptedValue,
      ...(wireMetadata !== undefined ? { metadata: wireMetadata } : {}),
      ...(entry.after === true ? { after: true as const } : {}),
      ...(
        entry.after !== true
        && typeof entry.index === 'number'
        && Number.isInteger(entry.index)
        && entry.index >= 0
          ? { index: entry.index }
          : {}
      ),
      ...(entry.opensStep === true ? { opensStep: true as const } : {}),
    }];
  });
}

/** Pinned `admittedUnresolvedToolCallIds(message, false)` for converted content. */
function admittedUnresolvedToolCallIds(
  metadata: unknown,
  content: readonly unknown[],
): readonly string[] {
  const listed = readPersistedPendingToolCallIds(metadata);
  if (listed !== undefined) return listed;
  return content.flatMap((part) => (
    isRecord(part)
    && part.type === 'tool-call'
    && part.result === undefined
    && typeof part.toolCallId === 'string'
    && part.toolCallId !== ''
      ? [part.toolCallId]
      : []
  ));
}

/**
 * Mirrors the metadata namespace composition of the pinned converter's
 * `foldTurnRecords(previous, target, true)` for our app-owned coalescing.
 *
 * The predecessor and target namespaces merge key-by-key (target precedence).
 * Interrupts concatenate predecessor then target, pending tool ids use the
 * pinned admitted-unresolved rules, and opaque reasoning is re-anchored to the
 * combined content: a predecessor entry marked `after` becomes an index at the
 * predecessor boundary; a target entry without `after` shifts by that boundary.
 * Only non-empty computed arrays override the spread namespace, exactly as the
 * pinned fold does. Scalar top-level metadata and non-agui custom keys keep
 * the same predecessor-then-target precedence.
 */
function mergeAssistantMetadata(
  previousMetadata: unknown,
  previousContent: readonly unknown[],
  targetMetadata: unknown,
  targetContent: readonly unknown[],
): unknown {
  const interrupts = [
    ...(readPersistedInterrupts(previousMetadata) ?? []),
    ...(readPersistedInterrupts(targetMetadata) ?? []),
  ];
  const offset = previousContent.length;
  const previousReasoning = readOpaqueReasoning(previousMetadata).map((entry) => {
    const { after, ...rest } = entry;
    return after === true ? { ...rest, index: offset } : rest;
  });
  const targetReasoning = readOpaqueReasoning(targetMetadata).map((entry) => (
    entry.after === true ? entry : { ...entry, index: offset + (entry.index ?? 0) }
  ));
  const opaqueReasoning = [...previousReasoning, ...targetReasoning];
  const previousPending = readPersistedPendingToolCallIds(previousMetadata);
  const targetPending = readPersistedPendingToolCallIds(targetMetadata);
  const pendingToolCallIds = previousPending === undefined && targetPending === undefined
    ? []
    : [
      ...admittedUnresolvedToolCallIds(previousMetadata, previousContent),
      ...admittedUnresolvedToolCallIds(targetMetadata, targetContent),
    ];
  const namespaced: Record<string, unknown> = {
    ...metadataNamespace(previousMetadata),
    ...metadataNamespace(targetMetadata),
    ...(interrupts.length > 0 ? { interrupts } : {}),
    ...(pendingToolCallIds.length > 0 ? { pendingToolCallIds } : {}),
    ...(opaqueReasoning.length > 0 ? { opaqueReasoning } : {}),
  };
  const custom: Record<string, unknown> = {
    ...metadataCustom(previousMetadata),
    ...metadataCustom(targetMetadata),
    ...(Object.keys(namespaced).length > 0 ? { [AGUI_METADATA_NAMESPACE]: namespaced } : {}),
  };
  const metadata: Record<string, unknown> = {
    ...(isRecord(previousMetadata) ? previousMetadata : {}),
    ...(isRecord(targetMetadata) ? targetMetadata : {}),
    ...(Object.keys(custom).length > 0 ? { custom } : {}),
  };
  return Object.keys(metadata).length > 0 ? metadata : undefined;
}

function mergeActivityIntoAssistant(
  preceding: readonly StylistThreadMessage[],
  target: StylistThreadMessage,
): StylistThreadMessage {
  let status: unknown = (target as { readonly status?: unknown }).status;
  let metadata: unknown = undefined;
  const precedingContent: unknown[] = [];
  for (let index = 0; index < preceding.length; index += 1) {
    const previous = preceding[index]!;
    const parts = contentParts(previous);
    const previousMetadata = (previous as { readonly metadata?: unknown }).metadata;
    metadata = index === 0
      ? previousMetadata
      : mergeAssistantMetadata(metadata, precedingContent, previousMetadata, parts);
    precedingContent.push(...parts);
  }
  metadata = mergeAssistantMetadata(
    metadata,
    precedingContent,
    (target as { readonly metadata?: unknown }).metadata,
    contentParts(target),
  );
  for (const previous of [...preceding].reverse()) {
    if (status === undefined) {
      status = (previous as { readonly status?: unknown }).status;
    }
  }
  const inherited = preceding.reduce<Record<string, unknown>>(
    (fields, message) => ({ ...fields, ...message }),
    {},
  );
  return {
    ...inherited,
    ...target,
    id: target.id,
    role: target.role,
    content: [
      ...preceding.flatMap((message) => [...contentParts(message)]),
      ...contentParts(target),
    ],
    ...(metadata !== undefined ? { metadata } : {}),
    ...(status !== undefined ? { status } : {}),
  } as StylistThreadMessage;
}

/**
 * The official adjacent-assistant folding only joins when the preceding
 * assistant already carries text or a tool call. Canonical per-step history
 * can instead put an image activity on an empty assistant step before the
 * text-bearing assistant of the same run, leaving a data-only root beside the
 * reply. Coalesce only those pure activity/data fragments, only within this
 * run's converted block, and only into the directly following text-bearing
 * assistant: its id stays the root id while the activity's data parts come
 * first. Reasoning, tool-only, and trailing activity-only messages are left
 * untouched; a non-assistant boundary stops the coalescing window.
 */
export function coalesceActivityOnlyRunMessages(
  messages: readonly StylistThreadMessage[],
): StylistThreadMessage[] {
  const coalesced: StylistThreadMessage[] = [];
  let pending: StylistThreadMessage[] = [];
  for (const message of messages) {
    if (isActivityOnlyAssistant(message)) {
      pending.push(message);
      continue;
    }
    if (pending.length > 0 && isTextBearingAssistant(message)) {
      coalesced.push(mergeActivityIntoAssistant(pending, message));
      pending = [];
      continue;
    }
    if (pending.length > 0) {
      coalesced.push(...pending);
      pending = [];
    }
    coalesced.push(message);
  }
  if (pending.length > 0) coalesced.push(...pending);
  return coalesced;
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
    convertHistoryRuns(priorEntries, priorHydrated, input.showThinking),
  ), unavailable);
  const prepared = input.prepareCurrent === undefined
    ? currentHydrated
    : input.prepareCurrent(currentHydrated);
  const currentThread = withUnavailableUserImages(withSubagentErrors(settleUnattachedActionState(
    fromAgUiSnapshotMessages(prepared, {
      showThinking: input.showThinking,
      joinAdjacentAssistantMessages: true,
    }, input.currentParentToolCallIds),
  ), input.currentSubagentErrors ?? new Map()), unavailable);
  return mergeThreadMessages(priorThread, currentThread) as StylistThreadMessage[];
}

export interface PendingConversationInput {
  readonly historyEntries: readonly ThreadHistoryEntry[];
  readonly currentRunId: string;
  readonly read: Pick<
    ColdRebuild,
    'replacement' | 'messages' | 'status' | 'interrupts' | 'approvals' | 'events'
  >;
  readonly prepareCurrent?: (messages: readonly Message[]) => readonly unknown[];
  readonly currentParentToolCallIds?: ReadonlyMap<string, string | undefined>;
  readonly currentSubagentErrors?: ReadonlyMap<string, string | undefined>;
  readonly showThinking: boolean;
  readonly resolveImages: (imageIds: readonly string[]) => Promise<ChatImageUrlLookup>;
}

export interface PendingConversationView {
  readonly messages: StylistThreadMessage[];
  /** Canonical assistants that are committed replies before the pending slot. */
  readonly committedAssistantIds: readonly string[];
  readonly identity: ReplacementDescriptor;
  /** Nonterminal `unknown`: canonical history is shown unchanged for recovery. */
  readonly recovery: boolean;
}

/**
 * Builds the one-slot pending projection for a nonterminal current run.
 *
 * A validated ordinary run drops every canonical row owned by the current
 * durableRunId and uses the hydrated snapshot/preamble as the only reply. A
 * validated replacement keeps the canonical prefix through the retained parent
 * user, withholds the target reply and old-branch tail from view only, and puts
 * the snapshot at the target position. Unknown identity leaves canonical
 * history untouched and attaches no pending gate.
 */
export async function buildPendingConversationView(
  input: PendingConversationInput,
): Promise<PendingConversationView> {
  const assistantIdsOf = (messages: readonly StylistThreadMessage[]): string[] => messages.flatMap((message) => (
    message.role === 'assistant' && typeof message.id === 'string' ? [message.id] : []
  ));
  const identity = resolveActiveReplacementDescriptor(input.read.replacement, input.historyEntries);
  if (identity.kind === 'unknown') {
    const messages = await buildPriorHistory(
      input.historyEntries,
      null,
      input.showThinking,
      input.resolveImages,
    );
    return {
      messages: [...messages],
      committedAssistantIds: assistantIdsOf(messages),
      identity,
      recovery: true,
    };
  }

  let visibleEntries: readonly ThreadHistoryEntry[];
  if (identity.kind === 'ordinary') {
    visibleEntries = historyEntriesExcludingRun(input.historyEntries, input.currentRunId);
    if (!(input.read.messages as readonly Message[]).some((message) => message.role === 'user')) {
      // The admitted user may exist only as the canonical current-run row
      // while the journal snapshot contains assistant output alone. Keep one
      // canonical occurrence so the turn still has its normal user position.
      const admitted = input.historyEntries.find((entry) => (
        entry.runId === input.currentRunId
        && entry.message.role === 'user'
      ));
      if (admitted !== undefined) visibleEntries = [...visibleEntries, admitted];
    }
  } else {
    const range = replacementWithheldRange(input.historyEntries, identity.target);
    if (range === null) {
      const messages = await buildPriorHistory(input.historyEntries, null, input.showThinking, input.resolveImages);
      return {
        messages: [...messages],
        committedAssistantIds: input.historyEntries
          .filter((entry) => entry.message.role === 'assistant')
          .map((entry) => entry.message.id)
          .filter((id, index, ids) => ids.indexOf(id) === index),
        identity: { version: 1, kind: 'unknown', target: null },
        recovery: true,
      };
    }
    visibleEntries = historyEntriesExcludingRun(
      [...input.historyEntries.slice(0, range.start), ...input.historyEntries.slice(range.end + 1)],
      input.currentRunId,
    );
  }
  const priorRaw = visibleEntries.map((entry) => entry.message);
  const currentRaw = input.read.messages as readonly Message[];
  const { messages: hydrated, unavailable } = await hydrateMessageImages(
    [...priorRaw, ...currentRaw],
    input.resolveImages,
  );
  const priorHydrated = hydrated.slice(0, priorRaw.length);
  const currentHydrated = hydrated.slice(priorRaw.length);
  const priorThread = withUnavailableUserImages(settleUnattachedActionState(
    convertHistoryRuns(visibleEntries, priorHydrated, input.showThinking),
  ), unavailable);
  const prepared = input.prepareCurrent === undefined
    ? currentHydrated
    : input.prepareCurrent(currentHydrated);
  const currentThread = withUnavailableUserImages(withSubagentErrors(settleUnattachedActionState(
    fromAgUiSnapshotMessages(prepared, {
      showThinking: input.showThinking,
      joinAdjacentAssistantMessages: true,
    }, input.currentParentToolCallIds),
  ), input.currentSubagentErrors ?? new Map()), unavailable);
  const pendingAssistantIds = new Set(
    currentThread.flatMap((message) => (
      message.role === 'assistant' && typeof message.id === 'string' ? [message.id] : []
    )),
  );
  const messages = mergeThreadMessages(priorThread, currentThread) as StylistThreadMessage[];
  return {
    messages,
    committedAssistantIds: messages.flatMap((message) => (
      message.role === 'assistant'
      && typeof message.id === 'string'
      && !pendingAssistantIds.has(message.id)
        ? [message.id]
        : []
    )),
    identity,
    recovery: false,
  };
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
    convertHistoryRuns(entries, messages, showThinking),
  ), unavailable);
}
