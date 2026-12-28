/**
 * Scheduler time math — wall-clock schedules in a real timezone.
 *
 * The server runs in UTC (containers do), but a month-end job must fire at
 * 02:00 Cairo time, not 02:00 UTC. Every conversion here goes through
 * `Intl.DateTimeFormat`, so DST transitions are handled by the platform's
 * timezone database rather than by a hard-coded offset.
 */

export interface ScheduleSpec {
  frequency: string; // 'daily' | 'monthly'
  dayOfMonth: number;
  hour: number;
  minute: number;
  timezone: string;
}

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  let cached = formatterCache.get(timeZone);
  if (!cached) {
    cached = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatterCache.set(timeZone, cached);
  }
  return cached;
}

export interface WallClock {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

/** The wall-clock reading of `date` in `timeZone`. */
export function zonedParts(date: Date, timeZone: string): WallClock {
  const parts = formatter(timeZone).formatToParts(date);
  const pick = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0);
  return {
    year: pick('year'),
    month: pick('month'),
    day: pick('day'),
    hour: pick('hour'),
    minute: pick('minute'),
    second: pick('second'),
  };
}

/** Minutes that `timeZone` is ahead of UTC at the given instant. */
export function tzOffsetMinutes(date: Date, timeZone: string): number {
  const parts = zonedParts(date, timeZone);
  const asUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  return Math.round((asUtc - date.getTime()) / 60000);
}

/** The UTC instant of a wall-clock time in `timeZone` (DST-safe two-pass). */
export function zonedToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timeZone: string,
): Date {
  const guess = Date.UTC(year, month - 1, day, hour, minute, 0);
  const firstOffset = tzOffsetMinutes(new Date(guess), timeZone);
  let instant = guess - firstOffset * 60000;
  const secondOffset = tzOffsetMinutes(new Date(instant), timeZone);
  if (secondOffset !== firstOffset) instant = guess - secondOffset * 60000;
  return new Date(instant);
}

const daysInMonth = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getUTCDate();

/** The day of the month a monthly schedule actually uses (clamped to month end). */
export function effectiveDay(spec: ScheduleSpec, year: number, month: number): number {
  return Math.min(Math.max(Number(spec.dayOfMonth) || 1, 1), daysInMonth(year, month));
}

/**
 * The first time this schedule is due strictly after `from`.
 * Scans day by day for at most ~two months, so it is exact for both daily and
 * monthly schedules (including day 31 in a 30-day month).
 */
export function nextRunAt(spec: ScheduleSpec, from: Date): Date {
  const zone = spec.timezone || 'Africa/Cairo';
  const start = zonedParts(from, zone);
  for (let offset = 0; offset <= 62; offset += 1) {
    const cursor = new Date(Date.UTC(start.year, start.month - 1, start.day + offset));
    const year = cursor.getUTCFullYear();
    const month = cursor.getUTCMonth() + 1;
    const day = cursor.getUTCDate();
    if (spec.frequency === 'monthly' && day !== effectiveDay(spec, year, month)) continue;
    const candidate = zonedToUtc(year, month, day, Number(spec.hour) || 0, Number(spec.minute) || 0, zone);
    if (candidate.getTime() > from.getTime()) return candidate;
  }
  // Unreachable for valid schedules; a year ahead is still a safe fallback.
  return new Date(from.getTime() + 365 * 24 * 3600 * 1000);
}

/** The calendar date (in the schedule's timezone) a fire belongs to. */
export function scheduledForDate(spec: ScheduleSpec, runAt: Date): string {
  const parts = zonedParts(runAt, spec.timezone || 'Africa/Cairo');
  return `${parts.year}-${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}`;
}

/** `YYYY-MM` of the month before `date`, in the schedule's timezone. */
export function previousMonthKey(date: Date, timeZone: string): string {
  const parts = zonedParts(date, timeZone);
  const cursor = new Date(Date.UTC(parts.year, parts.month - 2, 1));
  return `${cursor.getUTCFullYear()}-${String(cursor.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** `YYYY-MM-DD` of `date` in the schedule's timezone. */
export function todayKey(date: Date, timeZone: string): string {
  const parts = zonedParts(date, timeZone);
  return `${parts.year}-${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}`;
}
