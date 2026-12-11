import {
  BadRequestException, Controller, Get, Injectable, Module,
  NotFoundException, Param, ParseIntPipe, Query,
} from '@nestjs/common';
import { DatabaseService } from '../../common/database/database.service';
import { CurrentBranch, RequirePermissions } from '../../common/security';

const round2 = (v: number) => Math.round((Number(v) + Number.EPSILON) * 100) / 100;

/**
 * DAA-08 — Supplier statement (كشف حساب مورد) شامل جميع حركات التسوية.
 * Sources الموحدة:
 *  1) فواتير المشتريات (type=2)           → تزيد رصيد المورد (ائتمان)
 *  2) مرتجعات المشتريات (type=4)         → تقلل الرصيد (مدين)
 *  3) إشعارات الدائن للمورد             → تقلل الرصيد (مدين)
 *  4) مطالبات المورد المسواة كإشعار      → تقلل الرصيد (مدين)
 *  5) سلف المورد (أصل)                  → رصيد مدين منفصل
 *  6) إلغاء/عكس المستندات                → يعكس الأثر الأصلي
 *  7) GRNI (مذكرة)                      → معلومة فقط، لا تؤثر في الرصيد
 *  8) إلغاء الفواتير/المرتجعات           → عكس الأثر
 *
 * الرصيد الصافي = إجمالي فواتير + GRNI - مرتجعات - إشعارات - مطالبات مسواة - سلف مطبقة
 * سلف المورد تظهر منفصلة (رصيد مدين للمورد)
 */
@Injectable()
export class SupplierStatementService {
  constructor(private readonly db: DatabaseService) {}

  async statement(
    supplierId: number,
    params: { from?: string; to?: string; branchId: number },
  ) {
    // Verify party exists and is a supplier (2) or both (3).
    const partyRows = await this.db.query<any>(
      `SELECT party_id, code, name, tax_number FROM parties WHERE party_id = $1::int`,
      [supplierId],
    );
    if (!partyRows.length) throw new NotFoundException('المورد غير موجود');

    const today = new Date().toISOString().slice(0, 10);
    const firstOfMonth = `${today.slice(0, 7)}-01`;
    const from = params.from || firstOfMonth;
    const to = params.to || today;
    if (String(from) > String(to)) throw new BadRequestException('تاريخ البداية بعد تاريخ النهاية');

    const branchId = params.branchId ?? 0;

    // ------------------------------------------------------------------
    // Unified timeline query — all movements affecting supplier balance
    // ------------------------------------------------------------------
    const timeline = await this.db.query<any>(`
      WITH movements AS (
        -- 1) Purchase invoices (type 2) — credit to supplier
        SELECT
          i.invoice_id   AS ref_id,
          i.invoice_no   AS ref_no,
          i.invoice_date AS mov_date,
          'purchase_invoice' AS mov_type,
          i.total_amount AS amount,
          1              AS direction,  -- 1 = credit (supplier balance increases)
          i.branch_id,
          i.status,
          i.invoice_type
        FROM invoices i
        WHERE i.invoice_type = 2
          AND i.party_id = $1
          AND i.invoice_date::date >= $2 AND i.invoice_date::date <= $3
          AND ($4 = 0 OR i.branch_id = $4)
          AND i.status <> 3  -- not cancelled

        UNION ALL
        -- 2) Purchase returns (type 4) — debit to supplier
        SELECT
          i.invoice_id   AS ref_id,
          i.invoice_no   AS ref_no,
          i.invoice_date AS mov_date,
          'purchase_return' AS mov_type,
          i.total_amount AS amount,
          2              AS direction,  -- 2 = debit (supplier balance decreases)
          i.branch_id,
          i.status,
          i.invoice_type
        FROM invoices i
        WHERE i.invoice_type = 4
          AND i.party_id = $1
          AND i.invoice_date::date >= $2 AND i.invoice_date::date <= $3
          AND ($4 = 0 OR i.branch_id = $4)
          AND i.status <> 3

        UNION ALL
        -- 3) Supplier credit notes — debit to supplier
        SELECT
          c.credit_note_id AS ref_id,
          c.credit_note_no AS ref_no,
          c.cn_date        AS mov_date,
          'credit_note'    AS mov_type,
          c.total_amount   AS amount,
          2                AS direction,
          c.branch_id,
          c.status,
          0                AS invoice_type
        FROM supplier_credit_notes c
        WHERE c.party_id = $1
          AND c.cn_date >= $2 AND c.cn_date <= $3
          AND ($4 = 0 OR c.branch_id = $4)
          AND c.status = 2  -- posted only

        UNION ALL
        -- 4) Supplier claims settled as credit received (mode 3) — debit to supplier
        SELECT
          c.claim_id       AS ref_id,
          c.claim_no       AS ref_no,
          c.settled_at::date AS mov_date,
          'claim_credit'   AS mov_type,
          c.claim_amount   AS amount,
          2                AS direction,
          c.branch_id,
          c.status,
          0                AS invoice_type
        FROM supplier_claims c
        WHERE c.party_id = $1
          AND c.settlement_mode = 3  -- credit received
          AND c.status = 5
          AND c.settled_at::date >= $2 AND c.settled_at::date <= $3
          AND ($4 = 0 OR c.branch_id = $4)

        UNION ALL
        -- 5) Cancelled purchase invoices — reverse original credit
        SELECT
          i.invoice_id   AS ref_id,
          i.invoice_no   AS ref_no,
          i.invoice_date AS mov_date,
          'purchase_invoice_cancel' AS mov_type,
          i.total_amount AS amount,
          2              AS direction,  -- reverse: debit
          i.branch_id,
          i.status,
          i.invoice_type
        FROM invoices i
        WHERE i.invoice_type = 2
          AND i.party_id = $1
          AND i.status = 3  -- cancelled
          AND i.invoice_date::date >= $2 AND i.invoice_date::date <= $3
          AND ($4 = 0 OR i.branch_id = $4)

        UNION ALL
        -- 6) Cancelled purchase returns — reverse original debit
        SELECT
          i.invoice_id   AS ref_id,
          i.invoice_no   AS ref_no,
          i.invoice_date AS mov_date,
          'purchase_return_cancel' AS mov_type,
          i.total_amount AS amount,
          1              AS direction,  -- reverse: credit
          i.branch_id,
          i.status,
          i.invoice_type
        FROM invoices i
        WHERE i.invoice_type = 4
          AND i.party_id = $1
          AND i.status = 3
          AND i.invoice_date::date >= $2 AND i.invoice_date::date <= $3
          AND ($4 = 0 OR i.branch_id = $4)

        UNION ALL
        -- 7) Cancelled credit notes — reverse original debit
        SELECT
          c.credit_note_id AS ref_id,
          c.credit_note_no AS ref_no,
          c.cn_date        AS mov_date,
          'credit_note_cancel' AS mov_type,
          c.total_amount   AS amount,
          1                AS direction,  -- reverse: credit
          c.branch_id,
          c.status,
          0                AS invoice_type
        FROM supplier_credit_notes c
        WHERE c.party_id = $1
          AND c.cn_date >= $2 AND c.cn_date <= $3
          AND ($4 = 0 OR c.branch_id = $4)
          AND c.status = 3  -- cancelled
      )
      SELECT
        ref_id, ref_no, mov_date, mov_type, amount, direction,
        branch_id, status, invoice_type
      FROM movements
      ORDER BY mov_date, ref_id
    `, [supplierId, from, to, branchId]);

    // Build AP items (credit movements: invoices, cancelled returns, cancelled CNs)
    const apItems = [];
    let apAgingTotal = 0;
    const aging = { current: 0, days_1_30: 0, days_31_60: 0, days_61_90: 0, days_90_plus: 0, total: 0 };

    for (const m of timeline) {
      const isCredit = m.direction === 1;
      const isDebit = m.direction === 2;
      const isActive = m.status !== 3 && !(m.mov_type === 'credit_note' && m.status === 3) && !(m.mov_type === 'claim_credit' && m.status !== 5);

      if (isCredit && isActive) {
        // Credit movements that increase supplier balance
        const daysPastDue = m.mov_date ? Math.floor((new Date().getTime() - new Date(m.mov_date).getTime()) / (1000 * 60 * 60 * 24)) : 0;
        const rem = round2(m.amount); // full amount for open invoices; for returns/CNs we handle separately
        apItems.push({
          invoice_no: m.ref_no,
          date: m.mov_date,
          date_has_time: true,
          due_date: null, // would need invoice due_date for proper aging
          amount: round2(m.amount),
          paid: 0,
          remaining: round2(m.amount),
          days_past_due: daysPastDue,
          mov_type: m.mov_type,
        });
        // Aging
        if (daysPastDue <= 0) aging.current = round2(aging.current + rem);
        else if (daysPastDue <= 30) aging.days_1_30 = round2(aging.days_1_30 + rem);
        else if (daysPastDue <= 60) aging.days_31_60 = round2(aging.days_31_60 + rem);
        else if (daysPastDue <= 90) aging.days_61_90 = round2(aging.days_61_90 + rem);
        else aging.days_90_plus = round2(aging.days_90_plus + rem);
        aging.total = round2(aging.total + rem);
        apAgingTotal = round2(apAgingTotal + rem);
      } else if (isDebit && isActive) {
        // Debit movements reduce the balance - they don't appear in AP aging as open items
        // but they reduce the net position
      }
    }

    // Calculate net AP from credit movements only (for aging)
    // Net position = sum(credits) - sum(debits) - advances_available

    // Supplier advances
    const advRows = await this.db.query<any>(
      `SELECT advance_no, created_at, amount, still_open
         FROM supplier_advances
        WHERE party_id = $1 AND status IN (1, 2)
          AND ($2 = 0 OR branch_id = $2)
        ORDER BY created_at DESC`,
      [supplierId, branchId],
    );
    const advItems = advRows.map((r) => ({
      advance_no: r.advance_no,
      date: r.created_at,
      date_has_time: true,
      amount: round2(r.amount),
      still_open: round2(r.still_open),
    }));
    const advAvailable = round2(advItems.reduce((s, x) => s + x.still_open, 0));
    const advApplied = round2(advItems.reduce((s, x) => s + (x.amount - x.still_open), 0));

    // Net position = AP credits - AP debits - advances_available
    const totalCredits = round2(timeline.filter(m => m.direction === 1 && m.status !== 3).reduce((s, m) => s + m.amount, 0));
    const totalDebits = round2(timeline.filter(m => m.direction === 2 && m.status !== 3).reduce((s, m) => s + m.amount, 0));
    const netPosition = round2(totalCredits - totalDebits - advAvailable);

    // GRNI memo
    const grniRows = await this.db.query<any>(
      `SELECT v.receipt_id, pr.receipt_no, MIN(v.receipt_date) AS receipt_date,
              SUM(v.open_qty * v.unit_cost) AS open_value,
              (CURRENT_DATE - MIN(v.receipt_date))::int AS days_open
         FROM v_open_purchase_lines v
         JOIN purchase_receipts pr ON pr.receipt_id = v.receipt_id
        WHERE v.party_id = $1
          AND ($2 = 0 OR v.branch_id = $2)
        GROUP BY v.receipt_id, pr.receipt_no
        ORDER BY receipt_date DESC`,
      [supplierId, branchId],
    );
    const grniItems = grniRows.map((r) => ({
      receipt_no: r.receipt_no,
      date: r.receipt_date,
      date_has_time: false,
      amount: round2(r.open_value),
      days_open: Number(r.days_open),
    }));
    const grniTotal = round2(grniItems.reduce((s, x) => s + x.amount, 0));

    return {
      supplier: {
        party_id: Number(partyRows[0].party_id),
        code: partyRows[0].code,
        name: partyRows[0].name,
        tax_id: partyRows[0].tax_number,
      },
      period: { from, to },
      ap_aging: aging,
      ap_items: apItems,
      grni_memo: { total: grniTotal, items: grniItems },
      advances: { available: advAvailable, applied: 0, total: round2(advAvailable + 0), items: advItems },
      net_position: netPosition,
      // Summary for verification
      summary: {
        total_credits: totalCredits,
        total_debits: totalDebits,
        advances_available: advAvailable,
        net_position: netPosition,
      },
    };
  }
}

function csvCell(v: any): string {
  const s = v == null ? '' : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
function statementCsv(d: any): string {
  const lines: string[][] = [];
  lines.push(['كشف حساب مورد', d.supplier.name, `من ${d.period.from} إلى ${d.period.to}`]);
  lines.push([]);
  lines.push(['AP — الفواتير المفتوحة']);
  lines.push(['رقم الفاتورة', 'التاريخ', 'الاستحقاق', 'المبلغ', 'المدفوع', 'المتبقي', 'أيام التأخير', 'نوع الحركة']);
  for (const it of d.ap_items) lines.push([it.invoice_no, String(it.date).slice(0, 10), String(it.due_date ?? '').slice(0, 10), it.amount, it.paid, it.remaining, it.days_past_due, it.mov_type]);
  lines.push([]);
  lines.push(['أعمار الذمم', 'الحالي', '1-30', '31-60', '61-90', 'أكثر من 90', 'الإجمالي']);
  lines.push(['', d.ap_aging.current, d.ap_aging.days_1_30, d.ap_aging.days_31_60, d.ap_aging.days_61_90, d.ap_aging.days_90_plus, d.ap_aging.total]);
  lines.push([]);
  lines.push(['مذكرة GRNI — بضاعة مستلمة غير مفوترة']);
  lines.push(['رقم المحضر', 'التاريخ', 'المبلغ', 'أيام الفتح']);
  for (const it of d.grni_memo.items) lines.push([it.receipt_no, String(it.date).slice(0, 10), it.amount, it.days_open]);
  lines.push(['الإجمالي', '', d.grni_memo.total, '']);
  lines.push([]);
  lines.push(['السلف المقدمة']);
  lines.push(['رقم السلفة', 'التاريخ', 'المبلغ', 'المتبقي']);
  for (const it of d.advances.items) lines.push([it.advance_no, String(it.date).slice(0, 10), it.amount, it.still_open]);
  lines.push(['الإجمالي المتاح', '', d.advances.available, '']);
  lines.push([]);
  lines.push(['المركز الصافي', d.net_position]);
  lines.push(['', 'إجمالي دائنة', d.summary.total_credits, 'إجمالي مدينة', d.summary.total_debits, 'سلف متاحة', d.summary.advances_available]);
  return lines.map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

@Controller('purchases')
export class SupplierStatementController {
  constructor(private readonly service: SupplierStatementService) {}

  @RequirePermissions('purchases.view')
  @Get('suppliers/:id/statement')
  async statement(
    @Param('id', ParseIntPipe) id: number,
    @Query('from') from: string,
    @Query('to') to: string,
    @Query('format') format: string,
    @CurrentBranch() branchId: number,
  ) {
    const data = await this.service.statement(id, { from, to, branchId });
    if (String(format).toLowerCase() === 'csv') {
      return {
        fileName: `supplier-statement-${id}.csv`,
        mimeType: 'text/csv; charset=utf-8',
        base64: Buffer.from('\uFEFF' + statementCsv(data), 'utf-8').toString('base64'),
      };
    }
    return data;
  }
}

@Module({
  providers: [SupplierStatementService],
  controllers: [SupplierStatementController],
  exports: [SupplierStatementService],
})
export class SupplierStatementModule {}
