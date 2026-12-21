// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';

vi.mock('../../hooks/useVtoHistory', () => ({ default: vi.fn() }));
vi.mock('../CachedImage', () => ({
  default: ({ src, alt }: { src: string; alt: string }) => <img src={src} alt={alt} />,
}));

import VtoHistorySection from './VtoHistorySection';
import useVtoHistory from '../../hooks/useVtoHistory';
import type { GetVtoGenerations200GenerationsItem } from '../../api/model/getVtoGenerations200GenerationsItem';
import type { PostVtoGenerationsBody } from '../../api/model/postVtoGenerationsBody';
import { setTestViewportWidth } from '@/test/viewport';
import { resetWidthPolicyForTests } from '@/mobile/widthPolicy';

const deleteGeneration = vi.fn();
const setFilters = vi.fn();
const goToPage = vi.fn();
let rows: GetVtoGenerations200GenerationsItem[] = [];

function generation(overrides: Partial<GetVtoGenerations200GenerationsItem> = {}): GetVtoGenerations200GenerationsItem {
  return {
    id: 'gen-1',
    createdAt: new Date(Date.now() - 5 * 60_000).toISOString(),
    status: 'Failed',
    imageId: 'image-1',
    url: 'https://example.com/result.jpg',
    urls: null,
    rating: null,
    promptUsed: null,
    advancedSettings: null,
    items: [{
      id: 'item-1',
      name: 'T-Shirt',
      category: 'Top',
      images: [{ imageId: 'image-item-1', url: 'https://example.com/item.jpg', view: null, isPrimary: true }],
    }],
    ...overrides,
  } as GetVtoGenerations200GenerationsItem;
}

function mockHistory(overrides: Record<string, unknown> = {}) {
  vi.mocked(useVtoHistory).mockReturnValue({
    generations: rows,
    total: rows.length,
    page: 1,
    nextPage: null,
    goToPage,
    isLoading: false,
    filters: { limit: 12 },
    setFilters,
    rateGeneration: vi.fn(),
    deleteGeneration,
    deleteStates: {},
    deleteRetainedKeyCount: null,
    ratingFailures: {},
    ratingEchoResetTokens: {},
    ...overrides,
  } as unknown as ReturnType<typeof useVtoHistory>);
}

function renderPhone(overrides: { onRetryGeneration?: (body: PostVtoGenerationsBody, source?: string) => Promise<void>; isGenerating?: boolean; isRoomCreatePending?: boolean } = {}) {
  const props = {
    onRetryGeneration: overrides.onRetryGeneration ?? vi.fn().mockResolvedValue(undefined),
    basePhotoId: 'photo-1',
    credits: 5,
    isGenerating: overrides.isGenerating ?? false,
    isRoomCreatePending: overrides.isRoomCreatePending ?? false,
  };
  return { ...render(<VtoHistorySection {...props} />), props };
}

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  setTestViewportWidth(390);
  resetWidthPolicyForTests();
  rows = [generation()];
  mockHistory();
});

afterEach(() => {
  cleanup();
  setTestViewportWidth(1024);
  resetWidthPolicyForTests();
});

describe('phone Try-on details Dialog guards and fallbacks', () => {
  it('closes safely and focuses the History region when the open row disappears externally', async () => {
    const view = renderPhone();
    fireEvent.click(screen.getByRole('button', { name: /^Open try-on details/ }));
    expect(screen.getByRole('dialog', { name: 'Try-on details' })).toBeInTheDocument();
    rows = [];
    mockHistory();
    act(() => view.rerender(
      <VtoHistorySection
        onRetryGeneration={view.props.onRetryGeneration}
        basePhotoId="photo-1"
        credits={5}
        isGenerating={false}
        isRoomCreatePending={false}
      />,
    ));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Try-on details' })).toBeNull());
    await waitFor(() => expect(screen.getByRole('region', { name: 'Try-on history' })).toHaveFocus());
    expect(screen.getByText('No try-on sessions yet. Select your base photo and wearable items above to get started.')).toBeInTheDocument();
  });

  it('shows Deleting…, blocks every dismissal path and duplicate Delete while pending, then closes with fallback focus', async () => {
    let resolveDelete!: (value: { kind: 'deleted' }) => void;
    deleteGeneration.mockImplementationOnce(() => new Promise((resolve) => { resolveDelete = resolve; }));
    mockHistory({ deleteStates: {} });
    const view = renderPhone();
    fireEvent.click(screen.getByRole('button', { name: /^Open try-on details/ }));
    const dialog = screen.getByRole('dialog', { name: 'Try-on details' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Yes, Delete' }));
    expect(deleteGeneration).toHaveBeenCalledTimes(1);
    // While pending, the hook reports deleting and the button shows Deleting….
    mockHistory({ deleteStates: { 'gen-1': { phase: 'deleting', error: null } } });
    act(() => view.rerender(
      <VtoHistorySection
        onRetryGeneration={view.props.onRetryGeneration}
        basePhotoId="photo-1"
        credits={5}
        isGenerating={false}
        isRoomCreatePending={false}
      />,
    ));
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Deleting…' })).toBeDisabled());
    const deleting = within(dialog).getByRole('button', { name: 'Deleting…' });
    expect(deleting).toBeDisabled();
    fireEvent.click(deleting);
    expect(deleteGeneration).toHaveBeenCalledTimes(1);
    // Escape, the Close control and the overlay must not dismiss during the authenticated guard.
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.getByRole('dialog', { name: 'Try-on details' })).toBeInTheDocument());
    await act(async () => {
      resolveDelete({ kind: 'deleted' });
    });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Try-on details' })).toBeNull());
    await waitFor(() => expect(screen.getByRole('region', { name: 'Try-on history' })).toHaveFocus());
  });

  it('keeps the Dialog open and filters/page untouched when onRetryGeneration rejects a guard refusal', async () => {
    mockHistory();
    const onRetryGeneration = vi.fn().mockRejectedValueOnce(new Error('A room is being saved — wait for it to finish before retrying.'));
    renderPhone({ onRetryGeneration });
    fireEvent.click(screen.getByRole('button', { name: /^Open try-on details/ }));
    const dialog = screen.getByRole('dialog', { name: 'Try-on details' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(within(dialog).getByRole('alert')).toHaveTextContent('A room is being saved'));
    expect(onRetryGeneration).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('dialog', { name: 'Try-on details' })).toBeInTheDocument();
    expect(setFilters).not.toHaveBeenCalled();
    expect(goToPage).not.toHaveBeenCalled();
    // The error is retryable: the same Dialog still offers Retry.
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Retry' })).toBeEnabled());
  });

  it('makes Retry aria-disabled with the in-Dialog blocked reason while inline room creation is pending', () => {
    mockHistory();
    const onRetryGeneration = vi.fn().mockResolvedValue(undefined);
    renderPhone({ onRetryGeneration, isRoomCreatePending: true });
    fireEvent.click(screen.getByRole('button', { name: /^Open try-on details/ }));
    const dialog = screen.getByRole('dialog', { name: 'Try-on details' });
    const retry = within(dialog).getByRole('button', { name: 'Retry' });
    expect(retry).toHaveAttribute('aria-disabled', 'true');
    const reasonId = retry.getAttribute('aria-describedby');
    expect(reasonId).toBeTruthy();
    expect(document.getElementById(reasonId!)).toHaveTextContent('A room is being saved — wait for it to finish before retrying.');
    fireEvent.click(retry);
    expect(onRetryGeneration).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: 'Try-on details' })).toBeInTheDocument();
  });
});
