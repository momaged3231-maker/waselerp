import {
  Body, Controller, Delete, Get, Injectable, Module, Param, ParseIntPipe, Post, Put, Query,
  BadRequestException, ForbiddenException, Req,
} from '@nestjs/common';
import { PoolClient } from 'pg';
import { Request } from 'express';
import { DatabaseService } from '../../common/database/database.service';
import { assertDeletionAllowed } from '../../common/delete-guard';
import { applyMovement, getWarehouseCost, toBaseUnits } from '../../common/stock';
import { postJournal, requireMapping } from '../../common/posting';
import { asIsoDate } from '../../common/dates';
import { logActivity } from '../../common/audit';
import { AuthUser, CurrentBranch, CurrentUser, RequirePermissions } from '../../common/security';

/** Money is rounded to two decimals; quantities to six. */
const round2 = (value: number) => Math.round((Number(value) + Number.EPSILON) * 100) / 100;
const round6 = (value: number) => Math.round((Number(value) + Number.EPSILON) * 1e6) / 1e6;

/**
 * Stock count (سند الجرد).
 *
 * A counting document that stays a draft while the warehouse is counted and
 * is applied to the stock only when it is approved. Each line records its
 * count moment (counted_at + movement cutoff, DAA-14); approval settles the
 * difference against the book quantity AT THAT MOMENT, preserving movements
 * recorded after the count. The line-add expected_qty is a provisional
 * snapshot shown until approval.
 */
@Injectable()
export class StockCountService {
  constructor(private readonly db: DatabaseService) {}

  async list(params: {
    branchId: number; status?: number; warehouseId?: number; from?: string; to?: string;
    search?: string; limit: number;
  }) {
    const search = params.search?.trim() ?? '';
    const like = `%${search}%`;
    return this.db.query<any>(
      `SELECT c.stock_count_id AS "stockCountId", c.count_no AS "countNo", c.count_date AS "countDate",
              c.warehouse_id AS "warehouseId", w.name AS "warehouseName",
              c.employee_id AS "employeeId", e.name AS "employeeName",
              c.status, c.notes, c.total_expected AS "totalExpected",
              c.total_counted AS "totalCounted", c.total_difference AS "totalDifference",
              c.total_value AS "totalValue", c.created_at AS "createdAt",
              c.approved_at AS "approvedAt", u.full_name AS "createdBy",
              (SELECT count(*)::int FROM stock_count_lines l
                WHERE l.stock_count_id = c.stock_count_id) AS "lineCount"
         FROM stock_counts c
         JOIN warehouses w ON w.warehouse_id = c.warehouse_id
         JOIN employees e ON e.employee_id = c.employee_id
         LEFT JOIN users u ON u.user_id = c.created_by
        WHERE ($1::int = 0 OR c.branch_id = $1::int)
          AND ($2::int = 0 OR c.status = $2::int)
          AND ($3::int = 0 OR c.warehouse_id = $3::int)
          AND ($4::date IS NULL OR c.count_date >= $4::date)
          AND ($5::date IS NULL OR c.count_date <= $5::date)
          AND ($6::text = '' OR c.count_no ILIKE $7 OR COALESCE(e.name, '') ILIKE $7)
        ORDER BY c.count_date DESC, c.stock_count_id DESC
        LIMIT $8::int`,
      [params.branchId, params.status ?? 0, params.warehouseId ?? 0, params.from ?? null,
        params.to ?? null, search, like, params.limit],
    );
  }

  async findOne(id: number) {
    const header = await this.db.one<any>(
      `SELECT c.stock_count_id AS "stockCountId", c.count_no AS "countNo", c.count_date AS "countDate",
              c.branch_id AS "branchId", c.warehouse_id AS "warehouseId", w.name AS "warehouseName",
              c.employee_id AS "employeeId", e.name AS "employeeName",
              c.status, c.notes, c.total_expected AS "totalExpected",
              c.total_counted AS "totalCounted", c.total_difference AS "totalDifference",
              c.total_value AS "totalValue", c.gl_journal_id AS "glJournalId",
              c.blind_count AS "blindCount", c.discrepancy_threshold_pct AS "discrepancyThresholdPct",
              c.created_at AS "createdAt", c.approved_at AS "approvedAt", u.full_name AS "createdBy"
         FROM stock_counts c
         JOIN warehouses w ON w.warehouse_id = c.warehouse_id
         JOIN employees e ON e.employee_id = c.employee_id
         LEFT JOIN users u ON u.user_id = c.created_by
        WHERE c.stock_count_id = $1::bigint`,
      [id],
    );
    if (!header) throw new BadRequestException('سند الجرد غير موجود');

    const lines = await this.db.query<any>(
      `SELECT l.stock_count_line_id AS "lineId", l.line_number AS "lineNumber",
              l.item_id AS "itemId", i.code AS "itemCode", i.name AS "itemName",
              l.unit_id AS "unitId", u.name AS "unitName",
              l.counted_qty AS "countedQty", l.expected_qty AS "expectedQty",
              l.counted_at AS "countedAt",
              l.difference_qty AS "differenceQty", l.unit_cost AS "unitCost",
              (l.difference_qty * l.unit_cost) AS "differenceValue",
              l.expiry_date AS "expiryDate", l.notes
         FROM stock_count_lines l
         JOIN items i ON i.item_id = l.item_id
         LEFT JOIN units u ON u.unit_id = l.unit_id
        WHERE l.stock_count_id = $1::bigint
        ORDER BY l.line_number`,
      [id],
    );

    // The live balance is shown next to the counted quantity for reference.
    for (const line of lines) {
      const balance = await this.currentBalance(header.warehouseId, line.itemId);
      line.currentBalance = balance;
    }

    // TD-18 — blind count: a draft must not leak the ledger figures to the
    // counter. Once approved, every figure becomes visible again.
    if (header.blindCount && Number(header.status) === 1) {
      header.totalExpected = null;
      header.totalDifference = null;
      for (const line of lines) {
        line.expectedQty = null;
        line.differenceQty = null;
        line.differenceValue = null;
        line.currentBalance = null;
      }
    }

    return { header, lines };
  }

  /** The ledger balance of an item in a warehouse, in base units. */
  private async currentBalance(warehouseId: number, itemId: number): Promise<number> {
    const row = await this.db.one<any>(
      `SELECT q.on_hand_qty AS qty
         FROM item_warehouse_qty q
         JOIN items i ON i.item_id = q.item_id
        WHERE q.item_id = $1::int AND q.warehouse_id = $2::int AND q.unit_id = i.base_unit_id`,
      [itemId, warehouseId],
    );
    return round6(Number(row?.qty ?? 0));
  }

  /** Creates an empty counting document. */
  async create(dto: any, user: AuthUser, branchId: number) {
    const warehouseId = Number(dto.warehouseId);
    if (!warehouseId) throw new BadRequestException('اختر المخزن');
    const employeeId = Number(dto.employeeId);
    if (!employeeId) throw new BadRequestException('الموظف المختص إلزامي');

    return this.db.transaction(async (client) => {
      const warehouse = await client.query<any>(
        'SELECT warehouse_id, branch_id FROM warehouses WHERE warehouse_id = $1::int AND is_active = true',
        [warehouseId],
      );
      if (!warehouse.rows.length) throw new BadRequestException('المخزن غير موجود');
      if (Number(warehouse.rows[0].branch_id) !== Number(branchId)) {
        throw new BadRequestException('المخزن لا يتبع الفرع الحالي');
      }

      const employee = await client.query<any>(
        'SELECT employee_id, name FROM employees WHERE employee_id = $1::int AND is_active = true',
        [employeeId],
      );
      if (!employee.rows.length) {
        throw new BadRequestException('الموظف المختص غير موجود في قائمة الموظفين');
      }

      // TD-18 — multiple counting sessions may be open on the same warehouse.

      // Pending warehouse movements must be approved before counting.
      const pending = await client.query<any>(
        `SELECT operation_no FROM stock_operations
          WHERE status = 1
            AND (from_warehouse_id = $1::int OR to_warehouse_id = $1::int)
          LIMIT 1`,
        [warehouseId],
      );
      if (pending.rows.length) {
        throw new BadRequestException(
          `اعتمد كل الحركات المعلّقة على المخزن قبل الجرد (${pending.rows[0].operation_no})`,
        );
      }

      const serial = await this.nextNumber(client, `stockcount:${branchId}`);
      const countNo = `SC-${branchId}-${new Date().getFullYear()}-${String(serial).padStart(6, '0')}`;
      const blindCount = dto.blindCount === true || String(dto.blindCount) === 'true';
      const threshold = dto.discrepancyThresholdPct === undefined || dto.discrepancyThresholdPct === null
        ? null : Number(dto.discrepancyThresholdPct);
      if (threshold !== null && !(threshold >= 0 && threshold <= 100)) {
        throw new BadRequestException('نسبة حد الفروقات يجب أن تكون بين 0 و100');
      }
      const inserted = await client.query<{ stock_count_id: number }>(
        `INSERT INTO stock_counts
           (count_no, count_date, branch_id, warehouse_id, employee_id, notes, status, created_by,
            blind_count, discrepancy_threshold_pct)
         VALUES ($1, COALESCE($2::date, CURRENT_DATE), $3::int, $4::int, $5::int, $6, 1, $7::int,
                 $8::boolean, COALESCE($9::numeric, 2.00))
         RETURNING stock_count_id`,
        [countNo, dto.countDate ?? null, branchId, warehouseId, employeeId,
          dto.notes ?? null, user.userId, blindCount, threshold],
      );
      return { stockCountId: Number(inserted.rows[0].stock_count_id), countNo };
    });
  }

  /** Edits the header of a draft document. */
  async update(id: number, dto: any) {
    const header = await this.draftHeader(id);
    await this.db.query(
      `UPDATE stock_counts SET count_date = COALESCE($2::date, count_date),
              employee_id = COALESCE($3::int, employee_id),
              notes = COALESCE($4, notes)
        WHERE stock_count_id = $1::bigint`,
      [id, dto.countDate ?? null, dto.employeeId ? Number(dto.employeeId) : null, dto.notes ?? null],
    );
    return { stockCountId: id, warehouseId: header.warehouse_id };
  }

  private async draftHeader(id: number) {
    const row = await this.db.one<any>(
      'SELECT stock_count_id, warehouse_id, status FROM stock_counts WHERE stock_count_id = $1::bigint',
      [id],
    );
    if (!row) throw new BadRequestException('سند الجرد غير موجود');
    if (Number(row.status) === 2) throw new BadRequestException('السند المعتمد لا يمكن تعديله');
    if (Number(row.status) === 3) throw new BadRequestException('السند ملغى');
    return row;
  }

  /**
   * Adds a counted line. Adding the same item again in the same unit adds the
   * quantity to the existing line, and an item whose counted quantity equals
   * the balance is not added at all (it has no difference).
   */
  async addLine(id: number, dto: any) {
    const header = await this.draftHeader(id);
    const itemId = Number(dto.itemId);
    if (!itemId) throw new BadRequestException('اختر الصنف');
    const countedQty = Number(dto.countedQty ?? 0);
    if (countedQty < 0) throw new BadRequestException('الكمية لا يمكن أن تكون سالبة');

    return this.db.transaction(async (client) => {
      const item = await client.query<any>(
        `SELECT item_id, base_unit_id, cost_price, name FROM items WHERE item_id = $1::int AND is_active = true`,
        [itemId],
      );
      if (!item.rows.length) throw new BadRequestException('الصنف غير موجود');
      const baseUnitId = Number(item.rows[0].base_unit_id);
      const unitId = dto.unitId ? Number(dto.unitId) : baseUnitId;

      // The expected quantity is a snapshot of the ledger balance right now.
      const balance = await this.balanceIn(client, Number(header.warehouse_id), itemId, baseUnitId);
      const countedBase = await toBaseUnits(client, itemId, unitId, countedQty);
      // DAA-14: the count moment = now, with the moment's cutoff state.
      // Approval recomputes the book quantity AT this moment, so movements
      // between the snapshot and the actual count are not swallowed into the
      // applied difference. DAA-14b: the pg snapshot (commit order), not just
      // the movement-id high-water mark.
      const moment = await this.countMoment(client, Number(header.warehouse_id), itemId, baseUnitId);

      const existing = await client.query<any>(
        `SELECT stock_count_line_id, counted_qty, expected_qty, unit_id
           FROM stock_count_lines
          WHERE stock_count_id = $1::bigint AND item_id = $2::int AND unit_id = $3::int
          FOR UPDATE`,
        [id, itemId, unitId],
      );

      if (existing.rows.length) {
        const line = existing.rows[0];
        const newCounted = round6(Number(line.counted_qty) + countedBase);
        await client.query(
          `UPDATE stock_count_lines
              SET counted_qty = $2::numeric,
                  difference_qty = $3::numeric,
                  counted_at = now(),
                  counted_after_movement_id = $4::bigint,
                  counted_snapshot_xmin = $5::bigint,
                  counted_snapshot_xmax = $6::bigint,
                  counted_snapshot_xip = $7::bigint[]
            WHERE stock_count_line_id = $1::bigint`,
          [line.stock_count_line_id, newCounted,
            round6(newCounted - Number(line.expected_qty)), moment.cutoffId,
            moment.xmin, moment.xmax, moment.xip],
        );
        await this.recalculate(client, id);
        return { added: true, merged: true, countedQty: newCounted };
      }

      if (round6(countedBase) === balance) {
        throw new BadRequestException('كمية الصنف مطابقة للرصيد الفعلي — لا يوجد فرق');
      }

      const lineNo = await client.query<{ n: number }>(
        'SELECT COALESCE(MAX(line_number), 0) + 1 AS n FROM stock_count_lines WHERE stock_count_id = $1::bigint',
        [id],
      );
      const unitCost = await getWarehouseCost(client, itemId, Number(header.warehouse_id));
      const cost = unitCost > 0 ? unitCost : Number(item.rows[0].cost_price ?? 0);

      await client.query(
        `INSERT INTO stock_count_lines
           (stock_count_id, line_number, item_id, unit_id, counted_qty, expected_qty,
            difference_qty, unit_cost, expiry_date, notes, counted_at, counted_after_movement_id,
            counted_snapshot_xmin, counted_snapshot_xmax, counted_snapshot_xip)
         VALUES ($1::bigint,$2::int,$3::int,$4::int,$5::numeric,$6::numeric,$7::numeric,$8::numeric,$9::date,$10::text, now(), $11::bigint, $12::bigint, $13::bigint, $14::bigint[])`,
        [id, Number(lineNo.rows[0].n), itemId, unitId, countedBase, balance,
          round6(countedBase - balance), round2(cost), dto.expiryDate ?? null, dto.notes ?? null,
          moment.cutoffId, moment.xmin, moment.xmax, moment.xip],
      );
      await this.recalculate(client, id);
      return { added: true, merged: false, countedQty: countedBase, expectedQty: balance };
    });
  }

  /** Edits the counted quantity of a line and recalculates the difference. */
  async updateLine(id: number, lineId: number, dto: any) {
    const header = await this.draftHeader(id);
    return this.db.transaction(async (client) => {
      const line = await client.query<any>(
        'SELECT l.*, i.base_unit_id AS "baseUnitId" FROM stock_count_lines l JOIN items i ON i.item_id = l.item_id WHERE l.stock_count_line_id = $1::bigint AND l.stock_count_id = $2::bigint',
        [lineId, id],
      );
      if (!line.rows.length) throw new BadRequestException('السطر غير موجود');
      const countedQty = Number(dto.countedQty ?? line.rows[0].counted_qty);
      // DAA-14: editing the counted quantity IS a (re)count — refresh the
      // count moment and cutoff so approval compares against the book
      // quantity at THIS moment, not at the original line snapshot.
      const moment = await this.countMoment(client, Number(header.warehouse_id), Number(line.rows[0].item_id), Number(line.rows[0].baseUnitId));
      await client.query(
        `UPDATE stock_count_lines
            SET counted_qty = $2::numeric, difference_qty = $3::numeric, notes = COALESCE($4, notes),
                counted_at = now(), counted_after_movement_id = $5::bigint,
                counted_snapshot_xmin = $6::bigint, counted_snapshot_xmax = $7::bigint,
                counted_snapshot_xip = $8::bigint[]
          WHERE stock_count_line_id = $1::bigint`,
        [lineId, countedQty, round6(countedQty - Number(line.rows[0].expected_qty)), dto.notes ?? null,
          moment.cutoffId, moment.xmin, moment.xmax, moment.xip],
      );
      await this.recalculate(client, id);
      return { lineId, countedQty };
    });
  }

  /**
   * Adds a group of items with one uniform quantity: a whole category, all
   * the items, or the items of one supplier.
   */
  async addGroup(id: number, dto: any) {
    const header = await this.draftHeader(id);
    const quantity = Number(dto.quantity ?? 0);

    return this.db.transaction(async (client) => {
      const items = await client.query<any>(
        `SELECT i.item_id, i.base_unit_id, i.cost_price, i.name
           FROM items i
          WHERE i.is_active = true
            AND ($1::int = 0 OR i.category_id = $1::int)
            AND ($2::int = 0 OR EXISTS (
                  SELECT 1 FROM stock_operation_lines sol
                    JOIN stock_operations so ON so.stock_operation_id = sol.stock_operation_id
                   WHERE so.operation_type = 2 AND sol.item_id = i.item_id))
          ORDER BY i.code`,
        [dto.categoryId ? Number(dto.categoryId) : 0, dto.supplierId ? Number(dto.supplierId) : 0],
      );
      if (!items.rows.length) throw new BadRequestException('لا توجد أصناف مطابقة');

      let added = 0;
      let skipped = 0;
      let stopped = false;
      for (const item of items.rows) {
        if (stopped) { skipped += 1; continue; }
        const balance = await this.balanceIn(
          client, Number(header.warehouse_id), Number(item.item_id), Number(item.base_unit_id),
        );
        const countedBase = round6(quantity * Number(item.base_unit_id ? 1 : 1));
        if (round6(countedBase) === balance) { skipped += 1; continue; }

        const existing = await client.query<any>(
          `SELECT stock_count_line_id FROM stock_count_lines
            WHERE stock_count_id = $1::bigint AND item_id = $2::int AND unit_id = $3::int`,
          [id, item.item_id, item.base_unit_id],
        );
        if (existing.rows.length) {
          // The item was already counted in another unit: the guide stops here.
          stopped = true;
          skipped += 1;
          continue;
        }

        const lineNo = await client.query<{ n: number }>(
          'SELECT COALESCE(MAX(line_number), 0) + 1 AS n FROM stock_count_lines WHERE stock_count_id = $1::bigint',
          [id],
        );
        const unitCost = await getWarehouseCost(client, Number(item.item_id), Number(header.warehouse_id));
        const cost = unitCost > 0 ? unitCost : Number(item.cost_price ?? 0);
        const moment = await this.countMoment(client, Number(header.warehouse_id), Number(item.item_id), Number(item.base_unit_id));
        await client.query(
          `INSERT INTO stock_count_lines
             (stock_count_id, line_number, item_id, unit_id, counted_qty, expected_qty,
              difference_qty, unit_cost, expiry_date, notes, counted_at, counted_after_movement_id,
              counted_snapshot_xmin, counted_snapshot_xmax, counted_snapshot_xip)
           VALUES ($1::bigint,$2::int,$3::int,$4::int,$5::numeric,$6::numeric,$7::numeric,$8::numeric,NULL,$9::text, now(), $10::bigint, $11::bigint, $12::bigint, $13::bigint[])`,
          [id, Number(lineNo.rows[0].n), item.item_id, item.base_unit_id, countedBase, balance,
            round6(countedBase - balance), round2(cost), item.name,
            moment.cutoffId, moment.xmin, moment.xmax, moment.xip],
        );
        added += 1;
      }
      await this.recalculate(client, id);
      return { added, skipped };
    });
  }

  /**
   * Imports counted quantities from a spreadsheet.
   * The columns are Name, Code, Qty (and optionally Unit, Expire).
   * Rows with an unknown code are reported and ignored.
   */
  async importRows(id: number, rows: any[]) {
    await this.draftHeader(id);
    const parsed: any[] = [];
    const missing: string[] = [];

    for (const row of Array.isArray(rows) ? rows : []) {
      const code = String(row.code ?? row.Code ?? '').trim();
      const name = String(row.name ?? row.Name ?? '').trim();
      const quantity = Number(row.qty ?? row.Qty ?? row.quantity ?? 0);
      if (!code && !name) continue;
      const item = await this.db.one<any>(
        `SELECT item_id, base_unit_id FROM items
          WHERE ($1::text <> '' AND code = $1::text) OR ($2::text <> '' AND name = $2::text)
          LIMIT 1`,
        [code, code ? '' : name],
      );
      if (!item) { missing.push(code || name); continue; }
      parsed.push({
        itemId: Number(item.item_id),
        unitId: Number(item.base_unit_id),
        countedQty: quantity,
        expiryDate: row.expire ?? row.Expire ?? null,
      });
    }

    for (const line of parsed) {
      try {
        await this.addLine(id, line);
      } catch {
        // A line without a difference is simply not counted.
      }
    }
    return { imported: parsed.length, missing };
  }

  /**
   * Approves the document: the differences are applied to the warehouse and
   * an accounting entry is posted for their value.
   */
  async approve(id: number, dto: any, user: AuthUser, ip: string) {
    return this.db.transaction(async (client) => {
      const header = await client.query<any>(
        'SELECT * FROM stock_counts WHERE stock_count_id = $1::bigint FOR UPDATE',
        [id],
      );
      if (!header.rows.length) throw new BadRequestException('سند الجرد غير موجود');
      const count = header.rows[0];
      if (Number(count.status) === 2) throw new BadRequestException('السند معتمد بالفعل');
      if (count.blind_count && Number(count.created_by) === Number(user.userId)) {
        throw new ForbiddenException('لا يمكن اعتماد جرد أنشأته بنفسك');
      }

      const lines = await client.query<any>(
        'SELECT * FROM stock_count_lines WHERE stock_count_id = $1::bigint ORDER BY line_number',
        [id],
      );
      if (!lines.rows.length) throw new BadRequestException('لا توجد أصناف في السند');

      // DAA-14 — temporal settlement. The book quantity that matters is the
      // one AT EACH LINE'S COUNT MOMENT, not the frozen line-add snapshot:
      //   expected_at_count = current_balance
      //     - SUM(quantity of movements after the count moment)
      // "After" is judged by the count snapshot (DAA-14b) when present —
      // commit order, not movement-id order — else by the id cutoff.
      // Movements before the count are inside the expected figure; movements
      // after it stay on top of the counted quantity (never swallowed, never
      // doubled). Balance rows are locked per item (sorted) BEFORE any
      // adjustment movement is applied, which serializes against a concurrent
      // stock movement: it either committed before our lock (inside both the
      // balance and the sum, netting out) or applies afterwards on top of the
      // adjusted balance. Legacy lines without counted_at keep their frozen
      // expected_qty.
      const effective = new Map<number, { expected: number; difference: number }>();
      const temporalByItem = new Map<number, { baseUnitId: number; current: number }>();
      const temporalItemIds = [...new Set(lines.rows.filter((l: any) => l.counted_at).map((l: any) => Number(l.item_id)))].sort((a, b) => a - b);
      for (const itemId of temporalItemIds) {
        const itemRow = await client.query<any>('SELECT base_unit_id FROM items WHERE item_id = $1', [itemId]);
        const baseUnitId = Number(itemRow.rows[0]?.base_unit_id ?? 0);
        const balRow = await client.query<any>(
          `SELECT on_hand_qty FROM item_warehouse_qty
            WHERE item_id = $1::int AND warehouse_id = $2::int AND unit_id = $3::int
            FOR UPDATE`,
          [itemId, Number(count.warehouse_id), baseUnitId],
        );
        temporalByItem.set(itemId, { baseUnitId, current: round6(Number(balRow.rows[0]?.on_hand_qty ?? 0)) });
      }
      for (const line of lines.rows) {
        const lineId = Number(line.stock_count_line_id);
        if (!line.counted_at) {
          const expected = Number(line.expected_qty ?? 0);
          effective.set(lineId, { expected, difference: round6(Number(line.counted_qty) - expected) });
          continue;
        }
        const ctx = temporalByItem.get(Number(line.item_id))!;
        // DAA-14b — commit-order-safe "after the count" predicate. With a
        // stored snapshot: a movement is after the count iff its xmin was not
        // visible in the count snapshot (xmin >= xmax, or xmin was in-flight
        // then, i.e. in xip) — this catches a low-id movement whose
        // transaction committed only after the snapshot, which the id cutoff
        // alone would miss. Legacy lines (no snapshot) fall back to id > cutoff.
        const hasSnapshot = line.counted_snapshot_xmax !== null && line.counted_snapshot_xmax !== undefined;
        const xip: number[] = Array.isArray(line.counted_snapshot_xip)
          ? line.counted_snapshot_xip.map((v: any) => Number(v)) : [];
        const after = hasSnapshot
          ? await client.query<any>(
              `SELECT COALESCE(SUM(quantity),0) AS net
                 FROM stock_movements
                WHERE item_id = $1::int AND warehouse_id = $2::int AND unit_id = $3::int
                  AND (xmin::text::bigint >= $4::bigint OR xmin::text::bigint = ANY($5::bigint[]))`,
              [Number(line.item_id), Number(count.warehouse_id), ctx.baseUnitId,
                Number(line.counted_snapshot_xmax), xip],
            )
          : await client.query<any>(
              `SELECT COALESCE(SUM(quantity),0) AS net
                 FROM stock_movements
                WHERE item_id = $1::int AND warehouse_id = $2::int AND unit_id = $3::int
                  AND stock_movement_id > $4::bigint`,
              [Number(line.item_id), Number(count.warehouse_id), ctx.baseUnitId, Number(line.counted_after_movement_id ?? 0)],
            );
        const expected = round6(ctx.current - Number(after.rows[0]?.net ?? 0));
        const difference = round6(Number(line.counted_qty) - expected);
        effective.set(lineId, { expected, difference });
        await client.query(
          'UPDATE stock_count_lines SET expected_qty = $2::numeric, difference_qty = $3::numeric WHERE stock_count_line_id = $1::bigint',
          [lineId, expected, difference],
        );
      }

      // TD-18 — branch override wins, then the document threshold, then 2%.
      const branchCfg = await client.query<{ stocktake_threshold_pct: number | null }>(
        'SELECT stocktake_threshold_pct FROM branches WHERE branch_id=$1::int', [count.branch_id]);
      const thresholdPct = Number(branchCfg.rows[0]?.stocktake_threshold_pct
        ?? count.discrepancy_threshold_pct ?? 2);
      const reason = String(dto?.discrepancy_reason ?? '').trim() || null;
      const exceeded = lines.rows.filter((line: any) => {
        const eff = effective.get(Number(line.stock_count_line_id))!;
        return Math.abs(eff.difference) > eff.expected * thresholdPct / 100;
      }).length;
      if (exceeded > 0 && !reason) throw new BadRequestException('سبب الفروقات المادية إلزامي');

      let netValue = 0;
      for (const line of lines.rows) {
        const difference = effective.get(Number(line.stock_count_line_id))!.difference;
        if (difference === 0) continue;
        const value = round2(difference * Number(line.unit_cost ?? 0));
        netValue = round2(netValue + value);

        await applyMovement(client, {
          branchId: Number(count.branch_id),
          warehouseId: Number(count.warehouse_id),
          itemId: Number(line.item_id),
          unitId: Number(line.unit_id),
          moveType: difference > 0 ? 'countGain' : 'countLoss',
          quantity: Math.abs(difference),
          unitCost: Number(line.unit_cost ?? 0),
          referenceType: 3,
          referenceId: id,
          referenceNo: count.count_no,
          userId: user.userId,
          movementDate: asIsoDate(count.count_date), // DAA-13: same date as the count journal
          notes: `تسوية جرد ${count.count_no}`,
        });
      }

      // Refresh header totals from the temporally-settled lines (DAA-14).
      await this.recalculate(client, id);

      // The accounting entry for the value of the difference.
      // DAA-11 — a missing mapping must FAIL the approval (same rule as
      // stock-voucher resolveMappingId), never silently approve a count
      // whose stock moved but whose GL did not. The surrounding transaction
      // rolls the stock movements back with the throw.
      let journalId: number | null = null;
      if (netValue !== 0) {
        const inventory = await requireMapping(client, 'INVENTORY', 'المخزون');
        const variance = await requireMapping(client, 'INVENTORY_VARIANCE', 'فروقات الجرد');
        journalId = await postJournal(client, {
          branchId: Number(count.branch_id),
          journalType: 7,
          journalDate: asIsoDate(count.count_date),
          description: `تسوية جرد ${count.count_no}`,
          sourceType: 'stock_count',
          sourceId: id,
          lines: netValue > 0
            ? [
              { accountId: inventory.accountId, debit: netValue, description: 'زيادة جرد' },
              { accountId: variance.accountId, credit: netValue, description: 'فروقات الجرد' },
            ]
            : [
              { accountId: variance.accountId, debit: -netValue, description: 'فروقات الجرد' },
              { accountId: inventory.accountId, credit: -netValue, description: 'عجز جرد' },
            ],
          userId: user.userId,
          autoBalance: true,
        });
      }

      await client.query(
        `UPDATE stock_counts
            SET status = 2, approved_by = $2::int, approved_at = now(),
                total_value = $3::numeric, gl_journal_id = $4::bigint,
                discrepancy_reason = $5::text
          WHERE stock_count_id = $1::bigint`,
        [id, user.userId, netValue, journalId, reason],
      );

      await logActivity(client, {
        userId: user.userId,
        branchId: Number(count.branch_id),
        action: exceeded > 0 ? 'stock.count.approved_with_discrepancy' : 'stock.count.approved',
        entity: 'stock_count',
        entityId: String(id),
        details: exceeded > 0
          ? `اعتماد سند الجرد ${count.count_no} بقيمة ${netValue} — ${exceeded} سطر تجاوز حد ${thresholdPct}%: ${reason}`
          : `اعتماد سند الجرد ${count.count_no} بقيمة ${netValue}`,
        ip,
      });

      return { stockCountId: id, status: 2, totalValue: netValue, journalId };
    });
  }

  /** Deletes a draft document. An approved one can never be deleted. */
  async remove(id: number) {
    await assertDeletionAllowed(this.db, 'stockCounts');
    const header = await this.draftHeader(id);
    await this.db.query('DELETE FROM stock_counts WHERE stock_count_id = $1::bigint', [id]);
    return { stockCountId: id, deleted: true, warehouseId: header.warehouse_id };
  }

  /** Recomputes the totals of a document from its lines. */
  private async recalculate(client: PoolClient, id: number) {
    const totals = await client.query<any>(
      `SELECT COALESCE(SUM(expected_qty),0) AS expected,
              COALESCE(SUM(counted_qty),0) AS counted,
              COALESCE(SUM(difference_qty),0) AS difference,
              COALESCE(SUM(difference_qty * unit_cost),0) AS value
         FROM stock_count_lines WHERE stock_count_id = $1::bigint`,
      [id],
    );
    await client.query(
      `UPDATE stock_counts
          SET total_expected = $2::numeric, total_counted = $3::numeric,
              total_difference = $4::numeric, total_value = $5::numeric
        WHERE stock_count_id = $1::bigint`,
      [id, round6(totals.rows[0].expected), round6(totals.rows[0].counted),
        round6(totals.rows[0].difference), round2(totals.rows[0].value)],
    );
  }

  /**
   * DAA-14/14b — the count moment's cutoff state: the movement-id high-water
   * mark AND the pg snapshot (pg_current_snapshot) at this instant.
   * counted_at is kept alongside as the human/audit timestamp. The id mark
   * alone is NOT commit order (a transaction can take a low id, stay open,
   * and commit after a higher-id transaction), so approval prefers the
   * snapshot predicate and falls back to the id mark for legacy lines.
   */
  private async countMoment(
    client: PoolClient, warehouseId: number, itemId: number, baseUnitId: number,
  ): Promise<{ cutoffId: number; xmin: number; xmax: number; xip: number[] }> {
    const row = await client.query<any>(
      `SELECT COALESCE(MAX(stock_movement_id),0) AS max_id,
              pg_current_snapshot()::text AS snap
         FROM stock_movements
        WHERE item_id = $1::int AND warehouse_id = $2::int AND unit_id = $3::int`,
      [itemId, warehouseId, baseUnitId],
    );
    const r = row.rows[0] ?? {};
    // pg_snapshot text form is "xmin:xmax:xip1,xip2,..." (xip may be empty).
    const snapParts = String(r.snap ?? '').split(':');
    const xipStr = snapParts[2] ?? '';
    return {
      cutoffId: Number(r.max_id ?? 0),
      xmin: Number(snapParts[0] ?? 0),
      xmax: Number(snapParts[1] ?? 0),
      xip: xipStr ? xipStr.split(',').filter(Boolean).map((v: string) => Number(v)) : [],
    };
  }

  private async balanceIn(
    client: PoolClient, warehouseId: number, itemId: number, baseUnitId: number,
  ): Promise<number> {
    const row = await client.query<any>(
      `SELECT on_hand_qty FROM item_warehouse_qty
        WHERE item_id = $1::int AND warehouse_id = $2::int AND unit_id = $3::int`,
      [itemId, warehouseId, baseUnitId],
    );
    return round6(Number(row.rows[0]?.on_hand_qty ?? 0));
  }

  private async nextNumber(client: PoolClient, key: string): Promise<number> {
    const { rows } = await client.query<{ last_number: string }>(
      `INSERT INTO number_sequences (sequence_key, last_number) VALUES ($1, 1)
       ON CONFLICT (sequence_key) DO UPDATE SET last_number = number_sequences.last_number + 1
       RETURNING last_number`,
      [key],
    );
    return Number(rows[0].last_number);
  }
}

@Controller('stock-counts')
export class StockCountController {
  constructor(private readonly service: StockCountService) {}

  @RequirePermissions('stock.view')
  @Get()
  list(
    @Query('status') status: string,
    @Query('warehouseId') warehouseId: string,
    @Query('from') from: string,
    @Query('to') to: string,
    @Query('search') search: string,
    @Query('limit') limit: string,
    @CurrentBranch() branchId: number,
  ) {
    return this.service.list({
      branchId,
      status: Number(status) || 0,
      warehouseId: Number(warehouseId) || 0,
      from, to, search,
      limit: Math.min(Number(limit) || 100, 500),
    });
  }

  @RequirePermissions('stock.view')
  @Get(':id')
  findOne(@Param('id', ParseIntPipe) id: number) {
    return this.service.findOne(id);
  }

  @RequirePermissions('stock.manage')
  @Post()
  create(@Body() dto: any, @CurrentUser() user: AuthUser, @CurrentBranch() branchId: number) {
    return this.service.create(dto, user, branchId);
  }

  @RequirePermissions('stock.manage')
  @Put(':id')
  update(@Param('id', ParseIntPipe) id: number, @Body() dto: any) {
    return this.service.update(id, dto);
  }

  @RequirePermissions('stock.manage')
  @Post(':id/lines')
  addLine(@Param('id', ParseIntPipe) id: number, @Body() dto: any) {
    return this.service.addLine(id, dto);
  }

  @RequirePermissions('stock.manage')
  @Put(':id/lines/:lineId')
  updateLine(
    @Param('id', ParseIntPipe) id: number,
    @Param('lineId', ParseIntPipe) lineId: number,
    @Body() dto: any,
  ) {
    return this.service.updateLine(id, lineId, dto);
  }

  @RequirePermissions('stock.manage')
  @Post(':id/groups')
  addGroup(@Param('id', ParseIntPipe) id: number, @Body() dto: any) {
    return this.service.addGroup(id, dto);
  }

  @RequirePermissions('stock.manage')
  @Post(':id/import')
  importRows(@Param('id', ParseIntPipe) id: number, @Body() dto: any) {
    return this.service.importRows(id, dto.rows ?? []);
  }

  @RequirePermissions('stock.manage')
  @Post(':id/approve')
  approve(@Param('id', ParseIntPipe) id: number, @Body() dto: any, @CurrentUser() user: AuthUser, @Req() req: Request) {
    const ip = req.ip ?? req.socket?.remoteAddress ?? 'unknown';
    return this.service.approve(id, dto ?? {}, user, ip);
  }

  @RequirePermissions('stock.manage')
  @Delete(':id')
  remove(@Param('id', ParseIntPipe) id: number) {
    return this.service.remove(id);
  }
}
