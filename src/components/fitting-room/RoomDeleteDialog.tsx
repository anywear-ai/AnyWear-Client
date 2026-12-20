import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/mobile/TouchButton';
import { AppDialog } from '@/mobile/ResponsiveOverlay';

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
    <AppDialog
      open={isOpen}
      onOpenChange={(open) => { if (!open) cancel(); }}
      title={(
        <span className="block max-w-full break-words text-left [overflow-wrap:anywhere]">
          {`Delete ${roomName || 'this room'}?`}
        </span>
      )}
      description="The room and the pieces staged in it are removed. The pieces stay in your wardrobe, and your other rooms are untouched. This cannot be undone."
      footer={(
        <>
          <Button variant="outline" onClick={cancel} disabled={isSubmitting}>
            Cancel
          </Button>
          <Button variant="destructive" onClick={onConfirm} disabled={isSubmitting}>
            {isSubmitting ? 'Deleting...' : 'Delete room'}
          </Button>
        </>
      )}
    >
        {errorMessage && (
          <Alert variant="destructive">
            <AlertDescription>{errorMessage}</AlertDescription>
          </Alert>
        )}
    </AppDialog>
  );
}
