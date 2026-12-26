import {
  Body, Controller, Get, Injectable, Module, Param, ParseIntPipe, Post, Query, BadRequestException,
} from '@nestjs/common';
import { DatabaseService } from '../../common/database/database.service';
import { postJournal, resolveMapping } from '../../common/posting';
import { addMonthsClamped, asIsoDate } from '../../common/dates';
import { AuthUser, CurrentBranch, CurrentUser, RequireAnyPermission, RequirePermissions } from '../../common/security';

export interface InstallmentPlanInput {
  partyId: number;
  invoiceId?: number;
  title?: string;
  totalAmount: number;
  downPayment?: number;
  installmentCount: number;
  frequency?: number;   // 1 monthly, 2 weekly
  startDate: string;
  notes?: string;
  guarantorPartyId?: number;
  guarantorName?: string;
  guarantorPhone?: string;
  guarantorIdNumber?: string;
}

@Injectable()
export class InstallmentsService {
  constructor(private readonly db: DatabaseService) {}

  async list(params: { partyId?: number; branchId: number; status?: number }) {
    return this.db.query(
      `SELECT p.installment_plan_id AS "planId", p.plan_no AS "planNo", p.title, p.total_amount AS "totalAmount",
              p.down_payment AS "downPayment", p.installment_count AS "installmentCount", p.frequency,
              p.start_date AS "startDate", pa.name AS "partyName", p.party_id AS "partyId",
              (SELECT COUNT(*)::int FROM installment_schedule s WHERE s.installment_plan_id = p.installment_plan_id) AS "scheduleCount",
              (SELECT COUNT(*)::int FROM installment_schedule s WHERE s.installment_plan_id = p.installment_plan_id AND s.status = 1) AS "dueCount",
              COALESCE((SELECT SUM(s.amount) FROM installment_schedule s WHERE s.installment_plan_id = p.installment_plan_id), 0) AS "scheduledAmount",
              COALESCE((SELECT SUM(s.paid_amount) FROM installment_schedule s WHERE s.installment_plan_id = p.installment_plan_id), 0) AS "paidAmount"
         FROM installment_plans p JOIN parties pa ON pa.party_id = p.party_id
        WHERE ($1::int = 0 OR p.party_id = $1)
          AND ($2::int = 0 OR p.branch_id = $2)
        ORDER BY p.installment_plan_id DESC`,
      [params.partyId ?? 0, params.branchId],
    );
  }

  async findOne(id: number) {
    const plan = await this.db.one<any>(
      `SELECT p.installment_plan_id AS "planId", p.plan_no AS "planNo", p.title, p.total_amount AS "totalAmount",
              p.down_payment AS "downPayment", p.installment_count AS "installmentCount", p.frequency,
              p.start_date AS "startDate", p.notes, p.party_id AS "partyId", pa.name AS "partyName",
              p.invoice_id AS "invoiceId",
               p.guarantor_party_id AS "guarantorPartyId", p.guarantor_name AS "guarantorName",
               p.guarantor_phone AS "guarantorPhone", p.guarantor_id_number AS "guarantorIdNumber"
         FROM installment_plans p JOIN parties pa ON pa.party_id = p.party_id
        WHERE p.installment_plan_id = $1`,
      [id],
    );
    if (!plan) return null;

    const schedule = await this.db.query(
      `SELECT s.installment_schedule_id AS "scheduleId", s.installment_no AS "installmentNo", s.due_date AS "dueDate",
              s.amount, s.paid_amount AS "paidAmount", s.paid_date AS "paidDate", s.status
         FROM installment_schedule s WHERE s.installment_plan_id = $1 ORDER BY s.installment_no`,
      [id],
    );
    return { plan, schedule };
  }

  /** Creates a plan and its schedule; the financed amount is booked on the party ledger. */
  async create(dto: InstallmentPlanInput, user: AuthUser, branchId: number) {
    if (!dto.partyId) throw new BadRequestException('العميل مطلوب');
    if (!dto.installmentCount || dto.installmentCount < 1) throw new BadRequestException('عدد الأقساط غير صحيح');
    const downPayment = Number(dto.downPayment ?? 0);
    const financed = Number(dto.totalAmount) - downPayment;
    if (financed <= 0) throw new BadRequestException('المبلغ financed يجب أن يكون أكبر من الدفعة المقدمة');

    return this.db.transaction(async (client) => {
      // DAA-05 — an invoice-backed plan is a payment SCHEDULE over an
      // already-posted receivable. Validate the link before writing anything.
      let invoiceId: number | null = null;
      if (dto.invoiceId) {
        const inv = await client.query<any>(
          'SELECT invoice_id, invoice_type, party_id, total_amount, paid_amount, status FROM invoices WHERE invoice_id=$1::bigint FOR UPDATE',
          [Number(dto.invoiceId)],
        );
        if (!inv.rows.length) throw new BadRequestException('الفاتورة المحددة غير موجودة');
        const linked = inv.rows[0];
        if (Number(linked.invoice_type) !== 1) throw new BadRequestException('التقسيط على فواتير المبيعات فقط');
        if (Number(linked.party_id) !== Number(dto.partyId)) throw new BadRequestException('الفاتورة تخص عميلًا آخر');
        if (Number(linked.status) === 3) throw new BadRequestException('الفاتورة ملغاة');
        if (financed > Number(linked.total_amount) - Number(linked.paid_amount) + 0.005) {
          throw new BadRequestException('مبلغ التقسيط أكبر من متبقي الفاتورة');
        }
        invoiceId = Number(linked.invoice_id);
      }
      const serial = await this.db.nextNumber(client, `installment:${branchId}`);
      const planNo = `INS-${new Date().getFullYear()}-${String(serial).padStart(6, '0')}`;

      const plan = await client.query<{ installment_plan_id: number }>(
        `INSERT INTO installment_plans
           (plan_no, branch_id, party_id, title, total_amount, down_payment, installment_count, frequency,
            start_date, invoice_id, notes, created_by, guarantor_party_id, guarantor_name, guarantor_phone, guarantor_id_number)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::date,$10,$11,$12,$13,$14,$15,$16) RETURNING installment_plan_id`,
        [planNo, branchId, dto.partyId, dto.title ?? `تقسيط فاتورة`, Number(dto.totalAmount), downPayment,
          dto.installmentCount, dto.frequency ?? 1, dto.startDate, invoiceId, dto.notes ?? null, user.userId,
          dto.guarantorPartyId ?? null, dto.guarantorName ?? null, dto.guarantorPhone ?? null, dto.guarantorIdNumber ?? null],
      );
      const planId = Number(plan.rows[0].installment_plan_id);

      const count = Number(dto.installmentCount);
      const base = Math.floor((financed / count) * 100) / 100;
      let allocated = 0;
      for (let i = 0; i < count; i++) {
        const amount = i === count - 1 ? Math.round((financed - allocated) * 100) / 100 : base;
        allocated += amount;
        // F9 — month-end dates stay month-end instead of rolling into the
        // next month (31 Jan + 1 month is 28/29 Feb, never 3 March).
        let dueDateIso: string;
        if ((dto.frequency ?? 1) === 2) {
          const weekly = new Date(`${String(dto.startDate).slice(0, 10)}T00:00:00Z`);
          weekly.setUTCDate(weekly.getUTCDate() + 7 * (i + 1));
          dueDateIso = weekly.toISOString().slice(0, 10);
        } else {
          dueDateIso = addMonthsClamped(String(dto.startDate), i + 1);
        }
        await client.query(
          `INSERT INTO installment_schedule (installment_plan_id, installment_no, due_date, amount, paid_amount, status)
           VALUES ($1,$2,$3::date,$4,0,1)`,
          [planId, i + 1, dueDateIso, amount],
        );
      }

      // DAA-05 — DO NOT post a ledger debit here. A plan is a schedule:
      // its invoice (when linked) already debited AR in BOTH the customer
      // ledger and GL; a standalone plan has no GL receivable either. Posting
      // `financed` here doubled the customer balance (TD-38) and made
      // v_customer_exposure overstate the debt. Payments are the only posting.
      return { planId, planNo, financed, installments: count };
    });
  }

  /** Records a payment against an installment and credits the party ledger. */
  async pay(scheduleId: number, body: { amount: number; paidDate?: string; cashAccountId?: number; notes?: string },
    user: AuthUser, branchId: number) {
    if (!(Number(body.amount) > 0)) throw new BadRequestException('المبلغ يجب أن يكون أكبر من صفر');

    return this.db.transaction(async (client) => {
      const row = await client.query<any>(
        `SELECT s.*, p.party_id, p.plan_no, p.branch_id, p.invoice_id AS "invoiceId"
           FROM installment_schedule s JOIN installment_plans p ON p.installment_plan_id = s.installment_plan_id
          WHERE s.installment_schedule_id = $1 FOR UPDATE`,
        [scheduleId],
      );
      if (!row.rows.length) throw new BadRequestException('القسط غير موجود');
      const schedule = row.rows[0];

      const remaining = Number(schedule.amount) - Number(schedule.paid_amount);
      const amount = Math.min(Number(body.amount), remaining);

      await client.query(
        `UPDATE installment_schedule
            SET paid_amount = paid_amount + $2,
                paid_date = COALESCE($3::date, paid_date),
                status = CASE WHEN paid_amount + $2 >= amount THEN 2 WHEN paid_amount + $2 > 0 THEN 3 ELSE 1 END
          WHERE installment_schedule_id = $1`,
        [scheduleId, amount, body.paidDate ?? null],
      );

      await client.query(
        `INSERT INTO ledger_entries (branch_id, party_id, direction, entry_type, amount, cash_account_id, reference_no, notes, created_by)
         VALUES ($1,$2,2,2,$3,$4,$5,$6,$7)`,
        [branchId, schedule.party_id, amount, body.cashAccountId ?? null, schedule.plan_no,
          body.notes ?? 'سداد قسط', user.userId],
      );

      // DAA-05 — a linked installment settles the underlying invoice, so the
      // operational paid amount must move with the sub-ledger and the GL.
      // FOR UPDATE on the invoice serialises concurrent payments of the plan.
      if (schedule.invoiceId) {
        const inv = await client.query<any>(
          'SELECT total_amount, paid_amount, status FROM invoices WHERE invoice_id=$1::bigint FOR UPDATE',
          [Number(schedule.invoiceId)],
        );
        if (inv.rows.length && Number(inv.rows[0].status) !== 3) {
          const total = Number(inv.rows[0].total_amount);
          const newPaid = Math.round((Math.min(total, Number(inv.rows[0].paid_amount) + amount)) * 100) / 100;
          await client.query(
            `UPDATE invoices SET paid_amount=$2::numeric,
                    payment_type = CASE WHEN $2::numeric<=0 THEN 2 WHEN $3::numeric<=0 THEN 1 ELSE 3 END
              WHERE invoice_id=$1::bigint`,
            [Number(schedule.invoiceId), newPaid, Math.round((total - newPaid) * 100) / 100],
          );
        }
      }

      if (body.cashAccountId) {
        await client.query(
          `INSERT INTO cash_transactions (branch_id, cash_account_id, direction, amount, transaction_date, description, party_id, created_by)
           VALUES ($1,$2,1,$3, COALESCE($4::date, now()), $5, $6, $7)`,
          [branchId, body.cashAccountId, amount, body.paidDate ?? null,
            `سداد قسط - ${schedule.plan_no}`, schedule.party_id, user.userId],
        );

        // General ledger: cash in, receivable out.
        const cash = await client.query<{ gl_account_id: number | null }>(
          'SELECT gl_account_id FROM cash_accounts WHERE cash_account_id = $1::int',
          [body.cashAccountId],
        );
        const cashAccount = cash.rows[0]?.gl_account_id ?? (await resolveMapping(client, 'CASH'))?.accountId;
        const receivable = await resolveMapping(client, 'AR');
        if (cashAccount && receivable) {
          await postJournal(client, {
            branchId,
            journalType: 4,
            journalDate: asIsoDate(body.paidDate) ?? undefined,
            description: `سداد قسط - ${schedule.plan_no}`,
            sourceType: 'installment',
            sourceId: scheduleId,
            lines: [
              { accountId: cashAccount, debit: amount, description: 'تحصيل قسط' },
              { accountId: receivable.accountId, credit: amount, partyId: schedule.party_id, description: 'سداد قسط' },
            ],
            userId: user.userId,
          });
        }
      }

      return { scheduleId, paid: amount, remaining: remaining - amount };
    });
  }

  /** Upcoming installments inside a window (used for alerts). */
  async due(days: number, branchId: number) {
    return this.db.query(
      `SELECT s.installment_schedule_id AS "scheduleId", s.installment_no AS "installmentNo", s.due_date AS "dueDate",
              s.amount, s.paid_amount AS "paidAmount", pa.name AS "partyName", pa.phone, p.plan_no AS "planNo",
              (s.amount - s.paid_amount) AS remaining
         FROM installment_schedule s
         JOIN installment_plans p ON p.installment_plan_id = s.installment_plan_id
         JOIN parties pa ON pa.party_id = p.party_id
        WHERE s.status <> 2
          AND s.due_date <= CURRENT_DATE + ($1::int || ' days')::interval
          AND ($2::int = 0 OR p.branch_id = $2)
        ORDER BY s.due_date`,
      [days, branchId],
    );
  }
}

@Controller('installments')
export class InstallmentsController {
  constructor(private readonly service: InstallmentsService) {}

  @RequireAnyPermission('parties.ledger', 'sales.view')
  @Get('plans')
  list(@Query('partyId') partyId: string, @CurrentBranch() branchId: number) {
    return this.service.list({ partyId: partyId ? Number(partyId) : undefined, branchId });
  }

  @RequirePermissions('parties.ledger')
  @Get('due')
  due(@Query('days') days: string, @CurrentBranch() branchId: number) {
    return this.service.due(Number(days) || 7, branchId);
  }

  @RequirePermissions('parties.ledger')
  @Get('plans/:id')
  findOne(@Param('id', ParseIntPipe) id: number) {
    return this.service.findOne(id);
  }

  @RequireAnyPermission('sales.manage', 'parties.manage')
  @Post('plans')
  create(@Body() dto: InstallmentPlanInput, @CurrentUser() user: AuthUser, @CurrentBranch() branchId: number) {
    return this.service.create(dto, user, branchId);
  }

  @RequireAnyPermission('cash.manage', 'parties.ledger')
  @Post('schedule/:id/pay')
  pay(@Param('id', ParseIntPipe) id: number, @Body() body: { amount: number; paidDate?: string; cashAccountId?: number; notes?: string },
    @CurrentUser() user: AuthUser, @CurrentBranch() branchId: number) {
    return this.service.pay(id, body, user, branchId);
  }
}

@Module({
  controllers: [InstallmentsController],
  providers: [InstallmentsService],
  exports: [InstallmentsService],
})
export class InstallmentsModule {}
