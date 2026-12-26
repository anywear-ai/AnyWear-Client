"use client";

import { AppDialog } from '@/mobile/ResponsiveOverlay';
import { Button } from '@/components/ui/button';
import type { ChatThreadSummary } from '@/lib/chat/chat-session-api';

/** Whether a confirmation for this chat must warn about stopping a reply. */
function hasActiveReply(thread: ChatThreadSummary | null): boolean {
  return thread !== null && thread.latest_reply !== null && !thread.latest_reply.terminal;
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
  const stopWarning = hasActiveReply(thread);
  return (
    <AppDialog
      open={open}
      onOpenChange={(next) => {
        if (pending && !next) return;
        onOpenChange(next);
      }}
      title="Delete this chat?"
      description={`“${title}” will be removed from your chats on all your signed-in devices and can’t be reopened.`}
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
        {stopWarning ? (
          <p>A reply is still in progress. Deleting will stop it. Accepted Service effects and pending try-ons or wardrobe adds are not cancelled or undone.</p>
        ) : null}
        <p>
          Messages and reply history are removed from AnyWear’s chat records. Limited internal
          safety and audit records may be kept. Uploaded images, wardrobe items and accepted or
          completed Service effects are not deleted, cancelled or undone.
        </p>
        <p>If cleanup doesn’t finish, a notice with Retry will appear in Chats.</p>
        {error === null ? null : (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
      </div>
    </AppDialog>
  );
}
