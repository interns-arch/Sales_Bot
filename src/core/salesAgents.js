'use strict';
// THE SALES AGENTS THE BOT WORKS WITH, kept from the dashboard (founder,
// 12 Oct: "add dashboard feature to add or remove sales agent detail which
// bot used to create customer, discount and order punch").
//
// An agent is a mobile with up to three things the bot reads:
//   * config.salesTeamNumbers      — he is staff: orders for customers, asks
//                                    discounts, opens accounts;
//   * config.creation.team         — his name, on accounts and approvals;
//   * config.dealerPortal.staffLogins — his own portal login: orders are
//                                    punched on it, accounts name it as the
//                                    sales representative.
// The server's .env still gives the starting lists. What is added, changed or
// removed on the dashboard is kept in DATA_DIR/sales-agents.json and laid over
// them — so a removed .env agent stays removed — and the three config objects
// are changed IN PLACE, so every module sees it at once, without a restart.
//
// Passwords are kept (the bot logs in with them) but never sent back out:
// the dashboard only learns whether one is set.
const fs = require('fs');
const path = require('path');
const config = require('../config');
const store = require('../store');

const file = () => path.join(config.dataDir, 'sales-agents.json');
const ten = (v) => String(v == null ? '' : v).replace(/\D/g, '').slice(-10);
const clean = (v, n = 80) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, n);

let base = null; // the .env lists, as read at boot
let kept = null; // { [ten]: { name, username, password, userId, removed, at, by } }
let applied = false;

function snapshot() {
  if (base) return base;
  base = {
    sales: [...(config.salesTeamNumbers || [])],
    team: { ...((config.creation && config.creation.team) || {}) },
    logins: { ...((config.dealerPortal && config.dealerPortal.staffLogins) || {}) },
  };
  return base;
}

function read() {
  if (kept) return kept;
  try {
    kept = JSON.parse(fs.readFileSync(file(), 'utf8')).agents || {};
  } catch (_) {
    kept = {};
  }
  return kept;
}

function write() {
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.writeFileSync(file() + '.tmp', JSON.stringify({ agents: kept }, null, 1));
  fs.renameSync(file() + '.tmp', file());
}

// An agent's OLD number: the portal sync moved him to a new one (founder, 7 Dec: Himanshu still posts from …9429 in
// SAI CAR DECOR; with no agent there any more he was answered as the customer).
function movedAway(phone) {
  const t = ten(phone);
  const a = t.length === 10 ? read()[t] : null;
  return Boolean(a && a.movedTo);
}

// One of ours now or before: on the .env list, or on the dashboard, removed or not.
// (Live, 2 Nov: Amit Kumar, removed on the dashboard, still works from his number, which
// is also the portal's "Amit (Sample)" account.)
function everAgent(phone) {
  const t = ten(phone);
  if (t.length !== 10) return false;
  return Boolean(read()[t]) || snapshot().sales.some((p) => ten(p) === t);
}

// The .env lists with the dashboard's changes laid over, into the live config.
function apply() {
  applied = true;
  const b = snapshot();
  const k = read();
  const gone = new Set(Object.entries(k).filter(([, a]) => a.removed).map(([p]) => p));
  const live = Object.entries(k).filter(([, a]) => !a.removed);

  const sales = b.sales.filter((p) => !gone.has(ten(p)) && !live.some(([q]) => q === ten(p)));
  for (const [p] of live) sales.push('91' + p);
  config.salesTeamNumbers.length = 0;
  config.salesTeamNumbers.push(...sales);

  const team = config.creation.team;
  for (const key of Object.keys(team)) delete team[key];
  for (const [p, n] of Object.entries(b.team)) if (!gone.has(ten(p))) team[p] = n;
  for (const [p, a] of live) {
    for (const key of Object.keys(team)) if (ten(key) === p) delete team[key];
    if (a.name) team['91' + p] = a.name;
  }

  const logins = config.dealerPortal.staffLogins;
  for (const key of Object.keys(logins)) delete logins[key];
  for (const [p, l] of Object.entries(b.logins)) if (!gone.has(p)) logins[p] = l;
  for (const [p, a] of live) {
    if (a.username && a.password) logins[p] = { username: a.username, password: a.password, userId: a.userId || null };
    else if (a.username === '') delete logins[p];
  }
}

// Every agent as the bot uses them now — never a password.
function list() {
  // Read before boot's load() ran (a tool, a test): laid over first.
  if (!applied) apply();
  const b = snapshot();
  const k = read();
  const phones = new Set([...b.sales.map(ten), ...Object.keys(b.team).map(ten), ...Object.keys(b.logins), ...Object.keys(k)].filter((p) => p.length === 10));
  const team = config.creation.team;
  const logins = config.dealerPortal.staffLogins;
  const sales = new Set(config.salesTeamNumbers.map(ten));
  const out = [];
  for (const p of phones) {
    const a = k[p];
    if (a && a.removed) continue;
    const nameKey = Object.keys(team).find((x) => ten(x) === p);
    const login = logins[p] || null;
    const fromEnv = b.sales.some((x) => ten(x) === p) || Object.keys(b.team).some((x) => ten(x) === p) || Boolean(b.logins[p]);
    out.push({
      phone: '91' + p,
      name: nameKey ? team[nameKey] : null,
      username: login ? login.username : null,
      userId: login ? login.userId || null : null,
      hasPassword: Boolean(login && login.password),
      salesTeam: sales.has(p),
      source: a ? (fromEnv ? 'env + dashboard' : 'dashboard') : 'env',
      changedAt: a ? a.at : null,
      changedBy: a ? a.by || null : null,
    });
  }
  return out.sort((x, y) => String(x.name || '~').localeCompare(String(y.name || '~')) || x.phone.localeCompare(y.phone));
}

// Add a new agent or change one. A blank password keeps the one he has.
// -> { ok, agent, warning? } | { error }
function save(input, { by = 'dashboard' } = {}) {
  const p = ten(input && input.phone);
  if (!/^[6-9]\d{9}$/.test(p)) return { error: 'Mobile must be a 10-digit Indian number.' };
  const name = clean(input.name, 60);
  if (!name) return { error: 'Name is required.' };
  const username = clean(input.username, 80);
  if (/[|,]/.test(username)) return { error: 'Portal username cannot hold "|" or ",".' };
  const prev = config.dealerPortal.staffLogins[p] || null;
  const password = String((input && input.password) || '') || (prev && prev.username === username ? prev.password : '');
  if (username && !password) return { error: 'Portal password is required for a new login.' };
  const userId = parseInt(String((input && input.userId) || '').replace(/\D/g, ''), 10) || null;

  const k = read();
  k[p] = { name, username, password: username ? password : '', userId, removed: false, at: new Date().toISOString(), by };
  write();
  if (prev && (prev.username !== username || prev.password !== password)) require('../integrations/dealerPortal').forgetStaffLogin(prev.username);
  apply();
  store.log('agents', `sales agent ${name} (+91${p}) saved from the ${by}${username ? ' — portal login ' + username : ' — no portal login'}`);

  // A username the portal does not list is saved, but said plainly: orders
  // would fall back and accounts would be refused.
  const known = require('../integrations/dealerPortal').salesAgentLogins();
  const warning =
    username && known && known.length && !known.some((u) => u.toLowerCase() === username.toLowerCase())
      ? `"${username}" is not in the portal's list of sales agent logins — check the spelling.`
      : null;
  return { ok: true, agent: list().find((a) => a.phone === '91' + p), ...(warning ? { warning } : {}) };
}

// Remove an agent: no longer staff, no name, no login. -> { ok } | { error }
function remove(phone, { by = 'dashboard' } = {}) {
  const p = ten(phone);
  if (p.length !== 10) return { error: 'No such number.' };
  if (!list().some((a) => a.phone === '91' + p)) return { error: 'No such agent.' };
  const prev = config.dealerPortal.staffLogins[p] || null;
  const k = read();
  const was = list().find((a) => a.phone === '91' + p);
  k[p] = { removed: true, ...(was && was.name ? { name: was.name } : {}), at: new Date().toISOString(), by };
  write();
  if (prev) require('../integrations/dealerPortal').forgetStaffLogin(prev.username);
  apply();
  store.log('agents', `sales agent +91${p} removed from the ${by}`);
  return { ok: true };
}

// THE PORTAL'S NUMBER, ON THE SYNC BUTTON (founder, 17 Nov: "always use portal number . also add a button when anyone
// number change in dealer portal and i click sync button then only bot check the number of agent and update the
// number show on dealer portal"; live: himanshu_sales is …2002 on the portal and …9429 here). Each agent with a portal
// login is found on the portal's user list by that login; its mobile there, when it differs, becomes the agent's:
// name, login, password and user id move to it, and the old number stops being a sales agent. Never by itself — only
// when the button is pressed. Left alone, and said why: no login, a login the portal does not list, no mobile there,
// a number already another agent's, and a name-only entry (not on the sales team).
// `users`: the portal's users, [{ username, phone, id }]. -> { ok, checked, changed[], skipped[] }
function syncFromPortal(users, { by = 'portal sync' } = {}) {
  if (!applied) apply();
  const byLogin = new Map();
  for (const u of users || []) if (u && u.username) byLogin.set(String(u.username).toLowerCase(), u);
  const agents = list();
  const owner = new Map(agents.map((a) => [ten(a.phone), a]));
  const logins = config.dealerPortal.staffLogins;
  const k = read();
  const skipped = [];
  let checked = 0;
  // First every agent's move is worked out, then all are written together: TWO AGENTS SWAPPED ON THE PORTAL (founder,
  // 19 Nov: "in dealer portal agent ronak and seema number swapped so i want bot also sync the number"; live:
  // ronak_sales …30415 -> …15770 and seema_sales …15770 -> …30415) each take a number the other is leaving, which one
  // by one looked "already another agent's" and both were skipped.
  const moves = [];
  for (const a of agents) {
    if (!a.username) continue;
    checked++;
    const who = { name: a.name || a.username, username: a.username, phone: a.phone };
    const u = byLogin.get(a.username.toLowerCase());
    if (!u) {
      skipped.push({ ...who, why: 'this login is not on the portal' });
      continue;
    }
    const from = ten(a.phone);
    const to = ten(u.phone);
    if (!/^[6-9]\d{9}$/.test(to)) {
      skipped.push({ ...who, why: 'the portal has no mobile for this login' });
      continue;
    }
    if (to === from) continue;
    if (!a.salesTeam) {
      skipped.push({ ...who, portalPhone: '91' + to, why: 'name only, not on the sales team — change it by hand' });
      continue;
    }
    // Never one of the bot's own WhatsApp numbers.
    const own = [config.whatsapp && config.whatsapp.botNumber, process.env.WHATSAPP_BOT_NUMBER, (require('../integrations/whapi')._settings() || {}).self, '919289015775', '919217030421'].map(ten).filter((x) => x.length === 10);
    if (own.includes(to)) {
      skipped.push({ ...who, portalPhone: '91' + to, why: "the portal number is the bot's own WhatsApp number — change it on the portal" });
      continue;
    }
    moves.push({ a, who, from, to, u });
  }
  // A number another agent holds is free only when that agent moves off it in this same sync.
  const leaving = new Set(moves.map((m) => m.from));
  const ok = [];
  for (const m of moves) {
    const other = owner.get(m.to);
    if (other && ten(other.phone) !== m.from && !leaving.has(m.to)) {
      skipped.push({ ...m.who, portalPhone: '91' + m.to, why: `the portal number is already ${other.name || other.username || 'another agent'}'s here` });
      continue;
    }
    if (ok.some((x) => x.to === m.to)) {
      skipped.push({ ...m.who, portalPhone: '91' + m.to, why: 'the portal gives this number to two agents — fix it on the portal' });
      continue;
    }
    ok.push(m);
  }
  // A move whose old number is someone else's new one is a swap: no moved-to / moved-from link is kept, or the two
  // agents would share each other's numbers (numbersOf: approvers, discounts).
  const taken = new Set(ok.map((m) => m.to));
  const changed = [];
  const at = new Date().toISOString();
  const entries = ok.map((m) => {
    const login = logins[m.from] || {};
    const swap = taken.has(m.from);
    return { m, swap, entry: { name: m.a.name || m.a.username, username: m.a.username, password: m.a.username && login.password ? login.password : '', userId: m.a.userId || m.u.id || null, removed: false, at, by, ...(swap ? { swappedFrom: '91' + m.from } : { movedFrom: '91' + m.from }) } };
  });
  for (const { m, swap, entry } of entries) {
    k[m.to] = entry;
    if (!swap) k[m.from] = { removed: true, name: m.a.name || m.a.username, at, by, movedTo: '91' + m.to };
    // Still named elsewhere in the server settings by the old number (an approver, an accountant, an admin): said.
    const roles = require('./staffDirectory').whoIsSync('91' + m.from).roles.filter((r) => !/^sales team|^account-creation/.test(r));
    changed.push({ ...m.who, from: '91' + m.from, to: '91' + m.to, ...(swap ? { swapped: true } : {}), ...(roles.length ? { note: `the old number is still ${roles.join(', ')} in the server settings` } : {}) });
  }
  if (changed.length) {
    write();
    apply();
    for (const c of changed) store.log('agents', `sales agent ${c.name} (${c.username}) ${c.swapped ? 'swapped' : 'moved'} to the portal's number +${c.to}, was +${c.from} — ${by}`);
  }
  return { ok: true, checked, changed, skipped };
}

// The agent a number is or was, by name: a live agent, one removed on the dashboard, or one whose number moved
// (portal sync) — so orders punched from an old number still name him (founder, 17 Nov: Himanshu's number moved
// …9429 -> …2002 and his earlier orders showed "placed by customer"). Null for anyone never an agent.
function nameOf(phone) {
  let t = ten(phone);
  const k = read();
  for (let hop = 0; t.length === 10 && hop < 5; hop++) {
    const a = k[t];
    if (a && a.movedTo) {
      if (a.name) return a.name;
      t = ten(a.movedTo);
      continue;
    }
    if (a && a.name) return a.name;
    const team = snapshot().team;
    const hit = Object.keys(team).find((p) => ten(p) === t);
    return hit ? team[hit] : null;
  }
  return null;
}

// EVERY NUMBER ONE AGENT HAS HAD, following the portal sync's movedTo / movedFrom both ways (founder, 17 Nov:
// Himanshu's discounts stopped going to Prateek Sir after his number moved …9429 -> …2002). Ten-digit numbers,
// the given one first.
function numbersOf(phone) {
  const k = read();
  const seen = [];
  const todo = [ten(phone)];
  while (todo.length && seen.length < 10) {
    const t = todo.shift();
    if (t.length !== 10 || seen.includes(t)) continue;
    seen.push(t);
    const a = k[t];
    if (a && a.movedTo) todo.push(ten(a.movedTo));
    if (a && a.movedFrom) todo.push(ten(a.movedFrom));
  }
  return seen;
}

// WHO PUNCHED IT, BY NAME, KEPT ON THE ORDER (founder, 18 Nov: "if sales agent number is being swapped to each other
// then in dashboard all detail also swapped like order punch by who?" — 242 of 247 staff orders named their agent only
// through the number, looked up on every dashboard read). Set when the order is punched; a number swapped later
// changes nothing already punched. -> true when it set or changed the name.
function stampOrder(order) {
  if (!order || !order.punchedBy) return false;
  const p = ten(order.punchedBy);
  // Who started this order, kept once and never changed (dealerPortal.punchIdentity: the Super Admin login only for
  // an order Prateek Sir started himself).
  if (!order.startedBy) order.startedBy = p;
  if (order.punchedByName && order.punchedByNameFor === p) return false;
  let name = null;
  try {
    const who = require('./staffDirectory').whoIsSync('91' + p);
    if (who && who.staff && who.name) name = who.name;
  } catch (_) {
    /* the directory is a convenience */
  }
  name = name || nameOf(p);
  if (!name) return false;
  order.punchedByName = name;
  order.punchedByNameFor = p;
  return true;
}
// Every order punched before names were kept, named now — once, at boot, while each number is still its agent's.
function stampAllOrders() {
  const st = store.load();
  if (st.punchNamesStamped) return 0;
  let n = 0;
  for (const o of Object.values(st.orders || {})) if (o && !o.punchedByName && stampOrder(o)) n++;
  st.punchNamesStamped = new Date().toISOString();
  store.save();
  store.log('agents', `who punched each order kept by name on ${n} older order(s)`);
  return n;
}

// At boot, before the first message: the .env lists plus the dashboard's.
function load() {
  snapshot();
  read();
  apply();
  const n = Object.keys(kept).length;
  if (n) store.log('agents', `sales agents: ${n} change(s) from the dashboard applied over .env`);
}

module.exports = { everAgent, movedAway, nameOf, numbersOf, stampOrder, stampAllOrders, load, list, save, remove, syncFromPortal, _reset: () => { base = null; kept = null; applied = false; } };
