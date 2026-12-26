// Client-side chat attachment bounds (issue #500).
//
// These checks run before any upload starts so an unsupported, oversized or
// unreadable image never reserves a Service upload. The Service repeats every
// bound at confirmation; this module only turns the same contract into an
// explicit, named error the official composer can show.

/** The three container types a chat attachment may carry. */
export const CHAT_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
/** The official composer `accept` value for the attachment file picker. */
export const CHAT_IMAGE_ACCEPT = CHAT_IMAGE_TYPES.join(',');
/** One image's stored original may be at most 10 MiB. */
export const CHAT_IMAGE_MAX_BYTES = 10_485_760;
/** Each side of a chat image must be at least this many pixels. */
export const CHAT_IMAGE_MIN_SIDE_PX = 64;
/** Each side of a chat image may be at most this many pixels. */
export const CHAT_IMAGE_MAX_SIDE_PX = 8_192;
/** The decoded pixel ceiling for one chat image. */
export const CHAT_IMAGE_MAX_PIXELS = 50_000_000;
/** The number of images one user message may carry. */
export const CHAT_IMAGE_MAX_IMAGES = 4;
/** The stable, non-secret image-part source prefix the Agent records. */
export const CHAT_IMAGE_REF_PREFIX = 'anywear-image:';

const ACCEPTED = new Set<string>(CHAT_IMAGE_TYPES);

/** A validation failure whose message names the bound the image broke. */
export class ChatImageValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ChatImageValidationError';
  }
}

export interface ChatImageFileLike {
  readonly name: string;
  readonly type: string;
  readonly size: number;
}

export interface ChatImageDimensions {
  readonly width: number;
  readonly height: number;
}

/** The accepted MIME type of a file, inferred from its extension when the browser omitted it. */
export function chatImageContentType(file: Pick<ChatImageFileLike, 'name' | 'type'>): string | null {
  const declared = file.type.trim().toLowerCase();
  if (declared !== '') return ACCEPTED.has(declared) ? declared : null;
  const extension = file.name.split('.').pop()?.toLowerCase();
  if (extension === 'png') return 'image/png';
  if (extension === 'webp') return 'image/webp';
  if (extension === 'jpg' || extension === 'jpeg') return 'image/jpeg';
  return null;
}

/** Whether a part source value is the stable chat image reference. */
export function imageIdFromRef(value: unknown): string | null {
  return typeof value === 'string' && value.startsWith(CHAT_IMAGE_REF_PREFIX) && value.length > CHAT_IMAGE_REF_PREFIX.length
    ? value.slice(CHAT_IMAGE_REF_PREFIX.length)
    : null;
}

/** The stable message-history source value of one uploaded image. */
export function chatImageRef(imageId: string): string {
  return `${CHAT_IMAGE_REF_PREFIX}${imageId}`;
}

function mib(bytes: number): string {
  return (bytes / (1024 * 1024)).toFixed(1);
}

/**
 * The synchronous bounds: type, byte size and the per-message count.
 * Throws a {@link ChatImageValidationError} naming the broken bound.
 */
export function validateChatImageFile(file: ChatImageFileLike, attachedCount: number): string {
  if (attachedCount >= CHAT_IMAGE_MAX_IMAGES) {
    throw new ChatImageValidationError(
      `You can attach at most ${CHAT_IMAGE_MAX_IMAGES} images to one message.`,
    );
  }
  const contentType = chatImageContentType(file);
  if (contentType === null) {
    throw new ChatImageValidationError(
      'Unsupported image type. Attach a JPEG, PNG or WebP image.',
    );
  }
  if (file.size > CHAT_IMAGE_MAX_BYTES) {
    throw new ChatImageValidationError(
      `Image is too large: ${mib(file.size)} MiB. The limit is 10 MiB per image.`,
    );
  }
  return contentType;
}

/** The dimension bounds: each side 64–8,192 px and at most 50,000,000 decoded pixels. */
export function validateChatImageDimensions(dimensions: ChatImageDimensions): void {
  const { width, height } = dimensions;
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    throw new ChatImageValidationError('This image could not be read. Use a JPEG, PNG or WebP image.');
  }
  if (width < CHAT_IMAGE_MIN_SIDE_PX || height < CHAT_IMAGE_MIN_SIDE_PX) {
    throw new ChatImageValidationError(
      `Image is too small: each side must be at least ${CHAT_IMAGE_MIN_SIDE_PX} px.`,
    );
  }
  if (width > CHAT_IMAGE_MAX_SIDE_PX || height > CHAT_IMAGE_MAX_SIDE_PX) {
    throw new ChatImageValidationError(
      `Image is too large: each side must be at most ${CHAT_IMAGE_MAX_SIDE_PX.toLocaleString('en-US')} px.`,
    );
  }
  if (width * height > CHAT_IMAGE_MAX_PIXELS) {
    throw new ChatImageValidationError(
      `Image is too large: the limit is ${CHAT_IMAGE_MAX_PIXELS.toLocaleString('en-US')} pixels.`,
    );
  }
}

/**
 * Reads a decoded image's dimensions without uploading it.
 *
 * `createImageBitmap` is the path browsers take; the object-URL `<img>`
 * fallback covers environments where it is unavailable. The caller supplies the
 * decoder when it needs to inject one in tests.
 */
export async function readChatImageDimensions(
  file: Blob,
  decode: (blob: Blob) => Promise<ChatImageDimensions> = defaultDecodeDimensions,
): Promise<ChatImageDimensions> {
  try {
    return await decode(file);
  } catch {
    throw new ChatImageValidationError('This image could not be read. Use a JPEG, PNG or WebP image.');
  }
}

async function defaultDecodeDimensions(blob: Blob): Promise<ChatImageDimensions> {
  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(blob);
    const dimensions = { width: bitmap.width, height: bitmap.height };
    bitmap.close?.();
    return dimensions;
  }
  if (typeof Image === 'undefined' || typeof URL.createObjectURL !== 'function') {
    throw new Error('This environment cannot decode images');
  }
  const url = URL.createObjectURL(blob);
  try {
    return await new Promise<ChatImageDimensions>((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve({ width: image.naturalWidth, height: image.naturalHeight });
      image.onerror = () => reject(new Error('The image could not be decoded'));
      image.src = url;
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Runs the complete pre-upload validation for one picked file. */
export async function validateChatImage(
  file: File,
  attachedCount: number,
  decode?: (blob: Blob) => Promise<ChatImageDimensions>,
): Promise<string> {
  const contentType = validateChatImageFile(file, attachedCount);
  const dimensions = await readChatImageDimensions(file, decode);
  validateChatImageDimensions(dimensions);
  return contentType;
}
