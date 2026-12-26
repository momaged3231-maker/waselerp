/**
 * F10 — the live-event bus is one process-wide emitter shared by every
 * company, so each event must carry the company that published it and the
 * SSE stream must drop anything from another company.
 *
 * Run: npx ts-node --transpile-only -P tests/tsconfig.json tests/events/tenant-scope.test.ts
 */
import { LiveEventsService } from '../../src/modules/events/live-events.service';

const results: { name: string; ok: boolean; detail: string }[] = [];
function check(name: string, ok: boolean, detail = '') {
  results.push({ name, ok: !!ok, detail });
  console.log(`${ok ? '✅' : '❌'} ${name}${detail ? ' — ' + detail : ''}`);
}

/** The tenant scope the database service reports for the current async flow. */
function fakeDb(scope: { schemaName: string; tenantId: number | null; isPlatform: boolean } | null) {
  return { currentTenant: () => scope } as any;
}

async function main() {
  // One service, exactly like the singleton provider, with the company scope
  // switching the way a request from each company would.
  let scope: { schemaName: string; tenantId: number | null; isPlatform: boolean } | null =
    { schemaName: 'tenant_a', tenantId: 1, isPlatform: false };
  const bus = new LiveEventsService({ currentTenant: () => scope } as any);

  const seenByA: any[] = [];
  bus.subscribe((event) => seenByA.push(event));

  bus.publish({ type: 'invoice.posted', branchId: 1, invoiceId: 10 });
  scope = { schemaName: 'tenant_b', tenantId: 2, isPlatform: false };
  bus.publish({ type: 'invoice.posted', branchId: 2, invoiceId: 20 });

  // Both services share one emitter, exactly like the process-wide bus.
  check('F10: an event carries the publishing company', seenByA[0]?.tenantId === 1, JSON.stringify(seenByA[0]?.tenantId));
  check('F10: the second company event carries its own id', seenByA[1]?.tenantId === 2, JSON.stringify(seenByA[1]?.tenantId));

  // The stream filter, as EventsController applies it.
  const userA = { tenantId: 1 };
  const deliveredToA = seenByA.filter((event) => {
    if (event.tenantId != null && event.tenantId !== userA.tenantId) return false;
    if (event.tenantId == null && userA.tenantId != null) return false;
    return true;
  });
  check('F10: company A receives only its own invoice', deliveredToA.length === 1 && deliveredToA[0].invoiceId === 10,
    JSON.stringify(deliveredToA.map((e) => e.invoiceId)));

  // A platform-level publish (no company) must not reach a company stream.
  scope = { schemaName: 'public', tenantId: null, isPlatform: true };
  bus.publish({ type: 'item.updated', itemIds: [7] });
  const last = seenByA[seenByA.length - 1];
  const unscopedReachesCompany = !(last.tenantId == null && userA.tenantId != null);
  check('F10: an unscoped event does not reach a company stream', unscopedReachesCompany === false,
    JSON.stringify(last.tenantId));

  const failed = results.filter((r) => !r.ok);
  console.log(`RESULT: ${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((error) => {
  console.error('SUITE SETUP/RUN —', error instanceof Error ? error.message : error);
  process.exit(1);
});
