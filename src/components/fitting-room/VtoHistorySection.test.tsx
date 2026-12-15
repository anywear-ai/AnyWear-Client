// @vitest-environment jsdom
import { vi, describe, it, expect, beforeEach, afterEach } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { clickDialogOverlay } from '@/components/dialogTestSupport';

vi.mock('../../hooks/useVtoHistory', () => ({ default: vi.fn() }));

vi.mock('../CachedImage', () => ({
  default: ({ src, cacheKey, alt, className }: { src: string; cacheKey: string; alt: string; className?: string }) => (
    <img src={src} alt={alt} className={className} data-cache-key={cacheKey} />
  ),
}));

import VtoHistorySection from './VtoHistorySection';
import useVtoHistory from '../../hooks/useVtoHistory';
import type { GetVtoGenerations200GenerationsItem } from '../../api/model/getVtoGenerations200GenerationsItem';
import type { PostVtoGenerationsBody } from '../../api/model/postVtoGenerationsBody';

const setFilters = vi.fn();
const goToPage = vi.fn();
const rateGeneration = vi.fn();
const deleteGeneration = vi.fn();

let rows: GetVtoGenerations200GenerationsItem[] = [];

function item(id: string): GetVtoGenerations200GenerationsItem['items'][number] {
  return { id, name: null, category: 'top', images: [] };
}

function generation(
  overrides: Partial<GetVtoGenerations200GenerationsItem> = {},
): GetVtoGenerations200GenerationsItem {
  return {
    id: 'gen-1',
    createdAt: new Date(Date.now() - 5 * 60_000).toISOString(),
    status: 'Failed',
    imageId: 'image-1',
    url: 'https://images.example.com/result.jpg',
    urls: null,
    rating: null,
    promptUsed: null,
    advancedSettings: null,
    items: [item('item-1')],
    ...overrides,
  };
}

function mockHistory(overrides: Partial<ReturnType<typeof useVtoHistory>> = {}) {
  vi.mocked(useVtoHistory).mockReturnValue({
    generations: rows,
    total: 12,
    page: 1,
    nextPage: null,
    goToPage,
    isLoading: false,
    filters: { limit: 12 },
    setFilters,
    rateGeneration,
    deleteGeneration,
    deleteRetainedKeyCount: null,
    ratingFailures: {},
    ratingEchoResetTokens: {},
    ...overrides,
  });
}

interface SectionPropsOverrides {
  onReuseOutfit?: (ids: string[]) => void;
  onRetryGeneration?: (body: PostVtoGenerationsBody) => Promise<void>;
  basePhotoId?: string | null;
  credits?: number | null;
  isGenerating?: boolean;
}

function renderSection(overrides: SectionPropsOverrides = {}) {
  const props = {
    onReuseOutfit: vi.fn(),
    onRetryGeneration: vi.fn().mockResolvedValue(undefined),
    basePhotoId: 'photo-1',
    credits: 5,
    isGenerating: false,
    ...overrides,
  };
  const rendered = render(<VtoHistorySection {...props} />);
  return { ...rendered, props };
}

function retryBody(call: unknown): PostVtoGenerationsBody {
  return (call as [PostVtoGenerationsBody])[0];
}

describe('VtoHistorySection action reveal', () => {
  beforeEach(() => {
    cleanup();
    vi.clearAllMocks();
    rows = [generation()];
    mockHistory();
  });

  afterEach(() => {
    cleanup();
  });

  it('hides the actions at rest on the media wrapper and reveals them on hover or focus-within', () => {
    renderSection();
    const media = screen.getByTestId('vto-history-media');
    const overlay = screen.getByTestId('vto-history-actions');
    const card = media.parentElement;

    // The reveal scope is the media wrapper only: hovering the timestamp or a
    // rating star on the card body must not reveal the actions.
    expect(media).toHaveClass('group');
    expect(card).not.toHaveClass('group');

    expect(overlay).toHaveClass('absolute', 'inset-0', 'transition-opacity');
    expect(overlay).toHaveClass('opacity-0', 'pointer-events-none');
    expect(overlay).toHaveClass('group-hover:opacity-100', 'group-hover:pointer-events-auto');
    expect(overlay).toHaveClass('focus-within:opacity-100', 'focus-within:pointer-events-auto');
    expect(overlay).not.toHaveClass('opacity-100');
    expect(overlay).not.toHaveClass('pointer-events-auto');

    // Hiding is opacity only: the overlay and controls stay in the DOM, tab
    // order and accessibility tree.
    expect(overlay).not.toHaveAttribute('aria-hidden');
    expect(overlay.className).not.toMatch(/(^|\s)(hidden|invisible)(\s|$)/);
    for (const name of ['View Full', 'Reuse Outfit', 'Delete']) {
      const control = screen.getByRole('button', { name });
      expect(control).toHaveAttribute('data-slot', 'button');
      expect(control.tabIndex).toBe(0);
      expect(control).not.toHaveAttribute('aria-hidden');
      expect(control).not.toHaveAttribute('hidden');
      expect(control).not.toHaveAttribute('disabled');
      expect(control.className).not.toContain('hidden');
      expect(control.className).not.toContain('invisible');
      expect(control.className).not.toContain('opacity-0');
    }
  });

  it('paints the generation thumb with a cache key scoped to the history rendition', () => {
    rows = [generation({
      urls: {
        original: 'https://images.example.com/result.jpg',
        thumb: 'https://images.example.com/result-thumb.webp?X-Amz-Signature=thumb',
      },
    })];
    mockHistory();
    renderSection();

    const image = screen.getByTestId('vto-history-media').querySelector('img');
    expect(image).toHaveAttribute('src', 'https://images.example.com/result-thumb.webp?X-Amz-Signature=thumb');
    expect(image).toHaveAttribute('data-cache-key', 'vto-hist-image-1-thumb');
  });

  it('falls back to the retained url under the original history key when no thumb was signed', () => {
    rows = [generation({ urls: null })];
    mockHistory();
    renderSection();

    const image = screen.getByTestId('vto-history-media').querySelector('img');
    expect(image).toHaveAttribute('src', 'https://images.example.com/result.jpg');
    expect(image).toHaveAttribute('data-cache-key', 'vto-hist-image-1');
  });

  it('keeps the rating control and the failure sentence outside the media wrapper', () => {
    rows = [generation({ id: 'gen-1', status: 'Complete' })];
    mockHistory({
      ratingFailures: { 'gen-1': "Couldn't save your rating. Choose a star to try again." },
    });
    renderSection();

    const overlay = screen.getByTestId('vto-history-actions');
    const media = screen.getByTestId('vto-history-media');
    const radiogroup = screen.getByRole('radiogroup', { name: 'Rate this result' });
    const alert = screen.getByRole('alert');
    expect(overlay.parentElement).toBe(media);
    expect(overlay.contains(radiogroup)).toBe(false);
    expect(media.contains(radiogroup)).toBe(false);
    expect(media.querySelector('[role="radiogroup"]')).toBeNull();
    expect(media.contains(alert)).toBe(false);
    expect(media.querySelector('[role="alert"]')).toBeNull();
    expect(overlay.contains(alert)).toBe(false);
  });

  it('forces the overlay visible with pointer events while the delete confirmation is open', () => {
    renderSection();
    const overlay = screen.getByTestId('vto-history-actions');

    expect(overlay.className).toContain('absolute inset-0');
    expect(overlay).toHaveClass('opacity-0', 'pointer-events-none');

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(screen.getByText('Delete this try-on?')).toBeInTheDocument();
    expect(overlay).toHaveClass('opacity-100', 'pointer-events-auto', 'transition-opacity');
    expect(overlay).not.toHaveClass('opacity-0');
    expect(overlay).not.toHaveClass('pointer-events-none');

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByText('Delete this try-on?')).toBeNull();
    expect(overlay).toHaveClass('opacity-0', 'pointer-events-none');
    expect(screen.getByRole('button', { name: 'Delete' })).toHaveFocus();
  });

  it('lets a Complete card replace a saved rating and clears its echo from the reset-token map', () => {
    rows = [generation({ id: 'gen-1', status: 'Complete', rating: 4 })];
    mockHistory({ ratingEchoResetTokens: { 'gen-1': 3 } });
    const { props, rerender } = renderSection();

    expect(screen.getByRole('radiogroup', { name: 'Rate this result' })).toBeInTheDocument();
    expect(screen.getAllByRole('radio')).toHaveLength(5);
    expect(screen.getByRole('radio', { name: '4 stars' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByText('Your rating: 4/5')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('radio', { name: '2 stars' }));
    expect(rateGeneration).toHaveBeenCalledWith('gen-1', 2);
    expect(screen.getByText('2 of 5 selected')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: '2 stars' })).toHaveAttribute('aria-checked', 'true');

    // The hook bumps the per-generation reset token when the save settles; the
    // widget forwards it from the map and drops the unacknowledged echo.
    mockHistory({ ratingEchoResetTokens: { 'gen-1': 4 } });
    rerender(<VtoHistorySection {...props} />);

    expect(screen.queryByText('2 of 5 selected')).toBeNull();
    expect(screen.getByRole('radio', { name: '4 stars' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByText('Your rating: 4/5')).toBeInTheDocument();
  });

  it('keeps a Complete card with stored rating 0 editable with five empty stars', () => {
    rows = [generation({ id: 'gen-1', status: 'Complete', rating: 0 })];
    mockHistory();
    renderSection();

    expect(screen.getByText('Your rating: 0/5')).toBeInTheDocument();
    expect(screen.getByText('Your rating: 0 out of 5')).toBeInTheDocument();
    const radios = screen.getAllByRole('radio');
    expect(radios).toHaveLength(5);
    for (const radio of radios) expect(radio).toHaveAttribute('aria-checked', 'false');

    const stars = screen.getByRole('radiogroup').querySelectorAll('svg.lucide-star');
    expect(stars).toHaveLength(5);
    for (const icon of stars) {
      expect(icon).toHaveClass('text-muted-foreground');
      expect(icon).not.toHaveClass('fill-primary');
    }

    fireEvent.click(screen.getByRole('radio', { name: '3 stars' }));
    expect(rateGeneration).toHaveBeenCalledWith('gen-1', 3);
  });

  it.each(['Failed', 'Pending', 'Processing'])('keeps a %s card with a stored rating display-only', (status) => {
    rows = [generation({ id: 'gen-1', status, rating: 3 })];
    mockHistory();
    const { container } = renderSection();

    expect(screen.queryByRole('radiogroup')).toBeNull();
    expect(screen.queryAllByRole('radio')).toHaveLength(0);
    expect(screen.getByTestId('vto-history-media').querySelector('[role="radio"]')).toBeNull();
    expect(screen.getByText('Your rating: 3/5')).toBeInTheDocument();
    const stars = container.querySelectorAll('svg.lucide-star');
    expect(stars).toHaveLength(5);
    expect(Array.from(stars).filter((icon) => icon.classList.contains('fill-primary'))).toHaveLength(3);
  });

  it('keeps the actions in the tab order and the accessibility tree while hidden', () => {
    renderSection();

    for (const name of ['View Full', 'Reuse Outfit', 'Retry', 'Delete']) {
      const control = screen.getByRole('button', { name });
      expect(control).not.toHaveAttribute('aria-hidden');
      expect(control).not.toHaveAttribute('hidden');
      expect(control).not.toHaveAttribute('disabled');
      expect(control.className).not.toContain('invisible');
      expect(control.className).not.toContain('hidden');
    }
  });

  it('uses official buttons without visual overrides for the actions (D13)', () => {
    renderSection();

    for (const name of ['View Full', 'Reuse Outfit', 'Retry', 'Delete']) {
      const control = screen.getByRole('button', { name });
      expect(control).toHaveAttribute('data-slot', 'button');
      expect(control.className).not.toContain('focus-visible:ring-2');
    }
  });
});

describe('VtoHistorySection Retry gate', () => {
  beforeEach(() => {
    cleanup();
    vi.clearAllMocks();
    rows = [];
    mockHistory();
  });

  afterEach(() => {
    cleanup();
  });

  it('renders Retry only on the Failed row that has recorded items', () => {
    rows = [
      generation({ id: 'failed' }),
      generation({ id: 'zero-items', items: [] }),
      generation({ id: 'pending', status: 'Pending' }),
      generation({ id: 'processing', status: 'Processing' }),
      generation({ id: 'complete', status: 'Complete' }),
    ];
    mockHistory();
    renderSection();

    expect(screen.getAllByRole('button', { name: 'Retry' })).toHaveLength(1);
  });

  it('renders no Retry on a Failed row with zero recorded items', () => {
    rows = [generation({ items: [] })];
    mockHistory();
    renderSection();

    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Delete' })).toBeInTheDocument();
  });

  it('renders Retry on a Failed row with more than five recorded items', () => {
    rows = [generation({ items: ['a', 'b', 'c', 'd', 'e', 'f'].map(item) })];
    mockHistory();
    renderSection();

    expect(screen.getByText('6 wearable items')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });
});

describe('VtoHistorySection retry request', () => {
  beforeEach(() => {
    cleanup();
    vi.clearAllMocks();
    rows = [];
    mockHistory();
  });

  afterEach(() => {
    cleanup();
  });

  it('builds the exact field-level body from the row and the page base photo', async () => {
    rows = [generation({
      items: [item('item-b'), item('item-a')],
      promptUsed: 'a tailored prompt',
      advancedSettings: { size: '1024x1024', seed: 42, style: 'noir' },
    })];
    mockHistory();
    const onRetryGeneration = vi.fn().mockResolvedValue(undefined);
    renderSection({ onRetryGeneration, basePhotoId: 'photo-7' });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    });

    expect(onRetryGeneration).toHaveBeenCalledTimes(1);
    const body = retryBody(onRetryGeneration.mock.calls[0]);
    expect(body).toEqual({
      base_photo_id: 'photo-7',
      wearable_item_ids: ['item-b', 'item-a'],
      prompt: 'a tailored prompt',
      advanced_settings: { size: '1024x1024', seed: 42 },
    });
    expect(body).not.toHaveProperty('outfit_id');
    expect(body).not.toHaveProperty('outfit_name');
  });

  it.each<[string, Partial<GetVtoGenerations200GenerationsItem>]>([
    ['a null prompt', { promptUsed: null }],
    ['an empty prompt', { promptUsed: '' }],
    ['settings that are not an object', { advancedSettings: 7 }],
    ['array settings', { advancedSettings: ['size'] }],
    ['settings with neither supported key', { advancedSettings: { style: 'noir' } }],
  ])('omits %s from the body', async (_label, overrides) => {
    rows = [generation(overrides)];
    mockHistory();
    const onRetryGeneration = vi.fn().mockResolvedValue(undefined);
    renderSection({ onRetryGeneration, basePhotoId: 'photo-1' });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    });

    expect(retryBody(onRetryGeneration.mock.calls[0])).toEqual({
      base_photo_id: 'photo-1',
      wearable_item_ids: ['item-1'],
    });
  });
});

describe('VtoHistorySection blocked Retry', () => {
  beforeEach(() => {
    cleanup();
    vi.clearAllMocks();
    rows = [generation({ id: 'gen-a' }), generation({ id: 'gen-b' })];
    mockHistory();
  });

  afterEach(() => {
    cleanup();
  });

  it.each<[string, SectionPropsOverrides, string]>([
    [
      'a generation is starting or polling',
      { isGenerating: true },
      'A generation is already running — wait for it to finish.',
    ],
    [
      'no base photo is selected',
      { basePhotoId: null },
      'Select a base photo in Step 3 to retry.',
    ],
    [
      'the daily credits are spent',
      { credits: 0 },
      'Out of daily credits. Credits reset at midnight.',
    ],
    [
      'the credit balance is unknown',
      { credits: null },
      'Your credit balance is unavailable.',
    ],
  ])('marks every Retry aria-disabled with the reason while %s', async (_label, blocked, reason) => {
    const onRetryGeneration = vi.fn().mockResolvedValue(undefined);
    renderSection({ onRetryGeneration, ...blocked });

    const reasonLine = screen.getByRole('status');
    expect(reasonLine).toHaveTextContent(reason);

    const retries = screen.getAllByRole('button', { name: 'Retry' });
    expect(retries).toHaveLength(2);
    for (const retry of retries) {
      expect(retry).toHaveAttribute('aria-disabled', 'true');
      expect(retry).toHaveAttribute('aria-describedby', reasonLine.id);
      expect(retry).toHaveAttribute('data-slot', 'button');
      // Focusable, so a keyboard user reaches the reason.
      retry.focus();
      expect(document.activeElement).toBe(retry);
      fireEvent.click(retry);
    }
    await act(async () => {});

    expect(document.getElementById(reasonLine.id)).toBe(reasonLine);
    expect(onRetryGeneration).not.toHaveBeenCalled();
  });

  it('reports the first blocker in precedence order', () => {
    renderSection({ isGenerating: true, basePhotoId: null, credits: 0 });
    expect(screen.getByRole('status')).toHaveTextContent(
      'A generation is already running — wait for it to finish.',
    );
  });
});

describe('VtoHistorySection retry outcomes', () => {
  beforeEach(() => {
    cleanup();
    vi.clearAllMocks();
    rows = [generation()];
    mockHistory();
  });

  afterEach(() => {
    cleanup();
  });

  it('clears the status filter and returns to page 1 on success, without a success live region', async () => {
    // A real, non-empty status filter: an implementation that kept it would
    // call setFilters with `status: 'Failed'` here, which this assertion sees.
    mockHistory({ filters: { limit: 12, status: 'Failed' } });
    const onRetryGeneration = vi.fn().mockResolvedValue(undefined);
    renderSection({ onRetryGeneration });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    });

    expect(setFilters).toHaveBeenCalledTimes(1);
    expect(setFilters).toHaveBeenCalledWith({ limit: 12, status: undefined });
    expect(setFilters.mock.calls[0][0].status).toBeUndefined();
    expect(goToPage).toHaveBeenCalledWith(1);
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each<[string, unknown, string]>([
    [
      'the Service message',
      { response: { status: 400, data: { message: 'No valid wearable items found' } } },
      'No valid wearable items found',
    ],
    ['the fallback', {}, 'Failed to retry this generation'],
  ])('shows %s in an alert and leaves the view alone when the retry is rejected', async (_label, rejection, message) => {
    const onRetryGeneration = vi.fn().mockRejectedValue(rejection);
    renderSection({ onRetryGeneration });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    });

    expect(screen.getByRole('alert')).toHaveTextContent(message);
    expect(setFilters).not.toHaveBeenCalled();
    expect(goToPage).not.toHaveBeenCalled();
    // The Failed row stays and Retry becomes available again.
    expect(screen.getByRole('button', { name: 'Retry' })).not.toHaveAttribute('aria-disabled');
  });

  it('shows Retrying… and sends nothing more while the request is pending', async () => {
    let resolveRetry!: () => void;
    const onRetryGeneration = vi.fn().mockReturnValue(
      new Promise<void>((resolve) => { resolveRetry = resolve; }),
    );
    renderSection({ onRetryGeneration });

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    const pending = screen.getByRole('button', { name: 'Retrying…' });
    expect(pending).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(pending);
    expect(onRetryGeneration).toHaveBeenCalledTimes(1);

    await act(async () => {
      resolveRetry();
    });
    expect(screen.getByRole('button', { name: 'Retry' })).not.toHaveAttribute('aria-disabled');
  });
});

describe('VtoHistorySection full-image viewer', () => {
  beforeEach(() => {
    cleanup();
    vi.clearAllMocks();
    rows = [generation()];
    mockHistory();
  });

  afterEach(() => {
    cleanup();
  });

  function openViewer() {
    const viewFull = screen.getByRole('button', { name: 'View Full' });
    // Move focus first so the dialog can capture and restore its opener.
    viewFull.focus();
    fireEvent.click(viewFull);
    return viewFull;
  }

  it('opens a labelled modal dialog with focus on the close control', async () => {
    renderSection();
    openViewer();

    expect(screen.getByRole('dialog', { name: 'Try-on full view' })).toBeInTheDocument();
    expect(screen.getByAltText('Full view')).toBeInTheDocument();
    const close = screen.getByRole('button', { name: 'Close' });
    await waitFor(() => expect(close).toHaveFocus());
  });

  it('traps Tab inside the dialog at both focus boundaries', async () => {
    renderSection();
    openViewer();
    const dialog = screen.getByRole('dialog', { name: 'Try-on full view' });
    const close = screen.getByRole('button', { name: 'Close' });
    await waitFor(() => expect(close).toHaveFocus());

    // jsdom does not navigate on Tab. Simulate the browser reaching each
    // focus guard; the primitive must redirect back to the sole tab stop.
    for (const guard of [dialog.nextElementSibling, dialog.previousElementSibling]) {
      expect(guard).toHaveAttribute('tabindex', '0');
      act(() => (guard as HTMLElement).focus());
      await waitFor(() => expect(close).toHaveFocus());
    }
  });

  it('does not close when the image is clicked', () => {
    renderSection();
    openViewer();

    fireEvent.click(screen.getByAltText('Full view'));
    expect(screen.getByRole('dialog', { name: 'Try-on full view' })).toBeInTheDocument();
  });

  it('closes on the backdrop and restores focus to View Full', async () => {
    renderSection();
    const viewFull = openViewer();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Close' })).toHaveFocus());

    clickDialogOverlay();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(viewFull).toHaveFocus());
  });

  it('closes on the close control and restores focus to View Full', async () => {
    renderSection();
    const viewFull = openViewer();
    const close = screen.getByRole('button', { name: 'Close' });
    await waitFor(() => expect(close).toHaveFocus());

    fireEvent.click(close);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(viewFull).toHaveFocus());
  });

  it('closes on Escape and restores focus to View Full', async () => {
    renderSection();
    const viewFull = openViewer();
    const close = screen.getByRole('button', { name: 'Close' });
    await waitFor(() => expect(close).toHaveFocus());

    fireEvent.keyDown(close, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(viewFull).toHaveFocus());
  });
});

describe('VtoHistorySection delete confirmation focus', () => {
  beforeEach(() => {
    cleanup();
    vi.clearAllMocks();
    rows = [generation()];
    mockHistory();
  });

  afterEach(() => {
    cleanup();
  });

  it('moves focus to Cancel when the confirmation opens and back to Delete when it closes', () => {
    renderSection();

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    const cancel = screen.getByRole('button', { name: 'Cancel' });
    expect(document.activeElement).toBe(cancel);

    fireEvent.click(cancel);
    expect(screen.queryByText('Delete this try-on?')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Delete' }));
  });

  it('does not restore focus to the removed control after a confirmed delete', () => {
    const { props, rerender } = renderSection();
    // The delete mutation refetches and the row leaves the grid, as it does in
    // the page after `deleteGeneration` succeeds.
    deleteGeneration.mockImplementationOnce((id: string) => {
      rows = rows.filter((row) => row.id !== id);
      mockHistory();
      rerender(<VtoHistorySection {...props} />);
    });

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, Delete' }));

    expect(deleteGeneration).toHaveBeenCalledWith('gen-1');
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
    expect(document.activeElement).toBe(document.body);
  });
});

describe('VtoHistorySection incomplete delete notice', () => {
  const THREE_FILES = 'Try-on deleted. 3 image file(s) could not be confirmed deleted.';

  beforeEach(() => {
    cleanup();
    vi.clearAllMocks();
    rows = [generation()];
    mockHistory();
  });

  afterEach(() => {
    cleanup();
  });

  it('states the retained count in its own status line, a sibling of the retry blocker and with no control', () => {
    mockHistory({ deleteRetainedKeyCount: 3 });
    renderSection({ credits: 0 });

    const blockedReason = screen.getByText('Out of daily credits. Credits reset at midnight.');
    const notice = screen.getByText(/could not be confirmed deleted/);

    expect(notice).toHaveAttribute('role', 'status');
    expect(notice).toHaveTextContent(THREE_FILES);

    // A sibling of the blocker, not a child of it: the blocker renders only
    // while a retry is blocked, so a notice routed through it would vanish
    // whenever retry happened to be allowed.
    expect(notice.parentElement).toBe(blockedReason.parentElement);
    expect(blockedReason.contains(notice)).toBe(false);
    expect(notice.contains(blockedReason)).toBe(false);

    // Its own identity, too: the blocker's id is what Retry is described-by,
    // and the notice keeps no id of its own.
    expect(blockedReason).toHaveAttribute('id');
    expect(notice).not.toHaveAttribute('id');
    expect(screen.getByRole('button', { name: 'Retry' })).toHaveAttribute(
      'aria-describedby',
      blockedReason.getAttribute('id') as string,
    );

    // No retry, no polling and no dismissal control: the objects are owed by
    // the Service's cleanup work, which this surface cannot drive.
    expect(within(notice).queryByRole('button')).toBeNull();
    expect(within(notice).queryByRole('link')).toBeNull();
  });

  it('renders no notice when the hook reports no count, leaving the blocker as the only status line', () => {
    mockHistory({ deleteRetainedKeyCount: null });
    renderSection({ credits: 0 });

    expect(screen.queryByText(/could not be confirmed deleted/)).toBeNull();
    expect(screen.getAllByRole('status')).toHaveLength(1);
    expect(screen.getByRole('status')).toHaveTextContent(
      'Out of daily credits. Credits reset at midnight.',
    );
  });

  it('drops the notice when the hook clears the count for a new delete attempt', () => {
    mockHistory({ deleteRetainedKeyCount: 2 });
    const { props, rerender } = renderSection();
    expect(screen.getByText(/could not be confirmed deleted/)).toHaveTextContent(
      'Try-on deleted. 2 image file(s) could not be confirmed deleted.',
    );

    mockHistory({ deleteRetainedKeyCount: null });
    rerender(<VtoHistorySection {...props} />);

    expect(screen.queryByText(/could not be confirmed deleted/)).toBeNull();
  });

  it('closes the inline delete confirmation and shows the notice when the delete is confirmed', () => {
    mockHistory({ deleteRetainedKeyCount: 3 });
    renderSection();

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(screen.getByText('Delete this try-on?')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Yes, Delete' }));

    expect(deleteGeneration).toHaveBeenCalledWith('gen-1');
    expect(screen.queryByText('Delete this try-on?')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Yes, Delete' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();
    expect(screen.getByText(/could not be confirmed deleted/)).toHaveTextContent(THREE_FILES);
  });
});

describe('VtoHistorySection rating save', () => {
  const SAVE_FAILURE = "Couldn't save your rating. Choose a star to try again.";

  beforeEach(() => {
    cleanup();
    vi.clearAllMocks();
    rows = [
      generation({ id: 'gen-1', status: 'Complete' }),
      generation({ id: 'gen-2', status: 'Complete' }),
    ];
    mockHistory();
  });

  afterEach(() => {
    cleanup();
  });

  it('sends the chosen star for the card whose star was clicked', () => {
    renderSection();

    const fourStars = screen.getAllByRole('radio', { name: '4 stars' });
    expect(fourStars).toHaveLength(2);
    fireEvent.click(fourStars[0]);

    expect(rateGeneration).toHaveBeenCalledTimes(1);
    expect(rateGeneration).toHaveBeenCalledWith('gen-1', 4);
  });

  it('states a failed save on the card that sent it, clears that echo, and leaves the other card alone', () => {
    const { props, rerender } = renderSection();
    const fourStars = screen.getAllByRole('radio', { name: '4 stars' });
    const otherCard = fourStars[1].closest('div.relative');

    fourStars[0].focus();
    fireEvent.click(fourStars[0]);
    expect(screen.getByText('4 of 5 selected')).toBeInTheDocument();

    mockHistory({
      ratingFailures: { 'gen-1': SAVE_FAILURE },
      ratingEchoResetTokens: { 'gen-1': 1 },
    });
    rerender(<VtoHistorySection {...props} />);

    const alerts = screen.getAllByRole('alert');
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toHaveTextContent(SAVE_FAILURE);
    expect(screen.queryByText('4 of 5 selected')).toBeNull();
    expect(screen.getAllByRole('radio', { name: '4 stars' })[0]).toHaveAttribute('aria-checked', 'false');
    // The other card and the section-level surface show nothing.
    expect(otherCard?.querySelector('[role="alert"]')).toBeNull();
    expect(screen.getAllByRole('radio', { name: '4 stars' })[1]).toHaveAttribute('aria-checked', 'false');
  });
});

describe('VtoHistorySection saved rating edit', () => {
  const NOT_FOUND_FAILURE = 'This try-on no longer exists, so your rating was not saved.';

  beforeEach(() => {
    cleanup();
    vi.clearAllMocks();
    rows = [generation({ id: 'gen-1', status: 'Complete', rating: 4 })];
    mockHistory();
  });

  afterEach(() => {
    cleanup();
  });

  it('shows the existing alert outside the media wrapper and keeps the stored star when an edit fails', () => {
    const { props, rerender } = renderSection();

    fireEvent.click(screen.getByRole('radio', { name: '2 stars' }));
    expect(rateGeneration).toHaveBeenCalledWith('gen-1', 2);
    expect(screen.getByText('2 of 5 selected')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: '2 stars' })).toHaveAttribute('aria-checked', 'true');

    mockHistory({
      ratingFailures: { 'gen-1': NOT_FOUND_FAILURE },
      ratingEchoResetTokens: { 'gen-1': 1 },
    });
    rerender(<VtoHistorySection {...props} />);

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent(NOT_FOUND_FAILURE);
    expect(screen.getByTestId('vto-history-media').contains(alert)).toBe(false);
    expect(screen.queryByText('2 of 5 selected')).toBeNull();
    expect(screen.getByRole('radio', { name: '4 stars' })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByRole('radio', { name: '2 stars' })).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByText('Your rating: 4/5')).toBeInTheDocument();
  });
});
