import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/mobile/TouchButton';
import { DialogClose } from '@/components/ui/dialog';
import { AppDialog } from '@/mobile/ResponsiveOverlay';

interface GenerateLookDialogProps {
  isOpen: boolean;
  outfitName?: string | null;
  isSubmitting: boolean;
  errorMessage?: string | null;
  onCancel: () => void;
  onConfirm: () => void;
}

/**
 * The one place a look generation can be started from the Wardrobe.
 *
 * Nothing is requested while this is open; confirming is the first and only
 * action that spends a credit, and it states that cost before the request. Cancel,
 * the backdrop and Escape all close without calling the API.
 */
export default function GenerateLookDialog({
  isOpen,
  outfitName,
  isSubmitting,
  errorMessage,
  onCancel,
  onConfirm,
}: GenerateLookDialogProps) {
  return (
    <AppDialog
      open={isOpen}
      onOpenChange={(open) => { if (!open && !isSubmitting) onCancel(); }}
      title={`Generate a look for ${outfitName || 'this outfit'}?`}
      description="This uses 1 of your daily credits. The Wardrobe shows the result when it is ready."
      footer={(
        <>
          <DialogClose disabled={isSubmitting} render={<Button variant="outline" />}>
            Cancel
          </DialogClose>
          <Button
            type="button"
            onClick={onConfirm}
            disabled={isSubmitting}
          >
            {isSubmitting ? 'Starting...' : 'Generate look (1 credit)'}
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
