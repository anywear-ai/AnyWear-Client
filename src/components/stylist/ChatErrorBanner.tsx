import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/mobile/TouchButton';
import type { ChatFailure } from '../../lib/chat/failure';

/** What the banner can offer. `null` means the banner states and offers nothing. */
type BannerAction = 'Try again' | 'Reconnect';

interface BannerContent {
  readonly variant: 'default' | 'destructive';
  readonly role: 'alert' | 'status';
  readonly message: string;
  readonly action: BannerAction | null;
}

/**
 * The sentence and action for one failure, composed from the official shadcn
 * `Alert` and `Button`. Service action outcomes live on their cards; this
 * banner only states the reply/request failure the conversation surface owns.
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
        message: `The message could not be sent. ${reason}`,
        action: 'Try again',
      };
    }
    case 'image_service_unavailable':
      return {
        variant: 'destructive',
        role: 'alert',
        message: 'Image unavailable: the image service is unavailable right now. Your draft is still here; try sending again.',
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
    case 'idempotency_conflict':
      return {
        variant: 'destructive',
        role: 'alert',
        message: 'This message conflicts with an earlier attempt. Send it again to start a new action.',
        action: null,
      };
    case 'reply_active':
      return {
        variant: 'destructive',
        role: 'alert',
        message: 'A reply is still in progress. Stop it or wait for it to finish, then send again.',
        action: null,
      };
    case 'snapshot_changed':
      return {
        variant: 'destructive',
        role: 'alert',
        message: 'The conversation changed while it was loading. Reconnect to see the latest accepted messages.',
        action: 'Reconnect',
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
}

/**
 * The one place a failure is stated, above the official Thread. It renders in
 * normal flow and adds no overlay.
 */
export default function ChatErrorBanner({
  failure,
  onRetry,
  onReconnect,
}: ChatErrorBannerProps) {
  const content = bannerFor(failure);
  if (content === null) return null;

  const handlers: Record<BannerAction, () => void> = {
    'Try again': onRetry,
    Reconnect: onReconnect,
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
