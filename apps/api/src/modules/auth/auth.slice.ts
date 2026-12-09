import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  Injectable,
  Module,
  Post,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { DatabaseService } from '../../common/database/database.service';
import {
  AuthUser,
  CurrentUser,
  Public,
  verifyPassword,
} from '../../common/security';
import { TenantRegistryService, TenantRecord } from '../../common/tenant/tenant.registry';

export interface LoginDto {
  userName: string;
  password: string;
  /** Company code — selects which company's schema the login targets. */
  companyCode?: string;
  branchId?: number;
}

/**
 * How many companies may be searched for a user name when the login carries
 * no company code. Above this the code becomes mandatory (single-company
 * installations stay friction-free; large ones stay fast).
 */
const MAX_CODE_FREE_SEARCH = 20;

@Injectable()
export class AuthService {
  constructor(
    private readonly db: DatabaseService,
    private readonly config: ConfigService,
    private readonly jwt: JwtService,
    private readonly tenants: TenantRegistryService,
  ) {}

  /**
   * Login.
   *
   * With a company code → that company. Without one → the platform
   * administrator (super admin), or — for a single-company installation —
   * the only company that owns a user with that name.
   */
  async login(dto: LoginDto) {
    const code = (dto.companyCode ?? '').trim();
    if (code) {
      const tenant = await this.tenants.findByCode(code);
      if (!tenant) throw new UnauthorizedException('كود الشركة غير صحيح');
      return this.loginTenant(tenant, dto);
    }

    // No company code: the platform administrator signs in here.
    const platformUser = await this.tenants.findPlatformUser(dto.userName ?? '');
    if (platformUser && platformUser.is_active
      && verifyPassword(dto.password ?? '', platformUser.password_hash, platformUser.password_salt)) {
      return this.loginPlatform(platformUser.platform_user_id, platformUser.user_name, platformUser.full_name);
    }

    // Fall back to the companies that own a user with this name. The search
    // is capped so a large installation cannot be turned into a slow
    // username oracle — past the cap the company code becomes mandatory.
    const all = await this.tenants.listTenants();
    const searchable = all.filter((t) => t.is_active && t.status !== 'suspended');
    if (searchable.length > MAX_CODE_FREE_SEARCH) {
      throw new UnauthorizedException('أدخل كود الشركة للمتابعة');
    }
    const candidates: TenantRecord[] = [];
    for (const tenant of searchable) {
      const match = await this.db.runInTenant(
        { schemaName: tenant.schema_name, tenantId: tenant.tenant_id, isPlatform: false },
        () => this.db.one<{ user_id: number }>(
          'SELECT user_id FROM users WHERE lower(user_name) = lower($1::text) LIMIT 1',
          [dto.userName ?? ''],
        ),
      );
      if (match) candidates.push(tenant);
    }

    if (candidates.length === 0) {
      throw new UnauthorizedException('اسم المستخدم أو كلمة المرور غير صحيحة');
    }
    if (candidates.length > 1) {
      throw new UnauthorizedException('اسم المستخدم مستخدم في أكثر من شركة — أدخل كود الشركة');
    }
    return this.loginTenant(candidates[0], dto);
  }

  /** Signs a company user in against their own schema. */
  private async loginTenant(tenant: TenantRecord, dto: LoginDto) {
    if (!tenant.is_active || tenant.status === 'suspended') {
      throw new ForbiddenException('حساب الشركة موقوف — راجع مدير المنصة');
    }
    if (!(await this.tenants.schemaExists(tenant.schema_name))) {
      throw new ForbiddenException('بيانات الشركة غير موجودة على الخادم — راجع مدير المنصة');
    }
    const scope = {
      schemaName: tenant.schema_name,
      tenantId: tenant.tenant_id,
      isPlatform: false,
    };

    return this.db.runInTenant(scope, async () => {
      const row = await this.db.one<any>(
        `SELECT user_id, user_name, full_name, default_branch_id, password_hash, password_salt,
                is_cashier, is_sales_rep, max_discount_pct, is_active
           FROM users WHERE lower(user_name) = lower($1)`,
        [dto.userName ?? ''],
      );

      if (!row || !row.is_active || !verifyPassword(dto.password ?? '', row.password_hash, row.password_salt)) {
        throw new UnauthorizedException('اسم المستخدم أو كلمة المرور غير صحيحة');
      }

      const permissions = (
        await this.db.query<{ code: string }>(
          `SELECT DISTINCT p.code
             FROM user_roles ur
             JOIN role_permissions rp ON rp.role_id = ur.role_id
             JOIN permissions p ON p.permission_id = rp.permission_id
            WHERE ur.user_id = $1`,
          [row.user_id],
        )
      ).map((r) => r.code);

      const branchRows = await this.db.query<{ branch_id: number; code: string; name: string }>(
        `SELECT b.branch_id, b.code, b.name
           FROM branches b
          WHERE b.is_active = true
            AND (EXISTS (SELECT 1 FROM user_branches ub WHERE ub.user_id = $1 AND ub.branch_id = b.branch_id)
                 OR NOT EXISTS (SELECT 1 FROM user_branches ub WHERE ub.user_id = $1))
          ORDER BY b.branch_id`,
        [row.user_id],
      );

      const branchIds = branchRows.map((b) => b.branch_id);
      const activeBranch =
        dto.branchId && branchIds.includes(dto.branchId)
          ? dto.branchId
          : row.default_branch_id ?? branchIds[0] ?? null;

      const secret = this.config.get<string>('JWT_SECRET') ?? 'wasel-dev-secret-change-me';
      const expiresIn = this.config.get<string>('JWT_EXPIRES') ?? '15m';
      const accessToken = await this.jwt.signAsync(
        {
          sub: row.user_id,
          tid: tenant.tenant_id,
          name: row.full_name,
          branch: activeBranch,
          perms: permissions,
          branches: branchIds,
        },
        { secret, expiresIn },
      );
      const refreshToken = await this.jwt.signAsync(
        { sub: row.user_id, tid: tenant.tenant_id, name: row.full_name, typ: 'refresh' },
        { secret, expiresIn: '7d' },
      );

      await this.db.query('UPDATE users SET last_login_at = now() WHERE user_id = $1', [row.user_id]);

      return {
        accessToken,
        refreshToken,
        expiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
        user: {
          userId: row.user_id,
          userName: row.user_name,
          fullName: row.full_name,
          defaultBranchId: row.default_branch_id,
          isCashier: row.is_cashier,
          isSalesRep: row.is_sales_rep,
          maxDiscountPct: Number(row.max_discount_pct),
          isPlatformAdmin: false,
        },
        permissions,
        branches: branchRows.map((b) => ({ branchId: b.branch_id, code: b.code, name: b.name })),
        activeBranchId: activeBranch,
        tenant: {
          id: tenant.tenant_id,
          code: tenant.tenant_code,
          name: tenant.company_name,
          status: tenant.status,
        },
      };
    });
  }

  /** Signs a platform administrator in (no company scope). */
  private async loginPlatform(platformUserId: number, userName: string, fullName: string) {
    const secret = this.config.get<string>('JWT_SECRET') ?? 'wasel-dev-secret-change-me';
    const expiresIn = this.config.get<string>('JWT_EXPIRES') ?? '15m';
    const accessToken = await this.jwt.signAsync(
      { sub: platformUserId, plat: true, name: fullName },
      { secret, expiresIn },
    );
    const refreshToken = await this.jwt.signAsync(
      { sub: platformUserId, plat: true, name: fullName, typ: 'refresh' },
      { secret, expiresIn: '7d' },
    );
    await this.db.query(
      'UPDATE platform.platform_users SET last_login_at = now() WHERE platform_user_id = $1::int',
      [platformUserId],
    );
    return {
      accessToken,
      refreshToken,
      expiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
      user: {
        userId: platformUserId,
        userName,
        fullName,
        defaultBranchId: null,
        isCashier: false,
        isSalesRep: false,
        maxDiscountPct: 0,
        isPlatformAdmin: true,
      },
      permissions: [],
      branches: [],
      activeBranchId: null,
      tenant: null,
    };
  }

  async refresh(refreshToken: string) {
    const secret = this.config.get<string>('JWT_SECRET') ?? 'wasel-dev-secret-change-me';
    let payload: any;
    try {
      payload = await this.jwt.verifyAsync(refreshToken, { secret });
    } catch {
      throw new UnauthorizedException('جلسة غير صالحة');
    }
    if (payload.typ !== 'refresh') throw new UnauthorizedException('نوع التوكن غير صحيح');

    // Platform administrator refresh.
    if (payload.plat) {
      const platformUser = await this.tenants.platformUserById(Number(payload.sub));
      if (!platformUser || !platformUser.is_active) throw new UnauthorizedException('المستخدم غير موجود');
      const accessToken = await this.jwt.signAsync(
        { sub: platformUser.platform_user_id, plat: true, name: platformUser.full_name },
        { secret, expiresIn: this.config.get<string>('JWT_EXPIRES') ?? '15m' },
      );
      return {
        accessToken,
        expiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
        permissions: [],
      };
    }

    // Company user refresh — the tenant is read from the token.
    const tenant = await this.tenants.findById(Number(payload.tid));
    if (!tenant) throw new UnauthorizedException('انتهت الجلسة، سجل دخول من جديد');
    if (!tenant.is_active || tenant.status === 'suspended') {
      throw new ForbiddenException('حساب الشركة موقوف — راجع مدير المنصة');
    }

    return this.db.runInTenant(
      { schemaName: tenant.schema_name, tenantId: tenant.tenant_id, isPlatform: false },
      async () => {
        const row = await this.db.one<any>(
          'SELECT user_name, is_active FROM users WHERE user_id = $1 AND is_active = true',
          [payload.sub],
        );
        if (!row) throw new UnauthorizedException('المستخدم غير موجود');

        const permissions = (
          await this.db.query<{ code: string }>(
            `SELECT DISTINCT p.code FROM user_roles ur
               JOIN role_permissions rp ON rp.role_id = ur.role_id
               JOIN permissions p ON p.permission_id = rp.permission_id
              WHERE ur.user_id = $1`,
            [payload.sub],
          )
        ).map((r) => r.code);

        const branchRows = await this.db.query<{ branch_id: number }>(
          'SELECT branch_id FROM user_branches WHERE user_id = $1',
          [payload.sub],
        );

        const accessToken = await this.jwt.signAsync(
          {
            sub: payload.sub,
            tid: tenant.tenant_id,
            name: payload.name,
            branch: payload.branch,
            perms: permissions,
            branches: branchRows.map((b) => b.branch_id),
          },
          { secret, expiresIn: this.config.get<string>('JWT_EXPIRES') ?? '15m' },
        );

        return {
          accessToken,
          expiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
          permissions,
        };
      },
    );
  }
}

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Public()
  @Post('login')
  login(@Body() dto: LoginDto) {
    return this.auth.login(dto);
  }

  @Public()
  @Post('refresh')
  refresh(@Body() body: { refreshToken: string }) {
    return this.auth.refresh(body.refreshToken);
  }

  @Get('me')
  me(@CurrentUser() user: AuthUser) {
    return user;
  }
}

@Module({
  imports: [ConfigModule],
  controllers: [AuthController],
  providers: [AuthService],
  exports: [AuthService],
})
export class AuthModule {}
