import { Button } from '@/components/ui/button';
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
}: ToTryOnListProps) {
  const counter = `${Math.min(selectedIds.length, MAX_TICKED_ITEMS)} / ${MAX_TICKED_ITEMS}`;

  if (items.length === 0) {
    return (
      <div className="rounded-lg border-2 border-dashed border-border bg-muted p-6 text-center">
        <p className="text-sm text-muted-foreground">
          Nothing is staged yet. Click pieces in Wardrobe above to keep them here for this room.
        </p>
      </div>
    );
  }

  return (
    <div role="group" aria-label="Staged pieces">
      <p aria-live="polite" className="mb-2 text-xs font-medium text-muted-foreground">
        {selectedIds.length} of {MAX_TICKED_ITEMS} selected
        <span data-testid="to-try-on-counter" className="ml-2 rounded-full bg-muted px-2 py-0.5 font-semibold text-muted-foreground">
          {counter}
        </span>
      </p>
      <ul data-testid="to-try-on-list" className="divide-y divide-border rounded-lg border border-border">
        {items.map((item) => {
          const label = itemLabel(item);
          const isArchived = (item.archivedAt ?? null) !== null;
          const isSelected = selectedIds.includes(item.id);
          const tileImage = getPrimaryImageRendition(item.images, 'thumb');
          return (
            <li key={item.id} data-testid="to-try-on-row" className="flex flex-wrap items-center gap-3 p-2.5">
              <Button
                type="button"
                onClick={() => onToggle(item.id)}
                disabled={isArchived}
                aria-pressed={isSelected}
                aria-label={`${isSelected ? 'Selected' : 'Select'} ${label}`}
                className={`flex min-w-0 flex-1 items-center gap-3 rounded-lg border p-1.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 ${
                  isSelected
                    ? 'border-primary ring-1 ring-ring'
                    : 'border-border hover:border-border'
                }`}
              >
                <span className="block h-12 w-12 flex-shrink-0 overflow-hidden rounded-md bg-muted">
                  {tileImage ? (
                    <CachedImage
                      src={tileImage.src}
                      cacheKey={tileImage.cacheKey}
                      alt=""
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <span className="flex h-full items-center justify-center text-[10px] text-muted-foreground">No Image</span>
                  )}
                </span>

                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="truncate text-sm font-medium text-foreground">{label}</span>
                    {isArchived && (
                      <span
                        data-testid="to-try-on-archived"
                        className="inline-flex flex-shrink-0 items-center rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground"
                      >
                        Archived
                      </span>
                    )}
                    {isSelected && (
                      <span className="inline-flex flex-shrink-0 items-center gap-1 rounded-full bg-primary px-2 py-0.5 text-xs font-medium text-primary-foreground">
                        <svg
                          aria-hidden="true"
                          className="h-3 w-3"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth={3}
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        >
                          <path d="M5 13l4 4L19 7" />
                        </svg>
                        Selected
                      </span>
                    )}
                  </span>
                  {isArchived && (
                    <span className="mt-0.5 block text-xs text-muted-foreground">
                      Restore this piece in the Storage Box to try it on again.
                    </span>
                  )}
                </span>
              </Button>

              <Button
                type="button"
                onClick={() => onRemove(item.id)}
                disabled={isRemoving}
                aria-label={`Remove ${label} from try on`}
                className="rounded-md bg-background px-2.5 py-1.5 text-xs font-medium text-destructive hover:bg-destructive/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-destructive disabled:cursor-not-allowed disabled:opacity-50"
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
