import { useState, useEffect, useCallback, useRef } from 'react';
import { peekImage, holdImage, resolveImage, forgetImageEntry } from '../lib/imageCache';

interface CachedImageProps extends React.ImgHTMLAttributes<HTMLImageElement> {
  src: string;
  cacheKey: string;
}

/**
 * One image, painted from the local cache when the cache has it and from the
 * network otherwise.
 *
 * The component holds no cache logic. The first frame is seeded from the
 * synchronous `peekImage` during render, so a second entrance into the same
 * surface paints with no placeholder; `resolveImage` is asked only when that
 * returns nothing, and the lease either path takes is released on unmount so an
 * entry a mounted component is painting is never evicted. An `<img>` error
 * forgets that one entry and repaints from `src`, because a byte store that
 * says "present" can still hand back bytes no decoder accepts.
 */
export default function CachedImage({ src, cacheKey, onError, ...props }: CachedImageProps) {
  const [resolvedSrc, setResolvedSrc] = useState<string | null>(null);
  const releaseRef = useRef<(() => void) | null>(null);

  // Read during render on purpose: it is a synchronous lookup of an entry this
  // page session already holds, and it is what removes the placeholder flash on
  // a second entrance.
  const peekedSrc = peekImage(cacheKey);
  const imgSrc = resolvedSrc ?? peekedSrc;

  useEffect(() => {
    let active = true;
    releaseRef.current?.();
    releaseRef.current = null;

    const take = (release: (() => void) | null): void => {
      if (release === null) return;
      if (active) releaseRef.current = release;
      else release();
    };

    // A second entrance into the same surface: the session already holds the
    // bytes, so the entry is leased for this component's paint and no request
    // is made.
    if (peekImage(cacheKey) !== null) {
      const held = holdImage(cacheKey);
      if (held !== null) {
        take(held);
        return () => {
          active = false;
          releaseRef.current?.();
          releaseRef.current = null;
        };
      }
    }

    void resolveImage(src, cacheKey)
      .then((resolved) => {
        take(resolved.release);
        if (active) setResolvedSrc(resolved.url);
      })
      .catch(() => {
        if (active) setResolvedSrc(src);
      });

    return () => {
      active = false;
      releaseRef.current?.();
      releaseRef.current = null;
    };
  }, [src, cacheKey]);

  const handleError = useCallback(
    (event: React.SyntheticEvent<HTMLImageElement, Event>) => {
      // The stored bytes cannot be painted: drop this entry so the next render
      // downloads them again, and paint the network URL this time.
      void forgetImageEntry(cacheKey);
      setResolvedSrc(src);
      onError?.(event);
    },
    [cacheKey, src, onError],
  );

  if (!imgSrc) return <div className={`animate-pulse bg-gray-200 ${props.className || ''}`}></div>;

  return <img src={imgSrc} {...props} onError={handleError} />;
}
