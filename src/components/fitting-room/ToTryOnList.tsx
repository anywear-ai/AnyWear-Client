import { Check } from 'lucide-react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/mobile/TouchButton';
import { Card, CardContent } from '@/components/ui/card';
import { Collapsible, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Item, ItemContent, ItemDescription, ItemMedia, ItemTitle } from '@/components/ui/item';
import CachedImage from '../CachedImage';
import { getPrimaryImageRendition } from '../../lib/image-utils';
import type { GetFittingRoomsFittingRoomId200ItemsItem } from '../../api/model/getFittingRoomsFittingRoomId200ItemsItem';

/**
 * The number of pieces one try-on accepts. The staging area itself has no cap:
 * a room keeps every candidate, and only the ticked subset is bounded, which is
 * why the counter reads `N / 5` over the selection rather than the list.
 */
export const MAX_TICKED_ITEMS = 5;

interface ToTryOnListProps {
  /** Every staged member of the open room, archived ones included. */
  items: GetFittingRoomsFittingRoomId200ItemsItem[];
  /** The ticked subset — client view state, never persisted. */
  selectedIds: string[];
  onToggle: (itemId: string) => void;
  onRemove: (itemId: string) => void;
  isRemoving?: boolean;
  /** The empty state's guidance; desktop keeps the Wardrobe-above copy. */
  emptyMessage?: string;
}

function itemLabel(item: GetFittingRoomsFittingRoomId200ItemsItem): string {
  return item.name || item.category || 'wardrobe item';
}

/**
 * Issue 313 — the room's `To try on` area. Issue 351 made each row's tile the
 * control, using the base-photo picker's own convention.
 *
 * Staged rows are the room's own members: they survive a compose attempt, they
 * keep an archived piece visible with its badge instead of silently shrinking the
 * list, and each one can be unticked or removed. The counter names the selection
 * bound, so a sixth tick is explained before it is refused.
 *
 * The tiles form a toggle button group, never `role="radio"`: up to five of an
 * unlimited staged set can be pressed at once. `Remove` is a separate sibling
 * button, so taking a piece out of the room stays distinguishable from
 * un-choosing it for this try-on, and an archived piece keeps its badge, gets a
 * disabled tile and keeps `Remove` enabled.
 */
export default function ToTryOnList({
  items,
  selectedIds,
  onToggle,
  onRemove,
  isRemoving = false,
  emptyMessage = 'Nothing is staged yet. Click pieces in Wardrobe above to keep them here for this room.',
}: ToTryOnListProps) {
  const counter = `${Math.min(selectedIds.length, MAX_TICKED_ITEMS)} / ${MAX_TICKED_ITEMS}`;

  if (items.length === 0) {
    return (
      <Card>
        <CardContent>
          <div className="text-center">
            <p className="text-sm text-muted-foreground">
              {emptyMessage}
            </p>
          </div>
        </CardContent>
      </Card>
    );
  }

  return (
    <div role="group" aria-label="Staged pieces">
      <p aria-live="polite" className="mb-2 text-xs font-medium text-muted-foreground">
        {selectedIds.length} of {MAX_TICKED_ITEMS} selected
        <span data-testid="to-try-on-counter" className="ml-2">
          <Badge variant="secondary">{counter}</Badge>
        </span>
      </p>
      {/* A single minmax(0,1fr) grid track gives every row a definite width, so
          a long unbroken name cannot inflate the page's intrinsic min-content
          width through this list's flex chain. */}
      <ul data-testid="to-try-on-list" className="grid grid-cols-1 gap-2">
        {items.map((item) => {
          const label = itemLabel(item);
          const isArchived = (item.archivedAt ?? null) !== null;
          const isSelected = selectedIds.includes(item.id);
          const tileImage = getPrimaryImageRendition(item.images, 'thumb');
          return (
            <li key={item.id} data-testid="to-try-on-row" className="flex flex-wrap items-center gap-3">
              <div className="min-w-0 flex-1">
                <Collapsible>
                  <CollapsibleTrigger
                    nativeButton={false}
                    disabled={isArchived}
                    render={(
                      <Item
                        variant={isSelected ? 'muted' : 'outline'}
                        aria-pressed={isSelected}
                        aria-label={`${isSelected ? 'Selected' : 'Select'} ${label}`}
                        onClick={() => {
                          if (!isArchived) onToggle(item.id);
                        }}
                      />
                    )}
                  >
                    <ItemMedia variant="image">
                      {tileImage ? (
                        <CachedImage
                          src={tileImage.src}
                          cacheKey={tileImage.cacheKey}
                          alt=""
                        />
                      ) : (
                        <span className="text-[10px] text-muted-foreground">No Image</span>
                      )}
                    </ItemMedia>
                    <ItemContent className="min-w-0">
                      <div data-bounded-title className="min-w-0 flex-1">
                        <ItemTitle className="w-full min-w-0">
                          <span className="block w-full min-w-0 truncate">{label}</span>
                        </ItemTitle>
                      </div>
                      {isArchived && (
                        <ItemDescription>
                          Restore this piece in the Storage Box to try it on again.
                        </ItemDescription>
                      )}
                    </ItemContent>
                    {(isArchived || isSelected) && (
                      <span className="flex shrink-0 flex-wrap items-center justify-end gap-1">
                        {isArchived && (
                          <span data-testid="to-try-on-archived">
                            <Badge variant="secondary">Archived</Badge>
                          </span>
                        )}
                        {isSelected && (
                          <Badge>
                            <Check aria-hidden="true" />
                            Selected
                          </Badge>
                        )}
                      </span>
                    )}
                  </CollapsibleTrigger>
                </Collapsible>
              </div>

              <Button
                type="button"
                variant="destructive"
                size="sm"
                onClick={() => onRemove(item.id)}
                disabled={isRemoving}
                aria-label={`Remove ${label} from try on`}
              >
                Remove
              </Button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
