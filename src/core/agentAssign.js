'use strict';
// CUSTOMERS WITH NO AGENT, GIVEN ONE ON THE DASHBOARD (founder, 19 Oct: "if
// customer create without any agent (by itself customer create), in dashboard
// we can set agent for that customer and it also update on dealer portal ...
// it also suggest which agent is best suite for this customer according to
// customer location and agent customer location").
//
//   - The list: the accounts customers opened themselves on WhatsApp (the
//     approval log: approved, opened by nobody) that have no agent on the
//     portal.
//   - The suggestion: the agent with the most portal-mapped customers in the
//     same PIN; then the same area (first four digits), then the same city.
//     Only agents of the bot's sales team. The beat routes are not used (they
//     are kept apart from the mapping — memory beat-route-separate-from-mapping).
//   - Save: the bot uses that agent at once (customerAgent, the agent map), and
//     the portal's agent mapping is written (agentGroups) — kept and tried
//     again until the portal allows the bot to (today it answers "Only Super
//     Admin can manage mapping approvals").
const config = require('../config');
const store = require('../store');
const chatState = require('./chatState');

const set = chatState.slot('agentAssign.set', { maxAgeMs: 400 * 24 * 60 * 60 * 1000 }); // accountId -> { name, phone, customer, by, at }

const ten = (p) => String(p || '').replace(/\D/g, '').slice(-10);
const pinOf = (s) => (String(s || '').match(/\b([1-9]\d{5})\b/) || [])[1] || null;

// Set on the dashboard, for the bot: -> { name, phone } | null
function chosen(accountId) {
  const v = set.get(String(Number(accountId)));
  return v ? { name: v.name, phone: v.phone } : null;
}

// The bot's sales team: [{ name, phone }]
function team() {
  const staff = require('./staffDirectory');
  const out = [];
  for (const p of config.salesTeamNumbers || []) {
    const phone = store.normPhone(p);
    const who = staff.whoIsSync(phone) || {};
    if (who.name && !out.some((x) => x.phone === phone)) out.push({ name: who.name, phone });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

// The best agents for a place -> [{ name, phone, count, by: 'PIN 110043' }] (top 3)
function suggest({ pin, city } = {}) {
  const m = require('./agentMap').load();
  const mine = new Map(team().map((a) => [ten(a.phone), a]));
  const rows = m && m.byAccount ? Object.values(m.byAccount) : [];
  const tally = (match, by) => {
    const c = new Map();
    for (const r of rows) {
      const a = r.agentPhone && mine.get(ten(r.agentPhone));
      if (!a || !match(r)) continue;
      c.set(a.phone, (c.get(a.phone) || 0) + 1);
    }
    return [...c.entries()]
      .sort((x, y) => y[1] - x[1])
      .slice(0, 3)
      .map(([phone, count]) => ({ ...mine.get(ten(phone)), count, by }));
  };
  if (pin) {
    const exact = tally((r) => r.pin === pin, 'PIN ' + pin);
    if (exact.length) return exact;
    const area = tally((r) => r.pin && r.pin.slice(0, 4) === pin.slice(0, 4), 'area ' + pin.slice(0, 4) + 'xx');
    if (area.length) return area;
  }
  const c = String(city || '').trim().toLowerCase();
  if (c) {
    const byCity = tally((r) => r.city && String(r.city).toLowerCase() === c, c.replace(/\b\w/g, (x) => x.toUpperCase()));
    if (byCity.length) return byCity;
  }
  return [];
}

// The accounts customers opened themselves, with no agent on the portal.
async function list() {
  const map = require('./agentMap');
  await map.ensure().catch(() => null);
  const log = require('./approvalLog').between('2020-01-01', '2100-01-01');
  const seen = new Set();
  const out = [];
  for (const e of log.slice().reverse()) {
    if (e.kind !== 'account' || e.event !== 'approved' || e.openedBy || seen.has(e.id)) continue;
    seen.add(e.id);
    let acct = (e.odooPartner && map.forPartner(e.odooPartner)) || null;
    if (!acct && e.phone) {
      const rows = await require('../integrations/dealerPortal').searchAccountsByMobile(e.phone).catch(() => []);
      if (rows[0]) acct = { id: Number(rows[0].id), name: rows[0].name, agent: null };
    }
    const accountId = acct ? Number(acct.id) : null;
    const pick = accountId ? set.get(String(accountId)) : null;
    // An agent on the portal (and not the one written from here): not this list's.
    if (acct && acct.agent && !(pick && ten(acct.agentPhone) === ten(pick.phone))) continue;
    const pin = pinOf(e.address);
    const city = (String(e.address || '').split(',').map((x) => x.trim()).filter(Boolean).slice(-3, -2)[0]) || null;
    out.push({
      requestId: e.id,
      accountId,
      customer: e.customer || e.name || (acct && acct.name) || '',
      phone: e.phone || null,
      openedAt: e.at,
      address: e.address || null,
      pin,
      location: e.location || null,
      agent: pick ? { name: pick.name, phone: pick.phone, by: pick.by || null, at: pick.at } : null,
      portal: pick ? (acct && acct.agent && ten(acct.agentPhone) === ten(pick.phone) && !acct.fromDashboard ? 'updated' : 'waiting') : null,
      suggestions: suggest({ pin, city }),
    });
  }
  return { rows: out, team: team() };
}

// Save on the dashboard -> { ok, portal: 'set' | 'had' | 'refused' | 'failed' }
async function assign({ accountId, customer, agentPhone, by = 'dashboard' }) {
  const id = Number(accountId);
  if (!id) return { ok: false, why: 'no account id' };
  const a = team().find((x) => ten(x.phone) === ten(agentPhone));
  if (!a) return { ok: false, why: 'not one of the bot\'s sales agents' };
  set.set(String(id), { name: a.name, phone: a.phone, customer: customer || null, by, at: Date.now() });
  require('./customerAgent')._forget && require('./customerAgent')._forget(id);
  try {
    require('./agentMap').note(id, a.name, a.phone, { fromDashboard: true });
  } catch (_) {
    /* the map catches up at its next read */
  }
  const r = await require('./agentGroups').assign(id, customer || '', a.name, a.phone).catch(() => 'failed');
  store.log('agents', `account ${id} ${customer || ''}: agent ${a.name} set on the dashboard by ${by} — portal ${r}`);
  return { ok: true, agent: a, portal: r };
}

module.exports = { list, assign, suggest, chosen, team, _pinOf: pinOf };
