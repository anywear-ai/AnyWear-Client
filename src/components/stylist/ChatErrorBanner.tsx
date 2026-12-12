import type { ChatFailure } from '../../lib/chat/failure';

/** How loud a banner is, and which ARIA role it claims. */
type BannerTone = 'danger' | 'warning' | 'info';

/** What the banner can offer. `null` means the banner states and offers nothing. */
type BannerAction = 'Reattach' | 'Retry' | 'Reconnect' | 'Continue this conversation';

interface BannerContent {
  readonly tone: BannerTone;
  readonly message: string;
  readonly action: BannerAction | null;
}

/**
 * The sentence and the action for one failure.
 *
 * Two rules from the surface's own design survive here unchanged. A `409` is a
 * warning with `Reattach`, naming the run the response named. A run parked on an
 * approval is informational and offers **no** action, because the interrupt card
 * in the transcript owns `Approve` and `Deny` — the banner must not add a second
 * control, and the composer stays disabled while the park stands.
 */
function bannerFor(failure: ChatFailure): BannerContent | null {
  switch (failure.kind) {
    case 'none':
      return null;
    case 'conflict':
      return {
        tone: 'warning',
        message: 'Another reply is already running in this conversation.',
        action: 'Reattach',
      };
    case 'refusal': {
      const versions = failure.minimum !== null && failure.received !== null
        ? ` It requires version ${failure.minimum}; this build is ${failure.received}.`
        : '';
      return {
        tone: 'danger',
        message: `This version of the app can no longer use the stylist.${versions}`,
        action: null,
      };
    }
    case 'unauthorized':
      return { tone: 'danger', message: 'Your session ended. Sign in again.', action: null };
    case 'unavailable':
      return {
        tone: 'danger',
        message: 'The stylist is not available right now.',
        action: 'Retry',
      };
    case 'invalid':
      return { tone: 'danger', message: 'The message could not be sent.', action: null };
    case 'failed':
      return { tone: 'danger', message: 'The reply failed.', action: 'Retry' };
    case 'disconnected':
      return { tone: 'danger', message: 'Connection lost.', action: 'Reconnect' };
    case 'awaiting_approval':
      return {
        tone: 'info',
        message: 'A tool call in this reply needs your approval; press Approve or Deny on the card to continue.',
        action: null,
      };
    case 'awaiting_grant':
      return {
        tone: 'warning',
        message: 'This conversation is waiting for you to sign in again.',
        action: 'Continue this conversation',
      };
    default:
      return assertNever(failure);
  }
}

function assertNever(value: never): never {
  throw new Error(`Unhandled chat failure: ${JSON.stringify(value)}`);
}

const TONE_CLASS: Record<BannerTone, string> = {
  danger: 'border-red-200 bg-red-50 text-red-700',
  warning: 'border-amber-200 bg-amber-50 text-amber-800',
  info: 'border-gray-200 bg-gray-50 text-gray-700',
};

export interface ChatErrorBannerProps {
  readonly failure: ChatFailure;
  readonly onReattach: () => void;
  readonly onRetry: () => void;
  readonly onReconnect: () => void;
  readonly onContinueGrant: () => void;
}

/**
 * The one place a failure is stated.
 *
 * It renders in normal flow above the transcript and adds no overlay, so the
 * client's recorded `z-10`/`z-50` bands are untouched.
 */
export default function ChatErrorBanner({
  failure,
  onReattach,
  onRetry,
  onReconnect,
  onContinueGrant,
}: ChatErrorBannerProps) {
  const content = bannerFor(failure);
  if (content === null) return null;

  const handlers: Record<BannerAction, () => void> = {
    Reattach: onReattach,
    Retry: onRetry,
    Reconnect: onReconnect,
    'Continue this conversation': onContinueGrant,
  };

  return (
    <div
      role={content.tone === 'danger' ? 'alert' : 'status'}
      className={`flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2 text-sm ${TONE_CLASS[content.tone]}`}
    >
      <span>{content.message}</span>
      {content.action === null ? null : (
        <button
          type="button"
          onClick={handlers[content.action]}
          className="inline-flex h-11 items-center rounded-md border border-current px-3 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-600 focus-visible:ring-offset-2"
        >
          {content.action}
        </button>
      )}
    </div>
  );
}
