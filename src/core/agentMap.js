'use strict';
// WHOSE CUSTOMER — THE AGENT MAPPING THE PORTAL KEEPS.
//
// Founder, 3 Oct: "Every ledger should be fetched with Agent mapping Only."
// Every customer account on the dealer portal sits in a ledger group named
// for its agent — "Agent Jagdish- 8700390286", "Agent Seema- 9289015775".
// That is the mapping: the agent-wise reports (core/outstandingReport, the
// day-end pendency) group by it and nothing else.
//
// The portal has no "which agent" route, only the full customer list
// (7,621 rows, ~85 s). The GSTIN index already reads it at boot and every six
// hours (integrations/dealerPortal), so the map is built from that same read
// and kept on disk — a restart does not have to wait 85 seconds for it.
const fs = require('fs');
const path = require('path');
const config = require('../config');
const store = require('../store');

const file = () => path.join(config.dataDir, 'agent-map.json');
const STALE_MS = 20 * 60 * 60 * 1000;
let loaded = null;

const titleCase = (s) =>
  String(s || '')
    .trim()
    .toLowerCase()
    .replace(/\b[a-z]/g, (c) => c.toUpperCase());

// OUR OWN NUMBER IS NOBODY'S (founder, 5 Nov: "why bot send so much template to bot number itself?"; live: the
// portal gives agent Seema the bot's number on 122 accounts, WhatsApp refuses a message to itself, and Alok Auto's
// "Pls call" reached no one). The agent is found by name on our own sales team; if not there, there is no number.
function ourOwn(phone) {
  const t = String(phone || '').replace(/\D/g, '').slice(-10);
  const mine = Object.values(require('../config').bots || {}).map((b) => String((b && b.number) || '').replace(/\D/g, '').slice(-10));
  return t.length === 10 && mine.includes(t);
}
// A name -> that agent's number on our sales team. The whole name first; the first name only when ONE agent has it
// (founder, 30 Nov: with three Shubhams on the team, "shubham" was always Shubham Maurya — Customer Testing's card
// named him while the portal's Agent was shubham_sales, Shubham Singh Rajput's login).
function teamNumberOf(name) {
  const norm = (s) => String(s || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const whole = norm(name);
  const want = whole.split(' ')[0];
  if (!want) return null;
  const staff = require('./staffDirectory');
  const firsts = [];
  for (const p of require('../config').salesTeamNumbers || []) {
    if (ourOwn(p)) continue;
    const who = staff.whoIsSync(p);
    if (!who || !who.name) continue;
    const full = norm(who.name);
    const num = '91' + String(p).replace(/\D/g, '').slice(-10);
    if (full === whole) return num;
    if (full.split(' ')[0] === want && !firsts.includes(num)) firsts.push(num);
  }
  return firsts.length === 1 ? firsts[0] : null;
}

// THE AGENT COLUMN FIRST (founder, 6 Nov: "in dealer portal ashish motor has agent bhupendra but in chat it
// show hajra and bot send so to agent ashok why?" — chose "Use the Agent column"). The portal's Agent is the
// login on the account (achead2name, "bhupendra_sales"); its group, "Agent Hajra- 9217030422", is an older
// label and its number was Ashok's. The login is matched by name on our own sales team; the group only when
// there is no login, or the login is nobody on our team.
// "bhupendra_sales" -> { agent: 'Bhupendra', agentPhone: his number on our sales team }, or null.
function loginAgent(login) {
  const raw = String(login || '').trim();
  if (!raw || raw.toLowerCase() === 'null') return null;
  const staff = require('./staffDirectory');
  // THE LOGIN ITSELF FIRST: the agent whose portal login the bot holds (the dashboard's sales agents) is that login's agent.
  let held = null;
  try {
    held = require('./salesAgents').list().find((a) => a.salesTeam && a.username && a.username.toLowerCase() === raw.toLowerCase() && !ourOwn(a.phone));
  } catch (_) {
    /* the list is a convenience */
  }
  if (held) {
    const who = staff.whoIsSync(held.phone);
    return { agent: (who && who.name) || held.name || raw, agentPhone: '91' + String(held.phone).replace(/\D/g, '').slice(-10) };
  }
  const name = (staff._nameFromUsername ? staff._nameFromUsername(raw) : null) || raw;
  const phone = teamNumberOf(name);
  if (!phone) return null;
  const who = staff.whoIsSync(phone);
  return { agent: (who && who.name) || titleCase(name.split(/\s+/)[0]), agentPhone: phone };
}

// "Agent Jagdish- 8700390286" -> { agent: 'Jagdish', agentPhone: '918700390286' }
// "Agent Rahul Sinha- 8210045690" -> { agent: 'Rahul Sinha', … }
// "Sundry Debtors", "B2B ACCOUNTS" -> no agent; the group is kept to say why.
function parseGroup(g) {
  const s = String(g == null ? '' : g).trim();
  if (!s || s.toLowerCase() === 'null') return { agent: null, agentPhone: null, group: null };
  const m = s.match(/^agent\s+(.+?)\s*[-–:]?\s*(\+?\d[\d\s]{8,15})\s*$/i) || s.match(/^agent\s+(.+)$/i);
  if (m) {
    const digits = String(m[2] || '').replace(/\D/g, '').slice(-10);
    const agent = titleCase(m[1].replace(/[-–:]+$/, ''));
    const agentPhone = digits.length === 10 ? '91' + digits : null;
    return { agent, agentPhone: ourOwn(agentPhone) ? teamNumberOf(agent) : agentPhone, group: s };
  }
  return { agent: null, agentPhone: null, group: s };
}

// The full customer list -> the map, written to disk.
function fromRows(rows) {
  const byPartner = {};
  const byAccount = {};
  let mapped = 0;
  for (const r of rows || []) {
    if (!r || !r.id) continue;
    const e = entryOf(r);
    if (e.agent) mapped++;
    byAccount[r.id] = e;
    if (r.odoo_partner_id) byPartner[r.odoo_partner_id] = e;
  }
  loaded = { at: Date.now(), customers: Object.keys(byAccount).length, mapped, byPartner, byAccount };
  save(loaded);
  store.log('agents', `agent map: ${loaded.customers} customers, ${mapped} mapped to an agent`);
  return loaded;
}

// One customer-list row -> its entry in the map.
function entryOf(r) {
  let g = parseGroup(r.group_name);
  // The customer list has no Agent column: the portal's agent mapping has it (core/agentCustomers; 7 Nov,
  // Jaipur group: Shiv govind motor, 8172, is Nirmal's there with no group, and his payment found nobody).
  const byLogin = loginAgent(r.achead2name || r.Agent || loginOfAccount(r.id));
  if (byLogin) g = { ...byLogin, group: g.group, fromLogin: true };
  // An agent set on the dashboard while the portal has none (core/agentAssign).
  if (!g.agent) {
    const pick = require('./agentAssign').chosen(r.id);
    if (pick) g = { agent: pick.name, agentPhone: pick.phone, group: g.group, fromDashboard: true };
  }
  // Where it is, for the best-agent suggestion (core/agentAssign).
  const pin = (String(r.address || '').match(/\b([1-9]\d{5})\b/) || [])[1] || null;
  return { id: r.id, name: r.name || null, phone: r.mobile || r.phone || null, odoo: r.odoo_partner_id || null, ...g, pin, city: r.city || null, state: r.state_name || null, addr: r.address || null, gst: r.gst_no || null };
}

function save(m) {
  try {
    fs.mkdirSync(path.dirname(file()), { recursive: true });
    fs.writeFileSync(file() + '.tmp', JSON.stringify(m));
    fs.renameSync(file() + '.tmp', file());
  } catch (e) {
    store.log('agents', 'agent map not saved: ' + String((e && e.message) || e).slice(0, 100));
  }
}

// A CUSTOMER JUST MADE ON THE PORTAL (core/portalNewCustomer, founder, 17 Dec): in the map now, not at its next read,
// so the name / GST search and the dashboard know them. An account already on it keeps what the portal's list gave.
function addAccount(r) {
  const m = load();
  if (!m || !m.byAccount || !r || !r.id || m.byAccount[r.id]) return false;
  const e = entryOf(r);
  // A new map object: the name search (core/customerMatch) and the agent numbers are rebuilt from it.
  const { maxId, ...rest } = m;
  loaded = { ...rest, byAccount: { ...m.byAccount, [r.id]: e }, customers: (m.customers || Object.keys(m.byAccount).length) + 1, mapped: (m.mapped || 0) + (e.agent ? 1 : 0) };
  save(loaded);
  return true;
}

const loginOfAccount = (id) => {
  try {
    return require('./agentCustomers').loginOf(id);
  } catch (_) {
    return '';
  }
};
function load() {
  if (loaded) return loaded;
  try {
    loaded = JSON.parse(fs.readFileSync(file(), 'utf8'));
    // A map saved before this rule.
    const seen = new Map();
    const byLoginOf = (login) => {
      if (!seen.has(login)) seen.set(login, loginAgent(login));
      return seen.get(login);
    };
    for (const e of [...Object.values(loaded.byAccount || {}), ...Object.values(loaded.byPartner || {})]) {
      if (e && ourOwn(e.agentPhone)) e.agentPhone = teamNumberOf(e.agent);
      // The Agent column first (founder, 6 Nov), for a map saved without it.
      const login = e && !e.fromLogin && !e.fromDashboard ? loginOfAccount(e.id) : '';
      const bl = login ? byLoginOf(login) : null;
      if (bl) Object.assign(e, bl, { fromLogin: true });
    }
  } catch (_) {
    loaded = null;
  }
  return loaded;
}

// The map, read from the portal first when it is missing or a day old.
// Waits for that read (it is what the morning report needs); never throws.
async function ensure() {
  const m = load();
  if (m && Date.now() - (m.at || 0) < STALE_MS) return m;
  try {
    await require('../integrations/dealerPortal').warmGstIndex();
  } catch (_) {
    /* the copy we have, if any, is used */
  }
  return load();
}

const forPartner = (odooId) => {
  const m = load();
  return (m && odooId != null && m.byPartner[odooId]) || null;
};
const forAccount = (accountId) => {
  const m = load();
  return (m && accountId != null && m.byAccount[accountId]) || null;
};

// IS THIS ACCOUNT ON THE PORTAL'S CUSTOMER LIST? The list leaves archived and
// inactive accounts out; the name search does not (8 Oct, live: Chaudhary
// Motors is two accounts, 7980 and 7981 — same name, same phone. 7981 is
// archived, the search still returned it, Ronak picked it, and the portal
// refused the punch: "missing, inactive, or archived"). -> true | false, or
// null when it cannot be told: no list, a list two days old, or an account
// opened after the list was read (its id is above every id on it).
const LISTED_TRUST_MS = 48 * 60 * 60 * 1000;
function listed(accountId) {
  const m = load();
  const id = Number(accountId);
  if (!m || !m.byAccount || !id || Date.now() - (m.at || 0) > LISTED_TRUST_MS) return null;
  if (m.byAccount[id]) return true;
  if (m.maxId === undefined) m.maxId = Math.max(0, ...Object.keys(m.byAccount).map(Number).filter(Number.isFinite));
  return id > m.maxId ? null : false;
}

// An agent group just set on the portal (dealerPortal.setAgentGroup): in the
// map now, not at its next six-hourly read.
function note(accountId, agentName, phone, opts = {}) {
  const m = load();
  if (!m || !m.byAccount || !accountId) return;
  const p = String(phone || '').replace(/\D/g, '').slice(-10);
  const prev = m.byAccount[accountId] || { id: Number(accountId) };
  m.byAccount[accountId] = { ...prev, agent: String(agentName || '').trim() || null, agentPhone: p ? '91' + p : null, group: `Agent ${String(agentName || '').trim()}${p ? '- ' + p : ''}`, fromDashboard: Boolean(opts.fromDashboard) };
  try {
    fs.writeFileSync(file() + '.tmp', JSON.stringify(m));
    fs.renameSync(file() + '.tmp', file());
  } catch (_) {
    /* kept in memory until the next read */
  }
}

// Is this number an agent's, as the portal's own agent groups name them
// ("Agent Jagdish- 8700390286")? Kept as a set per read of the map.
let agentNumbers = null;
function isAgentNumber(phone) {
  const t = String(phone || '').replace(/\D/g, '').slice(-10);
  if (t.length !== 10) return false;
  const m = load();
  if (!m || !m.byAccount) return false;
  if (!agentNumbers || agentNumbers.map !== m) {
    const set = new Set();
    for (const a of Object.values(m.byAccount)) if (a && a.agentPhone) set.add(String(a.agentPhone).slice(-10));
    agentNumbers = { map: m, set };
  }
  return agentNumbers.set.has(t);
}

module.exports = { ourOwn, isAgentNumber, parseGroup, loginAgent, fromRows, addAccount, ensure, load, forPartner, forAccount, listed, note, _reset: () => { loaded = null; } };
