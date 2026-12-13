import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import MutedAlertDialogContent from '@/components/wardrobe/MutedAlertDialogContent';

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
    <AlertDialog open={isOpen} onOpenChange={(open) => { if (!open) onCancel(); }}>
      <MutedAlertDialogContent
        size="sm"
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto bg-background p-5 data-[size=sm]:max-w-[calc(100%-2rem)] data-[size=sm]:sm:max-w-md sm:p-6"
      >
          <div>
            <AlertDialogTitle className="text-lg font-semibold text-foreground">
            Generate a look for {outfitName || 'this outfit'}?
            </AlertDialogTitle>
            <AlertDialogDescription className="mt-2 text-sm text-muted-foreground">
              This uses 1 of your daily credits. The Wardrobe shows the result when it is ready.
            </AlertDialogDescription>
          </div>

          {errorMessage && (
            <p role="alert" className="mt-3 rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">
              {errorMessage}
            </p>
          )}

          <AlertDialogFooter className="mt-5 flex justify-end gap-3 border-t-0 bg-transparent p-0">
            <AlertDialogCancel
              disabled={isSubmitting}
              className="rounded-lg bg-muted px-4 py-2 text-sm font-medium text-muted-foreground hover:bg-muted focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-ring disabled:opacity-50"
            >
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              type="button"
              onClick={onConfirm}
              disabled={isSubmitting}
              className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
            >
              {isSubmitting ? 'Starting...' : 'Generate look (1 credit)'}
            </AlertDialogAction>
          </AlertDialogFooter>
      </MutedAlertDialogContent>
    </AlertDialog>
  );
}
