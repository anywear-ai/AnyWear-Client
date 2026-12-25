import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/mobile/TouchButton';
import type { ChatFailure } from '../../lib/chat/failure';

/** What the banner can offer. `null` means the banner states and offers nothing. */
type BannerAction = 'Try again' | 'Reconnect' | 'Continue this conversation';

interface BannerContent {
  readonly variant: 'default' | 'destructive';
  readonly role: 'alert' | 'status';
  readonly message: string;
  readonly action: BannerAction | null;
}

/**
 * The sentence and the action for one failure, composed from the official
 * shadcn `Alert` and `Button` (D12). The two active tones map onto the two
 * official Alert variants; the public announcement role is kept through the
 * component's supported prop.
 *
 * A run parked on an approval offers no button here: the official in-thread
 * `ToolFallback` owns `Allow`/`Deny`, so the banner only states the wait.
 */
function bannerFor(failure: ChatFailure): BannerContent | null {
  switch (failure.kind) {
    case 'none':
      return null;
    case 'refusal': {
      const versions = failure.minimum !== null && failure.received !== null
        ? ` It requires version ${failure.minimum}; this build is ${failure.received}.`
        : '';
      return {
        variant: 'destructive',
        role: 'alert',
        message: `This version of the app can no longer use the stylist.${versions}`,
        action: null,
      };
    }
    case 'unauthorized':
      return {
        variant: 'destructive',
        role: 'alert',
        message: 'Your session ended. Sign in again.',
        action: null,
      };
    case 'unavailable':
      return {
        variant: 'destructive',
        role: 'alert',
        message: 'The stylist is not available right now.',
        action: 'Try again',
      };
    case 'invalid':
      return {
        variant: 'destructive',
        role: 'alert',
        message: 'The message could not be sent.',
        action: null,
      };
    case 'image_refused': {
      const reason = failure.code === 'image_reference_invalid'
        ? 'The image reference is invalid.'
        : failure.code === 'image_unavailable'
          ? 'Image unavailable.'
          : 'Image input is unavailable: the vision model is not configured. Text chat still works.';
      return {
        variant: 'destructive',
        role: 'alert',
        // The draft is back in the composer; Try again dismisses the banner so the
        // person can edit or send it again.
        message: `The message could not be sent. ${reason}`,
        action: 'Try again',
      };
    }
    case 'image_service_unavailable':
      return {
        variant: 'destructive',
        role: 'alert',
        message: 'Image unavailable: the image service is unavailable right now. Your draft is still here; try sending again.',
        // The draft is back in the composer; Try again dismisses the banner.
        action: 'Try again',
      };
    case 'failed':
      return {
        variant: 'destructive',
        role: 'alert',
        message: 'The reply failed.',
        action: 'Try again',
      };
    case 'disconnected':
      return {
        variant: 'destructive',
        role: 'alert',
        message: 'Connection lost.',
        action: 'Reconnect',
      };
    case 'awaiting_approval':
      return {
        variant: 'default',
        role: 'status',
        message: 'A tool call in this reply needs your approval; choose Allow or Deny on the tool call to continue.',
        action: null,
      };
    case 'awaiting_grant':
      return {
        variant: 'default',
        role: 'status',
        message: 'This conversation is waiting for you to sign in again.',
        action: 'Continue this conversation',
      };
    case 'idempotency_conflict':
      return {
        variant: 'destructive',
        role: 'alert',
        message: 'This message conflicts with an earlier attempt. Send it again to start a new action.',
        action: null,
      };
    case 'branch_invalid':
      return {
        variant: 'destructive',
        role: 'alert',
        message: 'That message can’t be added to this branch. Your draft is kept and the latest conversation is shown.',
        action: null,
      };
    default:
      return assertNever(failure);
  }
}

function assertNever(value: never): never {
  throw new Error(`Unhandled chat failure: ${JSON.stringify(value)}`);
}

export interface ChatErrorBannerProps {
  readonly failure: ChatFailure;
  readonly onRetry: () => void;
  readonly onReconnect: () => void;
  readonly onContinueGrant: () => void;
}

/**
 * The one place a failure is stated, above the official Transcript. It renders
 * in normal flow and adds no overlay.
 */
export default function ChatErrorBanner({
  failure,
  onRetry,
  onReconnect,
  onContinueGrant,
}: ChatErrorBannerProps) {
  const content = bannerFor(failure);
  if (content === null) return null;

  const handlers: Record<BannerAction, () => void> = {
    'Try again': onRetry,
    Reconnect: onReconnect,
    'Continue this conversation': onContinueGrant,
  };

  return (
    <Alert variant={content.variant} role={content.role}>
      <AlertTitle>{content.message}</AlertTitle>
      {content.action === null ? null : (
        <AlertDescription>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={handlers[content.action]}
          >
            {content.action}
          </Button>
        </AlertDescription>
      )}
    </Alert>
  );
}
