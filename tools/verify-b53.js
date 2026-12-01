/**
 * Batch 5 / 5.3 — TD-18 blind count, self-approval guard, discrepancy reason,
 * multiple open counting sessions.
 */
const path = require('path');
const { Client } = require(path.join(__dirname, '..', 'apps', 'api', 'node_modules', 'pg'));
const BASE = process.env.API_BASE ?? 'http://127.0.0.1:4140/api';
const PORT = Number(process.env.PGPORT ?? 5738);
let token = '', branchId = 1;
const res = [];
const check = (id, ok, d) => { res.push({ id, ok }); console.log(`${ok ? 'PASS' : 'FAIL'} | ${id} | ${d}`); };
async function api(m, p, b, auth = token) {
  const r = await fetch(BASE + p, { method: m, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + auth, 'x-branch-id': String(branchId) }, body: b ? JSON.stringify(b) : undefined });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  return { status: r.status, body: j };
}
async function main() {
  const db = new Client({ host: '127.0.0.1', port: PORT, user: 'postgres', password: 'postgres', database: 'postgres' });
  await db.connect();
  const login = await api('POST', '/auth/login', { userName: 'admin', password: 'admin123' });
  token = login.body.accessToken; branchId = login.body.activeBranchId || 1;

  // 5.3-01 schema
  const sc = (await db.query("SELECT column_name FROM information_schema.columns WHERE table_name='stock_counts' AND column_name IN ('blind_count','discrepancy_threshold_pct','discrepancy_reason')")).rows;
  const br = (await db.query("SELECT column_name FROM information_schema.columns WHERE table_name='branches' AND column_name='stocktake_threshold_pct'")).rows;
  const def = (await db.query("SELECT column_default FROM information_schema.columns WHERE table_name='stock_counts' AND column_name='blind_count'")).rows[0];
  check('5.3-01 schema', sc.length === 3 && br.length === 1 && String(def?.column_default).includes('false'),
    JSON.stringify({ sc: sc.length, br: br.length, def }));

  const employee = (await api('POST', '/hr/employees', { name: `B53 counter ${Date.now()}` })).body.employeeId;
  const uname = `b53-${Date.now()}`;
  await api('POST', '/admin/users', { userName: uname, password: 'Demo@1234', roleIds: [5] });
  const approver = (await api('POST', '/auth/login', { userName: uname, password: 'Demo@1234' })).body.accessToken;
  const item = (await api('POST', '/items', { code: `B53-${Date.now()}`, name: 'B53 item', baseUnitId: 1, costPrice: 10, sellPrice: 20 })).body.itemId;
  await api('POST', '/inventory/operations', { operationType: 3, fromWarehouseId: 1, notes: 'B53 stock',
    lines: [{ itemId: item, unitId: 1, expectedQty: 0, actualQty: 100, unitCost: 10 }] });

  const addDiffLine = async (countId) => {
    const bal = Number((await db.query('SELECT on_hand_qty FROM item_warehouse_qty WHERE item_id=$1 AND warehouse_id=1 AND unit_id=1', [item])).rows[0]?.on_hand_qty ?? 0);
    await api('POST', `/stock-counts/${countId}/lines`, { itemId: item, unitId: 1, countedQty: bal + 20 });
  };
  const makeCount = async (blind) => {
    const c = (await api('POST', '/stock-counts', { warehouseId: 1, employeeId: employee, blindCount: blind })).body;
    await addDiffLine(c.stockCountId);
    return c;
  };

  // 5.3-02 blind read
  const blind = await makeCount(true);
  const detail = await api('GET', `/stock-counts/${blind.stockCountId}`);
  const l = detail.body.lines?.[0];
  check('5.3-02 blind draft hides ledger figures', l?.expectedQty === null && l?.differenceQty === null
    && detail.body.header?.totalExpected === null && detail.body.header?.blindCount === true,
    JSON.stringify({ line: l, header: { totalExpected: detail.body.header?.totalExpected, blindCount: detail.body.header?.blindCount } }));

  // 5.3-03 self-approval
  const self = await api('POST', `/stock-counts/${blind.stockCountId}/approve`, {}, token);
  check('5.3-03 blind creator cannot approve', self.status === 403 && String(self.body.message).includes('نفسك'),
    JSON.stringify({ status: self.status, msg: self.body.message }));

  // 5.3-04 discrepancy reason
  const noReason = await api('POST', `/stock-counts/${blind.stockCountId}/approve`, {}, approver);
  const withReason = await api('POST', `/stock-counts/${blind.stockCountId}/approve`, { discrepancy_reason: 'عد فعلي مختلف' }, approver);
  const row = (await db.query('SELECT status, discrepancy_reason FROM stock_counts WHERE stock_count_id=$1', [blind.stockCountId])).rows[0];
  const audit = (await db.query("SELECT action, details FROM activity_log WHERE action='stock.count.approved_with_discrepancy' AND entity_id=$1", [String(blind.stockCountId)])).rows;
  const after = await api('GET', `/stock-counts/${blind.stockCountId}`);
  check('5.3-04 threshold + reason + audit', noReason.status === 400 && withReason.status === 201
    && Number(row?.status) === 2 && row.discrepancy_reason === 'عد فعلي مختلف' && audit.length === 1
    && String(audit[0].details).includes('1 سطر') && Number(after.body.lines?.[0]?.expectedQty) === 100,
    JSON.stringify({ noReason: noReason.status, withReason: withReason.status, row, audit, visible: after.body.lines?.[0] }));

  // legacy non-blind: fields visible, creator may approve
  const legacy = await makeCount(false);
  const legacyDetail = await api('GET', `/stock-counts/${legacy.stockCountId}`);
  const legacyApprove = await api('POST', `/stock-counts/${legacy.stockCountId}/approve`, { discrepancy_reason: 'فرق' }, token);
  check('5.3-03/02 legacy non-blind backward compat', Number(legacyDetail.body.lines?.[0]?.expectedQty) > 0
    && legacyApprove.status === 201, JSON.stringify({ expected: legacyDetail.body.lines?.[0]?.expectedQty, approve: legacyApprove.status }));

  // 5.3-05 multi-session
  const s1 = (await api('POST', '/stock-counts', { warehouseId: 1, employeeId: employee })).body;
  const s2 = (await api('POST', '/stock-counts', { warehouseId: 1, employeeId: employee })).body;
  await addDiffLine(s1.stockCountId);
  await addDiffLine(s2.stockCountId);
  const opens = (await api('GET', '/stock-counts?warehouseId=1&status=1')).body;
  const a1 = await api('POST', `/stock-counts/${s1.stockCountId}/approve`, { discrepancy_reason: 'جرد متزامن 1' }, approver);
  const s2After = (await db.query('SELECT status FROM stock_counts WHERE stock_count_id=$1', [s2.stockCountId])).rows[0];
  const a2 = await api('POST', `/stock-counts/${s2.stockCountId}/approve`, { discrepancy_reason: 'جرد متزامن 2' }, approver);
  check('5.3-05 two open sessions + both approve', s1.countNo !== s2.countNo && opens.length >= 2
    && a1.status === 201 && Number(s2After.status) === 1 && a2.status === 201,
    JSON.stringify({ s1: s1.countNo, s2: s2.countNo, opens: opens.length, a1: a1.status, s2After, a2: a2.status }));

  console.log(`\nRESULT ${res.filter(r => r.ok).length}/${res.length}`);
  await db.end(); process.exit(res.every(r => r.ok) ? 0 : 1);
}
main().catch(e => { console.error(e.stack); process.exit(2); });
