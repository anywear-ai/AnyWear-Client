import type {
  ConfirmChatAttachmentResponse,
  ImageUrlsBatchResponse,
  ImageUrlsBatchResponseItemsItem,
  PostImagesUploadUrl200,
  PostImagesUploadUrlBody,
} from '../../api/model';
import {
  parseCheckpointMemoryCapability,
  type CheckpointMemoryCapability,
} from './capabilities';

// The framework-free Service client for the four chat image routes (#500).
//
// Chat messages and replies live on the Agent origin, while chat attachments
// are ordinary Service images: `POST /images/upload-url`, the signed S3 POST,
// `POST /images/upload`, and `POST /images/urls`. This module sends those
// requests with the same bearer and Client-version identity the rest of the
// chat surface uses, so the attachment adapter and the data renderer never touch
// a component or a React hook.

/** The bearer-authenticated fetch the chat surface already uses. */
export type ChatImageFetch = (url: string, init: RequestInit) => Promise<Response>;

/** The generated upload-body type, kept as a named alias for callers. */
export type ChatImageUploadUrlBody = PostImagesUploadUrlBody;
/** The generated reservation/policy response. */
export type ChatImageUploadReservation = PostImagesUploadUrl200;
/** The generated confirmation response. */
export type ChatImageConfirmation = ConfirmChatAttachmentResponse;

/** One image's resolved signed display URL, or the explicit unavailable state. */
export type ChatImageUrlResolution =
  | { readonly status: 'ok'; readonly url: string }
  | { readonly status: 'unavailable' };

export type ChatImagePreviewRendition = 'thumb' | 'display' | 'original';
export type ChatImagePreviewUrlResolution =
  | { readonly status: 'ok'; readonly url: string; readonly rendition: ChatImagePreviewRendition }
  | { readonly status: 'unavailable' };
export type ChatImagePreviewUrlLookup = ReadonlyMap<string, ChatImagePreviewUrlResolution>;

/** The default response when an image cannot be signed or is not owned. */
export const IMAGE_UNAVAILABLE: ChatImageUrlResolution = { status: 'unavailable' };
export const PREVIEW_IMAGE_UNAVAILABLE: ChatImagePreviewUrlResolution = { status: 'unavailable' };

export type ChatImageErrorCode =
  | 'image_quota_exceeded'
  | 'image_upload_expired'
  | 'image_upload_failed'
  | 'image_type_unsupported';

/** A named image-upload failure the composer can state verbatim. */
export class ChatImageError extends Error {
  readonly code: ChatImageErrorCode;

  constructor(code: ChatImageErrorCode, message: string) {
    super(message);
    this.name = 'ChatImageError';
    this.code = code;
  }
}

export const QUOTA_EXCEEDED_MESSAGE =
  'You have reached the chat image limit (200 images or 2 GiB). Remove an image and try again.';
export const UPLOAD_EXPIRED_MESSAGE = 'Upload expired. Remove this image and try again.';
export const UPLOAD_FAILED_MESSAGE = 'Upload failed. Check your connection and try again.';
export const UNSUPPORTED_IMAGE_MESSAGE = 'Unsupported image type. Attach a JPEG, PNG or WebP image.';

/** The bounded capability JSON from `GET /chat/capabilities`. */
export interface ChatImageCapabilities {
  readonly available: boolean;
  readonly types: readonly string[];
  readonly maxBytes: number;
  readonly minSidePx: number;
  readonly maxSidePx: number;
  readonly maxPixels: number;
  readonly maxImagesPerMessage: number;
  readonly visionModelConfigured: boolean;
}

export interface ChatCapabilities {
  readonly imageInput: ChatImageCapabilities;
  readonly imageOutput: { readonly maxImagesPerMessage: number };
  /** The #559 accepted-checkpoint memory capability, or null when not advertised. */
  readonly checkpointMemory: CheckpointMemoryCapability | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finiteNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

/**
 * Parses `GET /chat/capabilities` defensively. A malformed or missing body is
 * the unavailable state, never a silently enabled attachment control.
 */
export function parseChatCapabilities(body: unknown): ChatCapabilities | null {
  if (!isRecord(body) || !isRecord(body.image_input) || !isRecord(body.image_output)) return null;
  const input = body.image_input;
  if (typeof input.available !== 'boolean') return null;
  const types = Array.isArray(input.types)
    ? input.types.filter((type): type is string => typeof type === 'string')
    : [];
  const output = body.image_output;
  return {
    imageInput: {
      available: input.available,
      types,
      maxBytes: finiteNumber(input.max_bytes, 10_485_760),
      minSidePx: finiteNumber(input.min_side_px, 64),
      maxSidePx: finiteNumber(input.max_side_px, 8_192),
      maxPixels: finiteNumber(input.max_pixels, 50_000_000),
      maxImagesPerMessage: finiteNumber(input.max_images_per_message, 4),
      visionModelConfigured: input.vision_model_configured === true,
    },
    imageOutput: {
      maxImagesPerMessage: finiteNumber(output.max_images_per_message, 4),
    },
    checkpointMemory: parseCheckpointMemoryCapability(body),
  };
}

/** The result of one `POST /images/urls` call, keyed by imageId. */
export type ChatImageUrlLookup = ReadonlyMap<string, ChatImageUrlResolution>;

/** The network operations the attachment adapter and renderer need. */
export interface ChatImageApi {
  reserveUpload(contentType: string, options?: { readonly signal?: AbortSignal }): Promise<ChatImageUploadReservation>;
  uploadToSignedPost(
    upload: ChatImageUploadReservation['upload'],
    file: Blob,
    options?: { readonly signal?: AbortSignal },
  ): Promise<void>;
  confirmUpload(
    reservationId: string,
    idempotencyKey: string,
    options?: { readonly signal?: AbortSignal },
  ): Promise<ChatImageConfirmation>;
  resolveUrls(imageIds: readonly string[], options?: { readonly signal?: AbortSignal }): Promise<ChatImageUrlLookup>;
}

/** The subset the data renderer needs. */
export interface ChatImageUrlResolver {
  resolveUrls(imageIds: readonly string[], options?: { readonly signal?: AbortSignal }): Promise<ChatImageUrlLookup>;
}
export interface ChatImagePreviewUrlResolver {
  resolvePreviewUrls(
    imageIds: readonly string[],
    options?: { readonly signal?: AbortSignal },
  ): Promise<ChatImagePreviewUrlLookup>;
}

export interface ChatImageServiceConfig {
  readonly baseUrl: string;
  readonly clientVersion: number;
  readonly getAuthToken: () => Promise<string>;
  readonly fetch?: ChatImageFetch;
}

const MAX_URL_IDS_PER_REQUEST = 20;

async function errorCodeOf(response: Response): Promise<string | null> {
  try {
    const body: unknown = await response.clone().json();
    return isRecord(body) && typeof body.error === 'string' ? body.error : null;
  } catch {
    return null;
  }
}

function displayUrlOf(item: ImageUrlsBatchResponse['items'][number]): string | null {
  if (item.status !== 'ok') return null;
  const urls = item.urls;
  if (!isRecord(urls)) return null;
  for (const candidate of [urls.display, urls.original, urls.thumb]) {
    if (typeof candidate === 'string' && candidate.length > 0) return candidate;
  }
  return null;
}

function previewUrlOf(item: ImageUrlsBatchResponse['items'][number]): {
  readonly url: string;
  readonly rendition: ChatImagePreviewRendition;
} | null {
  if (item.status !== 'ok') return null;
  const urls = item.urls;
  if (!isRecord(urls)) return null;
  const candidates: readonly (readonly [ChatImagePreviewRendition, unknown])[] = [
    ['thumb', urls.thumb],
    ['display', urls.display],
    ['original', urls.original],
  ];
  for (const [rendition, candidate] of candidates) {
    if (typeof candidate === 'string' && candidate.length > 0) return { url: candidate, rendition };
  }
  return null;
}

export class ChatImageService implements ChatImageApi {
  readonly #config: ChatImageServiceConfig;
  readonly #fetch: ChatImageFetch;

  constructor(config: ChatImageServiceConfig) {
    this.#config = {
      ...config,
      baseUrl: config.baseUrl.replace(/\/$/, ''),
    };
    this.#fetch = config.fetch ?? ((url, init) => fetch(url, init));
  }

  async #headers(extra: Record<string, string> = {}): Promise<Headers> {
    const token = await this.#config.getAuthToken();
    return new Headers({
      Authorization: `Bearer ${token}`,
      'X-AnyWear-Client-Version': String(this.#config.clientVersion),
      Accept: 'application/json',
      ...extra,
    });
  }

  #url(path: string): string {
    return `${this.#config.baseUrl}${path}`;
  }

  async reserveUpload(
    contentType: string,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<ChatImageUploadReservation> {
    const body: PostImagesUploadUrlBody = { contentType };
    const response = await this.#fetch(this.#url('/images/upload-url'), {
      method: 'POST',
      headers: await this.#headers({ 'Content-Type': 'application/json' }),
      body: JSON.stringify(body),
      signal: options.signal,
    });
    if (!response.ok) {
      const code = await errorCodeOf(response);
      if (response.status === 409 && code === 'image_quota_exceeded') {
        throw new ChatImageError('image_quota_exceeded', QUOTA_EXCEEDED_MESSAGE);
      }
      if (response.status === 400) {
        throw new ChatImageError('image_type_unsupported', UNSUPPORTED_IMAGE_MESSAGE);
      }
      throw new ChatImageError('image_upload_failed', UPLOAD_FAILED_MESSAGE);
    }
    const parsed: unknown = await response.json();
    if (!isRecord(parsed) || typeof parsed.reservationId !== 'string' || typeof parsed.expiresAt !== 'string'
      || !isRecord(parsed.upload) || typeof parsed.upload.url !== 'string' || !isRecord(parsed.upload.fields)) {
      throw new ChatImageError('image_upload_failed', UPLOAD_FAILED_MESSAGE);
    }
    return parsed as unknown as ChatImageUploadReservation;
  }

  async uploadToSignedPost(
    upload: ChatImageUploadReservation['upload'],
    file: Blob,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<void> {
    const form = new FormData();
    for (const [name, value] of Object.entries(upload.fields)) {
      form.append(name, value);
    }
    form.append('file', file);
    let response: Response;
    try {
      // The signed POST policy goes to S3 verbatim: no bearer token and no
      // Client-version header belong on that pre-signed request.
      response = await this.#fetch(upload.url, { method: 'POST', body: form, signal: options.signal });
    } catch (error) {
      if (options.signal?.aborted === true) throw error;
      throw new ChatImageError('image_upload_failed', UPLOAD_FAILED_MESSAGE);
    }
    if (!response.ok) {
      throw new ChatImageError('image_upload_failed', UPLOAD_FAILED_MESSAGE);
    }
  }

  async confirmUpload(
    reservationId: string,
    idempotencyKey: string,
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<ChatImageConfirmation> {
    const response = await this.#fetch(this.#url('/images/upload'), {
      method: 'POST',
      headers: await this.#headers({
        'Content-Type': 'application/json',
        'Idempotency-Key': idempotencyKey,
      }),
      body: JSON.stringify({ reservationId }),
      signal: options.signal,
    });
    if (!response.ok) {
      const code = await errorCodeOf(response);
      if (response.status === 409 && code === 'image_quota_exceeded') {
        throw new ChatImageError('image_quota_exceeded', QUOTA_EXCEEDED_MESSAGE);
      }
      if (response.status === 410) {
        throw new ChatImageError('image_upload_expired', UPLOAD_EXPIRED_MESSAGE);
      }
      throw new ChatImageError('image_upload_failed', UPLOAD_FAILED_MESSAGE);
    }
    const parsed: unknown = await response.json();
    if (!isRecord(parsed) || typeof parsed.imageId !== 'string' || parsed.imageId === '') {
      throw new ChatImageError('image_upload_failed', UPLOAD_FAILED_MESSAGE);
    }
    return parsed as unknown as ChatImageConfirmation;
  }

  async resolveUrls(
    imageIds: readonly string[],
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<ChatImageUrlLookup> {
    const unique = [...new Set(imageIds.filter((id) => typeof id === 'string' && id.length > 0))];
    const result = new Map<string, ChatImageUrlResolution>();
    for (const id of unique) result.set(id, IMAGE_UNAVAILABLE);
    for (let index = 0; index < unique.length; index += MAX_URL_IDS_PER_REQUEST) {
      const chunk = unique.slice(index, index + MAX_URL_IDS_PER_REQUEST);
      try {
        const response = await this.#fetch(this.#url('/images/urls'), {
          method: 'POST',
          headers: await this.#headers({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({ imageIds: chunk }),
          signal: options.signal,
        });
        if (!response.ok) continue;
        const parsed: unknown = await response.json();
        if (!isRecord(parsed) || !Array.isArray(parsed.items)) continue;
        for (const raw of parsed.items) {
          const item = raw as ImageUrlsBatchResponseItemsItem;
          if (!isRecord(item) || typeof item.imageId !== 'string' || !chunk.includes(item.imageId)) continue;
          const url = displayUrlOf(item);
          result.set(item.imageId, url === null ? IMAGE_UNAVAILABLE : { status: 'ok', url });
        }
      } catch {
        // A signing failure is an explicit unavailable state at the renderer.
      }
    }
    return result;
  }

  /**
   * Preview-specific rendition-aware resolution on the same owner transport.
   * Prefers thumb -> display -> original per id; existing display-first
   * `resolveUrls` behavior for general chat images is unchanged.
   */
  async resolvePreviewUrls(
    imageIds: readonly string[],
    options: { readonly signal?: AbortSignal } = {},
  ): Promise<ChatImagePreviewUrlLookup> {
    const unique = [...new Set(imageIds.filter((id) => typeof id === 'string' && id.length > 0))];
    const result = new Map<string, ChatImagePreviewUrlResolution>();
    for (const id of unique) result.set(id, PREVIEW_IMAGE_UNAVAILABLE);
    for (let index = 0; index < unique.length; index += MAX_URL_IDS_PER_REQUEST) {
      const chunk = unique.slice(index, index + MAX_URL_IDS_PER_REQUEST);
      try {
        const response = await this.#fetch(this.#url('/images/urls'), {
          method: 'POST',
          headers: await this.#headers({ 'Content-Type': 'application/json' }),
          body: JSON.stringify({ imageIds: chunk }),
          signal: options.signal,
        });
        if (!response.ok) continue;
        const parsed: unknown = await response.json();
        if (!isRecord(parsed) || !Array.isArray(parsed.items)) continue;
        for (const raw of parsed.items) {
          const item = raw as ImageUrlsBatchResponseItemsItem;
          if (!isRecord(item) || typeof item.imageId !== 'string' || !chunk.includes(item.imageId)) continue;
          const resolved = previewUrlOf(item);
          result.set(
            item.imageId,
            resolved === null
              ? PREVIEW_IMAGE_UNAVAILABLE
              : { status: 'ok', url: resolved.url, rendition: resolved.rendition },
          );
        }
      } catch {
        // A signing failure is an explicit unavailable state at the preview.
      }
    }
    return result;
  }

  async capabilities(): Promise<ChatCapabilities | null> {
    try {
      const response = await this.#fetch(this.#url('/chat/capabilities'), {
        headers: await this.#headers(),
      });
      if (!response.ok) return null;
      return parseChatCapabilities(await response.json());
    } catch {
      return null;
    }
  }
}
