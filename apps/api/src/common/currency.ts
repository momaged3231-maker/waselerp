import { BadRequestException } from '@nestjs/common';
import { PoolClient } from 'pg';

/**
 * Multi-currency helpers (F4).
 *
 * The rule the whole ERP follows:
 *   • the books live in ONE base currency (currencies.is_base);
 *   • a money document may be issued in another currency, keeps its own
 *     amount for printing/the customer (`foreign_*` columns), and posts its
 *     accounting effect in the BASE currency at the rate of ITS date.
 *
 * Rate convention: `rate` = units of the base currency per ONE unit of the
 * document currency (EGP per USD). The base currency always converts at 1.
 */

export interface DocumentCurrency {
  /** Company base currency — the currency of every accounting column. */
  baseCurrency: string;
  /** Currency of the document itself. */
  currencyCode: string;
  /** base per 1 unit of `currencyCode`. */
  exchangeRate: number;
  /** The date the rate was taken from (the document date). */
  rateDate: string;
  /** true when the document is not in the base currency. */
  isForeign: boolean;
  /** Where the rate came from — shown to the user, never guessed. */
  rateSource: 'base' | 'history' | 'master' | 'manual';
}

export function round2(value: number): number {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

export function round4(value: number): number {
  return Math.round((Number(value) + Number.EPSILON) * 10000) / 10000;
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

/** The company base currency; EGP only if the company never configured one. */
export async function baseCurrencyOf(client: PoolClient): Promise<string> {
  const { rows } = await client.query<{ currency_code: string }>(
    `SELECT currency_code FROM currencies WHERE is_base = true ORDER BY currency_code LIMIT 1`,
  );
  return rows[0]?.currency_code ?? 'EGP';
}

/**
 * The rate to use for `currencyCode` on `date`: the newest rate row on or
 * before that date, else the single rate kept on the currencies screen, else
 * the base currency itself.
 */
export async function resolveRate(
  client: PoolClient,
  currencyCode: string,
  date: string,
): Promise<{ rate: number; rateDate: string; source: 'base' | 'history' | 'master' }> {
  const code = String(currencyCode ?? '').trim().toUpperCase();
  const base = await baseCurrencyOf(client);
  const day = String(date ?? '').slice(0, 10) || todayIso();
  if (!code || code === base.toUpperCase()) return { rate: 1, rateDate: day, source: 'base' };

  const history = await client.query<{ rate: string; rate_date: string }>(
    `SELECT rate::text AS rate, rate_date::text AS rate_date
       FROM currency_rates
      WHERE currency_code = $1::text AND rate_date <= $2::date
      ORDER BY rate_date DESC
      LIMIT 1`,
    [code, day],
  );
  if (history.rows.length && Number(history.rows[0].rate) > 0) {
    return { rate: Number(history.rows[0].rate), rateDate: history.rows[0].rate_date, source: 'history' };
  }

  const master = await client.query<{ rate: string }>(
    `SELECT rate::text AS rate FROM currencies WHERE UPPER(currency_code) = $1::text`,
    [code],
  );
  if (master.rows.length && Number(master.rows[0].rate) > 0) {
    return { rate: Number(master.rows[0].rate), rateDate: day, source: 'master' };
  }
  throw new BadRequestException(
    `العملة ${code} غير معرّفة في شاشة العملات — أضفها وسعر صرفها أولًا`,
  );
}

/**
 * The company currency, refusing any other code with the message a cashier
 * sees. One wording, used by documents and by drawers alike, so the rule reads
 * the same wherever it is met.
 */
export async function companyCurrency(client: PoolClient, requested?: string | null): Promise<string> {
  const base = (await baseCurrencyOf(client)).toUpperCase();
  const code = String(requested ?? '').trim().toUpperCase();
  if (code && code !== base) {
    throw new BadRequestException(
      `عملة الشركة ${base} — لا يمكن استخدام ${code}. كل الأسعار والخزائن والمستندات بعملة الشركة، ` +
      `وتُختار عملة الشركة من شاشة العملات قبل بدء العمل`,
    );
  }
  return base;
}

/**
 * The currency of a document being written.
 *
 * F9 — always the company currency. The per-document currency is gone: see the
 * refusal below.
 */
export async function resolveDocumentCurrency(
  client: PoolClient,
  input: { currencyCode?: string | null; exchangeRate?: number | string | null; date?: string | null },
): Promise<DocumentCurrency> {
  const baseCode = await companyCurrency(client, input.currencyCode);
  const date = String(input.date ?? '').slice(0, 10) || todayIso();

  // F9 — the currency belongs to the COMPANY, not to the document.
  //
  // It is chosen when the company is set up, and every price, drawer and
  // document is in it. A per-document selector let a cashier turn a 380 EGP
  // item into a 380 USD sale, so a document asking for another currency is
  // refused instead of converted. A company that trades in another currency
  // runs another company in that currency.
  return {
    baseCurrency: baseCode,
    currencyCode: baseCode,
    exchangeRate: 1,
    rateDate: date,
    isForeign: false,
    rateSource: 'base',
  };
}

/**
 * True when the company has any document whose amounts are frozen in the
 * current currency. Changing the company currency after that would re-price
 * every one of them, so the change is refused instead.
 */
export async function companyHasDocuments(client: PoolClient): Promise<boolean> {
  const { rows } = await client.query<{ c: number }>(
    `SELECT (
       (SELECT count(*) FROM invoices) +
       (SELECT count(*) FROM vouchers) +
       (SELECT count(*) FROM cash_transactions)
     )::int AS c`,
  );
  return Number(rows[0]?.c ?? 0) > 0;
}

/** Foreign amount → base amount at the document rate. */
export function toBase(amount: number, rate: number): number {
  return round2(Number(amount) * Number(rate));
}

/** Base amount → the document-currency amount at the document rate. */
export function toForeign(amount: number, rate: number): number {
  if (!(Number(rate) > 0)) return round2(Number(amount));
  return round2(Number(amount) / Number(rate));
}

/**
 * A payment against a foreign-currency invoice at a rate that moved.
 *
 * The receivable was carried at the invoice rate; the money that arrives is
 * worth the payment rate. The gap is the FX difference the company really
 * earned or lost, and it is posted to FX_GAIN / FX_LOSS — never absorbed
 * silently into the customer's balance.
 *
 *   arBase      = what the receivable carried (relieved at the invoice rate)
 *   cashBase    = what the money is worth at the payment rate
 *   fxDifference = cashBase − arBase  (> 0 gain, < 0 loss)
 */
export function fxOnSettlement(
  foreignAmount: number,
  invoiceRate: number,
  paymentRate: number,
): { arBase: number; cashBase: number; fxDifference: number } {
  const arBase = round2(Number(foreignAmount) * Number(invoiceRate));
  const cashBase = round2(Number(foreignAmount) * Number(paymentRate));
  return { arBase, cashBase, fxDifference: round2(cashBase - arBase) };
}

/**
 * Stores a rate for a currency on a date and keeps the currencies screen's
 * single rate in step with the newest row (that column is what every legacy
 * caller still reads).
 */
export async function recordRate(
  client: PoolClient,
  input: { currencyCode: string; rateDate?: string | null; rate: number; source?: string | null; userId?: number | null },
): Promise<{ currencyCode: string; rateDate: string; rate: number }> {
  const code = String(input.currencyCode ?? '').trim().toUpperCase();
  if (!code) throw new BadRequestException('كود العملة مطلوب');
  const rate = Number(input.rate);
  if (!(rate > 0)) throw new BadRequestException('سعر الصرف يجب أن يكون أكبر من صفر');
  const base = await baseCurrencyOf(client);
  if (code === base.toUpperCase()) {
    throw new BadRequestException('سعر صرف العملة الأساسية ثابت عند 1 — غيّر العملة الأساسية من شاشة العملات بدل تعديل سعرها');
  }
  const day = String(input.rateDate ?? '').slice(0, 10) || todayIso();

  await client.query(
    `INSERT INTO currencies (currency_code, name, symbol, is_base, rate)
     VALUES ($1, $1, NULL, false, $2)
     ON CONFLICT (currency_code) DO UPDATE SET rate = EXCLUDED.rate, updated_at = now()`,
    [code, rate],
  );
  await client.query(
    `INSERT INTO currency_rates (currency_code, rate_date, rate, source, created_by)
     VALUES ($1, $2::date, $3, $4, $5)
     ON CONFLICT (currency_code, rate_date)
     DO UPDATE SET rate = EXCLUDED.rate, source = EXCLUDED.source, created_by = EXCLUDED.created_by`,
    [code, day, rate, input.source ?? 'manual', input.userId ?? null],
  );

  // The single rate on the currencies screen always mirrors the newest dated
  // row, so a caller that has no date (an old report, a legacy posting) never
  // converts with a rate the company already superseded.
  const newest = await client.query<{ rate: string; rate_date: string }>(
    `SELECT rate::text AS rate, rate_date::text AS rate_date FROM currency_rates
      WHERE currency_code = $1::text ORDER BY rate_date DESC LIMIT 1`,
    [code],
  );
  if (newest.rows.length && newest.rows[0].rate_date === day) {
    await client.query(
      'UPDATE currencies SET rate = $2::numeric, updated_at = now() WHERE currency_code = $1::text',
      [code, rate],
    );
  }
  return { currencyCode: code, rateDate: day, rate };
}
