import { Controller, Get, Injectable, Module, Res } from '@nestjs/common';
import { Response } from 'express';
import { DatabaseService } from '../../common/database/database.service';
import { Public } from '../../common/security';

/**
 * How long the database may take before the check calls it down. A health
 * probe that waits as long as a normal query is useless: a monitor needs an
 * answer in seconds, and an unreachable database usually hangs rather than
 * refusing.
 */
const DB_PROBE_TIMEOUT_MS =
  Number.parseInt(process.env.HEALTH_DB_TIMEOUT_MS ?? '2500', 10) || 2500;

export interface DatabaseHealth {
  ok: boolean;
  latencyMs: number;
  /** A short code, never the driver's message — this endpoint is public. */
  reason: 'database_timeout' | 'database_unreachable' | null;
}

@Injectable()
export class HealthService {
  constructor(private readonly db: DatabaseService) {}

  /**
   * F8 — actually touch the database. A process that answers HTTP while the
   * pool cannot reach Postgres is exactly the outage a monitor must catch, so
   * the check runs a real statement instead of reporting uptime.
   */
  async checkDatabase(): Promise<DatabaseHealth> {
    const startedAt = Date.now();
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        this.db.query('SELECT 1 AS ok'),
        new Promise((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error('health-db-timeout')), DB_PROBE_TIMEOUT_MS);
          timer.unref?.();
        }),
      ]);
      return { ok: true, latencyMs: Date.now() - startedAt, reason: null };
    } catch (error: any) {
      const timedOut = String(error?.message ?? '') === 'health-db-timeout';
      return {
        ok: false,
        latencyMs: Date.now() - startedAt,
        reason: timedOut ? 'database_timeout' : 'database_unreachable',
      };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}

/**
 * F8 — GET /api/health, public (a monitor cannot sign in).
 *
 * 200 means the API is up *and* its database answers. 503 means the database
 * did not, so the answer is distinct from the API's own 404 for an unknown
 * path: an uptime check reads the status code, not the body.
 */
@Controller('health')
export class HealthController {
  constructor(private readonly service: HealthService) {}

  @Public()
  @Get()
  async health(@Res({ passthrough: true }) res: Response) {
    const database = await this.service.checkDatabase();
    res.status(database.ok ? 200 : 503);
    return {
      status: database.ok ? 'ok' : 'down',
      checkedAt: new Date().toISOString(),
      uptimeSeconds: Math.floor(process.uptime()),
      database,
    };
  }
}

@Module({
  controllers: [HealthController],
  providers: [HealthService],
  exports: [HealthService],
})
export class HealthModule {}
