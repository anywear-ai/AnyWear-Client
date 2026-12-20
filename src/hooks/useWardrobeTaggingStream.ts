import { useCallback, useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';

import type { GetWardrobe200Item } from '@/api/model/getWardrobe200Item';
import type { GetWardrobeItemsId200 } from '@/api/model/getWardrobeItemsId200';
import type { TaggingStatusResponse } from '@/api/model/taggingStatusResponse';
import { getGetWardrobeItemsIdQueryKey } from '@/api/endpoints/wardrobe/wardrobe';
import { connectSse, type SseConnectionState } from '@/lib/sse';
import { mergeWardrobeStatus } from '@/lib/status-arbitration';

export function isInFlightWardrobeItem(item: GetWardrobe200Item): boolean {
  return item.taggingStatus === 'processing' || item.taggingStatus === 'uploading';
}

function isTerminalTaggingStatus(status: string): boolean {
  return status === 'ready' || status === 'failed';
}

/**
 * The same aggregate wardrobe status stream WardrobePage consumes, for the
 * dedicated Add photo page: one frame advances one item in every cached list
 * only when its version is newer, and a terminal frame schedules one merged
 * list read for the fields a frame does not carry. This is the live tagging
 * authority behind the uploader rows while the page stays open after a batch.
 */
export function useWardrobeTaggingStream({
  items,
  refetch,
  notifyStreamState,
}: {
  items: GetWardrobe200Item[];
  refetch: () => Promise<unknown>;
  notifyStreamState: (state: SseConnectionState) => void;
}): void {
  const queryClient = useQueryClient();
  const lastTerminalReadVersion = useRef(new Map<string, number>());

  const applyStatusFrame = useCallback((frame: TaggingStatusResponse) => {
    let advanced = false;

    queryClient.setQueriesData<GetWardrobe200Item[]>({ queryKey: ['/wardrobe'] }, (cached) => {
      if (!Array.isArray(cached)) return cached;
      let changed = false;
      const next = cached.map((item) => {
        if (item.id !== frame.item_id) return item;
        if (frame.state_version > item.taggingStateVersion) advanced = true;
        const merged = mergeWardrobeStatus(item, frame);
        if (merged !== item) changed = true;
        return merged;
      });
      return changed ? next : cached;
    });

    // A phone Item Details read lives under its own key rather than the list,
    // so the same aggregate frame also advances that cached detail.
    queryClient.setQueryData<GetWardrobeItemsId200 | undefined>(
      getGetWardrobeItemsIdQueryKey(frame.item_id),
      (cached) => {
        if (cached === undefined) return cached;
        if (frame.state_version > cached.taggingStateVersion) advanced = true;
        const merged = mergeWardrobeStatus(cached, frame);
        return merged === cached ? cached : merged;
      },
    );

    if (!advanced || !isTerminalTaggingStatus(frame.tagging_status)) return;
    const scheduled = lastTerminalReadVersion.current.get(frame.item_id);
    if (scheduled !== undefined && frame.state_version <= scheduled) return;
    lastTerminalReadVersion.current.set(frame.item_id, frame.state_version);
    void refetch();
  }, [queryClient, refetch]);

  const hasInFlightItem = items.some(isInFlightWardrobeItem);

  useEffect(() => {
    if (!hasInFlightItem) return;
    const connection = connectSse<TaggingStatusResponse>(
      '/wardrobe/status/stream',
      applyStatusFrame,
      {
        eventName: 'status',
        onStateChange: notifyStreamState,
      },
    );
    return () => {
      connection.close();
    };
  }, [hasInFlightItem, applyStatusFrame, notifyStreamState]);
}
