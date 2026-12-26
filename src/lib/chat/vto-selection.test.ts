import { describe, expect, it } from 'vitest';

import type { GetOutfits200OutfitsItem } from '../../api/model/getOutfits200OutfitsItem';
import type { GetWardrobe200Item } from '../../api/model/getWardrobe200Item';
import {
  garmentName,
  isCanonicalUuid,
  isOrderedWearableIds,
  vtoGarmentChoices,
  vtoOutfitChoices,
} from './vto-selection';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const C = '33333333-3333-4333-8333-333333333333';
const D = '44444444-4444-4444-8444-444444444444';
const OUTFIT = '55555555-5555-4555-8555-555555555555';
const OUTFIT_B = '66666666-6666-4666-8666-666666666666';

function item(
  id: string,
  name: string | null,
  extra: Record<string, unknown> = {},
): GetWardrobe200Item {
  return {
    id,
    name,
    category: 'Top',
    images: [{ imageId: 'img', url: 'https://example.test/signed' }],
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    archivedAt: null,
    ...extra,
  } as unknown as GetWardrobe200Item;
}

function outfit(
  id: string,
  name: string | null,
  members: readonly { id: string; name?: string | null; archivedAt?: string | null; images?: unknown[] }[],
): GetOutfits200OutfitsItem {
  return {
    id,
    userId: 'owner',
    name,
    createdAt: '2026-01-01T00:00:00.000Z',
    wearableItems: members.map((member) => ({
      id: member.id,
      name: member.name ?? 'Wardrobe item',
      category: 'Top',
      images: member.images ?? [{ imageId: 'img', url: 'https://example.test/signed' }],
      archivedAt: member.archivedAt ?? null,
    })),
  } as unknown as GetOutfits200OutfitsItem;
}

describe('the #529 chooser selector vocabulary', () => {
  it('recognises canonical UUIDs and ordered distinct 1–5 garment ids', () => {
    expect(isCanonicalUuid(A)).toBe(true);
    expect(isCanonicalUuid('not-a-uuid')).toBe(false);
    expect(isCanonicalUuid('AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA')).toBe(false);
    expect(isOrderedWearableIds([A])).toBe(true);
    expect(isOrderedWearableIds([A, B, C, D])).toBe(true);
    expect(isOrderedWearableIds([])).toBe(false);
    expect(isOrderedWearableIds([A, A])).toBe(false);
    expect(isOrderedWearableIds([A, B, C, D, A, B])).toBe(false);
    expect(isOrderedWearableIds([A, 'nope'])).toBe(false);
  });

  it('keeps every garment visible, appends archived rows, and disables invalid ones with a reason', () => {
    const choices = vtoGarmentChoices(
      [item(A, 'White Shirt'), item(B, null), item(C, 'Image-less coat', { images: [] })],
      [item(D, 'Archived jacket', { archivedAt: '2026-02-01T00:00:00.000Z' }), item(A, 'Duplicate active row')],
    );
    expect(choices.map((choice) => choice.id)).toEqual([A, B, C, D]);
    expect(choices[0]).toEqual({ id: A, name: 'White Shirt', eligible: true, reason: null });
    expect(choices[1]).toEqual({ id: B, name: 'Wardrobe item', eligible: true, reason: null });
    expect(choices[2]).toMatchObject({ eligible: false, reason: 'This piece has no image yet.' });
    expect(choices[3]).toMatchObject({ eligible: false, reason: 'This piece is in the Storage Box.' });
    expect(garmentName('  Spaced   out \n name ')).toBe('Spaced out name');
    expect(garmentName(null)).toBe('Wardrobe item');
  });

  it('keeps invalid saved Outfits visible with their real member names and reasons', () => {
    const choices = vtoOutfitChoices([
      outfit(OUTFIT, 'Weekend Casual', [
        { id: A, name: 'White Shirt' },
        { id: B, name: 'Blue Jeans' },
      ]),
      outfit(OUTFIT_B, null, [{ id: C, name: 'Coat', archivedAt: '2026-02-01T00:00:00.000Z' }]),
    ]);
    expect(choices[0]).toMatchObject({
      id: OUTFIT,
      name: 'Weekend Casual',
      count: 2,
      memberNames: ['White Shirt', 'Blue Jeans'],
      eligible: true,
      reason: null,
    });
    expect(choices[1]).toMatchObject({
      id: OUTFIT_B,
      name: 'Untitled Outfit',
      count: 1,
      eligible: false,
      reason: 'This outfit includes an archived piece.',
    });
  });
});
