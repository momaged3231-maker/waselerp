/**
 * Batch 2 / B2.3 — TD-57 deprecated max_charge, TD-58 expired warranty flag,
 * TD-59 lead closed_at + closed-cohort win rate.
 */
const path = require('path');
const fs = require('fs');
const { Client } = require(path.join(__dirname, '..', 'apps', 'api', 'node_modules', 'pg'));
const BASE = process.env.API_BASE ?? 'http://127.0.0.1:4106/api';
const PORT = Number(process.env.PGPORT ?? 5704);
let token = '', branchId = 1;
const res = [];
const check = (id, ok, d) => { res.push({ id, ok }); console.log(`${ok ? 'PASS' : 'FAIL'} | ${id} | ${d}`); };
const iso = (d) => d.toISOString().slice(0, 10);
const shift = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return iso(d); };
async function api(m, p, b) {
  const r = await fetch(BASE + p, { method: m, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token, 'x-branch-id': String(branchId) }, body: b ? JSON.stringify(b) : undefined });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  return { status: r.status, body: j };
}
async function main() {
  const db = new Client({ host: '127.0.0.1', port: PORT, user: 'postgres', password: 'postgres', database: 'postgres' });
  await db.connect();
  const login = await api('POST', '/auth/login', { userName: 'admin', password: 'admin123' });
  token = login.body.accessToken; branchId = login.body.activeBranchId || 1;

  // B2.3-01 schema + backfill (replay the migration's UPDATE on a fresh closed lead)
  const comment = (await db.query("SELECT col_description('maintenance_tickets'::regclass, ordinal_position) AS c FROM information_schema.columns WHERE table_name='maintenance_tickets' AND column_name='max_charge'")).rows[0]?.c;
  const cols = (await db.query("SELECT table_name,column_name FROM information_schema.columns WHERE (table_name='maintenance_tickets' AND column_name LIKE 'expired_warranty_override%') OR (table_name='crm_leads' AND column_name='closed_at')")).rows;
  const lead0 = (await api('POST', '/crm/leads', { name: `B23 backfill ${Date.now()}` })).body.leadId;
  await api('PUT', `/crm/leads/${lead0}`, { stage: 6, lostReason: 'x' });
  await db.query("UPDATE crm_leads SET closed_at=NULL WHERE lead_id=$1", [lead0]);
  await db.query("UPDATE crm_leads SET closed_at=COALESCE(converted_at, updated_at, created_at) WHERE stage IN (5,6) AND closed_at IS NULL");
  const unclosed = (await db.query('SELECT COUNT(*)::int n FROM crm_leads WHERE stage IN (5,6) AND closed_at IS NULL')).rows[0].n;
  const backfilled = (await db.query('SELECT closed_at FROM crm_leads WHERE lead_id=$1', [lead0])).rows[0];
  check('B2.3-01 schema + backfill', String(comment).includes('DEPRECATED') && cols.length === 3 && unclosed === 0 && !!backfilled?.closed_at,
    JSON.stringify({ comment: String(comment).slice(0, 60), cols: cols.length, unclosed, backfilled }));

  // B2.3-02 max_charge only in SELECT
  const src = fs.readFileSync(path.join(__dirname, '..', 'apps', 'api', 'src', 'modules', 'maintenance', 'maintenance.slice.ts'), 'utf8');
  const hits = src.split('\n').map((l, i) => ({ i: i + 1, l })).filter(x => x.l.includes('max_charge'));
  check('B2.3-02 max_charge SELECT-only', hits.length === 1 && /SELECT|AS "maxCharge"/.test(hits[0].l), JSON.stringify(hits));

  // B2.3-03 expired vs valid warranty charge
  const product = (await api('POST', '/maintenance/products', { name: `B23-${Date.now()}` })).body.productId;
  const model = (await api('POST', '/maintenance/models', { productId: product, name: 'M1' })).body.modelId;
  const base = { customerName: 'B23 customer', phone: '0101234567', productId: product, modelId: model, productCondition: 'good' };
  const expired = await api('POST', '/maintenance/tickets', { ...base, isWarranty: true, warrantyRef: 'W-EXPIRED',
    warrantyStartDate: shift(-60), warrantyEndDate: shift(-1), warrantyCharged: true, warrantyChargeReason: 'عميل متمسك' });
  const valid = await api('POST', '/maintenance/tickets', { ...base, isWarranty: true, warrantyRef: 'W-VALID',
    warrantyStartDate: shift(0), warrantyEndDate: shift(30), warrantyCharged: true, warrantyChargeReason: 'سبب عادي' });
  const eRow = (await db.query('SELECT expired_warranty_override, expired_warranty_override_reason FROM maintenance_tickets WHERE ticket_id=$1', [expired.body.ticketId])).rows[0];
  const vRow = (await db.query('SELECT expired_warranty_override FROM maintenance_tickets WHERE ticket_id=$1', [valid.body.ticketId])).rows[0];
  const eAct = (await db.query("SELECT action FROM activity_log WHERE entity='maintenance_ticket' AND entity_id=$1 ORDER BY activity_log_id DESC LIMIT 1", [String(expired.body.ticketId)])).rows[0];
  const vAct = (await db.query("SELECT action FROM activity_log WHERE entity='maintenance_ticket' AND entity_id=$1 ORDER BY activity_log_id DESC LIMIT 1", [String(valid.body.ticketId)])).rows[0];
  check('B2.3-03 expired override vs valid charge', expired.status === 201 && valid.status === 201
    && eRow?.expired_warranty_override === true && !!eRow?.expired_warranty_override_reason && eAct?.action === 'maintenance.warranty_expired_override'
    && vRow?.expired_warranty_override === false && vAct?.action === 'maintenance.warranty_charge_override',
    JSON.stringify({ eRow, eAct, vRow, vAct }));

  // B2.3-04 closed_at lifecycle
  const l1 = (await api('POST', '/crm/leads', { name: `B23 lost ${Date.now()}` })).body.leadId;
  await api('PUT', `/crm/leads/${l1}`, { stage: 6, lostReason: 'خسارة' });
  const at6 = (await db.query('SELECT closed_at FROM crm_leads WHERE lead_id=$1', [l1])).rows[0].closed_at;
  await api('PUT', `/crm/leads/${l1}`, { stage: 5 });
  const at5 = (await db.query('SELECT closed_at FROM crm_leads WHERE lead_id=$1', [l1])).rows[0].closed_at;
  const l2 = (await api('POST', '/crm/leads', { name: `B23 won ${Date.now()}` })).body.leadId;
  await api('PUT', `/crm/leads/${l2}`, { stage: 5 });
  const atWon = (await db.query('SELECT closed_at FROM crm_leads WHERE lead_id=$1', [l2])).rows[0].closed_at;
  const l3 = (await api('POST', '/crm/leads', { name: `B23 reopen ${Date.now()}` })).body.leadId;
  await api('PUT', `/crm/leads/${l3}`, { stage: 6, lostReason: 'خسارة' });
  await api('PUT', `/crm/leads/${l3}`, { stage: 3 });
  const atReopen = (await db.query('SELECT closed_at FROM crm_leads WHERE lead_id=$1', [l3])).rows[0].closed_at;
  const reopenAudit = (await db.query("SELECT action FROM activity_log WHERE entity='crm_lead' AND entity_id=$1 AND action='crm.lead.reopened'", [String(l3)])).rows;
  check('B2.3-04 closed_at lifecycle', !!at6 && String(at5) === String(at6) && !!atWon && atReopen === null && reopenAudit.length === 1,
    JSON.stringify({ at6, at5, atWon, atReopen, reopenAudit }));

  // B2.3-05 win rate by=created vs by=closed
  await db.query("UPDATE crm_leads SET created_at='2020-01-01'::date WHERE stage IN (5,6)");
  const from = shift(-1), to = shift(1);
  const byCreated = (await api('GET', `/crm/summary?from=${from}&to=${to}&by=created`)).body.winRate;
  const byClosed = (await api('GET', `/crm/summary?from=${from}&to=${to}&by=closed`)).body.winRate;
  check('B2.3-05 summary by=closed', byCreated.won === 0 && byClosed.won >= 1,
    JSON.stringify({ byCreated, byClosed }));

  console.log(`\nRESULT ${res.filter(r => r.ok).length}/${res.length}`);
  await db.end(); process.exit(res.every(r => r.ok) ? 0 : 1);
}
main().catch(e => { console.error(e.stack); process.exit(2); });
