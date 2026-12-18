import { describe, it, expect } from 'vitest';
import {
  OUTFIT_LOOK_POLL_INTERVAL_MS,
  classifyOutfitLookAction,
  deriveOutfitLookMedia,
  outfitHasActiveGeneration,
  outfitLookLatestStatus,
  outfitLookRefetchInterval,
  outfitsHaveActiveGeneration,
  type LocalLookState,
  type OutfitLookState,
} from './outfit-look';

const SIGNED = 'https://s3.example/look.png?X-Amz-Signature=a';
const THUMB = 'https://s3.example/look-thumb.webp?X-Amz-Signature=b';

function generation(status: string, id = 'gen-2') {
  return { id, status, errorCode: null, createdAt: '2026-06-02T00:00:00.000Z' };
}

function signedLook(generationId = 'gen-1', extra: Record<string, unknown> = {}) {
  return { generationId, url: SIGNED, urls: { original: SIGNED, thumb: THUMB }, createdAt: '2026-06-01T00:00:00.000Z', ...extra };
}

const NEVER: OutfitLookState = { latestGeneration: null, look: null };

describe('outfit look polling', () => {
  it('keeps polling while any returned generation is Pending or Processing', () => {
    const data = {
      outfits: [
        { latestGeneration: { status: 'Complete' } },
        { latestGeneration: { status: 'Processing' } },
      ],
    };

    expect(outfitLookRefetchInterval(data)).toBe(OUTFIT_LOOK_POLL_INTERVAL_MS);
    expect(outfitsHaveActiveGeneration(data.outfits)).toBe(true);
  });

  it('stops polling at a terminal status', () => {
    expect(outfitLookRefetchInterval({
      outfits: [
        { latestGeneration: { status: 'Complete' } },
        { latestGeneration: { status: 'Failed' } },
      ],
    })).toBe(false);
    expect(outfitLookRefetchInterval({
      outfits: [{ latestGeneration: null }, {}],
    })).toBe(false);
    expect(outfitLookRefetchInterval({ outfits: [] })).toBe(false);
    expect(outfitLookRefetchInterval(undefined)).toBe(false);
  });

  it('treats only Pending and Processing as active', () => {
    expect(outfitHasActiveGeneration({ latestGeneration: { status: 'Pending' } })).toBe(true);
    expect(outfitHasActiveGeneration({ latestGeneration: { status: 'Processing' } })).toBe(true);
    expect(outfitHasActiveGeneration({ latestGeneration: { status: 'Complete' } })).toBe(false);
    expect(outfitHasActiveGeneration({ latestGeneration: { status: 'Failed' } })).toBe(false);
    expect(outfitHasActiveGeneration(null)).toBe(false);
  });
});

describe('the single look-action classifier', () => {
  it('offers Generate look only when both fields are explicitly null', () => {
    const decision = classifyOutfitLookAction(NEVER);
    expect(decision).toMatchObject({ action: 'Generate look', state: 'idle', neverGenerated: true, valid: true });
  });

  it('offers New look for a completed look record whether signed or unsigned', () => {
    expect(classifyOutfitLookAction({
      latestGeneration: generation('Complete'),
      look: signedLook('gen-2'),
    })).toMatchObject({ action: 'New look', state: 'idle' });

    expect(classifyOutfitLookAction({
      latestGeneration: generation('Complete'),
      look: { generationId: 'gen-2', url: null, urls: null },
    })).toMatchObject({ action: 'New look', state: 'idle' });
  });

  it('offers New look when only the signed thumb exists and url is null', () => {
    const decision = classifyOutfitLookAction({
      latestGeneration: generation('Complete'),
      look: { generationId: 'gen-2', url: null, urls: { original: null, thumb: THUMB } },
    });
    expect(decision).toMatchObject({ action: 'New look', state: 'idle' });
    const media = deriveOutfitLookMedia({
      latestGeneration: generation('Complete'),
      look: { generationId: 'gen-2', url: null, urls: { original: null, thumb: THUMB } },
    });
    expect(media).toMatchObject({
      kind: 'image',
      current: true,
      caption: null,
      image: { src: THUMB, cacheKey: 'outfit-look-gen-2-thumb' },
    });
  });

  it('offers Retry for a Failed latest generation even when an older look exists', () => {
    expect(classifyOutfitLookAction({
      latestGeneration: generation('Failed'),
      look: signedLook('gen-1'),
    })).toMatchObject({ action: 'Retry', state: 'failed' });
    expect(classifyOutfitLookAction({
      latestGeneration: generation('Failed'),
      look: null,
    })).toMatchObject({ action: 'Retry', state: 'failed' });
  });

  it('offers no normal action for Pending or Processing, with or without an older look', () => {
    for (const status of ['Pending', 'Processing']) {
      expect(classifyOutfitLookAction({
        latestGeneration: generation(status),
        look: null,
      })).toMatchObject({ action: null, state: 'active' });
      expect(classifyOutfitLookAction({
        latestGeneration: generation(status),
        look: signedLook('gen-1'),
      })).toMatchObject({ action: null, state: 'active' });
    }
  });

  it.each<LocalLookState>(['submitting', 'accepted', 'unresolved'])(
    'offers no normal action while locally %s',
    (local) => {
      // Even with strong-looking evidence, the page-owned request state wins.
      expect(classifyOutfitLookAction({
        latestGeneration: generation('Complete'),
        look: signedLook('gen-2'),
      }, local)).toMatchObject({ action: null, state: local });
      expect(classifyOutfitLookAction(NEVER, local)).toMatchObject({ action: null, state: local });
      expect(classifyOutfitLookAction({
        latestGeneration: generation('Failed'),
        look: null,
      }, local)).toMatchObject({ action: null, state: local });
    },
  );

  it('fails closed on an unrecognized status', () => {
    expect(classifyOutfitLookAction({
      latestGeneration: generation('Completeish'),
      look: null,
    })).toMatchObject({ action: null, state: 'unknown' });
  });

  it('fails closed on missing fields, even though the old helper treated them as null', () => {
    expect(classifyOutfitLookAction({})).toMatchObject({ action: null, state: 'unknown' });
    expect(classifyOutfitLookAction({ latestGeneration: null })).toMatchObject({ action: null, state: 'unknown' });
    expect(classifyOutfitLookAction({ look: null })).toMatchObject({ action: null, state: 'unknown' });
    expect(classifyOutfitLookAction(undefined)).toMatchObject({ action: null, state: 'unknown' });
  });

  it('fails closed on Complete with a null or mismatched look', () => {
    expect(classifyOutfitLookAction({
      latestGeneration: generation('Complete'),
      look: null,
    })).toMatchObject({ action: null, state: 'unknown' });
    expect(classifyOutfitLookAction({
      latestGeneration: generation('Complete'),
      look: signedLook('gen-1'),
    })).toMatchObject({ action: null, state: 'unknown' });
  });

  it('fails closed on other inconsistent combinations', () => {
    expect(classifyOutfitLookAction({
      latestGeneration: null,
      look: signedLook('gen-1'),
    })).toMatchObject({ action: null, state: 'unknown' });
    expect(classifyOutfitLookAction({
      latestGeneration: generation('Failed'),
      look: signedLook('gen-2'),
    })).toMatchObject({ action: null, state: 'unknown' });
    expect(classifyOutfitLookAction({
      latestGeneration: generation('Pending'),
      look: signedLook('gen-2'),
    })).toMatchObject({ action: null, state: 'unknown' });
  });

  it('fails closed on malformed look fields, a missing generation id, or an unknown status record', () => {
    expect(classifyOutfitLookAction({
      latestGeneration: generation('Complete'),
      look: { generationId: 'gen-2', url: 12 } as never,
    })).toMatchObject({ action: null, state: 'unknown' });
    expect(classifyOutfitLookAction({
      latestGeneration: { status: 'Complete' } as never,
      look: null,
    })).toMatchObject({ action: null, state: 'unknown' });
    expect(outfitLookLatestStatus({
      latestGeneration: { status: 'Complete' } as never,
      look: null,
    })).toBeNull();
  });

  it('never lets media availability change the approved action', () => {
    // Unsigned completed look still offers New look.
    expect(classifyOutfitLookAction({
      latestGeneration: generation('Complete'),
      look: { generationId: 'gen-2', url: null },
    }).action).toBe('New look');
    // A signed older look beside Failed still offers Retry.
    expect(classifyOutfitLookAction({
      latestGeneration: generation('Failed'),
      look: signedLook('gen-1'),
    }).action).toBe('Retry');
  });

  it('gates the card badge on a structurally valid recognized status', () => {
    expect(outfitLookLatestStatus({ latestGeneration: generation('Pending'), look: null })).toBe('Pending');
    expect(outfitLookLatestStatus({ latestGeneration: generation('Complete'), look: null })).toBe('Complete');
    expect(outfitLookLatestStatus({ latestGeneration: generation('Failed'), look: null })).toBe('Failed');
    expect(outfitLookLatestStatus({ latestGeneration: generation('Unknown'), look: null })).toBeNull();
    expect(outfitLookLatestStatus({ latestGeneration: { status: 'Failed' } as never, look: null })).toBeNull();
    expect(outfitLookLatestStatus({ latestGeneration: null, look: null })).toBeNull();
  });
});

describe('Edit Outfit look media derivation (separate from the action)', () => {
  it('prefers the signed thumb and falls back to the retained signed url under its cache key', () => {
    expect(deriveOutfitLookMedia({
      latestGeneration: generation('Complete', 'gen-1'),
      look: signedLook('gen-1'),
    })).toMatchObject({
      kind: 'image',
      image: { src: THUMB, cacheKey: 'outfit-look-gen-1-thumb' },
      generationId: 'gen-1',
      current: true,
      lastCompleted: false,
      caption: null,
    });

    expect(deriveOutfitLookMedia({
      latestGeneration: generation('Complete', 'gen-1'),
      look: { generationId: 'gen-1', url: SIGNED },
    })).toMatchObject({
      kind: 'image',
      image: { src: SIGNED, cacheKey: 'outfit-look-gen-1' },
      current: true,
      caption: null,
    });
  });

  it('labels an older signed look as the last completed look when Failed, active, unknown or locally marked', () => {
    const older = signedLook('gen-1');
    const cases: Array<[OutfitLookState, LocalLookState, string]> = [
      [{ latestGeneration: generation('Failed'), look: older }, 'idle', 'Last completed look'],
      [{ latestGeneration: generation('Pending'), look: older }, 'idle', 'Last completed look'],
      [{ latestGeneration: generation('Processing'), look: older }, 'idle', 'Last completed look'],
      [{ latestGeneration: generation('Unknown'), look: older }, 'idle', 'Last completed look'],
      [{ latestGeneration: generation('Complete'), look: older }, 'idle', 'Last completed look'],
      [{ latestGeneration: generation('Complete'), look: signedLook('gen-2') }, 'accepted', 'Last completed look'],
      [{ latestGeneration: generation('Complete'), look: signedLook('gen-2') }, 'unresolved', 'Last completed look'],
      [{ latestGeneration: generation('Complete'), look: signedLook('gen-2') }, 'submitting', 'Last completed look'],
    ];
    for (const [outfit, local, caption] of cases) {
      expect(deriveOutfitLookMedia(outfit, local)).toMatchObject({
        kind: 'image',
        current: false,
        lastCompleted: true,
        caption,
      });
    }
  });

  it('shows the placeholder with Image unavailable for an unsigned completed record', () => {
    const media = deriveOutfitLookMedia({
      latestGeneration: generation('Complete'),
      look: { generationId: 'gen-2', url: null, urls: null },
    });
    expect(media).toMatchObject({ kind: 'placeholder', image: null, caption: 'Image unavailable', reason: 'image-unavailable' });
  });

  it('shows the placeholder with a truthful failed caption for Failed without an older look', () => {
    expect(deriveOutfitLookMedia({
      latestGeneration: generation('Failed'),
      look: null,
    })).toMatchObject({ kind: 'placeholder', caption: 'Last try-on failed', reason: 'failed' });
    expect(deriveOutfitLookMedia({
      latestGeneration: generation('Failed'),
      look: { generationId: 'gen-1', url: null },
    })).toMatchObject({ kind: 'placeholder', caption: 'Image unavailable', reason: 'failed' });
  });

  it('shows No look yet only for the explicit null/null record', () => {
    expect(deriveOutfitLookMedia(NEVER)).toMatchObject({
      kind: 'placeholder',
      caption: 'No look yet',
      reason: 'never-generated',
    });
  });

  it('shows a caption-free placeholder for active states with no image, never No look yet or failed', () => {
    for (const status of ['Pending', 'Processing']) {
      const media = deriveOutfitLookMedia({ latestGeneration: generation(status), look: null });
      expect(media).toMatchObject({ kind: 'placeholder', caption: null, reason: 'active' });
      expect(media.caption).not.toBe('No look yet');
      expect(media.caption).not.toBe('Last try-on failed');
    }
    for (const local of ['submitting', 'accepted', 'unresolved'] as const) {
      const media = deriveOutfitLookMedia(NEVER, local);
      expect(media).toMatchObject({ kind: 'placeholder', caption: null, reason: 'checking' });
    }
  });

  it('shows a neutral unavailable placeholder for unknown, malformed and inconsistent records', () => {
    expect(deriveOutfitLookMedia({
      latestGeneration: generation('Mystery'),
      look: null,
    })).toMatchObject({ kind: 'placeholder', caption: 'Look status unavailable' });
    expect(deriveOutfitLookMedia({
      latestGeneration: generation('Complete'),
      look: null,
    })).toMatchObject({ kind: 'placeholder', caption: 'Look status unavailable' });
    expect(deriveOutfitLookMedia({})).toMatchObject({ kind: 'placeholder', caption: 'Look status unavailable' });
  });

  it('never reads wearableItems or member garment images', () => {
    const outfit = {
      latestGeneration: generation('Complete'),
      look: { generationId: 'gen-2', url: null },
      wearableItems: [{ images: [{ url: SIGNED }] }],
    } as OutfitLookState & { wearableItems: unknown };
    expect(deriveOutfitLookMedia(outfit)).toMatchObject({ kind: 'placeholder', image: null });
  });
});
