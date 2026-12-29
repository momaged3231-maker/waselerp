import { UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { timingSafeEqual } from 'node:crypto';
import { Request } from 'express';

/**
 * The shared secret behind every `/api/cron/*` entry point.
 *
 * These routes are `@Public()` — the JWT guard never runs on them, because the
 * caller is a scheduler (Vercel cron, an external cron, a manual curl), not a
 * logged-in user. The secret is therefore the only thing standing between the
 * internet and a job that writes to the ledger or takes a database dump, so it
 * is read from the environment only, never from a default, and never echoed
 * back in an error message.
 *
 * Two names are accepted because two schedulers send different ones: Vercel
 * cron sends `Authorization: Bearer $CRON_SECRET` automatically, while our own
 * callers send `x-scheduler-secret`.
 */
export function opsSecret(config: ConfigService | null, env: NodeJS.ProcessEnv = process.env): string | null {
  const value =
    config?.get<string>('SCHEDULER_SECRET') ??
    env.SCHEDULER_SECRET ??
    config?.get<string>('CRON_SECRET') ??
    env.CRON_SECRET ??
    null;
  return value ? String(value) : null;
}

/** Constant-time comparison — a secret must not leak its prefix through timing. */
function sameSecret(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * Refuses the request unless it carries the shared secret.
 *
 * `missing` is the message used when no secret is configured at all: the route
 * is then closed, not open. That distinction matters in production — a
 * deployment that never got the environment variable should fail loudly and
 * visibly rather than silently accept every caller.
 */
export function assertOpsSecret(
  req: Request | { headers?: Record<string, unknown> },
  config: ConfigService | null,
  missing = 'سر التشغيل غير مضبوط — لا يمكن تشغيل المهمة من الخارج',
): true {
  const expected = opsSecret(config);
  if (!expected) throw new UnauthorizedException(missing);

  const headers = (req?.headers ?? {}) as Record<string, unknown>;
  const header = String(headers['x-scheduler-secret'] ?? '');
  const bearer = String(headers.authorization ?? '').replace(/^Bearer\s+/i, '');

  if ((header && sameSecret(header, expected)) || (bearer && sameSecret(bearer, expected))) return true;
  throw new UnauthorizedException('سر التشغيل غير صحيح');
}
