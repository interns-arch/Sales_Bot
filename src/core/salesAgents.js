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
  k[p] = { removed: true, at: new Date().toISOString(), by };
  write();
  if (prev) require('../integrations/dealerPortal').forgetStaffLogin(prev.username);
  apply();
  store.log('agents', `sales agent +91${p} removed from the ${by}`);
  return { ok: true };
}

// At boot, before the first message: the .env lists plus the dashboard's.
function load() {
  snapshot();
  read();
  apply();
  const n = Object.keys(kept).length;
  if (n) store.log('agents', `sales agents: ${n} change(s) from the dashboard applied over .env`);
}

module.exports = { everAgent, load, list, save, remove, _reset: () => { base = null; kept = null; applied = false; } };
