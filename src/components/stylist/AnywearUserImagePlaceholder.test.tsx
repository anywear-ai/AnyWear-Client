// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import type { DataMessagePartProps } from '@assistant-ui/react';

import AnywearUserImagePlaceholder from './AnywearUserImagePlaceholder';
import { ChatImageServiceContext } from './chat-image-context';
import { clearChatImageUrlCache, chatImageUrlCache } from '../../lib/chat/image-url-cache';
import type { ChatImageUrlLookup, ChatImageUrlResolver } from '../../lib/chat/image-service';

function part(data: unknown): DataMessagePartProps<unknown> {
  return { type: 'data', name: 'anywear.user-image', data, status: { type: 'complete' } } as unknown as DataMessagePartProps<unknown>;
}

function wrap(resolver: ChatImageUrlResolver, children: ReactNode) {
  return <ChatImageServiceContext.Provider value={resolver}>{children}</ChatImageServiceContext.Provider>;
}

beforeEach(() => {
  clearChatImageUrlCache();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('the app-owned anywear.user-image placeholder (review round 2)', () => {
  it('states "Image unavailable" with an accessible Retry and stays explicit when still unavailable', async () => {
    const resolveUrls = vi.fn(async (ids: readonly string[]): Promise<ChatImageUrlLookup> =>
      new Map(ids.map((id) => [id, { status: 'unavailable' as const }] as const)));
    render(wrap({ resolveUrls }, <AnywearUserImagePlaceholder {...part({ imageId: 'img-1' })} />));

    expect(screen.getByText('Image unavailable')).toBeTruthy();
    const retry = screen.getByRole('button', { name: 'Retry' });
    fireEvent.click(retry);

    await waitFor(() => expect(resolveUrls).toHaveBeenCalledWith(['img-1']));
    expect(screen.getByText('Image unavailable')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
    expect(chatImageUrlCache.get('img-1')).toBeUndefined();
  });

  it('re-requests POST /images/urls for only that imageId and re-renders through official MessageImage when it resolves', async () => {
    let available = false;
    const resolveUrls = vi.fn(async (ids: readonly string[]): Promise<ChatImageUrlLookup> => new Map(ids.map((id) => [
      id,
      available
        ? { status: 'ok' as const, url: `https://signed.test/${id}.webp` }
        : { status: 'unavailable' as const },
    ] as const)));
    render(wrap({ resolveUrls }, <AnywearUserImagePlaceholder {...part({ imageId: 'img-1' })} />));

    available = true;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    const image = await screen.findByRole('img');
    expect(image.getAttribute('src')).toBe('https://signed.test/img-1.webp');
    expect(resolveUrls).toHaveBeenCalledTimes(1);
    expect(resolveUrls).toHaveBeenCalledWith(['img-1']);
    expect(screen.queryByText('Image unavailable')).toBeNull();
    expect(chatImageUrlCache.get('img-1')).toBe('https://signed.test/img-1.webp');
    expect(document.querySelector('[data-slot="image-root"]')).not.toBeNull();
  });

  it('turns a rejected signing request into the same explicit state', async () => {
    const resolveUrls = vi.fn(async () => { throw new Error('network down'); });
    render(wrap({ resolveUrls }, <AnywearUserImagePlaceholder {...part({ imageId: 'img-1' })} />));
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(resolveUrls).toHaveBeenCalledTimes(1));
    expect(screen.getByText('Image unavailable')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  });

  it('renders nothing for malformed data', () => {
    const resolveUrls = vi.fn(async (): Promise<ChatImageUrlLookup> => new Map());
    const { container } = render(wrap({ resolveUrls }, <AnywearUserImagePlaceholder {...part({ nope: true })} />));
    expect(container.innerHTML).toBe('');
    expect(resolveUrls).not.toHaveBeenCalled();
  });
});
