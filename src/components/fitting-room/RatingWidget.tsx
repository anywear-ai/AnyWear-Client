import { Star } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';

import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';

interface RatingWidgetProps {
  rating: number | null;
  onChange: (rating: number) => void;
  readonly?: boolean;
  /**
   * A number that changes when a save for this control settles. The widget then
   * drops its local echo, so a failed save stops showing the rejected value as
   * the selection; it is cleared this way rather than by a remount, which would
   * destroy the focused control.
   */
  echoResetToken?: number;
}

const STARS = [1, 2, 3, 4, 5] as const;

const STAR_LABELS: Record<(typeof STARS)[number], string> = {
  1: '1 star',
  2: '2 stars',
  3: '3 stars',
  4: '4 stars',
  5: '5 stars',
};

export default function RatingWidget({ rating, onChange, readonly, echoResetToken }: RatingWidgetProps) {
  const [echo, setEcho] = useState<{ base: number | null; value: number } | null>(null);
  const echoResetTokenRef = useRef(echoResetToken);

  const echoShowing = echo !== null && echo.base === rating;
  const current = echoShowing ? echo.value : rating;

  // A settlement token change clears the echo in place.
  useLayoutEffect(() => {
    if (echoResetTokenRef.current === echoResetToken) return;
    echoResetTokenRef.current = echoResetToken;
    setEcho(null);
  }, [echoResetToken]);

  const select = (star: number) => {
    setEcho({ base: rating, value: star });
    onChange(star);
  };

  if (readonly) {
    return (
      <p className="flex items-center gap-2">
        <span aria-hidden="true" className="flex items-center gap-1">
          {STARS.map((star) => (
            <Star
              key={star}
              aria-hidden="true"
              className={star <= (rating ?? 0) ? 'fill-primary text-primary' : 'text-muted-foreground'}
            />
          ))}
        </span>
        <span className="text-sm text-muted-foreground">
          {rating === null ? (
            'Not rated'
          ) : (
            <>
              <span aria-hidden="true">{`Your rating: ${rating}/5`}</span>
              <span className="sr-only">{`Your rating: ${rating} out of 5`}</span>
            </>
          )}
        </span>
      </p>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <RadioGroup
        aria-label="Rate this result"
        className="flex w-auto flex-wrap items-center gap-3"
        value={current === null ? null : String(current)}
        onValueChange={(value) => {
          if (value === null) return;
          const star = Number(value);
          if (Number.isInteger(star)) select(star);
        }}
      >
        {STARS.map((star) => (
          <RadioGroupItem key={star} value={String(star)} aria-label={STAR_LABELS[star]} />
        ))}
      </RadioGroup>
      <span className="text-sm text-muted-foreground">
        {current === null ? (
          'Rate this result'
        ) : echoShowing ? (
          `${current} of 5 selected`
        ) : (
          <>
            <span aria-hidden="true">{`Your rating: ${current}/5`}</span>
            <span className="sr-only">{`Your rating: ${current} out of 5`}</span>
          </>
        )}
      </span>
    </div>
  );
}
