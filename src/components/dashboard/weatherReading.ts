/**
 * Presentation rules for the Dashboard weather reading (#525).
 *
 * The Service rejects unusable provider timestamps and never returns a reading
 * older than six hours. React Query keeps a response cached between refetches,
 * so the Widget mirrors those age boundaries from the provider's own `obsTime`:
 * the device clock only measures age, while the observation's calendar date,
 * clock time and UTC offset always come from the literal provider string.
 */

/** A reading is fresh through 30 minutes and outdated after that. */
export const STALE_AFTER_MS = 30 * 60 * 1000;

/**
 * Mirrors the Service's maximum reading age. An observation exactly six hours
 * old is still eligible (`stale: true`); anything older is not rendered.
 */
export const MAX_READING_AGE_MS = 6 * 60 * 60 * 1000;

const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
] as const;

/**
 * An ISO 8601 date-time whose UTC offset is explicit: `Z` or `±HH:MM`.
 * A timestamp without an offset is meaningless to the user and is rejected.
 */
const OBSERVATION_TIME_PATTERN =
  /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(?:([Zz])|([+-])(\d{2}):?(\d{2}))$/;

const CALENDAR_DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function gregorianDate(year: number, month: number, day: number): Date | null {
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(0, 0, 0, 0);
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return null;
  }
  return date;
}

export interface ParsedObservationTime {
  /** The provider instant in epoch milliseconds, used only to measure age. */
  epochMs: number;
  /** Provider-local display text, e.g. `Observed Dec 21, 2026, 22:30 (UTC+08:00)`. */
  label: string;
}

/**
 * Parses an offset-bearing ISO 8601 provider observation time and formats it in
 * the offset the provider sent. Never consults the device timezone or locale.
 */
export function parseObservationTime(
  obsTime: string | null | undefined,
): ParsedObservationTime | null {
  if (typeof obsTime !== 'string') return null;
  const match = OBSERVATION_TIME_PATTERN.exec(obsTime);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] ? Number(match[6]) : 0;
  const millisecond = match[7] ? Number(match[7].padEnd(3, '0').slice(0, 3)) : 0;

  if (hour > 23 || minute > 59 || second > 59) return null;

  let offsetMinutes = 0;
  let offsetLabel = 'UTC+00:00';
  if (!match[8]) {
    const offsetHours = Number(match[10]);
    const offsetMinutePart = Number(match[11]);
    if (offsetHours > 23 || offsetMinutePart > 59) return null;
    const sign = match[9] === '-' ? -1 : 1;
    offsetMinutes = sign * (offsetHours * 60 + offsetMinutePart);
    offsetLabel = `UTC${match[9]}${pad2(offsetHours)}:${pad2(offsetMinutePart)}`;
  }

  const date = gregorianDate(year, month, day);
  if (!date) return null;

  date.setUTCHours(hour, minute, second, millisecond);
  if (
    date.getUTCHours() !== hour ||
    date.getUTCMinutes() !== minute ||
    date.getUTCSeconds() !== second ||
    date.getUTCMilliseconds() !== millisecond
  ) {
    return null;
  }

  return {
    epochMs: date.getTime() - offsetMinutes * 60 * 1000,
    label: `Observed ${MONTHS[month - 1]} ${day}, ${year}, ${pad2(hour)}:${pad2(minute)} (${offsetLabel})`,
  };
}

/**
 * Formats an observation age in readable units: minutes under an hour, hours
 * under 48 hours, then days. Negative (clock-skewed) ages read as zero.
 */
export function formatReadingAge(ageMs: number): string {
  const age = Math.max(0, ageMs);
  const minutes = Math.floor(age / 60_000);
  if (minutes < 60) {
    return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'} old`;
  }
  const hours = Math.floor(minutes / 60);
  if (hours < 48) {
    return `${hours} ${hours === 1 ? 'hour' : 'hours'} old`;
  }
  const days = Math.floor(hours / 24);
  return `${days} ${days === 1 ? 'day' : 'days'} old`;
}

/**
 * Formats the Service's date-only `clothingIndexDate` without involving a
 * timezone. Returns null when the value is missing or not a Gregorian date.
 */
export function formatClothingIndexDate(date: string | null | undefined): string | null {
  if (typeof date !== 'string') return null;
  const match = CALENDAR_DATE_PATTERN.exec(date);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!gregorianDate(year, month, day)) return null;
  return `${MONTHS[month - 1]} ${day}, ${year}`;
}
