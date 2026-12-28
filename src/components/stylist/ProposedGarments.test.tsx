// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

import ProposedGarments from './ProposedGarments';
import { ChatImageServiceContext } from './chat-image-context';
import type {
  ChatImagePreviewUrlLookup,
  ChatImagePreviewUrlResolution,
} from '../../lib/chat/image-service';
import type { ChatActionPreviewItem } from '../../lib/chat/chat-session-api';
import type { VtoOutcomeDisplaySnapshot } from './VtoOutcomePanel';
import {
  resetChatPreviewImageCacheLifecycleForTests,
} from '../../lib/chat/preview-image-url-cache';
import { useChatSessionStore } from '../../store/chatSessionStore';

const ITEM_A = '11111111-1111-4111-8111-111111111111';
const ITEM_B = '22222222-2222-4222-8222-222222222222';
const ITEM_C = '33333333-3333-4333-8333-333333333333';
const IMAGE_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const IMAGE_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const EFFECT = '77777777-7777-4777-8777-777777777777';
const ACTION = '55555555-5555-4555-8555-555555555555';

const ITEMS: readonly ChatActionPreviewItem[] = [
  { item_id: ITEM_A, name: 'Navy jacket', image_id: IMAGE_A },
  { item_id: ITEM_B, name: 'White shirt', image_id: IMAGE_B },
  { item_id: ITEM_C, name: 'Wardrobe item', image_id: IMAGE_A },
];

function ok(url: string, rendition: 'thumb' | 'display' | 'original' = 'thumb'): ChatImagePreviewUrlResolution {
  return { status: 'ok', url, rendition };
}

function lookup(entries: readonly (readonly [string, ChatImagePreviewUrlResolution])[]): ChatImagePreviewUrlLookup {
  return new Map(entries);
}

function defaultResolver() {
  return vi.fn(async (ids: readonly string[], options?: { readonly signal?: AbortSignal }) => {
    void options;
    return lookup(ids.map((id) => [id, ok(`https://signed.test/preview/${id}`)] as const));
  });
}

function pendingResolver(promise: Promise<ChatImagePreviewUrlLookup>) {
  return vi.fn((ids: readonly string[], options?: { readonly signal?: AbortSignal }) => {
    void ids;
    void options;
    return promise;
  });
}

function result(overrides: Partial<VtoOutcomeDisplaySnapshot> = {}): VtoOutcomeDisplaySnapshot {
  return {
    effectId: EFFECT,
    phase: 'complete',
    stateVersion: 2,
    imageId: 'result-image-1',
    imageUrl: 'https://signed.test/result?token=1',
    loaded: true,
    error: false,
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => { resolve = settle; });
  return { promise, resolve };
}

function renderPreview(options: {
  readonly items?: readonly ChatActionPreviewItem[];
  readonly actionId?: string;
  readonly result?: VtoOutcomeDisplaySnapshot | null;
  readonly resolver?: ReturnType<typeof defaultResolver>;
  readonly liveResultEligible?: boolean;
} = {}) {
  const resolver = options.resolver ?? defaultResolver();
  const view = render(
    <ChatImageServiceContext.Provider
      value={{ resolveUrls: vi.fn(), resolvePreviewUrls: resolver }}
    >
      <ProposedGarments
        actionId={options.actionId ?? ACTION}
        items={options.items ?? ITEMS}
        result={options.result ?? null}
        liveResultEligible={options.liveResultEligible}
      />
    </ChatImageServiceContext.Provider>,
  );
  const rerenderPreview = (next: {
    readonly items?: readonly ChatActionPreviewItem[];
    readonly actionId?: string;
    readonly result?: VtoOutcomeDisplaySnapshot | null;
    readonly liveResultEligible?: boolean;
  }): void => {
    view.rerender(
      <ChatImageServiceContext.Provider
        value={{ resolveUrls: vi.fn(), resolvePreviewUrls: resolver }}
      >
        <ProposedGarments
          actionId={next.actionId ?? options.actionId ?? ACTION}
          items={next.items ?? options.items ?? ITEMS}
          result={next.result === undefined ? (options.result ?? null) : next.result}
          liveResultEligible={next.liveResultEligible ?? options.liveResultEligible}
        />
      </ChatImageServiceContext.Provider>,
    );
  };
  return { ...view, resolver, rerenderPreview };
}

beforeEach(() => {
  resetChatPreviewImageCacheLifecycleForTests();
  useChatSessionStore.getState().resetInMemory();
});

afterEach(() => {
  cleanup();
  resetChatPreviewImageCacheLifecycleForTests();
  vi.restoreAllMocks();
});

describe('#563 Proposed garments', () => {
  it('reserves every tile while loading, makes one batch for unique IDs and shows captions/derived names', async () => {
    const pending = deferred<ChatImagePreviewUrlLookup>();
    const resolver = pendingResolver(pending.promise);
    renderPreview({ resolver });
    expect(screen.getAllByRole('group', { name: /Proposed garment/ })).toHaveLength(3);
    expect(document.querySelectorAll('[data-slot="stylist-proposed-garment-tile"][data-state="loading"]'))
      .toHaveLength(3);
    expect(screen.getByRole('status')).toHaveTextContent('Loading proposed garment images…');
    await waitFor(() => expect(resolver).toHaveBeenCalledTimes(1));
    expect(resolver.mock.calls[0]?.[0]).toEqual([IMAGE_A, IMAGE_B]);
    expect(document.querySelectorAll('[role="status"]')).toHaveLength(1);

    await act(async () => {
      pending.resolve(lookup([
        [IMAGE_A, ok('https://signed.test/preview/a', 'thumb')],
        [IMAGE_B, ok('https://signed.test/preview/b', 'display')],
      ]));
    });
    const first = await screen.findByRole('img', { name: 'Proposed garment 1 of 3: Navy jacket' });
    expect(first).toHaveAttribute('src', 'https://signed.test/preview/a');
    expect(first).toHaveAttribute('loading', 'lazy');
    expect(first).toHaveAttribute('decoding', 'async');
    expect(first).toHaveAttribute('referrerpolicy', 'no-referrer');
    const second = screen.getByRole('img', { name: 'Proposed garment 2 of 3: White shirt' });
    expect(second).toHaveAttribute('src', 'https://signed.test/preview/b');
    const third = screen.getByRole('img', { name: 'Proposed garment 3 of 3: Wardrobe item' });
    expect(third).toHaveAttribute('src', 'https://signed.test/preview/a');
    expect(document.querySelectorAll('[data-slot="stylist-proposed-garment-image"]')).toHaveLength(3);
    expect(document.querySelector('[data-slot="stylist-proposed-garments-retry"]')).toBeNull();
    expect(screen.getByText('Navy jacket')).toBeVisible();
    expect(screen.getByText('White shirt')).toBeVisible();
  });

  it('keeps partial availability per tile and retries only the failed IDs', async () => {
    const resolver = vi.fn(async (ids: readonly string[]) => lookup(
      ids.map((id): readonly [string, ChatImagePreviewUrlResolution] => [
        id,
        id === IMAGE_A
          ? ok('https://signed.test/preview/a')
          : { status: 'unavailable' },
      ]),
    ));
    renderPreview({ items: ITEMS.slice(0, 2), resolver });
    expect(await screen.findByRole('img', { name: 'Proposed garment 1 of 2: Navy jacket' }))
      .toHaveAttribute('src', 'https://signed.test/preview/a');
    expect(document.querySelectorAll('[data-slot="stylist-proposed-garment-tile"][data-state="unavailable"]'))
      .toHaveLength(1);
    expect(screen.getByText('Image unavailable')).toBeVisible();
    const retry = screen.getByRole('button', { name: 'Retry' });
    expect(document.querySelectorAll('[data-slot="stylist-proposed-garments-retry"]')).toHaveLength(1);
    resolver.mockImplementation(async (ids) => lookup(
      ids.map((id) => [id, ok('https://signed.test/preview/b-retry')] as const),
    ));
    fireEvent.click(retry);
    expect(await screen.findByRole('img', { name: 'Proposed garment 2 of 2: White shirt' }))
      .toHaveAttribute('src', 'https://signed.test/preview/b-retry');
    expect(resolver).toHaveBeenCalledTimes(2);
    expect(resolver.mock.calls[1]?.[0]).toEqual([IMAGE_B]);
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  it('does not fetch while default-collapsed; manual Show reuses unexpired cache and hides tiles out of the tree', async () => {
    const resolver = defaultResolver();
    const { rerenderPreview } = renderPreview({ result: result(), resolver });
    await act(async () => { await Promise.resolve(); });
    expect(resolver).not.toHaveBeenCalled();
    expect(document.querySelector('[data-slot="stylist-proposed-garments-region"]')).toHaveAttribute('hidden');
    expect(document.querySelectorAll('[data-slot="stylist-proposed-garment-tile"]')).toHaveLength(0);
    const show = screen.getByRole('button', { name: 'Show proposed garments (3)' });
    expect(show).toHaveAttribute('aria-expanded', 'false');
    expect(show.tagName).toBe('BUTTON');
    const controls = show.getAttribute('aria-controls');
    expect(controls).not.toBeNull();
    const collapsedTarget = document.getElementById(controls!);
    expect(collapsedTarget).not.toBeNull();
    expect(collapsedTarget).toHaveAttribute('data-slot', 'stylist-proposed-garments-region');
    expect(collapsedTarget).toHaveAttribute('hidden');
    expect(collapsedTarget).not.toBeVisible();
    expect(screen.queryByRole('img', { name: 'Proposed garment 1 of 3: Navy jacket' })).toBeNull();
    fireEvent.click(show);
    const region = document.querySelector('[data-slot="stylist-proposed-garments-region"]');
    expect(region).toHaveAttribute('id', controls);
    expect(region).not.toHaveAttribute('hidden');
    expect(region).toBeVisible();
    expect(await screen.findByRole('img', { name: 'Proposed garment 1 of 3: Navy jacket' })).toBeVisible();
    expect(resolver).toHaveBeenCalledTimes(1);
    const hide = screen.getByRole('button', { name: 'Hide proposed garments (3)' });
    expect(hide).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(hide);
    expect(document.querySelector('[data-slot="stylist-proposed-garments-region"]')).toHaveAttribute('hidden');
    expect(screen.queryByRole('img', { name: 'Proposed garment 1 of 3: Navy jacket' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Show proposed garments (3)' }));
    expect(await screen.findByRole('img', { name: 'Proposed garment 1 of 3: Navy jacket' })).toBeVisible();
    expect(resolver).toHaveBeenCalledTimes(1);
    // ordinary rerender does not re-sign a valid URL
    rerenderPreview({ result: result() });
    await act(async () => { await Promise.resolve(); });
    expect(resolver).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Hide proposed garments (3)' })).toBeVisible();
  });

  it('collapses only after a loaded Complete result, preserves manual expansion through same-result URL renewal, and resets for a new result', async () => {
    const resolver = defaultResolver();
    const { rerenderPreview } = renderPreview({ resolver });
    expect(await screen.findByRole('img', { name: 'Proposed garment 1 of 3: Navy jacket' })).toBeVisible();
    expect(screen.queryByRole('button', { name: /proposed garments/i })).toBeNull();

    rerenderPreview({ result: result({ imageUrl: 'https://signed.test/result?token=1' }) });
    expect(screen.getByRole('button', { name: 'Show proposed garments (3)' })).toBeVisible();
    expect(document.querySelector('[data-slot="stylist-proposed-garments-region"]')).toHaveAttribute('hidden');
    fireEvent.click(screen.getByRole('button', { name: 'Show proposed garments (3)' }));
    expect(await screen.findByRole('img', { name: 'Proposed garment 1 of 3: Navy jacket' })).toBeVisible();
    // Same logical result with a renewed URL and transient reload keeps manual expansion.
    rerenderPreview({ result: result({ imageUrl: 'https://signed.test/result?token=2', loaded: false }) });
    expect(screen.getByRole('img', { name: 'Proposed garment 1 of 3: Navy jacket' })).toBeVisible();
    rerenderPreview({ result: result({ imageUrl: 'https://signed.test/result?token=2', loaded: true }) });
    expect(screen.getByRole('button', { name: 'Hide proposed garments (3)' })).toBeVisible();
    expect(screen.getByRole('img', { name: 'Proposed garment 1 of 3: Navy jacket' })).toBeVisible();

    // A new logical result resets to the default collapsed state.
    rerenderPreview({ result: result({ stateVersion: 3, imageId: 'result-image-2', imageUrl: 'https://signed.test/result?token=3' }) });
    expect(screen.getByRole('button', { name: 'Show proposed garments (3)' })).toBeVisible();
    expect(document.querySelector('[data-slot="stylist-proposed-garments-region"]')).toHaveAttribute('hidden');
  });

  it('restores originals on result image error/loss and later fresh success collapses again', async () => {
    const resolver = defaultResolver();
    const { rerenderPreview } = renderPreview({ result: result(), resolver });
    fireEvent.click(screen.getByRole('button', { name: 'Show proposed garments (3)' }));
    expect(await screen.findByRole('img', { name: 'Proposed garment 1 of 3: Navy jacket' })).toBeVisible();
    rerenderPreview({ result: result({ loaded: false, error: true }) });
    expect(screen.queryByRole('button', { name: /proposed garments/i })).toBeNull();
    expect(screen.getByRole('img', { name: 'Proposed garment 1 of 3: Navy jacket' })).toBeVisible();
    rerenderPreview({ result: result({ loaded: true, error: false }) });
    expect(screen.getByRole('button', { name: 'Show proposed garments (3)' })).toBeVisible();
    expect(document.querySelector('[data-slot="stylist-proposed-garments-region"]')).toHaveAttribute('hidden');
  });

  it('announces live success once, stays silent on a reload-style already-loaded result, and never creates per-tile live regions', async () => {
    const resolver = defaultResolver();
    const { rerenderPreview } = renderPreview({ result: result({ phase: 'pending', stateVersion: 1, imageId: null, imageUrl: null, loaded: false }), resolver });
    await waitFor(() => expect(resolver).toHaveBeenCalled());
    expect(screen.queryByText(/Try-on result loaded/)).toBeNull();
    rerenderPreview({ result: result({ phase: 'complete', stateVersion: 2, loaded: true }) });
    expect(screen.getByText('Try-on result loaded. Proposed garments collapsed.')).toBeInTheDocument();
    expect(document.querySelectorAll('[role="status"]')).toHaveLength(1);
    rerenderPreview({ result: result({ phase: 'complete', stateVersion: 2, imageUrl: 'https://signed.test/result?token=2', loaded: false }) });
    rerenderPreview({ result: result({ phase: 'complete', stateVersion: 2, imageUrl: 'https://signed.test/result?token=2', loaded: true }) });
    expect(screen.getAllByText('Try-on result loaded. Proposed garments collapsed.')).toHaveLength(1);
    cleanup();
    resetChatPreviewImageCacheLifecycleForTests();

    renderPreview({ result: result(), resolver: defaultResolver(), liveResultEligible: false });
    // Reload/history mounts with the accepted effect already present: no live announcement.
    expect(screen.queryByText(/Try-on result loaded/)).toBeNull();
    expect(document.querySelectorAll('[role="status"]')).toHaveLength(1);

    cleanup();
    resetChatPreviewImageCacheLifecycleForTests();
    // A card that gained its effect while mounted (live Allow/retry path) can
    // receive Complete+URL on its first outcome read: the loaded image still
    // announces exactly once and same-result renewal does not repeat it.
    const direct = renderPreview({ result: result(), resolver: defaultResolver(), liveResultEligible: true });
    expect(screen.getByText('Try-on result loaded. Proposed garments collapsed.')).toBeInTheDocument();
    expect(document.querySelectorAll('[role="status"]')).toHaveLength(1);
    direct.rerenderPreview({
      result: result({ imageUrl: 'https://signed.test/result?token=renewed', loaded: false }),
    });
    direct.rerenderPreview({
      result: result({ imageUrl: 'https://signed.test/result?token=renewed', loaded: true }),
    });
    expect(screen.getAllByText('Try-on result loaded. Proposed garments collapsed.')).toHaveLength(1);
  });

  it('tries one forced re-sign after an image error, then shows unavailable and Retry only the failed ID', async () => {
    const resolver = vi.fn(async (ids: readonly string[]) => lookup(
      ids.map((id) => [id, ok(`https://signed.test/${id}/v${resolver.mock.calls.length}`)] as const),
    ));
    renderPreview({ items: ITEMS.slice(0, 2), resolver });
    const first = await screen.findByRole('img', { name: 'Proposed garment 1 of 2: Navy jacket' });
    expect(first).toHaveAttribute('src', 'https://signed.test/' + IMAGE_A + '/v1');
    fireEvent.error(first);
    await waitFor(() => expect(resolver).toHaveBeenCalledTimes(2));
    expect(resolver.mock.calls[1]?.[0]).toEqual([IMAGE_A]);
    const rerendered = await screen.findByRole('img', { name: 'Proposed garment 1 of 2: Navy jacket' });
    expect(rerendered).toHaveAttribute('src', 'https://signed.test/' + IMAGE_A + '/v2');
    fireEvent.error(rerendered);
    expect(await screen.findByText('Image unavailable')).toBeVisible();
    expect(resolver).toHaveBeenCalledTimes(2);
    expect(document.querySelectorAll('[data-slot="stylist-proposed-garment-tile"][data-state="error"]')).toHaveLength(1);
    const retry = screen.getByRole('button', { name: 'Retry' });
    fireEvent.click(retry);
    await waitFor(() => expect(resolver).toHaveBeenCalledTimes(3));
    expect(resolver.mock.calls[2]?.[0]).toEqual([IMAGE_A]);
    expect(await screen.findByRole('img', { name: 'Proposed garment 1 of 2: Navy jacket' }))
      .toHaveAttribute('src', 'https://signed.test/' + IMAGE_A + '/v3');
  });

  it('refreshes only missing or failed IDs on visible/focus/online events and does not loop while valid', async () => {
    const resolver = vi.fn(async (ids: readonly string[]) => lookup(
      ids.map((id): readonly [string, ChatImagePreviewUrlResolution] => [
        id,
        id === IMAGE_A ? ok('https://signed.test/preview/a') : { status: 'unavailable' },
      ]),
    ));
    renderPreview({ items: ITEMS.slice(0, 2), resolver });
    expect(await screen.findByRole('img', { name: 'Proposed garment 1 of 2: Navy jacket' })).toBeVisible();
    expect(resolver).toHaveBeenCalledTimes(1);
    fireEvent.focus(window);
    await waitFor(() => expect(resolver).toHaveBeenCalledTimes(2));
    expect(resolver.mock.calls[1]?.[0]).toEqual([IMAGE_B]);
    resolver.mockImplementation(async (ids) => lookup(
      ids.map((id) => [id, ok('https://signed.test/preview/b-retry')] as const),
    ));
    fireEvent.focus(window);
    await waitFor(() => expect(resolver).toHaveBeenCalledTimes(3));
    expect(await screen.findByRole('img', { name: 'Proposed garment 2 of 2: White shirt' })).toBeVisible();
    // Both ids are now cached: ordinary focus/online does no re-sign.
    fireEvent.focus(window);
    fireEvent.online(window);
    await act(async () => { await Promise.resolve(); });
    expect(resolver).toHaveBeenCalledTimes(3);
  });

  it('aborts an in-flight batch on account/session epoch change', async () => {
    const pending = deferred<ChatImagePreviewUrlLookup>();
    const resolver = pendingResolver(pending.promise);
    renderPreview({ resolver });
    await waitFor(() => expect(resolver).toHaveBeenCalledTimes(1));
    const signal = resolver.mock.calls[0]?.[1]?.signal;
    expect(signal?.aborted).toBe(false);
    act(() => { useChatSessionStore.getState().resetInMemory(); });
    expect(signal?.aborted).toBe(true);
    await waitFor(() => expect(resolver).toHaveBeenCalledTimes(2));
  });

  it('aborts an in-flight batch on collapse, unmount and action replacement without applying late results', async () => {
    const pending = deferred<ChatImagePreviewUrlLookup>();
    const resolver = pendingResolver(pending.promise);
    const first = renderPreview({ resolver });
    await waitFor(() => expect(resolver).toHaveBeenCalledTimes(1));
    const firstSignal = resolver.mock.calls[0]?.[1]?.signal;
    expect(firstSignal?.aborted).toBe(false);
    act(() => {
      first.rerender(
        <ChatImageServiceContext.Provider value={{ resolveUrls: vi.fn(), resolvePreviewUrls: resolver }}>
          <ProposedGarments actionId={ACTION} items={ITEMS} result={result()} />
        </ChatImageServiceContext.Provider>,
      );
    });
    expect(firstSignal?.aborted).toBe(true);
    first.unmount();

    const pendingTwo = deferred<ChatImagePreviewUrlLookup>();
    const resolverTwo = pendingResolver(pendingTwo.promise);
    const second = renderPreview({ actionId: 'action-a', resolver: resolverTwo });
    await waitFor(() => expect(resolverTwo).toHaveBeenCalledTimes(1));
    const secondSignal = resolverTwo.mock.calls[0]?.[1]?.signal;
    act(() => {
      second.rerender(
        <ChatImageServiceContext.Provider value={{ resolveUrls: vi.fn(), resolvePreviewUrls: resolverTwo }}>
          <ProposedGarments actionId="action-b" items={ITEMS} result={null} />
        </ChatImageServiceContext.Provider>,
      );
    });
    expect(secondSignal?.aborted).toBe(true);
    await waitFor(() => expect(resolverTwo).toHaveBeenCalledTimes(2));
    expect(resolverTwo.mock.calls[1]?.[0]).toEqual([IMAGE_A, IMAGE_B]);
    second.unmount();
  });
});
