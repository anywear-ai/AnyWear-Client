import type { ReactNode } from 'react';
import { TriangleAlert } from 'lucide-react';

import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/mobile/TouchButton';
import { Card, CardContent } from '@/components/ui/card';
import { Item, ItemContent, ItemDescription, ItemMedia, ItemTitle } from '@/components/ui/item';
import { Label } from '@/components/ui/label';
import {
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { TrackedSelect as Select } from '@/mobile/TrackedSelect';
import CachedImage from '../CachedImage';
import { getPrimaryImageRendition } from '../../lib/image-utils';
import type { GetFittingRooms200FittingRoomsItem } from '../../api/model/getFittingRooms200FittingRoomsItem';
import type { GetFittingRoomsFittingRoomId200 } from '../../api/model/getFittingRoomsFittingRoomId200';
import type { GetFittingRoomsFittingRoomId200ItemsItem } from '../../api/model/getFittingRoomsFittingRoomId200ItemsItem';

interface FittingRoomsLandingProps {
  /** The room list read's summaries, in the Service's order. */
  rooms: GetFittingRooms200FittingRoomsItem[];
  /** The selected room's id after the existing fallback to the first room. */
  activeRoomId: string | null;
  /** The selected room's detail, only when it belongs to `activeRoomId`. */
  room: GetFittingRoomsFittingRoomId200 | null;
  isRoomsLoading: boolean;
  isRoomsError: boolean;
  isRoomLoading: boolean;
  isRoomError: boolean;
  onSelectRoom: (roomId: string) => void;
  /** Existing generation-submit/create guards that hold room switching. */
  switchLocked?: boolean;
  onNewRoom: () => void;
  isNewRoomDisabled?: boolean;
  /** The phone page-owned inline form; desktop uses its RoomNameDialog instead. */
  createForm?: ReactNode;
  onStartTryOn: () => void;
  /** Existing generation-submit/create guards that hold the start action. */
  startLocked?: boolean;
  /** Passive route notices and other non-interactive feedback. */
  children?: ReactNode;
}

function wordedItemCount(count: number): string {
  return `${count} ${count === 1 ? 'item' : 'items'}`;
}

function itemLabel(item: GetFittingRoomsFittingRoomId200ItemsItem): string {
  return item.name || item.category || 'wardrobe item';
}

function ErrorAlertText({ children }: { children: ReactNode }) {
  return (
    <span className="flex min-w-0 items-start gap-2">
      <TriangleAlert aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
      <span className="min-w-0 break-words [overflow-wrap:anywhere]">{children}</span>
    </span>
  );
}

/**
 * The shared read-only Fitting Rooms landing.
 *
 * The official single-select room switcher is the first interactive control,
 * followed only by `New room`, `Start try-on` and the selected room's read-only
 * clothes. The page owns no read and no write of its own: both widths pass in
 * the existing room list, room detail and create flow, and the landing never
 * offers staging, rename, delete, history or result actions.
 */
export default function FittingRoomsLanding({
  rooms,
  activeRoomId,
  room,
  isRoomsLoading,
  isRoomsError,
  isRoomLoading,
  isRoomError,
  onSelectRoom,
  switchLocked = false,
  onNewRoom,
  isNewRoomDisabled = false,
  createForm,
  onStartTryOn,
  startLocked = false,
  children,
}: FittingRoomsLandingProps) {
  const selectedRoom = room !== null && room.id === activeRoomId ? room : null;
  const activeSummary = rooms.find((entry) => entry.id === activeRoomId) ?? null;
  const roomName = selectedRoom?.name ?? activeSummary?.name ?? null;
  const itemCount = selectedRoom?.itemCount ?? activeSummary?.itemCount ?? 0;
  const hasRoom = activeRoomId !== null;
  const roomsUnavailable = isRoomsLoading || isRoomsError;
  const switcherDisabled = roomsUnavailable || !hasRoom || switchLocked;
  const startDisabled = roomsUnavailable
    || !hasRoom
    || isRoomLoading
    || isRoomError
    || selectedRoom === null
    || startLocked;
  const roomless = !hasRoom && !isRoomsLoading && !isRoomsError;
  const roomHeading = roomName ?? (roomless ? 'No fitting room yet' : 'Loading fitting room…');
  const clothesBusy = isRoomLoading && selectedRoom === null;

  return (
    <div className="mx-auto flex w-full max-w-4xl min-w-0 flex-col gap-4">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-foreground">Fitting Rooms</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Choose a fitting room to see its clothes, then start a try-on.
        </p>
      </div>

      <Card>
        <CardContent className="flex min-w-0 flex-col gap-3">
          <div className="flex min-w-0 items-start gap-2">
            <div className="min-w-0 flex-1">
              <Label htmlFor="fitting-room-switcher" className="mb-1 block">
                Fitting room
              </Label>
              <Select
                value={activeRoomId}
                items={rooms.map((entry) => ({ value: entry.id, label: entry.name }))}
                onValueChange={(next) => {
                  if (typeof next === 'string') onSelectRoom(next);
                }}
                disabled={switcherDisabled}
              >
                <SelectTrigger
                  id="fitting-room-switcher"
                  aria-label={roomName === null ? 'Fitting room' : `Fitting room: ${roomName}`}
                  className="h-auto! min-h-11 w-full min-w-0 max-w-full py-2 text-left whitespace-normal! *:data-[slot=select-value]:min-w-0 *:data-[slot=select-value]:whitespace-normal! *:data-[slot=select-value]:break-words"
                >
                  <SelectValue
                    placeholder={isRoomsLoading ? 'Loading fitting rooms…' : roomless ? 'No fitting rooms yet' : 'Select a fitting room'}
                    className="line-clamp-none! min-w-0 whitespace-normal break-words [overflow-wrap:anywhere]"
                  />
                </SelectTrigger>
                <SelectContent className="max-w-[calc(100vw-2rem)]">
                  {rooms.map((entry) => (
                    <SelectItem
                      key={entry.id}
                      value={entry.id}
                      className="min-h-11 w-full items-start py-2 [&>div]:min-w-0 [&>div]:whitespace-normal [&>div]:shrink"
                    >
                      <span className="block min-w-0 whitespace-normal break-words text-left [overflow-wrap:anywhere]">
                        {entry.name}
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <Button
              type="button"
              className="mt-[1.375rem] min-h-11 shrink-0"
              onClick={onNewRoom}
              disabled={isNewRoomDisabled}
            >
              New room
            </Button>
          </div>
          {createForm}
        </CardContent>
      </Card>

      {isRoomsError && (
        <Alert variant="destructive">
          <AlertDescription>
            <ErrorAlertText>Your fitting rooms could not be loaded. Reload the app to try again.</ErrorAlertText>
          </AlertDescription>
        </Alert>
      )}

      {isRoomError && (
        <Alert variant="destructive">
          <AlertDescription>
            <ErrorAlertText>This fitting room could not be loaded. Reload the app to try again.</ErrorAlertText>
          </AlertDescription>
        </Alert>
      )}

      {children}

      <Card aria-busy={clothesBusy || undefined}>
        <CardContent>
          <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <h2
                data-testid="active-room-name"
                className="min-w-0 whitespace-normal break-words text-lg font-semibold text-foreground [overflow-wrap:anywhere]"
              >
                {roomHeading}
              </h2>
              <p data-testid="active-room-count" className="mt-1 text-sm text-muted-foreground">
                {wordedItemCount(itemCount)}
              </p>
            </div>
            <Button
              type="button"
              className="min-h-11 shrink-0"
              onClick={onStartTryOn}
              disabled={startDisabled}
            >
              Start try-on
            </Button>
          </div>
        </CardContent>
      </Card>

      <section aria-labelledby="fitting-room-clothes-heading" aria-busy={clothesBusy || undefined}>
        <Card>
          <CardContent>
            <h2 id="fitting-room-clothes-heading" className="mb-3 text-lg font-semibold text-foreground">
              Clothes in this room
            </h2>
            {roomless ? (
              <p data-testid="roomless-state" className="text-sm text-muted-foreground">
                Create a fitting room to see its clothes.
              </p>
            ) : isRoomError ? (
              <p className="text-sm text-muted-foreground">The clothes in this room are unavailable.</p>
            ) : clothesBusy ? (
              <div data-testid="room-clothes-loading" className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4">
                {[1, 2, 3, 4].map((index) => (
                  <Skeleton key={index}><span className="block aspect-[4/5]" /></Skeleton>
                ))}
              </div>
            ) : selectedRoom === null ? (
              <p className="text-sm text-muted-foreground">
                {isRoomsLoading ? 'Loading fitting rooms…' : 'No clothes to show yet.'}
              </p>
            ) : selectedRoom.items.length === 0 ? (
              <p data-testid="room-clothes-empty" className="text-sm text-muted-foreground">
                No clothes in this room yet.
              </p>
            ) : (
              <ul
                data-testid="room-clothes-grid"
                aria-label="Clothes in this room"
                className="grid min-w-0 grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4"
              >
                {selectedRoom.items.map((item) => {
                  const label = itemLabel(item);
                  const image = getPrimaryImageRendition(item.images, 'thumb');
                  const archived = item.archivedAt !== null;
                  return (
                    <li key={item.id} data-testid="room-clothes-item" className="min-w-0">
                      <Item variant="outline" className="h-full min-w-0">
                        <ItemMedia variant="image">
                          {image ? (
                            <CachedImage src={image.src} cacheKey={image.cacheKey} alt="" />
                          ) : (
                            <span className="text-[10px] text-muted-foreground">No Image</span>
                          )}
                        </ItemMedia>
                        <ItemContent className="min-w-0">
                          <ItemTitle className="w-full min-w-0">
                            <span className="block w-full min-w-0 break-words [overflow-wrap:anywhere]">{label}</span>
                          </ItemTitle>
                          <ItemDescription>{item.category}</ItemDescription>
                          {archived && (
                            <span data-testid="room-clothes-archived" className="mt-1 block">
                              <Badge variant="secondary">Archived</Badge>
                            </span>
                          )}
                        </ItemContent>
                      </Item>
                    </li>
                  );
                })}
              </ul>
            )}
          </CardContent>
        </Card>
      </section>
    </div>
  );
}
