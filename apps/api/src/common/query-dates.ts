import { NextFunction, Request, Response } from 'express';

/**
 * F8 — a blank filter is not a date.
 *
 * The screens send `?from=&to=` when a date box is untouched, and `''::date`
 * is a hard error in Postgres: every report that interpolated the parameter
 * answered 500 instead of "everything". Two report endpoints were patched by
 * hand; this closes the pattern for every endpoint at once, before Nest binds
 * the query, by dropping a blank value for a date-shaped parameter so the
 * controller sees it as absent.
 *
 * Only date-shaped keys are touched: a blank `search=` or `status=` keeps its
 * current meaning everywhere.
 */
const DATE_QUERY_KEYS = new Set([
  'from',
  'to',
  'date',
  'asof',
  'fromdate',
  'todate',
  'startdate',
  'enddate',
  'from_date',
  'to_date',
  'start_date',
  'end_date',
]);

export function normalizeBlankDateQuery(req: Request, _res: Response, next: NextFunction): void {
  const query = req.query as Record<string, unknown>;
  for (const key of Object.keys(query)) {
    if (!DATE_QUERY_KEYS.has(key.toLowerCase())) continue;
    const value = query[key];
    if (typeof value === 'string' && value.trim() === '') delete query[key];
  }
  next();
}
