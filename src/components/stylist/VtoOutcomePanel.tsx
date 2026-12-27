import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';

import {
  getVtoOutcomeSnapshot,
  subscribeVtoOutcome,
  type VtoOutcomeSnapshot,
} from '../../lib/chat/vto-outcome-store';

/** Local render-time result load state plus the current projected snapshot. */
export interface VtoOutcomeDisplaySnapshot extends VtoOutcomeSnapshot {
  readonly loaded: boolean;
  readonly error: boolean;
}

const STATUS_COPY: Record<Exclude<VtoOutcomeSnapshot['phase'], 'complete' | 'failed'>, string> = {
  loading: 'Checking the try-on status…',
  pending: 'Waiting for AnyWear to start your try-on…',
  processing: 'AnyWear is creating your try-on image…',
  unavailable: 'The try-on status is temporarily unavailable. We will check again while this chat is open.',
  not_found: 'This try-on result is no longer available.',
};

/**
 * Read-time VTO projection inside the same immutable Agent action card.
 *
 * This only displays the Service-owned outcome; it never changes the Agent
 * action state, creates a chat message or triggers a new generation.
 */
export default function VtoOutcomePanel({
  effectId,
  onDisplayChange,
}: {
  readonly effectId: string;
  readonly onDisplayChange?: (display: VtoOutcomeDisplaySnapshot) => void;
}) {
  const subscribe = useCallback(
    (listener: () => void) => subscribeVtoOutcome(effectId, listener),
    [effectId],
  );
  const getSnapshot = useCallback(() => getVtoOutcomeSnapshot(effectId), [effectId]);
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const imageUrl = snapshot.phase === 'complete' && snapshot.imageUrl !== null
    ? snapshot.imageUrl
    : null;
  const [imageResult, setImageResult] = useState<{
    readonly url: string;
    readonly status: 'loaded' | 'error';
  } | null>(null);
  const resultIdentity = snapshot.phase === 'complete' && snapshot.imageUrl !== null
    ? `${effectId}\u0000${snapshot.stateVersion}\u0000${snapshot.imageId ?? ''}`
    : null;
  const [confirmedIdentity, setConfirmedIdentity] = useState<string | null>(null);
  if (confirmedIdentity !== null && resultIdentity !== confirmedIdentity) setConfirmedIdentity(null);
  const markLoaded = (url: string | null): void => {
    if (url === null) return;
    setImageResult((previous) => (
      previous?.url === url && previous.status === 'loaded'
        ? previous
        : { url, status: 'loaded' }
    ));
    if (resultIdentity !== null) setConfirmedIdentity(resultIdentity);
  };
  const markError = (url: string | null): void => {
    if (url === null) return;
    setImageResult((previous) => (
      previous?.url === url && previous.status === 'error'
        ? previous
        : { url, status: 'error' }
    ));
    setConfirmedIdentity(null);
  };
  const urlLoaded = imageUrl !== null && imageResult?.url === imageUrl && imageResult.status === 'loaded';
  const loaded = resultIdentity !== null && (urlLoaded || confirmedIdentity === resultIdentity);
  const error = imageUrl !== null && imageResult?.url === imageUrl && imageResult.status === 'error';

  useEffect(() => {
    onDisplayChange?.({
      ...snapshot,
      loaded,
      error,
    });
  }, [error, loaded, onDisplayChange, snapshot]);

  return (
    <div
      data-slot="stylist-vto-outcome"
      data-phase={snapshot.phase}
      data-state-version={snapshot.stateVersion}
      className="flex min-w-0 flex-col gap-2"
    >
      {snapshot.phase === 'complete' ? (
        snapshot.imageUrl === null || error ? (
          <p className="text-sm" data-slot="stylist-vto-outcome-text">
            The try-on is complete, but its image is unavailable right now. Return to this chat or reload it to check again.
          </p>
        ) : (
          <img
            ref={(image) => {
              if (image !== null && image.complete && image.naturalWidth > 0) markLoaded(imageUrl);
            }}
            data-slot="stylist-vto-result-image"
            data-image-id={snapshot.imageId ?? undefined}
            src={snapshot.imageUrl}
            alt="Virtual try-on result"
            loading="lazy"
            referrerPolicy="no-referrer"
            className="max-h-80 w-full rounded-lg object-contain"
            onLoad={() => { markLoaded(imageUrl); }}
            onError={() => { markError(imageUrl); }}
          />
        )
      ) : (
        <p
          role="status"
          className="text-muted-foreground text-sm"
          data-slot="stylist-vto-outcome-text"
        >
          {snapshot.phase === 'failed'
            ? 'The try-on could not be completed.'
            : STATUS_COPY[snapshot.phase]}
        </p>
      )}
    </div>
  );
}
