import { describe, expect, it, vi } from 'vitest';

import {
  CHAT_IMAGE_MAX_BYTES,
  ChatImageValidationError,
  validateChatImageDimensions,
  validateChatImageFile,
} from './image-limits';
import { ChatImageAttachmentAdapter } from './image-attachments';
import {
  ChatImageError,
  IMAGE_UNAVAILABLE,
  QUOTA_EXCEEDED_MESSAGE,
  UPLOAD_EXPIRED_MESSAGE,
  type ChatImageApi,
  type ChatImageUrlLookup,
} from './image-service';

const IMAGE_ID = '33333333-3333-4333-8333-333333333333';
const RESERVATION = {
  reservationId: '44444444-4444-4444-8444-444444444444',
  expiresAt: '2030-01-01T00:00:00.000Z',
  upload: { url: 'https://bucket.test/', fields: { key: 'chat-attachments/u/res.jpg', policy: 'signed' } },
};
const DISPLAY_URL = 'https://signed.test/display.webp';

function ok(imageIds: readonly string[]): ChatImageUrlLookup {
  return new Map(imageIds.map((imageId) => [imageId, { status: 'ok' as const, url: DISPLAY_URL }] as const));
}

function fakeApi(overrides: Partial<ChatImageApi> = {}) {
  const calls: string[] = [];
  const api: ChatImageApi = {
    reserveUpload: vi.fn(async () => { calls.push('reserve'); return RESERVATION; }),
    uploadToSignedPost: vi.fn(async () => { calls.push('upload'); }),
    confirmUpload: vi.fn(async () => {
      calls.push('confirm');
      return { imageId: IMAGE_ID, contentType: 'image/jpeg', byteSize: 1234 };
    }),
    resolveUrls: vi.fn(async (ids: readonly string[]) => { calls.push('urls'); return ok(ids); }),
    ...overrides,
  };
  return { api, calls };
}

function adapter(api: ChatImageApi, overrides: { now?: () => number; onIssue?: (m: string | null) => void; decode?: () => Promise<{ width: number; height: number }> } = {}) {
  let counter = 0;
  return new ChatImageAttachmentAdapter({
    api,
    now: overrides.now,
    onIssue: overrides.onIssue,
    newId: () => `id-${++counter}`,
    decodeDimensions: overrides.decode ?? (async () => ({ width: 800, height: 600 })),
  });
}

function file(name = 'coat.jpg', type = 'image/jpeg', bytes = 1024, data?: Uint8Array): File {
  const buffer = new ArrayBuffer(data?.byteLength ?? bytes);
  if (data !== undefined) new Uint8Array(buffer).set(data);
  return new File([buffer], name, { type });
}

describe('chat image pre-upload validation', () => {
  it('accepts exactly 10 MiB and rejects one byte more by naming the limit', () => {
    expect(validateChatImageFile({ name: 'a.jpg', type: 'image/jpeg', size: CHAT_IMAGE_MAX_BYTES }, 0)).toBe('image/jpeg');
    expect(() => validateChatImageFile({ name: 'a.jpg', type: 'image/jpeg', size: CHAT_IMAGE_MAX_BYTES + 1 }, 0))
      .toThrow(/10 MiB/);
  });

  it('accepts JPEG, PNG and WebP only and rejects other types', () => {
    expect(validateChatImageFile({ name: 'a.png', type: 'image/png', size: 1 }, 0)).toBe('image/png');
    expect(validateChatImageFile({ name: 'a.webp', type: 'image/webp', size: 1 }, 0)).toBe('image/webp');
    expect(validateChatImageFile({ name: 'a.jpg', type: '', size: 1 }, 0)).toBe('image/jpeg');
    expect(() => validateChatImageFile({ name: 'a.gif', type: 'image/gif', size: 1 }, 0))
      .toThrow(/JPEG, PNG or WebP/);
    expect(() => validateChatImageFile({ name: 'a.svg', type: 'image/svg+xml', size: 1 }, 0)).toThrow();
  });

  it('rejects a fifth image for one message', () => {
    expect(() => validateChatImageFile({ name: 'a.jpg', type: 'image/jpeg', size: 1 }, 4)).toThrow(/at most 4 images/);
  });

  it('checks 64–8,192 px per side and the 50,000,000 pixel ceiling at their exact boundaries', () => {
    expect(() => validateChatImageDimensions({ width: 64, height: 64 })).not.toThrow();
    expect(() => validateChatImageDimensions({ width: 8192, height: 100 })).not.toThrow();
    expect(() => validateChatImageDimensions({ width: 63, height: 800 })).toThrow(/at least 64 px/);
    expect(() => validateChatImageDimensions({ width: 800, height: 63 })).toThrow(/at least 64 px/);
    expect(() => validateChatImageDimensions({ width: 8193, height: 800 })).toThrow(/8,192 px/);
    expect(() => validateChatImageDimensions({ width: 8000, height: 8000 })).toThrow(/50,000,000 pixels/);
    expect(() => validateChatImageDimensions({ width: 5000, height: 5000 })).not.toThrow();
  });
});

describe('the official chat image AttachmentAdapter', () => {
  it('adds a validated image as a previewable pending attachment and uploads nothing yet', async () => {
    const { api } = fakeApi();
    const issue = vi.fn();
    const images = adapter(api, { onIssue: issue });

    const picked = file();
    const pending = await images.add({ file: picked });

    expect(pending).toMatchObject({
      id: 'id-1',
      type: 'image',
      name: 'coat.jpg',
      contentType: 'image/jpeg',
      status: { type: 'requires-action', reason: 'composer-send' },
    });
    expect(pending.file).toBe(picked);
    expect(api.reserveUpload).not.toHaveBeenCalled();
    expect(images.activeCount).toBe(1);
    expect(issue).toHaveBeenLastCalledWith(null);
  });

  it('names the unsupported type inline and never uploads it', async () => {
    const { api } = fakeApi();
    const issue = vi.fn();
    const images = adapter(api, { onIssue: issue });

    await expect(images.add({ file: file('anim.gif', 'image/gif') })).rejects.toThrow(/JPEG, PNG or WebP/);
    expect(issue).toHaveBeenLastCalledWith(expect.stringMatching(/JPEG, PNG or WebP/));
    expect(api.reserveUpload).not.toHaveBeenCalled();
    expect(images.activeCount).toBe(0);
  });

  it('names the dimension limits before any upload', async () => {
    const { api } = fakeApi();
    const tooSmall = adapter(api, { decode: async () => ({ width: 32, height: 32 }) });
    await expect(tooSmall.add({ file: file() })).rejects.toThrow(/at least 64 px/);
    const tooWide = adapter(api, { decode: async () => ({ width: 9000, height: 200 }) });
    await expect(tooWide.add({ file: file() })).rejects.toThrow(/8,192 px/);
    const tooMany = adapter(api, { decode: async () => ({ width: 8000, height: 8000 }) });
    await expect(tooMany.add({ file: file() })).rejects.toThrow(/50,000,000 pixels/);
    expect(api.reserveUpload).not.toHaveBeenCalled();
  });

  it('rejects an undecodable image with a named validation error', async () => {
    const { api } = fakeApi();
    const images = adapter(api, { decode: async () => { throw new Error('decode failed'); } });
    await expect(images.add({ file: file() })).rejects.toBeInstanceOf(ChatImageValidationError);
  });

  it('rejects the fifth attached image for the message', async () => {
    const { api } = fakeApi();
    const images = adapter(api);
    for (let index = 0; index < 4; index += 1) await images.add({ file: file(`coat-${index}.jpg`) });
    await expect(images.add({ file: file('five.jpg') })).rejects.toThrow(/at most 4 images/);
    expect(images.activeCount).toBe(4);
    expect(api.reserveUpload).not.toHaveBeenCalled();
  });

  it('uploads on send through upload-url → signed S3 POST → upload/confirm → fresh signed URLs', async () => {
    const { api, calls } = fakeApi();
    const images = adapter(api);
    const picked = await images.add({ file: file() });

    const complete = await images.send(picked);

    expect(calls).toEqual(['reserve', 'upload', 'confirm', 'urls']);
    expect(complete.status).toEqual({ type: 'complete' });
    expect(complete.content).toEqual([{
      type: 'image',
      image: DISPLAY_URL,
      filename: 'coat.jpg',
      providerMetadata: { agui: { anywear: { imageId: IMAGE_ID } } },
    }]);
    expect(api.uploadToSignedPost).toHaveBeenCalledWith(RESERVATION.upload, picked.file, expect.objectContaining({}));
    const confirmCall = vi.mocked(api.confirmUpload).mock.calls[0];
    expect(confirmCall[0]).toBe(RESERVATION.reservationId);
    expect(confirmCall[1]).toEqual(expect.any(String));
    expect(images.activeCount).toBe(0);
  });

  it('reports the named quota message when upload-url answers 409 image_quota_exceeded', async () => {
    const { api } = fakeApi({
      reserveUpload: vi.fn(async () => { throw new ChatImageError('image_quota_exceeded', QUOTA_EXCEEDED_MESSAGE); }),
    });
    const images = adapter(api);
    const picked = await images.add({ file: file() });

    await expect(images.send(picked)).rejects.toThrow(QUOTA_EXCEEDED_MESSAGE);
    expect(api.uploadToSignedPost).not.toHaveBeenCalled();
  });

  it('reports upload failure and retries on the same reservation and Idempotency-Key', async () => {
    let failOnce = true;
    const { api, calls } = fakeApi({
      uploadToSignedPost: vi.fn(async () => {
        calls.push('upload');
        if (failOnce) { failOnce = false; throw new ChatImageError('image_upload_failed', 'Upload failed. Check your connection and try again.'); }
      }),
    });
    const images = adapter(api);
    const picked = await images.add({ file: file() });

    await expect(images.send(picked)).rejects.toThrow(/Upload failed/);
    expect(images.activeCount).toBe(1);
    const firstKey = vi.mocked(api.confirmUpload).mock.calls.length;
    expect(firstKey).toBe(0);

    const complete = await images.send(picked);
    expect(complete.status.type).toBe('complete');
    expect(api.reserveUpload).toHaveBeenCalledTimes(1);
    expect(api.uploadToSignedPost).toHaveBeenCalledTimes(2);
    expect(api.confirmUpload).toHaveBeenCalledTimes(1);
    const key = vi.mocked(api.confirmUpload).mock.calls[0][1];
    expect(key).toEqual(expect.any(String));
  });

  it('replays confirmation with the same stored reservation after an ambiguous confirm failure', async () => {
    let failOnce = true;
    const confirmArgs: Array<[string, string]> = [];
    const { api } = fakeApi({
      confirmUpload: vi.fn(async (reservationId: string, key: string) => {
        confirmArgs.push([reservationId, key]);
        if (failOnce) { failOnce = false; throw new ChatImageError('image_upload_failed', 'Upload failed. Check your connection and try again.'); }
        return { imageId: IMAGE_ID, contentType: 'image/jpeg', byteSize: 1234 };
      }),
    });
    const images = adapter(api);
    const picked = await images.add({ file: file() });
    await expect(images.send(picked)).rejects.toThrow(/Upload failed/);
    await images.send(picked);
    expect(confirmArgs).toHaveLength(2);
    expect(confirmArgs[1]).toEqual(confirmArgs[0]);
    expect(api.reserveUpload).toHaveBeenCalledTimes(1);
  });

  it('turns an expired reservation into the explicit expired state and mints a fresh reservation on retry', async () => {
    let expired = true;
    const { api } = fakeApi({
      confirmUpload: vi.fn(async () => {
        if (expired) { expired = false; throw new ChatImageError('image_upload_expired', UPLOAD_EXPIRED_MESSAGE); }
        return { imageId: IMAGE_ID, contentType: 'image/jpeg', byteSize: 1234 };
      }),
    });
    const images = adapter(api);
    const picked = await images.add({ file: file() });
    await expect(images.send(picked)).rejects.toThrow(UPLOAD_EXPIRED_MESSAGE);

    const complete = await images.send(picked);
    expect(complete.status.type).toBe('complete');
    expect(api.reserveUpload).toHaveBeenCalledTimes(2);
  });

  it('keeps the confirmed imageId when only URL signing failed, and retries without re-uploading', async () => {
    let failUrls = true;
    const { api } = fakeApi({
      resolveUrls: vi.fn(async (ids: readonly string[]) => {
        if (failUrls) { failUrls = false; return new Map(ids.map((id) => [id, IMAGE_UNAVAILABLE] as const)); }
        return ok(ids);
      }),
    });
    const images = adapter(api);
    const picked = await images.add({ file: file() });

    await expect(images.send(picked)).rejects.toThrow(/could not be displayed/);
    const complete = await images.send(picked);
    expect(complete.status.type).toBe('complete');
    expect(api.reserveUpload).toHaveBeenCalledTimes(1);
    expect(api.uploadToSignedPost).toHaveBeenCalledTimes(1);
    expect(api.confirmUpload).toHaveBeenCalledTimes(1);
    expect(api.resolveUrls).toHaveBeenCalledTimes(2);
  });

  it('treats an unavailable signed URL as a failure rather than returning a broken complete attachment', async () => {
    const { api } = fakeApi({
      resolveUrls: vi.fn(async (ids: readonly string[]) => new Map(ids.map((id) => [id, IMAGE_UNAVAILABLE] as const))),
    });
    const images = adapter(api);
    const picked = await images.add({ file: file() });
    await expect(images.send(picked)).rejects.toThrow(/could not be displayed/);
  });

  it('removes an attachment without uploading and clears its place in the four-image count', async () => {
    const { api } = fakeApi();
    const images = adapter(api);
    const picked = await images.add({ file: file() });
    await images.remove(picked);
    expect(images.activeCount).toBe(0);
    expect(api.reserveUpload).not.toHaveBeenCalled();
  });
});
