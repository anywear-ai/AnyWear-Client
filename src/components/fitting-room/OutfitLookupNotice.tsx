import { Alert, AlertDescription } from '@/components/ui/alert';
import { Item, ItemContent, ItemDescription, ItemMedia, ItemTitle } from '@/components/ui/item';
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
    <Alert data-testid="outfit-lookup-hit" role="status">
      <Item variant="muted" className="min-w-0">
        <ItemMedia variant="image">
          {lookImage ? (
            <CachedImage
              src={lookImage.src}
              cacheKey={lookImage.cacheKey}
              alt={`Latest look for ${name}`}
            />
          ) : (
            <span className="text-[10px] text-muted-foreground">No look</span>
          )}
        </ItemMedia>
        <ItemContent className="min-w-0">
          <div data-bounded-title className="min-w-0 flex-1">
            <ItemTitle className="w-full min-w-0">
              <span className="block w-full min-w-0 truncate">{name}</span>
            </ItemTitle>
          </div>
          <ItemDescription>Saved outfit · {records}</ItemDescription>
        </ItemContent>
      </Item>
      <AlertDescription>
        These items already make up a saved outfit. Generating adds another record to it — no new
        outfit is created, and no credit is spent until you press Generate try-on.
      </AlertDescription>
    </Alert>
  );
}
