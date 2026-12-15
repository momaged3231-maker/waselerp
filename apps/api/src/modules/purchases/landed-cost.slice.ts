import {
  BadRequestException, Body, Controller, Get, Injectable, Module,
  Param, ParseIntPipe, Post, Query, Req,
} from '@nestjs/common';
import { Request } from 'express';
import { DatabaseService } from '../../common/database/database.service';
import { postJournal, requireMapping } from '../../common/posting';
import { toBaseUnits } from '../../common/stock';
import { AuthUser, CurrentBranch, CurrentUser, RequirePermissions } from '../../common/security';
import { logActivity } from '../../common/audit';
import { assertClientRequestId } from '../../common/settings';

const round2 = (n: number) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const round4 = (n: number) => Math.round((Number(n) + Number.EPSILON) * 10000) / 10000;
const round6 = (n: number) => Math.round((Number(n) + Number.EPSILON) * 1e6) / 1e6;
const today = () => new Date().toISOString().slice(0, 10);

/**
 * DAA-10 — Landed cost: capitalize a freight bill into inventory cost.
 *
 * The freight document references one GRN (purchase_receipts). Its amount is
 * allocated over the receipt lines by line value (accepted base qty × unit
 * cost). Each item/warehouse allocation splits by what is still on hand:
 *   inventory portion -> Dr INVENTORY, lifts the moving average cost
 *   COGS portion      -> Dr COGS (the goods were already sold)
 *   VAT               -> Dr VAT_INPUT (when given)
 *   credit            -> Cr AP (carrier/supplier) or Cr Cash when paid now
 * Invariant: amount = Σ inventory portions + Σ COGS portions (rounding to COGS).
 *
 * Stock trace: one qty-0 movement (move_type 12) per item records the
 * per-unit uplift; quantities never change here.
 */
@Injectable()
export class LandedCostService {
  constructor(private readonly db: DatabaseService) {}

  async list(branchId: number, q: any) {
    const where = ['d.branch_id = $1'];
    const args: any[] = [branchId];
    if (q?.receiptId) { args.push(Number(q.receiptId)); where.push(`d.receipt_id = $${args.length}`); }
    if (q?.partyId) { args.push(Number(q.partyId)); where.push(`d.party_id = $${args.length}`); }
    if (q?.status) { args.push(Number(q.status)); where.push(`d.status = $${args.length}`); }
    return this.db.query(
      `SELECT d.doc_id AS "docId", d.doc_no AS "docNo", d.party_id AS "partyId", p.name AS "partyName",
              d.receipt_id AS "receiptId", pr.receipt_no AS "receiptNo", d.amount, d.tax_amount AS "taxAmount",
              d.payment_mode AS "paymentMode", d.doc_date AS "docDate", d.status, d.journal_id AS "journalId",
              d.created_at AS "createdAt"
         FROM landed_cost_documents d
         JOIN parties p ON p.party_id = d.party_id
         JOIN purchase_receipts pr ON pr.receipt_id = d.receipt_id
        WHERE ${where.join(' AND ')}
        ORDER BY d.doc_id DESC`,
      args,
    );
  }

  async detail(id: number) {
    const doc = await this.db.one<any>(
      `SELECT d.*, p.name AS "partyName", pr.receipt_no AS "receiptNo"
         FROM landed_cost_documents d
         JOIN parties p ON p.party_id = d.party_id
         JOIN purchase_receipts pr ON pr.receipt_id = d.receipt_id
        WHERE d.doc_id = $1`, [id],
    );
    if (!doc) return null;
    const lines = await this.db.query<any>(
      `SELECT l.*, i.name AS "itemName", i.code AS "itemCode"
         FROM landed_cost_lines l JOIN items i ON i.item_id = l.item_id
        WHERE l.doc_id = $1 ORDER BY l.line_id`, [id],
    );
    return { ...doc, lines };
  }

  async create(dto: any, user: AuthUser, branchId: number, ip: string) {
    await assertClientRequestId(this.db, dto);
    const key = dto?.clientRequestId ? String(dto.clientRequestId).trim() : null;
    if (key) {
      const found = await this.db.one<any>(
        `SELECT doc_id AS "docId", doc_no AS "docNo", journal_id AS "journalId"
           FROM landed_cost_documents WHERE client_request_id=$1`, [key],
      );
      if (found) return { ...found, duplicate: true };
    }
    const amount = round2(dto?.amount ?? 0);
    const taxAmount = round2(dto?.taxAmount ?? 0);
    const partyId = Number(dto?.partyId ?? 0);
    const receiptId = Number(dto?.receiptId ?? 0);
    const paymentMode = Number(dto?.paymentMode ?? 1);
    if (!(amount > 0)) throw new BadRequestException('مبلغ الشحن يجب أن يكون أكبر من صفر');
    if (taxAmount < 0) throw new BadRequestException('ضريبة الشحن لا يمكن أن تكون سالبة');
    if (!partyId) throw new BadRequestException('طرف فاتورة الشحن (الناقل/المورد) إلزامي');
    if (!receiptId) throw new BadRequestException('محضر الاستلام (GRN) إلزامي');
    if (paymentMode !== 1 && paymentMode !== 2) throw new BadRequestException('وضع السداد غير صحيح');
    const cashAccountId = paymentMode === 2 ? Number(dto?.cashAccountId ?? 0) : null;
    if (paymentMode === 2 && !cashAccountId) throw new BadRequestException('حساب الخزينة/البنك إلزامي عند السداد الفوري');

    return this.db.transaction(async (client) => {
      const party = await client.query('SELECT party_id, party_type FROM parties WHERE party_id=$1::int', [partyId]);
      if (!party.rows.length) throw new BadRequestException('طرف فاتورة الشحن غير موجود');
      if (party.rows[0].party_type !== 2 && party.rows[0].party_type !== 3)
        throw new BadRequestException('طرف فاتورة الشحن يجب أن يكون موردًا/ناقلًا');

      const rec = await client.query<any>(
        'SELECT * FROM purchase_receipts WHERE receipt_id=$1::bigint FOR UPDATE', [receiptId],
      );
      const receipt = rec.rows[0];
      if (!receipt) throw new BadRequestException('محضر الاستلام غير موجود');
      if (Number(receipt.branch_id) !== Number(branchId)) throw new BadRequestException('محضر الاستلام يخص فرعًا آخر');
      if (Number(receipt.posting_status) !== 2) throw new BadRequestException('محضر الاستلام غير مرحّل — لا يمكن تحميله تكلفة شحن');

      let cashGlId: number | null = null;
      if (paymentMode === 2) {
        const ca = await client.query<{ gl_account_id: number }>(
          'SELECT gl_account_id FROM cash_accounts WHERE cash_account_id=$1::int', [cashAccountId],
        );
        if (!ca.rows.length || !ca.rows[0].gl_account_id)
          throw new BadRequestException('حساب الخزينة غير موجود أو غير مرتبط بحساب محاسبي');
        cashGlId = Number(ca.rows[0].gl_account_id);
      }

      const lineRows = await client.query<any>(
        `SELECT line_id, item_id, unit_id, accepted_qty, unit_cost
           FROM purchase_receipt_lines WHERE receipt_id=$1::bigint AND accepted_qty > 0
          ORDER BY line_no`, [receiptId],
      );
      if (!lineRows.rows.length) throw new BadRequestException('محضر الاستلام بلا سطور مقبولة');

      // Allocation basis: line value in base units (fallback: base qty).
      const prepared: any[] = [];
      let totalValue = 0;
      let totalQty = 0;
      for (const l of lineRows.rows) {
        const baseQty = round6(await toBaseUnits(client, Number(l.item_id), Number(l.unit_id), Number(l.accepted_qty)));
        const value = round2(baseQty * Number(l.unit_cost));
        prepared.push({ ...l, baseQty, value });
        totalValue = round2(totalValue + value);
        totalQty = round6(totalQty + baseQty);
      }
      if (totalValue <= 0 && totalQty <= 0) throw new BadRequestException('قيمة/كمية محضر الاستلام صفر — لا يمكن التوزيع');

      const date = String(dto.docDate ?? today()).slice(0, 10);
      const seq = await this.db.nextNumber(client, `landed:${branchId}`);
      const docNo = `LC-${branchId}-${date.slice(0, 4)}-${String(seq).padStart(6, '0')}`;
      const inserted = await client.query<{ doc_id: number }>(
        `INSERT INTO landed_cost_documents
           (doc_no, branch_id, party_id, receipt_id, amount, tax_amount, payment_mode, cash_account_id,
            doc_date, status, notes, created_by, client_request_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,1,$10,$11,$12) RETURNING doc_id`,
        [docNo, branchId, partyId, receiptId, amount, taxAmount, paymentMode, cashAccountId, date,
          String(dto?.notes ?? '').trim() || null, user.userId, key],
      );
      const docId = Number(inserted.rows[0].doc_id);

      // Aggregate per item+warehouse (one receipt = one warehouse).
      const warehouseId = Number(receipt.warehouse_id);
      const byItem = new Map<number, any>();
      let allocatedTotal = 0;
      prepared.forEach((l, idx) => {
        const share = totalValue > 0 ? l.value / totalValue : l.baseQty / totalQty;
        // Last line absorbs rounding so Σ allocations = amount exactly.
        const alloc = idx === prepared.length - 1
          ? round2(amount - allocatedTotal)
          : round2(amount * share);
        allocatedTotal = round2(allocatedTotal + alloc);
        const key2 = Number(l.item_id);
        if (!byItem.has(key2)) byItem.set(key2, { itemId: key2, baseQty: 0, alloc: 0, lines: [] });
        const agg = byItem.get(key2);
        agg.baseQty = round6(agg.baseQty + l.baseQty);
        agg.alloc = round2(agg.alloc + alloc);
        agg.lines.push({ receiptLineId: Number(l.line_id), baseQty: l.baseQty, alloc });
      });

      const inventoryMap = await requireMapping(client, 'INVENTORY', 'المخزون');
      const cogsMap = await requireMapping(client, 'COGS', 'تكلفة المبيعات');
      const apMap = paymentMode === 1 ? await requireMapping(client, 'AP', 'ذمم الموردين') : null;
      const vatMap = taxAmount > 0 ? await requireMapping(client, 'VAT_INPUT', 'ضريبة القيمة المضافة (مدخلات)') : null;

      let totalInventory = 0;
      let totalCogs = 0;
      const lineInserts: any[] = [];

      for (const agg of byItem.values()) {
        // Lock the balance row; split by still-on-hand share of received qty.
        const itemRow = await client.query<{ base_unit_id: number }>(
          'SELECT base_unit_id FROM items WHERE item_id = $1::int', [agg.itemId],
        );
        const bal = await client.query<{ on_hand_qty: string; avg_cost: string }>(
          `SELECT on_hand_qty, avg_cost FROM item_warehouse_qty
            WHERE item_id = $1::int AND warehouse_id = $2::int AND unit_id = $3::int FOR UPDATE`,
          [agg.itemId, warehouseId, Number(itemRow.rows[0].base_unit_id)],
        );
        const balRow = bal.rows[0] ?? { on_hand_qty: '0', avg_cost: '0' };
        const onHand = round6(Number(balRow.on_hand_qty ?? 0));
        const stillOnHand = Math.min(onHand, agg.baseQty);
        const invShare = agg.baseQty > 0 ? round2(agg.alloc * (stillOnHand / agg.baseQty)) : 0;
        const cogsShare = round2(agg.alloc - invShare);
        totalInventory = round2(totalInventory + invShare);
        totalCogs = round2(totalCogs + cogsShare);
        const perUnitDelta = onHand > 0 ? round4(invShare / onHand) : 0;

        for (const ln of agg.lines) {
          lineInserts.push({
            receiptLineId: ln.receiptLineId, itemId: agg.itemId,
            allocated: ln.alloc,
            inv: agg.baseQty > 0 ? round2(ln.alloc * (stillOnHand / agg.baseQty)) : 0,
            cogs: 0, baseQty: ln.baseQty,
          });
        }
        // Rebalance line splits so they sum to the item totals (rounding).
        const lineInvSum = lineInserts.filter(x => x.itemId === agg.itemId).reduce((s, x) => s + x.inv, 0);
        const drift = round2(invShare - lineInvSum);
        const mine = lineInserts.filter(x => x.itemId === agg.itemId);
        if (mine.length) mine[mine.length - 1].inv = round2(mine[mine.length - 1].inv + drift);
        for (const li of mine) li.cogs = round2(li.allocated - li.inv);

        if (invShare > 0 && onHand > 0) {
          await client.query(
            `UPDATE item_warehouse_qty
                SET avg_cost = avg_cost + ($2::numeric / NULLIF(on_hand_qty, 0)), last_move_at = now()
              WHERE item_id = $1::int AND warehouse_id = $3::int AND unit_id = $4::int`,
            [agg.itemId, invShare, warehouseId, Number(itemRow.rows[0].base_unit_id)],
          );
          await client.query(
            `UPDATE items SET cost_price = COALESCE((SELECT avg_cost FROM item_warehouse_qty
               WHERE item_id=$1 AND warehouse_id=$2 AND unit_id=$3), cost_price)
              WHERE item_id = $1`,
            [agg.itemId, warehouseId, Number(itemRow.rows[0].base_unit_id)],
          );
        }
        // Trace movement (qty 0 — value adjustment only). DAA-13: move_date is
        // the document date — the same `date` as the journal below.
        const traceInsert = await client.query(
          `INSERT INTO stock_movements
             (branch_id, warehouse_id, item_id, unit_id, move_type, move_date, quantity, unit_cost,
              reference_type, reference_id, reference_no, period_id, notes, created_by)
           VALUES ($1,$2,$3,$4,12,$11::timestamptz,0,$5,6,$6,$7,$8,$9,$10)
           RETURNING xmin::text AS xmin, pg_current_xact_id()::text AS top_id`,
          [branchId, warehouseId, agg.itemId, Number(itemRow.rows[0].base_unit_id), perUnitDelta, docId, docNo,
            receipt.period_id ?? null, `تكلفة واصلة ${docNo}`, user.userId, date],
        );
        // DAA-14b guard (same rule as applyMovement): the trace movement must
        // be written by the top-level transaction, never a subtransaction.
        if (traceInsert.rows[0]?.xmin !== traceInsert.rows[0]?.top_id) {
          throw new BadRequestException('تنفيذ حركة مخزون داخل معاملة فرعية (SAVEPOINT) غير مسموح — يجب أن تتم الحركة في المعاملة الرئيسية لضمان صحة تسوية الجرد الزمنية (DAA-14b)');
        }
        agg.onHand = onHand;
        agg.perUnitDelta = perUnitDelta;
        agg.invShare = invShare;
        agg.cogsShare = cogsShare;
      }

      for (const li of lineInserts) {
        const agg = byItem.get(li.itemId);
        await client.query(
          `INSERT INTO landed_cost_lines
             (doc_id, receipt_line_id, item_id, warehouse_id, base_qty, allocated_amount,
              inventory_portion, cogs_portion, on_hand_at_posting, per_unit_delta, freight_per_unit)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
          [docId, li.receiptLineId, li.itemId, warehouseId, li.baseQty, li.allocated, li.inv, li.cogs,
            agg.onHand ?? 0, agg.perUnitDelta ?? 0, li.baseQty > 0 ? round4(li.allocated / li.baseQty) : 0],
        );
      }

      const lines: { accountId: number; debit: number; credit: number; partyId?: number; description?: string }[] = [];
      if (totalInventory > 0.005) lines.push({ accountId: inventoryMap.accountId, debit: totalInventory, credit: 0, description: `تكلفة واصلة — مخزون ${docNo}` });
      if (totalCogs > 0.005) lines.push({ accountId: cogsMap.accountId, debit: totalCogs, credit: 0, description: `تكلفة واصلة — تكلفة مبيعات ${docNo}` });
      if (taxAmount > 0.005 && vatMap) lines.push({ accountId: vatMap.accountId, debit: taxAmount, credit: 0, description: `ضريبة شحن ${docNo}` });
      if (paymentMode === 1) {
        lines.push({ accountId: apMap!.accountId, debit: 0, credit: round2(amount + taxAmount), partyId, description: `شحن على ${receipt.receipt_no}` });
      } else {
        lines.push({ accountId: cashGlId!, debit: 0, credit: round2(amount + taxAmount), description: `رسوم شحن ${docNo}` });
        await client.query(
          `INSERT INTO cash_transactions (branch_id, cash_account_id, direction, amount, transaction_date, description, party_id, created_by)
           VALUES ($1,$2,2,$3,$4,$5,$6,$7)`,
          [branchId, cashAccountId, round2(amount + taxAmount), date, `شحن ${docNo} على ${receipt.receipt_no}`, partyId, user.userId],
        );
      }

      const journalId = await postJournal(client, {
        branchId, journalDate: date, journalType: 9,
        description: `تكلفة واصلة ${docNo} على ${receipt.receipt_no}`,
        sourceType: 'landed_cost', sourceId: docId, userId: user.userId, lines,
      });
      await client.query('UPDATE landed_cost_documents SET journal_id=$2 WHERE doc_id=$1', [docId, journalId]);

      await logActivity(client, { userId: user.userId, branchId, action: 'landed_cost.posted',
        entity: 'landed_cost_document', entityId: String(docId),
        details: `${docNo} — amount=${amount} tax=${taxAmount} inventory=${totalInventory} cogs=${totalCogs}`, ip });

      return {
        docId, docNo, journalId, amount, taxAmount,
        inventoryPortion: totalInventory, cogsPortion: totalCogs,
        receiptId, partyId, paymentMode,
      };
    });
  }

  async cancel(id: number, dto: any, user: AuthUser, branchId: number, ip: string) {
    await assertClientRequestId(this.db, dto);
    const key = dto?.clientRequestId ? String(dto.clientRequestId).trim() : null;
    const reason = String(dto?.reason ?? dto?.cancelReason ?? '').trim();
    if (!reason) throw new BadRequestException('سبب إلغاء مستند التكلفة الواصلة إلزامي');
    if (key) {
      const found = await this.db.one<any>(
        `SELECT doc_id AS "docId", doc_no AS "docNo", cancel_journal_id AS "cancelJournalId"
           FROM landed_cost_documents WHERE cancel_client_request_id=$1`, [key],
      );
      if (found) return { ...found, duplicate: true };
    }
    return this.db.transaction(async (client) => {
      const docRes = await client.query<any>(
        'SELECT * FROM landed_cost_documents WHERE doc_id=$1::bigint FOR UPDATE', [id],
      );
      const doc = docRes.rows[0];
      if (!doc) throw new BadRequestException('مستند التكلفة الواصلة غير موجود');
      if (Number(doc.branch_id) !== Number(branchId)) throw new BadRequestException('المستند يخص فرعًا آخر');
      if (Number(doc.status) === 4) throw new BadRequestException('المستند ملغى مسبقًا');
      if (!doc.journal_id) throw new BadRequestException('المستند بلا قيد — لا يمكن إلغاؤه');

      // DAA-10 edge case A — cancel AFTER some/all goods were sold. A blind
      // mirror of the original journal would credit INVENTORY for freight
      // whose goods already left through COGS (negative inventory). Recompute
      // the split from CURRENT on-hand: only the freight still embedded in
      // stock reverses against INVENTORY; the rest reverses against COGS.
      const lines = await client.query<any>(
        `SELECT item_id, warehouse_id, base_qty, allocated_amount, per_unit_delta
           FROM landed_cost_lines WHERE doc_id=$1`, [id],
      );
      const byItem = new Map<number, any>();
      for (const l of lines.rows) {
        const k = Number(l.item_id);
        if (!byItem.has(k)) byItem.set(k, { itemId: k, warehouseId: Number(l.warehouse_id), baseQty: 0, alloc: 0, perUnitDelta: 0 });
        const agg = byItem.get(k);
        agg.baseQty = round6(agg.baseQty + Number(l.base_qty));
        agg.alloc = round2(agg.alloc + Number(l.allocated_amount));
        agg.perUnitDelta = Math.max(agg.perUnitDelta, Number(l.per_unit_delta));
      }

      let creditInventory = 0;
      let creditCogs = 0;
      for (const agg of byItem.values()) {
        const bal = await client.query<{ on_hand_qty: string }>(
          `SELECT COALESCE(on_hand_qty,0) AS on_hand_qty FROM item_warehouse_qty
            WHERE item_id=$1::int AND warehouse_id=$2::int
              AND unit_id = (SELECT base_unit_id FROM items WHERE item_id=$1::int) FOR UPDATE`,
          [agg.itemId, agg.warehouseId],
        );
        const onHand = round6(Number(bal.rows[0]?.on_hand_qty ?? 0));
        const stillOnHand = Math.min(onHand, agg.baseQty);
        const invNow = agg.baseQty > 0 ? round2(agg.alloc * (stillOnHand / agg.baseQty)) : 0;
        creditInventory = round2(creditInventory + invNow);
        creditCogs = round2(creditCogs + round2(agg.alloc - invNow));
        if (agg.perUnitDelta > 0) {
          await client.query(
            `UPDATE item_warehouse_qty
                SET avg_cost = GREATEST(avg_cost - $2::numeric, 0), last_move_at = now()
              WHERE item_id = $1::int AND warehouse_id = $3::int AND unit_id = (SELECT base_unit_id FROM items WHERE item_id = $1::int)`,
            [agg.itemId, agg.perUnitDelta, agg.warehouseId],
          );
        }
      }

      const amount = round2(Number(doc.amount));
      const taxAmount = round2(Number(doc.tax_amount));
      const inventoryMap = await requireMapping(client, 'INVENTORY', 'المخزون');
      const cogsMap = await requireMapping(client, 'COGS', 'تكلفة المبيعات');
      const journalLines: { accountId: number; debit: number; credit: number; partyId?: number; description?: string }[] = [];
      if (Number(doc.payment_mode) === 1) {
        const apMap = await requireMapping(client, 'AP', 'ذمم الموردين');
        journalLines.push({ accountId: apMap.accountId, debit: round2(amount + taxAmount), credit: 0, partyId: Number(doc.party_id), description: `عكس شحن ${doc.doc_no}` });
      } else {
        const ca = await client.query<{ gl_account_id: number }>(
          'SELECT gl_account_id FROM cash_accounts WHERE cash_account_id=$1::int', [Number(doc.cash_account_id)],
        );
        if (!ca.rows.length || !ca.rows[0].gl_account_id) throw new BadRequestException('حساب الخزينة الأصلي غير موجود');
        journalLines.push({ accountId: Number(ca.rows[0].gl_account_id), debit: round2(amount + taxAmount), credit: 0, description: `عكس شحن ${doc.doc_no}` });
      }
      if (creditInventory > 0.005) journalLines.push({ accountId: inventoryMap.accountId, debit: 0, credit: creditInventory, description: `عكس تكلفة واصلة — مخزون ${doc.doc_no}` });
      if (creditCogs > 0.005) journalLines.push({ accountId: cogsMap.accountId, debit: 0, credit: creditCogs, description: `عكس تكلفة واصلة — تكلفة مبيعات ${doc.doc_no}` });
      if (taxAmount > 0.005) {
        const vatMap = await requireMapping(client, 'VAT_INPUT', 'ضريبة القيمة المضافة (مدخلات)');
        journalLines.push({ accountId: vatMap.accountId, debit: 0, credit: taxAmount, description: `عكس ضريبة شحن ${doc.doc_no}` });
      }
      const cancelJournalId = await postJournal(client, {
        branchId, journalDate: today(), journalType: 9,
        description: `عكس تكلفة واصلة ${doc.doc_no} — ${reason}`,
        sourceType: 'landed_cost', sourceId: id, userId: user.userId, lines: journalLines,
      });

      if (Number(doc.payment_mode) === 2 && doc.cash_account_id) {
        await client.query(
          `INSERT INTO cash_transactions (branch_id, cash_account_id, direction, amount, transaction_date, description, party_id, created_by)
           VALUES ($1,$2,1,$3,$4,$5,$6,$7)`,
          [branchId, doc.cash_account_id, round2(Number(doc.amount) + Number(doc.tax_amount)), today(),
            `عكس شحن ${doc.doc_no} — ${reason}`, doc.party_id, user.userId],
        );
      }

      await client.query(
        `UPDATE landed_cost_documents
            SET status=4, cancelled_at=now(), cancel_reason=$2, cancel_journal_id=$3,
                cancel_client_request_id=$4, cancelled_by=$5
          WHERE doc_id=$1`,
        [id, reason, cancelJournalId, key, user.userId],
      );

      await logActivity(client, { userId: user.userId, branchId, action: 'landed_cost.cancelled',
        entity: 'landed_cost_document', entityId: String(id),
        details: `${doc.doc_no} — ${reason}`, ip });

      return { docId: id, docNo: doc.doc_no, cancelJournalId, status: 4 };
    });
  }
}

@Controller('purchases/landed-costs')
export class LandedCostController {
  constructor(private readonly svc: LandedCostService) {}
  @RequirePermissions('purchases.view') @Get()
  list(@CurrentBranch() b: number, @Query() q: any) { return this.svc.list(b, q); }
  @RequirePermissions('purchases.view') @Get(':id')
  detail(@Param('id', ParseIntPipe) id: number) { return this.svc.detail(id); }
  @RequirePermissions('purchases.manage') @Post()
  create(@Body() dto: any, @CurrentUser() u: AuthUser, @CurrentBranch() b: number, @Req() req: Request) {
    return this.svc.create(dto, u, b, req.ip ?? req.socket?.remoteAddress ?? 'unknown');
  }
  @RequirePermissions('purchases.manage') @Post(':id/cancel')
  cancel(@Param('id', ParseIntPipe) id: number, @Body() dto: any, @CurrentUser() u: AuthUser,
    @CurrentBranch() b: number, @Req() req: Request) {
    return this.svc.cancel(id, dto, u, b, req.ip ?? req.socket?.remoteAddress ?? 'unknown');
  }
}

@Module({ controllers: [LandedCostController], providers: [LandedCostService] })
export class LandedCostModule {}
