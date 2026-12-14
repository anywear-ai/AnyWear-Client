import { AlertDialog as AlertDialogPrimitive } from '@base-ui/react/alert-dialog';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogOverlay,
  AlertDialogPortal,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';

interface RoomDeleteDialogProps {
  isOpen: boolean;
  roomName?: string | null;
  isSubmitting: boolean;
  errorMessage?: string | null;
  onCancel: () => void;
  onConfirm: () => void;
}

/**
 * Issue 313 — deleting a room asks first, in the app's own dialog.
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
    <AlertDialog open={isOpen} onOpenChange={(open) => { if (!open) cancel(); }}>
      <AlertDialogPortal>
        {/* AlertDialog suppresses outside presses. Compose its parts to keep
            an idle backdrop click equivalent to Cancel, never to Confirm. */}
        <AlertDialogOverlay className="bg-muted/75" onClick={cancel} />
        <AlertDialogPrimitive.Popup
          data-slot="alert-dialog-content"
          aria-modal="true"
          className="fixed top-1/2 left-1/2 z-50 grid max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 gap-4 overflow-y-auto rounded-xl bg-popover p-4 text-popover-foreground shadow-xl outline-none"
        >
          <AlertDialogTitle className="text-lg font-semibold">
            Delete {roomName || 'this room'}?
          </AlertDialogTitle>
          <AlertDialogDescription>
            The room and the pieces staged in it are removed. The pieces stay in your wardrobe, and
            your other rooms are untouched. This cannot be undone.
          </AlertDialogDescription>

          {errorMessage && (
            <p role="alert" className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">{errorMessage}</p>
          )}

          <AlertDialogFooter>
            <AlertDialogCancel disabled={isSubmitting}>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={onConfirm} disabled={isSubmitting}>
              {isSubmitting ? 'Deleting...' : 'Delete room'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogPrimitive.Popup>
      </AlertDialogPortal>
    </AlertDialog>
  );
}
