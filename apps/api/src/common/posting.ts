import { BadRequestException } from '@nestjs/common';
import { PoolClient } from 'pg';
import { baseCurrencyOf } from './currency';

/**
 * Double-entry posting engine.
 *
 * Every business document that has a financial impact (invoice, cash
 * movement, salary run…) posts a balanced journal through this module so
 * the general ledger always reconciles with the operational tables.
 *
 * All helpers take a `PoolClient` on purpose: posting must happen inside the
 * same transaction as the document it originates from, so a failed document
 * never leaves a half-posted ledger behind.
 */

export interface JournalLineInput {
  accountId: number;
  debit?: number;
  credit?: number;
  description?: string;
  costCenterId?: number | null;
  partyId?: number | null;
}

export interface JournalInput {
  branchId: number;
  journalDate?: string;
  journalType?: number;
  description?: string;
  sourceType?: string;
  sourceId?: number | bigint | null;
  lines: JournalLineInput[];
  currencyCode?: string;
  exchangeRate?: number;
  userId?: number | null;
  /** Overrides the default `journal:<branch>` numbering sequence. */
  sequenceKey?: string;
  /** Set to false to keep the journal in draft (status 1). */
  post?: boolean;
  /**
   * Allows the engine to absorb a rounding residual of one cent into the
   * largest line. Used by the automatic postings (invoices, vouchers) where
   * the document totals are already rounded; manual journals stay strict.
   */
  autoBalance?: boolean;
  /**
   * EXPLICIT EXCEPTION: post into a locked/closed period under an independent,
   * narrowly-scoped permission (accounting.backpost — enforced by the caller).
   * The reason is mandatory and is written to activity_log; backposted journals
   * never arrive through the automatic document flows.
   */
  backpostReason?: string | null;
  ip?: string; // TD-62 — caller's ip, used by the period.backpost audit row
}

export interface MappedAccount {
  accountId: number;
  code: string;
  name: string;
  accountType: number;
}

/** Reads a business-concept → GL account mapping. Returns null when unmapped. */
export async function resolveMapping(client: PoolClient, key: string): Promise<MappedAccount | null> {
  const { rows } = await client.query<any>(
    `SELECT a.account_id AS "accountId", a.code, a.name, a.account_type AS "accountType"
       FROM gl_mappings m JOIN gl_accounts a ON a.account_id = m.account_id
      WHERE m.mapping_key = $1`,
    [key],
  );
  return rows.length ? rows[0] : null;
}

/** Same as resolveMapping but throws when the concept is not mapped yet. */
export async function requireMapping(client: PoolClient, key: string, label: string): Promise<MappedAccount> {
  const mapping = await resolveMapping(client, key);
  if (!mapping) {
    throw new BadRequestException(
      `لم يتم ربط الحساب المحاسبي لـ ${label} بعد. أضف الربط من شاشة الإعدادات المحاسبية.`,
    );
  }
  return mapping;
}

/**
 * Finds the accounting period covering `date`.
 * A period with an explicit end date wins over the open-ended catch-all
 * period so that closing a month really locks that month.
 */
export async function resolvePeriod(
  client: PoolClient,
  branchId: number,
  date: string,
): Promise<{ periodId: number | null; isClosed: boolean; manualLock: boolean; name: string | null }> {
  const { rows } = await client.query<any>(
    `SELECT period_id, is_closed, manual_lock, name
       FROM periods
      WHERE branch_id = $1::int
        AND start_date <= $2::date
        AND (end_date IS NULL OR end_date >= $2::date)
      ORDER BY (end_date IS NULL) ASC, start_date DESC
      LIMIT 1`,
    [branchId, date],
  );
  if (!rows.length) return { periodId: null, isClosed: false, manualLock: false, name: null };
  return {
    periodId: Number(rows[0].period_id),
    isClosed: !!rows[0].is_closed,
    manualLock: !!rows[0].manual_lock,
    name: rows[0].name,
  };
}

/**
 * Throws when the target date falls inside a locked accounting or
 * administratively-locked period. The ONLY exception is an explicitly
 * backposted journal under `accounting.backpost` (the caller enforces the
 * permission) with a mandatory reason — every automatic document flow stays
 * blocked unconditionally.
 */
export async function assertPeriodOpen(
  client: PoolClient,
  branchId: number,
  date: string,
  opts?: { backpostReason?: string | null; backpostUserId?: number | null },
): Promise<number | null> {
  const period = await resolvePeriod(client, branchId, date);
  if (period.isClosed) {
    if (opts?.backpostReason?.trim()) {
      await client.query(
        `INSERT INTO activity_log (user_id, branch_id, action, entity, entity_id, details, ip_address) VALUES ($1::int,$2::int,'period.backpost','period',$3::bigint,$4,NULLIF(current_setting('wasel.ip',true),''))`,
        [opts.backpostUserId ?? null, branchId, period.periodId,
          `ترحيل بتصريح إلى فترة مقفولة «${period.name}» — ${opts.backpostReason.trim()}`],
      );
      return period.periodId;
    }
    throw new BadRequestException(`الفترة المحاسبية «${period.name}» مقفلة ولا تقبل ترحيل جديد`);
  }
  if (period.manualLock) {
    if (opts?.backpostReason?.trim()) {
      await client.query(
        `INSERT INTO activity_log (user_id, branch_id, action, entity, entity_id, details, ip_address) VALUES ($1::int,$2::int,'period.backpost','period',$3::bigint,$4,NULLIF(current_setting('wasel.ip',true),''))`,
        [opts.backpostUserId ?? null, branchId, period.periodId,
          `ترحيل بتصريح إلى فترة مقفولة إداريًا «${period.name}» — ${opts.backpostReason.trim()}`],
      );
      return period.periodId;
    }
    throw new BadRequestException(`الفترة «${period.name}» مقفولة إداريًا ولا تقبل ترحيل قيود — أزل القفلة الإدارية أولًا`);
  }
  return period.periodId;
}

/** Allocates the next journal number for a branch. */
export async function nextJournalNumber(client: PoolClient, branchId: number, sequenceKey?: string): Promise<string> {
  const { rows } = await client.query<{ last_number: string }>(
    `INSERT INTO number_sequences (sequence_key, last_number) VALUES ($1, 1)
     ON CONFLICT (sequence_key) DO UPDATE SET last_number = number_sequences.last_number + 1
     RETURNING last_number`,
    [sequenceKey ?? `journal:${branchId}`],
  );
  const year = new Date().getFullYear();
  return `JV-${year}-${String(rows[0].last_number).padStart(6, '0')}`;
}

function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

/**
 * Writes a balanced journal.
 *
 * Rules enforced here (not in the callers):
 *  - at least two lines,
 *  - every line has either a debit or a credit, never both,
 *  - total debits equal total credits,
 *  - the target period is open.
 */
export async function postJournal(client: PoolClient, input: JournalInput): Promise<number> {
  const lines = (input.lines ?? []).filter((line) => line.accountId && Number.isFinite(Number(line.accountId)));
  if (lines.length < 2) throw new BadRequestException('القيد المحاسبي يحتاج سطرين على الأقل');

  // Control account protection (D-17, Option A): reject manual entries on control accounts.
  // Allowlist approach: only automated source types may post to control accounts.
  // Default-deny: any new source type is rejected until explicitly added.
  const AUTOMATED_SOURCES = new Set([
    'asset_depreciation', 'asset_disposal', 'bank_expense', 'bank_recon',
    'bank_recon_classification', 'branch_transfer', 'branch_transfer_cancel',
    'cash', 'cash_transaction', 'cash_transfer', 'check', 'check_collect',
    'check_reversal', 'employee_advance', 'fixed_asset', 'installment',
    'invoice', 'maintenance_ticket', 'opening_balance', 'period_close',
    'recurring', 'reversal', 'salary_pay', 'salary_payment', 'shift',
    'stock_count', 'stock_transfer', 'stock_voucher', 'voucher', 'year_closing',
    // Phase-2 purchases — added in P3.3 before B1/B3/B4 build
    'grn', 'purchase_invoice', 'supplier_payment',
    // B5.2 — sales returns post to control accounts (AR / VAT / INVENTORY / COGS)
    'sale_return',
    // B5.3 — gift/sample returns reinstate inventory against GIFT_EXPENSE
    'gift_return',
    // B5.4 — credit notes: contra-revenue + VAT output / AR (no stock, no COGS)
    'sales_credit_note',
    // TD-53/54 P1 — supplier claims & VAT reversal (DEC-PURCH-027 v2) post to control accounts.
    'supplier_claim', 'supplier_vat_reversal',
    'supplier_credit_note',
    'supplier_claim_replacement',
    'supplier_advance_from_ap',
    // DAA-08 — supplier advances post to control accounts (AP)
    'supplier_advance_received', 'supplier_advance_applied',
    // DAA-10 — landed cost capitalizes freight into INVENTORY / COGS
    'landed_cost',
    'settlement_discount',
    'customer_advance_received', 'customer_advance_applied',
    'nrv_write_down',
    'nrv_write_down_reversal',
    // F4 — the FX result of settling a foreign invoice moves AR/AP by itself
    'fx_difference',
  ]);
  const accountIds = [...new Set(lines.map((l) => Number(l.accountId)))];
  const { rows: acctRows } = await client.query<{ account_id: number; is_control: boolean; code: string; name: string; require_cost_center: boolean }>(
    `SELECT account_id, is_control, code, name, require_cost_center FROM gl_accounts WHERE account_id = ANY($1::int[])`,
    [accountIds],
  );
  const controlAcct = acctRows.find((r) => r.is_control);
  if (controlAcct && !AUTOMATED_SOURCES.has(input.sourceType ?? '')) {
    throw new BadRequestException(
      `لا يمكن إنشاء قيد يدوي على حساب تحكّمي: ${controlAcct.name} (${controlAcct.code})`,
    );
  }

  // `require_cost_center` is a real policy flag, not decoration: an account that
  // demands a cost centre rejects any line posted without one.
  const requiresCc = new Map(
    acctRows.filter((r) => r.require_cost_center).map((r) => [Number(r.account_id), r]),
  );
  if (requiresCc.size) {
    for (const line of lines) {
      const account = requiresCc.get(Number(line.accountId));
      if (account && !line.costCenterId) {
        throw new BadRequestException(
          `الحساب ${account.name} (${account.code}) يتطلب مركز تكلفة على كل سطر`,
        );
      }
    }
  }

  // Foreign-currency journals: amounts stay in the base currency (debit/credit),
  // the rate converts them back to the document currency for `foreign_amount`.
  // F4 — the base currency is the company's own (currencies.is_base), never a
  // hard-coded EGP: a company that books in SAR must not convert its own money.
  const baseCode = (await baseCurrencyOf(client)).toUpperCase();
  const currencyCode = String(input.currencyCode ?? baseCode).trim().toUpperCase() || baseCode;
  let exchangeRate = input.exchangeRate === undefined || input.exchangeRate === null
    ? NaN
    : Number(input.exchangeRate);
  if (currencyCode !== baseCode) {
    const { rows: currencyRows } = await client.query<{ currency_code: string; rate: string }>(
      'SELECT currency_code, rate::text AS rate FROM currencies WHERE UPPER(currency_code) = $1::text',
      [currencyCode],
    );
    if (!currencyRows.length) throw new BadRequestException(`العملة ${currencyCode} غير معرّفة في شاشة العملات`);
    // No explicit rate → fall back to the rate maintained in the currencies screen.
    if (!Number.isFinite(exchangeRate) || exchangeRate <= 0) {
      exchangeRate = Number(currencyRows[0].rate);
    }
  }
  if (!Number.isFinite(exchangeRate) || exchangeRate <= 0) exchangeRate = 1;

  let totalDebit = 0;
  let totalCredit = 0;
  const normalised = lines.map((line, index) => {
    const debit = round2(Number(line.debit ?? 0));
    const credit = round2(Number(line.credit ?? 0));
    if (debit < 0 || credit < 0) throw new BadRequestException('قيمة مدين أو دائن سالبة غير مسموحة');
    if (debit === 0 && credit === 0) throw new BadRequestException('سطر بقيمة صفر غير مسموح');
    if (debit > 0 && credit > 0) throw new BadRequestException('السطر لا يكون مدينًا ودائنًا في الوقت نفسه');
    totalDebit += debit;
    totalCredit += credit;
    return { ...line, debit, credit, lineNo: index + 1 };
  });

  if (Math.abs(totalDebit - totalCredit) > 0.005) {
    if (!input.autoBalance || Math.abs(totalDebit - totalCredit) > 0.05) {
      throw new BadRequestException(
        `القيد غير متوازن: المدين ${totalDebit.toFixed(2)} والدائن ${totalCredit.toFixed(2)}`,
      );
    }
    // Absorb the rounding residual into the largest line of the journal.
    const residual = round2(totalDebit - totalCredit);
    let target = normalised[0];
    for (const line of normalised) {
      if (Math.abs(line.debit) + Math.abs(line.credit) > Math.abs(target.debit) + Math.abs(target.credit)) {
        target = line;
      }
    }
    if (target.debit > 0) target.debit = round2(target.debit - residual);
    else target.credit = round2(target.credit + residual);
    totalDebit = normalised.reduce((sum, line) => sum + line.debit, 0);
    totalCredit = normalised.reduce((sum, line) => sum + line.credit, 0);
  }

  // TD-62: carry the caller ip into this transaction's audit context.
  if (input.ip) await client.query("SELECT set_config('wasel.ip',$1,true)", [input.ip]);
  const journalDate = input.journalDate ?? new Date().toISOString().slice(0, 10);
  const periodId = await assertPeriodOpen(client, input.branchId, journalDate, {
    backpostReason: input.backpostReason ?? null,
    backpostUserId: input.userId ?? null,
  });
  const journalNo = await nextJournalNumber(client, input.branchId, input.sequenceKey);

  const header = await client.query<{ journal_id: number }>(
    `INSERT INTO gl_journals
       (journal_no, journal_date, journal_type, branch_id, period_id, description, status,
        source_type, source_id, currency_code, exchange_rate, total_debit, total_credit,
        created_by, posted_at)
     VALUES ($1::text, $2::date, $3::int, $4::int, $5::int, $6::text, $7::smallint, $8::text, $9::bigint,
             $10::text, $11::numeric, $12::numeric, $13::numeric, $14::int,
             CASE WHEN $7::smallint = 2 THEN now() ELSE NULL END)
     RETURNING journal_id`,
    [
      journalNo, journalDate, input.journalType ?? 1, input.branchId, periodId,
      input.description ?? null, input.post === false ? 1 : 2,
      input.sourceType ?? null, input.sourceId ?? null,
      currencyCode, exchangeRate, totalDebit, totalCredit, input.userId ?? null,
    ],
  );
  const journalId = Number(header.rows[0].journal_id);

  for (const line of normalised) {
    const baseAmount = line.debit || line.credit;
    await client.query(
      `INSERT INTO gl_entries
         (journal_id, line_no, account_id, debit, credit, description, cost_center_id,
          party_id, branch_id, currency_code, foreign_amount, exchange_rate)
       VALUES ($1::bigint, $2::int, $3::int, $4::numeric, $5::numeric, $6::text, $7::int,
               $8::int, $9::int, $10::text, $11::numeric, $12::numeric)`,
      [
        journalId, line.lineNo, line.accountId, line.debit, line.credit,
        line.description ?? null, line.costCenterId ?? null, line.partyId ?? null,
        input.branchId, currencyCode, round2(baseAmount / exchangeRate),
        exchangeRate,
      ],
    );
  }

  return journalId;
}

/**
 * Creates the mirror image of an existing journal (same amounts, swapped
 * sides). Used to reverse a document that was cancelled.
 */
export async function reverseJournal(
  client: PoolClient,
  journalId: number,
  options: {
    userId?: number | null; date?: string; description?: string; journalType?: number;
    /** F3b — documented authority to post into a closed period. */
    backpostReason?: string | null;
  } = {},
): Promise<number | null> {
  const { rows } = await client.query<any>(
    `SELECT j.journal_id, j.branch_id, j.journal_date, j.description,
            e.account_id, e.debit, e.credit, e.description AS line_description,
            e.cost_center_id, e.party_id, e.currency_code, e.exchange_rate
       FROM gl_journals j JOIN gl_entries e ON e.journal_id = j.journal_id
      WHERE j.journal_id = $1::bigint`,
    [journalId],
  );
  if (!rows.length) return null;

  const header = rows[0];
  return postJournal(client, {
    branchId: Number(header.branch_id),
    // F3 — a reversal belongs to the period of the journal it reverses. Dating
    // it today moved an old document's correction into the current month: a
    // 15 September invoice edited in December changed September and December
    // while the year total stayed right. A caller that genuinely wants a
    // different date passes one explicitly.
    journalDate: options.date ?? String(header.journal_date).slice(0, 10),
    journalType: options.journalType ?? header.journal_type,
    description: options.description ?? `عكس قيد ${header.description ?? ''}`.trim(),
    sourceType: 'reversal',
    sourceId: journalId,
    userId: options.userId ?? null,
    backpostReason: options.backpostReason ?? null,
    // F4 — a reversal keeps the currency and rate of the journal it reverses:
    // the entry amounts are base, and the document figure they came from is
    // still stated in that document's own currency.
    currencyCode: header.currency_code ?? undefined,
    exchangeRate: Number(header.exchange_rate ?? 1) || 1,
    lines: rows.map((row: any) => ({
      accountId: Number(row.account_id),
      debit: Number(row.credit),
      credit: Number(row.debit),
      description: row.line_description,
      costCenterId: row.cost_center_id,
      partyId: row.party_id,
    })),
  });
}

/** Marks a journal as void without touching the entries (audit friendly). */
export async function voidJournal(client: PoolClient, journalId: number): Promise<void> {
  await client.query(
    `UPDATE gl_journals SET status = 3, posted_at = NULL WHERE journal_id = $1::bigint`,
    [journalId],
  );
}

// --------------------------------------------------------------------- //
//  Document posting
// --------------------------------------------------------------------- //

export interface InvoicePostingInput {
  branchId: number;
  invoiceType: number;          // 1 sale, 2 purchase, 3 sales return, 4 purchase return
  invoiceId: number;
  invoiceNo: string;
  partyId?: number | null;
  cashAccountId?: number | null;
  paidAmount: number;
  remaining: number;
  /** One entry per collected payment (cash, card, bank transfer…). */
  payments?: { glAccountId: number; amount: number }[];
  /** Gross sales value before any discount (quantity × unit price). */
  grossSales: number;
  /** Line discounts + header discount. */
  discountTotal: number;
  /** Discount applied on the invoice header only (used for purchases). */
  headerDiscount?: number;
  /** Tax collected / paid on the document. */
  taxTotal: number;
  /** Delivery fee collected with the order (revenue of its own). */
  deliveryFee?: number;
  /** Restaurant service charge (per guest) — credited to its own account. */
  serviceCharge?: number;
  /** Goods value at cost (used for COGS / inventory). */
  costTotal: number;
  /** B5.3 — damaged portion of a sales return at original cost (Dr 5112 instead of Inventory). */
  damagedCost?: number;
  /**
   * Value of GRN lines matched to this purchase invoice (Σ link.qty × receipt_line.unit_cost).
   * When 0 (no prior GRN), GRNI is debited with the full invoice net (invoice-first path).
   */
  grnProvisional?: number;
  /**
   * F1 — the part of a purchase invoice's net that a GRN did NOT already
   * receive, i.e. the goods the invoice itself brings into stock. It debits
   * INVENTORY instead of GRNI, and PPV is measured on the matched part only.
   */
  matchedInvoiceValue?: number;
  /**
   * F1 — for a purchase return, whether the parent document actually put the
   * goods into inventory (a GRN, or an invoice-first purchase after F1).
   * Falls back to `parentHasGrnLinks` when absent.
   */
  parentDebitedInventory?: boolean;
  /**
   * DAA-07 — for purchase returns (type 4), whether the parent purchase invoice
   * had GRN links. If false (invoice-first), the return credits GRNI instead of
   * INVENTORY, because the original invoice debited GRNI not INVENTORY.
   */
  parentHasGrnLinks?: boolean;
  /**
   * DAA-10 — landed-cost (freight) portion included in a purchase return's
   * costTotal. The supplier credits only the goods value, so the freight
   * share leaving inventory is debited to PPV to keep the journal balanced.
   */
  landedCostAmount?: number;
  userId?: number | null;
  journalDate?: string;
  /** F4 — currency the document was issued in (defaults to the company base). */
  currencyCode?: string;
  /** F4 — base units per 1 unit of `currencyCode` on the document date. */
  exchangeRate?: number;
  /** F3b — documented authority to post into a closed period. */
  backpostReason?: string | null;
}

export async function cashAccountGlId(client: PoolClient, cashAccountId?: number | null): Promise<number | null> {
  if (!cashAccountId) return null;
  const { rows } = await client.query<{ gl_account_id: number | null }>(
    'SELECT gl_account_id FROM cash_accounts WHERE cash_account_id = $1::int',
    [cashAccountId],
  );
  if (rows.length && rows[0].gl_account_id) return Number(rows[0].gl_account_id);
  const mapping = await resolveMapping(client, 'CASH');
  return mapping?.accountId ?? null;
}

/**
 * Posts the double-entry journal of an invoice.
 *
 * Sale (1)          Dr Cash/AR  ·  Dr Discount allowed ·  Cr Sales ·  Cr VAT output
 *                   Dr Cost of sales · Cr Inventory
 * Purchase (2)      Dr Inventory · Dr VAT input · Cr Cash/AP · Cr Purchase discount
 * Sales return (3)  exact mirror of a sale
 * Purchase ret (4)  exact mirror of a purchase
 *
 * Returns the journal id, or null when general ledger posting is disabled.
 */
export async function postInvoiceJournal(
  client: PoolClient,
  input: InvoicePostingInput,
): Promise<number | null> {
  const enabled = await client.query<{ setting_value: string | null }>(
    `SELECT setting_value FROM app_settings WHERE setting_key = 'EnableGLPosting'`,
  );
  if (enabled.rows.length && enabled.rows[0].setting_value === 'false') return null;

  const isSale = input.invoiceType === 1;
  const isPurchase = input.invoiceType === 2;
  const isSalesReturn = input.invoiceType === 3;
  const isPurchaseReturn = input.invoiceType === 4;
  const isGiftReturn = input.invoiceType === 5;
  const isCreditNote = input.invoiceType === 6;
  if (!isSale && !isPurchase && !isSalesReturn && !isPurchaseReturn && !isGiftReturn && !isCreditNote) return null;

  // Accounts per document type. A return is the exact mirror of its origin.
  const salesKey = isSale ? 'SALES' : 'SALES_RETURNS';
  const vatKey = isSale || isSalesReturn || isCreditNote ? 'VAT_OUTPUT' : 'VAT_INPUT';
  const costKey = isSale || isSalesReturn ? 'COGS' : null;
  const receivableKey = isSale || isSalesReturn || isCreditNote ? 'AR' : 'AP';
  const discountKey = isSale || isSalesReturn ? 'DISCOUNT' : 'PURCHASE_DISCOUNT';

  const [sales, vat, receivable, discount, stock, cost, cash, grni, ppv, damage, giftExpense, allowance] = await Promise.all([
    isSale || isSalesReturn
      ? requireMapping(client, salesKey, 'المبيعات')
      : Promise.resolve(null),
    requireMapping(client, vatKey, 'ضريبة القيمة المضافة'),
    requireMapping(client, receivableKey, 'الذمم'),
    requireMapping(client, discountKey, 'الخصم'),
    requireMapping(client, 'INVENTORY', 'المخزون'),
    costKey ? requireMapping(client, costKey, 'تكلفة المبيعات') : Promise.resolve(null),
    cashAccountGlId(client, input.cashAccountId),
    isPurchase ? requireMapping(client, 'GRNI', 'بضاعة مستلمة غير مفوترة') : Promise.resolve(null),
    isPurchase || isPurchaseReturn ? requireMapping(client, 'PPV', 'فروق أسعار الشراء') : Promise.resolve(null),
    isSalesReturn ? requireMapping(client, 'DAMAGE_EXPENSE', 'تالف وهادر') : Promise.resolve(null),
    isGiftReturn ? requireMapping(client, 'GIFT_EXPENSE', 'هدايا وعينات') : Promise.resolve(null),
    isCreditNote ? requireMapping(client, 'SALES_ALLOWANCES', 'مخصصات المبيعات') : Promise.resolve(null),
  ]);

  const debit: JournalLineInput[] = [];
  const credit: JournalLineInput[] = [];
  const pushDebit = (amount: number, accountId: number, description: string, partyId?: number | null) => {
    if (Math.abs(amount) < 0.005) return;
    debit.push({ accountId, debit: amount, credit: 0, description, partyId: partyId ?? null });
  };
  const pushCredit = (amount: number, accountId: number, description: string, partyId?: number | null) => {
    if (Math.abs(amount) < 0.005) return;
    credit.push({ accountId, debit: 0, credit: amount, description, partyId: partyId ?? null });
  };

  // Revenue side ------------------------------------------------------------
  // Every collected payment has its own account (cash, card settlement…),
  // so the drawer and the ledger always tell the same story.
  const paymentLines = (input.payments ?? []).filter((payment) => payment.amount > 0.004);
  if (!paymentLines.length && input.paidAmount > 0.004 && cash) {
    paymentLines.push({ glAccountId: cash, amount: input.paidAmount });
  }

  if (isSale) {
    for (const payment of paymentLines) {
      pushDebit(payment.amount, payment.glAccountId, 'تحصيل');
    }
    pushDebit(input.remaining, receivable.accountId, 'ذمم عملاء', input.partyId);
    pushDebit(input.discountTotal, discount.accountId, 'خصم مسموح به');
    pushCredit(input.grossSales, sales.accountId, 'إيرادات المبيعات');
    if (Number(input.deliveryFee ?? 0) > 0) {
      const delivery = await resolveMapping(client, 'DELIVERY_FEE');
      pushCredit(
        Number(input.deliveryFee),
        delivery?.accountId ?? sales.accountId,
        'إيرادات التوصيل',
      );
    }
    if (Number(input.serviceCharge ?? 0) > 0) {
      const service = await resolveMapping(client, 'SERVICE_CHARGE');
      if (service) {
        pushCredit(Number(input.serviceCharge), service.accountId, 'إيرادات الخدمة');
      }
    }
    pushCredit(input.taxTotal, vat.accountId, 'ضريبة القيمة المضافة (مخرجات)');
    // Cost of sales
    pushDebit(input.costTotal, cost.accountId, 'تكلفة المبيعات');
    pushCredit(input.costTotal, stock.accountId, 'خروج مخزون');
  } else if (isPurchase) {
    // B2 — purchase invoice posts to GRNI (not INVENTORY). No stock movement here;
    // stock is added only by the GRN slice (B1).
    //  grnProvisional = Σ(link.qty × receipt_line.unit_cost), the matched GRN value.
    //  When 0 (no matched GRN), the full invoice net debits GRNI (invoice-first path).
    //  PPV = invoice net − matched GRN value (Dr if >0, Cr if <0).
    const invoiceNet = input.costTotal;
    const matched = Number(input.grnProvisional ?? 0);
    // F1 — the invoice's own goods-in (no GRN behind it) goes straight to
    // inventory at the invoice price; only the quantity a GRN already
    // received settles GRNI, so a receipt plus an invoice never counts twice.
    const matchedInvoice = Math.min(Math.max(Number(input.matchedInvoiceValue ?? 0), 0), invoiceNet);
    const inventoryDebit = round2(invoiceNet - matchedInvoice);
    const ppvAmount = round2(matchedInvoice - matched);
    if (inventoryDebit > 0.005) {
      pushDebit(inventoryDebit, stock.accountId, 'مخزون — فاتورة شراء بلا محضر استلام');
    }
    if (matched > 0.005) pushDebit(matched, grni.accountId, 'GRNI — فاتورة شراء', input.partyId);
    if (ppvAmount > 0.005) pushDebit(ppvAmount, ppv.accountId, 'فروق أسعار الشراء');
    else if (ppvAmount < -0.005) pushCredit(-ppvAmount, ppv.accountId, 'فروق أسعار الشراء (دائن)');
    pushDebit(input.taxTotal, vat.accountId, 'ضريبة القيمة المضافة (مدخلات)');
    pushCredit(Number(input.headerDiscount ?? 0), discount.accountId, 'خصم الموردين');
    for (const payment of paymentLines) {
      pushCredit(payment.amount, payment.glAccountId, 'سداد');
    }
    pushCredit(input.remaining, receivable.accountId, 'ذمم موردين', input.partyId);
  } else if (isSalesReturn) {
    // Sales return: mirror image of a sale.
    for (const payment of paymentLines) {
      pushCredit(payment.amount, payment.glAccountId, 'سداد مرتجع');
    }
    pushCredit(input.remaining, receivable.accountId, 'ذمم عملاء', input.partyId);
    pushCredit(input.discountTotal, discount.accountId, 'عكس خصم مسموح به');
    pushDebit(input.grossSales, sales.accountId, 'مردودات المبيعات');
    pushDebit(input.taxTotal, vat.accountId, 'عكس ضريبة القيمة المضافة (مخرجات)');
    // B5.3 — only the GOOD portion re-enters sellable inventory; the damaged
    // portion is expensed to 5112, while COGS is reversed for the full quantity.
    const damagedCost = Math.min(Number(input.damagedCost ?? 0), Number(input.costTotal));
    pushDebit(round2(Number(input.costTotal) - damagedCost), stock.accountId, 'دخول مخزون');
    if (damagedCost > 0.005 && damage) pushDebit(round2(damagedCost), damage.accountId, 'تلف مرتجع مبيعات');
    pushCredit(input.costTotal, cost.accountId, 'عكس تكلفة المبيعات');
  } else if (isCreditNote) {
    // B5.4 — financial-only settlement: contra-revenue + VAT output / AR.
    // No inventory movement, no COGS, no cash.
    pushDebit(input.grossSales, allowance.accountId, 'مخصص مبيعات — إشعار دائن');
    if (Number(input.taxTotal) > 0.005) {
      pushDebit(input.taxTotal, vat.accountId, 'عكس ضريبة القيمة المضافة (مخرجات)');
    }
    pushCredit(input.remaining, receivable.accountId, 'ذمم عملاء — إشعار دائن', input.partyId);
  } else if (isGiftReturn) {
    // B5.3 review fix — reinstate the returned gift at its receipt cost so the
    // subsidiary inventory value and GL account 1104 stay aligned. No AR/VAT/revenue.
    pushDebit(input.costTotal, stock.accountId, 'استلام هدية عائدة');
    if (giftExpense) pushCredit(input.costTotal, giftExpense.accountId, 'عكس هدية عائدة');
  } else {
    // Purchase return: mirror image of a purchase.
    // DAA-07 — if parent had no GRN links (invoice-first), the original
    // purchase debited GRNI (not INVENTORY). The return must credit GRNI
    // to reverse it, not INVENTORY.
    // F1 — the return reverses whichever account the parent debited.
    const useGrni = !(input.parentDebitedInventory ?? input.parentHasGrnLinks);
    for (const payment of paymentLines) {
      pushDebit(payment.amount, payment.glAccountId, 'استرداد');
    }
    pushDebit(input.remaining, receivable.accountId, 'ذمم موردين', input.partyId);
    pushDebit(Number(input.headerDiscount ?? 0), discount.accountId, 'عكس خصم الموردين');
    // DAA-10 — the freight share capitalized in inventory leaves with the
    // returned goods; the supplier only credits the goods value.
    if (Number(input.landedCostAmount ?? 0) > 0.005 && ppv) {
      pushDebit(Number(input.landedCostAmount), ppv.accountId, 'حصة الشحن المرسملة في مرتجع شراء');
    }
    if (useGrni && grni) {
      pushCredit(input.costTotal, grni.accountId, 'عكس GRNI — مرتجع بلا محضر');
    } else {
      pushCredit(input.costTotal, stock.accountId, 'خروج مخزون');
    }
    pushCredit(input.taxTotal, vat.accountId, 'عكس ضريبة القيمة المضافة (مدخلات)');
  }

  const lines = [...debit, ...credit];
  if (lines.length < 2) return null;

  return postJournal(client, {
    branchId: input.branchId,
    journalDate: input.journalDate,
    journalType: isSale || isSalesReturn || isCreditNote ? 2 : 3,
    description: `فاتورة ${input.invoiceNo}`,
    sourceType: isCreditNote ? 'sales_credit_note' : isGiftReturn ? 'gift_return' : isSalesReturn ? 'sale_return' : isPurchase ? 'purchase_invoice' : 'invoice',
    sourceId: input.invoiceId,
    lines,
    userId: input.userId,
    // F4 — the journal carries the document's currency and rate; the entry
    // amounts above are already base currency, so the GL stays in one currency
    // while the document keeps its own figure in gl_entries.foreign_amount.
    currencyCode: input.currencyCode,
    exchangeRate: input.exchangeRate,
    backpostReason: input.backpostReason ?? null,
  });
}

/**
 * DAA-18 — one explicit outcome for every cash-side posting decision. The
 * old `number | null` conflated three very different states (posted /
 * posting intentionally disabled / a misconfigured account) so callers could
 * not distinguish a deliberate company setting from a silent accounting
 * defect. `disabled` is an explicit, caller-visible decision; a missing GL
 * link while posting is enabled now THROWS (configuration error) instead of
 * returning null and letting the movement commit journal-less.
 */
export interface CashJournalResult {
  status: 'posted' | 'disabled';
  journalId?: number | null;
}

/** Explicit EnableGLPosting gate shared by the treasury write paths. */
export async function isGLPostingEnabled(client: PoolClient): Promise<boolean> {
  const enabled = await client.query<{ setting_value: string | null }>(
    `SELECT setting_value FROM app_settings WHERE setting_key = 'EnableGLPosting'`,
  );
  return !(enabled.rows.length && enabled.rows[0].setting_value === 'false');
}

/**
 * Posts the journal of a treasury movement.
 * `direction` 1 = money in, 2 = money out.
 */
export async function postCashJournal(
  client: PoolClient,
  input: {
    branchId: number;
    direction: number;
    amount: number;
    cashAccountId: number;
    categoryAccountId?: number | null;
    description?: string;
    partyId?: number | null;
    userId?: number | null;
    sourceId?: number | bigint | null;
    sourceType?: string;
    journalDate?: string;
  },
): Promise<CashJournalResult> {
  if (!(await isGLPostingEnabled(client))) return { status: 'disabled' };

  const cash = await cashAccountGlId(client, input.cashAccountId);
  if (!cash) {
    // DAA-18: posting is ON and the account has neither its own GL account
    // nor the company CASH mapping — a configuration defect, never a silent
    // journal-less success. The caller's transaction rolls back with the
    // movement that preceded this call.
    throw new BadRequestException(
      'الترحيل المحاسبي مفعّل وحساب الخزينة غير مربوط بحساب محاسبي (ولا يوجد ربط عام لصندوق الشركة) — اربط الحساب من شاشة الخزينة قبل تسجيل الحركة',
    );
  }

  const fallbackKey = input.direction === 1 ? 'OTHER_INCOME' : 'OTHER_EXPENSE';
  const counterparty = input.categoryAccountId
    ? { accountId: Number(input.categoryAccountId) }
    : await requireMapping(client, fallbackKey, 'حساب الإيرادات/المصروفات الأخرى');

  const amount = Number(input.amount);
  const lines = input.direction === 1
    ? [
      { accountId: cash, debit: amount, description: input.description ?? 'إيداع' },
      { accountId: counterparty.accountId, credit: amount, partyId: input.partyId ?? null, description: input.description ?? 'إيداع' },
    ]
    : [
      { accountId: counterparty.accountId, debit: amount, partyId: input.partyId ?? null, description: input.description ?? 'سحب' },
      { accountId: cash, credit: amount, description: input.description ?? 'سحب' },
    ];

  const journalId = await postJournal(client, {
    branchId: input.branchId,
    journalDate: input.journalDate,
    journalType: 4,
    description: input.description ?? (input.direction === 1 ? 'إيداع نقدي' : 'سحب نقدي'),
    sourceType: input.sourceType ?? 'cash',
    sourceId: input.sourceId ?? null,
    lines,
    userId: input.userId,
    autoBalance: true,
  });
  return { status: 'posted', journalId };
}

