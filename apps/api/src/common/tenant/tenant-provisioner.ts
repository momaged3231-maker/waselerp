import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { DatabaseService } from '../database/database.service';
import { hashPassword } from '../password';
import { seedCompany, PERMISSIONS, ROLES } from '../../cli/seed-data';
import { cloneSchema } from './schema-clone';
import { TenantRecord } from './tenant.registry';

/** The schema every new company is cloned from. */
export const TENANT_TEMPLATE_SCHEMA = 'tenant_template';

/** The default installation — the structure the template is derived from. */
const REFERENCE_SCHEMA = 'public';

/** Days a self-registered company stays «تجريبي» (informational only). */
const TRIAL_DAYS = 14;

/** Unambiguous alphabet for a company code (no 0/O, 1/I/L). */
const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

export interface CompanyRegistration {
  companyName: string;
  ownerName: string;
  userName: string;
  password: string;
  phone?: string | null;
  email?: string | null;
}

export interface ProvisionedCompany {
  tenant: TenantRecord;
  userId: number;
  branchId: number | null;
}

/**
 * Provisions a new company.
 *
 * A company is an isolated Postgres schema. Provisioning therefore means:
 * clone the tenant template into a fresh schema, create the company's own
 * administrator inside it, and register the company in the central registry.
 *
 * The whole thing runs in one transaction: a failure leaves neither a half
 * built schema nor a registry row.
 */
@Injectable()
export class TenantProvisioner implements OnModuleInit {
  private readonly logger = new Logger(TenantProvisioner.name);
  private templatePromise: Promise<void> | null = null;

  constructor(private readonly db: DatabaseService) {}

  async onModuleInit(): Promise<void> {
    try {
      await this.ensureTemplate();
    } catch (error: any) {
      // A missing template must not take the whole API down — registration
      // reports the failure to the visitor, everything else keeps working.
      this.logger.error(
        `تعذر تجهيز قالب الشركات (${TENANT_TEMPLATE_SCHEMA}): ${error?.message ?? error}`,
      );
    }
  }

  /**
   * Makes sure the tenant template exists and is current.
   *
   * The template holds the whole company structure plus the reference data
   * (permissions, chart of accounts, settings, …) and *no* user. It is built
   * by copying the structure of the default installation — the SQL files that
   * create it live in the repository, not on the server, so the running API
   * derives the template from the database it already has.
   *
   * The template is rebuilt whenever the default installation has moved ahead
   * (a new migration was applied to it), so a company created tomorrow is
   * never one migration behind.
   */
  async ensureTemplate(): Promise<void> {
    if (!this.templatePromise) {
      this.templatePromise = this.buildTemplateIfMissing().finally(() => {
        this.templatePromise = null;
      });
    }
    await this.templatePromise;
  }

  private async buildTemplateIfMissing(): Promise<void> {
    const ready = await this.templateIsUsable();
    if (ready) return;

    this.logger.log(`تجهيز قالب الشركات (${TENANT_TEMPLATE_SCHEMA})…`);
    const started = Date.now();
    await this.db.transaction(async (client) => {
      await client.query(`DROP SCHEMA IF EXISTS "${TENANT_TEMPLATE_SCHEMA}" CASCADE`);
      await cloneSchema(client, REFERENCE_SCHEMA, TENANT_TEMPLATE_SCHEMA, { copyData: false });
      // The migration ledger travels with the template, so a later migration
      // of a company schema knows what has already been applied.
      // (A fresh database that has not been migrated yet has no ledger — the
      // template simply starts without one.)
      const hasLedger = await client.query<{ reg: string | null }>(
        `SELECT to_regclass($1::text) AS reg`,
        [`"${REFERENCE_SCHEMA}".schema_migrations`],
      );
      if (hasLedger.rows[0]?.reg) {
        await client.query(
          `INSERT INTO "${TENANT_TEMPLATE_SCHEMA}".schema_migrations (filename, applied_at)
           SELECT filename, applied_at FROM "${REFERENCE_SCHEMA}".schema_migrations
           ON CONFLICT (filename) DO NOTHING`,
        );
      } else {
        this.logger.warn('لا يوجد سجل ترحيلات في التثبيت الافتراضي — تم تخطيه');
      }
      // The reference data (permissions, roles, accounts, settings, …).
      await client.query(`SET LOCAL search_path TO "${TENANT_TEMPLATE_SCHEMA}"`);
      await seedCompany(client, { createAdmin: false });
    });
    this.logger.log(`تم تجهيز قالب الشركات في ${Date.now() - started}ms`);
  }

  /**
   * True when the template exists, carries a company structure, and is not
   * behind the default installation.
   *
   * Two yardsticks:
   *   1. the migration ledger — a migration applied to `public` but not to the
   *      template means the template is one step behind, and the companies
   *      created from it would start with an old schema;
   *   2. the reference data — the template must carry exactly the permissions
   *      and roles the seeder installs, and *no* user. A template that lost
   *      them (or that inherited a broken counter) is rebuilt rather than
   *      copied into every new company.
   */
  private async templateIsUsable(): Promise<boolean> {
    const tables = await this.db.one<{ c: number }>(
      `SELECT count(*)::int AS c
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = $1::text AND c.relkind = 'r'`,
      [TENANT_TEMPLATE_SCHEMA],
    );
    if (Number(tables?.c ?? 0) === 0) return false;

    const ledger = await this.db.one<{ behind: number }>(
      `SELECT count(*)::int AS behind
         FROM "${REFERENCE_SCHEMA}".schema_migrations ref
        WHERE NOT EXISTS (
          SELECT 1 FROM "${TENANT_TEMPLATE_SCHEMA}".schema_migrations tpl
           WHERE tpl.filename = ref.filename
        )`,
    ).catch(() => null);
    if (ledger && Number(ledger.behind ?? 0) > 0) {
      this.logger.log(
        `قالب الشركات متأخر بـ ${ledger.behind} ترحيل — سيُعاد بناؤه`,
      );
      return false;
    }

    const reference = await this.db.one<{ permissions: number; roles: number; users: number }>(
      `SELECT (SELECT count(*)::int FROM "${TENANT_TEMPLATE_SCHEMA}".permissions) AS permissions,
              (SELECT count(*)::int FROM "${TENANT_TEMPLATE_SCHEMA}".roles) AS roles,
              (SELECT count(*)::int FROM "${TENANT_TEMPLATE_SCHEMA}".users) AS users`,
    ).catch(() => null);
    if (
      !reference ||
      Number(reference.permissions) !== PERMISSIONS.length ||
      Number(reference.roles) !== ROLES.length ||
      Number(reference.users) !== 0
    ) {
      this.logger.log(
        `بيانات القالب غير سليمة (${reference?.permissions ?? 0} صلاحية · ` +
        `${reference?.roles ?? 0} دور · ${reference?.users ?? 0} مستخدم) — سيُعاد بناؤه`,
      );
      return false;
    }
    return true;
  }

  /**
   * Creates a company: a fresh schema, its own administrator, and a registry
   * row. Returns the registry record so the caller can sign the new
   * administrator in.
   *
   * The whole thing runs in one transaction: a failure leaves neither a half
   * built schema nor a registry row (PostgreSQL rolls DDL back with the
   * transaction, so a rejected company leaves nothing behind).
   */
  async provisionCompany(input: CompanyRegistration): Promise<ProvisionedCompany> {
    await this.ensureTemplate();

    // Two visitors can pick the same code at the same moment — the unique
    // constraint settles it, and the loser simply tries again with a new code.
    let lastError: unknown = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      const code = await this.allocateCompanyCode();
      try {
        return await this.provisionWithCode(code, input);
      } catch (error: any) {
        lastError = error;
        if (error?.code !== '23505') throw error;
        this.logger.warn(`كود الشركة «${code}» تصادم مع تسجيل آخر — إعادة المحاولة`);
      }
    }
    throw lastError ?? new Error('تعذر إنشاء الشركة — حاول مرة أخرى');
  }

  /** One provisioning attempt with a given company code. */
  private async provisionWithCode(
    code: string,
    input: CompanyRegistration,
  ): Promise<ProvisionedCompany> {
    const schema = `tenant_${code.toLowerCase()}`;
    const { hash, salt } = hashPassword(input.password);

    const provisioned = await this.db.transaction(async (client) => {
      // 1) the company's own schema — a copy of the template.
      await cloneSchema(client, TENANT_TEMPLATE_SCHEMA, schema, { copyData: true });

      // 2) the template carries no user; make sure of it before adding one.
      await client.query(`DELETE FROM "${schema}".user_roles`);
      await client.query(`DELETE FROM "${schema}".users`);

      // 3) the company's administrator, attached to the main branch.
      const branch = await client.query<{ branch_id: number }>(
        `SELECT branch_id FROM "${schema}".branches WHERE code = 'MAIN' LIMIT 1`,
      );
      const branchId = branch.rows[0]?.branch_id ?? null;
      const user = await client.query<{ user_id: number }>(
        `INSERT INTO "${schema}".users
           (user_name, full_name, password_hash, password_salt, max_discount_pct,
            is_active, is_cashier, default_branch_id, email, phone)
         VALUES ($1::text, $2::text, $3::text, $4::text, 100, true, true, $5::int, $6::text, $7::text)
         RETURNING user_id`,
        [input.userName, input.ownerName, hash, salt, branchId, input.email ?? null, input.phone ?? null],
      );
      const userId = Number(user.rows[0].user_id);
      await client.query(
        `INSERT INTO "${schema}".user_roles (user_id, role_id)
         SELECT $1::int, role_id FROM "${schema}".roles WHERE name = 'مدير النظام'`,
        [userId],
      );

      // 4) the company's profile (used on invoices and receipts).
      await client.query(
        `UPDATE "${schema}".app_settings SET setting_value = $1::text, updated_at = now()
          WHERE setting_key = 'CompanyName'`,
        [input.companyName],
      );
      if (input.phone) {
        await client.query(
          `UPDATE "${schema}".app_settings SET setting_value = $1::text, updated_at = now()
            WHERE setting_key = 'CompanyPhone'`,
          [input.phone],
        );
      }

      // 5) the central registry.
      const inserted = await client.query<{ tenant_id: number }>(
        `INSERT INTO platform.tenants
           (tenant_code, schema_name, company_name, status, trial_ends_at, is_active)
         VALUES ($1::text, $2::text, $3::text, 'trial', CURRENT_DATE + $4::int, true)
         RETURNING tenant_id`,
        [code, schema, input.companyName, TRIAL_DAYS],
      );
      return { tenantId: Number(inserted.rows[0].tenant_id), userId, branchId };
    });

    const tenant = await this.db.one<TenantRecord>(
      `SELECT tenant_id, tenant_code, schema_name, company_name, status, trial_ends_at,
              is_active, notes, created_at
         FROM platform.tenants WHERE tenant_id = $1::int`,
      [provisioned.tenantId],
    );
    if (!tenant) throw new Error('تعذر تسجيل الشركة الجديدة');

    return { tenant, userId: provisioned.userId, branchId: provisioned.branchId };
  }

  /** A free company code — six unambiguous characters. */
  private async allocateCompanyCode(): Promise<string> {
    for (let attempt = 0; attempt < 12; attempt++) {
      const bytes = randomBytes(6);
      let code = '';
      for (const byte of bytes) code += CODE_ALPHABET[byte % CODE_ALPHABET.length];
      const exists = await this.db.one<{ c: number }>(
        'SELECT count(*)::int AS c FROM platform.tenants WHERE tenant_code = $1::text',
        [code],
      );
      if (Number(exists?.c ?? 0) === 0) return code;
    }
    throw new Error('تعذر توليد كود شركة فريد — حاول مرة أخرى');
  }
}
