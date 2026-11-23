'use strict';
// WHO IS IN A CUSTOMER'S GROUP, FROM THE DASHBOARD (founder, 19 Nov: "i want in dashboard to set by default who join
// in group when customer created and also want option to add anyone on that group and able to remove anyone from the
// group").
//
//   - The default members: the staff put in every new customer's group (core/customerGroup), with whether the
//     customer's own agent goes in too. Until the dashboard saves them, NEW_CUSTOMER_GROUP_STAFF as before.
//     The customer and their contact (POC) numbers always go in.
//   - Any group the group number (Whapi) is in: its members read, someone added, someone removed. Only where that
//     number is an admin; the number itself is never removed. Whoever must never be in a group (config.neverInGroups,
//     Prateek Sir) is never added.
// Saved in DATA_DIR/group-defaults.json.
const fs = require('fs');
const path = require('path');
const store = require('../store');

const file = () => path.join(process.env.DATA_DIR || path.join(__dirname, '..', '..', 'data'), 'group-defaults.json');
const ten = (v) => String(v || '').replace(/\D/g, '').slice(-10);
const full = (v) => (ten(v).length === 10 ? '91' + ten(v) : '');
const nameOf = (p) => {
  try {
    const w = require('./staffDirectory').whoIsSync(full(p));
    if (w && w.name) return w.name;
  } catch (_) {
    /* a name is only a label */
  }
  return '+' + full(p);
};

let saved; // undefined: not read; null: no file
function read() {
  if (saved !== undefined) return saved;
  try {
    saved = JSON.parse(fs.readFileSync(file(), 'utf8'));
  } catch (_) {
    saved = null;
  }
  return saved;
}

// -> { members: { phone: name }, addAgent, fromEnv }
function defaults() {
  const s = read();
  if (s && s.members) return { members: s.members, addAgent: s.addAgent !== false, fromEnv: false, at: s.at || null, by: s.by || null };
  const env = String(process.env.NEW_CUSTOMER_GROUP_STAFF || '919810238966,919773900582').split(',').map(full).filter(Boolean);
  return { members: Object.fromEntries(env.map((p) => [p, nameOf(p)])), addAgent: true, fromEnv: true };
}
// The staff numbers for a new group, never one barred from groups.
function defaultPhones() {
  const ok = require('../config').notBarredFromGroups;
  return Object.keys(defaults().members).map(full).filter((p) => p && ok(p));
}

// -> { ok, defaults } | { error }
function saveDefaults(input, { by = 'dashboard' } = {}) {
  const src = (input && input.members) || {};
  const list = Array.isArray(src) ? src : Object.entries(src).map(([phone, name]) => ({ phone, name }));
  const members = {};
  const barred = [];
  for (const x of list) {
    const p = full(x && x.phone);
    if (!/^91[6-9]\d{9}$/.test(p)) return { error: `"${(x && x.phone) || ''}" is not a 10-digit mobile number.` };
    if (!require('../config').notBarredFromGroups(p)) {
      barred.push(p);
      continue;
    }
    members[p] = String((x && x.name) || '').trim().slice(0, 60) || nameOf(p);
  }
  const out = { members, addAgent: input && input.addAgent !== false, at: new Date().toISOString(), by };
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.writeFileSync(file() + '.tmp', JSON.stringify(out, null, 1));
  fs.renameSync(file() + '.tmp', file());
  saved = out;
  store.log('group', `new-customer group members set from the ${by}: ${Object.values(members).join(', ') || 'nobody'}; customer's agent ${out.addAgent ? 'added' : 'not added'}${barred.length ? `; left out (never in groups): ${barred.join(', ')}` : ''}`);
  return { ok: true, defaults: defaults(), ...(barred.length ? { leftOut: barred } : {}) };
}

// ---- the groups themselves (Whapi) ----
const whapi = () => require('../integrations/whapi');
async function call(method, url, body) {
  const s = whapi()._settings();
  if (!s.token) throw new Error('the group number is not set up');
  const res = await fetch(s.url + url, {
    method,
    headers: { Authorization: 'Bearer ' + s.token, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const why = (data && data.error && (data.error.message || data.error.details)) || (data && data.message) || '';
    const e = new Error(why ? String(why).slice(0, 160) : 'HTTP ' + res.status);
    e.status = res.status;
    throw e;
  }
  return data;
}
const gid = (id) => String(id || '').replace(/^wag-/, '').replace(/@.*$/, '').replace(/\D/g, '');
const self = () => full(whapi()._settings().self || '919217030421');

let cache = { at: 0, groups: [] };
// Every group the number is in: [{ id, name, members, botRank, customer }], read at most every five minutes.
async function list({ fresh = false } = {}) {
  if (!fresh && cache.groups.length && Date.now() - cache.at < 5 * 60 * 1000) return cache.groups;
  const out = [];
  for (let offset = 0; offset < 2000; offset += 500) {
    const d = await call('GET', `/groups?count=500&offset=${offset}`);
    const rows = (d && d.groups) || [];
    for (const g of rows) {
      const id = gid(g.id);
      const me = (g.participants || []).find((x) => full(x.id) === self());
      let customer = null;
      try {
        const c = require('./groupCustomer').get(`wag-${id}@whapi`);
        customer = c ? c.name || null : null;
      } catch (_) {
        customer = null;
      }
      out.push({ id, name: g.name || id, members: Number(g.participants_count) || (g.participants || []).length, botRank: (me && me.rank) || null, customer });
    }
    if (rows.length < 500) break;
  }
  out.sort((a, b) => String(a.name).localeCompare(String(b.name)));
  cache = { at: Date.now(), groups: out };
  return out;
}

// -> { id, name, botAdmin, members: [{ phone, name, rank, self }] }
async function members(id) {
  const g = await call('GET', `/groups/${gid(id)}@g.us`);
  const people = (g.participants || []).map((x) => {
    const p = full(x.id);
    return { phone: p || String(x.id || ''), name: p ? nameOf(p) : String(x.id || ''), rank: x.rank || 'member', self: p === self() };
  });
  const me = people.find((x) => x.self);
  return { id: gid(id), name: g.name || gid(id), botAdmin: Boolean(me && /admin|creator/i.test(me.rank)), members: people };
}

async function add(id, phone, { by = 'dashboard' } = {}) {
  const p = full(phone);
  if (!/^91[6-9]\d{9}$/.test(p)) return { error: 'Not a 10-digit mobile number.' };
  if (!require('../config').notBarredFromGroups(p)) return { error: 'This number is never put in a group.' };
  try {
    await call('POST', `/groups/${gid(id)}@g.us/participants`, { participants: [p] });
  } catch (e) {
    store.log('group', `${gid(id)}: ${p} NOT added (${by}) — ${e.message}`);
    return { error: /admin|permission|forbidden/i.test(e.message) || e.status === 403 ? 'The group number is not an admin of this group, so it cannot add people.' : 'WhatsApp did not add them: ' + e.message };
  }
  store.log('group', `${gid(id)}: ${p} added from the ${by}`);
  cache.at = 0;
  return { ok: true };
}

async function remove(id, phone, { by = 'dashboard' } = {}) {
  const p = full(phone);
  if (!p) return { error: 'No such number.' };
  if (p === self()) return { error: 'The group number itself is never removed — the bot works through it.' };
  try {
    await call('DELETE', `/groups/${gid(id)}@g.us/participants`, { participants: [p] });
  } catch (e) {
    store.log('group', `${gid(id)}: ${p} NOT removed (${by}) — ${e.message}`);
    return { error: /admin|permission|forbidden/i.test(e.message) || e.status === 403 ? 'The group number is not an admin of this group, so it cannot remove people.' : 'WhatsApp did not remove them: ' + e.message };
  }
  store.log('group', `${gid(id)}: ${p} removed from the ${by}`);
  cache.at = 0;
  return { ok: true };
}

module.exports = { defaults, defaultPhones, saveDefaults, list, members, add, remove, _reset: () => { saved = undefined; cache = { at: 0, groups: [] }; } };
