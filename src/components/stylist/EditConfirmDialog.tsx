"use client";

import { AppDialog } from '@/mobile/ResponsiveOverlay';
import { Button } from '@/components/ui/button';

export interface EditConfirmDialogProps {
  readonly open: boolean;
  readonly submitting: boolean;
  readonly error: string | null;
  /** Cancel/Escape/dismiss: sends nothing. */
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}

/**
 * #528 destructive Edit confirmation. The app-owned official `Dialog` states
 * the irreversible overwrite before any request is sent. While submitting the
 * dialog cannot be dismissed; a refused Edit keeps the draft and shows the
 * refusal here. Completed external actions are never undone.
 */
export default function EditConfirmDialog({
  open,
  submitting,
  error,
  onCancel,
  onConfirm,
}: EditConfirmDialogProps) {
  return (
    <AppDialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !submitting) onCancel();
      }}
      title="Replace this message?"
      description="Editing replaces this message and everything after it. This cannot be undone."
      showCloseButton={!submitting}
      footer={(
        <>
          <Button
            type="button"
            variant="outline"
            disabled={submitting}
            onClick={onCancel}
          >
            Cancel
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={submitting}
            aria-busy={submitting}
            onClick={onConfirm}
          >
            Replace message
          </Button>
        </>
      )}
    >
      <div className="flex flex-col gap-3 text-sm" data-slot="edit-confirm-dialog-body">
        <p>Actions that already completed are not undone.</p>
        {error === null ? null : (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
      </div>
    </AppDialog>
  );
}
