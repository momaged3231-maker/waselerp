import {
  Body, Controller, Get, Injectable, Module, Param, ParseIntPipe, Post, Query, BadRequestException,
  Req, UsePipes, ValidationPipe,
} from '@nestjs/common';
import { DatabaseService } from '../../common/database/database.service';
import { applyMovement, getWarehouseCost, toBaseUnits, MoveType } from '../../common/stock';
import { postJournal, requireMapping } from '../../common/posting';
import { logActivity } from '../../common/audit';
import { getSetting } from '../../common/settings';
import { asIsoDate } from '../../common/dates';
import { Request } from 'express';
import { AuthUser, CurrentBranch, CurrentUser, RequirePermissions } from '../../common/security';
import { LiveEventsService } from '../events/live-events.service';
const round2 = (v: number) => Math.round((Number(v) + Number.EPSILON) * 100) / 100;
import { EventsModule } from '../events/events.slice';
import { StockCountController, StockCountService } from './stock-count.slice';
import { StockVoucherController, StockVoucherService } from './stock-voucher.slice';
import { StockTransferController, StockTransferService } from './stock-transfer.slice';
import { BranchTransferController, BranchTransferService } from './branch-transfer.slice';

export interface StockOperationInput {
  operationType: number;   // 1 transfer, 2 count, 3 adjustment
  fromWarehouseId?: number;
  toWarehouseId?: number;
  operationDate?: string;
  notes?: string;
  lines: {
    itemId: number;
    unitId: number;
    expectedQty?: number;
    actualQty?: number;
    unitCost?: number;
    serialNo?: string;
    expiryDate?: string;
    notes?: string;
  }[];
}

@Injectable()
export class InventoryService {
  constructor(private readonly db: DatabaseService, private readonly live: LiveEventsService) {}

  /** Current balance per item / warehouse. */
  async balances(params: { warehouseId?: number; search?: string; lowStockOnly?: boolean }) {
    const search = params.search?.trim() ?? '';
    const like = `%${search}%`;
    return this.db.query(
      `SELECT i.item_id AS "itemId", i.code, i.name, u.name AS "unitName",
              w.warehouse_id AS "warehouseId", w.name AS "warehouseName", b.name AS "branchName",
              COALESCE(q.on_hand_qty,0) AS "onHandQty", COALESCE(q.avg_cost,0) AS "avgCost",
              COALESCE(q.reserved_qty,0) AS "reservedQty",
              (COALESCE(q.on_hand_qty,0) - COALESCE(q.reserved_qty,0)) AS "availableQty",
              i.reorder_point AS "reorderPoint", i.sell_price AS "sellPrice",
              COALESCE(q.on_hand_qty,0) * COALESCE(q.avg_cost,0) AS "stockValue",
              (COALESCE(q.on_hand_qty,0) <= i.reorder_point) AS "lowStock"
         FROM items i
         CROSS JOIN warehouses w
         JOIN branches b ON b.branch_id = w.branch_id
         LEFT JOIN item_warehouse_qty q ON q.item_id = i.item_id AND q.warehouse_id = w.warehouse_id
                                        AND q.unit_id = i.base_unit_id
         LEFT JOIN units u ON u.unit_id = i.base_unit_id
        WHERE i.is_active = true
          AND ($1::int IS NULL OR w.warehouse_id = $1)
          AND ($2::text = '' OR i.name ILIKE $3 OR i.code ILIKE $3)
          AND ($4::boolean = false OR COALESCE(q.on_hand_qty,0) <= i.reorder_point)
        ORDER BY i.name, w.name`,
      [params.warehouseId ?? null, search, like, params.lowStockOnly ?? false],
    );
  }

  /** Items whose stock is at or below reorder point. */
  async reorderAlerts(branchId: number) {
    return this.db.query(
      `SELECT i.item_id AS "itemId", i.code, i.name, i.reorder_point AS "reorderPoint",
              COALESCE(SUM(q.on_hand_qty), 0) AS "onHand", u.name AS "unitName",
              w.name AS "warehouseName"
         FROM items i
         LEFT JOIN units u ON u.unit_id = i.base_unit_id
         LEFT JOIN item_warehouse_qty q ON q.item_id = i.item_id AND q.unit_id = i.base_unit_id
         LEFT JOIN warehouses w ON w.warehouse_id = q.warehouse_id
        WHERE i.is_active = true AND i.reorder_point > 0
          AND ($1::int = 0 OR w.branch_id = $1 OR w.warehouse_id IS NULL)
        GROUP BY i.item_id, i.code, i.name, i.reorder_point, u.name, w.name
       HAVING COALESCE(SUM(q.on_hand_qty), 0) <= i.reorder_point
        ORDER BY i.name`,
      [branchId],
    );
  }

  /** Stock lines expiring within the next N days (expiry/serial meta lives on stock_movements). */
  /** UI-3 — read the NRV write-downs for the current branch. */
  async nrvStatus(branchId: number) {
    return this.db.query<any>(
      `SELECT q.item_id AS "itemId", i.name AS "itemName", q.warehouse_id AS "warehouseId",
              w.name AS "warehouseName", q.on_hand_qty AS "qty", q.avg_cost AS "avgCost",
              q.nrv_write_down AS "nrvWriteDown", q.nrv_last_tested_at AS "lastTested"
         FROM item_warehouse_qty q
         JOIN items i ON i.item_id=q.item_id
         JOIN warehouses w ON w.warehouse_id=q.warehouse_id
        WHERE ($1::int = 0 OR w.branch_id = $1::int) AND q.nrv_write_down > 0
        ORDER BY q.nrv_write_down DESC LIMIT 300`, [branchId]);
  }

  /** TD-16 — NRV (net realisable value) write-down for tracked items nearing expiry. */
  async nrvTest(user: AuthUser, branchId: number, ip: string) {
    const windowDays = Number((await this.db.one<{ setting_value: string | null }>("SELECT setting_value FROM app_settings WHERE setting_key='nrv_test_window_days'"))?.setting_value ?? 90) || 90;
    const pct = Number((await this.db.one<{ setting_value: string | null }>("SELECT setting_value FROM app_settings WHERE setting_key='nrv_write_down_pct'"))?.setting_value ?? 50) || 50;
    const nrvPct = pct / 100;
    return this.db.transaction(async (client) => {
      const damage = await requireMapping(client, 'DAMAGE_EXPENSE', 'تالف وهادر');
      const inventory = await requireMapping(client, 'INVENTORY', 'المخزون');
      const candidates = await client.query<any>(
        `SELECT iwq.item_id, iwq.warehouse_id, iwq.unit_id, iwq.avg_cost, iwq.on_hand_qty, iwq.nrv_write_down,
                MIN(sm.expiry_date) AS nearest_expiry
           FROM item_warehouse_qty iwq
           JOIN items i ON i.item_id = iwq.item_id
           JOIN stock_movements sm ON sm.item_id = iwq.item_id
             AND sm.warehouse_id = iwq.warehouse_id
             AND sm.expiry_date IS NOT NULL
             AND sm.move_type IN (1, 3, 5, 7, 9, 10)
          WHERE i.track_expiry = true
            AND iwq.on_hand_qty > 0
            AND sm.expiry_date <= CURRENT_DATE + ($1::int || ' days')::interval
          GROUP BY iwq.item_id, iwq.warehouse_id, iwq.unit_id, iwq.avg_cost, iwq.on_hand_qty, iwq.nrv_write_down`,
        [windowDays],
      );

      let tested = 0;
      let writtenDown = 0;
      let reversed = 0;
      for (const c of candidates.rows) {
        const qty = Number(c.on_hand_qty);
        const avgCost = Number(c.avg_cost);
        const totalCost = avgCost * qty;
        // nrvPct is the WRITE-DOWN percentage (IAS 2 §28 — write down to NRV).
        const needed = totalCost * nrvPct;
        const already = Number(c.nrv_write_down ?? 0);
        const delta = needed - already;
        if (Math.abs(delta) > 0.01) {
          const amount = Math.abs(delta);
          if (delta > 0) {
            await postJournal(client, {
              branchId: Number(branchId), journalType: 7, journalDate: new Date().toISOString().slice(0, 10),
              description: `NRV write-down صنف ${c.item_id}`,
              sourceType: 'nrv_write_down', sourceId: Number(c.item_id),
              lines: [
                { accountId: damage.accountId, debit: amount, description: 'تخفيض NRV' },
                { accountId: inventory.accountId, credit: amount, description: 'تخفيض قيمة المخزون' },
              ],
              userId: user.userId, autoBalance: true,
            });
            writtenDown = round2(writtenDown + amount);
          } else {
            await postJournal(client, {
              branchId: Number(branchId), journalType: 7, journalDate: new Date().toISOString().slice(0, 10),
              description: `NRV reversal صنف ${c.item_id}`,
              sourceType: 'nrv_write_down_reversal', sourceId: Number(c.item_id),
              lines: [
                { accountId: inventory.accountId, debit: amount, description: 'استرداد قيمة المخزون' },
                { accountId: damage.accountId, credit: amount, description: 'عكس تخفيض NRV' },
              ],
              userId: user.userId, autoBalance: true,
            });
            reversed = round2(reversed + amount);
          }
        }
        await client.query(
          `UPDATE item_warehouse_qty
              SET nrv_write_down = $1::numeric, nrv_last_tested_at = now()
            WHERE item_id = $2::int AND warehouse_id = $3::int AND unit_id = $4::int`,
          [needed.toFixed(2), c.item_id, c.warehouse_id, c.unit_id],
        );
        tested++;
      }

      await logActivity(client, { userId: user.userId, branchId, action: 'inventory.nrv_test',
        entity: 'nrv', entityId: null,
        details: `فحص ${tested} صنف — write-down ${writtenDown}، عكس ${reversed}`, ip });
      return { tested, writtenDown, reversed };
    });
  }

  /** TD-17 — expiry buckets for tracked items. Heuristic: any IN movement
   *  with a future expiry counts as a valid batch (no batch tracking yet). */
  async expiryAlerts(branchId: number, days: number) {
    const horizon = days && days > 0 ? days : 90;
    const rows = await this.db.query<any>(
      `SELECT m.stock_movement_id AS "movementId", m.item_id AS "itemId", i.name AS "itemName",
              m.warehouse_id AS "warehouseId", m.quantity AS "batchQty",
              m.expiry_date AS "expiryDate",
              (m.expiry_date - CURRENT_DATE)::int AS "daysToExpiry"
         FROM stock_movements m
         JOIN items i ON i.item_id = m.item_id
        WHERE i.track_expiry = true
          AND m.move_type IN (1, 3, 5, 7, 9, 10)
          AND m.expiry_date IS NOT NULL
          AND m.expiry_date >= CURRENT_DATE
          AND m.expiry_date <= CURRENT_DATE + ($2::int || ' days')::interval
          AND ($1::int = 0 OR m.branch_id = $1)
        ORDER BY m.expiry_date ASC, i.name`,
      [branchId, horizon],
    );
    const within = (n) => ({ count: rows.filter((r) => Number(r.daysToExpiry) <= n).length,
      items: rows.filter((r) => Number(r.daysToExpiry) <= n) });
    return {
      generated_at: new Date().toISOString(),
      buckets: {
        within_90_days: within(90),
        within_30_days: within(30),
        within_7_days: within(7),
      },
    };
  }

  /** Search the serial-number ledger for a part (purchases, transfers, sales, returns). */
  async searchSerial(params: { query: string; branchId: number }) {
    const query = params.query.trim();
    if (query.length < 2) throw new BadRequestException('اكتب رقمين على الأقل للبحث');
    const like = `%${query}%`;
    return this.db.query(
      `SELECT m.stock_movement_id AS "movementId", m.serial_no AS "serialNo",
              i.item_id AS "itemId", i.code AS "itemCode", i.name AS "itemName",
              m.move_date AS "moveDate", m.move_type AS "moveType", m.quantity,
              m.reference_type AS "referenceType", m.reference_no AS "referenceNo",
              w.name AS "warehouseName", b.name AS "branchName"
         FROM stock_movements m
         JOIN items i ON i.item_id = m.item_id
         LEFT JOIN warehouses w ON w.warehouse_id = m.warehouse_id
         LEFT JOIN branches b ON b.branch_id = m.branch_id
        WHERE m.serial_no ILIKE $1::text
          AND ($2::int = 0 OR m.branch_id = $2::int)
        ORDER BY m.move_date DESC, m.stock_movement_id DESC
        LIMIT 200`,
      [like, params.branchId],
    );
  }

  async movements(params: { itemId?: number; warehouseId?: number; branchId?: number; from?: string; to?: string; limit: number }) {
    return this.db.query(
      `SELECT m.stock_movement_id AS "movementId", m.move_date AS "moveDate", m.move_type AS "moveType",
              i.code AS "itemCode", i.name AS "itemName", u.name AS "unitName", m.quantity,
              m.unit_cost AS "unitCost", m.reference_no AS "referenceNo", m.notes,
              w.name AS "warehouseName", b.name AS "branchName"
         FROM stock_movements m
         JOIN items i ON i.item_id = m.item_id
         LEFT JOIN units u ON u.unit_id = m.unit_id
         LEFT JOIN warehouses w ON w.warehouse_id = m.warehouse_id
         LEFT JOIN branches b ON b.branch_id = m.branch_id
        WHERE ($1::int IS NULL OR m.item_id = $1)
          AND ($2::int IS NULL OR m.warehouse_id = $2)
          AND ($3::int IS NULL OR m.branch_id = $3)
          AND ($4::date IS NULL OR m.move_date::date >= $4::date)
          AND ($5::date IS NULL OR m.move_date::date <= $5::date)
        ORDER BY m.move_date DESC, m.stock_movement_id DESC
        LIMIT $6`,
      [params.itemId ?? null, params.warehouseId ?? null, params.branchId ?? null, params.from ?? null,
        params.to ?? null, params.limit],
    );
  }

  /** Transfer between warehouses, stock count, or manual adjustment. */
  async createOperation(dto: StockOperationInput, user: AuthUser, branchId: number, ip: string) {
    if (!dto.lines?.length) throw new BadRequestException('لا توجد أصناف في العملية');
    if (dto.operationType === 1 && (!dto.fromWarehouseId || !dto.toWarehouseId)) {
      throw new BadRequestException('حدد المخزن المرسل والمستقبل');
    }

    return this.db.transaction(async (client) => {
      const serial = await this.db.nextNumber(client, `stockop:${branchId}`);
      const operationNo = `SO-${new Date().getFullYear()}-${String(serial).padStart(6, '0')}`;

      const operation = await client.query<{ stock_operation_id: number }>(
        `INSERT INTO stock_operations
           (operation_no, operation_type, branch_id, from_warehouse_id, to_warehouse_id, operation_date, status, notes, created_by)
         VALUES ($1,$2,$3,$4,$5, COALESCE($6, now()), 2, $7, $8) RETURNING stock_operation_id`,
        [operationNo, dto.operationType, branchId, dto.fromWarehouseId ?? null, dto.toWarehouseId ?? null,
          dto.operationDate ?? null, dto.notes ?? null, user.userId],
      );
      const operationId = Number(operation.rows[0].stock_operation_id);
      const operationDateIso = asIsoDate(dto.operationDate) ?? new Date().toISOString().slice(0, 10); // DAA-13

      for (const line of dto.lines) {
        const baseExpected = await toBaseUnits(client, line.itemId, line.unitId, Number(line.expectedQty ?? 0));
        const baseActual = await toBaseUnits(client, line.itemId, line.unitId, Number(line.actualQty ?? 0));
        const diff = baseActual - baseExpected;

        await client.query(
          `INSERT INTO stock_operation_lines
             (stock_operation_id, item_id, unit_id, expected_qty, actual_qty, diff_qty, unit_cost, serial_no, expiry_date, notes)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
          [operationId, line.itemId, line.unitId, baseExpected, baseActual, diff, Number(line.unitCost ?? 0),
            line.serialNo ?? null, line.expiryDate ?? null, line.notes ?? null],
        );

        if (dto.operationType === 1) {
          // Transfers keep the source warehouse's average cost.
          const sourceCost = await getWarehouseCost(client, line.itemId, dto.fromWarehouseId);
          const transferCost = sourceCost > 0 ? sourceCost : Number(line.unitCost ?? 0);
          await applyMovement(client, {
            branchId, warehouseId: dto.fromWarehouseId, itemId: line.itemId, unitId: line.unitId,
            moveType: 'transferOut', quantity: baseActual, unitCost: transferCost,
            referenceType: 2, referenceId: operationId, referenceNo: operationNo, userId: user.userId,
            movementDate: operationDateIso,
          });
          await applyMovement(client, {
            branchId, warehouseId: dto.toWarehouseId, itemId: line.itemId, unitId: line.unitId,
            moveType: 'transferIn', quantity: baseActual, unitCost: transferCost,
            referenceType: 2, referenceId: operationId, referenceNo: operationNo, userId: user.userId,
            movementDate: operationDateIso,
          });
        } else if (dto.operationType === 2) {
          const warehouseId = dto.fromWarehouseId ?? dto.toWarehouseId;
          if (diff !== 0) {
            await applyMovement(client, {
              branchId, warehouseId, itemId: line.itemId, unitId: line.unitId,
              moveType: diff > 0 ? 'countGain' : 'countLoss', quantity: Math.abs(diff),
              unitCost: Number(line.unitCost ?? 0), referenceType: 2, referenceId: operationId,
              referenceNo: operationNo, userId: user.userId, movementDate: operationDateIso,
              expiryDate: line.expiryDate ?? null, ip,
            });
          }
        } else if (dto.operationType === 3) {
          const warehouseId = dto.fromWarehouseId ?? dto.toWarehouseId;
          if (diff !== 0) {
            // Negative adjustments must reduce the balance: adjustmentOut carries the minus sign.
            await applyMovement(client, {
              branchId, warehouseId, itemId: line.itemId, unitId: line.unitId,
              moveType: diff > 0 ? 'adjustment' : 'adjustmentOut', quantity: Math.abs(diff),
              unitCost: Number(line.unitCost ?? 0), referenceType: 2, referenceId: operationId,
              referenceNo: operationNo, userId: user.userId, movementDate: operationDateIso,
              expiryDate: line.expiryDate ?? null, ip,
            });
          }
        }
      }

      await logActivity(client, {
        userId: user.userId,
        branchId,
        action: 'stock.operation',
        entity: 'stock_operation',
        entityId: String(operationId),
        details: `عملية مخزون ${operationNo}`,
        ip,
      });

      this.live.publish({
        type: 'stock.changed',
        branchId,
        warehouseId: dto.toWarehouseId ?? dto.fromWarehouseId ?? null,
        itemIds: dto.lines.map((line) => line.itemId),
      });

      return { operationId, operationNo };
    });
  }

  async listOperations(branchId: number, limit = 100) {
    return this.db.query(
      `SELECT so.stock_operation_id AS "operationId", so.operation_no AS "operationNo",
              so.operation_type AS "operationType", so.operation_date AS "operationDate", so.status,
              so.notes, fw.name AS "fromWarehouse", tw.name AS "toWarehouse", u.full_name AS "createdBy",
              (SELECT count(*)::int FROM stock_operation_lines l WHERE l.stock_operation_id = so.stock_operation_id) AS "lineCount"
         FROM stock_operations so
         LEFT JOIN warehouses fw ON fw.warehouse_id = so.from_warehouse_id
         LEFT JOIN warehouses tw ON tw.warehouse_id = so.to_warehouse_id
         LEFT JOIN users u ON u.user_id = so.created_by
        WHERE ($1::int = 0 OR so.branch_id = $1)
        ORDER BY so.operation_date DESC LIMIT $2`,
      [branchId, limit],
    );
  }
}

@Controller('inventory')
export class InventoryController {
  constructor(private readonly service: InventoryService) {}

  @RequirePermissions('stock.view')
  @Get('balances')
  balances(@Query('warehouseId') warehouseId: string, @Query('search') search: string, @Query('lowStock') lowStock: string) {
    return this.service.balances({
      warehouseId: warehouseId ? Number(warehouseId) : undefined,
      search,
      lowStockOnly: lowStock === 'true',
    });
  }

  @RequirePermissions('stock.view')
  @Get('serial-search')
  serialSearch(@Query('query') query: string, @CurrentBranch() branchId: number) {
    return this.service.searchSerial({ query: String(query ?? '').trim(), branchId });
  }

  @RequirePermissions('stock.view')
  @Get('movements')
  movements(
    @Query('itemId') itemId: string,
    @Query('warehouseId') warehouseId: string,
    @Query('from') from: string,
    @Query('to') to: string,
    @Query('limit') limit: string,
  ) {
    return this.service.movements({
      itemId: itemId ? Number(itemId) : undefined,
      warehouseId: warehouseId ? Number(warehouseId) : undefined,
      from, to,
      limit: Math.min(Number(limit) || 200, 1000),
    });
  }

  @RequirePermissions('stock.manage')
  @Post('operations')
  @UsePipes(new ValidationPipe({ transform: true }))
  createOperation(@Body() dto: any, @CurrentUser() user: AuthUser, @CurrentBranch() branchId: number, @Req() req: Request) {
    const ip = req.ip ?? req.socket?.remoteAddress ?? 'unknown';
    return this.service.createOperation(dto, user, branchId, ip);
  }

  @RequirePermissions('stock.view')
  @Get('operations')
  listOperations(@CurrentBranch() branchId: number) {
    return this.service.listOperations(branchId);
  }

  @RequirePermissions('stock.view')
  @Get('reorder-alerts')
  reorderAlerts(@CurrentBranch() branchId: number) {
    return this.service.reorderAlerts(branchId);
  }

  @RequirePermissions('stock.view')
  @Get('nrv-status')
  nrvStatus(@CurrentBranch() branchId: number) { return this.service.nrvStatus(branchId); }

  @RequirePermissions('stock.manage')
  @Post('nrv-test')
  nrvTest(@CurrentUser() user: AuthUser, @CurrentBranch() branchId: number, @Req() req: Request) {
    const ip = req.ip ?? req.socket?.remoteAddress ?? 'unknown';
    return this.service.nrvTest(user, branchId, ip);
  }

  @RequirePermissions('stock.view')
  @Get('expiry-alerts')
  expiryAlerts(@CurrentBranch() branchId: number, @Query('days') days: string) {
    return this.service.expiryAlerts(branchId, days ? Number(days) : 90);
  }
}

@Module({
  imports: [EventsModule],
  controllers: [InventoryController, StockCountController, StockVoucherController, StockTransferController, BranchTransferController],
  providers: [InventoryService, StockCountService, StockVoucherService, StockTransferService, BranchTransferService],
  exports: [InventoryService],
})
export class InventoryModule {}
