import {
  BadRequestException, Body, Controller, Delete, ForbiddenException, Get, Injectable, Module, Param,
  ParseIntPipe, Post, Put, Query, Req,
} from '@nestjs/common';
import { PoolClient } from 'pg';
import { Request } from 'express';
import { DatabaseService } from '../../common/database/database.service';
import { assertDeletionAllowed } from '../../common/delete-guard';
import { logActivity } from '../../common/audit';
import { cashAccountGlId, postJournal, requireMapping } from '../../common/posting';
import { AuthUser, CurrentBranch, CurrentUser, RequirePermissions, RequireAnyPermission } from '../../common/security';

const round2 = (value: number) => Math.round((Number(value) + Number.EPSILON) * 100) / 100;

const STATUS_LABEL: Record<string, number> = {
  present: 1, 'حاضر': 1, '1': 1,
  absent: 2, 'غائب': 2, '2': 2,
  leave: 3, 'إجازة': 3, 'اجازة': 3, '3': 3,
  holiday: 4, 'عطلة': 4, '4': 4,
};

function monthStart(period: string): string {
  const match = /^(\d{4})-(\d{2})/.exec(String(period ?? ''));
  if (!match) throw new BadRequestException('صيغة الشهر غير صحيحة (YYYY-MM)');
  return `${match[1]}-${match[2]}-01`;
}
function monthEnd(period: string): string {
  const start = new Date(`${monthStart(period)}T00:00:00Z`);
  const end = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0));
  return end.toISOString().slice(0, 10);
}
function nextMonthStart(period: string): string {
  const start = new Date(`${monthStart(period)}T00:00:00Z`);
  const next = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1));
  return next.toISOString().slice(0, 10);
}

/** Minimal CSV reader: handles quoted fields, commas and CRLF. */
function parseCsv(text: string): Record<string, string>[] {
  const lines = String(text ?? '').replace(/^\uFEFF/, '').split(/\r?\n/).filter((line) => line.trim() !== '');
  if (!lines.length) return [];
  const split = (line: string) => {
    const cells: string[] = [];
    let current = '';
    let quoted = false;
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i];
      if (quoted) {
        if (ch === '"' && line[i + 1] === '"') { current += '"'; i += 1; }
        else if (ch === '"') quoted = false;
        else current += ch;
      } else if (ch === '"') quoted = true;
      else if (ch === ',') { cells.push(current); current = ''; }
      else current += ch;
    }
    cells.push(current);
    return cells.map((cell) => cell.trim());
  };
  const headers = split(lines[0]).map((header) => header.toLowerCase());
  return lines.slice(1).map((line) => {
    const cells = split(line);
    const row: Record<string, string> = {};
    headers.forEach((header, index) => { row[header] = cells[index] ?? ''; });
    return row;
  });
}

function pick(row: Record<string, any>, keys: string[]): string {
  const lower: Record<string, any> = {};
  for (const key of Object.keys(row)) lower[key.toLowerCase()] = row[key];
  for (const key of keys) {
    const value = row[key] ?? lower[key.toLowerCase()];
    if (value !== undefined && value !== null && value !== '') return String(value);
  }
  return '';
}

@Injectable()
export class HrService {
  constructor(private readonly db: DatabaseService) {}

  // ---------------------------------------------------------------- audit (DAA-21)
  /**
   * Every HR write records exactly one audit event INSIDE the same
   * transaction as the mutation (same client) — the mutation and its audit
   * row commit together or not at all. Details carry before/after diffs for
   * substantive fields only; sensitive personal data (national id, phone,
   * address, free-text notes) is deliberately never copied into the log.
   */
  private hrAudit(
    client: PoolClient, user: AuthUser, branchId: number | null, ip: string,
    action: string, entity: string, entityId: string | number, details: unknown,
  ): Promise<void> {
    return logActivity(client, {
      userId: user.userId, branchId, action, entity, entityId,
      details: JSON.stringify(details), ip,
    });
  }

  /** Field-level before/after diff over an allow-list of substantive fields. */
  private auditDiff(before: any, after: any, fields: string[]): Record<string, { from: any; to: any }> {
    const diff: Record<string, { from: any; to: any }> = {};
    for (const field of fields) {
      const from = before?.[field] ?? null;
      const to = after?.[field] ?? null;
      if (String(from ?? '') !== String(to ?? '')) diff[field] = { from, to };
    }
    return diff;
  }

  /** Branch-isolation guard: the row must exist IN the caller's branch (locked). */
  private async requireBranchRow(
    client: PoolClient, sql: string, params: any[], label: string,
  ): Promise<any> {
    const { rows } = await client.query<any>(sql, params);
    if (!rows.length) throw new BadRequestException(`${label} غير موجود في الفرع الحالي`);
    return rows[0];
  }

  // ---------------------------------------------------------------- departments
  async listDepartments(branchId: number) {
    return this.db.query<any>(
      `SELECT d.department_id AS "departmentId", d.name, d.is_active AS "isActive", d.branch_id AS "branchId",
              (SELECT count(*)::int FROM employees e WHERE e.department_id = d.department_id) AS "employeeCount"
         FROM departments d WHERE ($1::int = 0 OR d.branch_id = $1) ORDER BY d.name`,
      [branchId],
    );
  }
  async createDepartment(dto: any, branchId: number, user: AuthUser, ip: string) {
    if (!String(dto.name ?? '').trim()) throw new BadRequestException('اسم الإدارة مطلوب');
    return this.db.transaction(async (client) => {
      const row = (await client.query<any>(
        `INSERT INTO departments (branch_id, name, is_active) VALUES ($1,$2,$3) RETURNING department_id AS "departmentId"`,
        [branchId, String(dto.name).trim(), dto.isActive ?? true],
      )).rows[0];
      await this.hrAudit(client, user, branchId, ip, 'hr.department.create', 'department', row.departmentId, {
        after: { name: String(dto.name).trim(), is_active: dto.isActive ?? true },
      });
      return row;
    });
  }
  async updateDepartment(id: number, dto: any, branchId: number, user: AuthUser, ip: string) {
    return this.db.transaction(async (client) => {
      const before = await this.requireBranchRow(client,
        'SELECT * FROM departments WHERE department_id = $1 AND branch_id = $2 FOR UPDATE',
        [id, branchId], 'الإدارة');
      await client.query(
        `UPDATE departments SET name = COALESCE($2, name), is_active = COALESCE($3, is_active) WHERE department_id = $1`,
        [id, dto.name ?? null, dto.isActive ?? null],
      );
      const after = { name: dto.name ?? before.name, is_active: dto.isActive ?? before.is_active };
      await this.hrAudit(client, user, branchId, ip, 'hr.department.update', 'department', id, {
        before: { name: before.name, is_active: before.is_active },
        after,
        diff: this.auditDiff(before, after, ['name', 'is_active']),
      });
      return { departmentId: id };
    });
  }
  async removeDepartment(id: number, branchId: number, user: AuthUser, ip: string) {
    await assertDeletionAllowed(this.db, 'hrDepartments');
    return this.db.transaction(async (client) => {
      const before = await this.requireBranchRow(client,
        'SELECT * FROM departments WHERE department_id = $1 AND branch_id = $2 FOR UPDATE',
        [id, branchId], 'الإدارة');
      const used = await client.query<any>(`SELECT count(*)::int AS n FROM employees WHERE department_id = $1`, [id]);
      if (Number(used.rows[0]?.n ?? 0) > 0) throw new BadRequestException('لا يمكن حذف إدارة بها موظفون');
      await client.query(`DELETE FROM departments WHERE department_id = $1`, [id]);
      await this.hrAudit(client, user, branchId, ip, 'hr.department.delete', 'department', id, {
        before: { name: before.name, is_active: before.is_active },
      });
      return { departmentId: id, deleted: true };
    });
  }

  // ---------------------------------------------------------------- employees
  async listEmployees(branchId: number, search?: string) {
    const like = `%${search?.trim() ?? ''}%`;
    return this.db.query<any>(
      `SELECT e.employee_id AS "employeeId", e.code, e.name, e.branch_id AS "branchId", b.name AS "branchName",
              e.department_id AS "departmentId", d.name AS "departmentName", e.job_title AS "jobTitle",
              e.national_id AS "nationalId", e.phone, e.mobile, e.hire_date AS "hireDate",
              e.basic_salary AS "basicSalary", e.allowances, e.deductions,
              e.work_days_mask AS "workDaysMask", e.user_id AS "userId", e.is_active AS "isActive",
              EXISTS (SELECT 1 FROM attendances a WHERE a.employee_id = e.employee_id
                      AND a.work_date = CURRENT_DATE AND a.status = 1) AS "todayAttendance",
              (SELECT COALESCE(sum(x.amount - x.deducted_amount),0) FROM employee_advances x
                WHERE x.employee_id = e.employee_id AND x.status = 1) AS "advanceBalance",
              e.created_at AS "createdAt"
         FROM employees e
         LEFT JOIN departments d ON d.department_id = e.department_id
         LEFT JOIN branches b ON b.branch_id = e.branch_id
        WHERE ($1::int = 0 OR e.branch_id = $1)
          AND ($2::text = '' OR e.name ILIKE $3 OR e.code ILIKE $3 OR e.mobile ILIKE $3)
        ORDER BY e.name`,
      [branchId, search?.trim() ?? '', like],
    );
  }
  async getEmployee(id: number) {
    const row = await this.db.one<any>(
      `SELECT e.employee_id AS "employeeId", e.code, e.name, e.branch_id AS "branchId", b.name AS "branchName",
              e.department_id AS "departmentId", d.name AS "departmentName", e.job_title AS "jobTitle",
              e.national_id AS "nationalId", e.phone, e.mobile, e.address,
              e.hire_date AS "hireDate", e.birth_date AS "birthDate",
              e.basic_salary AS "basicSalary", e.allowances, e.deductions,
              e.work_days_mask AS "workDaysMask", e.user_id AS "userId", e.is_active AS "isActive", e.notes
         FROM employees e
         LEFT JOIN departments d ON d.department_id = e.department_id
         LEFT JOIN branches b ON b.branch_id = e.branch_id
        WHERE e.employee_id = $1`,
      [id],
    );
    if (!row) throw new BadRequestException('الموظف غير موجود');
    return row;
  }
  async createEmployee(dto: any, branchId: number, user: AuthUser, ip: string) {
    if (!String(dto.name ?? '').trim()) throw new BadRequestException('اسم الموظف مطلوب');
    return this.db.transaction(async (client) => {
      if (dto.departmentId) {
        await this.requireBranchRow(client,
          'SELECT department_id FROM departments WHERE department_id = $1::int AND branch_id = $2::int',
          [Number(dto.departmentId), branchId], 'الإدارة');
      }
      const row = (await client.query<any>(
        `INSERT INTO employees (code, name, branch_id, department_id, job_title, national_id, phone, mobile,
                                address, hire_date, birth_date, basic_salary, allowances, deductions,
                                work_days_mask, user_id, is_active, notes)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::date,$11::date,$12,$13,$14,$15,$16,$17,$18)
         RETURNING employee_id AS "employeeId"`,
        [dto.code ?? null, String(dto.name).trim(), branchId, dto.departmentId ?? null,
         dto.jobTitle ?? null, dto.nationalId ?? null, dto.phone ?? null, dto.mobile ?? null,
         dto.address ?? null, dto.hireDate ?? null, dto.birthDate ?? null,
         dto.basicSalary ?? 0, dto.allowances ?? 0, dto.deductions ?? 0,
         dto.workDaysMask ?? 31, dto.userId ?? null, dto.isActive ?? true, dto.notes ?? null],
      )).rows[0];
      await this.hrAudit(client, user, branchId, ip, 'hr.employee.create', 'employee', row.employeeId, {
        after: {
          code: dto.code ?? null, name: String(dto.name).trim(), department_id: dto.departmentId ?? null,
          job_title: dto.jobTitle ?? null, basic_salary: dto.basicSalary ?? 0,
          allowances: dto.allowances ?? 0, deductions: dto.deductions ?? 0, is_active: dto.isActive ?? true,
        },
      });
      return row;
    });
  }
  async updateEmployee(id: number, dto: any, branchId: number, user: AuthUser, ip: string) {
    return this.db.transaction(async (client) => {
      const before = await this.requireBranchRow(client,
        'SELECT * FROM employees WHERE employee_id = $1 AND branch_id = $2 FOR UPDATE',
        [id, branchId], 'الموظف');
      if (dto.departmentId) {
        await this.requireBranchRow(client,
          'SELECT department_id FROM departments WHERE department_id = $1::int AND branch_id = $2::int',
          [Number(dto.departmentId), branchId], 'الإدارة');
      }
      await client.query(
        `UPDATE employees SET name = COALESCE($2, name), code = COALESCE($3, code),
                department_id = COALESCE($4, department_id), job_title = COALESCE($5, job_title),
                national_id = COALESCE($6, national_id), phone = COALESCE($7, phone),
                mobile = COALESCE($8, mobile), address = COALESCE($9, address),
                hire_date = COALESCE($10::date, hire_date), birth_date = COALESCE($11::date, birth_date),
                basic_salary = COALESCE($12, basic_salary), allowances = COALESCE($13, allowances),
                deductions = COALESCE($14, deductions), work_days_mask = COALESCE($15, work_days_mask),
                user_id = COALESCE($16, user_id), is_active = COALESCE($17, is_active),
                notes = COALESCE($18, notes)
          WHERE employee_id = $1`,
        [id, dto.name ?? null, dto.code ?? null, dto.departmentId ?? null, dto.jobTitle ?? null,
         dto.nationalId ?? null, dto.phone ?? null, dto.mobile ?? null, dto.address ?? null,
         dto.hireDate ?? null, dto.birthDate ?? null, dto.basicSalary ?? null, dto.allowances ?? null,
         dto.deductions ?? null, dto.workDaysMask ?? null, dto.userId ?? null,
         dto.isActive ?? null, dto.notes ?? null],
      );
      const after = {
        name: dto.name ?? before.name, code: dto.code ?? before.code,
        department_id: dto.departmentId ?? before.department_id, job_title: dto.jobTitle ?? before.job_title,
        basic_salary: dto.basicSalary ?? before.basic_salary, allowances: dto.allowances ?? before.allowances,
        deductions: dto.deductions ?? before.deductions, work_days_mask: dto.workDaysMask ?? before.work_days_mask,
        user_id: dto.userId ?? before.user_id, is_active: dto.isActive ?? before.is_active,
        hire_date: dto.hireDate ?? before.hire_date,
      };
      await this.hrAudit(client, user, branchId, ip, 'hr.employee.update', 'employee', id, {
        diff: this.auditDiff(before, after,
          ['name', 'code', 'department_id', 'job_title', 'basic_salary', 'allowances', 'deductions', 'work_days_mask', 'user_id', 'is_active', 'hire_date']),
      });
      return { employeeId: id };
    });
  }

  // ---------------------------------------------------------------- salary components
  async listComponents() {
    return this.db.query<any>(
      `SELECT component_id AS "componentId", name, component_type AS "componentType",
              calc_type AS "calcType", amount, is_active AS "isActive", notes,
              (SELECT count(*)::int FROM employee_salary_components c
                WHERE c.component_id = salary_components.component_id) AS "employeeCount"
         FROM salary_components ORDER BY component_type, name`,
    );
  }
  async createComponent(dto: any, branchId: number, user: AuthUser, ip: string) {
    if (!String(dto.name ?? '').trim()) throw new BadRequestException('اسم المكوّن مطلوب');
    const type = Number(dto.componentType ?? 1);
    if (![1, 2, 3].includes(type)) throw new BadRequestException('نوع المكوّن غير صحيح');
    const calc = Number(dto.calcType ?? 1);
    if (![1, 2].includes(calc)) throw new BadRequestException('طريقة الحساب غير صحيحة');
    return this.db.transaction(async (client) => {
      const row = (await client.query<any>(
        `INSERT INTO salary_components (name, component_type, calc_type, amount, is_active, notes)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING component_id AS "componentId"`,
        [String(dto.name).trim(), type, calc, dto.amount ?? 0, dto.isActive ?? true, dto.notes ?? null],
      )).rows[0];
      await this.hrAudit(client, user, branchId, ip, 'hr.salary_component.create', 'salary_component', row.componentId, {
        after: { name: String(dto.name).trim(), component_type: type, calc_type: calc, amount: dto.amount ?? 0, is_active: dto.isActive ?? true },
      });
      return row;
    });
  }
  async updateComponent(id: number, dto: any, branchId: number, user: AuthUser, ip: string) {
    return this.db.transaction(async (client) => {
      const before = (await client.query<any>(
        'SELECT * FROM salary_components WHERE component_id = $1 FOR UPDATE', [id],
      )).rows[0];
      if (!before) throw new BadRequestException('المكوّن غير موجود');
      await client.query(
        `UPDATE salary_components SET name = COALESCE($2, name), component_type = COALESCE($3, component_type),
                calc_type = COALESCE($4, calc_type), amount = COALESCE($5, amount),
                is_active = COALESCE($6, is_active), notes = COALESCE($7, notes)
          WHERE component_id = $1`,
        [id, dto.name ?? null, dto.componentType ?? null, dto.calcType ?? null,
         dto.amount ?? null, dto.isActive ?? null, dto.notes ?? null],
      );
      const after = {
        name: dto.name ?? before.name, component_type: dto.componentType ?? before.component_type,
        calc_type: dto.calcType ?? before.calc_type, amount: dto.amount ?? before.amount,
        is_active: dto.isActive ?? before.is_active,
      };
      await this.hrAudit(client, user, branchId, ip, 'hr.salary_component.update', 'salary_component', id, {
        diff: this.auditDiff(before, after, ['name', 'component_type', 'calc_type', 'amount', 'is_active']),
      });
      return { componentId: id };
    });
  }
  async removeComponent(id: number, branchId: number, user: AuthUser, ip: string) {
    await assertDeletionAllowed(this.db, 'hrComponents');
    return this.db.transaction(async (client) => {
      const before = (await client.query<any>(
        'SELECT * FROM salary_components WHERE component_id = $1 FOR UPDATE', [id],
      )).rows[0];
      if (!before) throw new BadRequestException('المكوّن غير موجود');
      await client.query(`DELETE FROM salary_components WHERE component_id = $1`, [id]);
      await this.hrAudit(client, user, branchId, ip, 'hr.salary_component.delete', 'salary_component', id, {
        before: { name: before.name, component_type: before.component_type, calc_type: before.calc_type, amount: before.amount, is_active: before.is_active },
      });
      return { componentId: id, deleted: true };
    });
  }
  async listEmployeeComponents(employeeId: number) {
    return this.db.query<any>(
      `SELECT c.component_id AS "componentId", c.name, c.component_type AS "componentType",
              c.calc_type AS "calcType", c.amount AS "baseAmount",
              ec.amount_override AS "amountOverride", COALESCE(ec.is_active, false) AS "assigned"
         FROM salary_components c
         LEFT JOIN employee_salary_components ec
                ON ec.component_id = c.component_id AND ec.employee_id = $1
        WHERE c.is_active = true
        ORDER BY c.component_type, c.name`,
      [employeeId],
    );
  }
  async setEmployeeComponents(employeeId: number, dto: any, branchId: number, user: AuthUser, ip: string) {
    const rows: any[] = Array.isArray(dto?.components) ? dto.components : [];
    await this.db.transaction(async (client) => {
      // DAA-21: the employee must belong to the caller's branch.
      await this.requireBranchRow(client,
        'SELECT employee_id FROM employees WHERE employee_id = $1 AND branch_id = $2 FOR UPDATE',
        [employeeId, branchId], 'الموظف');
      const before = (await client.query<any>(
        'SELECT component_id, amount_override, is_active FROM employee_salary_components WHERE employee_id = $1 ORDER BY component_id',
        [employeeId],
      )).rows;
      await client.query(`DELETE FROM employee_salary_components WHERE employee_id = $1`, [employeeId]);
      for (const row of rows) {
        if (!row?.componentId) continue;
        await client.query(
          `INSERT INTO employee_salary_components (employee_id, component_id, amount_override, is_active)
           VALUES ($1::int,$2::int,$3::numeric,$4::boolean)
           ON CONFLICT (employee_id, component_id)
           DO UPDATE SET amount_override = EXCLUDED.amount_override, is_active = EXCLUDED.is_active`,
          [employeeId, Number(row.componentId), row.amountOverride ?? null, row.assigned !== false],
        );
      }
      await this.hrAudit(client, user, branchId, ip, 'hr.employee_components.set', 'employee', employeeId, {
        before: { assignments: before.map((r: any) => ({ component_id: r.component_id, amount_override: r.amount_override, is_active: r.is_active })) },
        after: {
          assignments: rows.filter((r: any) => r?.componentId).map((r: any) => ({
            component_id: Number(r.componentId), amount_override: r.amountOverride ?? null, is_active: r.assigned !== false,
          })),
        },
      });
    });
    return { employeeId, saved: rows.length };
  }

  // ---------------------------------------------------------------- attendance
  async listAttendance(params: { branchId: number; employeeId?: number; from?: string; to?: string }) {
    return this.db.query<any>(
      `SELECT a.attendance_id AS "attendanceId", a.employee_id AS "employeeId", e.name AS "employeeName",
              a.work_date AS "workDate", a.check_in AS "checkIn", a.check_out AS "checkOut",
              a.status, a.overtime_minutes AS "overtimeMinutes", a.late_minutes AS "lateMinutes", a.notes
         FROM attendances a JOIN employees e ON e.employee_id = a.employee_id
        WHERE ($1::int = 0 OR a.branch_id = $1)
          AND ($2::int = 0 OR a.employee_id = $2)
          AND ($3::date IS NULL OR a.work_date >= $3::date)
          AND ($4::date IS NULL OR a.work_date <= $4::date)
        ORDER BY a.work_date DESC, e.name`,
      [params.branchId, params.employeeId ?? 0, params.from ?? null, params.to ?? null],
    );
  }
  private async upsertAttendanceRow(client: PoolClient, dto: any, branchId: number) {
    const existing = await client.query<any>(
      `SELECT * FROM attendances WHERE employee_id = $1 AND work_date = $2::date FOR UPDATE`,
      [Number(dto.employeeId), dto.workDate],
    );
    const values = [
      dto.status ?? 1, dto.overtimeMinutes ?? 0, dto.lateMinutes ?? 0,
      dto.notes ?? null, dto.checkIn ?? null, dto.checkOut ?? null,
    ];
    const snapshot = (r: any) => r ? {
      status: r.status, overtime_minutes: r.overtime_minutes, late_minutes: r.late_minutes,
      check_in: r.check_in, check_out: r.check_out,
    } : null;
    if (existing.rows.length) {
      const before = snapshot(existing.rows[0]);
      await client.query(
        `UPDATE attendances SET status = $2, overtime_minutes = $3, late_minutes = $4, notes = $5,
                check_in = COALESCE($6::timestamptz, check_in),
                check_out = COALESCE($7::timestamptz, check_out)
          WHERE attendance_id = $1`,
        [existing.rows[0].attendance_id, ...values],
      );
      return { attendanceId: Number(existing.rows[0].attendance_id), updated: true, before };
    }
    const row = await client.query<any>(
      `INSERT INTO attendances (employee_id, branch_id, work_date, status, overtime_minutes, late_minutes,
                                notes, check_in, check_out)
       VALUES ($1,$2,$3::date,$4,$5,$6,$7,$8::timestamptz,$9::timestamptz)
       RETURNING attendance_id`,
      [Number(dto.employeeId), branchId, dto.workDate, ...values],
    );
    return { attendanceId: Number(row.rows[0].attendance_id), updated: false, before: null };
  }
  async upsertAttendance(dto: any, branchId: number, user: AuthUser, ip: string) {
    if (!dto.employeeId) throw new BadRequestException('الموظف مطلوب');
    if (!dto.workDate) throw new BadRequestException('تاريخ اليوم مطلوب');
    return this.db.transaction(async (client) => {
      // DAA-21: the employee must belong to the caller's branch.
      await this.requireBranchRow(client,
        'SELECT employee_id FROM employees WHERE employee_id = $1::int AND branch_id = $2::int',
        [Number(dto.employeeId), branchId], 'الموظف');
      const saved = await this.upsertAttendanceRow(client, dto, branchId);
      await this.hrAudit(client, user, branchId, ip, 'hr.attendance.upsert', 'attendance', saved.attendanceId, {
        before: saved.before,
        after: {
          employee_id: Number(dto.employeeId), work_date: dto.workDate, status: dto.status ?? 1,
          overtime_minutes: dto.overtimeMinutes ?? 0, late_minutes: dto.lateMinutes ?? 0,
        },
        updated_existing: saved.updated,
      });
      return { attendanceId: saved.attendanceId, updated: saved.updated };
    });
  }

  /** Imports a fingerprint / Excel CSV export.
   *  DAA-21: rows for employees of OTHER branches are rejected per-row
   *  (reported in errors, never written); one batch audit event records the
   *  outcome inside the same transaction as the import itself. */
  async importAttendance(dto: any, branchId: number, user: AuthUser, ip: string) {
    const rows: Record<string, any>[] = Array.isArray(dto?.rows)
      ? dto.rows
      : parseCsv(String(dto?.csv ?? ''));
    if (!rows.length) throw new BadRequestException('لا توجد صفوف للاستيراد');

    const employees = await this.db.query<any>(
      `SELECT employee_id AS "employeeId", code, name, branch_id AS "branchId" FROM employees WHERE is_active = true`,
    );
    const byCode = new Map<string, any>();
    const byId = new Map<number, any>();
    for (const employee of employees) {
      if (employee.code) byCode.set(String(employee.code).trim().toLowerCase(), employee);
      byId.set(Number(employee.employeeId), employee);
    }

    let imported = 0;
    const errors: string[] = [];
    await this.db.transaction(async (client) => {
      for (let index = 0; index < rows.length; index += 1) {
        const raw = rows[index];
        const code = String(pick(raw, ['code', 'employee_code', 'employeecode', 'كود', 'الكود']) ?? '').trim();
        const idCell = String(pick(raw, ['employeeid', 'employee_id', 'id', 'الرقم']) ?? '').trim();
        const employee = (idCell && byId.get(Number(idCell))) || (code && byCode.get(code.toLowerCase()));
        const workDate = pick(raw, ['date', 'work_date', 'workdate', 'day', 'التاريخ']);
        if (!employee) { errors.push(`صف ${index + 2}: موظف غير معروف (${code || idCell || '—'})`); continue; }
        if (Number(employee.branchId) !== Number(branchId)) {
          errors.push(`صف ${index + 2}: الموظف تابع لفرع آخر (${code || idCell || employee.name})`);
          continue;
        }
        if (!workDate) { errors.push(`صف ${index + 2}: التاريخ مفقود`); continue; }

        const statusCell = pick(raw, ['status', 'state', 'الحالة', 'حالة']);
        const statusKey = String(statusCell).trim().toLowerCase();
        const status = STATUS_LABEL[statusKey] ?? STATUS_LABEL[String(statusCell).trim()] ?? 1;
        const time = (value: string) => {
          if (!value) return null;
          if (/^\d{2}:\d{2}(:\d{2})?$/.test(value)) return `${workDate}T${value.length === 5 ? `${value}:00` : value}`;
          return value;
        };
        try {
          const saved = await this.upsertAttendanceRow(client, {
            employeeId: employee.employeeId,
            workDate,
            status,
            overtimeMinutes: Number(pick(raw, ['overtime', 'overtime_minutes', 'overtimeminutes', 'إضافي']) || 0),
            lateMinutes: Number(pick(raw, ['late', 'late_minutes', 'lateminutes', 'تأخير']) || 0),
            checkIn: time(pick(raw, ['check_in', 'checkin', 'in', 'الحضور'])),
            checkOut: time(pick(raw, ['check_out', 'checkout', 'out', 'الانصراف'])),
            notes: pick(raw, ['notes', 'note', 'ملاحظات']) || null,
          }, branchId);
          if (saved.attendanceId) imported += 1;
        } catch (error: any) {
          errors.push(`صف ${index + 2}: ${error?.message ?? 'خطأ غير معروف'}`);
        }
      }
      await this.hrAudit(client, user, branchId, ip, 'hr.attendance.import', 'attendance', '', {
        batch: { total_rows: rows.length, imported, skipped: rows.length - imported, error_count: errors.length },
        errors: errors.slice(0, 20),
      });
    });
    return { imported, skipped: rows.length - imported, errors };
  }

  // ---------------------------------------------------------------- leave requests
  async listLeaves(params: { branchId: number; employeeId?: number; status?: number }) {
    return this.db.query<any>(
      `SELECT l.leave_request_id AS "leaveId", l.employee_id AS "employeeId", e.name AS "employeeName",
              l.leave_type AS "leaveType", l.start_date AS "startDate", l.end_date AS "endDate",
              l.days, l.status, l.notes, l.created_at AS "createdAt"
         FROM leave_requests l JOIN employees e ON e.employee_id = l.employee_id
        WHERE ($1::int = 0 OR e.branch_id = $1)
          AND ($2::int = 0 OR l.employee_id = $2)
          AND ($3::int = 0 OR l.status = $3)
        ORDER BY l.created_at DESC`,
      [params.branchId, params.employeeId ?? 0, params.status ?? 0],
    );
  }
  async createLeave(dto: any, user: AuthUser, branchId: number, ip: string) {
    if (!dto.employeeId || !dto.startDate || !dto.endDate) {
      throw new BadRequestException('الموظف وتاريخ البداية والنهاية مطلوبون');
    }
    const start = new Date(`${dto.startDate}T00:00:00Z`);
    const end = new Date(`${dto.endDate}T00:00:00Z`);
    const days = dto.days ?? Math.max(1, Math.round((end.getTime() - start.getTime()) / 86400000) + 1);
    return this.db.transaction(async (client) => {
      await this.requireBranchRow(client,
        'SELECT employee_id FROM employees WHERE employee_id = $1::int AND branch_id = $2::int',
        [Number(dto.employeeId), branchId], 'الموظف');
      const row = (await client.query<any>(
        `INSERT INTO leave_requests (employee_id, leave_type, start_date, end_date, days, status, notes, created_by)
         VALUES ($1,$2,$3::date,$4::date,$5,$6,$7,$8) RETURNING leave_request_id AS "leaveId"`,
        [dto.employeeId, dto.leaveType ?? 1, dto.startDate, dto.endDate, days, dto.status ?? 1, dto.notes ?? null, user.userId],
      )).rows[0];
      await this.hrAudit(client, user, branchId, ip, 'hr.leave.create', 'leave_request', row.leaveId, {
        after: {
          employee_id: Number(dto.employeeId), leave_type: dto.leaveType ?? 1,
          start_date: dto.startDate, end_date: dto.endDate, days, status: dto.status ?? 1,
        },
      });
      return { ...row, days };
    });
  }
  async updateLeaveStatus(id: number, status: number, branchId: number, user: AuthUser, ip: string) {
    if (![1, 2, 3].includes(Number(status))) throw new BadRequestException('حالة الإجازة غير صحيحة');
    return this.db.transaction(async (client) => {
      const before = await this.requireBranchRow(client,
        `SELECT l.leave_request_id, l.status, e.branch_id AS employee_branch_id
           FROM leave_requests l JOIN employees e ON e.employee_id = l.employee_id
          WHERE l.leave_request_id = $1 AND e.branch_id = $2 FOR UPDATE OF l`,
        [id, branchId], 'طلب الإجازة');
      if (Number(before.status) === Number(status)) return { leaveId: id, status, unchanged: true };
      await client.query(`UPDATE leave_requests SET status = $2 WHERE leave_request_id = $1`, [id, status]);
      await this.hrAudit(client, user, branchId, ip, 'hr.leave.status', 'leave_request', id, {
        before: { status: Number(before.status) },
        after: { status: Number(status) },
      });
      return { leaveId: id, status };
    });
  }

  // ---------------------------------------------------------------- advances
  async listAdvances(params: { branchId: number; employeeId?: number; status?: number }) {
    return this.db.query<any>(
      `SELECT a.advance_id AS "advanceId", a.employee_id AS "employeeId", e.name AS "employeeName",
              a.advance_date AS "advanceDate", a.amount, a.monthly_deduction AS "monthlyDeduction",
              a.deducted_amount AS "deductedAmount", (a.amount - a.deducted_amount) AS "remaining",
              a.status, a.notes, a.gl_journal_id AS "glJournalId", a.created_at AS "createdAt"
         FROM employee_advances a JOIN employees e ON e.employee_id = a.employee_id
        WHERE ($1::int = 0 OR a.branch_id = $1)
          AND ($2::int = 0 OR a.employee_id = $2)
          AND ($3::int = 0 OR a.status = $3)
        ORDER BY a.advance_date DESC, a.advance_id DESC`,
      [params.branchId, params.employeeId ?? 0, params.status ?? 0],
    );
  }
  async createAdvance(dto: any, user: AuthUser, branchId: number, ip: string) {
    const amount = round2(Number(dto.amount ?? 0));
    if (!dto.employeeId || amount <= 0) throw new BadRequestException('الموظف والمبلغ مطلوبان');
    const monthly = round2(Number(dto.monthlyDeduction ?? 0));
    if (monthly < 0) throw new BadRequestException('الخصم الشهري غير صحيح');
    return this.db.transaction(async (client) => {
      await this.requireBranchRow(client,
        'SELECT employee_id FROM employees WHERE employee_id = $1::int AND branch_id = $2::int',
        [Number(dto.employeeId), branchId], 'الموظف');
      const row = (await client.query<any>(
        `INSERT INTO employee_advances (employee_id, branch_id, advance_date, amount, monthly_deduction, notes, created_by)
         VALUES ($1,$2,COALESCE($3::date,CURRENT_DATE),$4,$5,$6,$7)
         RETURNING advance_id AS "advanceId"`,
        [dto.employeeId, branchId, dto.advanceDate ?? null, amount, monthly, dto.notes ?? null, user.userId],
      )).rows[0];
      await this.hrAudit(client, user, branchId, ip, 'hr.advance.create', 'employee_advance', row.advanceId, {
        after: { employee_id: Number(dto.employeeId), amount, monthly_deduction: monthly, advance_date: dto.advanceDate ?? null },
      });
      return row;
    });
  }
  /** Pays the advance out of a cash account (Dr Employee Advances / Cr Cash). */
  async payAdvance(id: number, dto: any, user: AuthUser, branchId: number, ip: string) {
    const cashAccountId = Number(dto?.cashAccountId);
    if (!cashAccountId) throw new BadRequestException('اختر صندوق الصرف');
    return this.db.transaction(async (client) => {
      const { rows } = await client.query<any>(
        `SELECT advance_id, employee_id, branch_id, amount, gl_journal_id, status, advance_date
           FROM employee_advances WHERE advance_id = $1::bigint FOR UPDATE`,
        [id],
      );
      if (!rows.length) throw new BadRequestException('السلفة غير موجودة');
      const advance = rows[0];
      if (Number(advance.branch_id) !== Number(branchId)) {
        throw new BadRequestException('السلفة غير موجودة في الفرع الحالي');
      }
      if (Number(advance.status) !== 1) throw new BadRequestException('السلفة ليست مفتوحة');
      if (advance.gl_journal_id) throw new BadRequestException('تم صرف السلفة بالفعل');
      // DAA-22 gate: the chosen drawer must be an ACTIVE account of the
      // ADVANCE's branch — cashAccountGlId resolves GL links but never
      // checked branch ownership, so a cross-branch drawer could be debited.
      const drawer = await client.query<any>(
        `SELECT cash_account_id FROM cash_accounts
          WHERE cash_account_id = $1::int AND branch_id = $2::int AND is_active = true FOR UPDATE`,
        [cashAccountId, Number(advance.branch_id)],
      );
      if (!drawer.rows.length) {
        throw new BadRequestException('صندوق الصرف المختار غير موجود أو غير نشط في فرع السلفة');
      }
      const advanceAccount = await requireMapping(client, 'EMPLOYEE_ADVANCE', 'سلف الموظفين');
      const cashGl = await cashAccountGlId(client, cashAccountId);
      if (!cashGl) throw new BadRequestException('صندوق الصرف غير مربوط بحساب محاسبي');
      const journalId = await postJournal(client, {
        branchId: Number(advance.branch_id),
        journalDate: advance.advance_date,
        description: `صرف سلفة موظف #${advance.employee_id}`,
        sourceType: 'employee_advance', sourceId: id, userId: user.userId, autoBalance: true,
        lines: [
          { accountId: advanceAccount.accountId, debit: Number(advance.amount), description: 'سلفة موظف' },
          { accountId: cashGl, credit: Number(advance.amount), description: 'صرف سلفة' },
        ],
      });
      // The journal's branch comes from the current branch, so pass it explicitly.
      await client.query(
        `UPDATE employee_advances SET cash_account_id = $2, gl_journal_id = $3 WHERE advance_id = $1`,
        [id, cashAccountId, journalId],
      );
      // DAA-22 — mirror the GL cash credit with ONE operational drawer
      // transaction in the same transaction (never a second journal): the
      // drawer balance (cash_transactions) must move with the ledger or the
      // expected-cash figure diverges by the advance amount. Mirrors the
      // payPayroll pattern; date matches the journal (advance_date).
      const mirror = await client.query<{ cash_transaction_id: number }>(
        `INSERT INTO cash_transactions (branch_id, cash_account_id, direction, amount, transaction_date, description, created_by)
         VALUES ($1,$2,2,$3,$4::date,$5,$6) RETURNING cash_transaction_id`,
        [Number(advance.branch_id), cashAccountId, Number(advance.amount), advance.advance_date,
          `صرف سلفة #${id} — موظف #${advance.employee_id}`, user.userId],
      );
      const cashTransactionId = Number(mirror.rows[0].cash_transaction_id);
      await this.hrAudit(client, user, branchId, ip, 'hr.advance.pay', 'employee_advance', id, {
        after: { amount: Number(advance.amount), cash_account_id: cashAccountId, gl_journal_id: journalId, cash_transaction_id: cashTransactionId },
      });
      return { advanceId: id, journalId, paid: true, cashTransactionId };
    });
  }
  async cancelAdvance(id: number, branchId: number, user: AuthUser, ip: string) {
    await assertDeletionAllowed(this.db, 'hrAdvances');
    return this.db.transaction(async (client) => {
      const row = await this.requireBranchRow(client,
        `SELECT advance_id, deducted_amount, gl_journal_id, status, amount
           FROM employee_advances WHERE advance_id = $1 AND branch_id = $2 FOR UPDATE`,
        [id, branchId], 'السلفة');
      if (Number(row.deducted_amount) > 0) throw new BadRequestException('لا يمكن إلغاء سلفة بدأ خصمها');
      if (row.gl_journal_id) throw new BadRequestException('لا يمكن إلغاء سلفة مصروفة — اعمل قيد عكسي');
      await client.query(`UPDATE employee_advances SET status = 3 WHERE advance_id = $1`, [id]);
      await this.hrAudit(client, user, branchId, ip, 'hr.advance.cancel', 'employee_advance', id, {
        before: { status: Number(row.status), amount: Number(row.amount) },
        after: { status: 3 },
      });
      return { advanceId: id, status: 3 };
    });
  }

  // ---------------------------------------------------------------- salaries
  async listSalaryPays(params: { branchId: number; employeeId?: number; month?: string }) {
    const period = params.month ? (params.month.length === 7 ? `${params.month}-01` : params.month) : null;
    return this.db.query<any>(
      `SELECT s.salary_pay_id AS "salaryPayId", s.employee_id AS "employeeId", e.name AS "employeeName",
              e.job_title AS "jobTitle", s.period_month AS "periodMonth", s.basic_salary AS "basicSalary",
              s.allowances, s.overtime_amount AS "overtimeAmount", s.deductions, s.bonus,
              s.insurance_employee AS "insuranceEmployee", s.insurance_employer AS "insuranceEmployer",
              s.advance_deduction AS "advanceDeduction", s.gross_pay AS "grossPay",
              s.net_pay AS "netPay", s.status, s.payment_date AS "paymentDate",
              s.gl_journal_id AS "glJournalId", s.payment_journal_id AS "paymentJournalId",
              s.created_at AS "createdAt"
         FROM salary_pays s JOIN employees e ON e.employee_id = s.employee_id
        WHERE ($1::int = 0 OR s.branch_id = $1)
          AND ($2::int = 0 OR s.employee_id = $2)
          AND ($3::date IS NULL OR s.period_month = $3::date)
        ORDER BY s.period_month DESC, e.name`,
      [params.branchId, params.employeeId ?? 0, period],
    );
  }

  async createSalaryPay(dto: any, user: AuthUser, branchId: number, ip: string) {
    // DAA-19 — a manually created salary must carry its accrual journal in the
    // same transaction (mirroring generatePayroll), otherwise payPayroll would
    // debit SALARY_PAYABLE with no prior credit and the expense never records.
    // Status is forced to draft (1): "paid" is reachable only via payPayroll.
    const periodMonth = String(dto.periodMonth ?? '').length === 7
      ? monthStart(String(dto.periodMonth)) : dto.periodMonth;
    const basic = round2(Number(dto.basicSalary ?? 0));
    const allowances = round2(Number(dto.allowances ?? 0));
    const overtime = round2(Number(dto.overtimeAmount ?? 0));
    const bonus = round2(Number(dto.bonus ?? 0));
    const deductions = round2(Number(dto.deductions ?? 0));
    const insEmp = round2(Number(dto.insuranceEmployee ?? 0));
    const insEr = round2(Number(dto.insuranceEmployer ?? 0));
    const advDed = round2(Number(dto.advanceDeduction ?? 0));
    const gross = round2(basic + allowances + overtime + bonus);
    const netPay = round2(gross - deductions - insEmp - advDed);

    return this.db.transaction(async (client) => {
      await this.requireBranchRow(client,
        'SELECT employee_id FROM employees WHERE employee_id = $1::int AND branch_id = $2::int',
        [Number(dto.employeeId), branchId], 'الموظف');
      const inserted = await client.query<{ salary_pay_id: number }>(
        `INSERT INTO salary_pays (employee_id, branch_id, period_month, basic_salary, allowances,
                overtime_amount, deductions, bonus, insurance_employee, insurance_employer,
                advance_deduction, gross_pay, net_pay, status, created_by)
         VALUES ($1,$2,$3::date,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,1,$14)
         RETURNING salary_pay_id`,
        [dto.employeeId, branchId, periodMonth, basic, allowances, overtime, deductions, bonus,
         insEmp, insEr, advDed, dto.grossPay ?? gross, netPay, user.userId],
      );
      const salaryPayId = Number(inserted.rows[0].salary_pay_id);

      let glJournalId: number | null = null;
      if (gross > 0 && netPay > 0) {
        const salaryAccount = await requireMapping(client, 'SALARY_EXPENSE', 'مصروف المرتبات');
        const payableAccount = await requireMapping(client, 'SALARY_PAYABLE', 'مرتبات مستحقة');
        const lines: any[] = [
          { accountId: salaryAccount.accountId, debit: round2(gross + insEr), description: 'استحقاق مرتب يدوي' },
          { accountId: payableAccount.accountId, credit: netPay, description: 'صافي مستحق' },
        ];
        if (deductions > 0) {
          const deductionAccount = await requireMapping(client, 'SALARY_DEDUCTION', 'خصومات وغرامات');
          lines.push({ accountId: deductionAccount.accountId, credit: deductions, description: 'خصومات' });
        }
        if (advDed > 0) {
          const advanceAccount = await requireMapping(client, 'EMPLOYEE_ADVANCE', 'سلف الموظفين');
          lines.push({ accountId: advanceAccount.accountId, credit: advDed, description: 'خصم سلف' });
        }
        if (insEmp + insEr > 0) {
          const insuranceAccount = await requireMapping(client, 'INSURANCE_PAYABLE', 'تأمينات مستحقة');
          lines.push({ accountId: insuranceAccount.accountId, credit: round2(insEmp + insEr), description: 'تأمينات' });
        }
        glJournalId = await postJournal(client, {
          branchId, journalDate: String(periodMonth).slice(0, 10),
          description: `استحقاق مرتب يدوي — ${String(periodMonth).slice(0, 7)}`,
          sourceType: 'salary_pay', sourceId: salaryPayId, userId: user.userId, autoBalance: true,
          lines,
        });
        await client.query('UPDATE salary_pays SET gl_journal_id = $2 WHERE salary_pay_id = $1', [salaryPayId, glJournalId]);
      }

      await this.hrAudit(client, user, branchId, ip, 'hr.salary.create', 'salary_pay', salaryPayId, {
        after: {
          employee_id: Number(dto.employeeId), period_month: String(periodMonth).slice(0, 7),
          gross_pay: dto.grossPay ?? gross, net_pay: netPay, gl_journal_id: glJournalId, status: 1,
        },
      });
      return { salaryPayId, netPay, glJournalId };
    });
  }

  /**
   * Generates the whole month's payroll: components, overtime, unpaid leave,
   * insurance and open advances, then posts the accrual journal.
   */
  async generatePayroll(dto: any, user: AuthUser, branchId: number, ip: string) {
    const period = monthStart(dto?.periodMonth);
    const end = monthEnd(dto?.periodMonth);
    const next = nextMonthStart(dto?.periodMonth);
    const readNumSetting = async (key: string) => Number(await this.db.one<any>(
      `SELECT setting_value FROM app_settings WHERE setting_key = $1::text`,
      [key],
    ).then((row) => row?.setting_value ?? '0').catch(() => 0)) || 0;
    const insuranceEmployeePct = await readNumSetting('InsuranceEmployeePct');
    const insuranceEmployerPct = await readNumSetting('InsuranceEmployerPct');
    // تأمينات متقدمة (D6): نطاق الأجر التأميني — 0 = بلا حد.
    const insurableMin = await readNumSetting('InsuranceInsurableMin');
    const insurableMax = await readNumSetting('InsuranceInsurableMax');

    return this.db.transaction(async (client) => {
      const employees = await client.query<any>(
        `SELECT employee_id AS "employeeId", branch_id AS "branchId", name, basic_salary AS "basicSalary",
                allowances, deductions
           FROM employees
          WHERE is_active = true AND ($1::int = 0 OR branch_id = $1::int)
          ORDER BY employee_id`,
        [branchId],
      );
      if (!employees.rows.length) throw new BadRequestException('لا يوجد موظفون نشطون');

      const assignments = await client.query<any>(
        `SELECT ec.employee_id AS "employeeId", c.component_id AS "componentId", c.name,
                c.component_type AS "componentType", c.calc_type AS "calcType",
                COALESCE(ec.amount_override, c.amount) AS amount
           FROM employee_salary_components ec
           JOIN salary_components c ON c.component_id = ec.component_id
          WHERE ec.is_active = true AND c.is_active = true`,
      );
      const byEmployee = new Map<number, any[]>();
      for (const row of assignments.rows) {
        const key = Number(row.employeeId);
        if (!byEmployee.has(key)) byEmployee.set(key, []);
        byEmployee.get(key)!.push(row);
      }

      const attendance = await client.query<any>(
        `SELECT employee_id AS "employeeId", COALESCE(sum(overtime_minutes),0)::int AS "overtimeMinutes"
           FROM attendances
          WHERE work_date >= $1::date AND work_date < $2::date
          GROUP BY employee_id`,
        [period, next],
      );
      const overtimeByEmployee = new Map<number, number>(
        attendance.rows.map((row) => [Number(row.employeeId), Number(row.overtimeMinutes ?? 0)]),
      );

      const leaves = await client.query<any>(
        `SELECT employee_id AS "employeeId",
                COALESCE(sum((LEAST(end_date, $2::date) - GREATEST(start_date, $1::date)) + 1),0)::numeric AS days
           FROM leave_requests
          WHERE leave_type = 3 AND status = 2
            AND start_date <= $2::date AND end_date >= $1::date
          GROUP BY employee_id`,
        [period, end],
      );
      const unpaidByEmployee = new Map<number, number>(
        leaves.rows.map((row) => [Number(row.employeeId), Number(row.days ?? 0)]),
      );

      const salaryAccount = await requireMapping(client, 'SALARY_EXPENSE', 'مصروف المرتبات');
      const payableAccount = await requireMapping(client, 'SALARY_PAYABLE', 'مرتبات مستحقة');
      const advanceAccount = await requireMapping(client, 'EMPLOYEE_ADVANCE', 'سلف الموظفين');
      const insuranceAccount = await requireMapping(client, 'INSURANCE_PAYABLE', 'تأمينات مستحقة');
      const deductionAccount = await requireMapping(client, 'SALARY_DEDUCTION', 'خصومات وغرامات');

      let generated = 0;
      let skipped = 0;
      let zeroSalary = 0;
      let totalGross = 0;
      let totalNet = 0;

      for (const employee of employees.rows) {
        const employeeId = Number(employee.employeeId);
        const existing = await client.query<any>(
          `SELECT salary_pay_id, status, gl_journal_id FROM salary_pays
            WHERE employee_id = $1::int AND period_month = $2::date FOR UPDATE`,
          [employeeId, period],
        );
        if (existing.rows.length && Number(existing.rows[0].status) === 2) {
          skipped += 1;
          continue;
        }

        const basic = round2(Number(employee.basicSalary ?? 0));
        const lines: { componentId: number | null; name: string; lineType: number; amount: number }[] = [];
        let allowances = 0;
        let deductions = 0;
        for (const component of byEmployee.get(employeeId) ?? []) {
          const value = Number(component.calcType) === 2
            ? round2(basic * Number(component.amount ?? 0) / 100)
            : round2(Number(component.amount ?? 0));
          if (Number(component.componentType) === 1) {
            allowances = round2(allowances + value);
            lines.push({ componentId: Number(component.componentId), name: String(component.name), lineType: 1, amount: value });
          } else if (Number(component.componentType) === 2) {
            deductions = round2(deductions + value);
            lines.push({ componentId: Number(component.componentId), name: String(component.name), lineType: 2, amount: value });
          }
        }
        // The employee's own fixed allowances/deductions stay in the total.
        allowances = round2(allowances + Number(employee.allowances ?? 0));
        deductions = round2(deductions + Number(employee.deductions ?? 0));

        // D11: late-arrival deduction from the «نسب الخصم على التأخير» tiers
        // (max late minutes recorded in the period × day wage × tier percent).
        const dayWage = round2(basic / 30);
        const lateMax = await client.query<any>(
          `SELECT COALESCE(max(late_minutes), 0)::int AS m FROM attendances
            WHERE employee_id = $1::int AND work_date >= $2::date AND work_date < $3::date`,
          [employeeId, period, next],
        );
        const lateMinutes = Number(lateMax.rows[0]?.m ?? 0);
        const tiers = await client.query<any>(
          'SELECT from_minutes, to_minutes, percent FROM latency_deduction_tiers ORDER BY sort_order, from_minutes',
        );
        const tier = tiers.rows.find((t: any) => lateMinutes >= Number(t.from_minutes)
          && (t.to_minutes === null || t.to_minutes === undefined || lateMinutes <= Number(t.to_minutes)));
        const lateDeduction = tier && lateMinutes > 0
          ? round2(dayWage * Number(tier.percent) / 100) : 0;
        if (lateDeduction > 0) {
          deductions = round2(deductions + lateDeduction);
          lines.push({ componentId: null, name: 'خصم تأخير', lineType: 2, amount: lateDeduction });
        }

        // D11: approved early-leave permissions flagged for payroll deduction.
        const permRow = await client.query<any>(
          `SELECT COALESCE(SUM(minutes), 0)::int AS minutes FROM early_permissions
            WHERE employee_id = $1::int AND status = 2 AND deduct_from_salary = true
              AND permission_date >= $2::date AND permission_date < $3::date`,
          [employeeId, period, next],
        );
        const permMinutes = Number(permRow.rows[0]?.minutes ?? 0);
        const earlyDeduction = permMinutes > 0 ? round2((dayWage / 8) * (permMinutes / 60)) : 0;
        if (earlyDeduction > 0) {
          deductions = round2(deductions + earlyDeduction);
          lines.push({ componentId: null, name: 'إذن انصراف مبكر', lineType: 2, amount: earlyDeduction });
        }

        const hourlyRate = basic / Math.max(1, 30 * 8);
        const overtimeMinutes = overtimeByEmployee.get(employeeId) ?? 0;
        const overtimeAmount = round2((overtimeMinutes / 60) * hourlyRate);

        const unpaidDays = Math.min(30, unpaidByEmployee.get(employeeId) ?? 0);
        const unpaidAmount = round2((basic / 30) * unpaidDays);

        // Insurance runs on the insurable wage: the basic salary clamped into [min, max] (0 = uncapped).
        let insurable = basic;
        if (insurableMin > 0 && insurable < insurableMin) insurable = insurableMin;
        if (insurableMax > 0 && insurable > insurableMax) insurable = insurableMax;
        const insuranceEmployee = round2(insurable * insuranceEmployeePct / 100);
        const insuranceEmployer = round2(insurable * insuranceEmployerPct / 100);

        // Open advances are repaid by their monthly deduction.
        const advances = await client.query<any>(
          `SELECT advance_id, amount, deducted_amount, monthly_deduction
             FROM employee_advances
            WHERE employee_id = $1::int AND status = 1 AND (amount - deducted_amount) > 0
            ORDER BY advance_date, advance_id FOR UPDATE`,
          [employeeId],
        );
        let advanceDeduction = 0;
        const advanceDeductions: { advanceId: number; amount: number }[] = [];
        if (existing.rows.length) {
          // Re-generating a draft: give back what the previous draft deducted.
          const previous = await client.query<any>(
            `SELECT advance_id, amount FROM advance_deductions WHERE salary_pay_id = $1::bigint`,
            [existing.rows[0].salary_pay_id],
          );
          for (const row of previous.rows) {
            await client.query(
              `UPDATE employee_advances SET deducted_amount = GREATEST(0, deducted_amount - $2::numeric)
                WHERE advance_id = $1::bigint`,
              [row.advance_id, Number(row.amount)],
            );
          }
          await client.query(`DELETE FROM advance_deductions WHERE salary_pay_id = $1::bigint`,
            [existing.rows[0].salary_pay_id]);
        }
        for (const advance of advances.rows) {
          const remaining = round2(Number(advance.amount) - Number(advance.deducted_amount));
          if (remaining <= 0) continue;
          const monthly = Number(advance.monthly_deduction) > 0 ? Number(advance.monthly_deduction) : remaining;
          const take = round2(Math.min(remaining, monthly));
          if (take <= 0) continue;
          advanceDeduction = round2(advanceDeduction + take);
          advanceDeductions.push({ advanceId: Number(advance.advance_id), amount: take });
        }

        const gross = round2(basic + allowances + overtimeAmount);
        const net = round2(gross - deductions - unpaidAmount - insuranceEmployee - advanceDeduction);
        // A zero-net employee (no basic salary / deductions wipe it out) has nothing
        // to accrue and the accounting engine refuses zero-value journal lines.
        if (gross <= 0 || net <= 0) {
          zeroSalary += 1;
          continue;
        }
        totalGross = round2(totalGross + gross);
        totalNet = round2(totalNet + net);

        let salaryPayId: number;
        if (existing.rows.length) {
          salaryPayId = Number(existing.rows[0].salary_pay_id);
          await client.query(
            `UPDATE salary_pays SET basic_salary = $2, allowances = $3, overtime_amount = $4, deductions = $5,
                    insurance_employee = $6, insurance_employer = $7, advance_deduction = $8,
                    unpaid_leave_days = $9, gross_pay = $10, net_pay = $11, bonus = 0
              WHERE salary_pay_id = $1`,
            [salaryPayId, basic, allowances, overtimeAmount, deductions, insuranceEmployee, insuranceEmployer,
             advanceDeduction, unpaidDays, gross, net],
          );
          await client.query(`DELETE FROM salary_pay_lines WHERE salary_pay_id = $1`, [salaryPayId]);
        } else {
          const inserted = await client.query<any>(
            `INSERT INTO salary_pays (employee_id, branch_id, period_month, basic_salary, allowances,
                    overtime_amount, deductions, bonus, insurance_employee, insurance_employer,
                    advance_deduction, unpaid_leave_days, gross_pay, net_pay, status, created_by)
             VALUES ($1,$2,$3::date,$4,$5,$6,$7,0,$8,$9,$10,$11,$12,$13,1,$14)
             RETURNING salary_pay_id`,
            [employeeId, branchId || employee.branch_id, period, basic, allowances, overtimeAmount, deductions,
             insuranceEmployee, insuranceEmployer, advanceDeduction, unpaidDays, gross, net, user.userId],
          );
          salaryPayId = Number(inserted.rows[0].salary_pay_id);
        }

        const allLines = [
          { name: 'الراتب الأساسي', lineType: 1, amount: basic },
          ...lines,
          ...(overtimeAmount > 0 ? [{ name: 'وقت إضافي', lineType: 1, amount: overtimeAmount }] : []),
          ...(unpaidAmount > 0 ? [{ name: `إجازة غير مدفوعة (${unpaidDays} يوم)`, lineType: 2, amount: unpaidAmount }] : []),
          ...(insuranceEmployee > 0 ? [{ name: 'تأمينات الموظف', lineType: 2, amount: insuranceEmployee }] : []),
          ...(advanceDeduction > 0 ? [{ name: 'خصم سلفة', lineType: 2, amount: advanceDeduction }] : []),
        ];
        for (let index = 0; index < allLines.length; index += 1) {
          const line = allLines[index] as any;
          await client.query(
            `INSERT INTO salary_pay_lines (salary_pay_id, component_id, name, line_type, amount, sort_order)
             VALUES ($1::bigint,$2::int,$3::text,$4::smallint,$5::numeric,$6::int)`,
            [salaryPayId, line.componentId ?? null, line.name, line.lineType, line.amount, index + 1],
          );
        }
        for (const deduction of advanceDeductions) {
          await client.query(
            `INSERT INTO advance_deductions (advance_id, salary_pay_id, amount) VALUES ($1,$2,$3)`,
            [deduction.advanceId, salaryPayId, deduction.amount],
          );
          await client.query(
            `UPDATE employee_advances
                SET deducted_amount = deducted_amount + $2::numeric,
                    status = CASE WHEN deducted_amount + $2::numeric >= amount THEN 2 ELSE status END
              WHERE advance_id = $1::bigint`,
            [deduction.advanceId, deduction.amount],
          );
        }

        const journalLines: any[] = [
          { accountId: salaryAccount.accountId, debit: round2(gross + insuranceEmployer), description: `مرتبات ${period.slice(0, 7)}` },
          { accountId: payableAccount.accountId, credit: net, description: 'صافي مستحق' },
        ];
        const otherDeductions = round2(deductions + unpaidAmount);
        if (otherDeductions > 0) {
          journalLines.push({ accountId: deductionAccount.accountId, credit: otherDeductions, description: 'خصومات' });
        }
        if (advanceDeduction > 0) {
          journalLines.push({ accountId: advanceAccount.accountId, credit: advanceDeduction, description: 'خصم سلف' });
        }
        if (insuranceEmployee + insuranceEmployer > 0) {
          journalLines.push({
            accountId: insuranceAccount.accountId,
            credit: round2(insuranceEmployee + insuranceEmployer),
            description: 'تأمينات',
          });
        }
        // Re-generating a draft replaces its journal instead of stacking them.
        if (existing.rows.length && existing.rows[0].gl_journal_id) {
          const old = await client.query<any>(`SELECT status FROM gl_journals WHERE journal_id = $1`,
            [existing.rows[0].gl_journal_id]);
          if (old.rows.length && Number(old.rows[0].status) === 2) {
            throw new BadRequestException('المرتب مرحّل بقيد مرحّل بالفعل — لا يمكن إعادة توليده');
          }
          await client.query(`DELETE FROM gl_entries WHERE journal_id = $1`, [existing.rows[0].gl_journal_id]);
          await client.query(`DELETE FROM gl_journals WHERE journal_id = $1`, [existing.rows[0].gl_journal_id]);
        }
        const journalId = await postJournal(client, {
          branchId: branchId || Number(employee.branch_id),
          journalDate: period,
          description: `استحقاق مرتبات ${period.slice(0, 7)} — ${employee.name}`,
          sourceType: 'salary_pay', sourceId: salaryPayId, userId: user.userId, autoBalance: true,
          lines: journalLines,
        });
        await client.query(`UPDATE salary_pays SET gl_journal_id = $2 WHERE salary_pay_id = $1`,
          [salaryPayId, journalId]);
        generated += 1;
      }

      // DAA-21: one batch audit event for the whole generation run, inside
      // the same transaction as every salary row and accrual journal above.
      await this.hrAudit(client, user, branchId, ip, 'hr.payroll.generate', 'salary_pay', period.slice(0, 7), {
        batch: { generated, skipped, zero_salary: zeroSalary, total_gross: totalGross, total_net: totalNet },
      });
      return { periodMonth: period.slice(0, 7), generated, skipped, zeroSalary, totalGross, totalNet };
    });
  }

  /** Marks drafts as paid and posts Dr Salaries Payable / Cr Cash. */
  async payPayroll(dto: any, user: AuthUser, branchId: number, ip: string) {
    const cashAccountId = Number(dto?.cashAccountId);
    if (!cashAccountId) throw new BadRequestException('اختر صندوق صرف المرتبات');
    const period = dto?.periodMonth ? monthStart(dto.periodMonth) : null;
    const ids: number[] = Array.isArray(dto?.salaryPayIds)
      ? dto.salaryPayIds.map(Number).filter((id) => id > 0) : [];
    return this.db.transaction(async (client) => {
      const payable = await requireMapping(client, 'SALARY_PAYABLE', 'مرتبات مستحقة');
      const cashGl = await cashAccountGlId(client, cashAccountId);
      if (!cashGl) throw new BadRequestException('صندوق الصرف غير مربوط بحساب محاسبي');
      // DAA-23 gate: the drawer must be an ACTIVE cash account. With a branch
      // context it must belong to that branch; with NO branch context (0) the
      // drawer's own branch is adopted as the batch branch — but only when the
      // caller is allowed to operate on it (the same rule CurrentBranch uses).
      const drawer = await client.query<any>(
        `SELECT cash_account_id, branch_id, is_active FROM cash_accounts
          WHERE cash_account_id = $1::int FOR UPDATE`,
        [cashAccountId],
      );
      if (!drawer.rows.length) throw new BadRequestException('صندوق الصرف غير موجود');
      if (!drawer.rows[0].is_active) throw new BadRequestException('صندوق الصرف غير نشط');
      const drawerBranchId = Number(drawer.rows[0].branch_id);
      if (branchId > 0) {
        if (drawerBranchId !== Number(branchId)) {
          throw new BadRequestException('صندوق الصرف تابع لفرع آخر — اختر صندوقًا من الفرع الحالي');
        }
      } else if (user.branchIds.length > 0 && !user.branchIds.includes(drawerBranchId)) {
        throw new ForbiddenException('هذا الفرع غير مسموح لك');
      }
      const batchBranchId = branchId > 0 ? Number(branchId) : drawerBranchId;
      const rows = await client.query<any>(
        `SELECT salary_pay_id AS "salaryPayId", net_pay AS "netPay", period_month AS "periodMonth", branch_id AS "branchId",
                gl_journal_id AS "glJournalId"
           FROM salary_pays
          WHERE status = 1
            AND branch_id = $1::int
            AND ($2::date IS NULL OR period_month = $2::date)
            AND (cardinality($3::int[]) = 0 OR salary_pay_id = ANY($3::int[]))
          FOR UPDATE`,
        [batchBranchId, period, ids],
      );
      if (!rows.rows.length) throw new BadRequestException('لا توجد مرتبات مسودة للصرف');
      // DAA-23 — explicit ids are NEVER silently narrowed by the branch filter:
      // every requested id must be present in the selectable set, so a batch
      // spanning branches (or holding paid/unknown ids) is rejected whole,
      // before any journal, movement, update or audit row.
      if (ids.length) {
        const found = new Set(rows.rows.map((r: any) => Number(r.salaryPayId)));
        const missing = ids.filter((id) => !found.has(id));
        if (missing.length) {
          throw new BadRequestException(
            `مرتبات ضمن الطلب غير متاحة للصرف في فرع الصندوق (أرقام: ${missing.join(', ')}) — الدفعة مرفوضة بالكامل`,
          );
        }
      }
      // DAA-23 — every salary in the batch must belong to the drawer's branch.
      const batchBranches = [...new Set(rows.rows.map((r: any) => Number(r.branchId)))];
      if (batchBranches.length !== 1 || batchBranches[0] !== batchBranchId) {
        throw new BadRequestException('لا يمكن صرف مرتبات من أكثر من فرع في طلب واحد');
      }
      // DAA-19 — payment is accepted only for rows that carry their accrual
      // journal. Paying an unaccrued row would debit SALARY_PAYABLE against
      // an expense that was never recorded.
      const unaccrued = rows.rows.filter((r: any) => !r.glJournalId);
      if (unaccrued.length) {
        throw new BadRequestException(
          `توجد مرتبات بلا استحقاق محاسبي مرحّل (أرقام: ${unaccrued.map((r: any) => r.salaryPayId).join(', ')}) — ولّد الاستحقاق أولًا ثم اصرف`,
        );
      }
      let paid = 0;
      let total = 0;
      // DAA-23 — per-salary linkage for the batch audit event.
      const items: { salaryPayId: number; journalId: number; cashTransactionId: number; amount: number }[] = [];
      for (const row of rows.rows) {
        const net = round2(Number(row.netPay));
        if (net <= 0) continue;
        const journalId = await postJournal(client, {
          branchId: Number(row.branchId),
          journalDate: new Date().toISOString().slice(0, 10),
          description: `صرف مرتبات ${String(row.periodMonth).slice(0, 7)}`,
          sourceType: 'salary_payment', sourceId: Number(row.salaryPayId), userId: user.userId, autoBalance: true,
          lines: [
            { accountId: payable.accountId, debit: net, description: 'صرف مستحقات' },
            { accountId: cashGl, credit: net, description: 'صرف من الخزينة' },
          ],
        });
        await client.query(
          `UPDATE salary_pays SET status = 2, payment_date = CURRENT_DATE, cash_account_id = $2,
                  payment_journal_id = $3, paid_by = $4
            WHERE salary_pay_id = $1`,
          [row.salaryPayId, cashAccountId, journalId, user.userId],
        );
        // DAA-22 (same flow) — mirror the GL cash credit with an operational
        // drawer transaction so expected cash agrees with the ledger. DAA-23 —
        // the movement returns its id so the batch audit links each salary to
        // its journal and drawer movement.
        const mirror = await client.query<{ cash_transaction_id: number }>(
          `INSERT INTO cash_transactions (branch_id, cash_account_id, direction, amount, transaction_date, description, created_by)
           VALUES ($1,$2,2,$3,CURRENT_DATE,$4,$5) RETURNING cash_transaction_id`,
          [Number(row.branchId), cashAccountId, net, `صرف مرتبات ${String(row.periodMonth).slice(0, 7)}`, user.userId],
        );
        const cashTransactionId = Number(mirror.rows[0].cash_transaction_id);
        items.push({ salaryPayId: Number(row.salaryPayId), journalId, cashTransactionId, amount: net });
        paid += 1;
        total = round2(total + net);
      }
      await this.hrAudit(client, user, batchBranchId, ip, 'hr.payroll.pay', 'salary_pay', period ? period.slice(0, 7) : '', {
        batch: { paid, total, cash_account_id: cashAccountId, branch_id: batchBranchId },
        // DAA-23 — each salary is linked to its payment journal and drawer
        // movement for reconciliation and later investigation.
        items,
      });
      return { paid, total };
    });
  }

  async getPayslip(id: number) {
    const salary = await this.db.one<any>(
      `SELECT s.salary_pay_id AS "salaryPayId", s.employee_id AS "employeeId", e.name AS "employeeName",
              e.code AS "employeeCode", e.job_title AS "jobTitle", d.name AS "departmentName",
              s.period_month AS "periodMonth", s.basic_salary AS "basicSalary", s.allowances,
              s.overtime_amount AS "overtimeAmount", s.deductions, s.bonus,
              s.insurance_employee AS "insuranceEmployee", s.insurance_employer AS "insuranceEmployer",
              s.advance_deduction AS "advanceDeduction", s.unpaid_leave_days AS "unpaidLeaveDays",
              s.gross_pay AS "grossPay", s.net_pay AS "netPay", s.status,
              s.payment_date AS "paymentDate", s.gl_journal_id AS "glJournalId",
              s.payment_journal_id AS "paymentJournalId", b.name AS "branchName"
         FROM salary_pays s
         JOIN employees e ON e.employee_id = s.employee_id
         LEFT JOIN departments d ON d.department_id = e.department_id
         LEFT JOIN branches b ON b.branch_id = s.branch_id
        WHERE s.salary_pay_id = $1`,
      [id],
    );
    if (!salary) throw new BadRequestException('المرتب غير موجود');
    const lines = await this.db.query<any>(
      `SELECT name, line_type AS "lineType", amount FROM salary_pay_lines
        WHERE salary_pay_id = $1 ORDER BY sort_order, salary_pay_line_id`, [id],
    );
    return { ...salary, lines };
  }

  async updateSalaryPayStatus(id: number, status: number, branchId: number, user: AuthUser, ip: string) {
    // DAA-20 — "paid" is reachable only through payPayroll, which posts the
    // payment journal. A bare status flip recorded paid money that never moved.
    if (![1, 2].includes(Number(status))) throw new BadRequestException('حالة المرتب غير صحيحة');
    if (Number(status) === 2) {
      throw new BadRequestException('الحالة «مدفوع» تتم فقط عبر صرف المرتبات الذي ينشئ قيد الصرف');
    }
    return this.db.transaction(async (client) => {
      const row = await this.requireBranchRow(client,
        `SELECT status, payment_journal_id AS "paymentJournalId"
           FROM salary_pays WHERE salary_pay_id = $1 AND branch_id = $2 FOR UPDATE`,
        [id, branchId], 'المرتب');
      if (row.paymentJournalId) {
        throw new BadRequestException('مرتب مدفوع بقيد صرف — استخدم القيد العكسي للتراجع بدل تغيير الحالة');
      }
      if (Number(row.status) === Number(status)) return { salaryPayId: id, status, unchanged: true };
      await client.query(`UPDATE salary_pays SET status = $2 WHERE salary_pay_id = $1`, [id, status]);
      await this.hrAudit(client, user, branchId, ip, 'hr.salary.status', 'salary_pay', id, {
        before: { status: Number(row.status) },
        after: { status: Number(status) },
      });
      return { salaryPayId: id, status };
    });
  }

  // ---------------------------------------------------------------- HR reports
  async payrollSummary(branchId: number, month?: string) {
    const period = month ? monthStart(month) : null;
    const rows = await this.db.query<any>(
      `SELECT to_char(period_month, 'YYYY-MM') AS "month",
              count(*)::int AS "employees",
              count(*) FILTER (WHERE status = 2)::int AS "paidCount",
              COALESCE(sum(gross_pay),0) AS "totalGross",
              COALESCE(sum(net_pay),0) AS "totalNet",
              COALESCE(sum(deductions),0) AS "totalDeductions",
              COALESCE(sum(insurance_employee + insurance_employer),0) AS "totalInsurance",
              COALESCE(sum(advance_deduction),0) AS "totalAdvances"
         FROM salary_pays
        WHERE ($1::int = 0 OR branch_id = $1)
          AND ($2::date IS NULL OR period_month = $2::date)
        GROUP BY period_month ORDER BY period_month DESC`,
      [branchId, period],
    );
    return { items: rows, totals: rows.reduce((acc: any, row: any) => ({
      employees: acc.employees + Number(row.employees),
      totalGross: round2(acc.totalGross + Number(row.totalGross)),
      totalNet: round2(acc.totalNet + Number(row.totalNet)),
    }), { employees: 0, totalGross: 0, totalNet: 0 }) };
  }
  async attendanceSummary(params: { branchId: number; from?: string; to?: string }) {
    return this.db.query<any>(
      `SELECT e.employee_id AS "employeeId", e.name AS "employeeName",
              count(*) FILTER (WHERE a.status = 1)::int AS "presentDays",
              count(*) FILTER (WHERE a.status = 2)::int AS "absentDays",
              count(*) FILTER (WHERE a.status = 3)::int AS "leaveDays",
              COALESCE(sum(a.overtime_minutes),0)::int AS "overtimeMinutes",
              COALESCE(sum(a.late_minutes),0)::int AS "lateMinutes"
         FROM attendances a JOIN employees e ON e.employee_id = a.employee_id
        WHERE ($1::int = 0 OR a.branch_id = $1)
          AND ($2::date IS NULL OR a.work_date >= $2::date)
          AND ($3::date IS NULL OR a.work_date <= $3::date)
        GROUP BY e.employee_id, e.name ORDER BY e.name`,
      [params.branchId, params.from ?? null, params.to ?? null],
    );
  }

  // ------------------------------------------------------------------ //
  //  D11 — punch, latency tiers, early permissions, attendance reports
  // ------------------------------------------------------------------ //

  /** Quick punch: registers attendance/checkout for TODAY for the employee. */
  async punch(dto: any, branchId: number, user: AuthUser, ip: string) {
    const employeeId = Number(dto?.employeeId ?? 0);
    if (!employeeId) throw new BadRequestException('الموظف مطلوب');
    const type = String(dto?.type ?? '');
    if (!['in', 'out'].includes(type)) throw new BadRequestException('نوع التسجيل غير صحيح — in أو out');
    const employee = await this.db.one<any>(
      'SELECT employee_id, name, branch_id FROM employees WHERE employee_id = $1::int AND is_active = true',
      [employeeId],
    );
    if (!employee) throw new BadRequestException('الموظف غير موجود أو موقوف');
    if (Number(employee.branch_id) !== Number(branchId)) {
      throw new BadRequestException('الموظف غير موجود في الفرع الحالي');
    }

    return this.db.transaction(async (client) => {
      const existing = (await client.query<any>(
        `SELECT attendance_id, check_in, check_out FROM attendances
          WHERE employee_id = $1::int AND work_date = CURRENT_DATE FOR UPDATE`,
        [employeeId],
      )).rows[0];
      let attendanceId = existing?.attendance_id ? Number(existing.attendance_id) : 0;
      if (type === 'in') {
        if (existing?.check_in) throw new BadRequestException('هذا الموظف سجّل حضوره اليوم بالفعل');
        if (existing) {
          await client.query(
            `UPDATE attendances SET check_in = now(), status = 1 WHERE attendance_id = $1::bigint`,
            [attendanceId],
          );
        } else {
          const inserted = await client.query<any>(
            `INSERT INTO attendances (employee_id, branch_id, work_date, status, check_in, overtime_minutes, late_minutes)
             VALUES ($1::int,$2::int,CURRENT_DATE,1,now(),0,0)
             RETURNING attendance_id`,
            [employeeId, branchId],
          );
          attendanceId = Number(inserted.rows[0].attendance_id);
        }
      } else {
        if (!existing || !existing.check_in) throw new BadRequestException('سجّل الحضور أولًا');
        if (existing.check_out) throw new BadRequestException('هذا الموظف سجّل انصرافه اليوم بالفعل');
        await client.query(
          `UPDATE attendances SET check_out = now() WHERE attendance_id = $1::bigint`,
          [attendanceId],
        );
      }
      const row = (await client.query<any>(
        `SELECT a.attendance_id AS "attendanceId", a.employee_id AS "employeeId", e.name AS "employeeName",
                a.work_date AS "workDate", a.check_in AS "checkIn", a.check_out AS "checkOut",
                a.status, a.overtime_minutes AS "overtimeMinutes", a.late_minutes AS "lateMinutes", a.notes
           FROM attendances a JOIN employees e ON e.employee_id = a.employee_id
          WHERE a.attendance_id = $1::bigint`,
        [attendanceId],
      )).rows[0];
      await this.hrAudit(client, user, branchId, ip, 'hr.attendance.punch', 'attendance', attendanceId, {
        after: { employee_id: employeeId, type, check_in: row?.checkIn ?? null, check_out: row?.checkOut ?? null, status: row?.status ?? null },
      });
      return row;
    });
  }

  // ---- latency deduction tiers (نسب الخصم على التأخير) ----
  async listTiers() {
    return this.db.query<any>(
      `SELECT tier_id AS "tierId", from_minutes AS "fromMinutes", to_minutes AS "toMinutes",
              percent, sort_order AS "sortOrder"
         FROM latency_deduction_tiers ORDER BY sort_order, from_minutes`,
    );
  }

  async createTier(dto: any, branchId: number, user: AuthUser, ip: string) {
    const from = Number(dto?.fromMinutes);
    const to = dto?.toMinutes === null || dto?.toMinutes === '' || dto?.toMinutes === undefined ? null : Number(dto.toMinutes);
    const percent = Number(dto?.percent);
    if (!Number.isFinite(from) || from < 0) throw new BadRequestException('«من دقيقة» مطلوب ويجب أن يكون ≥ 0');
    if (to !== null && (!Number.isFinite(to) || to < from)) throw new BadRequestException('«إلى دقيقة» يجب أن تكون أكبر من أو مساوية «من دقيقة»');
    if (!Number.isFinite(percent) || percent < 0 || percent > 100) throw new BadRequestException('النسبة يجب أن تكون بين 0 و100');
    return this.db.transaction(async (client) => {
      const row = (await client.query<any>(
        `INSERT INTO latency_deduction_tiers (branch_id, from_minutes, to_minutes, percent, sort_order)
         VALUES (0,$1::int,$2::int,$3::numeric,COALESCE($4::int,0))
         RETURNING tier_id AS "tierId"`,
        [from, to, percent, dto?.sortOrder ?? 0],
      )).rows[0];
      await this.hrAudit(client, user, branchId, ip, 'hr.latency_tier.create', 'latency_tier', row.tierId, {
        after: { from_minutes: from, to_minutes: to, percent, sort_order: dto?.sortOrder ?? 0 },
      });
      return row;
    });
  }

  async updateTier(id: number, dto: any, branchId: number, user: AuthUser, ip: string) {
    const fromProvided = dto?.fromMinutes !== undefined;
    const toProvided = dto?.toMinutes !== undefined;
    const percentProvided = dto?.percent !== undefined;
    const sortProvided = dto?.sortOrder !== undefined;
    const from = fromProvided ? Number(dto.fromMinutes) : null;
    const to = toProvided ? (dto.toMinutes === null || dto.toMinutes === '' ? null : Number(dto.toMinutes)) : null;
    const percent = percentProvided ? Number(dto.percent) : null;
    const sortOrder = sortProvided ? Number(dto.sortOrder) : null;
    if (fromProvided && (!Number.isFinite(from) || (from as number) < 0)) throw new BadRequestException('قيمة «من دقيقة» غير صحيحة');
    if (toProvided && to !== null && (!Number.isFinite(to) || (fromProvided && to < (from as number)))) {
      throw new BadRequestException('«إلى» يجب أن تكون أكبر من أو مساوية «من»');
    }
    if (percentProvided && (!Number.isFinite(percent) || (percent as number) < 0 || (percent as number) > 100)) throw new BadRequestException('النسبة يجب أن تكون بين 0 و100');
    return this.db.transaction(async (client) => {
      const before = (await client.query<any>(
        'SELECT * FROM latency_deduction_tiers WHERE tier_id = $1::int FOR UPDATE', [id],
      )).rows[0];
      if (!before) throw new BadRequestException('الشريحة غير موجودة');
      await client.query(
        `UPDATE latency_deduction_tiers SET
           from_minutes = CASE WHEN $2::boolean THEN $3::int ELSE from_minutes END,
           to_minutes = CASE WHEN $4::boolean THEN $5::int ELSE to_minutes END,
           percent = CASE WHEN $6::boolean THEN $7::numeric ELSE percent END,
           sort_order = CASE WHEN $8::boolean THEN $9::int ELSE sort_order END
         WHERE tier_id = $1::int`,
        [id, fromProvided, from, toProvided, to, percentProvided, percent, sortProvided, sortOrder],
      );
      const after = {
        from_minutes: fromProvided ? from : before.from_minutes,
        to_minutes: toProvided ? to : before.to_minutes,
        percent: percentProvided ? percent : before.percent,
        sort_order: sortProvided ? sortOrder : before.sort_order,
      };
      await this.hrAudit(client, user, branchId, ip, 'hr.latency_tier.update', 'latency_tier', id, {
        diff: this.auditDiff(before, after, ['from_minutes', 'to_minutes', 'percent', 'sort_order']),
      });
      return { tierId: id };
    });
  }

  async removeTier(id: number, branchId: number, user: AuthUser, ip: string) {
    await assertDeletionAllowed(this.db, 'hrLatencyTiers');
    return this.db.transaction(async (client) => {
      const before = (await client.query<any>(
        'SELECT * FROM latency_deduction_tiers WHERE tier_id = $1::int FOR UPDATE', [id],
      )).rows[0];
      if (!before) throw new BadRequestException('الشريحة غير موجودة');
      await client.query('DELETE FROM latency_deduction_tiers WHERE tier_id = $1::int', [id]);
      await this.hrAudit(client, user, branchId, ip, 'hr.latency_tier.delete', 'latency_tier', id, {
        before: { from_minutes: before.from_minutes, to_minutes: before.to_minutes, percent: before.percent, sort_order: before.sort_order },
      });
      return { tierId: id, deleted: true };
    });
  }

  // ---- early permissions (أذونات الانصراف المبكر) ----
  private parseTimeToMinutes(value: string, label: string): number {
    const match = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(String(value ?? '').trim());
    if (!match) throw new BadRequestException(`${label} غير صحيح — الصيغة HH:MM`);
    const minutes = Number(match[1]) * 60 + Number(match[2]);
    if (minutes < 0 || minutes >= 24 * 60) throw new BadRequestException(`${label} غير صحيح`);
    return minutes;
  }

  async listPermissions(params: { branchId: number; employeeId?: number; from?: string; to?: string; status?: number }) {
    return this.db.query<any>(
      `SELECT p.permission_id AS "permissionId", p.employee_id AS "employeeId", e.name AS "employeeName",
              p.permission_date AS "permissionDate", p.from_time AS "fromTime", p.to_time AS "toTime",
              p.minutes, p.reason, p.deduct_from_salary AS "deductFromSalary", p.status, p.notes,
              u.full_name AS "createdByName"
         FROM early_permissions p
         JOIN employees e ON e.employee_id = p.employee_id
         LEFT JOIN users u ON u.user_id = p.created_by
        WHERE e.branch_id = $1::int
          AND ($2::int = 0 OR p.employee_id = $2::int)
          AND ($3::date IS NULL OR p.permission_date >= $3::date)
          AND ($4::date IS NULL OR p.permission_date <= $4::date)
          AND ($5::int = 0 OR p.status = $5::int)
        ORDER BY p.permission_date DESC, p.permission_id DESC`,
      [params.branchId, params.employeeId ?? 0, params.from ?? null, params.to ?? null, params.status ?? 0],
    );
  }

  async createPermission(dto: any, user: AuthUser, branchId: number, ip: string) {
    if (!dto?.employeeId || !dto?.permissionDate || !dto?.fromTime || !dto?.toTime) {
      throw new BadRequestException('الموظف والتاريخ ووقت من وإلى مطلوبون');
    }
    const employeeId = Number(dto.employeeId);
    const fromMin = this.parseTimeToMinutes(dto.fromTime, 'وقت من');
    const toMin = this.parseTimeToMinutes(dto.toTime, 'وقت إلى');
    if (toMin <= fromMin) throw new BadRequestException('وقت «إلى» يجب أن يكون بعد «من»');
    const minutes = toMin - fromMin;
    return this.db.transaction(async (client) => {
      await this.requireBranchRow(client,
        'SELECT employee_id FROM employees WHERE employee_id = $1::int AND branch_id = $2::int AND is_active = true',
        [employeeId, branchId], 'الموظف');
      const row = (await client.query<any>(
        `INSERT INTO early_permissions (branch_id, employee_id, permission_date, from_time, to_time, minutes, reason, deduct_from_salary, status, notes, created_by)
         VALUES ($1::int,$2::int,$3::date,$4::time,$5::time,$6::int,$7::text,$8::boolean,1,$9::text,$10::int)
         ON CONFLICT (employee_id, permission_date) DO NOTHING
         RETURNING permission_id AS "permissionId"`,
        [branchId, employeeId, dto.permissionDate, dto.fromTime, dto.toTime, minutes,
          String(dto.reason ?? '').trim() || null, !!dto.deductFromSalary, String(dto.notes ?? '').trim() || null, user.userId],
      )).rows[0];
      if (!row) throw new BadRequestException('للموظف إذن انصراف مسجل بالفعل في هذا اليوم');
      await this.hrAudit(client, user, branchId, ip, 'hr.permission.create', 'early_permission', row.permissionId, {
        after: { employee_id: employeeId, permission_date: dto.permissionDate, minutes, deduct_from_salary: !!dto.deductFromSalary, status: 1 },
      });
      return row;
    });
  }

  async setPermissionStatus(id: number, status: number, branchId: number, user: AuthUser, ip: string) {
    if (![1, 2, 3].includes(Number(status))) throw new BadRequestException('حالة الإذن غير صحيحة');
    return this.db.transaction(async (client) => {
      const before = await this.requireBranchRow(client,
        'SELECT permission_id, status FROM early_permissions WHERE permission_id = $1::int AND branch_id = $2::int FOR UPDATE',
        [id, branchId], 'الإذن');
      if (Number(before.status) === Number(status)) return { permissionId: id, status, unchanged: true };
      const row = (await client.query<any>(
        `UPDATE early_permissions SET status = $2::smallint WHERE permission_id = $1::int
         RETURNING permission_id AS "permissionId", status`,
        [id, status],
      )).rows[0];
      await this.hrAudit(client, user, branchId, ip, 'hr.permission.status', 'early_permission', id, {
        before: { status: Number(before.status) },
        after: { status: Number(status) },
      });
      return row;
    });
  }

  async removePermission(id: number, branchId: number, user: AuthUser, ip: string) {
    await assertDeletionAllowed(this.db, 'hrEarlyPermissions');
    return this.db.transaction(async (client) => {
      const row = await this.requireBranchRow(client,
        'SELECT permission_id, status, employee_id, permission_date, minutes FROM early_permissions WHERE permission_id = $1::int AND branch_id = $2::int FOR UPDATE',
        [id, branchId], 'الإذن');
      if (Number(row.status) !== 1) throw new BadRequestException('يُحذف فقط الإذن «قيد الانتظار» — المعتمد لا يُحذف');
      await client.query('DELETE FROM early_permissions WHERE permission_id = $1::int', [id]);
      await this.hrAudit(client, user, branchId, ip, 'hr.permission.delete', 'early_permission', id, {
        before: { status: Number(row.status), employee_id: row.employee_id, permission_date: row.permission_date, minutes: row.minutes },
      });
      return { permissionId: id, deleted: true };
    });
  }

  // ---- reports (تقارير الحضور والانصراف / الانصراف المبكر / الإضافي / الإجازات) ----

  /** تقرير الحضور والانصراف: سطر لكل موظف في كل يوم مع قيم التأخير والإذن المحسوبة. */
  async attendanceDailyReport(params: { branchId: number; from?: string; to?: string; employeeId?: number }) {
    const tiers = await this.listTiers();
    const rows = await this.db.query<any>(
      `SELECT e.employee_id AS "employeeId", e.code, e.name AS "employeeName",
              a.work_date AS "workDate", a.check_in AS "checkIn", a.check_out AS "checkOut", a.status,
              a.late_minutes AS "lateMinutes", a.overtime_minutes AS "overtimeMinutes",
              e.basic_salary AS "basicSalary",
              (SELECT COALESCE(SUM(p.minutes),0)::int FROM early_permissions p
                WHERE p.employee_id = e.employee_id AND p.permission_date = a.work_date AND p.status = 2) AS "earlyMinutes",
              (SELECT COALESCE(SUM(p.minutes),0)::int FROM early_permissions p
                WHERE p.employee_id = e.employee_id AND p.permission_date = a.work_date AND p.status = 2 AND p.deduct_from_salary = true) AS "earlyDeductMinutes"
         FROM attendances a JOIN employees e ON e.employee_id = a.employee_id
        WHERE ($1::int = 0 OR a.branch_id = $1::int)
          AND ($2::int = 0 OR a.employee_id = $2::int)
          AND ($3::date IS NULL OR a.work_date >= $3::date)
          AND ($4::date IS NULL OR a.work_date <= $4::date)
        ORDER BY a.work_date DESC, e.name`,
      [params.branchId, params.employeeId ?? 0, params.from ?? null, params.to ?? null],
    );
    return rows.map((row: any) => {
      const basic = Number(row.basicSalary ?? 0);
      const dayWage = round2(basic / 30);
      const hourRate = round2(dayWage / 8);
      const late = Number(row.lateMinutes ?? 0);
      const tier = tiers.find((t: any) => late >= Number(t.fromMinutes)
        && (t.toMinutes === null || late <= Number(t.toMinutes)));
      const lateValue = tier && late > 0 ? round2(dayWage * Number(tier.percent) / 100) : 0;
      const earlyValue = round2(hourRate * (Number(row.earlyDeductMinutes ?? 0) / 60));
      const checkIn = row.checkIn ? new Date(row.checkIn).getTime() : null;
      const checkOut = row.checkOut ? new Date(row.checkOut).getTime() : null;
      const hoursWorked = checkIn && checkOut ? Math.round(((checkOut - checkIn) / 360000) / 10 * 10) / 100 : 0;
      return {
        ...row,
        dayWage,
        lateValue,
        earlyValue,
        hoursWorked,
      };
    });
  }

  /** تقرير العمل الإضافي: ساعات وأيام وتقدير قيمة العمل الإضافي (x1.5). */
  async overtimeReport(params: { branchId: number; from?: string; to?: string; employeeId?: number }) {
    const rows = await this.db.query<any>(
      `SELECT e.employee_id AS "employeeId", e.name AS "employeeName", e.basic_salary AS "basicSalary",
              COALESCE(SUM(a.overtime_minutes),0)::int AS "overtimeMinutes",
              count(*) FILTER (WHERE a.overtime_minutes > 0)::int AS "overtimeDays"
         FROM attendances a JOIN employees e ON e.employee_id = a.employee_id
        WHERE ($1::int = 0 OR a.branch_id = $1::int)
          AND ($2::int = 0 OR a.employee_id = $2::int)
          AND ($3::date IS NULL OR a.work_date >= $3::date)
          AND ($4::date IS NULL OR a.work_date <= $4::date)
        GROUP BY e.employee_id, e.name, e.basic_salary
        ORDER BY e.name`,
      [params.branchId, params.employeeId ?? 0, params.from ?? null, params.to ?? null],
    );
    const items = rows.map((row: any) => {
      const hours = Math.round((Number(row.overtimeMinutes) / 60) * 100) / 100;
      const hourRate = round2((Number(row.basicSalary ?? 0) / 30) / 8);
      return { ...row, hours, hourRate, overtimeValue: round2(hours * hourRate * 1.5) };
    });
    const totals = items.reduce((acc: any, row: any) => ({
      overtimeMinutes: acc.overtimeMinutes + Number(row.overtimeMinutes),
      hours: round2(acc.hours + row.hours),
      overtimeValue: round2(acc.overtimeValue + row.overtimeValue),
    }), { overtimeMinutes: 0, hours: 0, overtimeValue: 0 });
    return { items, totals };
  }

  /** تقرير الإجازات والغياب: إجازات (معتمدة) مجمّعة حسب النوع + أيام الغياب. */
  async leavesAbsenceReport(params: { branchId: number; from?: string; to?: string; employeeId?: number }) {
    const leaveRows = await this.db.query<any>(
      `SELECT e.employee_id AS "employeeId", e.name AS "employeeName", l.leave_type AS "leaveType",
              COALESCE(SUM(l.days),0)::numeric AS days, count(*)::int AS requests
         FROM leave_requests l JOIN employees e ON e.employee_id = l.employee_id
        WHERE ($1::int = 0 OR e.branch_id = $1::int)
          AND ($2::int = 0 OR l.employee_id = $2::int)
          AND l.status = 2
          AND ($3::date IS NULL OR l.end_date >= $3::date)
          AND ($4::date IS NULL OR l.start_date <= $4::date)
        GROUP BY e.employee_id, e.name, l.leave_type`,
      [params.branchId, params.employeeId ?? 0, params.from ?? null, params.to ?? null],
    );
    const absenceRows = await this.db.query<any>(
      `SELECT e.employee_id AS "employeeId", e.name AS "employeeName", count(*)::int AS "absentDays"
         FROM attendances a JOIN employees e ON e.employee_id = a.employee_id
        WHERE ($1::int = 0 OR a.branch_id = $1::int)
          AND ($2::int = 0 OR a.employee_id = $2::int)
          AND a.status = 2
          AND ($3::date IS NULL OR a.work_date >= $3::date)
          AND ($4::date IS NULL OR a.work_date <= $4::date)
        GROUP BY e.employee_id, e.name`,
      [params.branchId, params.employeeId ?? 0, params.from ?? null, params.to ?? null],
    );
    const byEmployee = new Map<number, any>();
    const bucket = (employeeId: number, name: string) => {
      if (!byEmployee.has(employeeId)) {
        byEmployee.set(employeeId, {
          employeeId, employeeName: name, annualDays: 0, sickDays: 0, unpaidDays: 0,
          leaveRequests: 0, absentDays: 0, totalLeaveDays: 0,
        });
      }
      return byEmployee.get(employeeId)!;
    };
    for (const row of leaveRows) {
      const entry = bucket(Number(row.employeeId), row.employeeName);
      const days = Number(row.days);
      if (Number(row.leaveType) === 1) entry.annualDays = round2(entry.annualDays + days);
      else if (Number(row.leaveType) === 2) entry.sickDays = round2(entry.sickDays + days);
      else if (Number(row.leaveType) === 3) entry.unpaidDays = round2(entry.unpaidDays + days);
      entry.leaveRequests += Number(row.requests);
      entry.totalLeaveDays = round2(entry.totalLeaveDays + days);
    }
    for (const row of absenceRows) {
      bucket(Number(row.employeeId), row.employeeName).absentDays = Number(row.absentDays);
    }
    const items = [...byEmployee.values()].sort((a, b) => a.employeeName.localeCompare(b.employeeName, 'ar'));
    const totals = items.reduce((acc: any, row: any) => ({
      absentDays: acc.absentDays + row.absentDays,
      totalLeaveDays: round2(acc.totalLeaveDays + row.totalLeaveDays),
    }), { absentDays: 0, totalLeaveDays: 0 });
    return { items, totals };
  }
}

@Controller('hr')
export class HrController {
  constructor(private readonly service: HrService) {}

  @RequirePermissions('hr.view')
  @Get('departments') listDepartments(@CurrentBranch() branchId: number) { return this.service.listDepartments(branchId); }
  @RequirePermissions('hr.manage')
  @Post('departments') createDepartment(@Body() dto: any, @CurrentUser() user: AuthUser, @CurrentBranch() branchId: number, @Req() req: Request) { return this.service.createDepartment(dto, branchId, user, req.ip ?? req.socket?.remoteAddress ?? 'unknown'); }
  @RequirePermissions('hr.manage')
  @Put('departments/:id') updateDepartment(@Param('id', ParseIntPipe) id: number, @Body() dto: any, @CurrentUser() user: AuthUser, @CurrentBranch() branchId: number, @Req() req: Request) { return this.service.updateDepartment(id, dto, branchId, user, req.ip ?? req.socket?.remoteAddress ?? 'unknown'); }
  @RequirePermissions('hr.manage')
  @Delete('departments/:id') removeDepartment(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: AuthUser, @CurrentBranch() branchId: number, @Req() req: Request) { return this.service.removeDepartment(id, branchId, user, req.ip ?? req.socket?.remoteAddress ?? 'unknown'); }

  // F3 — stock counts pick the employee who did the count; stock.manage is enough to read the list.
  @RequireAnyPermission('hr.view', 'stock.manage')
  @Get('employees') listEmployees(@CurrentBranch() branchId: number, @Query('search') search: string) { return this.service.listEmployees(branchId, search); }
  @RequirePermissions('hr.view')
  @Get('employees/:id') getEmployee(@Param('id', ParseIntPipe) id: number) { return this.service.getEmployee(id); }
  @RequirePermissions('hr.manage')
  @Post('employees') createEmployee(@Body() dto: any, @CurrentUser() user: AuthUser, @CurrentBranch() branchId: number, @Req() req: Request) { return this.service.createEmployee(dto, branchId, user, req.ip ?? req.socket?.remoteAddress ?? 'unknown'); }
  @RequirePermissions('hr.manage')
  @Put('employees/:id') updateEmployee(@Param('id', ParseIntPipe) id: number, @Body() dto: any, @CurrentUser() user: AuthUser, @CurrentBranch() branchId: number, @Req() req: Request) { return this.service.updateEmployee(id, dto, branchId, user, req.ip ?? req.socket?.remoteAddress ?? 'unknown'); }
  @RequirePermissions('hr.view')
  @Get('employees/:id/components') listEmployeeComponents(@Param('id', ParseIntPipe) id: number) { return this.service.listEmployeeComponents(id); }
  @RequirePermissions('hr.manage')
  @Put('employees/:id/components') setEmployeeComponents(@Param('id', ParseIntPipe) id: number, @Body() dto: any, @CurrentUser() user: AuthUser, @CurrentBranch() branchId: number, @Req() req: Request) { return this.service.setEmployeeComponents(id, dto, branchId, user, req.ip ?? req.socket?.remoteAddress ?? 'unknown'); }

  @RequirePermissions('hr.view')
  @Get('components') listComponents() { return this.service.listComponents(); }
  @RequirePermissions('hr.manage')
  @Post('components') createComponent(@Body() dto: any, @CurrentUser() user: AuthUser, @CurrentBranch() branchId: number, @Req() req: Request) { return this.service.createComponent(dto, branchId, user, req.ip ?? req.socket?.remoteAddress ?? 'unknown'); }
  @RequirePermissions('hr.manage')
  @Put('components/:id') updateComponent(@Param('id', ParseIntPipe) id: number, @Body() dto: any, @CurrentUser() user: AuthUser, @CurrentBranch() branchId: number, @Req() req: Request) { return this.service.updateComponent(id, dto, branchId, user, req.ip ?? req.socket?.remoteAddress ?? 'unknown'); }
  @RequirePermissions('hr.manage')
  @Delete('components/:id') removeComponent(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: AuthUser, @CurrentBranch() branchId: number, @Req() req: Request) { return this.service.removeComponent(id, branchId, user, req.ip ?? req.socket?.remoteAddress ?? 'unknown'); }

  @RequirePermissions('hr.view')
  @Get('attendance') listAttendance(@CurrentBranch() branchId: number, @Query('employeeId') employeeId: string, @Query('from') from: string, @Query('to') to: string) {
    return this.service.listAttendance({ branchId, employeeId: employeeId ? Number(employeeId) : undefined, from, to });
  }
  @RequirePermissions('hr.manage')
  @Post('attendance') upsertAttendance(@Body() dto: any, @CurrentUser() user: AuthUser, @CurrentBranch() branchId: number, @Req() req: Request) { return this.service.upsertAttendance(dto, branchId, user, req.ip ?? req.socket?.remoteAddress ?? 'unknown'); }
  @RequirePermissions('hr.manage')
  @Post('attendance/import') importAttendance(@Body() dto: any, @CurrentUser() user: AuthUser, @CurrentBranch() branchId: number, @Req() req: Request) { return this.service.importAttendance(dto, branchId, user, req.ip ?? req.socket?.remoteAddress ?? 'unknown'); }

  // D11 — punch / tiers / early permissions / reports
  @RequirePermissions('hr.manage')
  @Post('attendance/punch') punch(@Body() dto: any, @CurrentUser() user: AuthUser, @CurrentBranch() branchId: number, @Req() req: Request) { return this.service.punch(dto, branchId, user, req.ip ?? req.socket?.remoteAddress ?? 'unknown'); }

  @RequirePermissions('hr.view')
  @Get('latency-tiers') listTiers() { return this.service.listTiers(); }
  @RequirePermissions('hr.manage')
  @Post('latency-tiers') createTier(@Body() dto: any, @CurrentUser() user: AuthUser, @CurrentBranch() branchId: number, @Req() req: Request) { return this.service.createTier(dto, branchId, user, req.ip ?? req.socket?.remoteAddress ?? 'unknown'); }
  @RequirePermissions('hr.manage')
  @Put('latency-tiers/:id') updateTier(@Param('id', ParseIntPipe) id: number, @Body() dto: any, @CurrentUser() user: AuthUser, @CurrentBranch() branchId: number, @Req() req: Request) { return this.service.updateTier(id, dto, branchId, user, req.ip ?? req.socket?.remoteAddress ?? 'unknown'); }
  @RequirePermissions('hr.manage')
  @Delete('latency-tiers/:id') removeTier(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: AuthUser, @CurrentBranch() branchId: number, @Req() req: Request) { return this.service.removeTier(id, branchId, user, req.ip ?? req.socket?.remoteAddress ?? 'unknown'); }

  @RequirePermissions('hr.view')
  @Get('early-permissions') listPermissions(@CurrentBranch() branchId: number, @Query('employeeId') employeeId: string, @Query('from') from: string, @Query('to') to: string, @Query('status') status: string) {
    return this.service.listPermissions({ branchId, employeeId: employeeId ? Number(employeeId) : undefined, from, to, status: status ? Number(status) : undefined });
  }
  @RequirePermissions('hr.manage')
  @Post('early-permissions') createPermission(@Body() dto: any, @CurrentUser() user: AuthUser, @CurrentBranch() branchId: number, @Req() req: Request) { return this.service.createPermission(dto, user, branchId, req.ip ?? req.socket?.remoteAddress ?? 'unknown'); }
  @RequirePermissions('hr.manage')
  @Put('early-permissions/:id/status') setPermissionStatus(@Param('id', ParseIntPipe) id: number, @Body() dto: any, @CurrentUser() user: AuthUser, @CurrentBranch() branchId: number, @Req() req: Request) { return this.service.setPermissionStatus(id, Number(dto?.status), branchId, user, req.ip ?? req.socket?.remoteAddress ?? 'unknown'); }
  @RequirePermissions('hr.manage')
  @Delete('early-permissions/:id') removePermission(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: AuthUser, @CurrentBranch() branchId: number, @Req() req: Request) { return this.service.removePermission(id, branchId, user, req.ip ?? req.socket?.remoteAddress ?? 'unknown'); }

  @RequirePermissions('hr.view')
  @Get('reports/attendance') attendanceReport(@CurrentBranch() branchId: number, @Query('from') from: string, @Query('to') to: string, @Query('employeeId') employeeId: string) {
    return this.service.attendanceDailyReport({ branchId, from, to, employeeId: employeeId ? Number(employeeId) : undefined });
  }
  @RequirePermissions('hr.view')
  @Get('reports/overtime') overtimeReport(@CurrentBranch() branchId: number, @Query('from') from: string, @Query('to') to: string, @Query('employeeId') employeeId: string) {
    return this.service.overtimeReport({ branchId, from, to, employeeId: employeeId ? Number(employeeId) : undefined });
  }
  @RequirePermissions('hr.view')
  @Get('reports/leaves-absence') leavesAbsenceReport(@CurrentBranch() branchId: number, @Query('from') from: string, @Query('to') to: string, @Query('employeeId') employeeId: string) {
    return this.service.leavesAbsenceReport({ branchId, from, to, employeeId: employeeId ? Number(employeeId) : undefined });
  }

  @RequirePermissions('hr.view')
  @Get('leaves') listLeaves(@CurrentBranch() branchId: number, @Query('employeeId') employeeId: string, @Query('status') status: string) {
    return this.service.listLeaves({ branchId, employeeId: employeeId ? Number(employeeId) : undefined, status: status ? Number(status) : undefined });
  }
  @RequirePermissions('hr.manage')
  @Post('leaves') createLeave(@Body() dto: any, @CurrentUser() user: AuthUser, @CurrentBranch() branchId: number, @Req() req: Request) { return this.service.createLeave(dto, user, branchId, req.ip ?? req.socket?.remoteAddress ?? 'unknown'); }
  @RequirePermissions('hr.manage')
  @Put('leaves/:id/status') updateLeaveStatus(@Param('id', ParseIntPipe) id: number, @Body() dto: any, @CurrentUser() user: AuthUser, @CurrentBranch() branchId: number, @Req() req: Request) { return this.service.updateLeaveStatus(id, dto.status, branchId, user, req.ip ?? req.socket?.remoteAddress ?? 'unknown'); }

  @RequirePermissions('hr.view')
  @Get('advances') listAdvances(@CurrentBranch() branchId: number, @Query('employeeId') employeeId: string, @Query('status') status: string) {
    return this.service.listAdvances({ branchId, employeeId: employeeId ? Number(employeeId) : undefined, status: status ? Number(status) : undefined });
  }
  @RequirePermissions('hr.manage')
  @Post('advances') createAdvance(@Body() dto: any, @CurrentUser() user: AuthUser, @CurrentBranch() branchId: number, @Req() req: Request) { return this.service.createAdvance(dto, user, branchId, req.ip ?? req.socket?.remoteAddress ?? 'unknown'); }
  @RequirePermissions('hr.manage')
  @Post('advances/:id/pay') payAdvance(@Param('id', ParseIntPipe) id: number, @Body() dto: any, @CurrentUser() user: AuthUser, @CurrentBranch() branchId: number, @Req() req: Request) { return this.service.payAdvance(id, dto, user, branchId, req.ip ?? req.socket?.remoteAddress ?? 'unknown'); }
  @RequirePermissions('hr.manage')
  @Delete('advances/:id') cancelAdvance(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: AuthUser, @CurrentBranch() branchId: number, @Req() req: Request) { return this.service.cancelAdvance(id, branchId, user, req.ip ?? req.socket?.remoteAddress ?? 'unknown'); }

  @RequirePermissions('hr.view')
  @Get('salaries') listSalaryPays(@CurrentBranch() branchId: number, @Query('employeeId') employeeId: string, @Query('month') month: string) {
    return this.service.listSalaryPays({ branchId, employeeId: employeeId ? Number(employeeId) : undefined, month });
  }
  @RequirePermissions('hr.view')
  @Get('salaries/:id/payslip') getPayslip(@Param('id', ParseIntPipe) id: number) { return this.service.getPayslip(id); }
  @RequirePermissions('hr.manage')
  @Post('salary') createSalaryPay(@Body() dto: any, @CurrentUser() user: AuthUser, @CurrentBranch() branchId: number, @Req() req: Request) { return this.service.createSalaryPay(dto, user, branchId, req.ip ?? req.socket?.remoteAddress ?? 'unknown'); }
  @RequirePermissions('hr.manage')
  @Post('payroll/generate') generatePayroll(@Body() dto: any, @CurrentUser() user: AuthUser, @CurrentBranch() branchId: number, @Req() req: Request) { return this.service.generatePayroll(dto, user, branchId, req.ip ?? req.socket?.remoteAddress ?? 'unknown'); }
  @RequirePermissions('hr.manage')
  @Post('payroll/pay') payPayroll(@Body() dto: any, @CurrentUser() user: AuthUser, @CurrentBranch() branchId: number, @Req() req: Request) { return this.service.payPayroll(dto, user, branchId, req.ip ?? req.socket?.remoteAddress ?? 'unknown'); }
  @RequirePermissions('hr.manage')
  @Put('salaries/:id/status') updateSalaryPayStatus(@Param('id', ParseIntPipe) id: number, @Body() dto: any, @CurrentUser() user: AuthUser, @CurrentBranch() branchId: number, @Req() req: Request) { return this.service.updateSalaryPayStatus(id, dto.status, branchId, user, req.ip ?? req.socket?.remoteAddress ?? 'unknown'); }

  @RequirePermissions('hr.view')
  @Get('reports/payroll-summary') payrollSummary(@CurrentBranch() branchId: number, @Query('month') month: string) { return this.service.payrollSummary(branchId, month); }
  @RequirePermissions('hr.view')
  @Get('reports/attendance-summary') attendanceSummary(@CurrentBranch() branchId: number, @Query('from') from: string, @Query('to') to: string) {
    return this.service.attendanceSummary({ branchId, from, to });
  }
}

@Module({
  providers: [HrService],
  controllers: [HrController],
})
export class HrModule {}
