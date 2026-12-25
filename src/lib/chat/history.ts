import type { Message } from '@ag-ui/client';

import type { ChatImageUrlLookup } from './image-service';
import { imageIdFromRef } from './image-limits';
import { chatImageUrlCache, type ImageUrlCache } from './image-url-cache';

/** The app-owned data-part name for a user-message image the Service could not sign. */
export const ANYWEAR_USER_IMAGE_DATA_PART = 'anywear.user-image';

/** The renderer data of that placeholder: only the stable image id, never a URL. */
export interface AnywearUserImagePlaceholder {
  readonly imageId: string;
}

export interface HydratedMessageImages {
  /** The messages with their user-message image sources pointed at fresh signed URLs. */
  readonly messages: readonly Message[];
  /** The imageIds the Service could not sign; the renderer owns their placeholder. */
  readonly unavailable: ReadonlySet<string>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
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
 * `anywear-image:<imageId>` source.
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
export function withUnavailableUserImages<T extends { readonly role?: unknown }>(
  messages: readonly T[],
  unavailable: ReadonlySet<string>,
): readonly T[] {
  if (unavailable.size === 0) return messages;
  let changedAny = false;
  const transformed = messages.map((raw) => {
    const record = raw as unknown;
    if (!isRecord(record) || record.role !== 'user' || !Array.isArray(record.attachments)) return raw;
    const lost: string[] = [];
    const kept: unknown[] = [];
    for (const attachment of record.attachments) {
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
    const content = record.content;
    const nextContent = typeof content === 'string'
      ? [...(content === '' ? [] : [{ type: 'text', text: content }]), ...placeholders]
      : [...(Array.isArray(content) ? content : []), ...placeholders];
    return {
      ...record,
      content: nextContent,
      ...(kept.length > 0 ? { attachments: kept } : { attachments: undefined }),
    } as unknown as T;
  });
  return changedAny ? transformed : messages;
}
