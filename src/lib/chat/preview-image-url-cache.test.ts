import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  PREVIEW_IMAGE_URL_TTL_MS,
  PreviewImageUrlCache,
  chatPreviewImageUrlCache,
  releaseChatPreviewImageCache,
  resetChatPreviewImageCacheLifecycleForTests,
  retainChatPreviewImageCache,
} from './preview-image-url-cache';

afterEach(() => {
  resetChatPreviewImageCacheLifecycleForTests();
});

describe('#563 preview image URL cache', () => {
  it('keys by owner epoch, action, image, rendition and purpose', () => {
    const now = 1_000;
    const cache = new PreviewImageUrlCache({ now: () => now });
    cache.set('owner-a:1', 'action-1', 'image-1', 'thumb', 'https://signed.test/a1-thumb', now);
    cache.set('owner-a:1', 'action-2', 'image-1', 'thumb', 'https://signed.test/a2-thumb', now);
    cache.set('owner-b:1', 'action-1', 'image-1', 'thumb', 'https://signed.test/b1-thumb', now);

    expect(cache.get('owner-a:1', 'action-1', 'image-1', 'thumb')?.url).toBe('https://signed.test/a1-thumb');
    expect(cache.get('owner-a:1', 'action-1', 'image-1', 'display')).toBeUndefined();
    expect(cache.get('owner-a:1', 'action-2', 'image-1', 'thumb')?.url).toBe('https://signed.test/a2-thumb');
    expect(cache.get('owner-b:1', 'action-1', 'image-1', 'thumb')?.url).toBe('https://signed.test/b1-thumb');
    expect(cache.getImage('owner-a:1', 'action-1', 'image-1')?.url).toBe('https://signed.test/a1-thumb');
    expect(cache.get('owner-a:2', 'action-1', 'image-1', 'thumb')).toBeUndefined();
    expect(cache.get('owner-a:1', 'action-1', 'image-2', 'thumb')).toBeUndefined();

    cache.deleteImage('owner-a:1', 'action-1', 'image-1');
    expect(cache.get('owner-a:1', 'action-1', 'image-1', 'thumb')).toBeUndefined();
    expect(cache.get('owner-a:1', 'action-2', 'image-1', 'thumb')).toBeDefined();

    cache.clearAction('owner-a:1', 'action-2');
    expect(cache.get('owner-a:1', 'action-2', 'image-1', 'thumb')).toBeUndefined();
    expect(cache.get('owner-b:1', 'action-1', 'image-1', 'thumb')).toBeDefined();
    expect(cache.size).toBe(1);
  });

  it('expires at most 50 minutes from request start and caps configured TTL', () => {
    let now = 10_000;
    const cache = new PreviewImageUrlCache({ now: () => now, ttlMs: 90 * 60 * 1000 });
    expect(cache.get('owner', 'action', 'image', 'thumb')).toBeUndefined();
    cache.set('owner', 'action', 'image', 'thumb', 'https://signed.test/thumb', now);
    now += PREVIEW_IMAGE_URL_TTL_MS - 1;
    expect(cache.get('owner', 'action', 'image', 'thumb')?.url).toBe('https://signed.test/thumb');
    now += 1;
    expect(cache.get('owner', 'action', 'image', 'thumb')).toBeUndefined();
    expect(cache.size).toBe(0);

    const shorter = new PreviewImageUrlCache({ now: () => now, ttlMs: 1_000 });
    const startedAt = now;
    now += 500; // response arrives after request start; TTL still counts from start
    shorter.set('owner', 'action', 'image', 'display', 'https://signed.test/display', startedAt);
    now = startedAt + 999;
    expect(shorter.get('owner', 'action', 'image', 'display')).toBeDefined();
    now = startedAt + 1_000;
    expect(shorter.get('owner', 'action', 'image', 'display')).toBeUndefined();
  });

  it('clears the last preview consumer map on unmount and keeps entries across earlier consumers', () => {
    const cache = chatPreviewImageUrlCache;
    retainChatPreviewImageCache();
    retainChatPreviewImageCache();
    cache.set('owner', 'action', 'image', 'thumb', 'https://signed.test/secret', cache.now());
    releaseChatPreviewImageCache();
    expect(cache.size).toBe(1);
    releaseChatPreviewImageCache();
    expect(cache.size).toBe(0);
    retainChatPreviewImageCache();
    releaseChatPreviewImageCache();
  });

  it('never writes preview URLs to browser storage', () => {
    localStorage.clear();
    sessionStorage.clear();
    const cache = chatPreviewImageUrlCache;
    cache.set('owner', 'action', 'image', 'thumb', 'https://signed.test/never-persist', cache.now());
    expect(cache.get('owner', 'action', 'image', 'thumb')?.url).toContain('never-persist');
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
    vi.restoreAllMocks();
  });
});
