import {
  BadRequestException, Body, Controller, Get, Injectable, Module,
  Param, ParseIntPipe, Post, Query, Req, Res,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { DatabaseService } from '../../common/database/database.service';
import { logActivity } from '../../common/audit';
import { assertClientRequestId } from '../../common/settings';
import { postJournal, reverseJournal, requireMapping } from '../../common/posting';
import { applyMovement } from '../../common/stock';
import { AuthUser, CurrentBranch, CurrentUser, RequirePermissions } from '../../common/security';
import { postSupplierClaimJournal } from './supplier-claims.helper';

const round2 = (n: number) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

@Injectable()
export class SupplierClaimsService {
  constructor(private readonly db: DatabaseService) {}

  async list(q: any) {
    const w = ['1=1']; const p: any[] = [];
    const add = (s: string, v: any) => { p.push(v); w.push(s.replace('?', `$${p.length}`)); };
    if (q?.partyId) add('party_id = ?', Number(q.partyId));
    if (q?.receiptId) add('receipt_id = ?', Number(q.receiptId));
    if (q?.status) add('status = ?', Number(q.status));
    return this.db.query<any>(
      `SELECT c.*, p.name AS "partyName", r.receipt_no AS "receiptNo"
         FROM supplier_claims c LEFT JOIN parties p ON p.party_id=c.party_id
         LEFT JOIN purchase_receipts r ON r.receipt_id=c.receipt_id
        WHERE ${w.join(' AND ')} ORDER BY c.created_at DESC LIMIT 200`, p);
  }

  async detail(id: number) {
    const row = await this.db.one<any>(
      `SELECT c.*, p.name AS "partyName", r.receipt_no AS "receiptNo"
         FROM supplier_claims c LEFT JOIN parties p ON p.party_id=c.party_id
         LEFT JOIN purchase_receipts r ON r.receipt_id=c.receipt_id
        WHERE c.claim_id=$1::bigint`, [id]);
    if (!row) throw new BadRequestException('المطالبة غير موجودة');
    const links = await this.db.query<any>(
      'SELECT rejection_id, line_id, reason, decision FROM purchase_rejections WHERE claim_id=$1::bigint', [id]);
    return { ...row, rejections: links };
  }

  /** P3-02..P3-04 — create claim + journal + audit + idempotency. */
  async create(dto: any, user: AuthUser, branchId: number, ip: string) {
    await assertClientRequestId(this.db, dto);
    const key = dto?.clientRequestId ? String(dto.clientRequestId).trim() : null;
    if (key) {
      const found = await this.db.one<any>(
        `SELECT claim_id AS "claimId", claim_no AS "claimNo" FROM supplier_claims WHERE client_request_id=$1`, [key]);
      if (found) return { ...found, duplicate: true };
    }
    const partyId = Number(dto?.partyId ?? 0);
    const amount = round2(dto?.claimAmount ?? 0);
    const claimType = Number(dto?.claimType ?? 1);
    const receiptId = dto?.receiptId ? Number(dto.receiptId) : null;
    const rejectionId = dto?.rejectionId ? Number(dto.rejectionId) : null;
    if (!partyId || !(amount > 0)) throw new BadRequestException('الطرف ومبلغ المطالبة إلزاميان');
    if (![1,2,3,4,5,6].includes(claimType)) throw new BadRequestException('نوع المطالبة غير صحيح (1..6)');

    return this.db.transaction(async (client) => {
      try {
        const party = await client.query('SELECT party_id FROM parties WHERE party_id=$1::int', [partyId]);
        if (!party.rows.length) throw new BadRequestException('الطرف غير موجود');
        if (receiptId) {
          const r = await client.query('SELECT party_id FROM purchase_receipts WHERE receipt_id=$1::bigint', [receiptId]);
          if (!r.rows.length) throw new BadRequestException('محضر الاستلام غير موجود');
          if (Number(r.rows[0].party_id) !== partyId) throw new BadRequestException('المورد لا يطابق محضر الاستلام');
        }
        if (rejectionId) {
          const rj = await client.query(
            `SELECT r.rejection_id, pr.party_id FROM purchase_rejections r
              JOIN purchase_receipt_lines l ON l.line_id=r.line_id
              JOIN purchase_receipts pr ON pr.receipt_id=l.receipt_id
             WHERE r.rejection_id=$1::bigint`, [rejectionId]);
          if (!rj.rows.length) throw new BadRequestException('سجل الرفض غير موجود');
          if (Number(rj.rows[0].party_id) !== partyId) throw new BadRequestException('المورد لا يطابق سجل الرفض');
        }
        const seq = await this.db.nextNumber(client, `claim:${branchId}`);
        const claimNo = `CLM-${branchId}-${new Date().getFullYear()}-${String(seq).padStart(6, '0')}`;
        const claimedQty = Number(dto?.claimedQty ?? 0) > 0 ? Number(dto.claimedQty) : null;
        const inserted = await client.query<{ claim_id: number }>(
          `INSERT INTO supplier_claims (party_id, receipt_id, invoice_id, branch_id, claim_no, claim_type,
              claim_amount, claimed_qty, status, client_request_id, notes, created_at)
           VALUES ($1::int,$2::bigint,NULL,$3::int,$4,$5,$6,$7,1,$8,$9,now()) RETURNING claim_id`,
          [partyId, receiptId, branchId, claimNo, claimType, amount, claimedQty, key,
            String(dto?.notes ?? '').trim() || null]);
        const id = Number(inserted.rows[0].claim_id);
        // Goods claims (تالف / نقص كمية / مرتجع) take stock out of the warehouse.
        // The stock movement and the INVENTORY credit must be the same value, or
        // 1104 drifts from the stock value; a claim with no goods behind it
        // (فرق سعر / خصم / أخرى, or no receipt link) never touches inventory.
        const goodsClaim = [1, 2, 4].includes(claimType);
        let inventoryCredit = 0;
        if (goodsClaim && receiptId) {
          const line = await client.query<any>(
            `SELECT l.item_id, l.unit_id, l.unit_cost, i.base_unit_id
               FROM purchase_receipt_lines l JOIN items i ON i.item_id = l.item_id
              WHERE l.receipt_id = $1::bigint ORDER BY l.line_id LIMIT 1`,
            [receiptId],
          );
          const defaultWh = await client.query<{ warehouse_id: number }>(
            'SELECT warehouse_id FROM warehouses WHERE branch_id=$1::int AND is_active=true ORDER BY is_default DESC LIMIT 1',
            [branchId],
          );
          if (line.rows.length && defaultWh.rows.length) {
            const li = line.rows[0];
            const quantity = claimedQty ?? 1;
            const unitCost = Number(li.unit_cost);
            inventoryCredit = round2(Math.min(round2(quantity * unitCost), amount));
            await applyMovement(client, {
              branchId, warehouseId: Number(defaultWh.rows[0].warehouse_id),
              itemId: Number(li.item_id), unitId: Number(li.unit_id), baseUnitId: Number(li.base_unit_id),
              moveType: 'purchaseReturn', quantity, unitCost,
              referenceType: 6, referenceId: id, referenceNo: claimNo,
              notes: `مطالبة مورد ${claimNo}`, userId: user.userId,
            });
          }
        }
        const journalId = await postSupplierClaimJournal(client, {
          branchId, supplierId: partyId, claimId: id, amount,
          description: `مطالبة مورد ${claimNo}`, inventoryCredit,
        });
        await client.query('UPDATE supplier_claims SET journal_id=$2::bigint WHERE claim_id=$1::bigint', [id, journalId]);
        // The create journal debits the claim-receivable account, not AP, so the
        // supplier subledger must not move here. It moves at the settlement that
        // actually debits AP 2101 (mode «من الذمم»), and stays still for the cash
        // and replacement modes, which never touch the payable.
        if (rejectionId) {
          await client.query('UPDATE purchase_rejections SET claim_id=$2::bigint WHERE rejection_id=$1::bigint', [rejectionId, id]);
        }
        await logActivity(client, { userId: user.userId, branchId, action: 'supplier.claim.create',
          entity: 'supplier_claim', entityId: String(id), details: `${claimNo} — ${amount}`, ip });
        return { claimId: id, claimNo, journalId, amount };
      } catch (err: any) {
        if (key && err?.code === '23505' && String(err?.constraint ?? '') === 'ux_sc_claim_client_request') {
          const found = await client.query<any>(
            'SELECT claim_id AS "claimId", claim_no AS "claimNo" FROM supplier_claims WHERE client_request_id=$1', [key]);
          if (found.rows[0]) return { ...found.rows[0], duplicate: true };
        }
        throw err;
      }
    });
  }

  /** P4-02..P4-05 — settle claim (replacement / cn / cash) + AP→advance. */
  async settle(id: number, dto: any, user: AuthUser, branchId: number, ip: string) {
    const modeMap: Record<string, number> = { replacement: 1, cn: 2, cash: 3 };
    const mode = modeMap[String(dto?.mode ?? '')];
    if (!mode) throw new BadRequestException('وضع التسوية غير صحيح (replacement | cn | cash)');
    const ref = dto?.ref ? String(dto.ref).trim() : null;
    const cashAccountId = dto?.cashAccountId ? Number(dto.cashAccountId) : null;
    if (mode === 3 && !cashAccountId) throw new BadRequestException('حساب النقدية/البنك إلزامي في تسوية نقدًا');

    return this.db.transaction(async (client) => {
      const row = await client.query<any>('SELECT * FROM supplier_claims WHERE claim_id=$1::bigint FOR UPDATE', [id]);
      const claim = row.rows[0];
      if (!claim) throw new BadRequestException('المطالبة غير موجودة');
      if (Number(claim.branch_id) !== Number(branchId)) throw new BadRequestException('المطالبة تخص فرعًا آخر');
      if (Number(claim.status) !== 1) throw new BadRequestException('لا يمكن تسوية مطالبة مغلقة أو مُسوّاة');
      const amount = round2(Number(claim.claim_amount));
      const source = mode === 1 ? 'supplier_claim_replacement' : 'supplier_claim_settlement';
      let journalId: number | null = null;
      let settlementRef = ref;

      if (mode === 1) {
        // replacement — goods back in, claim cleared: Dr INVENTORY / Cr Claim Receivable + stock IN
        const inv = await requireMapping(client, 'INVENTORY', 'المخزون');
        const claimAcc = await requireMapping(client, 'SUPPLIER_CLAIM_RECEIVABLE', 'ذمم مطالبات الموردين');
        journalId = await postJournal(client, {
          branchId, journalType: 2, description: `استبدال مطالبة ${claim.claim_no}`, sourceType: 'supplier_claim_replacement',
          sourceId: id, userId: user.userId,
          lines: [
            { accountId: inv.accountId, debit: amount, credit: 0 },
            { accountId: claimAcc.accountId, debit: 0, credit: amount },
          ],
        });
        // stock movement IN at the claim's source receipt item (if receipt linked)
        const defaultWh = await client.query<{ warehouse_id: number }>(
          'SELECT warehouse_id FROM warehouses WHERE branch_id=$1::int AND is_active=true ORDER BY is_default DESC LIMIT 1', [branchId]);
        if (claim.receipt_id && defaultWh.rows.length) {
          const line = await client.query<any>(
            `SELECT l.item_id, l.unit_id, l.unit_cost, i.base_unit_id
               FROM purchase_receipt_lines l JOIN items i ON i.item_id=l.item_id
              WHERE l.receipt_id=$1::bigint ORDER BY l.line_id LIMIT 1`, [claim.receipt_id]);
          if (line.rows.length) {
            const li = line.rows[0];
            await applyMovement(client, { branchId, warehouseId: Number(defaultWh.rows[0].warehouse_id),
              itemId: Number(li.item_id), unitId: Number(li.unit_id), baseUnitId: Number(li.base_unit_id),
              moveType: 'purchaseReturn', quantity: 1, unitCost: Number(li.unit_cost),
              referenceType: 6, referenceId: id, referenceNo: claim.claim_no,
              notes: `استبدال مطالبة ${claim.claim_no}`, userId: user.userId });
          }
        }
        settlementRef = ref ?? `replacement:${id}`;
      } else if (mode === 2) {
        // cn — settle claim against AP: Dr AP / Cr Claim Receivable
        const ap = await requireMapping(client, 'AP', 'ذمم الموردين');
        const claimAcc = await requireMapping(client, 'SUPPLIER_CLAIM_RECEIVABLE', 'ذمم مطالبات الموردين');
        journalId = await postJournal(client, {
          branchId, journalDate: new Date().toISOString().slice(0, 10), journalType: 2,
          description: `سداد مطالبة ${claim.claim_no} من الذمم`, sourceType: 'supplier_claim',
          sourceId: id, userId: user.userId,
          lines: [
            { accountId: ap.accountId, debit: amount, credit: 0, partyId: Number(claim.party_id) },
            { accountId: claimAcc.accountId, debit: 0, credit: amount },
          ],
        });
        // P4-04 — AP→advance if supplier AP is now negative
        const apBalance = await client.query<{ net: string }>(
          `SELECT COALESCE(SUM(CASE WHEN a.account_type=2 THEN l.credit-l.debit ELSE 0 END),0) AS net
             FROM gl_entries l JOIN gl_accounts a ON a.account_id=l.account_id
             JOIN gl_journals j ON j.journal_id=l.journal_id
            WHERE a.code='2101' AND j.status=2 AND l.party_id=$1::int`, [Number(claim.party_id)]);
        const net = Number(apBalance.rows[0]?.net ?? 0);
        if (net < -0.005) {
          const advances = await requireMapping(client, 'SUPPLIER_ADVANCES', 'دفعات مقدمة للموردين');
          await postJournal(client, {
            branchId, journalDate: new Date().toISOString().slice(0, 10), journalType: 2,
            description: `تحويل رصيد دائن إلى سلفة مورد — ${claim.claim_no}`,
            sourceType: 'supplier_advance_from_ap', sourceId: id, userId: user.userId,
            lines: [
              { accountId: ap.accountId, debit: round2(-net), credit: 0, partyId: Number(claim.party_id) },
              { accountId: advances.accountId, debit: 0, credit: round2(-net), partyId: Number(claim.party_id) },
            ],
          });
        }
        settlementRef = ref ?? `cn:${id}`;
        // The subledger follows AP: this settlement debits the payable for the
        // party, so the supplier ledger takes the matching debit (direction 1,
        // type «return»), dated the day the payable actually moved.
        await client.query(
          `INSERT INTO ledger_entries
             (branch_id, party_id, entry_date, direction, entry_type, amount, reference_no, notes, created_by)
           VALUES ($1::int,$2::int,CURRENT_DATE,1,3,$3,$4,$5,$6::int)`,
          [branchId, Number(claim.party_id), amount, claim.claim_no,
            `سداد مطالبة من الذمم — ${claim.claim_no}`, user.userId],
        );
      } else {
        // cash — Dr Cash / Cr Claim Receivable
        const cash = await client.query<{ gl_account_id: number }>(
          'SELECT gl_account_id FROM cash_accounts WHERE cash_account_id=$1::int', [cashAccountId]);
        if (!cash.rows.length) throw new BadRequestException('حساب النقدية غير موجود');
        const claimAcc = await requireMapping(client, 'SUPPLIER_CLAIM_RECEIVABLE', 'ذمم مطالبات الموردين');
        journalId = await postJournal(client, {
          branchId, journalDate: new Date().toISOString().slice(0, 10), journalType: 2,
          description: `سداد مطالبة ${claim.claim_no} نقدًا`, sourceType: 'supplier_claim',
          sourceId: id, userId: user.userId,
          lines: [
            { accountId: Number(cash.rows[0].gl_account_id), debit: amount, credit: 0 },
            { accountId: claimAcc.accountId, debit: 0, credit: amount },
          ],
        });
        settlementRef = ref ?? `cash:${cashAccountId}`;
      }
      await client.query(
        `UPDATE supplier_claims SET status=5, settlement_mode=$2::int, settled_at=now(),
            settlement_journal_id=$3::bigint, settlement_ref=$4
          WHERE claim_id=$1::bigint`, [id, mode, journalId, settlementRef]);
      await logActivity(client, { userId: user.userId, branchId, action: 'supplier.claim.settle',
        entity: 'supplier_claim', entityId: String(id),
        details: `mode=${dto.mode} ref=${settlementRef}`, ip });
      return { claimId: id, status: 5, mode: dto.mode, journalId, settlementRef };
    });
  }

  /** P3-04 — cancel claim + mirror journal. */
  async cancel(id: number, dto: any, user: AuthUser, branchId: number, ip: string) {
    const reason = String(dto?.cancelReason ?? '').trim();
    if (!reason) throw new BadRequestException('سبب إلغاء المطالبة إلزامي');
    return this.db.transaction(async (client) => {
      const row = await client.query<any>('SELECT * FROM supplier_claims WHERE claim_id=$1::bigint FOR UPDATE', [id]);
      const c = row.rows[0];
      if (!c) throw new BadRequestException('المطالبة غير موجودة');
      if (Number(c.branch_id) !== Number(branchId)) throw new BadRequestException('المطالبة تخص فرعًا آخر');
      if (Number(c.status) === 4) throw new BadRequestException('المطالبة ملغاة بالفعل');
      const reverseJournalId = c.journal_id
        ? await reverseJournal(client, Number(c.journal_id), { userId: user.userId, description: `عكس مطالبة ${c.claim_no} — ${reason}` })
        : null;
      await client.query(
        `UPDATE supplier_claims SET status=4, cancelled_at=now(), cancel_reason=$2, cancel_journal_id=$3::bigint
          WHERE claim_id=$1::bigint`, [id, reason, reverseJournalId]);
      // Mirror only a subledger row that exists: a claim that never moved AP
      // (open, cash or replacement settlement) has nothing to mirror, and a
      // spurious credit would break the reconciliation the other way.
      await client.query(
        `INSERT INTO ledger_entries
           (branch_id, party_id, entry_date, direction, entry_type, amount, reference_no, notes, created_by)
         SELECT $1::int,$2::int,CURRENT_DATE,2,3,$3::numeric,$4::varchar,$5::text,$6::int
          WHERE EXISTS (SELECT 1 FROM ledger_entries l
                         WHERE l.reference_no=$4::varchar AND l.direction=1 AND l.entry_type=3)
            AND NOT EXISTS (SELECT 1 FROM ledger_entries m
                             WHERE m.reference_no=$4::varchar AND m.direction=2 AND m.entry_type=3)`,
        [branchId, Number(c.party_id), Number(c.claim_amount), c.claim_no, `إلغاء: ${reason}`, user.userId],
      );
      await logActivity(client, { userId: user.userId, branchId, action: 'supplier.claim.cancel',
        entity: 'supplier_claim', entityId: String(id), details: `${c.claim_no} — ${reason}`, ip });
      return { claimId: id, status: 4, reverseJournalId };
    });
  }
}

@Controller('purchases/claims')
export class SupplierClaimsController {
  constructor(private readonly svc: SupplierClaimsService) {}

  @RequirePermissions('purchases.manage') @Get()
  list(@Query() q: any) { return this.svc.list(q); }

  @RequirePermissions('purchases.manage') @Get(':id')
  detail(@Param('id', ParseIntPipe) id: number) { return this.svc.detail(id); }

  @RequirePermissions('purchases.approve_payment') @Post()
  async create(@Body() dto: any, @CurrentUser() u: AuthUser, @CurrentBranch() b: number,
    @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const ip = req.ip ?? req.socket?.remoteAddress ?? 'unknown';
    const result = await this.svc.create(dto, u, b, ip);
    if (result?.duplicate) res.status(200);
    return result;
  }

  @RequirePermissions('purchases.approve_payment') @Post(':id/settle')
  settle(@Param('id', ParseIntPipe) id: number, @Body() dto: any, @CurrentUser() u: AuthUser,
    @CurrentBranch() b: number, @Req() req: Request) {
    const ip = req.ip ?? req.socket?.remoteAddress ?? 'unknown';
    return this.svc.settle(id, dto, u, b, ip);
  }

  @RequirePermissions('purchases.approve_payment') @Post(':id/cancel')
  cancel(@Param('id', ParseIntPipe) id: number, @Body() dto: any, @CurrentUser() u: AuthUser,
    @CurrentBranch() b: number, @Req() req: Request) {
    const ip = req.ip ?? req.socket?.remoteAddress ?? 'unknown';
    return this.svc.cancel(id, dto, u, b, ip);
  }
}

@Module({ controllers: [SupplierClaimsController], providers: [SupplierClaimsService] })
export class SupplierClaimsModule {}
