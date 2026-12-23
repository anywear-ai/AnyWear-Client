import { describe, expect, it, vi } from 'vitest';

import {
  formatClothingIndexDate,
  formatReadingAge,
  MAX_READING_AGE_MS,
  parseObservationTime,
  STALE_AFTER_MS,
} from './weatherReading';

describe('weatherReading boundaries', () => {
  it('mirrors the Service freshness and hard-cutoff windows', () => {
    expect(STALE_AFTER_MS).toBe(30 * 60 * 1000);
    expect(MAX_READING_AGE_MS).toBe(6 * 60 * 60 * 1000);
  });
});

describe('parseObservationTime', () => {
  it('formats the observation calendar date, clock time and explicit UTC offset', () => {
    expect(parseObservationTime('2026-12-21T22:30:00+08:00')).toEqual({
      epochMs: Date.parse('2026-12-21T14:30:00Z'),
      label: 'Observed Dec 21, 2026, 22:30 (UTC+08:00)',
    });
  });

  it('accepts the minute-precision QWeather form with an explicit offset', () => {
    expect(parseObservationTime('2026-12-21T22:30+08:00')).toEqual({
      epochMs: Date.parse('2026-12-21T14:30:00Z'),
      label: 'Observed Dec 21, 2026, 22:30 (UTC+08:00)',
    });
  });

  it('spells out UTC and negative offsets from the provider string', () => {
    expect(parseObservationTime('2026-12-21T22:30:00Z')).toEqual({
      epochMs: Date.parse('2026-12-21T22:30:00Z'),
      label: 'Observed Dec 21, 2026, 22:30 (UTC+00:00)',
    });
    expect(parseObservationTime('2026-12-20T23:15:00-05:30')?.label).toBe(
      'Observed Dec 20, 2026, 23:15 (UTC-05:30)',
    );
  });

  it('computes the instant from the stated offset, including seconds and fractions', () => {
    expect(parseObservationTime('2026-12-21T22:30:00+08:00')?.epochMs).toBe(
      Date.parse('2026-12-21T14:30:00Z'),
    );
    expect(parseObservationTime('2026-12-21T09:30:00-05:00')?.epochMs).toBe(
      Date.parse('2026-12-21T14:30:00Z'),
    );
    expect(parseObservationTime('2026-12-21T22:30:00.250+08:00')?.epochMs).toBe(
      Date.parse('2026-12-21T14:30:00.250Z'),
    );
  });

  it('keeps the provider offset when the device timezone changes', () => {
    try {
      vi.stubEnv('TZ', 'America/Los_Angeles');
      const west = parseObservationTime('2026-12-21T22:30:00+08:00');
      const westOffset = new Date(0).getTimezoneOffset();
      vi.stubEnv('TZ', 'Pacific/Kiritimati');
      const east = parseObservationTime('2026-12-21T22:30:00+08:00');
      const eastOffset = new Date(0).getTimezoneOffset();

      expect(westOffset).not.toBe(eastOffset);
      expect(west).toEqual(east);
      expect(east?.label).toBe('Observed Dec 21, 2026, 22:30 (UTC+08:00)');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it.each([
    ['missing', undefined],
    ['null', null],
    ['empty', ''],
    ['malformed', 'not-a-date'],
    ['date only', '2026-12-21'],
    ['offset-less', '2026-12-21T22:30:00'],
    ['offset without minutes', '2026-12-21T22:30:00+08'],
    ['out-of-range offset hour', '2026-12-21T22:30:00+24:00'],
    ['out-of-range offset minute', '2026-12-21T22:30:00+08:60'],
    ['out-of-range clock hour', '2026-12-21T24:00:00Z'],
    ['impossible calendar date', '2026-02-30T22:30:00+08:00'],
    ['out-of-range month', '2026-13-01T22:30:00+08:00'],
  ])('rejects an unusable observation time: %s', (_name, obsTime) => {
    expect(parseObservationTime(obsTime)).toBeNull();
  });
});

describe('formatReadingAge', () => {
  it('uses minutes under an hour', () => {
    expect(formatReadingAge(0)).toBe('0 minutes old');
    expect(formatReadingAge(60_000)).toBe('1 minute old');
    expect(formatReadingAge(59 * 60_000 + 59_999)).toBe('59 minutes old');
  });

  it('uses hours from one hour through 48 hours', () => {
    expect(formatReadingAge(60 * 60_000)).toBe('1 hour old');
    expect(formatReadingAge(24 * 60 * 60_000)).toBe('24 hours old');
    expect(formatReadingAge(48 * 60 * 60_000 - 1)).toBe('47 hours old');
  });

  it('uses days from 48 hours', () => {
    expect(formatReadingAge(48 * 60 * 60_000)).toBe('2 days old');
    expect(formatReadingAge(72 * 60 * 60_000)).toBe('3 days old');
  });

  it('treats future clock skew as zero age', () => {
    expect(formatReadingAge(-5 * 60_000)).toBe('0 minutes old');
  });
});

describe('formatClothingIndexDate', () => {
  it('formats a date-only provider value without consulting a timezone', () => {
    expect(formatClothingIndexDate('2026-12-21')).toBe('Dec 21, 2026');
    expect(formatClothingIndexDate('2024-02-29')).toBe('Feb 29, 2024');
  });

  it.each([
    ['missing', undefined],
    ['null', null],
    ['empty', ''],
    ['date-time', '2026-12-21T00:00:00Z'],
    ['impossible date', '2026-02-30'],
    ['non-ISO date', 'Dec 21, 2026'],
  ])('returns null for an unusable index date: %s', (_name, date) => {
    expect(formatClothingIndexDate(date)).toBeNull();
  });
});
