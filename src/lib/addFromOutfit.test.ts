import { describe, expect, it } from 'vitest';

import {
  addFromOutfitInfo,
  addFromOutfitNotice,
  addFromOutfitRefusalMessage,
  addFromOutfitRows,
  addFromOutfitSameMemberSet,
  addFromOutfitSelection,
  patchAddFromOutfitRoomListSummary,
  resolveAddFromOutfitSelection,
  reviewAddFromOutfitSelection,
} from './addFromOutfit';
import type { GetOutfits200OutfitsItem } from '@/api/model/getOutfits200OutfitsItem';
import type { GetFittingRoomsFittingRoomId200 } from '@/api/model/getFittingRoomsFittingRoomId200';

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

describe('Add from Outfit reviewed selection and union', () => {
  function ids(...values: string[]) {
    return values.map((id) => member(id));
  }

  it('shows and speaks a distinguishing ordinal for duplicate and fallback names', () => {
    const rows = addFromOutfitRows([
      outfit('w1', ids('a'), 'Weekend'),
      outfit('s1', ids('b'), 'Summer'),
      outfit('w2', ids('c'), 'Weekend'),
      outfit('u1', ids('d'), null),
      outfit('u2', ids('e'), '   '),
    ]);
    expect(rows.map((row) => row.ordinalLabel)).toEqual([
      'Outfit 1 of 2',
      null,
      'Outfit 2 of 2',
      'Outfit 1 of 2',
      'Outfit 2 of 2',
    ]);
    expect(addFromOutfitRows([outfit('u1', ids('d'), null)])[0].ordinalLabel)
      .toBe('Outfit 1 of 1');
  });

  it('captures a copy of the reviewed member snapshot and display label', () => {
    const source = [outfit('o1', ids('z', 'a'), '  Weekend  ')];
    const selected = addFromOutfitSelection(source, 'o1');
    expect(selected).toEqual({
      id: 'o1',
      displayName: 'Weekend',
      ordinalLabel: null,
      memberIds: ['z', 'a'],
    });
    selected!.memberIds.push('changed');
    expect(selected!.memberIds).toEqual(['z', 'a', 'changed']);
    expect(addFromOutfitInfo(source[0]).memberIds).toEqual(['z', 'a']);
    expect(addFromOutfitSelection(source, 'missing')).toBeNull();
    expect(addFromOutfitSelection([outfit('zero', [])], 'zero')).toBeNull();
  });

  it('keeps the union in latest-rendered outfit order then returned member order, without a five-piece cap', () => {
    const source = [
      outfit('o1', ids('a', 'b', 'c'), 'One'),
      outfit('o2', ids('c', 'd'), 'Two'),
      outfit('o3', ids('e', 'f', 'g'), 'Three'),
      outfit('o4', ids('x', 'y'), 'Unselected'),
    ];
    const selections = ['o3', 'o1', 'o2'].map((id) => addFromOutfitSelection(source, id)!);
    const review = reviewAddFromOutfitSelection(source, selections);
    expect(review.ready).toBe(true);
    expect(review.checkedCount).toBe(3);
    expect(review.uniquePieceCount).toBe(7);
    expect(review.submission).toEqual({
      memberIds: ['a', 'b', 'c', 'd', 'e', 'f', 'g'],
      outfits: [
        expect.objectContaining({ id: 'o1', displayName: 'One' }),
        expect.objectContaining({ id: 'o2', displayName: 'Two' }),
        expect.objectContaining({ id: 'o3', displayName: 'Three' }),
      ],
    });
    expect(review.submission!.memberIds).not.toContain('x');
    expect(new Set(review.submission!.memberIds).size).toBe(7);

    const reversed = [
      outfit('o1', ids('e', 'f', 'g'), 'One'),
      outfit('o2', ids('c', 'd'), 'Two'),
      outfit('o3', ids('a', 'b', 'c'), 'Three'),
    ];
    const reversedSelections = ['o3', 'o1', 'o2'].map((id) => addFromOutfitSelection(reversed, id)!);
    expect(reviewAddFromOutfitSelection(reversed, reversedSelections).submission!.memberIds)
      .toEqual(['e', 'f', 'g', 'c', 'd', 'a', 'b']);
  });

  it('accepts only a valid equal member set irrespective of order or click order', () => {
    const reviewed = addFromOutfitSelection([outfit('o1', ids('a', 'b', 'c'))], 'o1')!;
    expect(addFromOutfitSameMemberSet(['a', 'b', 'c'], ['c', 'a', 'b'])).toBe(true);
    expect(addFromOutfitSameMemberSet(['a', 'b', 'c'], ['a', 'b'])).toBe(false);
    expect(addFromOutfitSameMemberSet(['a', 'b'], ['a', 'c'])).toBe(false);

    const reordered = [outfit('o1', ids('c', 'b', 'a'))];
    const equal = resolveAddFromOutfitSelection(reordered, reviewed);
    expect(equal.status).toBe('eligible');
    expect(equal.reason).toBeNull();
    const review = reviewAddFromOutfitSelection(reordered, [reviewed]);
    expect(review.ready).toBe(true);
    expect(review.entries[0].selection.memberIds).toEqual(['a', 'b', 'c']);
    expect(review.submission!.memberIds).toEqual(['c', 'b', 'a']);
  });

  it('blocks the whole selection for a changed, invalid or vanished checked outfit and never prunes it', () => {
    const original = [outfit('one', ids('a', 'b'), 'One'), outfit('two', ids('c'), 'Two')];
    const first = addFromOutfitSelection(original, 'one')!;
    const second = addFromOutfitSelection(original, 'two')!;

    const changedSource = [outfit('one', ids('a', 'd'), 'One'), outfit('two', ids('c'), 'Two')];
    const changed = reviewAddFromOutfitSelection(changedSource, [first, second]);
    expect(changed.entries.map((entry) => entry.status)).toEqual(['changed', 'eligible']);
    expect(changed.entries[0].reason).toMatch(/pieces changed/i);
    expect(changed.ready).toBe(false);
    expect(changed.submission).toBeNull();
    expect(changed.entries[0].selection).toEqual(first);
    expect(changed.uniquePieceCount).toBe(3);

    const invalidSource = [
      outfit('one', [member('a', { archivedAt: '2026-01-01T00:00:00.000Z' }), member('b')], 'One'),
      outfit('two', ids('c'), 'Two'),
    ];
    const invalid = reviewAddFromOutfitSelection(invalidSource, [first, second]);
    expect(invalid.entries.map((entry) => entry.status)).toEqual(['invalid', 'eligible']);
    expect(invalid.entries[0].reason).toMatch(/archived/i);
    expect(invalid.ready).toBe(false);
    expect(invalid.entries[1].selection).toBe(second);

    const vanished = reviewAddFromOutfitSelection([], [first, second]);
    expect(vanished.entries.map((entry) => entry.status)).toEqual(['missing', 'missing']);
    expect(vanished.entries[0].reason).toMatch(/no longer in your saved outfits/i);
    expect(vanished.ready).toBe(false);
    expect(vanished.checkedCount).toBe(2);
    expect(vanished.submission).toBeNull();
  });

  it('keeps per-outfit eligibility and deduplicates shared pieces once', () => {
    const shared = [outfit('one', ids('a', 'b'), 'One'), outfit('two', ids('b', 'c'), 'Two')];
    const selections = ['one', 'two'].map((id) => addFromOutfitSelection(shared, id)!);
    const review = reviewAddFromOutfitSelection(shared, selections);
    expect(review.submission!.memberIds).toEqual(['a', 'b', 'c']);
    expect(review.uniquePieceCount).toBe(3);

    const six = [outfit('six', ids('1', '2', '3', '4', '5', '6'), 'Six'), outfit('two', ids('b', 'c'), 'Two')];
    expect(addFromOutfitSelection(six, 'six')).toBeNull();
    expect(addFromOutfitInfo(six[0]).reason).toMatch(/more than 5/i);
    const sixReview = reviewAddFromOutfitSelection(six, [addFromOutfitSelection(six, 'two')!]);
    expect(sixReview.ready).toBe(true);
    expect(sixReview.submission!.memberIds).toEqual(['b', 'c']);
  });
});

describe('Add from Outfit success notice and cache summary', () => {
  it('uses one P-of-N template for all, some and none shown, with exact distinct accounting', () => {
    expect(addFromOutfitNotice({
      submittedMemberIds: ['a', 'b', 'c'],
      selectedOutfits: [{ displayName: 'Weekend' }],
      roomItems: [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'extra' }, { id: 'a' }],
    })).toBe('The room now shows 3 of 3 selected pieces from “Weekend”. Your current try-on choices are unchanged.');
    expect(addFromOutfitNotice({
      submittedMemberIds: ['a', 'b', 'c', 'd'],
      selectedOutfits: [{ displayName: 'One' }, { displayName: 'Two' }],
      roomItems: [{ id: 'a' }, { id: 'b' }, { id: 'extra' }],
    })).toBe('The room now shows 2 of 4 selected pieces from 2 outfits. Your current try-on choices are unchanged.');
    expect(addFromOutfitNotice({
      submittedMemberIds: ['a', 'b', 'c', 'd'],
      selectedOutfits: [{ displayName: 'One' }, { displayName: 'Two' }],
      roomItems: [{ id: 'extra' }],
    })).toBe('The room now shows 0 of 4 selected pieces from 2 outfits. Your current try-on choices are unchanged.');
  });

  it('counts shared/already-staged submitted IDs once and singularizes only one submitted piece', () => {
    expect(addFromOutfitNotice({
      submittedMemberIds: ['a', 'a', 'b'],
      selectedOutfits: [{ displayName: 'One' }, { displayName: 'Two' }],
      roomItems: [{ id: 'a' }, { id: 'b' }],
    })).toBe('The room now shows 2 of 2 selected pieces from 2 outfits. Your current try-on choices are unchanged.');
    expect(addFromOutfitNotice({
      submittedMemberIds: ['a'],
      selectedOutfits: [{ displayName: 'Untitled Outfit' }, { displayName: 'Two' }],
      roomItems: [{ id: 'a' }],
    })).toBe('The room now shows 1 of 1 selected piece from 2 outfits. Your current try-on choices are unchanged.');
    expect(addFromOutfitNotice({
      submittedMemberIds: ['a'],
      selectedOutfits: [{ displayName: 'Untitled Outfit' }],
      roomItems: [{ id: 'a' }],
    })).toBe('The room now shows 1 of 1 selected piece from “Untitled Outfit”. Your current try-on choices are unchanged.');
  });

  it('patches only the matching summary in an existing room list and never creates one', () => {
    const existing = {
      fittingRooms: [
        { id: 'room-1', userId: 'u1', name: 'Old', isDefault: true, itemCount: 1, createdAt: '2026-01-01T00:00:00.000Z' },
        { id: 'room-2', userId: 'u1', name: 'Other', isDefault: false, itemCount: 4, createdAt: '2026-01-02T00:00:00.000Z' },
      ],
    };
    const updated: GetFittingRoomsFittingRoomId200 = {
      id: 'room-1',
      userId: 'u1',
      name: 'Returned name',
      isDefault: false,
      itemCount: 9,
      createdAt: '2026-02-01T00:00:00.000Z',
      items: [],
    };
    const patched = patchAddFromOutfitRoomListSummary(existing, updated)!;
    expect(patched).not.toBe(existing);
    expect(patched.fittingRooms[0]).toEqual({
      id: 'room-1',
      userId: 'u1',
      name: 'Returned name',
      isDefault: false,
      itemCount: 9,
      createdAt: '2026-02-01T00:00:00.000Z',
    });
    expect(patched.fittingRooms[1]).toBe(existing.fittingRooms[1]);
    expect(existing.fittingRooms[0].name).toBe('Old');
    expect(patchAddFromOutfitRoomListSummary(undefined, updated)).toBeUndefined();
    expect(patchAddFromOutfitRoomListSummary({
      fittingRooms: [existing.fittingRooms[1]],
    }, updated)).toEqual({ fittingRooms: [existing.fittingRooms[1]] });
  });
});
