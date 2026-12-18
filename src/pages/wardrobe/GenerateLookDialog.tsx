import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/mobile/TouchButton';
import { DialogClose } from '@/components/ui/dialog';
import { AppDialog } from '@/mobile/ResponsiveOverlay';

interface GenerateLookDialogProps {
  isOpen: boolean;
  outfitName?: string | null;
  isSubmitting: boolean;
  errorMessage?: string | null;
  /** True when the confirmation is reopened for the same unresolved request key. */
  isRecovery?: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

/**
 * The one place a look generation can be started from the Wardrobe.
 *
 * Nothing is requested while this is open; confirming is the first and only
 * action that spends a credit, and it states that cost before the request. Cancel,
 * the backdrop and Escape all close without calling the API.
 *
 * The overlay title is fixed and short. The variable outfit name lives in bounded
 * wrapping body copy so a long legacy name can never squeeze the title or the
 * close/action controls.
 */
export default function GenerateLookDialog({
  isOpen,
  outfitName,
  isSubmitting,
  errorMessage,
  isRecovery = false,
  onCancel,
  onConfirm,
}: GenerateLookDialogProps) {
  return (
    <AppDialog
      open={isOpen}
      onOpenChange={(open) => { if (!open && !isSubmitting) onCancel(); }}
      title="Generate a look?"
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
        <p
          data-testid="generate-look-outfit"
          className="min-w-0 break-words text-sm [overflow-wrap:anywhere]"
        >
          {outfitName
            ? `Generate a new look for ${outfitName}?`
            : 'Generate a new look for this outfit?'}
        </p>
        {isRecovery && (
          <p
            data-testid="generate-look-recovery"
            className="mt-2 min-w-0 break-words text-sm text-muted-foreground [overflow-wrap:anywhere]"
          >
            Retrying reuses the same request, so an already-accepted look is not started twice.
          </p>
        )}
        {errorMessage && (
          <Alert variant="destructive" className="mt-3">
            <AlertDescription className="break-words [overflow-wrap:anywhere]">{errorMessage}</AlertDescription>
          </Alert>
        )}
    </AppDialog>
  );
}
