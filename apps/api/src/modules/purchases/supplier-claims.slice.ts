import {
  BadRequestException, Body, Controller, Get, Injectable, Module,
  Param, ParseIntPipe, Post, Query, Req, Res,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { DatabaseService } from '../../common/database/database.service';
import { logActivity } from '../../common/audit';
import { reverseJournal } from '../../common/posting';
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
        const inserted = await client.query<{ claim_id: number }>(
          `INSERT INTO supplier_claims (party_id, receipt_id, invoice_id, branch_id, claim_no, claim_type,
              claim_amount, status, client_request_id, notes, created_at)
           VALUES ($1::int,$2::bigint,NULL,$3::int,$4,$5,$6,1,$7,$8,now()) RETURNING claim_id`,
          [partyId, receiptId, branchId, claimNo, claimType, amount, key, String(dto?.notes ?? '').trim() || null]);
        const id = Number(inserted.rows[0].claim_id);
        const journalId = await postSupplierClaimJournal(client, {
          branchId, supplierId: partyId, claimId: id, amount, description: `مطالبة مورد ${claimNo}`,
        });
        await client.query('UPDATE supplier_claims SET journal_id=$2::bigint WHERE claim_id=$1::bigint', [id, journalId]);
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

  @RequirePermissions('purchases.approve_payment') @Post(':id/cancel')
  cancel(@Param('id', ParseIntPipe) id: number, @Body() dto: any, @CurrentUser() u: AuthUser,
    @CurrentBranch() b: number, @Req() req: Request) {
    const ip = req.ip ?? req.socket?.remoteAddress ?? 'unknown';
    return this.svc.cancel(id, dto, u, b, ip);
  }
}

@Module({ controllers: [SupplierClaimsController], providers: [SupplierClaimsService] })
export class SupplierClaimsModule {}
