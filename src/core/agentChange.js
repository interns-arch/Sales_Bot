'use strict';
// A CUSTOMER'S AGENT CHANGED FROM THE DASHBOARD, AS A REQUEST TO THE SUPER ADMIN (founder, 19 Nov: the portal's own
// "data change request" — POST /masterpurchase/data-change-requests { entity_type: "CUSTOMER_AGENT", record_key:
// <account id>, changes: { agent_name: <agent's portal login> }, reason } — "it also ask reason on dashboard and then
// send request"). The Super Admin approves it on the Dealer Portal; the mapping changes there, and the bot reads it from
// the portal as always. The bot does not change the agent itself before that.
//
// Kept in DATA_DIR/agent-change-requests.json: [{ id, portalId, accountId, customer, from, agent, login, reason, by,
// at, status, decidedAt, note }]. status: sent | waiting | approved | rejected | failed. Looked at again (GET
// ?status=…) when the dashboard opens the list, at most once a minute.
const fs = require('fs');
const path = require('path');
const store = require('../store');

const file = () => path.join(process.env.DATA_DIR || path.join(__dirname, '..', '..', 'data'), 'agent-change-requests.json');
const ten = (p) => String(p || '').replace(/\D/g, '').slice(-10);
let rows = null;
function read() {
  if (rows) return rows;
  try {
    rows = JSON.parse(fs.readFileSync(file(), 'utf8')).requests || [];
  } catch (_) {
    rows = [];
  }
  return rows;
}
function write() {
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.writeFileSync(file() + '.tmp', JSON.stringify({ requests: rows }, null, 1));
  fs.renameSync(file() + '.tmp', file());
}

// Customers to pick from, by name, number or account id: [{ id, name, phone, city, agent }] (the portal's list).
function customers(q, limit = 20) {
  const t = String(q || '').trim().toLowerCase();
  if (t.length < 2) return [];
  const d = t.replace(/\D/g, '');
  const out = [];
  for (const e of Object.values((require('./agentMap').load() || {}).byAccount || {})) {
    if (!e) continue;
    const hit = String(e.id) === t || (e.name && e.name.toLowerCase().includes(t)) || (d.length >= 4 && ten(e.phone).includes(d));
    if (hit) out.push({ id: e.id, name: e.name || null, phone: e.phone ? ten(e.phone) : null, city: e.city || null, agent: e.agent || null });
    if (out.length >= limit) break;
  }
  return out;
}

// The agents a request can name: the bot's sales team with a portal login.
function agents() {
  return require('./salesAgents')
    .list()
    .filter((a) => a.salesTeam && a.username)
    .map((a) => ({ phone: a.phone, name: a.name || a.username, login: a.username }));
}

async function send({ accountId, agentPhone, reason, by = 'dashboard' }) {
  const id = Number(accountId);
  const why = String(reason || '').replace(/\s+/g, ' ').trim();
  if (!id) return { ok: false, why: 'Choose the customer.' };
  if (why.length < 3) return { ok: false, why: 'Write the reason for the change.' };
  const a = agents().find((x) => ten(x.phone) === ten(agentPhone));
  if (!a) return { ok: false, why: 'Choose one of the sales agents with a Dealer Portal login.' };
  const acct = (require('./agentMap').load() || {}).byAccount || {};
  const cust = acct[id] || {};
  if (cust.agent && String(cust.agent).toLowerCase() === String(a.name).toLowerCase()) return { ok: false, why: `${cust.name || 'This customer'} is already ${a.name}'s on the portal.` };
  const open = read().find((r) => r.accountId === id && ['sent', 'waiting'].includes(r.status));
  if (open) return { ok: false, why: `A request for ${cust.name || 'this customer'} is already waiting for the Super Admin (to ${open.agent}).` };
  const rec = { id: 'AGC-' + store.nextSeq('agentChange'), portalId: null, accountId: id, customer: cust.name || null, from: cust.agent || null, agent: a.name, agentPhone: a.phone, login: a.login, reason: why.slice(0, 300), by, at: new Date().toISOString(), status: 'sent' };
  try {
    const res = await require('../integrations/dealerPortal').requestAgentChange(id, a.login, rec.reason);
    rec.portalId = (res && (res.id || res.request_id || (res.data && res.data.id))) || null;
    rec.status = 'waiting';
    rec.portalSaid = res && typeof res === 'object' ? JSON.stringify(res).slice(0, 300) : null;
  } catch (e) {
    rec.status = 'failed';
    rec.note = String((e && e.message) || e).replace(/^Dealer Portal \S+ \S+ -> /, '').slice(0, 200);
  }
  read().push(rec);
  write();
  store.log('agents', `${rec.id}: account ${id} ${rec.customer || ''} → ${a.name} (${a.login}) asked of the Super Admin by ${by} — ${rec.status}${rec.note ? ': ' + rec.note : ''}`);
  return rec.status === 'failed' ? { ok: false, why: 'The Dealer Portal did not take the request: ' + rec.note, request: rec } : { ok: true, request: rec };
}

// Their answer, from the portal's own list; a request it no longer lists as waiting is checked against the mapping.
let lastLook = 0;
async function refresh({ force = false } = {}) {
  const waiting = read().filter((r) => r.status === 'waiting');
  if (!waiting.length || (!force && Date.now() - lastLook < 60 * 1000)) return;
  lastLook = Date.now();
  const portal = require('../integrations/dealerPortal');
  const byStatus = {};
  for (const s of ['PENDING', 'APPROVED', 'REJECTED']) byStatus[s] = await portal.agentChangeRequests(s).catch(() => null);
  let changed = false;
  for (const r of waiting) {
    const find = (list) => (list || []).find((x) => (r.portalId && String(x.id) === String(r.portalId)) || (String(x.record_key) === String(r.accountId) && /CUSTOMER_AGENT/i.test(String(x.entity_type || ''))));
    const ap = find(byStatus.APPROVED);
    const rj = find(byStatus.REJECTED);
    if (ap || rj) {
      const x = ap || rj;
      r.status = ap ? 'approved' : 'rejected';
      r.decidedAt = x.reviewed_at || x.updated_at || x.decided_at || new Date().toISOString();
      r.decidedBy = x.reviewed_by_name || x.reviewed_by || x.approved_by || null;
      r.note = x.review_note || x.remarks || x.reject_reason || null;
      changed = true;
      continue;
    }
    // Not listed by status (the list may show only some): the mapping says whether it went through.
    if (!find(byStatus.PENDING)) {
      const row = await portal.agentMappingOf(r.accountId, r.customer).catch(() => null);
      const now = row && String(row.Agent || row.LegacyAgentName || '').toLowerCase();
      if (now && now === String(r.login).toLowerCase()) {
        r.status = 'approved';
        r.decidedAt = new Date().toISOString();
        changed = true;
      }
    }
  }
  if (changed) {
    write();
    try {
      require('./agentMap').ensure && require('./agentMap').ensure();
    } catch (_) {
      /* the map is read again on its own */
    }
  }
}

async function list() {
  await refresh().catch((e) => store.log('agents', 'agent change requests not looked at: ' + String((e && e.message) || e).slice(0, 100)));
  return read().slice(-200).reverse();
}

// APPROVED AT ONCE ON THE SUPER ADMIN LOGIN (founder, 30 Nov: Prateek Sir maps an agent from WhatsApp —
// agent/tools/agentMapping). Then the mapping is read back: only the portal showing the new agent counts.
// -> { ok, why? }
async function approveNow(rec, { by = 'Prateek Sir' } = {}) {
  const portal = require('../integrations/dealerPortal');
  const r = read().find((x) => x.id === (rec && rec.id)) || rec;
  if (!r || !r.portalId) {
    // No id in the portal's answer: found among its waiting requests.
    const waiting = await portal.agentChangeRequests('PENDING').catch(() => []);
    const hit = (waiting || []).find((x) => String(x.record_key) === String(r && r.accountId) && /CUSTOMER_AGENT/i.test(String(x.entity_type || '')));
    if (hit && r) r.portalId = hit.request_id || hit.request_number || hit.id || null;
  }
  if (!r || !r.portalId) return { ok: false, why: 'the request number is not known' };
  const isNew = async () => {
    const row = await portal.agentMappingOf(r.accountId, r.customer).catch(() => null);
    return Boolean(row && [row.Agent, row.LegacyAgentName, row.AgentDisplayName].some((x) => String(x || '').toLowerCase() === String(r.login).toLowerCase()));
  };
  let err = null;
  try {
    await portal.reviewAgentChange(r.portalId, 'approve', `Approved on WhatsApp by ${by}: ${r.reason || ''}`.slice(0, 300));
  } catch (e) {
    err = String((e && e.message) || e).slice(0, 200);
  }
  const done = await isNew();
  if (done) {
    r.status = 'approved';
    r.decidedAt = new Date().toISOString();
    r.decidedBy = by + ' (WhatsApp, Super Admin login)';
    write();
    try {
      require('./agentMap').note(r.accountId, r.agent, r.agentPhone);
      require('./customerAgent')._forget(r.accountId);
    } catch (_) {
      /* read from the portal next time */
    }
    store.log('agents', `${r.id}: approved on the portal by ${by} — ${r.customer || r.accountId} is ${r.agent}'s now${err ? ' (the portal answered an error, but the mapping shows it)' : ''}`);
    return { ok: true };
  }
  store.log('agents', `${r.id}: approve sent for ${by}, but the mapping does not show ${r.login}${err ? ' — ' + err : ''}`);
  return { ok: false, why: err || 'the mapping is not changed yet' };
}

// CHANGED DIRECTLY ON THE MAPPING with the Super Admin login (founder, 30 Nov: "using super admin so no approval needed
// to map agent. and only prateek sir can do this"): kept with the requests, so the dashboard's Agent mapping requests
// show it like any other — done, by whom, why. -> the record
function recordDirect({ accountId, customer, from, agent, agentPhone, login, reason, by }) {
  const rec = { id: 'AGC-' + store.nextSeq('agentChange'), portalId: null, accountId: Number(accountId), customer: customer || null, from: from || null, agent, agentPhone, login, reason: String(reason || '').slice(0, 300), by, at: new Date().toISOString(), status: 'approved', decidedAt: new Date().toISOString(), decidedBy: by + ' (WhatsApp, Super Admin login — set directly, no request)', direct: true };
  read().push(rec);
  write();
  store.log('agents', `${rec.id}: account ${rec.accountId} ${rec.customer || ''} ${rec.from || 'no agent'} -> ${agent} (${login}) set directly on the portal by ${by}`);
  return rec;
}

module.exports = { recordDirect, approveNow, customers, agents, send, refresh, list, _reset: () => { rows = null; lastLook = 0; } };
