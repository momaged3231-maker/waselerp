/**
 * Ops — the nightly backup is triggered by a scheduler that is not GitHub's own
 * `schedule:` (which silently drops runs), so `/api/cron/backup` has to be
 * correct in four ways: closed without the shared secret, closed when no
 * dispatch token is configured, a real `workflow_dispatch` call when it is, and
 * honest about a run that never appears.
 *
 * No database and no network: fetch is replaced with a stub, and the config is
 * a plain map, so this runs anywhere.
 *
 * Run: npm run test:backup-cron
 */
import { ConfigService } from '@nestjs/config';
import { BackupDispatchService } from '../../src/modules/ops/backup-cron';
import { assertOpsSecret, opsSecrets } from '../../src/modules/ops/ops-secret';
import { BackupFreshnessController, BackupRunsService } from '../../src/modules/ops/ops.slice';

const results: { name: string; ok: boolean; detail: string }[] = [];
function check(name: string, ok: boolean, detail = '') {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? '✅' : '❌'} ${name}${detail ? ' — ' + detail : ''}`);
}

function fakeConfig(map: Record<string, string | undefined>): ConfigService {
  return { get: (key: string) => map[key] } as any;
}

function response(status: number, body: any = null): any {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body ?? '')),
    json: async () => body,
  };
}

/** Runs `fn` with exactly these environment variables for the secret/token keys. */
async function withEnv(env: Record<string, string | undefined>, fn: () => Promise<void> | void) {
  const keys = ['SCHEDULER_SECRET', 'CRON_SECRET', 'BACKUP_DISPATCH_TOKEN', 'GITHUB_BACKUP_TOKEN', 'BACKUP_REPO', 'BACKUP_WORKFLOW', 'BACKUP_REF'];
  const saved: Record<string, string | undefined> = {};
  for (const key of keys) {
    saved[key] = process.env[key];
    delete process.env[key];
  }
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    await fn();
  } finally {
    for (const key of keys) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
}

async function main() {
  // ------------------------------------------------------------ secret guard
  await withEnv({}, async () => {
    let threw = false;
    try {
      assertOpsSecret({ headers: {} } as any, fakeConfig({}));
    } catch (error: any) {
      threw = error?.status === 401;
    }
    check('نقطة الـ cron للنسخ ترفض الطلب عندما لا يوجد سر مضبوط', threw);
  });

  await withEnv({ SCHEDULER_SECRET: 'the-real-secret' }, async () => {
    const config = fakeConfig({});
    let wrong = false;
    try {
      assertOpsSecret({ headers: { 'x-scheduler-secret': 'not-the-secret' } } as any, config);
    } catch (error: any) {
      wrong = error?.status === 401;
    }
    check('ترفض سرًا خاطئًا', wrong);

    let shortSecret = false;
    try {
      assertOpsSecret({ headers: { 'x-scheduler-secret': 'short' } } as any, config);
    } catch (error: any) {
      shortSecret = error?.status === 401;
    }
    check('سر بطول مختلف يُرفض بـ 401 (لا ينكسر بـ 500)', shortSecret);

    const byHeader = assertOpsSecret({ headers: { 'x-scheduler-secret': 'the-real-secret' } } as any, config);
    check('تقبل x-scheduler-secret الصحيح', byHeader === true);

    const byBearer = assertOpsSecret({ headers: { authorization: 'Bearer the-real-secret' } } as any, config);
    check('تقبل Authorization: Bearer (ما يرسله Vercel cron)', byBearer === true);

    const byConfig = assertOpsSecret(
      { headers: { 'x-scheduler-secret': 'from-config' } } as any,
      fakeConfig({ SCHEDULER_SECRET: 'from-config' }),
    );
    check('تقرأ السر من الإعدادات أيضًا', byConfig === true);
  });

  // TWO NAMES, TWO VALUES (the 2026-12-30 incident). Vercel cron sends
  // `Authorization: Bearer $CRON_SECRET`; a person or a runbook sends
  // `x-scheduler-secret: $SCHEDULER_SECRET`. The project had only the second,
  // Vercel sent no header at all, and the nightly was answered 401. Either
  // configured value must open the route, and neither may open it to a stranger.
  await withEnv({ SCHEDULER_SECRET: 'manual-secret', CRON_SECRET: 'vercel-secret' }, async () => {
    const config = fakeConfig({});

    const bearerCron = assertOpsSecret({ headers: { authorization: 'Bearer vercel-secret' } } as any, config);
    check('تقبل Bearer بقيمة CRON_SECRET (ما يرسله Vercel cron)', bearerCron === true);

    const bearerScheduler = assertOpsSecret({ headers: { authorization: 'Bearer manual-secret' } } as any, config);
    check('تقبل Bearer بقيمة SCHEDULER_SECRET أيضًا', bearerScheduler === true);

    const headerManual = assertOpsSecret({ headers: { 'x-scheduler-secret': 'manual-secret' } } as any, config);
    check('تقبل x-scheduler-secret بقيمة SCHEDULER_SECRET (المسار اليدوي كما هو)', headerManual === true);

    const headerCron = assertOpsSecret({ headers: { 'x-scheduler-secret': 'vercel-secret' } } as any, config);
    check('تقبل x-scheduler-secret بقيمة CRON_SECRET', headerCron === true);

    let none = false;
    try {
      assertOpsSecret({ headers: {} } as any, config);
    } catch (error: any) {
      none = error?.status === 401;
    }
    check('بلا أي سر تظل ترفض (401)', none);

    let wrong = false;
    try {
      assertOpsSecret({ headers: { authorization: 'Bearer something-else' } } as any, config);
    } catch (error: any) {
      wrong = error?.status === 401;
    }
    check('Bearer بقيمة غريبة يُرفض (401)', wrong);

    let empty = false;
    try {
      assertOpsSecret({ headers: { authorization: 'Bearer ' } } as any, config);
    } catch (error: any) {
      empty = error?.status === 401;
    }
    check('Bearer فاضي لا يُقبل', empty);

    let wrongHeader = false;
    try {
      assertOpsSecret({ headers: { 'x-scheduler-secret': 'nope', authorization: 'Bearer nope' } } as any, config);
    } catch (error: any) {
      wrongHeader = error?.status === 401;
    }
    check('سرّان خاطئان في نفس الطلب يُرفضان', wrongHeader);
  });

  // The exact shape that broke the nightly: only SCHEDULER_SECRET exists, so
  // Vercel sends no Authorization header — the route must refuse, not run.
  await withEnv({ SCHEDULER_SECRET: 'manual-only' }, async () => {
    let refused = false;
    try {
      assertOpsSecret({ headers: { 'user-agent': 'vercel-cron/1.0' } } as any, fakeConfig({}));
    } catch (error: any) {
      refused = error?.status === 401;
    }
    check('طلب Vercel cron بلا Authorization (سبب توقف النسخة) يُرفض ولا يشغّل شيئًا', refused);
  });

  // Only CRON_SECRET set: the bearer alone has to be enough.
  await withEnv({ CRON_SECRET: 'only-vercel-secret' }, async () => {
    const config = fakeConfig({});
    const byBearer = assertOpsSecret({ headers: { authorization: 'Bearer only-vercel-secret' } } as any, config);
    check('CRON_SECRET وحده يكفي لتشغيل الـ cron', byBearer === true);
    const secrets = opsSecrets(config);
    check('يقرأ السرّين من البيئة بلا تكرار', secrets.length === 1 && secrets[0] === 'only-vercel-secret', JSON.stringify(secrets));
  });

  // The same value under both names is one secret, not two.
  await withEnv({ SCHEDULER_SECRET: 'same-value', CRON_SECRET: 'same-value' }, async () => {
    const secrets = opsSecrets(fakeConfig({}));
    check('القيمة نفسها تحت الاسمين تُحسب سرًّا واحدًا', secrets.length === 1, JSON.stringify(secrets));
  });

  // ------------------------------------------- the public freshness probe
  // The monitor outside the system reads one word. It must be right for a
  // fresh backup, a stale one and an empty table, and it must leak nothing.
  const freshnessWith = (row: any) => new BackupRunsService({ one: async () => row } as any, {} as any);

  const freshState = await freshnessWith({ started_at: new Date(Date.now() - 2 * 3600_000) }).freshnessState(30);
  check('نسخة عمرها ساعتان تُقرأ fresh', freshState === 'fresh', freshState);

  const staleState = await freshnessWith({ started_at: new Date(Date.now() - 40 * 3600_000) }).freshnessState(30);
  check('نسخة عمرها 40 ساعة تُقرأ stale', staleState === 'stale', staleState);

  const missingState = await freshnessWith(null).freshnessState(30);
  check('لا نسخة أصلًا تُقرأ missing', missingState === 'missing', missingState);

  const edgeState = await freshnessWith({ started_at: new Date(Date.now() - 30 * 3600_000) }).freshnessState(30);
  check('حد الـ30 ساعة نفسه يُعد fresh', edgeState === 'fresh', edgeState);

  // The controller: 200 only for fresh, 503 for everything else, and a body of
  // exactly one key. `cacheMs = 0` so each call reads its own service.
  const callFreshness = async (row: any, opts: { throws?: boolean } = {}) => {
    const statuses: number[] = [];
    const res = { status(code: number) { statuses.push(code); return this; } } as any;
    const db = { one: async () => { if (opts.throws) throw new Error('db down'); return row; } } as any;
    const body = await new BackupFreshnessController(new BackupRunsService(db, {} as any), 0).freshness(res);
    return { status: statuses[0], body: JSON.stringify(body) };
  };

  const freshCall = await callFreshness({ started_at: new Date(Date.now() - 2 * 3600_000) });
  check('fresh → 200', freshCall.status === 200, String(freshCall.status));
  check('fresh → جسم من كلمة واحدة', freshCall.body === '{"state":"fresh"}', freshCall.body);

  const staleCall = await callFreshness({ started_at: new Date(Date.now() - 40 * 3600_000) });
  check('stale → 503', staleCall.status === 503, String(staleCall.status));
  check('stale → جسم من كلمة واحدة', staleCall.body === '{"state":"stale"}', staleCall.body);

  const missingCall = await callFreshness(null);
  check('لا نسخة → 503 missing', missingCall.status === 503 && missingCall.body === '{"state":"missing"}', `${missingCall.status} ${missingCall.body}`);

  const brokenCall = await callFreshness(null, { throws: true });
  check('قاعدة بيانات لا ترد → 503 unknown (يفشل مغلقًا)', brokenCall.status === 503 && brokenCall.body === '{"state":"unknown"}', `${brokenCall.status} ${brokenCall.body}`);
  check('الجسم لا يحمل أي تفاصيل (لا مفاتيح ولا أحجام ولا تواريخ)', !/object|size|sha|started|error|bucket/i.test(staleCall.body + freshCall.body + missingCall.body + brokenCall.body));

  // ------------------------------------------------ no token: skip, don't lie
  await withEnv({}, async () => {
    const calls: string[] = [];
    const service = new BackupDispatchService(fakeConfig({}));
    service.fetchImpl = (async (url: any) => {
      calls.push(String(url));
      return response(204);
    }) as any;

    const outcome = await service.dispatch({});
    check('بدون توكن: لا يدّعي أنه شغّل نسخة', outcome.dispatched === false && outcome.skipped === true);
    check('بدون توكن: يشرح السبب بالاسم', String(outcome.reason ?? '').includes('BACKUP_DISPATCH_TOKEN'));
    check('بدون توكن: لا يلمس GitHub أصلًا', calls.length === 0, String(calls.length));
    check('بدون توكن: الحالة تُظهر أنه غير مضبوط', service.status().configured === false);
  });

  // ------------------------------------------------------------- the happy path
  await withEnv({ BACKUP_DISPATCH_TOKEN: 'ghp_test', SCHEDULER_SECRET: 's3cret' }, async () => {
    const calls: { url: string; init: any }[] = [];
    const service = new BackupDispatchService(fakeConfig({}));
    service.fetchImpl = (async (url: any, init: any) => {
      calls.push({ url: String(url), init });
      return response(204);
    }) as any;

    const outcome = await service.dispatch({ label: 'vcron' });
    check('يشغّل الـ workflow عبر GitHub', outcome.dispatched === true);
    check(
      'يستخدم مسار workflow_dispatch الصحيح',
      calls[0]?.url === 'https://api.github.com/repos/momaged3231-maker/waselerp/actions/workflows/backup.yml/dispatches',
      calls[0]?.url ?? 'لا نداء',
    );
    check('يستخدم POST', calls[0]?.init?.method === 'POST');
    check(
      'يرسل التوكن كـ Bearer',
      String(calls[0]?.init?.headers?.authorization) === 'Bearer ghp_test',
    );
    const body = JSON.parse(String(calls[0]?.init?.body ?? '{}'));
    check('يرسل الفرع والوسم', body.ref === 'main' && body.inputs?.label === 'vcron', JSON.stringify(body));
    check('بدون wait لا ينتظر ولا يقرأ التشغيلات', calls.length === 1, String(calls.length));
  });

  // ------------------------------------------------------------ GitHub refuses
  await withEnv({ BACKUP_DISPATCH_TOKEN: 'ghp_test' }, async () => {
    const service = new BackupDispatchService(fakeConfig({}));
    service.fetchImpl = (async () => response(401, { message: 'Bad credentials' })) as any;
    let status = 0;
    let message = '';
    try {
      await service.dispatch({});
    } catch (error: any) {
      status = error?.status;
      message = String(error?.message ?? '');
    }
    check('خطأ GitHub يظهر كـ 502 مع الحالة', status === 502, String(status));
    check('رسالة الخطأ تحمل رمز GitHub', message.includes('401'), message.slice(0, 80));
  });

  // ---------------------------------------------------- waiting for the run
  await withEnv({ BACKUP_DISPATCH_TOKEN: 'ghp_test' }, async () => {
    let polled = 0;
    const service = new BackupDispatchService(fakeConfig({}));
    service.fetchImpl = (async (url: any, init: any) => {
      if (init?.method === 'POST') return response(204);
      polled += 1;
      if (polled < 2) return response(200, { workflow_runs: [] });
      return response(200, {
        workflow_runs: [
          {
            id: 52374461766,
            html_url: 'https://github.com/momaged3231-maker/waselerp/actions/runs/52374461766',
            status: 'in_progress',
            conclusion: null,
            created_at: new Date().toISOString(),
          },
        ],
      });
    }) as any;

    const outcome = await service.dispatch({ waitSeconds: 20 });
    check('ينتظر حتى يظهر التشغيل', outcome.run?.id === 52374461766, JSON.stringify(outcome.run));
    check('يرجّع رابط التشغيل', String(outcome.run?.url ?? '').includes('/actions/runs/52374461766'));
    check('لم يعلن انتهاءه قبل أن ينتهي', outcome.run?.status === 'in_progress');
  });

  await withEnv({ BACKUP_DISPATCH_TOKEN: 'ghp_test' }, async () => {
    const service = new BackupDispatchService(fakeConfig({}));
    service.fetchImpl = (async (url: any, init: any) => {
      if (init?.method === 'POST') return response(204);
      return response(200, { workflow_runs: [] });
    }) as any;
    const outcome = await service.dispatch({ waitSeconds: 1 });
    check('تشغيل لم يظهر: يبلّغ بتحذير بدل ادعاء النجاح', outcome.dispatched === true && !!outcome.warning);
  });

  // -------------------------------------------------------------- config knobs
  await withEnv(
    { BACKUP_DISPATCH_TOKEN: 'ghp_test', BACKUP_REPO: 'someone/fork', BACKUP_WORKFLOW: 'nightly.yml', BACKUP_REF: 'release' },
    async () => {
      const calls: string[] = [];
      const service = new BackupDispatchService(fakeConfig({}));
      service.fetchImpl = (async (url: any) => {
        calls.push(String(url));
        return response(204);
      }) as any;
      await service.dispatch({});
      check(
        'يقرأ الريبو والـ workflow والفرع من الإعدادات',
        calls[0] === 'https://api.github.com/repos/someone/fork/actions/workflows/nightly.yml/dispatches',
        calls[0],
      );
    },
  );

  // --------------------------------------------------------------- the status
  await withEnv({ BACKUP_DISPATCH_TOKEN: 'ghp_test' }, async () => {
    const service = new BackupDispatchService(fakeConfig({}));
    const status = service.status();
    check('حالة التشغيل تُظهر أنه مضبوط', status.configured === true);
    check('الحالة تشرح أن الـ dump على GitHub', String(status.dumpRunsOn).includes('github'));
    check('الحالة لا تكشف التوكن', !JSON.stringify(status).includes('ghp_test'));
  });

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} نجحت`);
  if (failed.length) {
    console.error(`فشل ${failed.length} فحصًا`);
    process.exit(1);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
