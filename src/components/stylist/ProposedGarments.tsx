import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';

import { Button } from '@/mobile/TouchButton';
import type { ChatActionPreviewItem } from '../../lib/chat/chat-session-api';
import {
  chatPreviewImageUrlCache,
  releaseChatPreviewImageCache,
  retainChatPreviewImageCache,
} from '../../lib/chat/preview-image-url-cache';
import { useChatSessionStore } from '../../store/chatSessionStore';
import { useChatImagePreviewResolver } from './chat-image-context';
import type { VtoOutcomeDisplaySnapshot } from './VtoOutcomePanel';

type TileStatus = 'loading' | 'ready' | 'unavailable' | 'error';
interface TileStatusState {
  readonly scope: string;
  readonly byId: Readonly<Record<string, Exclude<TileStatus, 'ready'>>>;
}
interface LiveState {
  readonly scope: string;
  readonly pending: boolean;
  readonly lastLoadedIdentity: string | null;
  readonly announcedIdentity: string | null;
  readonly message: string;
}

export interface ProposedGarmentsProps {
  readonly actionId: string;
  readonly items: readonly ChatActionPreviewItem[];
  /** Null until the same card has an accepted effect reference and an outcome reader. */
  readonly result: VtoOutcomeDisplaySnapshot | null;
  /**
   * True when the accepted effect appeared after this card was already mounted
   * (the live allow/retry path), so its first loaded Complete result is a live
   * success even when the first outcome read is already Complete. Reload/history
   * cards mount with the accepted effect and pass false; a pending outcome that
   * later completes still announces through the normal pending path.
   */
  readonly liveResultEligible?: boolean;
}

function accessibleName(index: number, total: number, name: string): string {
  return `Proposed garment ${index + 1} of ${total}: ${name.trim() === '' ? 'Wardrobe item' : name}`;
}

/**
 * The read-only `Proposed garments` region on an accepted try-on card (#563).
 *
 * The frozen names/order are accepted facts; signed image URLs are memory-only
 * paint-time state resolved through the existing owner-scoped image client.
 * Originals stay expanded until this card actually displays its own loaded
 * Complete result image.
 */
export default function ProposedGarments({
  actionId,
  items,
  result,
  liveResultEligible = true,
}: ProposedGarmentsProps) {
  const previewResolver = useChatImagePreviewResolver();
  const ownerEpoch = useChatSessionStore((state) => `${state.subjectKey ?? 'anonymous'}:${state.subjectEpoch}`);
  const scope = `${ownerEpoch}\u0000${actionId}`;
  const imageIdsKey = useMemo(() => (
    [...new Set(items.map((item) => item.image_id))].join('\u0000')
  ), [items]);
  const uniqueImageIds = useMemo(() => (
    imageIdsKey === '' ? [] : imageIdsKey.split('\u0000')
  ), [imageIdsKey]);
  const regionId = useId();

  const resultIdentity = result === null
    ? null
    : `${actionId}\u0000${result.effectId}\u0000${result.stateVersion}\u0000${result.imageId ?? ''}`;
  const resultImagePresent = result !== null && result.phase === 'complete' && result.imageUrl !== null;
  const resultLoaded = resultImagePresent && result.loaded;
  const resultImageError = resultImagePresent && result.error;

  const [manual, setManual] = useState<{ readonly identity: string; readonly expanded: boolean } | null>(null);
  const manualValid = manual !== null
    && resultIdentity !== null
    && manual.identity === resultIdentity
    && resultImagePresent
    && !resultImageError;
  if (manual !== null && !manualValid) setManual(null);
  const manualExpanded = manualValid ? manual.expanded : false;
  const collapsed = resultLoaded && !manualExpanded;
  const expanded = !collapsed;

  const [tileStatus, setTileStatus] = useState<TileStatusState>({ scope, byId: {} });
  const statuses = tileStatus.scope === scope ? tileStatus.byId : {};
  const controllersRef = useRef<Map<AbortController, readonly string[]>>(new Map());
  const inFlightIdsRef = useRef<Set<string>>(new Set());
  const autoRetriedRef = useRef<Set<string>>(new Set());

  const statusFor = (imageId: string): { readonly status: TileStatus; readonly url?: string } => {
    const cached = chatPreviewImageUrlCache.getImage(ownerEpoch, actionId, imageId);
    if (cached !== undefined) return { status: 'ready', url: cached.url };
    return { status: statuses[imageId] ?? 'loading' };
  };
  const loading = expanded && uniqueImageIds.some((id) => statusFor(id).status === 'loading');
  const failedIds = expanded ? uniqueImageIds.filter((id) => {
    const status = statusFor(id).status;
    return status === 'unavailable' || status === 'error';
  }) : [];

  // At most one live-success announcement, never repeated on same-result polls
  // or URL renewal. This is a render-time state adjustment, not an effect.
  const [live, setLive] = useState<LiveState>({
    scope,
    pending: false,
    lastLoadedIdentity: null,
    announcedIdentity: null,
    message: '',
  });
  let nextLive = live;
  if (nextLive.scope !== scope) {
    nextLive = {
      scope,
      pending: false,
      lastLoadedIdentity: null,
      announcedIdentity: null,
      message: '',
    };
  }
  if (result !== null && !(result.phase === 'loading' && result.stateVersion === 0)) {
    if (resultLoaded && resultIdentity !== null) {
      const changedResult = nextLive.lastLoadedIdentity !== null
        && nextLive.lastLoadedIdentity !== resultIdentity;
      const firstLiveResult = nextLive.lastLoadedIdentity === null && liveResultEligible;
      const shouldAnnounce = (nextLive.pending || changedResult || firstLiveResult)
        && nextLive.announcedIdentity !== resultIdentity;
      if (nextLive.pending || nextLive.lastLoadedIdentity !== resultIdentity || shouldAnnounce) {
        nextLive = {
          ...nextLive,
          pending: false,
          lastLoadedIdentity: resultIdentity,
          ...(shouldAnnounce
            ? {
                announcedIdentity: resultIdentity,
                message: 'Try-on result loaded. Proposed garments collapsed.',
              }
            : {}),
        };
      }
    } else if (result.phase !== 'complete' || !resultImagePresent || resultImageError) {
      if (!nextLive.pending) nextLive = { ...nextLive, pending: true };
    }
  }
  if (nextLive !== live) setLive(nextLive);

  useEffect(() => {
    retainChatPreviewImageCache();
    return () => { releaseChatPreviewImageCache(); };
  }, []);

  // Scope changes and unmount abort all requests and drop this action's map
  // entries. The last preview unmount clears the whole map in release above.
  useEffect(() => {
    const autoRetried = autoRetriedRef.current;
    const controllers = controllersRef.current;
    const inFlight = inFlightIdsRef.current;
    autoRetried.clear();
    return () => {
      for (const controller of controllers.keys()) controller.abort();
      controllers.clear();
      inFlight.clear();
      autoRetried.clear();
      chatPreviewImageUrlCache.clearAction(ownerEpoch, actionId);
    };
  }, [actionId, ownerEpoch, scope]);

  const abortAllRequests = useCallback((): void => {
    for (const controller of controllersRef.current.keys()) controller.abort();
    controllersRef.current.clear();
    inFlightIdsRef.current.clear();
  }, []);

  const requestBatch = useCallback(async (requestedIds: readonly string[]): Promise<void> => {
    const ids = [...new Set(requestedIds)].filter((id) => !inFlightIdsRef.current.has(id));
    if (ids.length === 0) return;
    for (const id of ids) inFlightIdsRef.current.add(id);
    setTileStatus((previous) => {
      const byId: Record<string, Exclude<TileStatus, 'ready'>> = previous.scope === scope
        ? { ...previous.byId }
        : {};
      for (const id of ids) byId[id] = 'loading';
      return { scope, byId };
    });

    if (previewResolver === null) {
      for (const id of ids) inFlightIdsRef.current.delete(id);
      setTileStatus((previous) => {
        const byId = previous.scope === scope ? { ...previous.byId } : {};
        for (const id of ids) byId[id] = 'unavailable';
        return { scope, byId };
      });
      return;
    }

    const controller = new AbortController();
    controllersRef.current.set(controller, ids);
    const startedAt = chatPreviewImageUrlCache.now();
    try {
      const lookup = await previewResolver.resolvePreviewUrls(ids, { signal: controller.signal });
      if (controller.signal.aborted) return;
      setTileStatus((previous) => {
        if (previous.scope !== scope) return previous;
        const byId: Record<string, Exclude<TileStatus, 'ready'>> = { ...previous.byId };
        for (const id of ids) {
          const resolved = lookup.get(id);
          if (resolved !== undefined && resolved.status === 'ok') {
            chatPreviewImageUrlCache.set(ownerEpoch, actionId, id, resolved.rendition, resolved.url, startedAt);
            delete byId[id];
          } else {
            chatPreviewImageUrlCache.deleteImage(ownerEpoch, actionId, id);
            byId[id] = 'unavailable';
          }
        }
        return { scope, byId };
      });
    } catch {
      if (controller.signal.aborted) return;
      setTileStatus((previous) => {
        if (previous.scope !== scope) return previous;
        const byId: Record<string, Exclude<TileStatus, 'ready'>> = { ...previous.byId };
        for (const id of ids) {
          chatPreviewImageUrlCache.deleteImage(ownerEpoch, actionId, id);
          byId[id] = 'unavailable';
        }
        return { scope, byId };
      });
    } finally {
      controllersRef.current.delete(controller);
      for (const id of ids) inFlightIdsRef.current.delete(id);
    }
  }, [actionId, ownerEpoch, previewResolver, scope]);

  // Only a visible, expanded preview resolves. A default-collapsed Complete
  // card performs no request; collapsing aborts in-flight work.
  useEffect(() => {
    if (!expanded) return undefined;
    let active = true;
    const missing = uniqueImageIds.filter((id) => (
      chatPreviewImageUrlCache.getImage(ownerEpoch, actionId, id) === undefined
      && !inFlightIdsRef.current.has(id)
    ));
    if (missing.length > 0) {
      for (const id of missing) autoRetriedRef.current.delete(id);
      queueMicrotask(() => { if (active) void requestBatch(missing); });
    }
    return () => {
      active = false;
      abortAllRequests();
    };
  }, [abortAllRequests, actionId, expanded, ownerEpoch, requestBatch, scope, uniqueImageIds]);

  // Visible/focus/online/visibility refreshes only missing/expired/failed ids;
  // valid unexpired URLs are never re-signed on focus or ordinary renders.
  useEffect(() => {
    if (!expanded) return undefined;
    const refreshVisible = (): void => {
      if (document.visibilityState === 'hidden') return;
      const refreshIds = uniqueImageIds.filter((id) => (
        chatPreviewImageUrlCache.getImage(ownerEpoch, actionId, id) === undefined
        && !inFlightIdsRef.current.has(id)
      ));
      if (refreshIds.length === 0) return;
      for (const id of refreshIds) autoRetriedRef.current.delete(id);
      void requestBatch(refreshIds);
    };
    window.addEventListener('focus', refreshVisible);
    window.addEventListener('online', refreshVisible);
    const onVisibility = (): void => {
      if (document.visibilityState === 'visible') refreshVisible();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('focus', refreshVisible);
      window.removeEventListener('online', refreshVisible);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [actionId, expanded, ownerEpoch, requestBatch, uniqueImageIds]);

  const onImageError = (imageId: string, failedUrl: string): void => {
    const cached = chatPreviewImageUrlCache.getImage(ownerEpoch, actionId, imageId);
    if (cached === undefined || cached.url !== failedUrl) return;
    chatPreviewImageUrlCache.deleteImage(ownerEpoch, actionId, imageId);
    if (autoRetriedRef.current.has(imageId)) {
      setTileStatus((previous) => {
        if (previous.scope !== scope) return previous;
        return { scope, byId: { ...previous.byId, [imageId]: 'error' } };
      });
      return;
    }
    // One forced re-sign per id per visible retry cycle; no loop.
    autoRetriedRef.current.add(imageId);
    void requestBatch([imageId]);
  };

  const retry = (): void => {
    if (failedIds.length === 0) return;
    for (const id of failedIds) autoRetriedRef.current.delete(id);
    void requestBatch(failedIds);
  };

  const toggle = (): void => {
    if (!resultLoaded || resultIdentity === null) return;
    setManual({ identity: resultIdentity, expanded: !expanded });
  };

  const statusMessage = loading ? 'Loading proposed garment images…' : nextLive.message;

  return (
    <section
      data-slot="stylist-proposed-garments"
      aria-label="Proposed garments"
      className="flex min-w-0 flex-col gap-2"
    >
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <p data-slot="stylist-proposed-garments-title" className="text-muted-foreground text-xs font-medium">
          Proposed garments
        </p>
        {resultLoaded && resultIdentity !== null ? (
          <button
            type="button"
            data-slot="stylist-proposed-garments-disclosure"
            aria-expanded={expanded}
            aria-controls={regionId}
            onClick={toggle}
            className="focus-visible:ring-ring min-h-11 min-w-11 rounded-md px-2 text-xs font-medium underline underline-offset-2 focus-visible:ring-2 focus-visible:outline-none"
          >
            {expanded ? `Hide proposed garments (${items.length})` : `Show proposed garments (${items.length})`}
          </button>
        ) : null}
      </div>
      <div
        id={regionId}
        data-slot="stylist-proposed-garments-region"
        aria-busy={loading}
        hidden={collapsed}
        className={collapsed ? 'hidden' : 'flex min-w-0 flex-col gap-2'}
      >
        {expanded ? (
          <>
          <div
            data-slot="stylist-proposed-garments-grid"
            className="grid min-w-0 grid-cols-2 gap-2 min-[380px]:grid-cols-3 lg:grid-cols-5"
          >
            {items.map((item, index) => {
              const tile = statusFor(item.image_id);
              const label = accessibleName(index, items.length, item.name);
              const name = item.name.trim() === '' ? 'Wardrobe item' : item.name;
              return (
                <figure
                  key={`${item.item_id}:${index}`}
                  role="group"
                  aria-label={label}
                  data-slot="stylist-proposed-garment-tile"
                  data-item-id={item.item_id}
                  data-image-id={item.image_id}
                  data-state={tile.status}
                  className="m-0 flex min-w-0 flex-col gap-1"
                >
                  <div
                    data-slot="stylist-proposed-garment-frame"
                    className="bg-muted/40 flex aspect-[4/5] w-full min-w-0 items-center justify-center overflow-hidden rounded-md border"
                  >
                    {tile.status === 'ready' && tile.url !== undefined ? (
                      <img
                        data-slot="stylist-proposed-garment-image"
                        src={tile.url}
                        alt={label}
                        loading="lazy"
                        decoding="async"
                        referrerPolicy="no-referrer"
                        className="h-full w-full object-contain"
                        onError={() => { onImageError(item.image_id, tile.url!); }}
                      />
                    ) : tile.status === 'unavailable' || tile.status === 'error' ? (
                      <span
                        data-slot="stylist-proposed-garment-unavailable"
                        className="text-muted-foreground px-1 text-center text-[11px] leading-tight"
                      >
                        Image unavailable
                      </span>
                    ) : (
                      <span
                        aria-hidden="true"
                        data-slot="stylist-proposed-garment-loading"
                        className="border-muted-foreground/30 size-5 animate-spin rounded-full border-2 border-t-transparent motion-reduce:animate-none"
                      />
                    )}
                  </div>
                  <figcaption
                    data-slot="stylist-proposed-garment-caption"
                    className="text-xs break-words"
                  >
                    {name}
                  </figcaption>
                </figure>
              );
            })}
          </div>
          {failedIds.length > 0 ? (
            <div className="flex min-w-0">
              <Button
                type="button"
                size="sm"
                variant="outline"
                data-slot="stylist-proposed-garments-retry"
                className="min-h-11 min-w-11"
                onClick={retry}
              >
                Retry
              </Button>
            </div>
          ) : null}
          </>
        ) : null}
      </div>
      <p
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-slot="stylist-proposed-garments-status"
        className={loading ? 'text-muted-foreground text-xs' : 'sr-only'}
      >
        {statusMessage}
      </p>
    </section>
  );
}
