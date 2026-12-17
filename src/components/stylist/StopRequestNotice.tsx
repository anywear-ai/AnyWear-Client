import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/mobile/TouchButton';
import {
  STOPPING_COPY,
  STOP_RETRY_LABEL,
  STOP_UNCONFIRMED_COPY,
  type StopRequestState,
} from '../../lib/chat/durable-stop';

export interface StopRequestNoticeProps {
  readonly state: StopRequestState;
  readonly onRetryStop: () => void;
}

/**
 * The app-owned durable Stop state. It is deliberately not part of
 * `ChatFailure`: a confirmed cancellation is not a run failure and an
 * unconfirmed cancel POST is a non-destructive retry state, not an error
 * banner.
 */
export default function StopRequestNotice({ state, onRetryStop }: StopRequestNoticeProps) {
  if (state === 'idle') return null;
  if (state === 'stopping') {
    return (
      <p
        role="status"
        data-slot="aui_stop-request"
        data-stop-state="stopping"
        className="text-muted-foreground px-2 text-sm"
      >
        {STOPPING_COPY}
      </p>
    );
  }
  return (
    <Alert role="status" data-slot="aui_stop-request" data-stop-state="unconfirmed">
      <AlertTitle>{STOP_UNCONFIRMED_COPY}</AlertTitle>
      <AlertDescription>
        <Button type="button" variant="outline" size="sm" onClick={onRetryStop}>
          {STOP_RETRY_LABEL}
        </Button>
      </AlertDescription>
    </Alert>
  );
}
