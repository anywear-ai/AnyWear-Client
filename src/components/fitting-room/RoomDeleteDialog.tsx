import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';

interface RoomDeleteDialogProps {
  isOpen: boolean;
  roomName?: string | null;
  isSubmitting: boolean;
  errorMessage?: string | null;
  onCancel: () => void;
  onConfirm: () => void;
}

/**
 * Issue 313 — deleting a room asks first.
 *
 * The question states exactly what the delete does: the room and its staged rows
 * go, the pieces stay in the wardrobe, and no other room changes. Nothing is sent
 * until the affirmative is pressed, and the cancel path returns focus to the
 * control that opened it.
 */
export default function RoomDeleteDialog({
  isOpen,
  roomName,
  isSubmitting,
  errorMessage,
  onCancel,
  onConfirm,
}: RoomDeleteDialogProps) {
  function cancel() {
    if (!isSubmitting) onCancel();
  }

  return (
    <Dialog open={isOpen} onOpenChange={(open) => { if (!open) cancel(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Delete {roomName || 'this room'}?</DialogTitle>
          <DialogDescription>
            The room and the pieces staged in it are removed. The pieces stay in your wardrobe, and
            your other rooms are untouched. This cannot be undone.
          </DialogDescription>
        </DialogHeader>

        {errorMessage && (
          <Alert variant="destructive">
            <AlertDescription>{errorMessage}</AlertDescription>
          </Alert>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={cancel} disabled={isSubmitting}>
            Cancel
          </Button>
          <Button variant="destructive" onClick={onConfirm} disabled={isSubmitting}>
            {isSubmitting ? 'Deleting...' : 'Delete room'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
