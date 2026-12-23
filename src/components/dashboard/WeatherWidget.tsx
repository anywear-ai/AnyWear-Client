import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/mobile/TouchButton';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { useGetWeatherCurrent } from '../../api/endpoints/weather/weather';
import type { GetWeatherCurrent200 } from '../../api/model';
import { getHttpStatus } from '../../lib/errors';
import {
  formatClothingIndexDate,
  formatReadingAge,
  MAX_READING_AGE_MS,
  parseObservationTime,
  STALE_AFTER_MS,
  type ParsedObservationTime,
} from './weatherReading';

/**
 * Maps QWeather icon codes to emoji representations.
 * See https://dev.qweather.com/en/docs/resource/icons/ for full list.
 */
function weatherIconEmoji(iconCode: string): string {
  const code = parseInt(iconCode, 10);
  if (code >= 100 && code <= 103) return '\u2600\uFE0F'; // sunny / mostly clear
  if (code >= 104 && code <= 199) return '\u2601\uFE0F'; // overcast / cloudy
  if (code >= 300 && code <= 399) return '\uD83C\uDF27\uFE0F'; // rain
  if (code >= 400 && code <= 499) return '\u2744\uFE0F'; // snow
  if (code >= 500 && code <= 599) return '\uD83C\uDF2B\uFE0F'; // fog / haze
  return '\uD83C\uDF24\uFE0F'; // default
}

function WeatherWidgetSkeleton() {
  return (
    <Card role="status">
      <CardHeader>
        <CardTitle>Loading weather...</CardTitle>
      </CardHeader>
      <CardContent>
        <div aria-hidden="true" className="flex flex-col gap-4">
          <div className="flex items-center justify-between">
            <Skeleton><span className="block h-4 w-40" /></Skeleton>
            <Skeleton><span className="block h-3 w-24" /></Skeleton>
          </div>
          <div className="flex items-center gap-6">
            <Skeleton><span className="block size-16" /></Skeleton>
            <div className="flex flex-col gap-2">
              <Skeleton><span className="block h-8 w-20" /></Skeleton>
              <Skeleton><span className="block h-4 w-32" /></Skeleton>
            </div>
          </div>
          <Skeleton><span className="block h-4 w-40" /></Skeleton>
          <Skeleton><span className="block h-16 w-full" /></Skeleton>
        </div>
      </CardContent>
    </Card>
  );
}

function WeatherWidgetEmpty() {
  const navigate = useNavigate();

  return (
    <Card>
      <CardContent>
        <div className="flex flex-col items-center gap-4 text-center">
          <p className="text-sm text-muted-foreground">
            Set your location to see today&apos;s weather and clothing recommendations.
          </p>
          <Button onClick={() => navigate('/settings/location')}>Set Location</Button>
        </div>
      </CardContent>
    </Card>
  );
}

function WeatherWidgetError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <Card>
      <CardContent>
        <div className="flex flex-col items-center gap-4 text-center">
          <p className="text-sm text-destructive">{message}</p>
          <Button type="button" onClick={onRetry}>
            Retry
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

/** Re-renders once a minute so a mounted reading's age keeps advancing. */
function useMinuteTicker(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

function WeatherWidgetContent({
  data,
  observation,
  ageMs,
  refreshFailed,
}: {
  data: GetWeatherCurrent200;
  observation: ParsedObservationTime;
  ageMs: number;
  refreshFailed: boolean;
}) {
  const outdated = data.stale || ageMs > STALE_AFTER_MS;
  const clothingIndex = data.clothingIndex;
  const clothingIndexDate = formatClothingIndexDate(data.clothingIndexDate);
  const showClothingIndex =
    clothingIndex !== null && data.clothingIndexIsToday === true && clothingIndexDate !== null;

  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>{data.locationName}</span>
            <span className="flex flex-wrap items-center gap-2 text-xs font-normal text-muted-foreground">
              {outdated && <Badge variant="secondary">Outdated</Badge>}
              {(outdated || refreshFailed) && <span>{formatReadingAge(ageMs)}</span>}
            </span>
          </div>
        </CardTitle>
        <CardDescription>{observation.label}</CardDescription>
      </CardHeader>
      <CardContent>
        <div className="flex flex-col gap-4">
          {refreshFailed && (
            <p className="text-sm text-muted-foreground">
              Couldn&apos;t refresh. Showing the last available reading.
            </p>
          )}
          {/* Main weather display */}
          <div className="flex items-center gap-6">
            <span className="text-5xl" role="img" aria-label="weather icon">
              {weatherIconEmoji(data.icon)}
            </span>
            <div>
              <p className="text-4xl font-bold text-foreground">{data.temperature}&deg;C</p>
              <p className="text-sm text-muted-foreground">
                {data.conditionText} &middot; Feels like {data.feelsLike}&deg;C
              </p>
            </div>
          </div>

          {/* Secondary info */}
          <div className="flex gap-4 text-xs text-muted-foreground">
            <span>Humidity {data.humidity}%</span>
            <span>{data.windDir} Lv.{data.windScale}</span>
          </div>

          {/* Clothing suggestion — the key value-add */}
          {showClothingIndex && clothingIndex && clothingIndexDate && (
            <Card>
              <CardHeader>
                <CardTitle>{`Clothing Suggestion \u00b7 ${clothingIndexDate}`}</CardTitle>
                <CardDescription>{clothingIndex.suggestion}</CardDescription>
              </CardHeader>
            </Card>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

export default function WeatherWidget() {
  const { data, isLoading, isError, error, refetch } = useGetWeatherCurrent({
    query: {
      staleTime: 5 * 60 * 1000, // 5 minutes
      refetchOnWindowFocus: true,
      retry: 1,
    },
  });
  const now = useMinuteTicker();

  if (isLoading) {
    return <WeatherWidgetSkeleton />;
  }

  // 404 means no location configured
  if (isError && !data) {
    const status = getHttpStatus(error);
    if (status === 404) {
      return <WeatherWidgetEmpty />;
    }
    return (
      <WeatherWidgetError
        message="Unable to load weather data. Please try again later."
        onRetry={() => { void refetch(); }}
      />
    );
  }

  if (!data) {
    return <WeatherWidgetEmpty />;
  }

  // The Service bounds a 200 reading to observations of at most six hours, but
  // a cached response must not outlive that bound while it stays mounted.
  const observation = parseObservationTime(data.obsTime);
  const ageMs = observation ? Math.max(0, now - observation.epochMs) : 0;
  if (!observation || ageMs > MAX_READING_AGE_MS) {
    return (
      <WeatherWidgetError
        message="Unable to load weather data. Please try again later."
        onRetry={() => { void refetch(); }}
      />
    );
  }

  // A failed refresh keeps the cached reading on screen only while it is still
  // inside the six-hour bound; the note explains why its age is not resetting.
  return (
    <WeatherWidgetContent
      data={data}
      observation={observation}
      ageMs={ageMs}
      refreshFailed={isError}
    />
  );
}
