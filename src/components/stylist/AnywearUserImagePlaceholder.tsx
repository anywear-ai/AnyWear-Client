import { useState } from 'react';
import type { DataMessagePartProps } from '@assistant-ui/react';
import { Image as MessageImage } from '@/components/assistant-ui/elements/image';
import { Button } from '@/components/ui/button';
import { chatImageUrlCache } from '../../lib/chat/image-url-cache';
import type { AnywearUserImagePlaceholder as UserImagePlaceholderData } from '../../lib/chat/history';
import { useChatImageResolver } from './chat-image-context';

function readImageId(data: unknown): string | null {
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return null;
  const imageId = (data as Partial<UserImagePlaceholderData>).imageId;
  return typeof imageId === 'string' && imageId !== '' ? imageId : null;
}

interface ResolvedState {
  readonly imageId: string | null;
  readonly url: string | null;
}

/**
 * The app-owned renderer for `anywear.user-image` (#500, review round 2).
 *
 * When a user message's image ref cannot be signed after a history reload, the
 * app-owned history assembly replaces the official attachment tile with this
 * data part. It states "Image unavailable" explicitly and offers an accessible
 * Retry that asks `POST /images/urls` for that one imageId again (memory-only
 * signed URL cache; nothing persisted) and paints the official `MessageImage`
 * when it resolves. A still-unavailable answer keeps the explicit state.
 */
export default function AnywearUserImagePlaceholder({ data }: DataMessagePartProps<unknown>) {
  const resolver = useChatImageResolver();
  const imageId = readImageId(data);
  const [state, setState] = useState<ResolvedState>(() => ({
    imageId,
    url: imageId === null ? null : chatImageUrlCache.get(imageId) ?? null,
  }));
  const [pending, setPending] = useState(false);

  if (imageId === null) return null;
  const url = state.imageId === imageId ? state.url : chatImageUrlCache.get(imageId) ?? null;

  const retry = (): void => {
    if (pending) return;
    setPending(true);
    chatImageUrlCache.delete(imageId);
    void resolver.resolveUrls([imageId]).then(
      (lookup) => {
        const entry = lookup.get(imageId);
        if (entry !== undefined && entry.status === 'ok') {
          chatImageUrlCache.set(imageId, entry.url);
          setState({ imageId, url: entry.url });
        } else {
          chatImageUrlCache.delete(imageId);
          setState({ imageId, url: null });
        }
      },
      () => {
        chatImageUrlCache.delete(imageId);
        setState({ imageId, url: null });
      },
    ).finally(() => setPending(false));
  };

  if (url !== null) {
    return (
      <div data-slot="anywear-user-image" className="py-1">
        <MessageImage type="image" image={url} status={{ type: 'complete' }} />
      </div>
    );
  }

  return (
    <div
      role="status"
      data-slot="anywear-user-image-unavailable"
      className="bg-muted/50 text-muted-foreground my-1 flex flex-col items-center justify-center gap-2 rounded-lg border p-3 text-sm"
    >
      <span>Image unavailable</span>
      <Button type="button" size="sm" variant="outline" disabled={pending} onClick={retry}>
        Retry
      </Button>
    </div>
  );
}
