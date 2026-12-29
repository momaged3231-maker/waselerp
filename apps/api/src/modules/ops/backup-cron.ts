import { BadGatewayException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

const GITHUB_API = 'https://api.github.com';
const DEFAULT_REPO = 'momaged3231-maker/waselerp';
const DEFAULT_WORKFLOW = 'backup.yml';
const DEFAULT_REF = 'main';
/** A dispatch is an API call, so the run shows up in seconds; this is a guard,
 *  not an expectation. Kept well under the function duration limit. */
const MAX_WAIT_SECONDS = 45;

export interface DispatchOutcome {
  dispatched: boolean;
  /** True when nothing could be started (no token). The scheduler call itself
   *  succeeded — it is the credential that is missing — so the caller records
   *  the gap and answers the scheduler with a success, not a nightly red run. */
  skipped?: boolean;
  reason?: string;
  repo: string;
  workflow: string;
  ref: string;
  label: string;
  run: { id: number | null; url: string | null; status: string | null; conclusion: string | null } | null;
  warning?: string;
}

/**
 * Starts the nightly backup from a scheduler that is not GitHub.
 *
 * WHY THIS IS A TRIGGER AND NOT A DUMP
 * ------------------------------------
 * GitHub's own `schedule:` trigger silently skips runs — on 2026-12-29 the
 * nightly backup did not fire at all, and the every-30-minutes uptime workflow
 * produced one run where seventeen were due. A backup that depends on that
 * scheduler is not a backup.
 *
 * Vercel cron is a different scheduler on different infrastructure, so it is
 * the trigger now. It cannot be the dump as well: the dump is `pg_dump`, a
 * native binary the Vercel Node runtime does not ship, and a full 603-table
 * dump over the pooler takes 4-6 minutes against a 300 s function limit on
 * Hobby. Writing a second, JavaScript dump would produce a different artefact
 * than the one the restore drill has been proving — exactly the divergence
 * this project must not have.
 *
 * So the endpoint does what a scheduler should: it asks the one existing
 * implementation (`tools/backup/backup.js`, run by `.github/workflows/backup.yml`
 * on a runner that has the right pg_dump) to run now, then reports what
 * happened. An API-triggered `workflow_dispatch` is not subject to the
 * scheduler that drops runs.
 */
@Injectable()
export class BackupDispatchService {
  private readonly logger = new Logger(BackupDispatchService.name);

  /** Injectable for tests; the real implementation is the runtime's fetch. */
  fetchImpl: typeof fetch = (input: any, init?: any) => globalThis.fetch(input, init);

  constructor(private readonly config: ConfigService) {}

  repo(): string {
    return this.config?.get<string>('BACKUP_REPO') ?? process.env.BACKUP_REPO ?? DEFAULT_REPO;
  }

  workflow(): string {
    return this.config?.get<string>('BACKUP_WORKFLOW') ?? process.env.BACKUP_WORKFLOW ?? DEFAULT_WORKFLOW;
  }

  ref(): string {
    return this.config?.get<string>('BACKUP_REF') ?? process.env.BACKUP_REF ?? DEFAULT_REF;
  }

  token(): string | null {
    const value =
      this.config?.get<string>('BACKUP_DISPATCH_TOKEN') ??
      process.env.BACKUP_DISPATCH_TOKEN ??
      this.config?.get<string>('GITHUB_BACKUP_TOKEN') ??
      process.env.GITHUB_BACKUP_TOKEN ??
      null;
    return value ? String(value) : null;
  }

  /** What the endpoint would do, without doing it — safe to call after a deploy. */
  status() {
    return {
      configured: Boolean(this.token()),
      repo: this.repo(),
      workflow: this.workflow(),
      ref: this.ref(),
      trigger: 'vercel-cron -> workflow_dispatch',
      dumpRunsOn: 'github runner (tools/backup/backup.js, pg_dump)',
      restoreDrill: 'github workflow only',
    };
  }

  private headers(): Record<string, string> {
    return {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${this.token() ?? ''}`,
      'x-github-api-version': '2022-11-28',
      'content-type': 'application/json',
      'user-agent': 'waselerp-api-backup-cron',
    };
  }

  async dispatch(options: { label?: string; waitSeconds?: number } = {}): Promise<DispatchOutcome> {
    const token = this.token();
    const repo = this.repo();
    const workflow = this.workflow();
    const ref = this.ref();
    const label = String(options.label ?? 'vcron').slice(0, 40);
    const waitSeconds = Math.min(Math.max(Number(options.waitSeconds) || 0, 0), MAX_WAIT_SECONDS);

    if (!token) {
      // Nothing can be started without the token, and pretending otherwise
      // would be worse. But this is not the scheduler's failure: the cron did
      // its job, the credential is missing. A 503 every night would train
      // everyone to ignore a red cron, so the skip is recorded (once, in
      // platform.backup_runs) and the caller answers 200. The missing token is
      // visible where a human actually looks: the status endpoint, the run
      // list, and the backup-age watchdog that is still watching the chain.
      const reason = 'BACKUP_DISPATCH_TOKEN غير مضبوط — لم تُشغَّل النسخة الاحتياطية من المجدول الخارجي';
      this.logger.warn(reason);
      return { dispatched: false, skipped: true, reason, repo, workflow, ref, label, run: null };
    }

    const dispatchedAt = Date.now();
    const response = await this.fetchImpl(`${GITHUB_API}/repos/${repo}/actions/workflows/${workflow}/dispatches`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({ ref, inputs: { label } }),
    });

    if (!response.ok) {
      const body = await response.text().catch(() => '');
      this.logger.error(`تعذر تشغيل النسخة الاحتياطية: GitHub ${response.status} ${body.slice(0, 200)}`);
      throw new BadGatewayException(`GitHub رفض تشغيل النسخة الاحتياطية (${response.status}): ${body.slice(0, 300)}`);
    }

    const outcome: DispatchOutcome = { dispatched: true, repo, workflow, ref, label, run: null };
    this.logger.log(`طُلب تشغيل النسخة الاحتياطية (${repo} ${workflow}@${ref}, label=${label})`);

    if (waitSeconds > 0) {
      const run = await this.findRun(dispatchedAt, waitSeconds);
      if (run) {
        outcome.run = {
          id: run.id ?? null,
          url: run.html_url ?? null,
          status: run.status ?? null,
          conclusion: run.conclusion ?? null,
        };
      } else {
        outcome.warning = `لم يظهر التشغيل خلال ${waitSeconds} ثانية — الطلب قُبل لكن التأكيد لم يصل بعد`;
      }
    }

    return outcome;
  }

  /** Polls the workflow's runs for one created at/after the dispatch. */
  private async findRun(dispatchedAt: number, waitSeconds: number): Promise<any | null> {
    const deadline = Date.now() + waitSeconds * 1000;
    const url =
      `${GITHUB_API}/repos/${this.repo()}/actions/workflows/${this.workflow()}/runs` +
      `?event=workflow_dispatch&per_page=10`;
    let attempt = 0;
    while (Date.now() < deadline) {
      if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 3000));
      attempt += 1;
      try {
        const response = await this.fetchImpl(url, { method: 'GET', headers: this.headers() });
        if (!response.ok) continue;
        const payload: any = await response.json();
        const runs: any[] = Array.isArray(payload?.workflow_runs) ? payload.workflow_runs : [];
        const match = runs.find((run) => new Date(run?.created_at ?? 0).getTime() >= dispatchedAt - 10_000);
        if (match) return match;
      } catch (error: any) {
        this.logger.warn(`تعذر قراءة حالة التشغيل: ${error?.message ?? error}`);
      }
    }
    return null;
  }
}
