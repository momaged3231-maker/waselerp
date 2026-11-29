import {
  BadRequestException, Body, Controller, Injectable, Module,
  Param, ParseIntPipe, Post, Req,
} from '@nestjs/common';
import { Request } from 'express';
import { DatabaseService } from '../../common/database/database.service';
import { postJournal, requireMapping } from '../../common/posting';
import { logActivity } from '../../common/audit';
import { assertClientRequestId } from '../../common/settings';
import { AuthUser, CurrentBranch, CurrentUser, RequirePermissions } from '../../common/security';

const round2 = (n: number) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const today = () => new Date().toISOString().slice(0, 10);

@Injectable()
export class CustomerAdvancesService {
  constructor(private readonly db: DatabaseService) {}

  /** C3-02 — receive customer advance: Dr Cash/Bank / Cr Customer Advances (liability). */
  async receive(dto: any, user: AuthUser, branchId: number, ip: string) {
    await assertClientRequestId(this.db, dto);
    const key = dto?.clientRequestId ? String(dto.clientRequestId).trim() : null;
    if (key) {
      const found = await this.db.one<any>(
        `SELECT advance_id AS "advanceId", advance_no AS "advanceNo", journal_id AS "journalId",
                cash_account_id AS "cashAccountId" FROM customer_advances WHERE client_request_id=$1`,
        [key],
      );
      if (found) return { ...found, duplicate: true };
    }
    const amount = round2(dto?.amount ?? 0);
    const partyId = Number(dto?.partyId ?? 0);
    const cashAccountId = Number(dto?.cashAccountId ?? dto?.cash_account_id ?? 0);
    if (!(amount > 0)) throw new BadRequestException('مبلغ الدفعة المقدمة يجب أن يكون أكبر من صفر');
    if (!partyId) throw new BadRequestException('العميل إلزامي');
    // TD-72 — the funding account is mandatory and is stored on the advance.
    if (!cashAccountId) throw new BadRequestException('حساب الخزينة أو البنك إلزامي');
    return this.db.transaction(async (client) => {
      const p = await client.query('SELECT party_id FROM parties WHERE party_id=$1::int', [partyId]);
      if (!p.rows.length) throw new BadRequestException('العميل غير موجود');
      const ca = await client.query<{ gl_account_id: number }>(
        'SELECT gl_account_id FROM cash_accounts WHERE cash_account_id=$1::int', [cashAccountId]);
      if (!ca.rows.length || !ca.rows[0].gl_account_id)
        throw new BadRequestException('حساب الخزينة غير موجود أو غير مرتبط بحساب محاسبي');
      const date = String(dto.advanceDate ?? today()).slice(0, 10);
      const seq = await this.db.nextNumber(client, `custadv:${branchId}`);
      const advanceNo = `CA-${branchId}-${String(seq).padStart(6, '0')}`;
      const inserted = await client.query<{ advance_id: number }>(
        `INSERT INTO customer_advances (branch_id, party_id, advance_no, advance_date, amount, status, notes,
                                        created_by, client_request_id, cash_account_id)
         VALUES ($1::int,$2::int,$3,$4::date,$5,1,$6,$7,$8,$9::int) RETURNING advance_id`,
        [branchId, partyId, advanceNo, date, amount, String(dto?.notes ?? '').trim() || null,
          user.userId, key, cashAccountId],
      );
      const id = Number(inserted.rows[0].advance_id);
      const advances = await requireMapping(client, 'CUSTOMER_ADVANCES', 'دفعات العملاء المقدمة');
      const journalId = await postJournal(client, {
        branchId, journalDate: date, journalType: 4,
        description: `دفعة مقدمة من عميل ${advanceNo}`,
        sourceType: 'customer_advance_received', sourceId: id, userId: user.userId,
        lines: [
          { accountId: Number(ca.rows[0].gl_account_id), debit: amount, credit: 0 },
          { accountId: advances.accountId, debit: 0, credit: amount, partyId },
        ],
      });
      await client.query('UPDATE customer_advances SET journal_id=$2::bigint WHERE advance_id=$1::bigint', [id, journalId]);
      await logActivity(client, {
        userId: user.userId, branchId, action: 'sales.customer_advance.received',
        entity: 'customer_advance', entityId: String(id), details: `${advanceNo} — ${amount}`, ip,
      });
      return { advanceId: id, advanceNo, journalId, amount, cashAccountId };
    });
  }

  /** C3-03/04 — apply advance to an open invoice: Dr Customer Advances / Cr AR. */
  async apply(id: number, dto: any, user: AuthUser, branchId: number, ip: string) {
    const key = dto?.clientRequestId ? String(dto.clientRequestId).trim() : null;
    if (key) {
      const found = await this.db.one<any>(
        `SELECT a.advance_id AS "advanceId", a.invoice_id AS "invoiceId", a.amount,
                a.journal_id AS "journalId"
           FROM customer_advance_applications a WHERE a.client_request_id=$1`, [key],
      );
      if (found) return { ...found, duplicate: true };
    }
    return this.db.transaction(async (client) => {
      const row = await client.query<any>(
        'SELECT * FROM customer_advances WHERE advance_id=$1::bigint FOR UPDATE', [id]);
      const adv = row.rows[0];
      if (!adv) throw new BadRequestException('الدفعة المقدمة غير موجودة');
      if (Number(adv.branch_id) !== Number(branchId)) throw new BadRequestException('الدفعة تخص فرعًا آخر');
      if (Number(adv.status) !== 1) throw new BadRequestException('الدفعة مُسوّاة أو ملغاة');
      const amount = round2(dto?.amount ?? 0);
      if (!(amount > 0)) throw new BadRequestException('مبلغ التخصيص يجب أن يكون أكبر من صفر');
      if (amount > Number(adv.remaining_amount) + 0.005)
        throw new BadRequestException('المبلغ أكبر من رصيد الدفعة المقدمة');

      const inv = await client.query<any>(
        'SELECT * FROM invoices WHERE invoice_id=$1::bigint FOR UPDATE', [Number(dto.invoiceId)]);
      if (!inv.rows.length) throw new BadRequestException('الفاتورة غير موجودة');
      const invoice = inv.rows[0];
      if (Number(invoice.invoice_type) !== 1) throw new BadRequestException('التخصيص على فواتير المبيعات فقط');
      if (Number(invoice.party_id) !== Number(adv.party_id)) throw new BadRequestException('الفاتورة تخص عميلًا آخر');
      if (Number(invoice.status) === 3) throw new BadRequestException('الفاتورة ملغاة');
      const remainingInv = round2(Number(invoice.total_amount) - Number(invoice.paid_amount));
      if (remainingInv <= 0.005) throw new BadRequestException('الفاتورة مدفوعة بالكامل');
      if (amount > remainingInv + 0.005) throw new BadRequestException('المبلغ أكبر من متبقي الفاتورة');

      const advances = await requireMapping(client, 'CUSTOMER_ADVANCES', 'دفعات العملاء المقدمة');
      const ar = await requireMapping(client, 'AR', 'الذمم المدينة');
      const journalId = await postJournal(client, {
        branchId, journalDate: today(), journalType: 9,
        description: `تطبيق دفعة مقدمة على فاتورة ${invoice.invoice_no}`,
        sourceType: 'customer_advance_applied', sourceId: id, userId: user.userId,
        lines: [
          { accountId: advances.accountId, debit: amount, credit: 0, partyId: Number(adv.party_id) },
          { accountId: ar.accountId, debit: 0, credit: amount, partyId: Number(invoice.party_id) },
        ],
      });
      const newApplied = round2(Number(adv.applied_amount) + amount);
      const fullyApplied = newApplied >= Number(adv.amount) - 0.005;
      await client.query(
        'UPDATE customer_advances SET applied_amount=$2::numeric, status=$3::int WHERE advance_id=$1::bigint',
        [id, newApplied, fullyApplied ? 2 : 1],
      );
      await client.query(
        `INSERT INTO customer_advance_applications (advance_id, invoice_id, amount, journal_id, client_request_id)
         VALUES ($1::bigint,$2::bigint,$3,$4::bigint,$5)`,
        [id, invoice.invoice_id, amount, journalId, key],
      );
      const newPaid = round2(Number(invoice.paid_amount) + amount);
      await client.query(
        'UPDATE invoices SET paid_amount=$2::numeric, payment_type=CASE WHEN $3::numeric<=0 THEN 1 ELSE 3 END WHERE invoice_id=$1::bigint',
        [invoice.invoice_id, newPaid, round2(Number(invoice.total_amount) - newPaid)],
      );
      await logActivity(client, {
        userId: user.userId, branchId, action: 'sales.customer_advance.applied',
        entity: 'customer_advance', entityId: String(id),
        details: `invoice=${invoice.invoice_no} amount=${amount}`, ip,
      });
      return { advanceId: id, invoiceId: Number(invoice.invoice_id), amount, journalId, status: fullyApplied ? 2 : 1 };
    });
  }
}

@Controller('sales/customer-advances')
export class CustomerAdvancesController {
  constructor(private readonly svc: CustomerAdvancesService) {}
  @RequirePermissions('sales.manage') @Post()
  receive(@Body() dto: any, @CurrentUser() u: AuthUser, @CurrentBranch() b: number, @Req() req: Request) {
    return this.svc.receive(dto, u, b, req.ip ?? req.socket?.remoteAddress ?? 'unknown');
  }
  @RequirePermissions('sales.manage') @Post(':id/apply')
  apply(@Param('id', ParseIntPipe) id: number, @Body() dto: any, @CurrentUser() u: AuthUser,
    @CurrentBranch() b: number, @Req() req: Request) {
    return this.svc.apply(id, dto, u, b, req.ip ?? req.socket?.remoteAddress ?? 'unknown');
  }
}

@Module({ controllers: [CustomerAdvancesController], providers: [CustomerAdvancesService] })
export class CustomerAdvancesModule {}
