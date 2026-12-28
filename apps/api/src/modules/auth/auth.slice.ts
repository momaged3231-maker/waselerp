import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpException,
  Injectable,
  Module,
  Post,
  Req,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { Request } from 'express';
import { DatabaseService } from '../../common/database/database.service';
import { resolveJwtSecret } from '../../common/jwt-secret';
import { hashPassword, PUBLISHED_PASSWORDS } from '../../common/password';
import {
  AuthUser,
  CurrentUser,
  Public,
  verifyPassword,
} from '../../common/security';
import { TenantRegistryService, TenantRecord } from '../../common/tenant/tenant.registry';
import { TenantProvisioner } from '../../common/tenant/tenant-provisioner';

export interface LoginDto {
  userName: string;
  password: string;
  /** Company code — selects which company's schema the login targets. */
  companyCode?: string;
  branchId?: number;
}

export interface RegisterDto {
  companyName: string;
  ownerName: string;
  userName: string;
  password: string;
  phone?: string;
  email?: string;
}

/**
 * How many companies may be searched for a user name when the login carries
 * no company code. Above this the code becomes mandatory (single-company
 * installations stay friction-free; large ones stay fast).
 */
const MAX_CODE_FREE_SEARCH = 20;

/**
 * How many companies one visitor may create per hour.
 *
 * Registration is a public door that provisions a whole database schema, so
 * it needs a brake: without one, a single script could fill the database
 * with empty schemas. The limit is generous enough for a shared office
 * connection and still stops the abuse.
 */
const REGISTER_LIMIT_PER_HOUR = Number.parseInt(
  process.env.REGISTER_LIMIT_PER_HOUR ?? '10',
  10,
) || 10;
const REGISTER_WINDOW_MS = 60 * 60 * 1000;

@Injectable()
export class AuthService {
  /** Registration attempts per IP — a sliding one-hour window. */
  private readonly registerHits = new Map<string, number[]>();

  constructor(
    private readonly db: DatabaseService,
    private readonly config: ConfigService,
    private readonly jwt: JwtService,
    private readonly tenants: TenantRegistryService,
    private readonly provisioner: TenantProvisioner,
  ) {}

  /**
   * Self-registration — a visitor creates their own company.
   *
   * The company gets its own Postgres schema (a clone of the tenant
   * template), its own administrator, and a registry row; the new
   * administrator is signed in immediately, so the visitor lands inside their
   * own ERP without typing anything again.
   */
  async register(dto: RegisterDto, ip: string) {
    // The attempt is counted before it is validated: a script that floods the
    // endpoint with invalid forms must not get a free pass.
    this.assertRegistrationAllowed(ip);
    const input = this.validateRegistration(dto);

    const { tenant } = await this.provisioner.provisionCompany(input);

    await this.tenants.logPlatformAction({
      platformUserId: null,
      action: 'tenant.register',
      entity: 'tenant',
      entityId: tenant.tenant_id,
      details: `تسجيل جديد: ${tenant.tenant_code} — ${tenant.company_name} (المستخدم ${input.userName})`,
      ip,
    });

    const session = await this.loginTenant(tenant, {
      userName: input.userName,
      password: input.password,
    });

    return {
      ...session,
      /** The code the visitor needs to sign in again — shown once, in big letters. */
      companyCode: tenant.tenant_code,
      companyName: tenant.company_name,
      trialEndsAt: tenant.trial_ends_at,
    };
  }

  /**
   * The registration brake — at most `REGISTER_LIMIT_PER_HOUR` attempts per
   * IP per hour.
   */
  private assertRegistrationAllowed(ip: string): void {
    const key = ip || 'unknown';
    const now = Date.now();
    const hits = (this.registerHits.get(key) ?? []).filter(
      (stamp) => now - stamp < REGISTER_WINDOW_MS,
    );
    if (hits.length >= REGISTER_LIMIT_PER_HOUR) {
      throw new HttpException(
        'تم تجاوز عدد التسجيلات المسموح بها من هذا الجهاز — حاول مرة أخرى بعد ساعة',
        429,
      );
    }
    hits.push(now);
    this.registerHits.set(key, hits);

    // The map must not grow without bound — drop the windows that expired.
    if (this.registerHits.size > 2000) {
      for (const [ipKey, stamps] of this.registerHits) {
        const alive = stamps.filter((stamp) => now - stamp < REGISTER_WINDOW_MS);
        if (alive.length === 0) this.registerHits.delete(ipKey);
        else this.registerHits.set(ipKey, alive);
      }
    }
  }

  /** Validates the registration form — every message is in Arabic. */
  private validateRegistration(dto: RegisterDto) {
    const companyName = (dto.companyName ?? '').trim();
    const ownerName = (dto.ownerName ?? '').trim();
    const userName = (dto.userName ?? '').trim();
    const password = dto.password ?? '';
    const phone = (dto.phone ?? '').trim() || null;
    const email = (dto.email ?? '').trim() || null;

    if (companyName.length < 2 || companyName.length > 200) {
      throw new BadRequestException('اسم الشركة يجب أن يكون بين حرفين و200 حرف');
    }
    if (ownerName.length < 2 || ownerName.length > 200) {
      throw new BadRequestException('اسم المالك يجب أن يكون بين حرفين و200 حرف');
    }
    if (!/^[A-Za-z0-9._-]{3,64}$/.test(userName)) {
      throw new BadRequestException('اسم المستخدم يجب أن يكون 3 إلى 64 حرفًا إنجليزيًا أو رقمًا (بدون مسافات)');
    }
    if (password.length < 8) {
      throw new BadRequestException('كلمة المرور يجب أن تكون 8 أحرف على الأقل');
    }
    if (password.length > 200) {
      throw new BadRequestException('كلمة المرور طويلة جدًا');
    }
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
      throw new BadRequestException('البريد الإلكتروني غير صحيح');
    }
    if (phone && phone.length > 40) {
      throw new BadRequestException('رقم الهاتف طويل جدًا');
    }

    return { companyName, ownerName, userName, password, phone, email };
  }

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
      return this.loginPlatform(
        platformUser.platform_user_id,
        platformUser.user_name,
        platformUser.full_name,
        Number((platformUser as any).token_version ?? 0),
      );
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
  async loginTenant(tenant: TenantRecord, dto: LoginDto) {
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
                is_cashier, is_sales_rep, max_discount_pct, is_active, token_version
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

      const secret = resolveJwtSecret(this.config);
      const expiresIn = this.config.get<string>('JWT_EXPIRES') ?? '15m';
      // F8 - the token names the session version it was signed with. The guard
      // compares it with the row on every request, so bumping the column ends
      // this session without a revocation table.
      const tokenVersion = Number(row.token_version ?? 0);
      const accessToken = await this.jwt.signAsync(
        {
          sub: row.user_id,
          tid: tenant.tenant_id,
          name: row.full_name,
          branch: activeBranch,
          perms: permissions,
          branches: branchIds,
          tv: tokenVersion,
        },
        { secret, expiresIn },
      );
      const refreshToken = await this.jwt.signAsync(
        { sub: row.user_id, tid: tenant.tenant_id, name: row.full_name, typ: 'refresh', tv: tokenVersion },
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
  private async loginPlatform(
    platformUserId: number,
    userName: string,
    fullName: string,
    tokenVersion = 0,
  ) {
    const secret = resolveJwtSecret(this.config);
    const expiresIn = this.config.get<string>('JWT_EXPIRES') ?? '15m';
    const accessToken = await this.jwt.signAsync(
      { sub: platformUserId, plat: true, name: fullName, tv: tokenVersion },
      { secret, expiresIn },
    );
    const refreshToken = await this.jwt.signAsync(
      { sub: platformUserId, plat: true, name: fullName, typ: 'refresh', tv: tokenVersion },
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
    const secret = resolveJwtSecret(this.config);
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
      // F8 - a refresh token from before the password change is dead too,
      // otherwise the 7-day refresh would quietly restore the session.
      const platformVersion = Number((platformUser as any).token_version ?? 0);
      if (Number(payload.tv ?? 0) !== platformVersion) {
        throw new UnauthorizedException('انتهت الجلسة، سجل دخول من جديد');
      }
      const accessToken = await this.jwt.signAsync(
        { sub: platformUser.platform_user_id, plat: true, name: platformUser.full_name, tv: platformVersion },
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
          'SELECT user_name, is_active, token_version FROM users WHERE user_id = $1 AND is_active = true',
          [payload.sub],
        );
        if (!row) throw new UnauthorizedException('المستخدم غير موجود');
        // F8 - the refresh token carries the version it was signed with; a
        // password change or a permission loss makes it stale, so it can no
        // longer mint a fresh access token.
        const tokenVersion = Number(row.token_version ?? 0);
        if (Number(payload.tv ?? 0) !== tokenVersion) {
          throw new UnauthorizedException('انتهت الجلسة، سجل دخول من جديد');
        }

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
            tv: tokenVersion,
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

  /** Minimum length for a password a user chooses for themselves. */
  static readonly MIN_PASSWORD_LENGTH = 10;

  /**
   * F7 — change your own password. The current password must be proven, the
   * new one has a floor of 10 characters, and the seeded/published values are
   * refused so the old README credential cannot be replaced by the next one.
   */
  async changePassword(
    user: AuthUser,
    body: { currentPassword?: string; newPassword?: string },
  ): Promise<{
    changed: boolean;
    /** F8 - a pair signed with the new session version, for this device. */
    accessToken: string;
    refreshToken: string;
    expiresAt: string;
    permissions: string[];
  }> {
    const current = String(body?.currentPassword ?? '');
    const next = String(body?.newPassword ?? '');
    if (!current) throw new BadRequestException('كلمة المرور الحالية مطلوبة');
    if (next.length < AuthService.MIN_PASSWORD_LENGTH) {
      throw new BadRequestException(
        `كلمة المرور الجديدة يجب أن تكون ${AuthService.MIN_PASSWORD_LENGTH} أحرف على الأقل`,
      );
    }
    if (next === current) {
      throw new BadRequestException('كلمة المرور الجديدة يجب أن تختلف عن الحالية');
    }
    if (PUBLISHED_PASSWORDS.has(next.toLowerCase())) {
      throw new BadRequestException('كلمة المرور هذه منشورة في المستودع — اختر غيرها');
    }

    const row = await this.db.one<any>(
      'SELECT user_id, password_hash, password_salt FROM users WHERE user_id = $1',
      [user.userId],
    );
    if (!row || !verifyPassword(current, row.password_hash, row.password_salt)) {
      throw new UnauthorizedException('كلمة المرور الحالية غير صحيحة');
    }

    const { hash, salt } = hashPassword(next);
    const updated = await this.db.one<any>(
      `UPDATE users
          SET password_hash = $2, password_salt = $3, token_version = token_version + 1
        WHERE user_id = $1
        RETURNING token_version`,
      [user.userId, hash, salt],
    );
    const tokenVersion = Number(updated?.token_version ?? 0);

    // F8 - every token signed before that statement is now behind the version,
    // so every other device is signed out on its next request. This device is
    // handed a pair signed with the new version, so the person who changed the
    // password stays where they are.
    const secret = resolveJwtSecret(this.config);
    const expiresIn = this.config.get<string>('JWT_EXPIRES') ?? '15m';
    const accessToken = await this.jwt.signAsync(
      {
        sub: user.userId,
        tid: user.tenantId,
        name: user.fullName,
        branch: user.defaultBranchId,
        perms: user.permissions,
        branches: user.branchIds,
        tv: tokenVersion,
      },
      { secret, expiresIn },
    );
    const refreshToken = await this.jwt.signAsync(
      { sub: user.userId, tid: user.tenantId, name: user.fullName, typ: 'refresh', tv: tokenVersion },
      { secret, expiresIn: '7d' },
    );

    return {
      changed: true,
      accessToken,
      refreshToken,
      expiresAt: new Date(Date.now() + 15 * 60 * 1000).toISOString(),
      permissions: user.permissions ?? [],
    };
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

  /**
   * Self-registration — creates a company and signs its administrator in.
   * Public by design: this is the door a visitor comes through.
   */
  @Public()
  @Post('register')
  register(@Body() dto: RegisterDto, @Req() request: Request) {
    return this.auth.register(dto, request.ip ?? '');
  }

  @Public()
  @Post('refresh')
  refresh(@Body() body: { refreshToken: string }) {
    return this.auth.refresh(body.refreshToken);
  }

  /**
   * F7 — a user could not change their own password: only an administrator
   * could reset it, so the seeded `admin123` (published in the README) had no
   * way out of the account. Anyone signed in may change their own password
   * here, and must prove they know the current one.
   */
  @Post('change-password')
  changePassword(
    @CurrentUser() user: AuthUser,
    @Body() body: { currentPassword?: string; newPassword?: string },
  ) {
    return this.auth.changePassword(user, body);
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
