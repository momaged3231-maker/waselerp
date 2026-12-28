import { apiFetch } from './api';

/**
 * Currency helpers for the screens that issue a money document (F4).
 *
 * The API owns the rules — the base currency, the dated rates, and the rate a
 * document gets on its date. This file only reads them, so a cashier sees the
 * same number the books will carry and there is no second copy of the logic.
 */

export interface CurrencyOption {
  currencyCode: string;
  name: string;
  symbol?: string | null;
  isBase: boolean;
  rate: number;
}

/**
 * The company's currencies. An empty list on failure, so a screen simply
 * hides the selector and keeps working in the base currency.
 */
export async function loadCurrencyOptions(): Promise<{ base: string; options: CurrencyOption[] }> {
  const rows = await apiFetch<any[]>('/accounting/currencies').catch(() => []);
  const options = (rows ?? []).map((row) => ({
    currencyCode: String(row.currencyCode ?? '').toUpperCase(),
    name: row.name ?? String(row.currencyCode ?? ''),
    symbol: row.symbol ?? null,
    isBase: !!row.isBase,
    rate: Number(row.rate ?? 1) || 1,
  })).filter((row) => !!row.currencyCode);
  const base = options.find((row) => row.isBase)?.currencyCode ?? 'EGP';
  return { base, options };
}

/** Dated rates of one currency, newest first, as the API stores them. */
export async function loadRates(currencyCode: string): Promise<any[]> {
  if (!currencyCode) return [];
  const result = await apiFetch<any>(`/accounting/currency-rates?currencyCode=${encodeURIComponent(currencyCode)}`)
    .catch(() => null);
  return result?.rates ?? [];
}

/**
 * The rate the API will use for a document dated `date`: the newest stored
 * rate on or before that date, else the single rate kept on the currency row.
 * Mirrors `common/currency.ts` resolveRate — same rule, same fallback.
 */
export function rateForDate(rates: any[], currency: CurrencyOption | undefined, date: string): number {
  if (!currency || currency.isBase) return 1;
  const day = String(date ?? '').slice(0, 10);
  const usable = (rates ?? [])
    .filter((row) => String(row.currencyCode ?? '').toUpperCase() === currency.currencyCode
      && String(row.rateDate ?? '').slice(0, 10) <= day)
    .sort((a, b) => String(b.rateDate).localeCompare(String(a.rateDate)));
  const rate = Number(usable[0]?.rate ?? currency.rate ?? 0);
  return rate > 0 ? rate : 1;
}

/** Foreign amount → base amount, the same rounding the API applies. */
export function toBaseAmount(amount: number, rate: number): number {
  return Math.round((Number(amount) * Number(rate) + Number.EPSILON) * 100) / 100;
}
