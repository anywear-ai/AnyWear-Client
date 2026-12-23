// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../../api/endpoints/weather/weather', () => ({
  useGetWeatherCurrent: vi.fn(),
}));

import WeatherWidget from './WeatherWidget';
import { useGetWeatherCurrent } from '../../api/endpoints/weather/weather';
import type { GetWeatherCurrent200 } from '../../api/model';
import { MAX_READING_AGE_MS } from './weatherReading';

const OBSERVED_AT = '2026-12-21T22:30:00+08:00';
const OBSERVED_AT_MS = Date.parse('2026-12-21T14:30:00Z');
const OBSERVED_LABEL = 'Observed Dec 21, 2026, 22:30 (UTC+08:00)';
const ERROR_MESSAGE = 'Unable to load weather data. Please try again later.';
const MINUTE = 60_000;

const WEATHER: GetWeatherCurrent200 = {
  locationName: 'Hangzhou, Zhejiang',
  temperature: '22',
  feelsLike: '24',
  icon: '100',
  conditionText: 'Sunny',
  humidity: '45',
  windDir: 'North',
  windScale: '1',
  wind360: '355',
  windSpeed: '12',
  precip: '0.0',
  pressure: '1012',
  vis: '25',
  cloud: '15',
  dew: '11',
  clothingIndexDate: '2026-12-21',
  clothingIndexIsToday: true,
  clothingIndexType: '3',
  clothingIndexName: '穿衣指数',
  weatherUpdateTime: '2026-12-21T22:00+08:00',
  weatherFxLink: 'https://www.qweather.com/weather/hangzhou-101210101.html',
  weatherRefer: { sources: ['QWeather'], license: ['CC BY-NC 4.0'] },
  clothingIndexUpdateTime: '2026-12-21T22:00+08:00',
  clothingIndexFxLink: 'https://www.qweather.com/indices/hangzhou-101210101.html',
  clothingIndexRefer: { sources: ['QWeather'], license: ['CC BY-NC 4.0'] },
  obsTime: OBSERVED_AT,
  stale: false,
  clothingIndex: {
    level: '1',
    category: 'comfortable',
    suggestion: 'Light clothing is enough.',
  },
};

function mockWeather(overrides: Record<string, unknown>) {
  vi.mocked(useGetWeatherCurrent).mockReturnValue({
    data: undefined,
    isLoading: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
    ...overrides,
  } as never);
}

function renderWidget() {
  return render(
    <MemoryRouter>
      <WeatherWidget />
    </MemoryRouter>,
  );
}

function advance(ms: number) {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

describe('WeatherWidget', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(OBSERVED_AT_MS));
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it('names the data it waits for while the first read is pending', () => {
    mockWeather({ isLoading: true });
    renderWidget();

    const status = screen.getByRole('status');
    expect(status).toHaveTextContent('Loading weather...');
    // The placeholders are decorative; the sentence carries the state.
    expect(status.querySelector('[aria-hidden="true"]')).not.toBeNull();
    expect(screen.queryByRole('button', { name: 'Set Location' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(screen.queryByText(ERROR_MESSAGE)).toBeNull();
  });

  it('keeps Set Location for a 404 and shows no failure card', () => {
    mockWeather({ isError: true, error: { response: { status: 404 } } });
    renderWidget();

    expect(screen.getByRole('button', { name: 'Set Location' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(screen.queryByText(ERROR_MESSAGE)).toBeNull();
  });

  it('offers Retry for a non-404 failure and re-runs the same read', () => {
    const refetch = vi.fn();
    mockWeather({ isError: true, error: { response: { status: 500 } }, refetch });
    renderWidget();

    expect(screen.getByText(ERROR_MESSAGE)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('keeps the existing weather query options and adds no polling', () => {
    mockWeather({ isLoading: true });
    renderWidget();

    expect(useGetWeatherCurrent).toHaveBeenCalledWith({
      query: {
        staleTime: 5 * 60 * 1000,
        refetchOnWindowFocus: true,
        retry: 1,
      },
    });
  });

  it('shows the observation calendar date, clock time and explicit UTC offset', () => {
    mockWeather({ data: WEATHER });
    renderWidget();

    expect(screen.getByText(OBSERVED_LABEL)).toBeVisible();
    expect(screen.queryByText('Outdated')).toBeNull();
    expect(screen.queryByText(/minutes old|hours old|days old/)).toBeNull();
  });

  it('renders the provider offset independently of the device timezone', () => {
    try {
      vi.stubEnv('TZ', 'America/Los_Angeles');
      mockWeather({ data: WEATHER });
      renderWidget();

      expect(screen.getByText(OBSERVED_LABEL)).toBeVisible();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('shows the Outdated badge and a minute age that ticks for a stale reading', () => {
    vi.setSystemTime(new Date(OBSERVED_AT_MS + 45 * MINUTE));
    mockWeather({ data: { ...WEATHER, stale: true } });
    renderWidget();

    expect(screen.getByText('Outdated')).toBeVisible();
    expect(screen.getByText('45 minutes old')).toBeVisible();
    expect(screen.getByText(OBSERVED_LABEL)).toBeVisible();

    advance(MINUTE);
    expect(screen.getByText('46 minutes old')).toBeVisible();
  });

  it('uses hours for a stale reading that is older than an hour', () => {
    vi.setSystemTime(new Date(OBSERVED_AT_MS + 2 * 60 * MINUTE));
    mockWeather({ data: { ...WEATHER, stale: true } });
    renderWidget();

    expect(screen.getByText('Outdated')).toBeVisible();
    expect(screen.getByText('2 hours old')).toBeVisible();
  });

  it('turns a once-fresh mounted reading outdated only after it passes 30 minutes', () => {
    mockWeather({ data: WEATHER });
    renderWidget();

    expect(screen.queryByText('Outdated')).toBeNull();
    expect(screen.queryByText(/minutes old/)).toBeNull();

    advance(30 * MINUTE);
    expect(screen.getByText(OBSERVED_LABEL)).toBeVisible();
    expect(screen.queryByText('Outdated')).toBeNull();
    expect(screen.queryByText(/minutes old/)).toBeNull();

    advance(MINUTE);
    expect(screen.getByText('Outdated')).toBeVisible();
    expect(screen.getByText('31 minutes old')).toBeVisible();
  });

  it('keeps a reading of exactly six hours and replaces it with the Retry error card after that', () => {
    const refetch = vi.fn();
    vi.setSystemTime(new Date(OBSERVED_AT_MS + MAX_READING_AGE_MS));
    mockWeather({ data: WEATHER, refetch });
    renderWidget();

    expect(screen.getByText(OBSERVED_LABEL)).toBeVisible();
    expect(screen.getByText('Outdated')).toBeVisible();
    expect(screen.getByText('6 hours old')).toBeVisible();

    advance(MINUTE);
    expect(screen.queryByText(OBSERVED_LABEL)).toBeNull();
    expect(screen.queryByText('Hangzhou, Zhejiang')).toBeNull();
    expect(screen.queryByText('22°C')).toBeNull();
    expect(screen.getByText(ERROR_MESSAGE)).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['missing', undefined],
    ['empty', ''],
    ['malformed', 'not-a-time'],
    ['offset-less', '2026-12-21T22:30:00'],
  ])('shows the Retry error card and no reading when obsTime is %s', (_name, obsTime) => {
    const refetch = vi.fn();
    mockWeather({ data: { ...WEATHER, obsTime: obsTime as string }, refetch });
    renderWidget();

    expect(screen.getByText(ERROR_MESSAGE)).toBeVisible();
    expect(screen.queryByText(OBSERVED_LABEL)).toBeNull();
    expect(screen.queryByText('Hangzhou, Zhejiang')).toBeNull();
    expect(screen.queryByText('22°C')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('keeps a dated cached reading with its age and a Couldn\'t refresh note within six hours', () => {
    vi.setSystemTime(new Date(OBSERVED_AT_MS + 2 * 60 * MINUTE));
    mockWeather({
      data: { ...WEATHER, stale: true },
      isError: true,
      error: { response: { status: 503 } },
    });
    renderWidget();

    expect(screen.getByText('Hangzhou, Zhejiang')).toBeVisible();
    expect(screen.getByText(OBSERVED_LABEL)).toBeVisible();
    expect(screen.getByText('Outdated')).toBeVisible();
    expect(screen.getByText('2 hours old')).toBeVisible();
    expect(screen.getByText(/Couldn't refresh/)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  it('shows the age of a failed refresh even while the cached reading is under 30 minutes old', () => {
    vi.setSystemTime(new Date(OBSERVED_AT_MS + 10 * MINUTE));
    mockWeather({
      data: WEATHER,
      isError: true,
      error: { response: { status: 500 } },
    });
    renderWidget();

    expect(screen.getByText(OBSERVED_LABEL)).toBeVisible();
    expect(screen.getByText('10 minutes old')).toBeVisible();
    expect(screen.queryByText('Outdated')).toBeNull();
    expect(screen.getByText(/Couldn't refresh/)).toBeVisible();
  });

  it('replaces cached data with the Retry error card when a failed refetch is past six hours', () => {
    const refetch = vi.fn();
    vi.setSystemTime(new Date(OBSERVED_AT_MS + MAX_READING_AGE_MS + MINUTE));
    mockWeather({
      data: WEATHER,
      isError: true,
      error: { response: { status: 500 } },
      refetch,
    });
    renderWidget();

    expect(screen.getByText(ERROR_MESSAGE)).toBeVisible();
    expect(screen.queryByText(OBSERVED_LABEL)).toBeNull();
    expect(screen.queryByText('Hangzhou, Zhejiang')).toBeNull();
    expect(screen.queryByText('22°C')).toBeNull();
    expect(screen.queryByText(/Couldn't refresh/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('captions a verified Clothing Index with the provider date', () => {
    mockWeather({ data: WEATHER });
    renderWidget();

    expect(screen.getByText('Clothing Suggestion · Dec 21, 2026')).toBeVisible();
    expect(screen.getByText('Light clothing is enough.')).toBeVisible();
  });

  it.each([
    ['a null index', { clothingIndex: null, clothingIndexIsToday: false }],
    ['an unverified previous-day index', {
      clothingIndexDate: '2026-12-20',
      clothingIndexIsToday: false,
    }],
    ['a missing verification flag', { clothingIndexIsToday: undefined }],
    ['a missing index date', { clothingIndexDate: null, clothingIndexIsToday: true }],
  ])('hides the Clothing Index for %s', (_name, override) => {
    mockWeather({ data: { ...WEATHER, ...override } });
    renderWidget();

    expect(screen.getByText(OBSERVED_LABEL)).toBeVisible();
    expect(screen.queryByText(/Clothing Suggestion/)).toBeNull();
    expect(screen.queryByText('Light clothing is enough.')).toBeNull();
  });

  it('shows a cached response\'s earlier index date without claiming it is today\'s', () => {
    mockWeather({
      data: {
        ...WEATHER,
        clothingIndexDate: '2026-12-20',
        clothingIndexIsToday: true,
      },
    });
    renderWidget();

    expect(screen.getByText('Clothing Suggestion · Dec 20, 2026')).toBeVisible();
    expect(screen.getByText('Light clothing is enough.')).toBeVisible();
    expect(screen.queryByText(/today/i)).toBeNull();
  });
});
