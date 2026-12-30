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
 * TWO NAMES, TWO VALUES — and either one is enough.
 * Vercel cron attaches `Authorization: Bearer $CRON_SECRET` to every invocation
 * it makes, but only when a `CRON_SECRET` environment variable exists on the
 * deployment. Our own callers (the ops runbook, a hand-triggered nightly) send
 * `x-scheduler-secret: $SCHEDULER_SECRET`. Both are legitimate credentials for
 * the same door, so BOTH configured values are accepted.
 *
 * Why not just one: on 2026-12-30 the nightly backup did not run because the
 * project had `SCHEDULER_SECRET` and no `CRON_SECRET`. Vercel therefore sent no
 * `Authorization` header at all, and the guard answered 401 — the cron fired
 * into a closed door and nothing looked broken from Vercel's side. Reading only
 * the first configured name would have reproduced the same bug the moment the
 * two values differed, which is why every configured value is checked rather
 * than only the first one found.
 */
export function opsSecrets(config: ConfigService | null, env: NodeJS.ProcessEnv = process.env): string[] {
  const candidates = [
    config?.get<string>('SCHEDULER_SECRET') ?? env.SCHEDULER_SECRET,
    config?.get<string>('CRON_SECRET') ?? env.CRON_SECRET,
  ];
  const secrets: string[] = [];
  for (const candidate of candidates) {
    const secret = candidate ? String(candidate) : '';
    if (secret && !secrets.includes(secret)) secrets.push(secret);
  }
  return secrets;
}

/** The primary secret, for callers that need one value (diagnostics, tests). */
export function opsSecret(config: ConfigService | null, env: NodeJS.ProcessEnv = process.env): string | null {
  return opsSecrets(config, env)[0] ?? null;
}

/** Constant-time comparison — a secret must not leak its prefix through timing. */
function sameSecret(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

/**
 * Refuses the request unless it carries one of the configured secrets.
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
  const expected = opsSecrets(config);
  if (expected.length === 0) throw new UnauthorizedException(missing);

  const headers = (req?.headers ?? {}) as Record<string, unknown>;
  const header = String(headers['x-scheduler-secret'] ?? '');
  const bearer = String(headers.authorization ?? '').replace(/^Bearer\s+/i, '');

  const accepted = (given: string) => Boolean(given) && expected.some((secret) => sameSecret(given, secret));
  if (accepted(header) || accepted(bearer)) return true;
  throw new UnauthorizedException('سر التشغيل غير صحيح');
}
