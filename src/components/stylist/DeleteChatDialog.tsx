"use client";

import { AppDialog } from '@/mobile/ResponsiveOverlay';
import { Button } from '@/components/ui/button';
import type { ChatThreadSummary } from '@/lib/chat/chat-session-api';

/** Whether a confirmation for this chat must warn about stopping a reply. */
function hasActiveOrParkedReply(thread: ChatThreadSummary | null): boolean {
  return thread !== null && thread.latest_run !== null && !thread.latest_run.terminal;
}

export interface DeleteChatDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly thread: ChatThreadSummary | null;
  readonly pending: boolean;
  readonly error: string | null;
  readonly onConfirm: () => void;
}

/**
 * The one #517 addition to the closed phone Dialog register: the official
 * Dialog confirmation for a whole-conversation delete. Cancelling, Escape and
 * ordinary dismissal send nothing; only `Delete chat` sends DELETE.
 */
export default function DeleteChatDialog({
  open,
  onOpenChange,
  thread,
  pending,
  error,
  onConfirm,
}: DeleteChatDialogProps) {
  const title = thread?.title ?? '';
  const stopWarning = hasActiveOrParkedReply(thread);
  return (
    <AppDialog
      open={open}
      onOpenChange={(next) => {
        if (pending && !next) return;
        onOpenChange(next);
      }}
      title={`Delete “${title}”?`}
      description="This removes the chat from all signed-in devices and it can no longer be opened."
      showCloseButton={!pending}
      footer={(
        <>
          <Button
            type="button"
            variant="outline"
            disabled={pending}
            onClick={() => onOpenChange(false)}
          >
            Cancel
          </Button>
          <Button
            type="button"
            variant="destructive"
            disabled={pending}
            aria-busy={pending}
            onClick={onConfirm}
          >
            Delete chat
          </Button>
        </>
      )}
    >
      <div className="flex flex-col gap-3 text-sm" data-slot="delete-chat-dialog-body">
        <p>Messages and reply history will be removed from AnyWear's chat records.</p>
        {stopWarning ? (
          <p>
            This chat has an active or parked reply. It will be stopped and any pending
            approvals will be discarded.
          </p>
        ) : null}
        <p>
          Uploaded images, wardrobe items and actions that already completed are not
          deleted or undone.
        </p>
        <p>Limited internal safety and audit records may be kept.</p>
        <p>If cleanup does not finish, a notice with Retry will appear in Chats.</p>
        {error === null ? null : (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
      </div>
    </AppDialog>
  );
}
