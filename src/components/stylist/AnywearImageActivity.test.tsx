// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import type { DataMessagePartProps } from '@assistant-ui/react';

import AnywearImageActivity from './AnywearImageActivity';
import { ChatImageServiceContext } from './chat-image-context';
import { ANYWEAR_IMAGE_DATA_PART, toThreadMessageLike } from '../../lib/chat/messages';
import { clearChatImageUrlCache, chatImageUrlCache } from '../../lib/chat/image-url-cache';
import type { ChatImageUrlLookup, ChatImageUrlResolver } from '../../lib/chat/image-service';
import type { ChatMessageView } from '../../lib/chat/chat-session-api';

function part(data: unknown): DataMessagePartProps<unknown> {
  return { type: 'data', name: ANYWEAR_IMAGE_DATA_PART, data, status: { type: 'complete' } } as unknown as DataMessagePartProps<unknown>;
}

function wrap(resolver: ChatImageUrlResolver, children: ReactNode) {
  return <ChatImageServiceContext.Provider value={resolver}>{children}</ChatImageServiceContext.Provider>;
}

function ok(ids: readonly string[]): ChatImageUrlLookup {
  return new Map(ids.map((id) => [id, { status: 'ok' as const, url: `https://signed.test/${id}.webp` }] as const));
}

beforeEach(() => {
  clearChatImageUrlCache();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('the app-owned anywear.image data renderer', () => {
  it('renders a stored durable image part through the neutral message mapping', async () => {
    const resolveUrls = vi.fn(async (ids: readonly string[]) => ok(ids));
    const message: ChatMessageView = {
      message_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      parent_id: null,
      role: 'assistant',
      status: 'complete',
      parts: [{
        type: 'image',
        image_id: 'img-9',
        mime_type: 'image/webp',
        width: 1024,
        height: 1024,
        alt: 'Red dress',
      }],
      version: 1,
      reply_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
      created_at: '2026-12-22T11:00:00.000Z',
      terminal_at: '2026-12-22T11:00:01.000Z',
      error_code: null,
    };
    const like = toThreadMessageLike(message);
    const content = like.content as readonly { readonly type?: string; readonly name?: string; readonly data?: unknown }[];
    expect(content[0]).toMatchObject({ type: 'data', name: ANYWEAR_IMAGE_DATA_PART });
    render(wrap({ resolveUrls }, <AnywearImageActivity {...part(content[0]!.data)} />));

    const image = await screen.findByRole('img');
    expect(image.getAttribute('src')).toBe('https://signed.test/img-9.webp');
    expect(screen.getAllByText('Red dress').length).toBeGreaterThan(0);
    expect(resolveUrls).toHaveBeenCalledWith(['img-9']);
  });

  it('resolves the activity refs through /images/urls and paints MessageImage with the item caption', async () => {
    const resolveUrls = vi.fn(async (ids: readonly string[]) => ok(ids));
    render(wrap({ resolveUrls }, <AnywearImageActivity {...part({
      version: 1, images: [{ imageId: 'img-1', itemId: 'item-1', name: 'Wool Coat' }],
    })} />));

    const image = await screen.findByRole('img');
    expect(image.getAttribute('src')).toBe('https://signed.test/img-1.webp');
    expect(screen.getByText('Wool Coat')).toBeTruthy();
    expect(resolveUrls).toHaveBeenCalledWith(['img-1']);
    expect(chatImageUrlCache.get('img-1')).toBe('https://signed.test/img-1.webp');
    expect(document.querySelector('[data-slot="image-root"]')).not.toBeNull();
  });

  it('uses a URL already hydrated into the memory-only cache without another signing call', async () => {
    chatImageUrlCache.set('img-1', 'https://signed.test/cached.webp');
    const resolveUrls = vi.fn(async (ids: readonly string[]) => ok(ids));
    render(wrap({ resolveUrls }, <AnywearImageActivity {...part({
      version: 1, images: [{ imageId: 'img-1', name: 'Wool Coat' }],
    })} />));

    const image = await screen.findByRole('img');
    expect(image.getAttribute('src')).toBe('https://signed.test/cached.webp');
    expect(resolveUrls).not.toHaveBeenCalled();
  });

  it('shows "Image unavailable" with Retry when resolution is unavailable, and re-signs after Retry', async () => {
    let calls = 0;
    const resolveUrls = vi.fn(async (ids: readonly string[]) => {
      calls += 1;
      return calls === 1 ? new Map(ids.map((id) => [id, { status: 'unavailable' as const }] as const)) : ok(ids);
    });
    render(wrap({ resolveUrls }, <AnywearImageActivity {...part({
      version: 1, images: [{ imageId: 'img-1', name: 'Wool Coat' }],
    })} />));

    expect(await screen.findByText('Image unavailable')).toBeTruthy();
    const retry = screen.getByRole('button', { name: 'Retry' });
    fireEvent.click(retry);

    const image = await screen.findByRole('img');
    expect(image.getAttribute('src')).toBe('https://signed.test/img-1.webp');
    await waitFor(() => expect(resolveUrls).toHaveBeenCalledTimes(2));
    expect(screen.queryByText('Image unavailable')).toBeNull();
  });

  it('shows the placeholder for a rejected signing request and keeps other images and surrounding text readable', async () => {
    const resolveUrls = vi.fn(async (ids: readonly string[]) => new Map(ids.map((id) => [
      id,
      id === 'bad'
        ? { status: 'unavailable' as const }
        : { status: 'ok' as const, url: `https://signed.test/${id}.webp` },
    ] as const)));
    render(wrap({ resolveUrls }, <AnywearImageActivity {...part({
      version: 1,
      images: [
        { imageId: 'bad', name: 'Deleted Coat' },
        { imageId: 'good', name: 'Silk Scarf' },
      ],
    })} />));

    expect(await screen.findByText('Image unavailable')).toBeTruthy();
    expect(screen.getByText('Deleted Coat')).toBeTruthy();
    expect(screen.getByText('Silk Scarf')).toBeTruthy();
    const image = await screen.findByRole('img');
    expect(image.getAttribute('src')).toBe('https://signed.test/good.webp');
    expect(screen.getAllByRole('button', { name: 'Retry' })).toHaveLength(1);
  });

  it('turns a rejected resolver promise into the same explicit unavailable state', async () => {
    const resolveUrls = vi.fn(async () => { throw new Error('network down'); });
    render(wrap({ resolveUrls }, <AnywearImageActivity {...part({
      version: 1, images: [{ imageId: 'img-1', name: 'Wool Coat' }],
    })} />));
    expect(await screen.findByText('Image unavailable')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  });

  it('renders at most four images from one activity', async () => {
    const resolveUrls = vi.fn(async (ids: readonly string[]) => ok(ids));
    const images = Array.from({ length: 6 }, (_, index) => ({ imageId: `img-${index}`, name: `Item ${index}` }));
    render(wrap({ resolveUrls }, <AnywearImageActivity {...part({ version: 1, images })} />));
    await screen.findByText('Item 0');
    expect(document.querySelectorAll('[data-slot="anywear-image-item"]')).toHaveLength(4);
    expect(resolveUrls).toHaveBeenCalledWith(['img-0', 'img-1', 'img-2', 'img-3']);
    expect(screen.queryByText('Item 4')).toBeNull();
  });

  it('renders nothing for malformed activity data', () => {
    const resolveUrls = vi.fn(async (ids: readonly string[]) => ok(ids));
    const { container } = render(wrap({ resolveUrls }, <AnywearImageActivity {...part({ version: 1, images: 'nope' })} />));
    expect(container.innerHTML).toBe('');
    expect(resolveUrls).not.toHaveBeenCalled();
  });
});
