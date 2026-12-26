import { useCallback, useSyncExternalStore } from 'react';

import {
  getVtoOutcomeSnapshot,
  subscribeVtoOutcome,
  type VtoOutcomeSnapshot,
} from '../../lib/chat/vto-outcome-store';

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
export default function VtoOutcomePanel({ effectId }: { readonly effectId: string }) {
  const subscribe = useCallback(
    (listener: () => void) => subscribeVtoOutcome(effectId, listener),
    [effectId],
  );
  const getSnapshot = useCallback(() => getVtoOutcomeSnapshot(effectId), [effectId]);
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  return (
    <div
      data-slot="stylist-vto-outcome"
      data-phase={snapshot.phase}
      data-state-version={snapshot.stateVersion}
      className="flex min-w-0 flex-col gap-2"
    >
      {snapshot.phase === 'complete' ? (
        snapshot.imageUrl === null ? (
          <p className="text-sm" data-slot="stylist-vto-outcome-text">
            The try-on is complete, but its image is unavailable right now. Return to this chat or reload it to check again.
          </p>
        ) : (
          <img
            data-slot="stylist-vto-result-image"
            data-image-id={snapshot.imageId ?? undefined}
            src={snapshot.imageUrl}
            alt="Virtual try-on result"
            loading="lazy"
            referrerPolicy="no-referrer"
            className="max-h-80 w-full rounded-lg object-contain"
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
