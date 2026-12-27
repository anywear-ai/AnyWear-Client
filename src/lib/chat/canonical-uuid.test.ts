import { describe, expect, it } from 'vitest';

import { isCanonicalUuid } from './canonical-uuid';

describe('canonical UUID helper', () => {
  it('accepts only lowercase canonical UUIDs and rejects uppercase/noncanonical values', () => {
    expect(isCanonicalUuid('11111111-1111-4111-8111-111111111111')).toBe(true);
    expect(isCanonicalUuid('not-a-uuid')).toBe(false);
    expect(isCanonicalUuid('AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA')).toBe(false);
    expect(isCanonicalUuid(null)).toBe(false);
    expect(isCanonicalUuid(42)).toBe(false);
  });
});
