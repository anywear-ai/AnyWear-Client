import CachedImage from '../CachedImage';
import { getOutfitLookImage } from '../../lib/image-utils';
import type { GetOutfitsLookup200Outfit } from '../../api/model/getOutfitsLookup200Outfit';

interface OutfitLookupNoticeProps {
  /** The outfit the Service matched for the selected items, or null for no match. */
  outfit: GetOutfitsLookup200Outfit | null;
  /** True while the lookup is still running; the notice states nothing until it answers. */
  isLoading: boolean;
}

/**
 * Issue 335/350 — the selected set already has an outfit.
 *
 * `GET /outfits/lookup` is read-only and charges nothing, so this notice can show
 * what the user already owns *before* `Generate try-on` spends a credit: the
 * outfit's name, its latest completed look and how many try-on records it already
 * has. Pressing `Generate try-on` then appends a record to this outfit instead of
 * creating a second card for the same combination.
 *
 * It renders nothing on a miss and nothing while the lookup is running, so the
 * page never flashes a stale match over a newer selection.
 */
export default function OutfitLookupNotice({ outfit, isLoading }: OutfitLookupNoticeProps) {
  if (isLoading || !outfit) return null;

  const lookImage = getOutfitLookImage(outfit.look);
  const recordCount = outfit.generationCount ?? 0;
  const records = recordCount === 1 ? '1 try-on record' : `${recordCount} try-on records`;
  const name = outfit.name || 'This outfit';

  return (
    <div
      data-testid="outfit-lookup-hit"
      role="status"
      className="rounded-lg border border-primary bg-background/70 p-3"
    >
      <div className="flex items-center gap-3">
        {lookImage ? (
          <CachedImage
            src={lookImage.src}
            cacheKey={lookImage.cacheKey}
            alt={`Latest look for ${name}`}
            className="h-12 w-12 flex-shrink-0 rounded-lg object-cover"
          />
        ) : (
          <div className="flex h-12 w-12 flex-shrink-0 items-center justify-center rounded-lg bg-muted text-[10px] text-muted-foreground">
            No look
          </div>
        )}
        <div className="min-w-0">
          <p className="truncate text-sm font-medium text-foreground">{name}</p>
          <p className="text-xs text-muted-foreground">
            Saved outfit · {records}
          </p>
        </div>
      </div>
      <p className="mt-2 text-xs text-muted-foreground">
        These items already make up a saved outfit. Generating adds another record to it — no new
        outfit is created, and no credit is spent until you press Generate try-on.
      </p>
    </div>
  );
}
