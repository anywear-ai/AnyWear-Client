import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';

/** The Service's name bound, in UTF-16 code units, after trimming. */
export const ROOM_NAME_MAX_LENGTH = 200;

/** The Service's name for the default room it creates. */
export const DEFAULT_ROOM_NAME = 'Default Fitting Room';

/**
 * What the Service stores for a name-less create **when the caller already owns a
 * room**, i.e. when the created room is not the default. A name-less create
 * therefore never produces a second room labelled as the default one.
 */
export const UNNAMED_ROOM_NAME = 'Untitled Fitting Room';

interface RoomNameDialogProps {
  isOpen: boolean;
  mode: 'create' | 'rename';
  initialName?: string;
  /**
   * The name the Service will store for a create that names nothing. The page
   * decides it from whether the caller owns a room, so the hint always states
   * what will actually be stored rather than one fixed label.
   */
  blankRoomName: string;
  isSubmitting: boolean;
  errorMessage?: string | null;
  onSubmit: (name: string) => void;
  onCancel: () => void;
}

/** Why the submit is held, or null when the typed name is acceptable. */
function nameRefusal(mode: 'create' | 'rename', rawName: string): string | null {
  const name = rawName.trim();
  // A create with no name is not an error: the Service stores the blank-name
  // default this dialog states and returns that row. A rename has to name
  // something, so a blank one is refused on the Client rather than by a round
  // trip that writes nothing.
  if (name.length === 0) {
    return mode === 'create' ? null : `Enter a name of 1 to ${ROOM_NAME_MAX_LENGTH} characters.`;
  }
  if (name.length > ROOM_NAME_MAX_LENGTH) {
    return `A room name is at most ${ROOM_NAME_MAX_LENGTH} characters. Shorten it to save.`;
  }
  return null;
}

/**
 * Issue 313 — create and rename share one dialog. Issue 351 made the blank-name
 * hint state what the Service will actually store.
 *
 * The requirement is the same in both directions (`1..200` UTF-16 code units after
 * trimming), so the submit stays disabled and the requirement is stated before the
 * request instead of letting the Service answer `400`. A create with a blank name
 * is the one asymmetry: it is a valid request whose stored name the caller reads
 * from `blankRoomName`.
 *
 * The typed name starts from `initialName` at mount, so the page remounts it per
 * opening (a `key`) rather than resetting a state it does not own.
 */
export default function RoomNameDialog({
  isOpen,
  mode,
  initialName = '',
  blankRoomName,
  isSubmitting,
  errorMessage,
  onSubmit,
  onCancel,
}: RoomNameDialogProps) {
  const [name, setName] = useState(initialName);

  const refusal = nameRefusal(mode, name);
  const title = mode === 'create' ? 'New fitting room' : 'Rename fitting room';
  const submitLabel = isSubmitting
    ? (mode === 'create' ? 'Creating...' : 'Saving...')
    : (mode === 'create' ? 'Create room' : 'Save name');

  return (
    <Dialog open={isOpen} onOpenChange={(open) => { if (!open && !isSubmitting) onCancel(); }}>
      <DialogContent
        aria-modal="true"
        showCloseButton={false}
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md"
      >
        <DialogTitle className="text-lg font-semibold">{title}</DialogTitle>
        <DialogDescription className="text-xs">
          {mode === 'create'
            ? `Leave the name blank to store it as “${blankRoomName}”. A name is 1 to ${ROOM_NAME_MAX_LENGTH} characters.`
            : `A room name is 1 to ${ROOM_NAME_MAX_LENGTH} characters.`}
        </DialogDescription>
        <div>
          <label htmlFor="room-name-input" className="block text-sm font-medium text-muted-foreground">
            Room name
          </label>
          <Input
            id="room-name-input"
            type="text"
            value={name}
            disabled={isSubmitting}
            onChange={(event) => setName(event.target.value)}
            placeholder={blankRoomName}
            className="mt-1"
          />

          {refusal && (
            <p role="alert" className="mt-2 text-xs text-destructive">{refusal}</p>
          )}
          {errorMessage && (
            <p role="alert" className="mt-2 rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">{errorMessage}</p>
          )}
        </div>
        <DialogFooter>
          <DialogClose disabled={isSubmitting} render={<Button variant="outline" />}>Cancel</DialogClose>
          <Button type="button" onClick={() => onSubmit(name)} disabled={isSubmitting || refusal !== null}>
            {submitLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
