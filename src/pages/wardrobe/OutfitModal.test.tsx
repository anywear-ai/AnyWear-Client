// @vitest-environment jsdom
import { vi, describe, it, expect, beforeEach } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { checkPendingDialog } from '@/components/dialogTestSupport';
import OutfitModal from '../../pages/wardrobe/OutfitModal';
import { resetImageCacheForTests, resolveImage } from '../../lib/imageCache';
import { setImageCacheStoreForTests } from '../../lib/imageCacheStore';
import { createWebImageCacheStore } from '../../lib/imageCacheStore.web';
import { seedCachedImage, stubObjectUrls } from '../../lib/imageCacheTestSupport';
import type { ImageCacheStore } from '../../lib/imageCacheStore';

vi.mock('../../api/endpoints/outfits/outfits', () => ({
  usePatchOutfitsId: vi.fn(),
  useDeleteOutfitsId: vi.fn(),
}));
vi.mock('../../components/CachedImage', () => ({
  default: ({ src, cacheKey, alt, className, onError, ...rest }: any) => (
    <img {...rest} src={src} alt={alt} className={className} data-cache-key={cacheKey} onError={onError} />
  ),
}));

import { usePatchOutfitsId, useDeleteOutfitsId } from '../../api/endpoints/outfits/outfits';

const defaultProps = {
  isOpen: true,
  onClose: vi.fn(),
  onSuccess: vi.fn(),
  onRequestLook: vi.fn(),
  onRecoverLook: vi.fn(),
};

let updateOutfit: ReturnType<typeof vi.fn>;
let deleteOutfit: ReturnType<typeof vi.fn>;
/** The session cache the delete cleanup removes entries from. */
let cacheStore: ImageCacheStore;

function makeOutfit(overrides: Record<string, unknown> = {}) {
  return {
    id: 'outfit-1',
    userId: 'user-1',
    name: 'Weekend Casual',
    memberSignature: 'a'.repeat(64),
    wearableItems: [
      { id: 'item-1', name: 'T-Shirt', category: 'Top', images: [], archivedAt: null },
      { id: 'item-2', name: 'Jeans', category: 'Bottom', images: [], archivedAt: null },
    ],
    createdAt: '2024-01-01T00:00:00Z',
    generationCount: 3,
    latestGeneration: null,
    look: null,
    ...overrides,
  } as never;
}

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  updateOutfit = vi.fn();
  deleteOutfit = vi.fn();
  vi.mocked(usePatchOutfitsId).mockReturnValue({ mutate: updateOutfit, isPending: false } as never);
  vi.mocked(useDeleteOutfitsId).mockReturnValue({ mutate: deleteOutfit, isPending: false } as never);
  stubObjectUrls();
  resetImageCacheForTests();
  cacheStore = createWebImageCacheStore();
  setImageCacheStoreForTests(cacheStore);
});

/**
 * Issue 313 — the dialog has no creation mode.
 *
 * An outfit is composed in the Fitting Room, so this surface only renames and
 * deletes an existing one. The tests below hold that boundary: there is no submit
 * that takes a member list, and the members are read-only.
 */
describe('no creation mode', () => {
  it('renders nothing without an outfit to edit', () => {
    const { container } = render(<OutfitModal {...defaultProps} />);
    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('button', { name: /Create Outfit/ })).toBeNull();
  });

  it('offers rename, delete and the applicable look action', () => {
    render(<OutfitModal {...defaultProps} outfit={makeOutfit()} />);

    expect(screen.getByRole('heading', { name: 'Edit Outfit' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save Changes' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Delete Outfit' })).toBeInTheDocument();
    expect(screen.getByTestId('outfit-look-action')).toHaveTextContent('Generate look');
    // No member picker: the list is text, not a set of toggles.
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
    expect(screen.queryByText(/selected/)).toBeNull();
  });
});

/**
 * Issue 332 — an outfit's members are frozen at creation.
 *
 * The dialog therefore renders them as a read-only list (marking the ones in
 * the Storage Box) and saves `{ name }` only. A build that still sent items gets a
 * `400` whose sentence must reach the user, because a silent no-op is the failure
 * this delivery exists to remove.
 */
describe('frozen members', () => {
  it('renders the members as a read-only list and says the set is fixed', () => {
    render(<OutfitModal {...defaultProps} outfit={makeOutfit()} />);

    const members = screen.getAllByTestId('outfit-member');
    expect(members).toHaveLength(2);
    expect(members[0]).toHaveTextContent('T-Shirt');
    expect(screen.getByText(/fixed when it is created/)).toBeInTheDocument();
  });

  it('marks an archived member with the Archived badge', () => {
    render(
      <OutfitModal
        {...defaultProps}
        outfit={makeOutfit({
          wearableItems: [
            { id: 'item-1', name: 'T-Shirt', category: 'Top', images: [], archivedAt: '2026-03-01T09:00:00.000Z' },
          ],
        })}
      />,
    );

    expect(screen.getByTestId('outfit-member-archived')).toHaveTextContent('Archived');
  });

  it('saves only the name', async () => {
    const outfit = makeOutfit();
    const { rerender } = render(<OutfitModal {...defaultProps} outfit={outfit} />);

    fireEvent.change(screen.getByPlaceholderText('e.g. Weekend Casual'), { target: { value: 'Renamed' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));

    await waitFor(() => expect(updateOutfit).toHaveBeenCalledWith(
      { id: 'outfit-1', data: { name: 'Renamed' } },
      expect.anything(),
    ));
    const payload = updateOutfit.mock.calls[0][0] as { data: Record<string, unknown> };
    expect(Object.keys(payload.data)).toEqual(['name']);
    vi.mocked(usePatchOutfitsId).mockReturnValue({ mutate: updateOutfit, isPending: true } as never);
    rerender(<OutfitModal {...defaultProps} outfit={outfit} />);
    expect(screen.getByRole('button', { name: 'Delete Outfit' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Saving...' })).toBeDisabled();
    // The official default Close stays present; the controlled open guard keeps
    // the pending dialog open when it is pressed.
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.getByRole('dialog', { name: 'Edit Outfit' })).toBeInTheDocument();
    expect(defaultProps.onClose).not.toHaveBeenCalled();
    checkPendingDialog(screen.getByRole('dialog'));
    expect(defaultProps.onClose).not.toHaveBeenCalled();
  });

  it('shows the frozen-membership sentence when the save is refused with 400', async () => {
    updateOutfit.mockImplementation((_body: unknown, options: { onError?: (e: unknown) => void }) => {
      options.onError?.({
        response: {
          status: 400,
          data: {
            error: 'VALIDATION_ERROR',
            message: 'Request validation failed',
            details: [{ path: '', message: "Unrecognized key(s) in object: 'wearable_item_ids'" }],
          },
        },
      });
    });
    render(<OutfitModal {...defaultProps} outfit={makeOutfit()} />);

    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/items cannot be changed/));
  });

  it('shows a not-found sentence when the outfit is gone', async () => {
    updateOutfit.mockImplementation((_body: unknown, options: { onError?: (e: unknown) => void }) => {
      options.onError?.({ response: { status: 404 } });
    });
    render(<OutfitModal {...defaultProps} outfit={makeOutfit()} />);

    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/no longer exists/));
  });
});

/**
 * Issue 334 — deleting an outfit removes the outfit; its looks stay in history.
 * Issue 332 — a running try-on refuses the delete, so the control is disabled and
 * there is no way to force it.
 */
describe('delete confirmation', () => {
  it('states the record count and that the looks stay', () => {
    render(<OutfitModal {...defaultProps} outfit={makeOutfit({ generationCount: 3 })} />);

    fireEvent.click(screen.getByRole('button', { name: 'Delete Outfit' }));

    const sentence = screen.getByText(/Delete this outfit\?/).textContent ?? '';
    expect(sentence).toContain('3 try-on records');
    expect(sentence).toContain('stay in your history');
    expect(sentence).not.toContain('deletes its');
  });

  it('uses the singular for one record', () => {
    render(<OutfitModal {...defaultProps} outfit={makeOutfit({ generationCount: 1 })} />);
    fireEvent.click(screen.getByRole('button', { name: 'Delete Outfit' }));
    expect(screen.getByText(/Delete this outfit\?/).textContent).toContain('1 try-on record');
  });

  it('states no number for a true zero', () => {
    render(<OutfitModal {...defaultProps} outfit={makeOutfit({ generationCount: 0 })} />);
    fireEvent.click(screen.getByRole('button', { name: 'Delete Outfit' }));
    const sentence = screen.getByText(/Delete this outfit\?/).textContent ?? '';
    expect(sentence).not.toMatch(/\d/);
    expect(sentence).toContain('stay in your history');
  });

  it('disables confirmation while a try-on is running, naming the outfit and its status', () => {
    render(
      <OutfitModal
        {...defaultProps}
        outfit={makeOutfit({
          latestGeneration: { id: 'gen-1', status: 'Pending', errorCode: null, createdAt: '2026-06-02T00:00:00.000Z' },
        })}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Delete Outfit' }));

    expect(screen.getByRole('button', { name: 'Confirm' })).toBeDisabled();
    // Issue 350 — the sentence names which outfit holds the delete and which
    // attempt to wait for, from the outfit's own latest generation.
    expect(screen.getByText(
      '"Weekend Casual" has a try-on still running (Pending). Wait for it to finish, then delete the outfit.',
    )).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /anyway/i })).toBeNull();
  });

  it('names details.blocking[0]\'s outfit and status in the sentence a 409 leaves behind', async () => {
    deleteOutfit.mockImplementation((_body: unknown, options: { onError?: (e: unknown) => void }) => {
      options.onError?.({
        response: {
          status: 409,
          data: {
            error: 'GENERATION_IN_PROGRESS',
            message: 'still running',
            details: {
              generation_id: 'gen-1',
              status: 'Processing',
              blocking: [
                { outfitId: 'outfit-1', outfitName: 'Weekend Casual', generationId: 'gen-1', status: 'Processing' },
              ],
            },
          },
        },
      });
    });
    const onNotice = vi.fn();
    render(<OutfitModal {...defaultProps} onNotice={onNotice} outfit={makeOutfit({ generationCount: 0 })} />);

    fireEvent.click(screen.getByRole('button', { name: 'Delete Outfit' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(
      'Nothing was deleted: "Weekend Casual" has a try-on still running (Processing). Wait for it to finish, then delete the outfit.',
    ));
    // The dialog stays open, nothing is reported as deleted, and there is no override.
    expect(screen.getByRole('button', { name: 'Confirm' })).toBeInTheDocument();
    expect(onNotice).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: /anyway/i })).toBeNull();
  });

  it('confirms a delete and reports it to the page', async () => {
    deleteOutfit.mockImplementation((_body: unknown, options: { onSuccess?: () => void }) => {
      options.onSuccess?.();
    });
    const onNotice = vi.fn();
    render(<OutfitModal {...defaultProps} onNotice={onNotice} outfit={makeOutfit({ generationCount: 0 })} />);

    fireEvent.click(screen.getByRole('button', { name: 'Delete Outfit' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));

    await waitFor(() => expect(onNotice).toHaveBeenCalledWith({ deletedOutfit: true }));
    expect(deleteOutfit).toHaveBeenCalledWith({ id: 'outfit-1' }, expect.anything());
  });

  it('treats a 404 as already removed', async () => {
    deleteOutfit.mockImplementation((_body: unknown, options: { onError?: (e: unknown) => void }) => {
      options.onError?.({ response: { status: 404 } });
    });
    const onNotice = vi.fn();
    render(<OutfitModal {...defaultProps} onNotice={onNotice} outfit={makeOutfit({ generationCount: 0 })} />);

    fireEvent.click(screen.getByRole('button', { name: 'Delete Outfit' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));

    await waitFor(() => expect(onNotice).toHaveBeenCalledWith({ deletedOutfit: true }));
  });

  it('keeps the dialog open with a sentence when the delete is refused for another reason', async () => {
    deleteOutfit.mockImplementation((_body: unknown, options: { onError?: (e: unknown) => void }) => {
      options.onError?.({ response: { status: 500 } });
    });
    render(<OutfitModal {...defaultProps} outfit={makeOutfit({ generationCount: 0 })} />);

    fireEvent.click(screen.getByRole('button', { name: 'Delete Outfit' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/status 500/));
  });

  it('sends nothing while the confirmation is still open', () => {
    render(<OutfitModal {...defaultProps} outfit={makeOutfit()} />);

    fireEvent.click(screen.getByRole('button', { name: 'Delete Outfit' }));

    expect(deleteOutfit).not.toHaveBeenCalled();
  });
});

/**
 * Issue 366 - the look's cached image is keyed by the generation that produced
 * it, and the deleted outfit is the last thing that names the key.
 */
describe('the deleted look leaves the image cache', () => {
  const lookOutfit = () => makeOutfit({
    look: {
      generationId: 'gen-1',
      url: 'https://s3.example/look.png?X-Amz-Signature=a',
      urls: { original: 'https://s3.example/look.png?X-Amz-Signature=a' },
      createdAt: '2026-06-01T00:00:00.000Z',
    },
  });

  it('removes the look entry and keeps the surviving generation', async () => {
    await seedCachedImage('outfit-look-gen-1');
    await seedCachedImage('outfit-look-gen-1-thumb');
    await seedCachedImage('vto-hist-image-9');
    deleteOutfit.mockImplementation((_body: unknown, options: { onSuccess?: () => void }) => {
      options.onSuccess?.();
    });

    render(<OutfitModal {...defaultProps} outfit={lookOutfit()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Delete Outfit' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));

    await waitFor(async () => expect(await cacheStore.read('outfit-look-gen-1')).toBeNull());
    expect(await cacheStore.read('outfit-look-gen-1-thumb')).toBeNull();
    expect(await cacheStore.read('vto-hist-image-9')).not.toBeNull();
  });

  it('fences the look entry when the delete gets no response, so it cannot be revived', async () => {
    await seedCachedImage('outfit-look-gen-1');
    deleteOutfit.mockImplementation((_body: unknown, options: { onError?: (error: unknown) => void }) => {
      options.onError?.(new Error('timeout of 10000ms exceeded'));
    });

    render(<OutfitModal {...defaultProps} outfit={lookOutfit()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Delete Outfit' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));

    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/Delete failed/));
    // The bytes are gone and a later resolve cannot store them again.
    await waitFor(async () => expect(await cacheStore.read('outfit-look-gen-1')).toBeNull());
    await resolveImage('https://s3.example/look.png?X-Amz-Signature=b', 'outfit-look-gen-1');
    expect(await cacheStore.read('outfit-look-gen-1')).toBeNull();
  });
});

const COMPLETE_LOOK_URL = 'https://s3.example/look.png?X-Amz-Signature=complete';
const COMPLETE_THUMB_URL = 'https://s3.example/look-thumb.webp?X-Amz-Signature=complete-thumb';
const MEMBER_IMAGE_URL = 'https://s3.example/member-shirt.png?X-Amz-Signature=member';

function completeLookOutfit(overrides: Record<string, unknown> = {}) {
  return makeOutfit({
    latestGeneration: {
      id: 'gen-2',
      status: 'Complete',
      errorCode: null,
      createdAt: '2026-06-02T00:00:00.000Z',
    },
    look: {
      generationId: 'gen-2',
      url: COMPLETE_LOOK_URL,
      urls: { original: COMPLETE_LOOK_URL, thumb: COMPLETE_THUMB_URL },
      createdAt: '2026-06-02T00:00:00.000Z',
    },
    ...overrides,
  });
}

function failedOutfit(overrides: Record<string, unknown> = {}) {
  return makeOutfit({
    latestGeneration: {
      id: 'gen-3',
      status: 'Failed',
      errorCode: 'base_photo_unavailable',
      createdAt: '2026-06-03T00:00:00.000Z',
    },
    look: null,
    ...overrides,
  });
}

function olderSignedLook() {
  return {
    generationId: 'gen-1',
    url: 'https://s3.example/old-look.png?X-Amz-Signature=old',
    urls: {
      original: 'https://s3.example/old-look.png?X-Amz-Signature=old',
      thumb: 'https://s3.example/old-look-thumb.webp?X-Amz-Signature=old-thumb',
    },
    createdAt: '2026-06-01T00:00:00.000Z',
  };
}

describe('Edit Outfit Look section action matrix', () => {
  it.each([
    ['never generated', {}, 'Generate look'],
    ['completed signed', {}, 'New look'],
    ['completed unsigned', {}, 'New look'],
    ['failed with an older signed look', {}, 'Retry'],
    ['failed without an older look', {}, 'Retry'],
  ])('offers the approved label for %s', (_label, _ignored, expected) => {
    const outfit = expected === 'Generate look'
      ? makeOutfit()
      : expected === 'New look'
        ? (_label === 'completed unsigned'
            ? makeOutfit({
              latestGeneration: { id: 'gen-2', status: 'Complete', errorCode: null, createdAt: '2026-06-02T00:00:00.000Z' },
              look: { generationId: 'gen-2', url: null, urls: null, createdAt: '2026-06-02T00:00:00.000Z' },
            })
            : completeLookOutfit())
        : (_label.includes('older signed')
            ? failedOutfit({ look: olderSignedLook() })
            : failedOutfit());
    render(<OutfitModal {...defaultProps} outfit={outfit} />);
    expect(screen.getByTestId('outfit-look-action')).toHaveTextContent(expected);
  });

  it('omits the action element entirely for active, unknown, malformed, inconsistent and locally marked states', () => {
    const cases: Array<{ outfit: unknown; lookState?: 'idle' | 'submitting' | 'accepted' | 'unresolved' }> = [
      { outfit: makeOutfit({ latestGeneration: { id: 'gen-2', status: 'Pending', errorCode: null, createdAt: 'x' }, look: null }) },
      { outfit: makeOutfit({ latestGeneration: { id: 'gen-2', status: 'Processing', errorCode: null, createdAt: 'x' }, look: olderSignedLook() }) },
      { outfit: makeOutfit({ latestGeneration: { id: 'gen-2', status: 'Mystery', errorCode: null, createdAt: 'x' }, look: null }) },
      { outfit: makeOutfit({ latestGeneration: undefined, look: null }) },
      { outfit: makeOutfit({ latestGeneration: { id: 'gen-2', status: 'Complete', errorCode: null, createdAt: 'x' }, look: null }) },
      { outfit: makeOutfit({ latestGeneration: { id: 'gen-2', status: 'Complete', errorCode: null, createdAt: 'x' }, look: olderSignedLook() }) },
      { outfit: completeLookOutfit(), lookState: 'submitting' },
      { outfit: completeLookOutfit(), lookState: 'accepted' },
      { outfit: completeLookOutfit(), lookState: 'unresolved' },
    ];
    for (const entry of cases) {
      cleanup();
      render(<OutfitModal {...defaultProps} outfit={entry.outfit as never} lookState={entry.lookState ?? 'idle'} />);
      expect(screen.queryByTestId('outfit-look-action'), JSON.stringify(entry.outfit)).toBeNull();
      expect(screen.queryByRole('button', { name: /^(New look|Generate look|Retry)$/ })).toBeNull();
      // The rest of the editor still works.
      expect(screen.getByRole('button', { name: 'Save Changes' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Delete Outfit' })).toBeInTheDocument();
    }
  });

  it('places the Look section after the name field and before the member list, outside the footer', () => {
    render(<OutfitModal {...defaultProps} outfit={completeLookOutfit()} />);
    const input = screen.getByPlaceholderText('e.g. Weekend Casual');
    const section = screen.getByTestId('outfit-look-section');
    const members = screen.getByRole('list', { name: /Items in this outfit/ });
    expect(input.compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(section.compareDocumentPosition(members) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(section.contains(screen.getByTestId('outfit-look-action'))).toBe(true);
    const footer = document.querySelector('[data-slot="dialog-footer"]');
    expect(footer).not.toBeNull();
    expect(footer!.contains(section)).toBe(false);
  });
});

describe('Edit Outfit Look preview media', () => {
  it('paints the signed thumb under its generation-scoped cache key for the latest completed look', () => {
    render(<OutfitModal {...defaultProps} outfit={completeLookOutfit()} />);
    const image = screen.getByTestId('outfit-look-thumbnail');
    expect(image).toHaveAttribute('src', COMPLETE_THUMB_URL);
    expect(image).toHaveAttribute('data-cache-key', 'outfit-look-gen-2-thumb');
    expect(image).toHaveAttribute('alt', 'Look for Weekend Casual');
    expect(screen.queryByTestId('outfit-cover-placeholder')).toBeNull();
    expect(screen.queryByTestId('outfit-look-caption')).toBeNull();
    expect(screen.getByTestId('outfit-look-action')).toHaveTextContent('New look');
  });

  it('falls back to the retained signed url, and can display a signed thumb while url is null', () => {
    const outfit = makeOutfit({
      latestGeneration: { id: 'gen-2', status: 'Complete', errorCode: null, createdAt: 'x' },
      look: { generationId: 'gen-2', url: COMPLETE_LOOK_URL, createdAt: 'x' },
    });
    const { rerender } = render(<OutfitModal {...defaultProps} outfit={outfit} />);
    expect(screen.getByTestId('outfit-look-thumbnail')).toHaveAttribute('src', COMPLETE_LOOK_URL);
    expect(screen.getByTestId('outfit-look-thumbnail')).toHaveAttribute('data-cache-key', 'outfit-look-gen-2');

    rerender(<OutfitModal {...defaultProps} outfit={makeOutfit({
      latestGeneration: { id: 'gen-2', status: 'Complete', errorCode: null, createdAt: 'x' },
      look: { generationId: 'gen-2', url: null, urls: { original: null, thumb: COMPLETE_THUMB_URL }, createdAt: 'x' },
    })} />);
    expect(screen.getByTestId('outfit-look-thumbnail')).toHaveAttribute('src', COMPLETE_THUMB_URL);
    expect(screen.getByTestId('outfit-look-thumbnail')).toHaveAttribute('data-cache-key', 'outfit-look-gen-2-thumb');
  });

  it('shows Image unavailable and New look for an unsigned completed look, never a member garment', () => {
    const outfit = makeOutfit({
      latestGeneration: { id: 'gen-2', status: 'Complete', errorCode: null, createdAt: 'x' },
      look: { generationId: 'gen-2', url: null, urls: null, createdAt: 'x' },
      wearableItems: [
        { id: 'item-1', name: 'T-Shirt', category: 'Top', images: [{ imageId: 'image-shirt', url: MEMBER_IMAGE_URL, view: null, isPrimary: true }], archivedAt: null },
      ],
    });
    render(<OutfitModal {...defaultProps} outfit={outfit} />);
    expect(screen.getByTestId('outfit-look-preview')).toContainElement(screen.getByTestId('outfit-cover-placeholder'));
    expect(screen.getByTestId('outfit-look-caption')).toHaveTextContent('Image unavailable');
    expect(screen.getByTestId('outfit-look-action')).toHaveTextContent('New look');
    expect(screen.getByRole('dialog').querySelectorAll('img')).toHaveLength(0);
    expect(screen.getByRole('dialog').innerHTML).not.toContain(MEMBER_IMAGE_URL);
    expect(screen.queryByTestId('outfit-look-thumbnail')).toBeNull();
  });

  it('shows the older signed thumbnail labelled as the last completed look beside Failed and Retry', () => {
    render(<OutfitModal {...defaultProps} outfit={failedOutfit({ look: olderSignedLook() })} />);
    const image = screen.getByTestId('outfit-look-thumbnail');
    expect(image).toHaveAttribute('src', 'https://s3.example/old-look-thumb.webp?X-Amz-Signature=old-thumb');
    expect(image).toHaveAttribute('data-cache-key', 'outfit-look-gen-1-thumb');
    expect(image).toHaveAttribute('alt', 'Last completed look for Weekend Casual');
    expect(screen.getByTestId('outfit-look-caption')).toHaveTextContent('Last completed look');
    expect(screen.getByTestId('outfit-look-section')).toContainElement(screen.getByTestId('outfit-look-badge-failed'));
    expect(screen.getByTestId('outfit-look-action')).toHaveTextContent('Retry');
  });

  it('shows the placeholder with a truthful failed context for Failed without an older look', () => {
    render(<OutfitModal {...defaultProps} outfit={failedOutfit()} />);
    expect(screen.getByTestId('outfit-look-preview')).toContainElement(screen.getByTestId('outfit-cover-placeholder'));
    expect(screen.getByTestId('outfit-look-caption')).toHaveTextContent('Last try-on failed');
    expect(screen.getByTestId('outfit-look-badge-failed')).toBeInTheDocument();
    expect(screen.getByTestId('outfit-look-action')).toHaveTextContent('Retry');
    expect(screen.queryByText('No look yet')).toBeNull();
  });

  it('shows the placeholder with Image unavailable for a Failed attempt with an unsigned look record', () => {
    render(<OutfitModal {...defaultProps} outfit={failedOutfit({
      look: { generationId: 'gen-1', url: null, urls: null, createdAt: 'x' },
    })} />);
    expect(screen.getByTestId('outfit-cover-placeholder')).toBeInTheDocument();
    expect(screen.getByTestId('outfit-look-caption')).toHaveTextContent('Image unavailable');
    expect(screen.getByTestId('outfit-look-badge-failed')).toBeInTheDocument();
    expect(screen.getByTestId('outfit-look-action')).toHaveTextContent('Retry');
  });

  it('shows Pending/Processing with an older signed look as last completed and offers no action', () => {
    for (const status of ['Pending', 'Processing']) {
      cleanup();
      render(<OutfitModal {...defaultProps} outfit={makeOutfit({
        latestGeneration: { id: 'gen-2', status, errorCode: null, createdAt: 'x' },
        look: olderSignedLook(),
      })} />);
      expect(screen.getByTestId('outfit-look-thumbnail')).toHaveAttribute('alt', 'Last completed look for Weekend Casual');
      expect(screen.getByTestId('outfit-look-caption')).toHaveTextContent('Last completed look');
      expect(screen.getByTestId(`outfit-look-badge-${status.toLowerCase()}`)).toBeInTheDocument();
      expect(screen.getByTestId('outfit-look-status')).toHaveTextContent('Generating…');
      expect(screen.queryByTestId('outfit-look-action')).toBeNull();
    }
  });

  it('shows a caption-free placeholder for active states with no image, never No look yet or failed', () => {
    for (const status of ['Pending', 'Processing']) {
      cleanup();
      render(<OutfitModal {...defaultProps} outfit={makeOutfit({
        latestGeneration: { id: 'gen-2', status, errorCode: null, createdAt: 'x' },
        look: null,
      })} />);
      expect(screen.getByTestId('outfit-cover-placeholder')).toBeInTheDocument();
      expect(screen.getByTestId('outfit-cover-placeholder')).not.toHaveTextContent('No look yet');
      expect(screen.queryByTestId('outfit-look-caption')).toBeNull();
      expect(screen.queryByText('No look yet')).toBeNull();
      expect(screen.queryByText('Last try-on failed')).toBeNull();
      expect(screen.queryByTestId('outfit-look-action')).toBeNull();
    }
  });

  it('shows a neutral placeholder and no action for unknown, malformed and inconsistent evidence', () => {
    const cases = [
      makeOutfit({ latestGeneration: { id: 'gen-2', status: 'Mystery', errorCode: null, createdAt: 'x' }, look: null }),
      makeOutfit({ latestGeneration: { id: 'gen-2', status: 'Complete', errorCode: null, createdAt: 'x' }, look: null }),
      makeOutfit({ latestGeneration: undefined, look: null }),
    ];
    for (const outfit of cases) {
      cleanup();
      render(<OutfitModal {...defaultProps} outfit={outfit} />);
      expect(screen.getByTestId('outfit-cover-placeholder')).toBeInTheDocument();
      expect(screen.getByTestId('outfit-look-caption')).toHaveTextContent('Look status unavailable');
      expect(screen.queryByText('No look yet')).toBeNull();
      expect(screen.queryByTestId('outfit-look-action')).toBeNull();
    }
  });

  it('shows the older thumbnail for a locally accepted/unresolved attempt and the failed-refresh sentence', () => {
    const outfit = completeLookOutfit();
    const { rerender } = render(
      <OutfitModal {...defaultProps} outfit={outfit} lookState="accepted" />,
    );
    expect(screen.getByTestId('outfit-look-thumbnail')).toHaveAttribute('alt', 'Last completed look for Weekend Casual');
    expect(screen.getByTestId('outfit-look-caption')).toHaveTextContent('Last completed look');
    expect(screen.getByTestId('outfit-look-status')).toHaveTextContent('Look started — checking status…');
    expect(screen.queryByTestId('outfit-look-action')).toBeNull();

    rerender(<OutfitModal {...defaultProps} outfit={outfit} lookState="accepted" lookStatusUnavailable />);
    expect(screen.getByTestId('outfit-look-status')).toHaveTextContent('Look started; status unavailable');
    expect(screen.queryByTestId('outfit-look-action')).toBeNull();

    rerender(<OutfitModal {...defaultProps} outfit={makeOutfit()} lookState="accepted" lookStatusUnavailable />);
    expect(screen.getByTestId('outfit-cover-placeholder')).toBeInTheDocument();
    expect(screen.queryByText('No look yet')).toBeNull();
    expect(screen.getByTestId('outfit-look-status')).toHaveTextContent('Look started; status unavailable');
  });

  it('offers same-key recovery from the Look section only while a request is unresolved', () => {
    const onRecoverLook = vi.fn();
    render(
      <OutfitModal {...defaultProps} onRecoverLook={onRecoverLook} outfit={makeOutfit()} lookState="unresolved" />,
    );
    expect(screen.getByTestId('outfit-look-status')).toHaveTextContent('Look request not confirmed');
    expect(screen.queryByTestId('outfit-look-action')).toBeNull();
    fireEvent.click(screen.getByTestId('outfit-look-recovery'));
    expect(onRecoverLook).toHaveBeenCalledWith('outfit-1');
  });

  it('replaces a failed real image with the placeholder while keeping the action, and resets on src or generation change', () => {
    const { rerender } = render(<OutfitModal {...defaultProps} outfit={completeLookOutfit()} />);
    fireEvent.error(screen.getByTestId('outfit-look-thumbnail'));
    expect(screen.getByTestId('outfit-cover-placeholder')).toBeInTheDocument();
    expect(screen.getByTestId('outfit-look-caption')).toHaveTextContent('Image unavailable');
    expect(screen.getByTestId('outfit-look-action')).toHaveTextContent('New look');
    expect(screen.queryByTestId('outfit-look-thumbnail')).toBeNull();

    // Same generation, refreshed signed source: the failure resets.
    const refreshedSrc = 'https://s3.example/look.png?X-Amz-Signature=refreshed';
    rerender(<OutfitModal {...defaultProps} outfit={completeLookOutfit({
      look: {
        generationId: 'gen-2',
        url: refreshedSrc,
        urls: { original: refreshedSrc, thumb: refreshedSrc },
        createdAt: 'x',
      },
    })} />);
    expect(screen.getByTestId('outfit-look-thumbnail')).toHaveAttribute('src', refreshedSrc);
    expect(screen.queryByTestId('outfit-cover-placeholder')).toBeNull();

    fireEvent.error(screen.getByTestId('outfit-look-thumbnail'));
    expect(screen.getByTestId('outfit-cover-placeholder')).toBeInTheDocument();

    // A new generation with a new signed thumbnail: the failure resets again.
    const nextThumb = 'https://s3.example/look-gen-3-thumb.webp?X-Amz-Signature=gen3';
    rerender(<OutfitModal {...defaultProps} outfit={completeLookOutfit({
      latestGeneration: { id: 'gen-3', status: 'Complete', errorCode: null, createdAt: 'x' },
      look: {
        generationId: 'gen-3',
        url: 'https://s3.example/look-gen-3.png?X-Amz-Signature=gen3',
        urls: { original: 'https://s3.example/look-gen-3.png?X-Amz-Signature=gen3', thumb: nextThumb },
        createdAt: 'x',
      },
    })} />);
    expect(screen.getByTestId('outfit-look-thumbnail')).toHaveAttribute('src', nextThumb);
    expect(screen.getByTestId('outfit-look-thumbnail')).toHaveAttribute('data-cache-key', 'outfit-look-gen-3-thumb');
    expect(screen.queryByTestId('outfit-cover-placeholder')).toBeNull();
  });

  it('follows live signed and unsigned completion transitions without leaving a stale prior image', () => {
    const { rerender } = render(<OutfitModal {...defaultProps} outfit={makeOutfit({
      latestGeneration: { id: 'gen-2', status: 'Processing', errorCode: null, createdAt: 'x' },
      look: null,
    })} />);
    expect(screen.getByTestId('outfit-cover-placeholder')).toBeInTheDocument();
    expect(screen.queryByTestId('outfit-look-action')).toBeNull();

    rerender(<OutfitModal {...defaultProps} outfit={completeLookOutfit()} />);
    expect(screen.getByTestId('outfit-look-thumbnail')).toHaveAttribute('src', COMPLETE_THUMB_URL);
    expect(screen.getByTestId('outfit-look-thumbnail')).toHaveAttribute('data-cache-key', 'outfit-look-gen-2-thumb');
    expect(screen.getByTestId('outfit-look-action')).toHaveTextContent('New look');

    rerender(<OutfitModal {...defaultProps} outfit={makeOutfit({
      latestGeneration: { id: 'gen-3', status: 'Complete', errorCode: null, createdAt: 'x' },
      look: { generationId: 'gen-3', url: null, urls: null, createdAt: 'x' },
    })} />);
    expect(screen.queryByTestId('outfit-look-thumbnail')).toBeNull();
    expect(screen.getByTestId('outfit-cover-placeholder')).toBeInTheDocument();
    expect(screen.getByTestId('outfit-look-caption')).toHaveTextContent('Image unavailable');
    expect(screen.getByTestId('outfit-look-action')).toHaveTextContent('New look');
  });
});

describe('Edit Outfit draft guard and transient unavailability', () => {
  it('disables the Look action with visible Save/Discard guidance when the trimmed draft differs', () => {
    render(<OutfitModal {...defaultProps} outfit={makeOutfit()} />);
    const input = screen.getByPlaceholderText('e.g. Weekend Casual');
    const action = screen.getByTestId('outfit-look-action');
    expect(action).toBeEnabled();

    fireEvent.change(input, { target: { value: 'Weekend Casual Edited' } });
    expect(action).toBeDisabled();
    expect(screen.getByTestId('outfit-look-draft-guidance')).toHaveTextContent('Save or discard your name change before generating a look.');

    // Outer whitespace is trimmed away; it is not a dirty draft.
    fireEvent.change(input, { target: { value: '  Weekend Casual  ' } });
    expect(action).toBeEnabled();
    expect(screen.queryByTestId('outfit-look-draft-guidance')).toBeNull();

    // Internal spacing is significant.
    fireEvent.change(input, { target: { value: 'Weekend  Casual' } });
    expect(action).toBeDisabled();

    fireEvent.change(input, { target: { value: 'Weekend Casual' } });
    expect(action).toBeEnabled();
    expect(defaultProps.onRequestLook).not.toHaveBeenCalled();
  });

  it('omits the action entirely rather than showing a disabled one when the state is ineligible with a dirty draft', () => {
    render(<OutfitModal {...defaultProps} outfit={makeOutfit({
      latestGeneration: { id: 'gen-2', status: 'Pending', errorCode: null, createdAt: 'x' },
      look: null,
    })} />);
    fireEvent.change(screen.getByPlaceholderText('e.g. Weekend Casual'), { target: { value: 'Draft' } });
    expect(screen.queryByTestId('outfit-look-action')).toBeNull();
    expect(screen.queryByTestId('outfit-look-draft-guidance')).toBeNull();
  });

  it('keeps the local draft when the live outfit row updates from a query read', () => {
    const { rerender } = render(<OutfitModal {...defaultProps} outfit={makeOutfit()} />);
    fireEvent.change(screen.getByPlaceholderText('e.g. Weekend Casual'), { target: { value: 'My local draft' } });
    rerender(<OutfitModal {...defaultProps} outfit={makeOutfit({ name: 'Weekend Casual Updated' })} />);
    expect(screen.getByPlaceholderText('e.g. Weekend Casual')).toHaveValue('My local draft');
  });

  it('keeps the local draft while the confirmation handoff closes and reopens the dialog', () => {
    const outfit = makeOutfit();
    const { rerender } = render(<OutfitModal {...defaultProps} outfit={outfit} />);
    fireEvent.change(screen.getByPlaceholderText('e.g. Weekend Casual'), { target: { value: 'Unsaved handoff draft' } });
    rerender(<OutfitModal {...defaultProps} isOpen={false} outfit={outfit} />);
    expect(screen.queryByRole('dialog')).toBeNull();
    rerender(<OutfitModal {...defaultProps} isOpen outfit={outfit} />);
    expect(screen.getByPlaceholderText('e.g. Weekend Casual')).toHaveValue('Unsaved handoff draft');
  });

  it('disables the action during a rename submission or an inline delete confirmation', () => {
    vi.mocked(usePatchOutfitsId).mockReturnValue({ mutate: updateOutfit, isPending: true } as never);
    const { rerender } = render(<OutfitModal {...defaultProps} outfit={makeOutfit()} />);
    expect(screen.getByTestId('outfit-look-action')).toBeDisabled();

    vi.mocked(usePatchOutfitsId).mockReturnValue({ mutate: updateOutfit, isPending: false } as never);
    rerender(<OutfitModal {...defaultProps} outfit={makeOutfit()} />);
    expect(screen.getByTestId('outfit-look-action')).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Delete Outfit' }));
    expect(screen.getByTestId('outfit-look-action')).toBeDisabled();
  });

  it('never sends a look request from the dialog; the page owns the confirmation hand-off', () => {
    render(<OutfitModal {...defaultProps} outfit={completeLookOutfit()} />);
    fireEvent.click(screen.getByTestId('outfit-look-action'));
    expect(defaultProps.onRequestLook).toHaveBeenCalledWith(expect.objectContaining({ id: 'outfit-1' }));
    expect(updateOutfit).not.toHaveBeenCalled();
    expect(deleteOutfit).not.toHaveBeenCalled();
  });
});

describe('Edit Outfit rename never opens the look confirmation', () => {
  it('refreshes and closes on a successful rename without offering a look', () => {
    updateOutfit.mockImplementation((_body: unknown, options: { onSuccess?: () => void }) => {
      options.onSuccess?.();
    });
    render(<OutfitModal {...defaultProps} outfit={makeOutfit()} />);
    fireEvent.change(screen.getByPlaceholderText('e.g. Weekend Casual'), { target: { value: 'Renamed Outfit' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));

    expect(updateOutfit).toHaveBeenCalledWith(
      { id: 'outfit-1', data: { name: 'Renamed Outfit' } },
      expect.anything(),
    );
    expect(defaultProps.onSuccess).toHaveBeenCalledTimes(1);
    expect(defaultProps.onClose).toHaveBeenCalledTimes(1);
    expect(defaultProps.onRequestLook).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog', { name: 'Generate a look?' })).toBeNull();
  });
});

describe('Edit Outfit focus restoration', () => {
  it('focuses the Look action when an idle confirmation reopens the editor', async () => {
    const outfit = makeOutfit();
    const { rerender } = render(<OutfitModal {...defaultProps} outfit={outfit} returnFocusToken={0} />);
    rerender(<OutfitModal {...defaultProps} isOpen={false} outfit={outfit} returnFocusToken={0} />);
    rerender(<OutfitModal {...defaultProps} isOpen outfit={outfit} returnFocusToken={1} />);
    await waitFor(() => expect(screen.getByTestId('outfit-look-action')).toHaveFocus());
  });

  it('falls back to the Look heading when the refreshed state no longer offers the action', async () => {
    const outfit = makeOutfit({
      latestGeneration: { id: 'gen-2', status: 'Pending', errorCode: null, createdAt: 'x' },
      look: null,
    });
    const { rerender } = render(<OutfitModal {...defaultProps} isOpen={false} outfit={outfit} returnFocusToken={0} />);
    rerender(<OutfitModal {...defaultProps} isOpen outfit={outfit} returnFocusToken={2} />);
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Look' })).toHaveFocus());
    expect(screen.queryByTestId('outfit-look-action')).toBeNull();
  });
});
