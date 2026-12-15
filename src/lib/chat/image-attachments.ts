import type { Attachment, AttachmentAdapter, CompleteAttachment, PendingAttachment } from '@assistant-ui/react';

import {
  CHAT_IMAGE_ACCEPT,
  chatImageContentType,
  validateChatImage,
  type ChatImageDimensions,
} from './image-limits';
import { chatImageUrlCache } from './image-url-cache';
import {
  ChatImageError,
  UPLOAD_FAILED_MESSAGE,
  type ChatImageApi,
  type ChatImageUploadReservation,
} from './image-service';

// The official assistant-ui AttachmentAdapter for chat images (#500).
//
// `add` validates the picked file in the browser and returns a previewable
// pending attachment; nothing is uploaded until the person sends. `send` runs
// the Service flow — `POST /images/upload-url`, the signed S3 POST,
// `POST /images/upload` with an Idempotency-Key — then resolves a fresh signed
// display URL and returns the complete attachment. Its one image part carries
// `providerMetadata.agui.anywear.imageId`, which the official AG-UI conversion
// turns into the wire ImagePart metadata the Agent trusts.

interface UploadState {
  reservation?: ChatImageUploadReservation;
  idempotencyKey?: string;
  imageId?: string;
}

export interface ChatImageAttachmentOptions {
  readonly api: ChatImageApi;
  /** Injectable dimension decoder; defaults to the browser decoder. */
  readonly decodeDimensions?: (blob: Blob) => Promise<ChatImageDimensions>;
  /** Injectable clock for the reservation-expiry check. */
  readonly now?: () => number;
  /** Injectable id generator. */
  readonly newId?: () => string;
  /** Receives the inline validation message, or null when it is cleared. */
  readonly onIssue?: (message: string | null) => void;
}

function asUploadError(error: unknown): Error {
  if (error instanceof ChatImageError) return error;
  if (error instanceof Error) {
    if (error.name === 'AbortError') return error;
    // `fetch` network failures are a plain TypeError across browsers.
    return new ChatImageError('image_upload_failed', UPLOAD_FAILED_MESSAGE);
  }
  return new ChatImageError('image_upload_failed', UPLOAD_FAILED_MESSAGE);
}

export class ChatImageAttachmentAdapter implements AttachmentAdapter {
  readonly accept = CHAT_IMAGE_ACCEPT;
  readonly #api: ChatImageApi;
  readonly #decodeDimensions: ((blob: Blob) => Promise<ChatImageDimensions>) | undefined;
  readonly #now: () => number;
  readonly #newId: () => string;
  readonly #onIssue: ((message: string | null) => void) | undefined;
  readonly #active = new Set<string>();
  readonly #uploads = new WeakMap<File, UploadState>();

  constructor(options: ChatImageAttachmentOptions) {
    this.#api = options.api;
    this.#decodeDimensions = options.decodeDimensions;
    this.#now = options.now ?? Date.now;
    this.#newId = options.newId ?? (() => crypto.randomUUID().toLowerCase());
    this.#onIssue = options.onIssue;
  }

  /** The number of composer attachments this adapter is currently holding. */
  get activeCount(): number {
    return this.#active.size;
  }

  async add({ file }: { file: File }): Promise<PendingAttachment> {
    try {
      const contentType = await validateChatImage(file, this.#active.size, this.#decodeDimensions);
      const id = this.#newId();
      this.#active.add(id);
      this.#onIssue?.(null);
      return {
        id,
        type: 'image',
        name: file.name,
        contentType,
        file,
        // The official composer reviews the local preview and only calls
        // `send` when the person submits the message.
        status: { type: 'requires-action', reason: 'composer-send' },
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'This image could not be attached.';
      this.#onIssue?.(message);
      if (error instanceof Error) throw error;
      throw new Error(message, { cause: error });
    }
  }

  async send(
    attachment: PendingAttachment,
    options?: { readonly signal?: AbortSignal },
  ): Promise<CompleteAttachment> {
    const signal = options?.signal;
    const file = attachment.file;
    let state = this.#uploads.get(file);
    if (state === undefined) {
      state = {};
      this.#uploads.set(file, state);
    }
    const contentType = chatImageContentType(file) ?? attachment.contentType ?? 'image/jpeg';
    try {
      if (state.imageId === undefined) {
        const reservation = state.reservation;
        if (reservation === undefined || !(Date.parse(reservation.expiresAt) > this.#now())) {
          state.reservation = await this.#api.reserveUpload(contentType, { signal });
          state.idempotencyKey = this.#newId();
        }
        const active = state.reservation;
        if (active === undefined || state.idempotencyKey === undefined) {
          throw new ChatImageError('image_upload_failed', UPLOAD_FAILED_MESSAGE);
        }
        await this.#api.uploadToSignedPost(active.upload, file, { signal });
        const confirmed = await this.#api.confirmUpload(active.reservationId, state.idempotencyKey, { signal });
        state.imageId = confirmed.imageId;
      }
      const imageId = state.imageId;
      const urls = await this.#api.resolveUrls([imageId], { signal });
      const resolved = urls.get(imageId);
      if (resolved === undefined || resolved.status !== 'ok') {
        throw new ChatImageError('image_upload_failed', 'The uploaded image could not be displayed. Try again.');
      }
      // Remember the freshly signed display URL in memory so a live park's
      // snapshot import (and the renderer) can use it without another request.
      chatImageUrlCache.set(imageId, resolved.url);
      this.#active.delete(attachment.id);
      // The complete attachment carries the fresh signed display URL, not the
      // local File: the same image renders identically after a reload.
      return {
        id: attachment.id,
        type: 'image',
        name: attachment.name,
        contentType,
        status: { type: 'complete' },
        content: [{
          type: 'image',
          image: resolved.url,
          filename: attachment.name,
          providerMetadata: { agui: { anywear: { imageId } } },
        }],
      };
    } catch (error) {
      const failure = asUploadError(error);
      if (failure instanceof ChatImageError && failure.code === 'image_upload_expired') {
        // The reservation is dead; the next retry mints a fresh one.
        state.reservation = undefined;
        state.idempotencyKey = undefined;
      }
      throw failure;
    }
  }

  async remove(attachment: Attachment): Promise<void> {
    this.#active.delete(attachment.id);
    this.#onIssue?.(null);
  }
}
