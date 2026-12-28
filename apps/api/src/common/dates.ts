/*
 * Date helpers shared by all slices.
 *
 * node-pg parses PostgreSQL DATE columns as local-midnight Date objects, so:
 *  - String(date)           -> "Sun Nov 16 ..."  (invalid input for ::date)
 *  - date.toISOString()     -> previous day in time zones ahead of UTC (e.g. Africa/Cairo)
 *  - date.getFullYear()...  -> the exact stored calendar date  (correct)
 */

/** Normalises a pg DATE value (Date object or string) to `YYYY-MM-DD`. */
export function asIsoDate(value: unknown): string | undefined {
  if (value == null) return undefined;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return undefined;
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`;
  }
  const text = String(value).trim();
  // Already ISO-like (YYYY-MM-DD or an ISO timestamp)?
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(text);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const parsed = new Date(text);
  if (!Number.isNaN(parsed.getTime())) {
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${parsed.getFullYear()}-${pad(parsed.getMonth() + 1)}-${pad(parsed.getDate())}`;
  }
  return undefined;
}

/**
 * F8 - a query-string date filter that is blank is not a date.
 *
 * The screens send `from=&to=` when the date boxes are untouched, and
 * `''::date` is a hard error in Postgres, so the endpoint answered 500 instead
 * of "everything". Every service that feeds a filter into `::date` takes it
 * through here: a blank or whitespace value becomes `null`, which the queries
 * already read as "no bound".
 */
export function dateParam(value?: string | null): string | null {
  if (value == null) return null;
  const trimmed = String(value).trim();
  return trimmed === '' ? null : trimmed;
}

/** Today as `YYYY-MM-DD` in local time. */
export function todayIso(): string {
  return asIsoDate(new Date()) as string;
}

/**
 * F9 — adds whole months to an ISO date, clamping to the end of the target
 * month. `setMonth` rolls over instead: 31 January + 1 month became 3 March,
 * which made a three-installment plan starting on 31 January due on 3 March,
 * 31 March and 30 April — a plan that skips February and shifts every date
 * after it.
 */
export function addMonthsClamped(iso: string, months: number): string {
  const [year, month, day] = String(iso).slice(0, 10).split('-').map(Number);
  if (!year || !month || !day) return String(iso).slice(0, 10);
  const zeroBased = (month - 1) + months;
  const targetYear = year + Math.floor(zeroBased / 12);
  const targetMonth = ((zeroBased % 12) + 12) % 12;
  const lastDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  const clamped = Math.min(day, lastDay);
  return `${targetYear}-${String(targetMonth + 1).padStart(2, '0')}-${String(clamped).padStart(2, '0')}`;
}
