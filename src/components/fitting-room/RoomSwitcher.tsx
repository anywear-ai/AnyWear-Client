import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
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
    <Card>
      <CardContent>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div
            role="group"
            aria-label="Fitting rooms"
            className="flex flex-wrap items-center gap-2"
          >
          {rooms.map((room) => {
            const isSelected = room.id === selectedRoomId;
            return (
              <Button
                key={room.id}
                type="button"
                variant={isSelected ? 'default' : 'outline'}
                size="sm"
                onClick={() => onSelect(room.id)}
                aria-pressed={isSelected}
              >
                {room.name}
                <span className="text-xs opacity-80">{room.itemCount}</span>
              </Button>
            );
          })}
          {!hasRooms && <p className="text-sm text-muted-foreground">No room yet. The next read creates a default one.</p>}
          </div>

          <div className="flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" onClick={onCreate} disabled={isBusy}>
            New room
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onRename}
            disabled={isBusy || !selectedRoomId}
          >
            Rename
          </Button>
          <Button
            type="button"
            variant="destructive"
            size="sm"
            onClick={onDelete}
            disabled={isBusy || !selectedRoomId}
          >
            Delete
          </Button>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}
