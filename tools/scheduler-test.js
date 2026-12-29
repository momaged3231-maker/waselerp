/*
 * Job scheduler — end-to-end test against a running API.
 *
 *   node tools/scheduler-test.js
 *
 * Proves the two things the manual buttons could not:
 *   1. depreciation and recurring bank expenses run on their own (no button);
 *   2. running twice — a retried cron call, a second API instance, a forced
 *      "run now" — never posts the same period twice;
 *   3. every fire is logged (platform.scheduler_runs) and the next run is
 *      visible, so a failure is seen instead of assumed;
 *   4. the cron entry point refuses to run without the shared secret.
 */
const BASE = process.env.API_BASE ?? 'http://localhost:4000/api';
const COMPANY_CODE = process.env.COMPANY_CODE ?? 'MAIN';
const ADMIN_PASSWORD = process.env.SEED_ADMIN_PASSWORD ?? process.env.ADMIN_PASSWORD ?? 'admin123';
const SCHEDULER_SECRET = process.env.SCHEDULER_SECRET ?? '';

let token = null;
let branchId = null;

const results = [];
function check(name, condition, extra = '') {
  results.push({ name, ok: !!condition, extra });
  console.log(`${condition ? '✅' : '❌'} ${name}${extra ? ' — ' + extra : ''}`);
}

async function raw(method, path, body, authToken = token) {
  const headers = { 'Content-Type': 'application/json' };
  if (authToken) headers.Authorization = `Bearer ${authToken}`;
  if (branchId) headers['x-branch-id'] = String(branchId);
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: response.status, ok: response.ok, body: data };
}

async function call(method, path, body) {
  const result = await raw(method, path, body);
  if (!result.ok) throw new Error(`${method} ${path} -> ${result.status} ${JSON.stringify(result.body)}`);
  return result.body;
}

const iso = (date) => date.toISOString().slice(0, 10);
const monthsAgo = (months, day = 5) => {
  const now = new Date();
  const target = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - months, day));
  return iso(target);
};

(async () => {
  const login = await call('POST', '/auth/login', { userName: 'admin', password: ADMIN_PASSWORD, companyCode: COMPANY_CODE });
  token = login.accessToken;
  branchId = login.activeBranchId;
  check('دخول ناجح', !!token && !!branchId);

  // ---------------------------------------------------------------- jobs list
  const jobs = await call('GET', '/admin/scheduler/jobs');
  const depreciationJob = (jobs.jobs ?? []).find((job) => job.jobKey === 'fixed_assets.depreciation');
  const bankJob = (jobs.jobs ?? []).find((job) => job.jobKey === 'bank_expenses.recurring');
  check('المجدول يعرف مهمة الإهلاك', !!depreciationJob, depreciationJob?.titleAr ?? '');
  check('المجدول يعرف مهمة الرسوم المتكررة', !!bankJob, bankJob?.titleAr ?? '');
  check('لكل مهمة موعد قادم ظاهر', Boolean(depreciationJob?.nextRunAt && bankJob?.nextRunAt),
    `${depreciationJob?.nextRunAt} / ${bankJob?.nextRunAt}`);
  check('موعد الإهلاك القادم في المستقبل', new Date(depreciationJob?.nextRunAt).getTime() > Date.now());
  check('الإهلاك مجدول يوم 1 الساعة 2 صباحًا بتوقيت القاهرة',
    depreciationJob?.dayOfMonth === 1 && depreciationJob?.runHour === 2 && depreciationJob?.timezone === 'Africa/Cairo',
    `${depreciationJob?.dayOfMonth} · ${depreciationJob?.runHour}:00 · ${depreciationJob?.timezone}`);

  // ------------------------------------------------------------- depreciation
  // GL chart first: a treasury account without a GL account cannot post.
  const glTree = await call('GET', '/accounting/accounts');
  const list = [];
  (function walk(nodes) {
    for (const node of nodes ?? []) { list.push(node); walk(node.children); }
  })(Array.isArray(glTree) ? glTree : (glTree.accounts ?? []));
  const glId = (code) => Number((list.find((account) => String(account.code) === code) ?? {}).accountId ?? 0);
  const cashGl = glId('1101');
  const bankGl = glId('1102');
  const expenseGl = glId('5107');
  check('حسابات GL اللازمة موجودة', Boolean(cashGl && bankGl && expenseGl), `${cashGl}/${bankGl}/${expenseGl}`);

  // A cash treasury account that is linked to a GL account (required to post).
  const treasury = await call('GET', '/treasury/accounts');
  const cash = (Array.isArray(treasury) ? treasury : []).find(
    (account) => Number(account.type) === 1 && account.glAccountId,
  ) ?? await call('POST', '/treasury/accounts', {
    name: `خزينة اختبار المجدول ${Date.now()}`,
    type: 1,
    glAccountId: cashGl,
    openingBalance: 0,
  });
  const asset = await call('POST', '/accounting/assets', {
    name: 'أصل اختبار المجدول',
    category: 'معدات',
    cost: 12000,
    residualValue: 0,
    usefulLifeMonths: 24,
    acquisitionDate: monthsAgo(3, 1),
    inServiceDate: monthsAgo(3, 5),
    depreciationMethod: 1,
    paymentType: 1,
    cashAccountId: Number(cash?.cashAccountId ?? cash?.id),
  });
  check('أصل ثابت أُنشئ', !!asset.assetId, String(asset.assetId));

  // --------------------------------------------------------- recurring fees
  const bank = await call('POST', '/treasury/accounts', {
    name: `بنك اختبار المجدول ${Date.now()}`,
    type: 2,
    bankName: 'بنك اختبار',
    glAccountId: bankGl,
    openingBalance: 0,
  });
  const rule = await call('POST', '/accounting/bank-expense-rules', {
    name: `رسوم POS شهرية ${Date.now()}`,
    bankAccountId: Number(bank.cashAccountId ?? bank.id),
    expenseAccountId: expenseGl,
    amount: 250,
    frequency: 1,
    dayOfMonth: 1,
    startDate: monthsAgo(2, 1),
    counterpartyName: 'شبكة فيزا',
  });
  check('قاعدة رسوم متكررة أُنشئت', !!rule.ruleId, String(rule.ruleId));

  const firstTick = await call('POST', '/admin/scheduler/tick?force=1');
  const depRun = (firstTick.ran ?? []).find((run) => run.jobKey === 'fixed_assets.depreciation');
  const depTenant = (depRun?.tenants ?? []).find((tenant) => tenant.status && tenant.status !== 'skipped');
  const depPosted = (depTenant?.branches ?? []).reduce((sum, branch) => sum + Number(branch.posted ?? 0), 0);
  check('التكتكة شغّلت مهمة الإهلاك', !!depRun, depRun ? `scheduledFor=${depRun.scheduledFor}` : 'لا');
  check('الإهلاك رحّل قيدًا دون أي زر', depPosted >= 1, `posted=${depPosted}`);

  const assetDetail = await call('GET', `/accounting/assets/${asset.assetId}`);
  const lines = assetDetail.depreciationLines ?? assetDetail.lines ?? [];
  const firstMonth = String(depRun?.scheduledFor ?? iso(new Date())).slice(0, 7);
  const periodLine = lines.filter((line) => String(line.periodMonth ?? '').slice(0, 7) === previousMonthOf(firstMonth));
  check('سطر إهلاك واحد للشهر المستهدف', periodLine.length === 1,
    `period=${previousMonthOf(firstMonth)} lines=${lines.length}`);

  // the same fire again — retried cron call / second instance
  const secondTick = await call('POST', '/admin/scheduler/tick?force=1');
  const depAgain = (secondTick.ran ?? []).find((run) => run.jobKey === 'fixed_assets.depreciation');
  const skipped = (depAgain?.tenants ?? []).every((tenant) => tenant.skipped || tenant.status === 'skipped');
  check('التكتكة الثانية لا تعيد ترحيل نفس الفترة', skipped,
    JSON.stringify((depAgain?.tenants ?? []).map((tenant) => tenant.status ?? tenant.skipped)));
  const afterDetail = await call('GET', `/accounting/assets/${asset.assetId}`);
  const afterLines = afterDetail.depreciationLines ?? afterDetail.lines ?? [];
  check('لا سطر إهلاك مكرر بعد التكتكة الثانية', afterLines.length === lines.length,
    `${lines.length} → ${afterLines.length}`);

  const feeRun = (firstTick.ran ?? []).find((run) => run.jobKey === 'bank_expenses.recurring');
  const feePosted = (feeRun?.tenants ?? []).reduce(
    (sum, tenant) => sum + (tenant.branches ?? []).reduce((inner, branch) => inner + Number(branch.posted ?? 0), 0),
    0,
  );
  check('الرسوم المتكررة رُحّلت تلقائيًا', feePosted >= 1, `posted=${feePosted}`);

  const feeRun2 = (secondTick.ran ?? []).find((run) => run.jobKey === 'bank_expenses.recurring');
  const feePosted2 = (feeRun2?.tenants ?? []).reduce(
    (sum, tenant) => sum + (tenant.branches ?? []).reduce((inner, branch) => inner + Number(branch.posted ?? 0), 0),
    0,
  );
  check('إعادة التشغيل لا تكرر ترحيل الرسوم', feePosted2 === 0, `posted=${feePosted2}`);

  const feeRuns = await call('GET', '/accounting/bank-expense-rules/runs');
  const allRuns = Array.isArray(feeRuns) ? feeRuns : (feeRuns.runs ?? []);
  const runs = allRuns.filter((row) => Number(row.ruleId) === Number(rule.ruleId) && Number(row.status) === 1);
  const periodKeys = new Set(runs.map((row) => row.periodKey ?? row.periodKeyIso));
  check('كل فترة رُحّلت مرة واحدة فقط', runs.length >= 1 && runs.length === periodKeys.size,
    `${runs.length} سطر / ${periodKeys.size} فترة`);

  // ----------------------------------------------------------------- the log
  const log = await call('GET', '/admin/scheduler/runs?limit=50');
  const rows = log.runs ?? [];
  check('سجل التشغيل يسجّل الإهلاك', rows.some((row) => row.jobKey === 'fixed_assets.depreciation' && row.status === 'success'));
  check('سجل التشغيل يسجّل الرسوم', rows.some((row) => row.jobKey === 'bank_expenses.recurring' && row.status === 'success'));
  check('كل تشغيل له وقت انتهاء', rows.every((row) => row.finishedAt), `${rows.length} سطر`);
  check('السجل يذكر المخطط والشركة', rows.every((row) => Boolean(row.schema)), rows[0]?.schema);

  // --------------------------------------------------------- schedule control
  const disabled = await call('PUT', '/admin/scheduler/jobs/bank_expenses.recurring', { enabled: false });
  check('إيقاف مهمة يعمل', disabled.enabled === false);
  const afterDisable = await call('POST', '/admin/scheduler/tick?force=1');
  check('المهمة الموقوفة لا تُشغَّل', !(afterDisable.ran ?? []).some((run) => run.jobKey === 'bank_expenses.recurring'));
  const reenabled = await call('PUT', '/admin/scheduler/jobs/bank_expenses.recurring', { enabled: true, runHour: 3, runMinute: 0 });
  check('إعادة تشغيل المهمة تعمل', reenabled.enabled === true);
  check('تعديل الموعد يعيد حساب الموعد القادم', new Date(reenabled.nextRunAt).getTime() > Date.now(), reenabled.nextRunAt);

  // ----------------------------------------------------------- cron endpoint
  const noSecret = await raw('POST', '/cron/scheduler', null, null);
  check('نقطة الـ cron ترفض بدون سر', noSecret.status === 401, String(noSecret.status));
  if (SCHEDULER_SECRET) {
    const wrong = await fetch(`${BASE}/cron/scheduler`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-scheduler-secret': 'wrong' },
    });
    check('نقطة الـ cron ترفض سرًا خاطئًا', wrong.status === 401, String(wrong.status));
    const right = await fetch(`${BASE}/cron/scheduler`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-scheduler-secret': SCHEDULER_SECRET },
    });
    check('نقطة الـ cron تعمل بالسر الصحيح', right.ok, String(right.status));
  }

  // --------------------------------------------------- backup cron endpoint
  // The nightly backup is triggered from Vercel cron, not from GitHub's own
  // schedule (which silently drops runs). CI has no dispatch token on purpose,
  // so this also proves the missing-credential path: the endpoint records the
  // gap and answers the scheduler with a success instead of a red run nightly.
  const backupNoSecret = await raw('GET', '/cron/backup', null, null);
  check('نقطة تشغيل النسخ ترفض بدون سر', backupNoSecret.status === 401, String(backupNoSecret.status));
  if (SCHEDULER_SECRET) {
    const backupStatus = await fetch(`${BASE}/cron/backup/status`, {
      headers: { 'x-scheduler-secret': SCHEDULER_SECRET },
    });
    check('حالة تشغيل النسخ تُقرأ بالسر', backupStatus.ok, String(backupStatus.status));

    const backupCall = await fetch(`${BASE}/cron/backup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-scheduler-secret': SCHEDULER_SECRET },
    });
    const backupBody = await backupCall.json().catch(() => null);
    check('تشغيل النسخ بدون توكن لا يفشل الكرون', backupCall.ok, String(backupCall.status));
    check('ويقول صراحة إنه تخطّى', backupBody?.skipped === true, JSON.stringify(backupBody).slice(0, 140));
    check('ويسجّل التخطي في سجل النسخ', Number(backupBody?.recorded?.runId) > 0, JSON.stringify(backupBody?.recorded));
  }

  const failed = results.filter((row) => !row.ok);
  console.log('');
  console.log(`${results.length - failed.length}/${results.length} فحصًا ناجحًا`);
  if (failed.length) {
    console.error(`❌ فشل ${failed.length} فحصًا`);
    process.exit(1);
  }
})().catch((error) => {
  console.error(`[scheduler-test] fatal: ${error?.message ?? error}`);
  process.exit(1);
});

/** '2026-12' -> '2026-11' */
function previousMonthOf(monthKey) {
  const [year, month] = String(monthKey).split('-').map(Number);
  const cursor = new Date(Date.UTC(year, (month || 1) - 2, 1));
  return `${cursor.getUTCFullYear()}-${String(cursor.getUTCMonth() + 1).padStart(2, '0')}`;
}
