import type { QueryClient } from '@tanstack/react-query';

import type { GetFittingRooms200 } from '@/api/model/getFittingRooms200';
import type { GetFittingRoomsFittingRoomId200 } from '@/api/model/getFittingRoomsFittingRoomId200';
import {
  getGetFittingRoomsFittingRoomIdQueryKey,
  getGetFittingRoomsQueryKey,
} from '@/api/endpoints/fitting-rooms/fitting-rooms';
import { patchAddFromOutfitRoomListSummary } from './addFromOutfit';

/**
 * A stale completion may store only the captured room detail that the response
 * describes. It never creates or patches a list summary and never fetches.
 */
export function cacheAddFromOutfitRoomDetail(
  queryClient: QueryClient,
  capturedRoomId: string,
  updated: GetFittingRoomsFittingRoomId200,
): void {
  queryClient.setQueryData(getGetFittingRoomsFittingRoomIdQueryKey(capturedRoomId), updated);
}

/**
 * Use a still-current ordinary staging response as the authoritative room
 * snapshot: replace the captured detail cache and patch only an existing
 * matching list summary. No query is created, invalidated or fetched here.
 */
export function cacheAddFromOutfitRoomSnapshot(
  queryClient: QueryClient,
  capturedRoomId: string,
  updated: GetFittingRoomsFittingRoomId200,
): void {
  cacheAddFromOutfitRoomDetail(queryClient, capturedRoomId, updated);
  const listKey = getGetFittingRoomsQueryKey();
  const existing = queryClient.getQueryData<GetFittingRooms200>(listKey);
  if (existing === undefined) return;
  const patched = patchAddFromOutfitRoomListSummary(existing, updated);
  if (patched !== undefined && patched !== existing) {
    queryClient.setQueryData(listKey, patched);
  }
}
