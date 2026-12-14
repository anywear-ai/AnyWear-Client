import { Button } from '@/components/ui/button';
import type { GetFittingRooms200FittingRoomsItem } from '../../api/model/getFittingRooms200FittingRoomsItem';

interface RoomSwitcherProps {
  /** The list in the Service's order: the default room is first. */
  rooms: GetFittingRooms200FittingRoomsItem[];
  selectedRoomId: string | null;
  onSelect: (roomId: string) => void;
  onCreate: () => void;
  onRename: () => void;
  onDelete: () => void;
  isBusy?: boolean;
}

/**
 * Issue 313 — the room switcher, directly below the page heading.
 *
 * It lists the caller's rooms in the order the Service returns them (`isDefault`
 * first) and switching only changes which `fitting_room_id` the page reads: it
 * writes no row, stages nothing and clears nothing. `New room`, `Rename` and
 * `Delete` sit beside it because all three act on the room that is open.
 */
export default function RoomSwitcher({
  rooms,
  selectedRoomId,
  onSelect,
  onCreate,
  onRename,
  onDelete,
  isBusy = false,
}: RoomSwitcherProps) {
  const hasRooms = rooms.length > 0;

  return (
    <div className="rounded-xl border border-border bg-background p-3 shadow-sm sm:p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          role="group"
          aria-label="Fitting rooms"
          className="flex flex-wrap items-center gap-1.5"
        >
          {rooms.map((room) => {
            const isSelected = room.id === selectedRoomId;
            return (
              <Button
                key={room.id}
                type="button"
                onClick={() => onSelect(room.id)}
                aria-pressed={isSelected}
                className={`rounded-full px-3 py-1 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 ${
                  isSelected ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground hover:bg-muted'
                }`}
              >
                {room.name}
                <span className="ml-1 text-xs font-normal opacity-80">{room.itemCount}</span>
              </Button>
            );
          })}
          {!hasRooms && <p className="text-sm text-muted-foreground">No room yet. The next read creates a default one.</p>}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            onClick={onCreate}
            disabled={isBusy}
            className="rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-primary hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
          >
            New room
          </Button>
          <Button
            type="button"
            onClick={onRename}
            disabled={isBusy || !selectedRoomId}
            className="rounded-md bg-muted px-3 py-1.5 text-xs font-medium text-muted-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
          >
            Rename
          </Button>
          <Button
            type="button"
            onClick={onDelete}
            disabled={isBusy || !selectedRoomId}
            className="rounded-md bg-destructive/10 px-3 py-1.5 text-xs font-medium text-destructive hover:bg-destructive/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-destructive disabled:cursor-not-allowed disabled:opacity-50"
          >
            Delete
          </Button>
        </div>
      </div>
    </div>
  );
}
