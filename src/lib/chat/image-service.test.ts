import { describe, expect, it, vi } from 'vitest';

import {
  ChatImageError,
  ChatImageService,
  QUOTA_EXCEEDED_MESSAGE,
  UPLOAD_EXPIRED_MESSAGE,
  parseChatCapabilities,
  type ChatImageServiceConfig,
} from './image-service';

const IMAGE_ID = '33333333-3333-4333-8333-333333333333';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function service(fetchImpl: NonNullable<ChatImageServiceConfig['fetch']>, extra: Partial<ChatImageServiceConfig> = {}) {
  return new ChatImageService({
    baseUrl: 'http://service.test',
    clientVersion: 21,
    getAuthToken: async () => 'access-token',
    fetch: fetchImpl,
    ...extra,
  });
}

const reservation = {
  reservationId: '44444444-4444-4444-8444-444444444444',
  expiresAt: '2030-01-01T00:00:00.000Z',
  upload: { url: 'https://bucket.test/', fields: { key: 'chat-attachments/u/res.jpg', policy: 'signed' } },
};

describe('the chat image Service client', () => {
  it('reserves an upload with the bearer token, the Client version and the declared type', async () => {
    const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
      void url;
      void init;
      return jsonResponse(reservation);
    });
    const api = service(fetchMock);

    const result = await api.reserveUpload('image/jpeg');

    expect(result).toEqual(reservation);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://service.test/images/upload-url');
    expect(init.method).toBe('POST');
    const headers = new Headers(init.headers);
    expect(headers.get('authorization')).toBe('Bearer access-token');
    expect(headers.get('x-anywear-client-version')).toBe('21');
    expect(JSON.parse(String(init.body))).toEqual({ contentType: 'image/jpeg' });
  });

  it('names the quota refusal from 409 image_quota_exceeded', async () => {
    const api = service(vi.fn(async () => jsonResponse({ error: 'image_quota_exceeded' }, 409)));
    const failure = await api.reserveUpload('image/png').catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ChatImageError);
    expect((failure as ChatImageError).code).toBe('image_quota_exceeded');
    expect((failure as Error).message).toBe(QUOTA_EXCEEDED_MESSAGE);
    expect((failure as Error).message).toMatch(/200 images or 2 GiB/);
  });

  it('refuses an unsupported type at upload-url', async () => {
    const api = service(vi.fn(async () => jsonResponse({ error: 'unsupported_image_type' }, 400)));
    await expect(api.reserveUpload('image/gif')).rejects.toMatchObject({ code: 'image_type_unsupported' });
  });

  it('posts the signed policy fields verbatim and the file last, without the bearer token', async () => {
    let seen: { url?: string; form?: FormData; init?: RequestInit } = {};
    const api = service(vi.fn(async (url: string, init: RequestInit) => {
      seen = { url, form: init.body as FormData, init };
      return new Response(null, { status: 204 });
    }));
    const file = new File([new Uint8Array([1, 2, 3])], 'coat.jpg', { type: 'image/jpeg' });

    await api.uploadToSignedPost(reservation.upload, file);

    expect(seen.url).toBe('https://bucket.test/');
    expect(seen.init?.method).toBe('POST');
    expect(new Headers(seen.init?.headers).get('authorization')).toBeNull();
    const entries = [...(seen.form?.entries() ?? [])];
    expect(entries.map(([name]) => name)).toEqual(['key', 'policy', 'file']);
    expect(entries[0][1]).toBe('chat-attachments/u/res.jpg');
    expect(entries[1][1]).toBe('signed');
    expect(entries[2][1]).toBeInstanceOf(File);
  });

  it('turns an S3 failure into a named upload failure', async () => {
    const api = service(vi.fn(async () => new Response('denied', { status: 403 })));
    await expect(api.uploadToSignedPost(reservation.upload, new File(['x'], 'x.jpg', { type: 'image/jpeg' })))
      .rejects.toMatchObject({ code: 'image_upload_failed' });
  });

  it('confirms with the Idempotency-Key header the route requires and returns the imageId', async () => {
    const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
      void url;
      void init;
      return jsonResponse({
        imageId: IMAGE_ID, contentType: 'image/jpeg', byteSize: 1234,
      });
    });
    const api = service(fetchMock);

    const confirmed = await api.confirmUpload(reservation.reservationId, 'idem-key-1');

    expect(confirmed.imageId).toBe(IMAGE_ID);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://service.test/images/upload');
    const headers = new Headers(init.headers);
    expect(headers.get('idempotency-key')).toBe('idem-key-1');
    expect(headers.get('authorization')).toBe('Bearer access-token');
    expect(JSON.parse(String(init.body))).toEqual({ reservationId: reservation.reservationId });
  });

  it('maps an expired reservation confirmation to the explicit expired state', async () => {
    const api = service(vi.fn(async () => jsonResponse({ error: 'reservation_expired' }, 410)));
    const failure = await api.confirmUpload(reservation.reservationId, 'k').catch((error: unknown) => error);
    expect((failure as ChatImageError).code).toBe('image_upload_expired');
    expect((failure as Error).message).toBe(UPLOAD_EXPIRED_MESSAGE);
  });

  it('maps a confirmation quota refusal to the quota message', async () => {
    const api = service(vi.fn(async () => jsonResponse({ error: 'image_quota_exceeded' }, 409)));
    await expect(api.confirmUpload(reservation.reservationId, 'k')).rejects.toMatchObject({
      code: 'image_quota_exceeded',
      message: QUOTA_EXCEEDED_MESSAGE,
    });
  });

  it('resolves display URLs, falls back to another rendition, and keeps unavailable per id', async () => {
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const ids = (JSON.parse(String(init.body)) as { imageIds: string[] }).imageIds;
      expect(ids.length).toBeLessThanOrEqual(20);
      return jsonResponse({
        items: [
          { imageId: 'a', status: 'ok', urls: { original: 'https://signed.test/a-original', display: 'https://signed.test/a-display' } },
          { imageId: 'b', status: 'ok', urls: { original: 'https://signed.test/b-original' } },
          { imageId: 'c', status: 'ok', urls: { original: 'https://signed.test/c-original', display: null, thumb: 'https://signed.test/c-thumb' } },
          { imageId: 'd', status: 'unavailable' },
        ],
      });
    });
    const api = service(fetchMock);
    const resolved = await api.resolveUrls(['a', 'b', 'c', 'd', 'a']);

    expect(resolved.get('a')).toEqual({ status: 'ok', url: 'https://signed.test/a-display' });
    expect(resolved.get('b')).toEqual({ status: 'ok', url: 'https://signed.test/b-original' });
    expect(resolved.get('c')).toEqual({ status: 'ok', url: 'https://signed.test/c-original' });
    expect(resolved.get('d')).toEqual({ status: 'unavailable' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(fetchMock.mock.calls[0][1].body)).imageIds).toEqual(['a', 'b', 'c', 'd']);
  });

  it('batches more than twenty image ids', async () => {
    const calls: string[][] = [];
    const api = service(vi.fn(async (_url: string, init: RequestInit) => {
      const ids = (JSON.parse(String(init.body)) as { imageIds: string[] }).imageIds;
      calls.push(ids);
      return jsonResponse({ items: ids.map((imageId) => ({ imageId, status: 'ok', urls: { original: `https://signed.test/${imageId}` } })) });
    }));
    const ids = Array.from({ length: 21 }, (_, index) => `id-${index}`);
    const resolved = await api.resolveUrls(ids);
    expect(calls.map((call) => call.length)).toEqual([20, 1]);
    expect(resolved.size).toBe(21);
    expect(resolved.get('id-20')).toEqual({ status: 'ok', url: 'https://signed.test/id-20' });
  });

  it('resolves previews thumb → display → original on the same authenticated transport and keeps per-id availability', async () => {
    const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
      void url;
      void init;
      return jsonResponse({
        items: [
          { imageId: 'a', status: 'ok', urls: { thumb: 'https://signed.test/a-thumb', display: 'https://signed.test/a-display', original: 'https://signed.test/a-original' } },
          { imageId: 'b', status: 'ok', urls: { thumb: '', display: 'https://signed.test/b-display', original: 'https://signed.test/b-original' } },
          { imageId: 'c', status: 'ok', urls: { original: 'https://signed.test/c-original' } },
          { imageId: 'd', status: 'ok', urls: { thumb: null, display: null, original: null } },
          { imageId: 'e', status: 'unavailable' },
        ],
      });
    });
    const api = service(fetchMock);
    const controller = new AbortController();
    const resolved = await api.resolvePreviewUrls(['a', 'b', 'c', 'd', 'e', 'a'], { signal: controller.signal });

    expect(resolved.get('a')).toEqual({ status: 'ok', url: 'https://signed.test/a-thumb', rendition: 'thumb' });
    expect(resolved.get('b')).toEqual({ status: 'ok', url: 'https://signed.test/b-display', rendition: 'display' });
    expect(resolved.get('c')).toEqual({ status: 'ok', url: 'https://signed.test/c-original', rendition: 'original' });
    expect(resolved.get('d')).toEqual({ status: 'unavailable' });
    expect(resolved.get('e')).toEqual({ status: 'unavailable' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://service.test/images/urls');
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer access-token');
    expect(new Headers(init.headers).get('x-anywear-client-version')).toBe('21');
    expect(init.signal).toBe(controller.signal);
    expect(JSON.parse(String(init.body))).toEqual({ imageIds: ['a', 'b', 'c', 'd', 'e'] });
    // Existing general display-first resolution is unchanged.
    const ordinary = await api.resolveUrls(['a']);
    expect(ordinary.get('a')).toEqual({ status: 'ok', url: 'https://signed.test/a-display' });
  });

  it('preview resolution returns explicit unavailable on transport failure', async () => {
    const api = service(vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    expect((await api.resolvePreviewUrls(['a'])).get('a')).toEqual({ status: 'unavailable' });
  });

  it('returns the explicit unavailable state when signing itself fails or the service errors', async () => {
    const api = service(vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    expect((await api.resolveUrls(['a'])).get('a')).toEqual({ status: 'unavailable' });
  });

  it('never writes a signed URL to localStorage', async () => {
    localStorage.clear();
    const api = service(vi.fn(async () => jsonResponse({
      items: [{ imageId: 'a', status: 'ok', urls: { original: 'https://signed.test/secret-capability' } }],
    })));
    await api.resolveUrls(['a']);
    expect(localStorage.length).toBe(0);
    expect(JSON.stringify(localStorage)).not.toContain('secret-capability');
  });

  it('reads GET /chat/capabilities with the bearer token and parses the minimal image gate', async () => {
    const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
      void url;
      void init;
      return jsonResponse({ image_input: { available: true } });
    });
    const api = service(fetchMock);
    const capabilities = await api.capabilities();
    expect(fetchMock.mock.calls[0][0]).toBe('http://service.test/chat/capabilities');
    expect(fetchMock.mock.calls[0][1].headers).toBeInstanceOf(Headers);
    expect(new Headers(fetchMock.mock.calls[0][1].headers).get('authorization')).toBe('Bearer access-token');
    expect(capabilities?.imageInput.available).toBe(true);
    expect(capabilities).toEqual({ imageInput: { available: true } });
    expect(Object.keys(capabilities ?? {})).toEqual(['imageInput']);
    expect(Object.keys(capabilities?.imageInput ?? {})).toEqual(['available']);
  });

  it('ignores unknown capability members at the top level and inside image_input', () => {
    const parsed = parseChatCapabilities({
      image_input: { available: true, future_limit: 4 },
      future_capability: { version: 1, min_client_version: 1 },
    });
    expect(parsed).toEqual({ imageInput: { available: true } });
    expect(Object.keys(parsed ?? {})).toEqual(['imageInput']);
    expect(Object.keys(parsed?.imageInput ?? {})).toEqual(['available']);
  });

  it('treats an unavailable or malformed capability read as not available', async () => {
    expect(parseChatCapabilities({ image_input: { available: false } })).toEqual({
      imageInput: { available: false },
    });
    expect(parseChatCapabilities({ image_input: { available: 'true' } })).toBeNull();
    expect(parseChatCapabilities({ image_input: { available: 1 } })).toBeNull();
    expect(parseChatCapabilities({ image_input: {} })).toBeNull();
    expect(parseChatCapabilities({ image_input: null })).toBeNull();
    expect(parseChatCapabilities({ image_input: 'yes' })).toBeNull();
    expect(parseChatCapabilities({})).toBeNull();
    expect(parseChatCapabilities({ nope: true })).toBeNull();
    const api = service(vi.fn(async () => jsonResponse({ error: 'not_found' }, 404)));
    expect(await api.capabilities()).toBeNull();
    const failedTransport = service(vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    expect(await failedTransport.capabilities()).toBeNull();
    const invalidJson = service(vi.fn(async () => new Response('not-json', { status: 200 })));
    expect(await invalidJson.capabilities()).toBeNull();
  });
});
