import { useEffect, type FC } from 'react';
import { useAui, useAuiState } from '@assistant-ui/react';
import { Button } from '@/mobile/TouchButton';
import { COARSE_TARGET } from '@/mobile/touch';
import { useStylistComposerStatus } from './chat-image-context';

/**
 * The app-owned content of the official `Thread` `ComposerExtra` slot (#500).
 *
 * It states the image capability and the named attachment failure beside the
 * official composer controls. It never draws a replacement composer or an
 * approval card: `ComposerExtra` is a documented slot of the vendored official
 * `Thread`, and the attachment tile, its remove control and Send stay official.
 */
const StylistComposerStatus: FC = () => {
  const status = useStylistComposerStatus();
  const aui = useAui();
  const attachments = useAuiState((state) => state.composer.attachments);
  const failed = attachments.filter(
    (attachment) => attachment.status.type === 'incomplete' && attachment.status.reason === 'error',
  );
  const blocked = failed.length > 0;

  useEffect(() => {
    status.onBlockingChange(blocked);
  }, [blocked, status]);

  // The official composer refuses an unsupported file before the adapter sees
  // it (the MIME accept filter) and reports the named reason on its
  // `attachmentAddError` event. Surface that same inline message here.
  useEffect(() => {
    const runtime = aui.composer.__internal_getRuntime?.();
    if (runtime === undefined) return undefined;
    return runtime.unstable_on('attachmentAddError', (event) => {
      status.reportIssue(event.message);
    });
  }, [aui, status]);

  const retry = (attachment: (typeof attachments)[number]): void => {
    const file = 'file' in attachment ? attachment.file : undefined;
    if (file === undefined) return;
    void (async () => {
      try {
        await aui.composer.attachment({ id: attachment.id }).remove();
      } catch {
        // The official composer reports a removal failure on its own.
      }
      try {
        await aui.composer.addAttachment(file);
      } catch {
        // The adapter already reported the named validation message.
      }
    })();
  };

  const remove = (attachmentId: string): void => {
    void aui.composer.attachment({ id: attachmentId }).remove().catch(() => undefined);
  };

  const unavailable = status.capabilitiesLoaded && status.capabilities?.imageInput.available !== true;
  const unavailableReason = status.capabilities === null
    ? 'the image service could not be reached'
    : 'this deployment does not have image input configured';
  if (!unavailable && status.issue === null && failed.length === 0) return null;

  return (
    <div className="aui-stylist-composer-status min-w-0 text-xs leading-4">
      {unavailable ? (
        <p role="status" data-slot="stylist-image-unavailable" className="text-muted-foreground m-0 max-w-60 whitespace-normal">
          Image attachments are unavailable: {unavailableReason}. Text chat still works.
        </p>
      ) : null}
      {status.issue === null ? null : (
        <p role="alert" data-slot="stylist-attachment-error" className="text-destructive m-0 max-w-60 whitespace-normal">
          {status.issue}
        </p>
      )}
      {failed.map((attachment) => (
        <div key={attachment.id} data-slot="stylist-attachment-failed" className="flex flex-wrap items-center gap-1">
          <span className="text-destructive max-w-60 whitespace-normal">
            {attachment.name}: {attachment.status.type === 'incomplete' && attachment.status.reason === 'error'
              ? (attachment.status.message ?? 'Upload failed.')
              : 'Upload failed.'}
          </span>
          <Button type="button" size="sm" variant="outline" className={`h-6 px-2 text-xs ${COARSE_TARGET}`} onClick={() => retry(attachment)}>
            Retry
          </Button>
          <Button type="button" size="sm" variant="ghost" className={`h-6 px-2 text-xs ${COARSE_TARGET}`} onClick={() => remove(attachment.id)}>
            Remove
          </Button>
        </div>
      ))}
    </div>
  );
};

export default StylistComposerStatus;
