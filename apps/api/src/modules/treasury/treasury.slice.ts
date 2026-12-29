import {
  Body, Controller, Delete, Get, Injectable, Module, Param, ParseIntPipe, Post, Put, Query,
  BadRequestException, Req,
} from '@nestjs/common';
import { DatabaseService } from '../../common/database/database.service';
import { assertDeletionAllowed } from '../../common/delete-guard';
import { assertClientRequestId, getBooleanSetting } from '../../common/settings';
import { CashJournalResult, isGLPostingEnabled, postCashJournal, postJournal, requireMapping, resolveMapping } from '../../common/posting';
import { AuthUser, CurrentBranch, CurrentUser, RequirePermissions } from '../../common/security';
import { logActivity } from '../../common/audit';
import { companyCurrency } from '../../common/currency';
import { Request } from 'express';

export interface CashTransactionInput {
  cashAccountId: number;
  direction: number;      // 1 in, 2 out
  categoryId?: number;
  amount: number;
  transactionDate?: string;
  description?: string;
  partyId?: number;
  /** DAA-18 idempotency key (unique per branch+direction). */
  clientRequestId?: string;
}

@Injectable()
export class TreasuryService {
  constructor(private readonly db: DatabaseService) {}

  async accounts(branchId: number, userId: number) {
    return this.db.query(
      `SELECT c.cash_account_id AS "cashAccountId", c.branch_id AS "branchId", b.name AS "branchName",
              c.name, c.type, c.bank_name AS "bankName", c.account_no AS "accountNo",
              c.currency_code AS "currencyCode", c.is_active AS "isActive", c.notes,
              c.gl_account_id AS "glAccountId", a.code AS "glAccountCode", a.name AS "glAccountName",
              c.opening_balance + COALESCE((
                SELECT SUM(CASE WHEN t.direction = 1 THEN t.amount ELSE -t.amount END)
                  FROM cash_transactions t WHERE t.cash_account_id = c.cash_account_id), 0) AS balance
         FROM cash_accounts c JOIN branches b ON b.branch_id = c.branch_id
         LEFT JOIN gl_accounts a ON a.account_id = c.gl_account_id
        WHERE ($1::int = 0 OR c.branch_id = $1)
          AND (NOT EXISTS (SELECT 1 FROM user_cash_accounts u WHERE u.user_id = $2::int)
               OR c.cash_account_id IN (SELECT cash_account_id FROM user_cash_accounts WHERE user_id = $2::int))
        ORDER BY c.cash_account_id`,
      [branchId, userId],
    );
  }

  async categories() {
    return this.db.query(
      `SELECT cash_category_id AS "categoryId", name, direction FROM cash_categories ORDER BY direction, name`,
    );
  }

  /** Bank statement with a running balance for one account. */
  async accountStatement(id: number, params: { branchId: number; from?: string; to?: string }) {
    const account = await this.db.one<any>(
      `SELECT cash_account_id AS "accountId", name, type, bank_name AS "bankName", account_no AS "accountNo",
              currency_code AS "currency", is_active AS "isActive", opening_balance AS "openingBalance",
              gl_account_id AS "glAccountId"
         FROM cash_accounts WHERE cash_account_id = $1::int AND ($2::int = 0 OR branch_id = $2::int)`,
      [id, params.branchId],
    );
    if (!account) throw new BadRequestException('الحساب غير موجود');
    const from = params.from ?? '2000-01-01';
    const to = params.to ?? '2099-12-31';
    const openingRow = await this.db.one<any>(
      `SELECT COALESCE(SUM(CASE WHEN t.direction = 1 THEN t.amount ELSE -t.amount END), 0) AS net
         FROM cash_transactions t
        WHERE t.cash_account_id = $1::int AND t.transaction_date < $2::date`,
      [id, from],
    );
    const rows = await this.db.query<any>(
      `SELECT t.cash_transaction_id AS "transactionId", t.transaction_date AS "transactionDate",
              t.created_at AS "createdAt",
              t.direction, t.amount, t.description, t.party_id AS "partyId", p.name AS "partyName",
              t.invoice_id AS "invoiceId", cat.name AS "categoryName"
         FROM cash_transactions t
         LEFT JOIN parties p ON p.party_id = t.party_id
         LEFT JOIN cash_categories cat ON cat.cash_category_id = t.category_id
        WHERE t.cash_account_id = $1::int
          AND t.transaction_date >= $2::date AND t.transaction_date <= $3::date
        ORDER BY t.transaction_date, t.cash_transaction_id`,
      [id, from, to],
    );
    let balance = Number(account.openingBalance ?? 0) + Number(openingRow?.net ?? 0);
    const items = rows.map((row: any) => {
      balance = Math.round((balance + (Number(row.direction) === 1 ? Number(row.amount) : -Number(row.amount))) * 100) / 100;
      return { ...row, balance };
    });
    const totalsIn = rows.filter((row: any) => Number(row.direction) === 1).reduce((sum: number, row: any) => sum + Number(row.amount), 0);
    const totalsOut = rows.filter((row: any) => Number(row.direction) === 2).reduce((sum: number, row: any) => sum + Number(row.amount), 0);
    const openingBalance = Math.round((Number(account.openingBalance ?? 0) + Number(openingRow?.net ?? 0)) * 100) / 100;
    return { account, opening: openingBalance, items, totals: { in: totalsIn, out: totalsOut, balance } };
  }

  /** Per-bank-account summary — Tools → «تقرير الحسابات البنكية». */
  async bankSummary(branchId: number, params: { from?: string; to?: string }) {
    const from = params.from ?? '2000-01-01';
    const to = params.to ?? '2099-12-31';
    const rows = await this.db.query<any>(
      `SELECT c.cash_account_id AS "accountId", c.name, c.bank_name AS "bankName", c.account_no AS "accountNo",
              c.currency_code AS "currency", c.is_active AS "isActive", c.opening_balance AS "openingBalance",
              c.gl_account_id AS "glAccountId",
              gl.code AS "glAccountCode", gl.name AS "glAccountName",
              COALESCE(SUM(t.amount) FILTER (WHERE t.direction = 1 AND t.transaction_date < $2::date), 0) -
                COALESCE(SUM(t.amount) FILTER (WHERE t.direction = 2 AND t.transaction_date < $2::date), 0) AS "netBefore",
              COALESCE(SUM(t.amount) FILTER (WHERE t.direction = 1 AND t.transaction_date >= $2::date AND t.transaction_date <= $3::date), 0) AS "totalIn",
              COALESCE(SUM(t.amount) FILTER (WHERE t.direction = 2 AND t.transaction_date >= $2::date AND t.transaction_date <= $3::date), 0) AS "totalOut"
         FROM cash_accounts c
         LEFT JOIN gl_accounts gl ON gl.account_id = c.gl_account_id
         LEFT JOIN cash_transactions t ON t.cash_account_id = c.cash_account_id
        WHERE c.branch_id = $1::int AND c.type = 2
        GROUP BY c.cash_account_id, c.name, c.bank_name, c.account_no, c.currency_code, c.is_active, c.opening_balance,
                 c.gl_account_id, gl.code, gl.name
        ORDER BY c.name`,
      [branchId, from, to],
    );
    const items = rows.map((row: any) => {
      const opening = Number(row.openingBalance) + Number(row.netBefore);
      const totalIn = Number(row.totalIn);
      const totalOut = Number(row.totalOut);
      return { ...row, opening, closing: Math.round((opening + totalIn - totalOut) * 100) / 100 };
    });
    const totals = items.reduce((acc: any, row: any) => ({
      totalIn: Math.round((acc.totalIn + Number(row.totalIn)) * 100) / 100,
      totalOut: Math.round((acc.totalOut + Number(row.totalOut)) * 100) / 100,
      closing: Math.round((acc.closing + Number(row.closing)) * 100) / 100,
    }), { totalIn: 0, totalOut: 0, closing: 0 });
    return { items, totals };
  }

  /**
   * Creates a cash account (drawer, bank, card settlement, wallet…).
   *
   * DAA-15 — a positive opening balance is REAL money entering the drawer, so
   * it posts a balanced opening journal in the SAME transaction:
   *   Dr linked GL cash account / Cr RETAINED_EARNINGS (الربط المحاسبي
   *   المعتمد للأرصدة الافتتاحية — نفس مقابل أرصدة الأطراف الافتتاحية ونوع
   *   القيد 'opening_balance'، وكلاهما قائم ومُستخدم قبل هذا الإصلاح).
   * Rules: opening > 0 requires a GL link (else 400 before any write);
   * missing counterpart mapping fails via requireMapping; postJournal's
   * period guard (DAA-28) applies — a closed/locked current period rejects
   * the whole creation. No opening cash_transaction row is written: every
   * balance formula already adds cash_accounts.opening_balance, so the old
   * row double-counted the drawer (5000 displayed as 10000).
   * Idempotency: optional clientRequestId (unique per branch) makes replays
   * and concurrent duplicates return the original account instead of a
   * second account/journal.
   */
  async createAccount(dto: any, user: AuthUser, branchId: number, ip: string) {
    const name = String(dto.name ?? '').trim();
    if (!name) throw new BadRequestException('اسم الحساب مطلوب');
    const type = Number(dto.type ?? 1);
    if (![1, 2, 3, 4].includes(type)) throw new BadRequestException('نوع الحساب غير صحيح');
    const opening = Math.round(Number(dto.openingBalance ?? 0) * 100) / 100;
    if (!Number.isFinite(opening) || opening < 0) {
      throw new BadRequestException('الرصيد الافتتاحي لا يمكن أن يكون سالبًا');
    }
    await assertClientRequestId(this.db, dto);
    const key = dto?.clientRequestId ? String(dto.clientRequestId).trim() : null;
    if (key) {
      const found = await this.db.one<{ cash_account_id: number }>(
        'SELECT cash_account_id FROM cash_accounts WHERE branch_id = $1::int AND client_request_id = $2',
        [branchId, key],
      );
      if (found) return { cashAccountId: Number(found.cash_account_id), duplicate: true };
    }

    try {
      return await this.db.transaction(async (client) => {
        const glAccountId = dto.glAccountId ? Number(dto.glAccountId) : null;
        if (glAccountId) {
          const account = await client.query(
            'SELECT account_id FROM gl_accounts WHERE account_id = $1::int',
            [glAccountId],
          );
          if (!account.rows.length) throw new BadRequestException('الحساب المحاسبي غير موجود');
        }
        if (opening > 0 && !glAccountId) {
          throw new BadRequestException('الرصيد الافتتاحي الموجب يتطلب ربط حساب محاسبي (glAccountId) — لا يمكن إنشاء خزينة برصيد افتتاحي بلا قيد مقابل في الأستاذ العام');
        }
        // F9 — a drawer holds the company's currency; a drawer in another
        // currency would be a way back in for a foreign document.
        const currencyCode = await companyCurrency(client, dto.currencyCode);
        const inserted = await client.query<{ cash_account_id: number }>(
          `INSERT INTO cash_accounts
             (branch_id, name, type, account_no, bank_name, currency_code, opening_balance,
              is_active, notes, gl_account_id, client_request_id)
           VALUES ($1::int,$2,$3::int,$4,$5,$6,$7::numeric,$8,$9,$10::int,$11)
           RETURNING cash_account_id`,
          [branchId, name, type, dto.accountNo ?? null, dto.bankName ?? null,
            currencyCode, opening,
            dto.isActive !== false, dto.notes ?? null, glAccountId, key],
        );
        const accountId = Number(inserted.rows[0].cash_account_id);

        let journalId: number | null = null;
        if (opening > 0) {
          const equity = await requireMapping(client, 'RETAINED_EARNINGS', 'الأرباح المحتجزة — مقابل الأرصدة الافتتاحية');
          journalId = await postJournal(client, {
            branchId,
            journalType: 2,
            journalDate: new Date().toISOString().slice(0, 10),
            description: `رصيد افتتاحي — ${name}`,
            sourceType: 'opening_balance',
            sourceId: accountId,
            currencyCode,
            exchangeRate: dto.exchangeRate === undefined || dto.exchangeRate === null || dto.exchangeRate === ''
              ? undefined : Number(dto.exchangeRate),
            userId: user.userId,
            ip,
            lines: [
              { accountId: glAccountId!, debit: opening, description: 'رصيد افتتاحي — خزينة' },
              { accountId: equity.accountId, credit: opening, description: 'رصيد افتتاحي — مقابل' },
            ],
          });
        }

        await logActivity(client, { userId: user.userId, branchId, action: 'cash.account.create',
          entity: 'cash_account', entityId: String(accountId),
          details: journalId ? `${name} — رصيد افتتاحي ${opening} بقيد #${journalId}` : name, ip });
        return { cashAccountId: accountId, journalId };
      });
    } catch (err: any) {
      // Concurrent duplicate submission with the same idempotency key: the
      // unique index picked a winner — return its account, create nothing.
      if (key && err?.code === '23505') {
        const found = await this.db.one<{ cash_account_id: number }>(
          'SELECT cash_account_id FROM cash_accounts WHERE branch_id = $1::int AND client_request_id = $2',
          [branchId, key],
        );
        if (found) return { cashAccountId: Number(found.cash_account_id), duplicate: true };
      }
      throw err;
    }
  }

  async updateAccount(id: number, dto: any) {
    const existing = await this.db.one<any>(
      'SELECT * FROM cash_accounts WHERE cash_account_id = $1::int',
      [id],
    );
    if (!existing) throw new BadRequestException('حساب الخزينة غير موجود');
    // F9 — only checked when a currency is actually supplied, so an existing
    // drawer keeps its stored value untouched.
    if (dto.currencyCode !== undefined && dto.currencyCode !== null && dto.currencyCode !== '') {
      await companyCurrency(this.db as any, dto.currencyCode);
    }
    await this.db.query(
      `UPDATE cash_accounts SET name = $2, type = $3::int, account_no = $4, bank_name = $5,
              currency_code = $6, is_active = $7, notes = $8, gl_account_id = $9
        WHERE cash_account_id = $1::int`,
      [id, dto.name ?? existing.name, Number(dto.type ?? existing.type),
        dto.accountNo ?? existing.account_no, dto.bankName ?? existing.bank_name,
        dto.currencyCode ?? existing.currency_code,
        dto.isActive === undefined ? existing.is_active : !!dto.isActive,
        dto.notes ?? existing.notes,
        dto.glAccountId === undefined ? existing.gl_account_id : (dto.glAccountId ? Number(dto.glAccountId) : null)],
    );
    return { cashAccountId: id };
  }

  async deleteAccount(id: number) {
    await assertDeletionAllowed(this.db, 'bankAccounts');
    const used = await this.db.one<{ c: number }>(
      'SELECT count(*)::int AS c FROM cash_transactions WHERE cash_account_id = $1::int',
      [id],
    );
    if (Number(used.c) > 0) {
      throw new BadRequestException('الحساب عليه حركات — لا يمكن حذفه');
    }
    await this.db.query('DELETE FROM cash_accounts WHERE cash_account_id = $1::int', [id]);
    return { cashAccountId: id, deleted: true };
  }

  async transactions(params: { accountId?: number; branchId: number; from?: string; to?: string; limit: number }) {
    return this.db.query(
      `SELECT t.cash_transaction_id AS "transactionId", t.transaction_date AS "transactionDate",
              t.created_at AS "createdAt", t.direction,
              t.amount, t.description, c.name AS "cashAccountName", cat.name AS "categoryName",
              p.name AS "partyName", i.invoice_no AS "referenceNo", u.full_name AS "createdBy",
              t.shift_id AS "shiftId"
         FROM cash_transactions t
         JOIN cash_accounts c ON c.cash_account_id = t.cash_account_id
         LEFT JOIN cash_categories cat ON cat.cash_category_id = t.category_id
         LEFT JOIN parties p ON p.party_id = t.party_id
         LEFT JOIN invoices i ON i.invoice_id = t.invoice_id
         LEFT JOIN users u ON u.user_id = t.created_by
        WHERE ($1::int = 0 OR t.cash_account_id = $1)
          AND ($2::int = 0 OR t.branch_id = $2)
          AND ($3::date IS NULL OR t.transaction_date >= $3::date)
          AND ($4::date IS NULL OR t.transaction_date <= $4::date)
        ORDER BY t.transaction_date DESC, t.cash_transaction_id DESC LIMIT $5`,
      [params.accountId ?? 0, params.branchId, params.from ?? null, params.to ?? null, params.limit],
    );
  }

  /**
   * Records one treasury movement and mirrors it in the general ledger.
   *
   * DAA-18 — every movement leaves this method with a KNOWN accounting state:
   *  - posting enabled: the movement and its balanced journal commit together;
   *    a cash account with no GL link (and no company CASH mapping) is a
   *    configuration defect rejected with a clear Arabic message BEFORE any
   *    effect survives (the movement rolls back with the throw).
   *  - posting disabled (EnableGLPosting=false): an explicit company
   *    decision — the movement is recorded and the response states
   *    `glPosting: 'disabled'` instead of pretending a journal exists.
   * Idempotency: optional clientRequestId (unique per branch+direction).
   */
  /**
   * DAA-18c — idempotency keys are SCOPED per operation type before storage:
   * the same client key means different things in addTransaction (one row)
   * and transfer (a paired row set), so the stored value is
   * `cash-txn:<key>` / `cash-transfer:<key>`. Without the scope, a transfer
   * with key K (rows in both directions) and a standalone transaction with
   * key K collide on the (branch, key, direction) unique index and false
   * "duplicates" are returned across operations.
   */
  private scopedKey(scope: 'cash-txn' | 'cash-transfer', key: string | null): string | null {
    if (!key) return null;
    const scoped = `${scope}:${key}`;
    if (scoped.length > 80) throw new BadRequestException('clientRequestId طويل جدًا');
    return scoped;
  }

  /** DAA-18b — the original accounting outcome of a past movement, for duplicate responses. */
  private async cashOutcomeOf(transactionId: number): Promise<{ glPosting: 'posted' | 'disabled'; journalId: number | null }> {
    const j = await this.db.one<{ journal_id: number }>(
      "SELECT journal_id FROM gl_journals WHERE source_type = 'cash_transaction' AND source_id = $1::bigint",
      [transactionId],
    );
    return j
      ? { glPosting: 'posted', journalId: Number(j.journal_id) }
      : { glPosting: 'disabled', journalId: null };
  }

  async addTransaction(dto: any, user: AuthUser, branchId: number, ip: string) {
    if (!(Number(dto.amount) > 0)) throw new BadRequestException('المبلغ يجب أن يكون أكبر من صفر');
    await assertClientRequestId(this.db, dto);
    const key = this.scopedKey('cash-txn', dto?.clientRequestId ? String(dto.clientRequestId).trim() : null);
    if (key) {
      // DAA-18b/c: match the unique index exactly (branch + scoped key +
      // direction); reusing a key for the opposite direction is DISTINCT.
      const found = await this.db.one<{ cash_transaction_id: number }>(
        'SELECT cash_transaction_id FROM cash_transactions WHERE branch_id = $1::int AND client_request_id = $2 AND direction = $3::int',
        [branchId, key, Number(dto.direction)],
      );
      if (found) {
        const outcome = await this.cashOutcomeOf(Number(found.cash_transaction_id));
        return { transactionId: Number(found.cash_transaction_id), duplicate: true, ...outcome };
      }
    }

    try {
      return await this.db.transaction(async (client) => {
        // DAA-18: the account must exist and belong to the current branch —
        // a cross-branch or unknown account is rejected before any write.
        const account = await client.query<any>(
          'SELECT cash_account_id, branch_id, gl_account_id FROM cash_accounts WHERE cash_account_id = $1::int',
          [Number(dto.cashAccountId)],
        );
        if (!account.rows.length) throw new BadRequestException('حساب الخزينة غير موجود');
        if (Number(account.rows[0].branch_id) !== Number(branchId)) {
          throw new BadRequestException('حساب الخزينة لا يتبع الفرع الحالي');
        }

        const requireShift = await getBooleanSetting(client, 'RequireCashierShift', false);
        const shift = await client.query<{ shift_id: number }>(
          `SELECT shift_id FROM shifts
            WHERE cashier_id = $1 AND cash_account_id = $2 AND status = 1
            ORDER BY opened_at DESC LIMIT 1`,
          [user.userId, dto.cashAccountId],
        );
        const shiftId = shift.rows.length ? Number(shift.rows[0].shift_id) : null;
        if (requireShift && user.isCashier && !shiftId) {
          throw new BadRequestException('يجب فتح وردية على هذا الحساب قبل تسجيل الحركة');
        }

        const result = await client.query<{ cash_transaction_id: number }>(
          `INSERT INTO cash_transactions
             (branch_id, cash_account_id, direction, category_id, amount, transaction_date, description,
              party_id, shift_id, created_by, client_request_id)
           VALUES ($1,$2,$3,$4,$5, COALESCE($6, now()), $7, $8, $9, $10, $11) RETURNING cash_transaction_id`,
          [branchId, dto.cashAccountId, dto.direction, dto.categoryId ?? null, Number(dto.amount),
            dto.transactionDate ?? null, dto.description ?? null, dto.partyId ?? null, shiftId, user.userId, key],
        );

        // Mirror the movement in the general ledger.
        const category = dto.categoryId
          ? await client.query<{ gl_account_id: number | null }>(
            'SELECT gl_account_id FROM cash_categories WHERE cash_category_id = $1::int',
            [dto.categoryId],
          )
          : { rows: [] as any[] };
        const glPosting: CashJournalResult = await postCashJournal(client, {
          branchId,
          direction: Number(dto.direction),
          amount: Number(dto.amount),
          cashAccountId: Number(dto.cashAccountId),
          categoryAccountId: category.rows[0]?.gl_account_id ?? null,
          description: dto.description ?? (dto.direction === 1 ? 'إيداع نقدي' : 'سحب نقدي'),
          partyId: dto.partyId ?? null,
          userId: user.userId,
          sourceType: 'cash_transaction',
          sourceId: Number(result.rows[0].cash_transaction_id),
          journalDate: dto.transactionDate ? String(dto.transactionDate).slice(0, 10) : undefined,
        });

        await logActivity(client, { userId: user.userId, branchId, action: 'cash.transaction',
          entity: 'cash_transaction', entityId: String(result.rows[0].cash_transaction_id),
          details: `${dto.direction === 1 ? 'إيداع' : 'سحب'} ${dto.amount} — ${glPosting.status === 'posted' ? `قيد #${glPosting.journalId}` : 'الترحيل المحاسبي معطّل'}`, ip });
        return {
          transactionId: Number(result.rows[0].cash_transaction_id),
          glPosting: glPosting.status,
          journalId: glPosting.status === 'posted' ? glPosting.journalId : null,
        };
      });
    } catch (err: any) {
      if (key && err?.code === '23505') {
        const found = await this.db.one<{ cash_transaction_id: number }>(
          'SELECT cash_transaction_id FROM cash_transactions WHERE branch_id = $1::int AND client_request_id = $2 AND direction = $3::int',
          [branchId, key, Number(dto.direction)],
        );
        if (found) {
          const outcome = await this.cashOutcomeOf(Number(found.cash_transaction_id));
          return { transactionId: Number(found.cash_transaction_id), duplicate: true, ...outcome };
        }
      }
      throw err;
    }
  }

  /**
   * Moves money between two cash accounts as a paired in/out entry + ONE
   * balanced journal (Dr destination GL / Cr source GL).
   *
   * DAA-16 — a completed transfer WITHOUT its journal is impossible while
   * posting is enabled: both accounts are locked and validated inside the
   * transaction BEFORE any movement is written — each must exist, belong to
   * the current branch, carry the same currency, and be linked to a GL
   * account. Any missing link rejects with a clear Arabic message (the old
   * `if (from && to)` silently committed both movements with no journal).
   * postJournal failures (e.g. a closed period, DAA-28) roll back both
   * movements with the journal. DAA-18b — when EnableGLPosting is off the GL
   * requirement is suspended together with the journal (uniform disabled
   * contract across addTransaction/transfer/closeShift) and the response
   * states `glPosting: 'disabled'`; structural checks always apply.
   * Idempotency: optional clientRequestId (unique per branch+direction)
   * makes replays/concurrent duplicates return the original group WITH its
   * original accounting outcome.
   */
  async transfer(body: { fromAccountId: number; toAccountId: number; amount: number; description?: string; clientRequestId?: string }, user: AuthUser, branchId: number) {
    if (!(Number(body.amount) > 0)) throw new BadRequestException('المبلغ يجب أن يكون أكبر من صفر');
    if (body.fromAccountId === body.toAccountId) throw new BadRequestException('لا يمكن التحويل لنفس الحساب');
    await assertClientRequestId(this.db, body);
    const key = this.scopedKey('cash-transfer', body?.clientRequestId ? String(body.clientRequestId).trim() : null);
    if (key) {
      const found = await this.db.one<{ transfer_group_id: number }>(
        'SELECT transfer_group_id FROM cash_transactions WHERE branch_id = $1::int AND client_request_id = $2',
        [branchId, key],
      );
      if (found) {
        const grp = Number(found.transfer_group_id);
        const j = await this.db.one<{ journal_id: number }>(
          "SELECT journal_id FROM gl_journals WHERE source_type = 'cash_transfer' AND source_id = $1::bigint",
          [grp],
        );
        return {
          transferGroupId: grp,
          duplicate: true,
          glPosting: j ? 'posted' : 'disabled',
          journalId: j ? Number(j.journal_id) : null,
        };
      }
    }

    try {
      return await this.db.transaction(async (client) => {
        // Lock both accounts (sorted — dead-lock safe) and validate BEFORE
        // writing any movement.
        const ids = [Number(body.fromAccountId), Number(body.toAccountId)].sort((a, b) => a - b);
        const { rows } = await client.query<any>(
          `SELECT cash_account_id, branch_id, currency_code, gl_account_id
             FROM cash_accounts WHERE cash_account_id = ANY($1::int[]) ORDER BY cash_account_id
             FOR UPDATE`,
          [ids],
        );
        const byId = new Map(rows.map((r: any) => [Number(r.cash_account_id), r]));
        const from = byId.get(Number(body.fromAccountId));
        const to = byId.get(Number(body.toAccountId));
        if (!from || !to) throw new BadRequestException('حساب الخزينة غير موجود');
        if (Number(from.branch_id) !== Number(branchId) || Number(to.branch_id) !== Number(branchId)) {
          throw new BadRequestException('حساب الخزينة لا يتبع الفرع الحالي — التحويل مسموح داخل الفرع فقط');
        }
        if (String(from.currency_code) !== String(to.currency_code)) {
          throw new BadRequestException(`لا يمكن التحويل بين حسابين بعملتين مختلفتين (${from.currency_code} ← ${to.currency_code})`);
        }
        // DAA-18b — one uniform disabled contract across the cash paths:
        // EnableGLPosting=false is an explicit company decision, so the GL
        // link requirement (and the journal) is suspended together with the
        // posting, while structural checks above (existence/branch/currency)
        // always apply. When posting is enabled both links stay mandatory
        // exactly as DAA-16 required.
        const glEnabled = await isGLPostingEnabled(client);
        if (glEnabled && (!from.gl_account_id || !to.gl_account_id)) {
          const side = !from.gl_account_id && !to.gl_account_id
            ? 'حسابا المصدر والوجهة غير مربوطين بحساب محاسبي'
            : !from.gl_account_id
              ? 'حساب المصدر غير مربوط بحساب محاسبي في الأستاذ العام'
              : 'حساب الوجهة غير مربوط بحساب محاسبي في الأستاذ العام';
          throw new BadRequestException(`لا يمكن إتمام التحويل: ${side} — اربط الحسابين من الإعدادات قبل التحويل حتى لا يتحرك المال بلا أثر محاسبي`);
        }

        const group = await this.db.nextNumber(client, `cashtransfer:${branchId}`);
        const insert = async (accountId: number, direction: number) => {
          const shift = await client.query<{ shift_id: number }>(
            `SELECT shift_id FROM shifts
              WHERE cashier_id = $1 AND cash_account_id = $2 AND status = 1
              ORDER BY opened_at DESC LIMIT 1`,
            [user.userId, accountId],
          );
          await client.query(
            `INSERT INTO cash_transactions
               (branch_id, cash_account_id, direction, amount, transaction_date, description, transfer_group_id,
                shift_id, created_by, client_request_id)
             VALUES ($1,$2,$3,$4, now(), $5, $6, $7, $8, $9)`,
            [branchId, accountId, direction, Number(body.amount), body.description ?? 'تحويل بين الحسابات', group,
              shift.rows.length ? Number(shift.rows[0].shift_id) : null, user.userId, key],
          );
        };
        await insert(body.fromAccountId, 2);
        await insert(body.toAccountId, 1);

        // DAA-18b: when posting is enabled both links were validated above and
        // the journal is mandatory; when disabled the switch is the contract
        // decision — movements commit and the response states 'disabled'.
        let journalId: number | null = null;
        if (glEnabled) {
          journalId = await postJournal(client, {
            branchId,
            journalType: 4,
            description: body.description ?? 'تحويل بين الحسابات',
            sourceType: 'cash_transfer',
            sourceId: group,
            currencyCode: String(from.currency_code).trim().toUpperCase(),
            userId: user.userId,
            lines: [
              { accountId: Number(to.gl_account_id), debit: Number(body.amount), description: 'تحويل' },
              { accountId: Number(from.gl_account_id), credit: Number(body.amount), description: 'تحويل' },
            ],
          });
        }

        return { transferGroupId: group, journalId, glPosting: glEnabled ? 'posted' : 'disabled' };
      });
    } catch (err: any) {
      if (key && err?.code === '23505') {
        const found = await this.db.one<{ transfer_group_id: number }>(
          'SELECT transfer_group_id FROM cash_transactions WHERE branch_id = $1::int AND client_request_id = $2',
          [branchId, key],
        );
        if (found) {
          const grp = Number(found.transfer_group_id);
          const j = await this.db.one<{ journal_id: number }>(
            "SELECT journal_id FROM gl_journals WHERE source_type = 'cash_transfer' AND source_id = $1::bigint",
            [grp],
          );
          return {
            transferGroupId: grp,
            duplicate: true,
            glPosting: j ? 'posted' : 'disabled',
            journalId: j ? Number(j.journal_id) : null,
          };
        }
      }
      throw err;
    }
  }

  // ------------------------------------------------------------------ //
  //  Cashier shifts
  // ------------------------------------------------------------------ //
  // A cashier shift now belongs to a BRANCH (one open shift per branch) — the
  // branch's open shift is the single source of truth for the drawer.
  async currentShift(user: AuthUser, branchId: number) {
    const shift = await this.db.one<any>(
      `SELECT s.shift_id AS "shiftId", s.branch_id AS "branchId", s.cash_account_id AS "cashAccountId",
              s.cashier_id AS "cashierId", c.name AS "cashAccountName", s.shift_no AS "shiftNo", s.opened_at AS "openedAt",
              s.opening_balance AS "openingBalance", s.status,
              COALESCE((SELECT SUM(CASE WHEN t.direction = 1 THEN t.amount ELSE 0 END)
                          FROM cash_transactions t WHERE t.shift_id = s.shift_id), 0) AS "cashIn",
              COALESCE((SELECT SUM(CASE WHEN t.direction = 2 THEN t.amount ELSE 0 END)
                          FROM cash_transactions t WHERE t.shift_id = s.shift_id), 0) AS "cashOut"
         FROM shifts s JOIN cash_accounts c ON c.cash_account_id = s.cash_account_id
        WHERE s.branch_id = $1 AND s.status = 1 ORDER BY s.opened_at DESC LIMIT 1`,
      [branchId],
    );
    if (!shift) return null;
    const expected = Number(shift.openingBalance) + Number(shift.cashIn) - Number(shift.cashOut);
    const cashier = await this.db.one<{ full_name: string }>(
      'SELECT full_name FROM users WHERE user_id = $1',
      [Number(shift.cashierId)],
    );
    return { ...shift, expectedCash: expected, cashierName: cashier?.full_name ?? null };
  }

  async openShift(body: { openingBalance?: number }, user: AuthUser, branchId: number) {
    return this.db.transaction(async (client) => {
      // One drawer per branch (cash accounts of type «نقدي» the user may use).
      const drawer = await client.query<{ cashAccountId: number }>(
        `SELECT c.cash_account_id AS "cashAccountId" FROM cash_accounts c
          WHERE c.branch_id = $1 AND c.type = 1 AND c.is_active = true
            AND (NOT EXISTS (SELECT 1 FROM user_cash_accounts u WHERE u.user_id = $2::int)
                 OR c.cash_account_id IN (SELECT cash_account_id FROM user_cash_accounts u WHERE u.user_id = $2::int))
          ORDER BY c.cash_account_id LIMIT 1`,
        [branchId, user.userId],
      );
      if (!drawer.rows.length) throw new BadRequestException('لا يوجد درج نقدي مسموح بهذا المستخدم في هذا الفرع');

      const accountId = Number(drawer.rows[0].cashAccountId);
      const existing = await client.query(
        `SELECT shift_id FROM shifts WHERE branch_id = $1 AND status = 1 FOR UPDATE`,
        [branchId],
      );
      if (existing.rows.length) {
        throw new BadRequestException('يوجد فترة عمل مفتوحة بالفعل في هذا الفرع — أغلق الفترة الحالية قبل فتح فترة جديدة');
      }

      const serial = await this.db.nextNumber(client, `shift:${branchId}`);
      const result = await client.query<any>(
        `INSERT INTO shifts (branch_id, cash_account_id, cashier_id, shift_no, opening_balance, status)
         VALUES ($1,$2,$3,$4,$5,1) RETURNING shift_id AS "shiftId", shift_no AS "shiftNo",
                                                         opening_balance AS "openingBalance"`,
        [branchId, accountId, user.userId, serial, Number(body.openingBalance ?? 0)],
      );
      return result.rows[0];
    });
  }

  async closeShift(body: { countedCash?: number; notes?: string }, user: AuthUser, branchId: number, ip: string) {
    return this.db.transaction(async (client) => {
      const shiftResult = await client.query<any>(
        `SELECT s.*, c.name AS cash_account_name
           FROM shifts s JOIN cash_accounts c ON c.cash_account_id = s.cash_account_id
          WHERE s.branch_id = $1 AND s.status = 1
          ORDER BY s.opened_at DESC LIMIT 1 FOR UPDATE`,
        [branchId],
      );
      if (!shiftResult.rows.length) throw new BadRequestException('لا يوجد فترة عمل مفتوحة في هذا الفرع');
      const shift = shiftResult.rows[0];

      // All cash movements tied to this shift, plus legacy rows that predate the shift link.
      const totals = await client.query<any>(
        `SELECT COALESCE(SUM(CASE WHEN direction = 1 THEN amount ELSE -amount END), 0) AS net,
                COALESCE(SUM(CASE WHEN direction = 1 THEN amount ELSE 0 END), 0) AS cash_in,
                COALESCE(SUM(CASE WHEN direction = 2 THEN amount ELSE 0 END), 0) AS cash_out
           FROM cash_transactions
          WHERE shift_id = $1
             OR (shift_id IS NULL AND cash_account_id = $2 AND transaction_date >= $3)`,
        [shift.shift_id, shift.cash_account_id, shift.opened_at],
      );
      const net = Number(totals.rows[0]?.net ?? 0);
      const expectedTotal = Number(shift.opening_balance) + net;
      const counted = body.countedCash === undefined || body.countedCash === null
        ? expectedTotal
        : Number(body.countedCash);
      const difference = counted - expectedTotal;

      await client.query(
        `UPDATE shifts SET closed_at = now(), expected_cash = $2, counted_cash = $3, difference = $4,
                status = 2, notes = $5 WHERE shift_id = $1`,
        [shift.shift_id, expectedTotal, counted, difference, body.notes ?? null],
      );

      // Post the shortage / overage so the drawer balance matches the physical count.
      let glPosting: 'posted' | 'disabled' | null = null;
      if (Math.abs(difference) > 0.004) {
        const isOverage = difference > 0;
        const amount = Math.abs(difference);

        // DAA-17 — resolve BOTH GL accounts BEFORE writing any cash movement
        // (whenever a journal is required). A difference movement without its
        // journal is forbidden (the old nested silent-skip committed it).
        // DAA-18b — one uniform disabled contract across the cash paths: when
        // the company deliberately disabled GL posting, the link requirement
        // is suspended together with the journal (the movement is recorded
        // and the close REPORTS 'disabled'); when posting is enabled both
        // requireMapping calls stay mandatory exactly as DAA-17 required.
        const glEnabled = await isGLPostingEnabled(client);
        glPosting = glEnabled ? 'posted' : 'disabled';
        let cashAccountId = 0;
        let diffAccount: { accountId: number } | null = null;
        if (glEnabled) {
          const cashGl = await client.query<{ gl_account_id: number | null }>(
            'SELECT gl_account_id FROM cash_accounts WHERE cash_account_id = $1::int',
            [shift.cash_account_id],
          );
          cashAccountId = Number(cashGl.rows[0]?.gl_account_id
            ?? (await requireMapping(client, 'CASH', 'الصندوق')).accountId);
          diffAccount = await requireMapping(client, 'CASH_DIFF', 'فروقات الصندوق');
        }

        await client.query(
          `INSERT INTO cash_transactions
             (branch_id, cash_account_id, direction, amount, transaction_date, description, shift_id, created_by)
           VALUES ($1,$2,$3,$4, now(), $5, $6, $7)`,
          [
            branchId, shift.cash_account_id, isOverage ? 1 : 2, amount,
            isOverage ? 'زيادة في وردية الكاشير' : 'عجز في وردية الكاشير',
            shift.shift_id, user.userId,
          ],
        );

        // General ledger: a shortage is an expense, an overage is a credit.
        if (glPosting === 'posted') {
          await postJournal(client, {
            branchId,
            journalType: 4,
            description: isOverage ? 'زيادة في وردية الكاشير' : 'عجز في وردية الكاشير',
            sourceType: 'shift',
            sourceId: Number(shift.shift_id),
            lines: isOverage
              ? [
                { accountId: cashAccountId, debit: amount, description: 'زيادة في وردية الكاشير' },
                { accountId: diffAccount!.accountId, credit: amount, description: 'زيادة في وردية الكاشير' },
              ]
              : [
                { accountId: diffAccount!.accountId, debit: amount, description: 'عجز في وردية الكاشير' },
                { accountId: cashAccountId, credit: amount, description: 'عجز في وردية الكاشير' },
              ],
            userId: user.userId,
          });
        }
      }

      await logActivity(client, { userId: user.userId, branchId, action: 'shift.close',
        entity: 'shift', entityId: String(shift.shift_id),
        details: `إغلاق وردية ${shift.shift_no}: متوقع ${expectedTotal} / فعلي ${counted}`, ip });

      return {
        shiftId: Number(shift.shift_id),
        shiftNo: Number(shift.shift_no),
        openingBalance: Number(shift.opening_balance),
        cashIn: Number(totals.rows[0]?.cash_in ?? 0),
        cashOut: Number(totals.rows[0]?.cash_out ?? 0),
        expectedCash: expectedTotal,
        countedCash: counted,
        difference,
        // DAA-18: null when the count matched (no movement, no journal);
        // 'posted' / 'disabled' when a difference existed.
        glPosting,
      };
    });
  }

  /** Whether the POS must have an open cashier shift before selling. */
  async shiftPolicy() {
    const row = await this.db.one<{ setting_value: string | null }>(
      `SELECT setting_value FROM app_settings WHERE setting_key = 'RequireCashierShift'`,
    );
    return { requireShift: row?.setting_value === 'true' || row?.setting_value === '1' };
  }

  async listShifts(branchId: number, limit = 50) {
    return this.db.query(
      `SELECT s.shift_id AS "shiftId", s.shift_no AS "shiftNo", s.opened_at AS "openedAt",
              s.closed_at AS "closedAt", s.opening_balance AS "openingBalance",
              s.expected_cash AS "expectedCash", s.counted_cash AS "countedCash",
              s.difference, s.status, s.notes, c.name AS "cashAccountName", u.full_name AS "cashierName"
         FROM shifts s
         JOIN cash_accounts c ON c.cash_account_id = s.cash_account_id
         JOIN users u ON u.user_id = s.cashier_id
        WHERE ($1::int = 0 OR s.branch_id = $1)
        ORDER BY s.opened_at DESC LIMIT $2`,
      [branchId, limit],
    );
  }

  async shiftSummary(id: number) {
    const shift = await this.db.one<any>(
      `SELECT s.shift_id AS "shiftId", s.shift_no AS "shiftNo", s.branch_id AS "branchId",
              s.cash_account_id AS "cashAccountId",
              s.opened_at AS "openedAt", s.closed_at AS "closedAt", s.opening_balance AS "openingBalance",
              s.expected_cash AS "expectedCash", s.counted_cash AS "countedCash", s.difference,
              s.status, s.notes, c.name AS "cashAccountName", u.full_name AS "cashierName"
         FROM shifts s
         JOIN cash_accounts c ON c.cash_account_id = s.cash_account_id
         JOIN users u ON u.user_id = s.cashier_id
        WHERE s.shift_id = $1`,
      [id],
    );
    if (!shift) return null;

    const rows = await this.db.query(
      `SELECT t.cash_transaction_id AS "transactionId", t.transaction_date AS "transactionDate",
              t.created_at AS "createdAt",
              t.direction, t.amount, t.description, i.invoice_no AS "referenceNo"
         FROM cash_transactions t
         LEFT JOIN invoices i ON i.invoice_id = t.invoice_id
        WHERE t.shift_id = $1
           OR (t.shift_id IS NULL AND t.cash_account_id = $2 AND t.transaction_date >= $3
               AND ($4::timestamptz IS NULL OR t.transaction_date <= $4::timestamptz))
        ORDER BY t.transaction_date, t.cash_transaction_id`,
      [id, shift.cashAccountId, shift.openedAt, shift.closedAt],
    );

    const cashIn = rows
      .filter((row: any) => Number(row.direction) === 1)
      .reduce((sum: number, row: any) => sum + Number(row.amount), 0);
    const cashOut = rows
      .filter((row: any) => Number(row.direction) === 2)
      .reduce((sum: number, row: any) => sum + Number(row.amount), 0);

    return { shift, transactions: rows, cashIn, cashOut };
  }
}

@Controller('treasury')
export class TreasuryController {
  constructor(private readonly service: TreasuryService) {}

  @RequirePermissions('cash.view')
  @Get('accounts')
  accounts(@CurrentBranch() branchId: number, @CurrentUser() user: AuthUser) {
    return this.service.accounts(branchId, user.userId);
  }

  @RequirePermissions('cash.manage')
  @Post('accounts')
  createAccount(@Body() dto: any, @CurrentUser() user: AuthUser, @CurrentBranch() branchId: number, @Req() req: Request) {
    const ip = req.ip ?? req.socket?.remoteAddress ?? 'unknown';
    return this.service.createAccount(dto, user, branchId, ip);
  }

  @RequirePermissions('cash.manage')
  @Put('accounts/:id')
  updateAccount(@Param('id', ParseIntPipe) id: number, @Body() dto: any) {
    return this.service.updateAccount(id, dto);
  }

  @RequirePermissions('cash.manage')
  @Delete('accounts/:id')
  deleteAccount(@Param('id', ParseIntPipe) id: number) {
    return this.service.deleteAccount(id);
  }

  @RequirePermissions('cash.view')
  @Get('categories')
  categories() {
    return this.service.categories();
  }

  @RequirePermissions('cash.view')
  @Get('accounts/:id/statement')
  accountStatement(
    @Param('id', ParseIntPipe) id: number,
    @CurrentBranch() branchId: number,
    @Query('from') from: string,
    @Query('to') to: string,
  ) {
    return this.service.accountStatement(id, { branchId, from, to });
  }

  @RequirePermissions('cash.view')
  @Get('bank-summary')
  bankSummary(@CurrentBranch() branchId: number, @Query('from') from: string, @Query('to') to: string) {
    return this.service.bankSummary(branchId, { from, to });
  }

  @RequirePermissions('cash.view')
  @Get('transactions')
  transactions(
    @Query('accountId') accountId: string,
    @Query('from') from: string,
    @Query('to') to: string,
    @Query('limit') limit: string,
    @CurrentBranch() branchId: number,
  ) {
    return this.service.transactions({
      accountId: accountId ? Number(accountId) : undefined,
      branchId, from, to,
      limit: Math.min(Number(limit) || 100, 1000),
    });
  }

  @RequirePermissions('cash.manage')
  @Post('transactions')
  addTransaction(@Body() dto: CashTransactionInput, @CurrentUser() user: AuthUser, @CurrentBranch() branchId: number, @Req() req: Request) {
    const ip = req.ip ?? req.socket?.remoteAddress ?? 'unknown';
    return this.service.addTransaction(dto, user, branchId, ip);
  }

  @RequirePermissions('cash.manage')
  @Post('transfer')
  transfer(@Body() body: { fromAccountId: number; toAccountId: number; amount: number; description?: string },
    @CurrentUser() user: AuthUser, @CurrentBranch() branchId: number) {
    return this.service.transfer(body, user, branchId);
  }

  @RequirePermissions('cash.view')
  @Get('shifts')
  listShifts(@CurrentBranch() branchId: number, @Query('limit') limit: string) {
    return this.service.listShifts(branchId, Math.min(Number(limit) || 50, 200));
  }

  @RequirePermissions('cash.view')
  @Get('shifts/current')
  currentShift(@CurrentUser() user: AuthUser, @CurrentBranch() branchId: number) {
    return this.service.currentShift(user, branchId);
  }

  @RequirePermissions('cash.view')
  @Get('shifts/policy')
  shiftPolicy() {
    return this.service.shiftPolicy();
  }

  @RequirePermissions('cash.view')
  @Get('shifts/:id')
  shiftSummary(@Param('id', ParseIntPipe) id: number) {
    return this.service.shiftSummary(id);
  }

  @RequirePermissions('cash.manage')
  @Post('shifts/open')
  openShift(@Body() body: { openingBalance?: number }, @CurrentUser() user: AuthUser, @CurrentBranch() branchId: number) {
    return this.service.openShift(body, user, branchId);
  }

  @RequirePermissions('cash.manage')
  @Post('shifts/close')
  closeShift(@Body() body: { countedCash?: number; notes?: string }, @CurrentUser() user: AuthUser, @CurrentBranch() branchId: number, @Req() req: Request) {
    const ip = req.ip ?? req.socket?.remoteAddress ?? 'unknown';
    return this.service.closeShift(body, user, branchId, ip);
  }
}

@Module({
  controllers: [TreasuryController],
  providers: [TreasuryService],
  exports: [TreasuryService],
})
export class TreasuryModule {}
