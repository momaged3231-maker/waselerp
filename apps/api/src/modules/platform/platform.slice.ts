import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Injectable,
  Module,
  NotFoundException,
  Param,
  ParseIntPipe,
  Patch,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { Request } from 'express';
import { DatabaseService } from '../../common/database/database.service';
import { AuthUser, CurrentUser, Platform, hashPassword, verifyPassword } from '../../common/security';
import { TenantRegistryService, TenantRecord } from '../../common/tenant/tenant.registry';
import { assertSafeSchemaName } from '../../common/tenant/tenant-context';

/**
 * Platform console — the super administrator's view of the installation.
 *
 * Everything here addresses the central registry (`platform.*`) or the
 * company schemas themselves; it never touches a company's business tables.
 * The endpoints are marked `@Platform()`, so only a platform administrator
 * (a token with `plat: true`) may reach them — a company user gets 403.
 */
@Injectable()
export class PlatformService {
  constructor(
    private readonly db: DatabaseService,
    private readonly tenants: TenantRegistryService,
  ) {}

  // ------------------------------------------------------------------ //
  // Companies
  // ------------------------------------------------------------------ //
  async listTenants() {
    const rows = await this.db.query<any>(
      // The camelCase aliases are quoted: an unquoted `AS schemaName` folds to
      // `schemaname` in Postgres and the row would come back with no key.
      `SELECT tenant_id AS id, tenant_code AS code, schema_name AS "schemaName",
              company_name AS name, status, trial_ends_at AS "trialEndsAt",
              is_active AS "isActive", notes, created_at AS "createdAt", updated_at AS "updatedAt"
         FROM platform.tenants
        ORDER BY tenant_id`,
    );

    const companies = [];
    for (const row of rows) {
      companies.push({ ...row, userCount: await this.countUsers(row.schemaName) });
    }

    const summary = {
      total: companies.length,
      active: companies.filter((c) => c.isActive).length,
      suspended: companies.filter((c) => !c.isActive).length,
      trial: companies.filter((c) => c.status === 'trial').length,
      paid: companies.filter((c) => c.status === 'paid').length,
    };
    return { companies, summary };
  }

  /** Number of users in a company schema (0 when the schema is missing). */
  private async countUsers(schemaName: string): Promise<number> {
    let schema: string;
    try {
      schema = assertSafeSchemaName(schemaName);
    } catch {
      return 0;
    }
    try {
      const row = await this.db.one<{ c: number }>(
        `SELECT count(*)::int AS c FROM "${schema}".users`,
      );
      return Number(row?.c ?? 0);
    } catch {
      return 0;
    }
  }

  /**
   * Billing status — «تجريبي» or «مدفوع» only (no plan tiers), plus an
   * optional trial end date. An expired trial never locks anything: the
   * owner decides by hand.
   */
  async setBilling(
    id: number,
    body: { status?: string; trialEndsAt?: string | null },
    actor: AuthUser,
    ip: string,
  ) {
    const tenant = await this.requireTenant(id);
    const status = (body.status ?? tenant.status ?? '').trim();
    if (status !== 'trial' && status !== 'paid') {
      throw new BadRequestException('حالة الاشتراك يجب أن تكون «تجريبي» أو «مدفوع»');
    }

    let trialEndsAt: string | null = tenant.trial_ends_at ?? null;
    if (status === 'paid') {
      trialEndsAt = null; // a paid company has no trial end
    } else if (body.trialEndsAt !== undefined && body.trialEndsAt !== null && body.trialEndsAt !== '') {
      trialEndsAt = this.normalizeDate(body.trialEndsAt);
    } else if (body.trialEndsAt === null || body.trialEndsAt === '') {
      trialEndsAt = null;
    }

    await this.db.query(
      `UPDATE platform.tenants
          SET status = $2::text, trial_ends_at = $3::date, updated_at = now()
        WHERE tenant_id = $1::int`,
      [id, status, trialEndsAt],
    );
    await this.tenants.logPlatformAction({
      platformUserId: actor.userId,
      action: 'tenant.billing',
      entity: 'tenant',
      entityId: id,
      details: `الحالة: ${status === 'paid' ? 'مدفوع' : 'تجريبي'}${trialEndsAt ? ` — نهاية التجربة: ${trialEndsAt}` : ''}`,
      ip,
    });
    return this.tenantView(id);
  }

  /** Activates or suspends a company. Suspension takes effect immediately. */
  async setActivation(
    id: number,
    body: { isActive?: boolean },
    actor: AuthUser,
    ip: string,
  ) {
    const tenant = await this.requireTenant(id);
    const isActive = body.isActive === undefined ? !tenant.is_active : !!body.isActive;

    await this.db.query(
      `UPDATE platform.tenants SET is_active = $2::boolean, updated_at = now() WHERE tenant_id = $1::int`,
      [id, isActive],
    );
    await this.tenants.logPlatformAction({
      platformUserId: actor.userId,
      action: isActive ? 'tenant.activate' : 'tenant.suspend',
      entity: 'tenant',
      entityId: id,
      details: `${tenant.tenant_code} — ${tenant.company_name}`,
      ip,
    });
    return this.tenantView(id);
  }

  /**
   * Final delete — drops the company schema and removes it from the registry.
   * Irreversible by design, so the company code must be typed to confirm.
   * The default installation (`public`) can never be deleted.
   */
  async deleteTenant(id: number, body: { confirm?: string }, actor: AuthUser, ip: string) {
    const tenant = await this.requireTenant(id);
    if (tenant.schema_name === 'public') {
      throw new BadRequestException(
        'لا يمكن حذف الشركة الافتراضية (المخطط public) — يمكنك إيقافها بدلًا من حذفها',
      );
    }
    const expected = (tenant.tenant_code ?? '').trim().toUpperCase();
    const typed = (body.confirm ?? '').trim().toUpperCase();
    if (!expected || typed !== expected) {
      throw new BadRequestException(`اكتب كود الشركة «${tenant.tenant_code}» للتأكيد`);
    }
    const schema = assertSafeSchemaName(tenant.schema_name);

    await this.db.transaction(async (client) => {
      await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      await client.query('DELETE FROM platform.tenants WHERE tenant_id = $1::int', [id]);
      await this.tenants.logPlatformAction(
        {
          platformUserId: actor.userId,
          action: 'tenant.delete',
          entity: 'tenant',
          entityId: id,
          details: `حذف نهائي: ${tenant.tenant_code} — ${tenant.company_name} (المخطط ${schema})`,
          ip,
        },
        client,
      );
    });

    return { deleted: true, tenantId: id, code: tenant.tenant_code };
  }

  // ------------------------------------------------------------------ //
  // Audit trail
  // ------------------------------------------------------------------ //
  async listAudit(limitRaw?: string) {
    const limit = Math.min(Math.max(Number(limitRaw ?? 100) || 100, 1), 500);
    return this.db.query<any>(
      `SELECT a.audit_id AS "auditId", a.action, a.entity, a.entity_id AS "entityId",
              a.details, a.ip, a.created_at AS "createdAt",
              u.user_name AS "userName", u.full_name AS "userFullName"
         FROM platform.platform_audit_log a
         LEFT JOIN platform.platform_users u ON u.platform_user_id = a.platform_user_id
        ORDER BY a.created_at DESC, a.audit_id DESC
        LIMIT $1::int`,
      [limit],
    );
  }

  // ------------------------------------------------------------------ //
  // The platform administrator's own password
  // ------------------------------------------------------------------ //
  async changePassword(body: { currentPassword?: string; newPassword?: string }, actor: AuthUser, ip: string) {
    const current = body.currentPassword ?? '';
    const next = body.newPassword ?? '';
    if (next.length < 8) throw new BadRequestException('كلمة المرور الجديدة يجب أن تكون 8 أحرف على الأقل');
    const record = await this.tenants.platformUserById(actor.userId);
    if (!record) throw new NotFoundException('مدير المنصة غير موجود');
    if (!verifyPassword(current, record.password_hash, record.password_salt)) {
      throw new BadRequestException('كلمة المرور الحالية غير صحيحة');
    }
    const { hash, salt } = hashPassword(next);
    // F8 - bump the session version so every console session opened with the
    // old password stops working, this one included: the console signs in
    // again with the new password it just set.
    await this.db.query(
      `UPDATE platform.platform_users
          SET password_hash = $2::text, password_salt = $3::text, token_version = token_version + 1
        WHERE platform_user_id = $1::int`,
      [actor.userId, hash, salt],
    );
    await this.tenants.logPlatformAction({
      platformUserId: actor.userId,
      action: 'platform.password',
      entity: 'platform_user',
      entityId: actor.userId,
      details: 'تغيير كلمة مرور مدير المنصة',
      ip,
    });
    return { changed: true };
  }

  // ------------------------------------------------------------------ //
  // Helpers
  // ------------------------------------------------------------------ //
  private async requireTenant(id: number): Promise<TenantRecord> {
    if (!Number.isFinite(id)) throw new BadRequestException('رقم الشركة غير صحيح');
    const tenant = await this.tenants.findById(id);
    if (!tenant) throw new NotFoundException('الشركة غير موجودة');
    return tenant;
  }

  private async tenantView(id: number) {
    const tenant = await this.tenants.findById(id);
    if (!tenant) throw new NotFoundException('الشركة غير موجودة');
    return {
      id: tenant.tenant_id,
      code: tenant.tenant_code,
      schemaName: tenant.schema_name,
      name: tenant.company_name,
      status: tenant.status,
      trialEndsAt: tenant.trial_ends_at,
      isActive: tenant.is_active,
      notes: tenant.notes,
      createdAt: tenant.created_at,
      userCount: await this.countUsers(tenant.schema_name),
    };
  }

  /** Accepts `YYYY-MM-DD` only — a calendar date, never an instant. */
  private normalizeDate(value: string): string {
    const text = (value ?? '').trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(text)) {
      throw new BadRequestException('تاريخ نهاية التجربة يجب أن يكون YYYY-MM-DD');
    }
    const [year, month, day] = text.split('-').map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));
    if (
      date.getUTCFullYear() !== year ||
      date.getUTCMonth() !== month - 1 ||
      date.getUTCDate() !== day
    ) {
      throw new BadRequestException('تاريخ نهاية التجربة غير صحيح');
    }
    return text;
  }
}

@Controller('platform')
@Platform()
export class PlatformController {
  constructor(private readonly platform: PlatformService) {}

  @Get('tenants')
  listTenants() {
    return this.platform.listTenants();
  }

  @Patch('tenants/:id/billing')
  setBilling(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: { status?: string; trialEndsAt?: string | null },
    @CurrentUser() actor: AuthUser,
    @Req() request: Request,
  ) {
    return this.platform.setBilling(id, body, actor, request.ip ?? '');
  }

  @Patch('tenants/:id/activation')
  setActivation(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: { isActive?: boolean },
    @CurrentUser() actor: AuthUser,
    @Req() request: Request,
  ) {
    return this.platform.setActivation(id, body, actor, request.ip ?? '');
  }

  @Delete('tenants/:id')
  deleteTenant(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: { confirm?: string },
    @CurrentUser() actor: AuthUser,
    @Req() request: Request,
  ) {
    return this.platform.deleteTenant(id, body, actor, request.ip ?? '');
  }

  @Get('audit')
  listAudit(@Query('limit') limit?: string) {
    return this.platform.listAudit(limit);
  }

  @Post('account/password')
  changePassword(
    @Body() body: { currentPassword?: string; newPassword?: string },
    @CurrentUser() actor: AuthUser,
    @Req() request: Request,
  ) {
    return this.platform.changePassword(body, actor, request.ip ?? '');
  }
}

@Module({
  controllers: [PlatformController],
  providers: [PlatformService],
})
export class PlatformModule {}
