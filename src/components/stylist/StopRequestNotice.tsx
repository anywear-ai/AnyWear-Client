import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/mobile/TouchButton';

export interface StopRequestNoticeProps {
  readonly state: 'idle' | 'stopping' | 'failed';
  readonly onRetryStop: () => void;
}

/**
 * The transient Stop presentation: a Stop POST in flight, or a Stop that could
 * not be confirmed (the reply may still be running — the server row is the
 * authority until its terminal answer arrives).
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
        Stopping the reply…
      </p>
    );
  }
  return (
    <Alert role="status" data-slot="aui_stop-request" data-stop-state="failed">
      <AlertTitle>We couldn’t confirm the stop. The reply may still be running.</AlertTitle>
      <AlertDescription>
        <Button type="button" variant="outline" size="sm" onClick={onRetryStop}>
          Retry Stop
        </Button>
      </AlertDescription>
    </Alert>
  );
}
