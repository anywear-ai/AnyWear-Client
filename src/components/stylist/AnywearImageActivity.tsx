import { useEffect, useMemo, useState } from 'react';
import type { DataMessagePartProps } from '@assistant-ui/react';
import { Image as MessageImage } from '@/components/assistant-ui/elements/image';
import { Button } from '@/components/ui/button';
import { chatImageUrlCache } from '../../lib/chat/image-url-cache';
import { useChatImageResolver } from './chat-image-context';

/** One image descriptor an `anywear.image` activity carries (references only). */
interface ImageDescriptor {
  readonly imageId: string;
  readonly itemId?: string;
  readonly name: string;
  readonly alt?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readImages(data: unknown): readonly ImageDescriptor[] {
  if (!isRecord(data) || !Array.isArray(data.images)) return [];
  const images: ImageDescriptor[] = [];
  for (const raw of data.images) {
    if (!isRecord(raw) || typeof raw.imageId !== 'string' || raw.imageId === '') continue;
    images.push({
      imageId: raw.imageId,
      ...(typeof raw.itemId === 'string' ? { itemId: raw.itemId } : {}),
      name: typeof raw.name === 'string' ? raw.name : '',
      ...(typeof raw.alt === 'string' ? { alt: raw.alt } : {}),
    });
    if (images.length === 4) break;
  }
  return images;
}

/**
 * The app-owned data renderer for `agui-activity/anywear.image` (#500).
 *
 * The activity carries stable `imageId` references only. Each image resolves a
 * fresh signed display URL through `POST /images/urls` (and the page's
 * memory-only cache), paints through the official `MessageImage`, and states an
 * explicit "Image unavailable" placeholder with Retry when signing fails or the
 * Service reports `status:"unavailable"`.
 */
export default function AnywearImageActivity({ data }: DataMessagePartProps<unknown>) {
  const resolver = useChatImageResolver();
  const images = useMemo(() => readImages(data), [data]);
  const imageIds = useMemo(() => images.map((image) => image.imageId), [images]);
  const [resolved, setResolved] = useState<Readonly<Record<string, string | null>>>({});
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const missing = imageIds.filter((id) => resolved[id] === undefined && chatImageUrlCache.get(id) === undefined);
    if (missing.length === 0) return;
    void resolver.resolveUrls(missing).then(
      (lookup) => {
        if (cancelled) return;
        setResolved((current) => {
          const next = { ...current };
          for (const id of missing) {
            const entry = lookup.get(id);
            if (entry !== undefined && entry.status === 'ok') {
              chatImageUrlCache.set(id, entry.url);
              next[id] = entry.url;
            } else {
              chatImageUrlCache.delete(id);
              next[id] = null;
            }
          }
          return next;
        });
      },
      () => {
        if (cancelled) return;
        setResolved((current) => {
          const next = { ...current };
          for (const id of missing) {
            chatImageUrlCache.delete(id);
            next[id] = null;
          }
          return next;
        });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [attempt, imageIds, resolved, resolver]);

  const retry = (): void => {
    for (const id of imageIds) chatImageUrlCache.delete(id);
    setResolved({});
    setAttempt((value) => value + 1);
  };

  if (images.length === 0) return null;

  return (
    <div data-slot="anywear-image-activity" className="flex flex-wrap gap-3 py-1">
      {images.map((image) => {
        const entry = resolved[image.imageId];
        const url = entry !== undefined ? entry : chatImageUrlCache.get(image.imageId);
        const unavailable = url === null;
        const caption = image.name;
        return (
          <figure
            key={image.imageId}
            data-slot="anywear-image-item"
            data-image-id={image.imageId}
            className="m-0 flex max-w-72 flex-col gap-1"
          >
            {typeof url === 'string' ? (
              <MessageImage
                type="image"
                image={url}
                filename={image.alt}
                status={{ type: 'complete' }}
              />
            ) : unavailable ? (
              <div
                role="status"
                data-slot="anywear-image-unavailable"
                className="bg-muted/50 text-muted-foreground flex min-h-24 flex-col items-center justify-center gap-2 rounded-lg border p-3 text-sm"
              >
                <span>Image unavailable</span>
                <Button type="button" size="sm" variant="outline" onClick={retry}>
                  Retry
                </Button>
              </div>
            ) : (
              <div
                role="status"
                data-slot="anywear-image-loading"
                className="bg-muted/50 text-muted-foreground flex min-h-24 items-center justify-center rounded-lg border p-3 text-sm"
              >
                Loading image…
              </div>
            )}
            {caption === '' ? null : (
              <figcaption className="text-muted-foreground text-xs break-words">{caption}</figcaption>
            )}
          </figure>
        );
      })}
    </div>
  );
}
