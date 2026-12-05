import { describe, it, expect } from 'vitest';
import {
  getImageRendition,
  getOutfitLookImage,
  getPrimaryImageRendition,
  renditionCacheKey,
} from './image-utils';

const SIGNED = 'https://anywear-beta.s3.amazonaws.com/wardrobe/item.jpg?X-Amz-Signature=abc';
const THUMB = 'https://anywear-beta.s3.amazonaws.com/wardrobe/item-thumb.webp?X-Amz-Signature=thumb';
const DISPLAY = 'https://anywear-beta.s3.amazonaws.com/wardrobe/item-display.webp?X-Amz-Signature=display';

describe('getPrimaryImageRendition', () => {
  it('returns the primary entry resolved to the requested rendition, not the first entry', () => {
    expect(getPrimaryImageRendition([
      {
        imageId: 'image-1',
        url: 'https://example.com/first.jpg',
        urls: { original: 'https://example.com/first.jpg', thumb: 'https://example.com/first-thumb.webp' },
        isPrimary: false,
      },
      { imageId: 'image-2', url: SIGNED, urls: { original: SIGNED, thumb: THUMB }, isPrimary: true },
    ], 'thumb')).toEqual({ src: THUMB, cacheKey: 'image-2-thumb' });
  });

  it('falls back to the first entry when none is marked primary', () => {
    expect(getPrimaryImageRendition([
      { imageId: 'image-1', url: SIGNED, urls: { original: SIGNED, thumb: THUMB }, isPrimary: false },
      { imageId: 'image-2', url: 'https://example.com/second.jpg', isPrimary: false },
    ], 'thumb')).toEqual({ src: THUMB, cacheKey: 'image-1-thumb' });
  });

  it('paints the retained url under the original cache key when the rendition is absent', () => {
    expect(getPrimaryImageRendition([
      { imageId: 'image-1', url: SIGNED, urls: { original: SIGNED }, isPrimary: true },
    ], 'thumb')).toEqual({ src: SIGNED, cacheKey: 'image-1' });
    // A signing failure is null, not absent: it falls back the same way.
    expect(getPrimaryImageRendition([
      { imageId: 'image-1', url: SIGNED, urls: { original: SIGNED, thumb: null }, isPrimary: true },
    ], 'thumb')).toEqual({ src: SIGNED, cacheKey: 'image-1' });
  });

  it('returns null when only an absent rendition and no url are available', () => {
    expect(getPrimaryImageRendition([{ imageId: 'image-1', url: null, isPrimary: true }], 'thumb')).toBeNull();
    expect(getPrimaryImageRendition([
      { imageId: 'image-1', url: null, urls: { original: null, thumb: null }, isPrimary: true },
    ], 'display')).toBeNull();
  });

  it('returns null for an absent or empty list', () => {
    expect(getPrimaryImageRendition(undefined, 'thumb')).toBeNull();
    expect(getPrimaryImageRendition([], 'thumb')).toBeNull();
  });

  it('paints the value the Service sent without testing its shape', () => {
    // The contract names the members; the Client does not re-derive that from a
    // URL pattern, so an unexpected value is passed on unchanged rather than
    // silently replaced by an empty state.
    expect(getPrimaryImageRendition([
      { imageId: 'image-1', url: 'wardrobe/1234/item.jpg', isPrimary: true },
    ], 'thumb')).toEqual({ src: 'wardrobe/1234/item.jpg', cacheKey: 'image-1' });
  });

  it('resolves the display rendition with its own cache key', () => {
    expect(getPrimaryImageRendition([
      { imageId: 'image-1', url: SIGNED, urls: { original: SIGNED, display: DISPLAY }, isPrimary: true },
    ], 'display')).toEqual({ src: DISPLAY, cacheKey: 'image-1-display' });
  });
});

describe('getImageRendition', () => {
  it('scopes the cache key to the rendition the URL names', () => {
    expect(getImageRendition(
      { url: SIGNED, urls: { original: SIGNED, thumb: THUMB } },
      'vto-hist-image-1',
      'thumb',
    )).toEqual({ src: THUMB, cacheKey: 'vto-hist-image-1-thumb' });
    expect(getImageRendition(
      { url: SIGNED, urls: { original: SIGNED, display: DISPLAY } },
      'vto-result-image-1',
      'display',
    )).toEqual({ src: DISPLAY, cacheKey: 'vto-result-image-1-display' });
  });

  it('keeps the base key when the derivative is absent or signing failed', () => {
    expect(getImageRendition({ url: SIGNED }, 'vto-hist-image-1', 'thumb'))
      .toEqual({ src: SIGNED, cacheKey: 'vto-hist-image-1' });
    expect(getImageRendition(
      { url: SIGNED, urls: { original: SIGNED, thumb: null } },
      'vto-hist-image-1',
      'thumb',
    )).toEqual({ src: SIGNED, cacheKey: 'vto-hist-image-1' });
  });

  it('returns null for an absent image or one with no displayable member', () => {
    expect(getImageRendition(null, 'image-1', 'thumb')).toBeNull();
    expect(getImageRendition(undefined, 'image-1', 'thumb')).toBeNull();
    expect(getImageRendition({ url: null }, 'image-1', 'thumb')).toBeNull();
    expect(getImageRendition({ url: '' }, 'image-1', 'thumb')).toBeNull();
  });

  it('does not treat an empty derivative string as a produced rendition', () => {
    expect(getImageRendition({ url: SIGNED, urls: { thumb: '' } }, 'image-1', 'thumb'))
      .toEqual({ src: SIGNED, cacheKey: 'image-1' });
  });
});

describe('renditionCacheKey', () => {
  it('extends the original key rather than replacing it', () => {
    expect(renditionCacheKey('image-1', 'thumb')).toBe('image-1-thumb');
    expect(renditionCacheKey('image-1', 'display')).toBe('image-1-display');
    expect(renditionCacheKey('image-1', 'thumb')).not.toBe('image-1');
  });
});

describe('getOutfitLookImage', () => {
  const LOOK_URL = 'https://anywear-beta.s3.amazonaws.com/outfit-generations/user/outfit/gen.png?X-Amz-Signature=signed';
  const LOOK_THUMB = 'https://anywear-beta.s3.amazonaws.com/outfit-generations/user/outfit/gen-thumb.webp?X-Amz-Signature=thumb';

  it('uses the completed look thumb and namespaces the cache by generation', () => {
    const first = getOutfitLookImage({
      generationId: 'generation-1',
      url: LOOK_URL,
      urls: { original: LOOK_URL, thumb: LOOK_THUMB },
      createdAt: '2026-06-01T00:00:00.000Z',
    });
    const second = getOutfitLookImage({
      generationId: 'generation-2',
      url: LOOK_URL,
      urls: { original: LOOK_URL, thumb: LOOK_THUMB },
      createdAt: '2026-06-02T00:00:00.000Z',
    });

    expect(first).toEqual({ src: LOOK_THUMB, cacheKey: 'outfit-look-generation-1-thumb' });
    expect(second?.cacheKey).toBe('outfit-look-generation-2-thumb');
    expect(second?.cacheKey).not.toBe(first?.cacheKey);
  });

  it('falls back to the retained url under the original cache key', () => {
    expect(getOutfitLookImage({
      generationId: 'generation-1',
      url: LOOK_URL,
      urls: { original: LOOK_URL, thumb: null },
      createdAt: '2026-06-01T00:00:00.000Z',
    })).toEqual({ src: LOOK_URL, cacheKey: 'outfit-look-generation-1' });
    expect(getOutfitLookImage({
      generationId: 'generation-1',
      url: LOOK_URL,
      createdAt: '2026-06-01T00:00:00.000Z',
    })).toEqual({ src: LOOK_URL, cacheKey: 'outfit-look-generation-1' });
  });

  it('paints a signed derivative even when the original URL did not sign', () => {
    expect(getOutfitLookImage({
      generationId: 'generation-1',
      url: null,
      urls: { original: null, thumb: LOOK_THUMB },
    })).toEqual({ src: LOOK_THUMB, cacheKey: 'outfit-look-generation-1-thumb' });
  });

  it('returns the empty state for an outfit with no completed look', () => {
    expect(getOutfitLookImage(null)).toBeNull();
    expect(getOutfitLookImage(undefined)).toBeNull();
    expect(getOutfitLookImage({ generationId: '', url: LOOK_URL })).toBeNull();
    expect(getOutfitLookImage({ generationId: 'generation-1', url: '' })).toBeNull();
    expect(getOutfitLookImage({ generationId: 'generation-1', url: null })).toBeNull();
  });
});
