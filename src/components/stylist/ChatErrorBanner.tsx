import type { RunState } from '../../lib/chat/run-machine';

type BannerTone = 'danger' | 'warning' | 'info';

interface BannerContent {
  readonly tone: BannerTone;
  readonly message: string;
  readonly action: 'Reconnect' | 'Reattach' | 'Retry' | 'Continue this conversation' | 'Reload this answer' | null;
}

/**
 * Which failure the banner is showing, or null when there is nothing to say.
 *
 * One state per failure, in the order the design gives them. A failure the
 * person cannot act on (a refusal, an ended session) still states itself and
 * offers no retry: a second attempt against the same fact would only fail again.
 * `Retry` is a new turn and appears only for an error that allows one — a
 * terminal `failed` run or a deployment that was never configured.
 *
 * `conflictRunId` is the run a 409 named. The state machine renders that
 * conflict as `attaching_active_run` (the run is being read, not failed), so the
 * banner cannot recognise it from the state alone.
 */
function bannerFor(
  state: RunState,
  degraded: boolean,
  conflictRunId: string | null,
): BannerContent | null {
  if (state.status === 'attaching_active_run' && conflictRunId !== null) {
    return {
      tone: 'warning',
      message: 'Another reply is already running in this conversation.',
      action: 'Reattach',
    };
  }
  if (state.status === 'attaching_active_run') {
    // Reading a run for a decision, a reboot or a cold rebuild: the composer is
    // disabled while the read runs, so the banner names it and offers no action.
    return { tone: 'info', message: 'Reading the reply for this run.', action: null };
  }
  switch (state.status) {
    case 'reconnecting':
      return { tone: 'info', message: 'Connection lost. Reconnecting...', action: null };
    case 'error': {
      const error = state.error;
      if (error.kind === 'conflict') {
        return {
          tone: 'warning',
          message: 'Another reply is already running in this conversation.',
          action: 'Reattach',
        };
      }
      if (error.kind === 'refusal') {
        return {
          tone: 'danger',
          message: 'This version of the app can no longer use the stylist.',
          action: null,
        };
      }
      if (error.kind === 'unauthorized') {
        return { tone: 'danger', message: 'Your session ended. Sign in again.', action: null };
      }
      if (error.kind === 'unavailable') {
        return {
          tone: 'danger',
          message: 'The stylist is not available right now.',
          action: 'Retry',
        };
      }
      if (error.kind === 'invalid') {
        return { tone: 'danger', message: 'The message could not be sent.', action: null };
      }
      if (error.kind === 'failed') {
        return { tone: 'danger', message: 'The reply failed.', action: 'Retry' };
      }
      return { tone: 'danger', message: 'Connection lost.', action: 'Reconnect' };
    }
    case 'awaiting_approval':
      if (state.reason === 'grant') {
        return {
          tone: 'warning',
          message: 'This conversation is waiting for you to sign in again.',
          action: 'Continue this conversation',
        };
      }
      // The run is parked on an approval card. The card owns `Approve` and
      // `Deny`, so the banner states what is waiting and adds no second control.
      return {
        tone: 'info',
        message: 'A tool call in this reply needs your approval; press Approve or Deny on the card to continue.',
        action: null,
      };
    default:
      break;
  }
  if (degraded) {
    return {
      tone: 'warning',
      message: 'This answer may be incomplete.',
      action: 'Reload this answer',
    };
  }
  return null;
}

const TONE_CLASS: Record<BannerTone, string> = {
  danger: 'border-red-200 bg-red-50 text-red-700',
  warning: 'border-amber-200 bg-amber-50 text-amber-800',
  info: 'border-gray-200 bg-gray-50 text-gray-700',
};

interface ChatErrorBannerProps {
  state: RunState;
  degraded: boolean;
  /** The run a 409 named, while the surface is reattaching to it. */
  conflictRunId: string | null;
  onReconnect: () => void;
  onReattach: () => void;
  onRetry: () => void;
  onContinueGrant: () => void;
  onReload: () => void;
}

/**
 * The one place a failure is stated.
 *
 * It renders in normal flow above the transcript and adds no overlay, so the
 * recorded `z-10`/`z-50` bands are untouched.
 */
export default function ChatErrorBanner({
  state,
  degraded,
  conflictRunId,
  onReconnect,
  onReattach,
  onRetry,
  onContinueGrant,
  onReload,
}: ChatErrorBannerProps) {
  const content = bannerFor(state, degraded, conflictRunId);
  if (content === null) return null;

  const handlers: Record<NonNullable<BannerContent['action']>, () => void> = {
    Reconnect: onReconnect,
    Reattach: onReattach,
    Retry: () => { void onRetry(); },
    'Continue this conversation': onContinueGrant,
    'Reload this answer': onReload,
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
