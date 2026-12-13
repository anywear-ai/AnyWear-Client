import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog';
import MutedDialogContent from '@/components/wardrobe/MutedDialogContent';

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
    <Dialog open={isOpen} onOpenChange={(open) => { if (!open && !isSubmitting) onCancel(); }}>
      <MutedDialogContent
        aria-modal="true"
        showCloseButton={false}
        className="max-h-[calc(100dvh-2rem)] max-w-[calc(100%-2rem)] overflow-y-auto bg-background p-5 sm:max-w-md sm:p-6"
      >
        <div>
          <DialogTitle className="text-lg font-semibold text-foreground">
            Generate a look for {outfitName || 'this outfit'}?
          </DialogTitle>
          <DialogDescription className="mt-2 text-sm text-muted-foreground">
            This uses 1 of your daily credits. The Wardrobe shows the result when it is ready.
          </DialogDescription>
        </div>

        {errorMessage && (
          <p role="alert" className="mt-3 rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">
            {errorMessage}
          </p>
        )}

        <div className="mt-5 flex justify-end gap-3">
          <DialogClose
            disabled={isSubmitting}
            render={<Button type="button" className="rounded-lg bg-muted px-4 py-2 text-sm font-medium text-muted-foreground hover:bg-muted focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-ring disabled:opacity-50" />}
          >
            Cancel
          </DialogClose>
          <Button
            type="button"
            onClick={onConfirm}
            disabled={isSubmitting}
            className="rounded-lg bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
          >
            {isSubmitting ? 'Starting...' : 'Generate look (1 credit)'}
          </Button>
        </div>
      </MutedDialogContent>
    </Dialog>
  );
}
