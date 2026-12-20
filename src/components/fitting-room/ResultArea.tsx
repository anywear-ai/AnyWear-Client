import { Clock, Image as ImageIcon, RotateCcw } from 'lucide-react';
import { useEffect, useState } from 'react';

import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/mobile/TouchButton';
import { Card, CardContent } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { Spinner } from '@/components/ui/spinner';
import CachedImage from '../CachedImage';
import RatingWidget from './RatingWidget';
import { getImageRendition } from '../../lib/image-utils';
import type { VtoStatusResponse } from '../../api/model/vtoStatusResponse';

interface ResultAreaProps {
  vtoId: string | null;
  result: VtoStatusResponse | null;
  onRetry: () => void;
  onRate: (rating: number) => void;
  ratingError: string | null;
  ratingEchoResetToken?: number;
  retryDisabled?: boolean;
}

export default function ResultArea(props: ResultAreaProps) {
  return <ResultAreaContent key={props.vtoId ?? 'empty'} {...props} />;
}

function ResultAreaContent({
  vtoId, result, onRetry, onRate, ratingError, ratingEchoResetToken, retryDisabled = false,
}: ResultAreaProps) {
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const status = result?.status;
  // The result area is detail-sized: the generation's display rendition, or its
  // retained URL under the original result cache key.
  const resultImage = result
    ? getImageRendition(result, `vto-result-${result.imageId ?? vtoId}`, 'display')
    : null;
  const errorMessage = result?.error_message ?? null;
  // The stored rating comes from the same status read as the image and status.
  // An absent member from an older Service reads as unrated.
  const currentRating = result?.rating ?? null;

  useEffect(() => {
    if (!vtoId || !status || status === 'Complete' || status === 'Failed') return;
    const interval = setInterval(() => setElapsedSeconds((s) => s + 1), 1000);
    return () => clearInterval(interval);
  }, [vtoId, status]);

  if (!vtoId) {
    return (
      <Card>
        <CardContent>
          <div className="flex flex-col items-center gap-2 text-center">
            <ImageIcon aria-hidden="true" className="text-muted-foreground" />
            <p className="text-sm text-muted-foreground">Generate your first try-on above</p>
          </div>
        </CardContent>
      </Card>
    );
  }

  if (status === 'Pending' || status === 'Processing') {
    return (
      <Card role="status" aria-live="polite">
        <CardContent>
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-3">
              <Skeleton><span className="block h-64 w-full" /></Skeleton>
              <Skeleton><span className="block h-4 w-3/4" /></Skeleton>
              <Skeleton><span className="block h-4 w-1/2" /></Skeleton>
            </div>
            <div className="flex items-center justify-center gap-2">
              <Spinner aria-hidden="true" />
              <span className="text-sm font-medium text-muted-foreground">
                Creating your preview · {elapsedSeconds}s elapsed
              </span>
            </div>
          </div>
        </CardContent>
      </Card>
    );
  }

  if (status === 'Failed') {
    return (
      <Alert variant="destructive" role="alert">
        <AlertTitle>Generation Failed</AlertTitle>
        <AlertDescription>{errorMessage || 'An unknown error occurred.'}</AlertDescription>
        <Button variant="outline" size="sm" onClick={onRetry} disabled={retryDisabled}>
          Retry
        </Button>
      </Alert>
    );
  }

  if (status === 'Complete' && resultImage) {
    return (
      <Card>
        <CachedImage
          src={resultImage.src}
          cacheKey={resultImage.cacheKey}
          alt="Try-on result"
          className="mx-auto max-h-[70vh] w-full object-contain"
        />
        <CardContent>
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <RatingWidget
                rating={currentRating}
                onChange={onRate}
                echoResetToken={ratingEchoResetToken}
              />
              <Button variant="outline" size="sm" onClick={onRetry} disabled={retryDisabled}>
                <RotateCcw data-icon="inline-start" />
                Retry
              </Button>
            </div>
            {ratingError && (
              <Alert variant="destructive" role="alert">
                <AlertDescription>{ratingError}</AlertDescription>
              </Alert>
            )}
          </div>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardContent>
        <div className="flex flex-col items-center gap-2 text-center">
          <Clock aria-hidden="true" className="text-muted-foreground" />
          <p className="text-sm text-muted-foreground">Waiting for result...</p>
        </div>
      </CardContent>
    </Card>
  );
}
