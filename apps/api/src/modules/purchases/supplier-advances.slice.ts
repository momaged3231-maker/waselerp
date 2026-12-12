import {
  BadRequestException, Body, Controller, Get, Injectable, Module,
  Param, ParseIntPipe, Post, Query, Req,
} from '@nestjs/common';
import { Request } from 'express';
import { DatabaseService } from '../../common/database/database.service';
import { postJournal, requireMapping, resolveMapping, reverseJournal } from '../../common/posting';
import { asIsoDate } from '../../common/dates';
import { AuthUser, CurrentBranch, CurrentUser, RequirePermissions } from '../../common/security';
import { logActivity } from '../../common/audit';
import { assertClientRequestId } from '../../common/settings';

const round2 = (n: number) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const today = () => new Date().toISOString().slice(0, 10);

@Injectable()
export class SupplierAdvancesService {
  constructor(private readonly db: DatabaseService) {}

  async list(branchId: number, q: any) {
    const where = ['a.branch_id = $1'];
    const args: any[] = [branchId];
    if (q?.partyId) { args.push(Number(q.partyId)); where.push(`a.party_id = $${args.length}`); }
    if (q?.status) { args.push(Number(q.status)); where.push(`a.status = $${args.length}`); }
    return this.db.query(
      `SELECT a.advance_id AS "advanceId", a.advance_no AS "advanceNo", a.party_id AS "partyId",
              a.amount, a.paid_amount AS "paidAmount", a.still_open AS "stillOpen",
              a.status, a.advance_date AS "advanceDate", a.notes, a.created_at AS "createdAt"
         FROM supplier_advances a
        WHERE ${where.join(' AND ')}
        ORDER BY a.advance_id DESC`,
      args,
    );
  }

  async detail(id: number) {
    return this.db.one<any>(
      `SELECT a.*, p.name AS "partyName"
         FROM supplier_advances a JOIN parties p ON p.party_id = a.party_id
        WHERE a.advance_id = $1`, [id],
    );
  }

  /** Reverse an advance application: Dr Supplier Advances / Cr AP. */
  async reverseApplication(id: number, appId: number, dto: any, user: AuthUser, branchId: number, ip: string) {
    await assertClientRequestId(this.db, dto);
    const key = dto?.clientRequestId ? String(dto.clientRequestId).trim() : null;
    const reason = String(dto?.reason ?? dto?.reverseReason ?? '').trim();
    if (!reason) throw new BadRequestException('سبب عكس التخصيص إلزامي');
    if (key) {
      const found = await this.db.one<any>(
        `SELECT application_id AS "applicationId", advance_id AS "advanceId", reverse_journal_id AS "reverseJournalId", amount
           FROM supplier_advance_applications WHERE reverse_client_request_id=$1`, [key],
      );
      if (found) return { ...found, duplicate: true };
    }
    return this.db.transaction(async (client) => {
      const advRes = await client.query<any>(
        'SELECT * FROM supplier_advances WHERE advance_id=$1::bigint FOR UPDATE', [id],
      );
      const adv = advRes.rows[0];
      if (!adv) throw new BadRequestException('السلفة غير موجودة');
      if (Number(adv.branch_id) !== Number(branchId)) throw new BadRequestException('السلفة تخص فرعًا آخر');

      const appRes = await client.query<any>(
        'SELECT * FROM supplier_advance_applications WHERE application_id=$1::bigint AND advance_id=$2::bigint FOR UPDATE',
        [appId, id],
      );
      const app = appRes.rows[0];
      if (!app) throw new BadRequestException('التخصيص غير موجود أو لا يتبع هذه السلفة');
      if (app.reversed_at) throw new BadRequestException('التخصيص معكوس مسبقًا');
      if (!app.journal_id) throw new BadRequestException('التخصيص بلا قيد محاسبي — لا يمكن عكسه');

      const invRes = await client.query<any>(
        'SELECT * FROM invoices WHERE invoice_id=$1::bigint FOR UPDATE', [Number(app.invoice_id)],
      );
      if (!invRes.rows.length) throw new BadRequestException('الفاتورة المرتبطة غير موجودة');
      const invoice = invRes.rows[0];
      if (Number(invoice.status) === 3) throw new BadRequestException('الفاتورة ملغاة — لا يمكن عكس التخصيص');

      const amount = round2(Number(app.amount));
      const reverseJournalId = await reverseJournal(client, Number(app.journal_id), {
        userId: user.userId,
        description: `عكس تخصيص سلفة ${adv.advance_no} على فاتورة ${invoice.invoice_no} — ${reason}`,
      });
      if (!reverseJournalId) throw new BadRequestException('تعذر إنشاء قيد العكس');

      const newPaidAdv = round2(Number(adv.paid_amount) - amount);
      const newStillOpen = round2(Number(adv.amount) - newPaidAdv);
      const newStatus = newStillOpen <= 0.005 ? 3 : (newPaidAdv > 0.005 ? 2 : 1);
      await client.query(
        'UPDATE supplier_advances SET paid_amount=$2, still_open=$3, status=$4 WHERE advance_id=$1',
        [id, newPaidAdv, newStillOpen, newStatus],
      );

      const newPaidInv = round2(Number(invoice.paid_amount) - amount);
      if (newPaidInv < -0.005) throw new BadRequestException('رصيد الفاتورة لا يسمح بالعكس — تحقق من البيانات');
      const remainingInv = round2(Number(invoice.total_amount) - newPaidInv);
      await client.query(
        'UPDATE invoices SET paid_amount=$2, payment_type=CASE WHEN $3<=0 THEN 1 ELSE 3 END WHERE invoice_id=$1',
        [invoice.invoice_id, Math.max(newPaidInv, 0), remainingInv],
      );

      await client.query(
        `UPDATE supplier_advance_applications
            SET reversed_at=now(), reverse_journal_id=$2, reverse_client_request_id=$3, reverse_reason=$4, reversed_by=$5
          WHERE application_id=$1`,
        [appId, reverseJournalId, key, reason, user.userId],
      );

      await logActivity(client, { userId: user.userId, branchId, action: 'supplier_advance.application_reversed',
        entity: 'supplier_advance_application', entityId: String(appId),
        details: `advance=${adv.advance_no} invoice=${invoice.invoice_no} amount=${amount} reason=${reason}`, ip });

      return { applicationId: appId, advanceId: id, invoiceId: Number(app.invoice_id), amount, reverseJournalId, status: newStatus };
    });
  }

  /** Cancel supplier advance: reverse receive journal + cash reversal. Requires no active applications. */
  async cancel(id: number, dto: any, user: AuthUser, branchId: number, ip: string) {
    await assertClientRequestId(this.db, dto);
    const key = dto?.clientRequestId ? String(dto.clientRequestId).trim() : null;
    const reason = String(dto?.reason ?? dto?.cancelReason ?? '').trim();
    if (!reason) throw new BadRequestException('سبب إلغاء السلفة إلزامي');
    if (key) {
      const found = await this.db.one<any>(
        `SELECT advance_id AS "advanceId", advance_no AS "advanceNo", cancel_journal_id AS "cancelJournalId"
           FROM supplier_advances WHERE cancel_client_request_id=$1`, [key],
      );
      if (found) return { ...found, duplicate: true };
    }
    return this.db.transaction(async (client) => {
      const advRes = await client.query<any>(
        'SELECT * FROM supplier_advances WHERE advance_id=$1::bigint FOR UPDATE', [id],
      );
      const adv = advRes.rows[0];
      if (!adv) throw new BadRequestException('السلفة غير موجودة');
      if (Number(adv.branch_id) !== Number(branchId)) throw new BadRequestException('السلفة تخص فرعًا آخر');
      if (Number(adv.status) === 4) throw new BadRequestException('السلفة ملغاة مسبقًا');
      if (!adv.journal_id) throw new BadRequestException('السلفة بلا قيد استلام — لا يمكن إلغاؤها');

      const active = await client.query<{ c: number }>(
        'SELECT count(*)::int AS c FROM supplier_advance_applications WHERE advance_id=$1 AND reversed_at IS NULL', [id],
      );
      if (Number(active.rows[0].c) > 0) {
        throw new BadRequestException('لا يمكن إلغاء السلفة لوجود تخصيصات نشطة — اعكس التخصيصات أولًا');
      }

      const amount = round2(Number(adv.amount));
      const cancelJournalId = await reverseJournal(client, Number(adv.journal_id), {
        userId: user.userId,
        description: `إلغاء سلفة مورد ${adv.advance_no} — ${reason}`,
      });
      if (!cancelJournalId) throw new BadRequestException('تعذر إنشاء قيد العكس');

      // Operational cash reversal (OUT) linked to the original IN transaction.
      // The GL side is already handled by reverseJournal above — no second posting.
      if (adv.cash_account_id) {
        await client.query(
          `INSERT INTO cash_transactions (branch_id, cash_account_id, direction, amount, transaction_date, description, party_id, created_by)
           VALUES ($1,$2,2,$3,$4,$5,$6,$7)`,
          [branchId, adv.cash_account_id, amount, today(), `عكس سلفة مورد ${adv.advance_no} — ${reason}`, adv.party_id, user.userId],
        );
      }

      await client.query(
        `UPDATE supplier_advances
            SET status=4, cancelled_at=now(), cancel_reason=$2, cancel_journal_id=$3, cancel_client_request_id=$4, cancelled_by=$5,
                still_open=0
          WHERE advance_id=$1`,
        [id, reason, cancelJournalId, key, user.userId],
      );

      await logActivity(client, { userId: user.userId, branchId, action: 'supplier_advance.cancelled',
        entity: 'supplier_advance', entityId: String(id),
        details: `${adv.advance_no} — ${amount} — ${reason}`, ip });

      return { advanceId: id, advanceNo: adv.advance_no, cancelJournalId, amount, status: 4 };
    });
  }

  /** Receive supplier advance: Dr Supplier Advances (asset) / Cr Cash/Bank. */
  async receive(dto: any, user: AuthUser, branchId: number, ip: string) {
    await assertClientRequestId(this.db, dto);
    const key = dto?.clientRequestId ? String(dto.clientRequestId).trim() : null;
    if (key) {
      const found = await this.db.one<any>(
        `SELECT advance_id AS "advanceId", advance_no AS "advanceNo", journal_id AS "journalId",
                cash_account_id AS "cashAccountId" FROM supplier_advances WHERE client_request_id=$1`, [key],
      );
      if (found) return { ...found, duplicate: true };
    }
    const amount = round2(dto?.amount ?? 0);
    const partyId = Number(dto?.partyId ?? 0);
    const cashAccountId = Number(dto?.cashAccountId ?? dto?.cash_account_id ?? 0);
    if (!(amount > 0)) throw new BadRequestException('مبلغ السلفة يجب أن يكون أكبر من صفر');
    if (!partyId) throw new BadRequestException('المورد إلزامي');
    if (!cashAccountId) throw new BadRequestException('حساب الخزينة أو البنك إلزامي');
    const orderId = dto?.orderId ? Number(dto.orderId) : null;
    return this.db.transaction(async (client) => {
      const p = await client.query('SELECT party_id, party_type FROM parties WHERE party_id=$1::int', [partyId]);
      if (!p.rows.length) throw new BadRequestException('المورد غير موجود');
      if (p.rows[0].party_type !== 2 && p.rows[0].party_type !== 3) throw new BadRequestException('الطرف يجب أن يكون موردًا');
      const ca = await client.query<{ gl_account_id: number }>(
        'SELECT gl_account_id FROM cash_accounts WHERE cash_account_id=$1::int', [cashAccountId],
      );
      if (!ca.rows.length || !ca.rows[0].gl_account_id)
        throw new BadRequestException('حساب الخزينة غير موجود أو غير مرتبط بحساب محاسبي');
      const date = String(dto.advanceDate ?? today()).slice(0, 10);
      const seq = await this.db.nextNumber(client, `supadv:${branchId}`);
      const advanceNo = `SA-${branchId}-${date.slice(0, 4)}-${String(seq).padStart(6, '0')}`;
      const inserted = await client.query<{ advance_id: number }>(
        `INSERT INTO supplier_advances (branch_id, party_id, order_id, advance_no, advance_date, amount,
                                         paid_amount, still_open, status, notes, created_by, client_request_id, cash_account_id)
         VALUES ($1,$2,$3,$4,$5,$6,0,$6,1,$7,$8,$9,$10)
         RETURNING advance_id`,
        [branchId, partyId, orderId, advanceNo, date, amount, String(dto?.notes ?? '').trim() || null,
          user.userId, key, cashAccountId],
      );
      const id = Number(inserted.rows[0].advance_id);
      const supAdv = await requireMapping(client, 'SUPPLIER_ADVANCES', 'سلف الموردين');
      const cashGl = ca.rows[0].gl_account_id;
      const journalId = await postJournal(client, {
        branchId, journalDate: date, journalType: 4,
        description: `سلفة لمورد ${advanceNo}`,
        sourceType: 'supplier_advance_received', sourceId: id, userId: user.userId,
        lines: [
          { accountId: cashGl, debit: 0, credit: amount },
          { accountId: supAdv.accountId, debit: amount, credit: 0, partyId },
        ],
      });
      await client.query('UPDATE supplier_advances SET journal_id=$2 WHERE advance_id=$1', [id, journalId]);
      await client.query(
        `INSERT INTO cash_transactions (branch_id, cash_account_id, direction, amount, transaction_date, description, party_id, created_by)
         VALUES ($1,$2,1,$3,$4,$5,$6,$7)`,
        [branchId, cashAccountId, amount, date, `سلفة مورد ${advanceNo}`, partyId, user.userId],
      );
      await logActivity(client, { userId: user.userId, branchId, action: 'supplier_advance.received',
        entity: 'supplier_advance', entityId: String(id), details: `${advanceNo} — ${amount}`, ip });
      return { advanceId: id, advanceNo, journalId, amount, cashAccountId };
    });
  }

  /** Apply advance to purchase invoice: Dr AP / Cr Supplier Advances. */
  async apply(id: number, dto: any, user: AuthUser, branchId: number, ip: string) {
    const key = dto?.clientRequestId ? String(dto.clientRequestId).trim() : null;
    if (key) {
      const found = await this.db.one<any>(
        `SELECT a.advance_id AS "advanceId", a.invoice_id AS "invoiceId", a.amount, a.journal_id AS "journalId"
           FROM supplier_advance_applications a WHERE a.client_request_id=$1`, [key],
      );
      if (found) return { ...found, duplicate: true };
    }
    return this.db.transaction(async (client) => {
      const row = await client.query<any>(
        'SELECT * FROM supplier_advances WHERE advance_id=$1::bigint FOR UPDATE', [id],
      );
      const adv = row.rows[0];
      if (!adv) throw new BadRequestException('السلفة غير موجودة');
      if (Number(adv.branch_id) !== Number(branchId)) throw new BadRequestException('السلفة تخص فرعًا آخر');
      if (Number(adv.status) !== 1 && Number(adv.status) !== 2) throw new BadRequestException('السلفة غير قابلة للتخصيص');
      const amount = round2(dto?.amount ?? 0);
      if (!(amount > 0)) throw new BadRequestException('مبلغ التخصيص يجب أن يكون أكبر من صفر');
      if (amount > Number(adv.still_open) + 0.005) throw new BadRequestException('المبلغ أكبر من رصيد السلفة');

      const inv = await client.query<any>(
        'SELECT * FROM invoices WHERE invoice_id=$1::bigint FOR UPDATE', [Number(dto.invoiceId)],
      );
      if (!inv.rows.length) throw new BadRequestException('الفاتورة غير موجودة');
      const invoice = inv.rows[0];
      if (Number(invoice.invoice_type) !== 2) throw new BadRequestException('التخصيص على فواتير المشتريات فقط');
      if (Number(invoice.party_id) !== Number(adv.party_id)) throw new BadRequestException('الفاتورة تخص موردًا آخر');
      if (Number(invoice.status) === 3) throw new BadRequestException('الفاتورة ملغاة');
      const remainingInv = round2(Number(invoice.total_amount) - Number(invoice.paid_amount));
      if (remainingInv <= 0.005) throw new BadRequestException('الفاتورة مسددة بالكامل');
      if (amount > remainingInv + 0.005) throw new BadRequestException('المبلغ أكبر من متبقي الفاتورة');

      const supAdv = await requireMapping(client, 'SUPPLIER_ADVANCES', 'سلف الموردين');
      const ap = await requireMapping(client, 'AP', 'ذمم الموردين');
      // Settlement: Dr AP (credit to supplier) / Cr Supplier Advances
      const journalId = await postJournal(client, {
        branchId, journalDate: today(), journalType: 9,
        description: `تخصيص سلفة مورد على فاتورة ${invoice.invoice_no}`,
        sourceType: 'supplier_advance_applied', sourceId: id, userId: user.userId,
        lines: [
          { accountId: ap.accountId, debit: amount, credit: 0, partyId: Number(invoice.party_id) },
          { accountId: supAdv.accountId, debit: 0, credit: amount, partyId: Number(adv.party_id) },
        ],
      });

      const newPaid = round2(Number(adv.paid_amount) + amount);
      const newStillOpen = round2(Number(adv.amount) - newPaid);
      const fullyApplied = newStillOpen <= 0.005;
      await client.query(
        'UPDATE supplier_advances SET paid_amount=$2, still_open=$3, status=$4 WHERE advance_id=$1',
        [id, newPaid, newStillOpen, fullyApplied ? 3 : (newPaid > 0 ? 2 : 1)],
      );
      await client.query(
        `INSERT INTO supplier_advance_applications (advance_id, invoice_id, amount, journal_id, client_request_id)
         VALUES ($1::bigint,$2::bigint,$3,$4::bigint,$5)`,
        [id, invoice.invoice_id, amount, journalId, key],
      );
      const newPaidInv = round2(Number(invoice.paid_amount) + amount);
      await client.query(
        'UPDATE invoices SET paid_amount=$2, payment_type=CASE WHEN $3<=0 THEN 1 ELSE 3 END WHERE invoice_id=$1',
        [invoice.invoice_id, newPaidInv, round2(Number(invoice.total_amount) - newPaidInv)],
      );
      await logActivity(client, { userId: user.userId, branchId, action: 'supplier_advance.applied',
        entity: 'supplier_advance', entityId: String(id), details: `invoice=${invoice.invoice_no} amount=${amount}`, ip });
      return { advanceId: id, invoiceId: Number(invoice.invoice_id), amount, journalId, status: fullyApplied ? 3 : 2 };
    });
  }
}

@Controller('purchases/supplier-advances')
export class SupplierAdvancesController {
  constructor(private readonly svc: SupplierAdvancesService) {}
  @RequirePermissions('purchases.view') @Get()
  list(@CurrentBranch() b: number, @Query() q: any) { return this.svc.list(b, q); }
  @RequirePermissions('purchases.view') @Get(':id')
  detail(@Param('id', ParseIntPipe) id: number) { return this.svc.detail(id); }
  @RequirePermissions('purchases.manage') @Post()
  receive(@Body() dto: any, @CurrentUser() u: AuthUser, @CurrentBranch() b: number, @Req() req: Request) {
    return this.svc.receive(dto, u, b, req.ip ?? req.socket?.remoteAddress ?? 'unknown');
  }
  @RequirePermissions('purchases.manage') @Post(':id/apply')
  apply(@Param('id', ParseIntPipe) id: number, @Body() dto: any, @CurrentUser() u: AuthUser,
    @CurrentBranch() b: number, @Req() req: Request) {
    return this.svc.apply(id, dto, u, b, req.ip ?? req.socket?.remoteAddress ?? 'unknown');
  }
  @RequirePermissions('purchases.manage') @Post(':id/applications/:appId/reverse')
  reverseApplication(@Param('id', ParseIntPipe) id: number, @Param('appId', ParseIntPipe) appId: number,
    @Body() dto: any, @CurrentUser() u: AuthUser, @CurrentBranch() b: number, @Req() req: Request) {
    return this.svc.reverseApplication(id, appId, dto, u, b, req.ip ?? req.socket?.remoteAddress ?? 'unknown');
  }
  @RequirePermissions('purchases.manage') @Post(':id/cancel')
  cancel(@Param('id', ParseIntPipe) id: number, @Body() dto: any, @CurrentUser() u: AuthUser,
    @CurrentBranch() b: number, @Req() req: Request) {
    return this.svc.cancel(id, dto, u, b, req.ip ?? req.socket?.remoteAddress ?? 'unknown');
  }
}

@Module({ controllers: [SupplierAdvancesController], providers: [SupplierAdvancesService] })
export class SupplierAdvancesModule {}
