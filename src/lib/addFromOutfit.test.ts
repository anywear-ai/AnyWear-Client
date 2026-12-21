import { describe, expect, it } from 'vitest';

import { addFromOutfitInfo, addFromOutfitRefusalMessage } from './addFromOutfit';
import type { GetOutfits200OutfitsItem } from '@/api/model/getOutfits200OutfitsItem';

function member(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    name: `Piece ${id}`,
    category: 'Top',
    images: [{ imageId: `image-${id}`, url: `https://example.com/${id}.jpg`, view: null, isPrimary: true }],
    archivedAt: null,
    ...overrides,
  };
}

function outfit(id: string, wearableItems: unknown, name: string | null = 'Weekend'): GetOutfits200OutfitsItem {
  return {
    id,
    userId: 'user-1',
    name,
    wearableItems,
    createdAt: '2026-06-01T00:00:00.000Z',
  } as unknown as GetOutfits200OutfitsItem;
}

describe('addFromOutfitInfo', () => {
  it('keeps the complete ordered member-ID set and uses the bounded fallback name', () => {
    const info = addFromOutfitInfo(outfit('o1', [member('b'), member('a'), member('c')], null));
    expect(info).toEqual({
      name: 'Untitled Outfit',
      count: 3,
      memberIds: ['b', 'a', 'c'],
      eligible: true,
      reason: null,
    });
    expect(addFromOutfitInfo(outfit('o2', [member('a')], '   ')).name).toBe('Untitled Outfit');
    expect(addFromOutfitInfo(outfit('o3', [member('a')], '  Summer  ')).name).toBe('Summer');
  });

  it('keeps every unavailable row visible with one readable reason and no member IDs', () => {
    const cases: Array<[string, unknown, RegExp]> = [
      ['missing membership', undefined, /could not be read/i],
      ['non-array membership', {}, /could not be read/i],
      ['invalid member id', [{ id: '' }, member('a')], /could not be read/i],
      ['empty outfit', [], /no pieces/i],
      ['more than five', [member('1'), member('2'), member('3'), member('4'), member('5'), member('6')], /more than 5/i],
      ['archived member', [member('a'), member('b', { archivedAt: '2026-01-01T00:00:00.000Z' })], /archived/i],
      ['image-less member', [member('a'), member('b', { images: [] })], /no image/i],
      ['malformed images', [member('a', { images: 'nope' })], /no image/i],
      ['duplicate member', [member('a'), member('a')], /more than once/i],
    ];
    for (const [label, wearableItems, expected] of cases) {
      const info = addFromOutfitInfo(outfit(label, wearableItems));
      expect(info.eligible, label).toBe(false);
      expect(info.reason, label).toMatch(expected);
    }
  });

  it('prefers invalid/duplicate membership before count and other reasons', () => {
    expect(addFromOutfitInfo(outfit('dupe', [member('a'), member('a'), member('b'), member('c'), member('d'), member('e')])).reason)
      .toMatch(/more than once/i);
    expect(addFromOutfitInfo(outfit('zero-archived', [])).reason).toMatch(/no pieces/i);
  });
});

describe('addFromOutfitRefusalMessage', () => {
  function refusal(data: unknown) {
    return { response: { status: 400, data } };
  }

  it('names every refusal bucket without claiming the prior selection was changed', () => {
    const message = addFromOutfitRefusalMessage(refusal({
      code: 'VALIDATION_ERROR',
      message: 'refused',
      details: {
        archivedItemIds: ['a'],
        missingItemIds: ['b', 'c'],
        imageLessItemIds: ['d'],
        duplicateItemIds: ['e'],
      },
    }), 'fallback');
    expect(message).toContain('Nothing was added');
    expect(message).toContain('1 piece is in the Storage Box');
    expect(message).toContain('2 pieces are no longer in your wardrobe');
    expect(message).toContain('1 piece has no image yet');
    expect(message).toContain('1 piece was listed twice');
    expect(message).toContain('Your staged pieces and current selection are unchanged');
    expect(message).not.toContain('removed from your selection');
  });

  it('falls back to the Service message or the caller fallback when buckets are absent', () => {
    expect(addFromOutfitRefusalMessage(refusal({ message: 'Outfit is gone' }), 'fallback')).toBe('Outfit is gone');
    expect(addFromOutfitRefusalMessage(refusal({ error: 'VALIDATION_ERROR' }), 'fallback')).toBe('VALIDATION_ERROR');
    expect(addFromOutfitRefusalMessage(new Error('Network'), 'fallback')).toBe('Network');
    expect(addFromOutfitRefusalMessage({}, 'fallback')).toBe('fallback');
  });
});
