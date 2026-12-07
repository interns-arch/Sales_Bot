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
//   - BY STATE (founder, 4 Dec: "option to choose people who auto add in group according to state"): extra people
//     for a customer in that state, on top of the members above. The state as the GSTIN, the account form or the
//     Dealer Portal has it.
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

// The states a list can be kept for: every state and UT of a GSTIN.
const STATES = () => [...new Set(Object.values(require('./dataEntryRequests').GST_STATES))].sort();
const key = (s) => String(s || '').toLowerCase().replace(/&/g, 'and').replace(/\b(nct|of|state|the)\b/g, '').replace(/[^a-z]/g, '');
// "DELHI", "NCT of Delhi", "delhi" -> "Delhi"; null when it is no state.
function stateName(s) {
  const k = key(s);
  if (!k) return null;
  return STATES().find((x) => key(x) === k) || null;
}

// -> { members: { phone: name }, addAgent, byState: { state: { phone: name } }, states: [..], fromEnv }
function defaults() {
  const s = read();
  if (s && s.members) return { members: s.members, addAgent: s.addAgent !== false, byState: s.byState || {}, states: STATES(), fromEnv: false, at: s.at || null, by: s.by || null };
  const env = String(process.env.NEW_CUSTOMER_GROUP_STAFF || '919810238966,919773900582').split(',').map(full).filter(Boolean);
  return { members: Object.fromEntries(env.map((p) => [p, nameOf(p)])), addAgent: true, byState: (s && s.byState) || {}, states: STATES(), fromEnv: true };
}
// The staff numbers for a new group, never one barred from groups.
function defaultPhones() {
  const ok = require('../config').notBarredFromGroups;
  return Object.keys(defaults().members).map(full).filter((p) => p && ok(p));
}
// The extra people for a customer in that state ([] for no state or no list).
function statePhones(state) {
  const n = stateName(state);
  if (!n) return [];
  const ok = require('../config').notBarredFromGroups;
  return Object.keys(defaults().byState[n] || {}).map(full).filter((p) => p && ok(p));
}

// -> { ok, defaults } | { error }
function saveDefaults(input, { by = 'dashboard' } = {}) {
  const barred = [];
  const people = (src) => {
    const list = Array.isArray(src) ? src : Object.entries(src || {}).map(([phone, name]) => ({ phone, name }));
    const out = {};
    for (const x of list) {
      const p = full(x && x.phone);
      if (!/^91[6-9]\d{9}$/.test(p)) return { error: `"${(x && x.phone) || ''}" is not a 10-digit mobile number.` };
      if (!require('../config').notBarredFromGroups(p)) {
        if (!barred.includes(p)) barred.push(p);
        continue;
      }
      out[p] = String((x && x.name) || '').trim().slice(0, 60) || nameOf(p);
    }
    return { out };
  };
  const m = people((input && input.members) || {});
  if (m.error) return { error: m.error };
  const members = m.out;
  const byState = {};
  for (const [st, list] of Object.entries((input && input.byState) || {})) {
    const n = stateName(st);
    if (!n) return { error: `"${st}" is not a state.` };
    const r = people(list);
    if (r.error) return { error: `${n}: ${r.error}` };
    if (Object.keys(r.out).length) byState[n] = { ...(byState[n] || {}), ...r.out };
  }
  const out = { members, addAgent: input && input.addAgent !== false, byState, at: new Date().toISOString(), by };
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.writeFileSync(file() + '.tmp', JSON.stringify(out, null, 1));
  fs.renameSync(file() + '.tmp', file());
  saved = out;
  store.log('group', `new-customer group members set from the ${by}: ${Object.values(members).join(', ') || 'nobody'}; customer's agent ${out.addAgent ? 'added' : 'not added'}${Object.keys(byState).length ? '; by state: ' + Object.entries(byState).map(([s, x]) => `${s} (${Object.values(x).join(', ')})`).join('; ') : ''}${barred.length ? `; left out (never in groups): ${barred.join(', ')}` : ''}`);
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
// Every group the number is in: [{ id, name, members, botRank, customer, createdAt, lastAt (ms), lastFromBot }], read at
// most once a minute (the dashboard's live numbers, 3 Dec).
async function list({ fresh = false } = {}) {
  if (!fresh && cache.groups.length && Date.now() - cache.at < 60 * 1000) return cache.groups;
  const out = [];
  const accounts = new Map(); // ten digits -> Set of customer accounts whose groups they are in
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
        if (c && c.buyerId) {
          for (const p of g.participants || []) {
            const k = String(p.id || '').replace(/\D/g, '').slice(-10);
            if (k.length !== 10) continue;
            if (!accounts.has(k)) accounts.set(k, new Set());
            accounts.get(k).add(Number(c.buyerId));
          }
        }
      } catch (_) {
        customer = null;
      }
      out.push({ id, name: g.name || id, members: Number(g.participants_count) || (g.participants || []).length, botRank: (me && me.rank) || null, customer,
        createdAt: Number(g.created_at) > 0 ? Number(g.created_at) * 1000 : null,
        // The last message of any kind, and whether the group number sent it (Whapi keeps only the last one).
        lastAt: g.last_message && Number(g.last_message.timestamp) > 0 ? Number(g.last_message.timestamp) * 1000 : null,
        lastFromBot: Boolean(g.last_message && g.last_message.from_me),
      });
    }
    if (rows.length < 500) break;
  }
  out.sort((a, b) => String(a.name).localeCompare(String(b.name)));
  cache = { at: Date.now(), groups: out };
  team = { at: Date.now(), counts: new Map([...accounts].map(([k, s]) => [k, s.size])) };
  return out;
}

// IN MANY CUSTOMERS' GROUPS = OUR TEAM (founder, 7 Dec, "Fix 1–4"; live, 11:12 and 11:45: a staff phone on no list
// posted the same skid-plate photos into about 20 customer groups, and in 15 the bot took them for that customer's
// order — carts, Draft SOs, reminders until 14:47). A customer sits in their own group; a number in the groups of
// TEAM_MIN_ACCOUNTS (4) or more different customer accounts is one of our people, whatever list it is missing from.
// Read from the group list (above), at most every 10 minutes; a list not read yet is waited for 5 s at most.
let team = { at: 0, counts: new Map() };
let teamReading = null;
const teamMin = () => Math.max(2, Number(process.env.TEAM_MIN_ACCOUNTS) || 4);
async function inManyCustomerGroups(phone, { now = Date.now() } = {}) {
  const k = String(phone || '').replace(/\D/g, '').slice(-10);
  if (k.length !== 10) return false;
  const stale = !team.at || now - team.at > 10 * 60 * 1000;
  if (stale && !whapi()._settings().token) return (team.counts.get(k) || 0) >= teamMin();
  if (stale) {
    if (!teamReading) {
      teamReading = list({ fresh: true })
        .catch((e) => store.log('group', 'group list not read for the team check: ' + String((e && e.message) || e).slice(0, 100)))
        .finally(() => {
          teamReading = null;
        });
    }
    if (!team.at) {
      let to;
      await Promise.race([teamReading, new Promise((r) => (to = setTimeout(r, 5000)))]);
      clearTimeout(to);
    }
  }
  return (team.counts.get(k) || 0) >= teamMin();
}

// WHO WROTE IN EACH GROUP (founder, 3 Dec: active and quiet groups by day, week, month). From the chat log
// (shared/chats.jsonl and the one before it): a person's message, never the group number's own, never a join or
// leave notice. -> { since (ms, the first group message logged), groups: { id: { at, by, days: { 'YYYY-MM-DD' (India): n } } } }
// Days older than 70 days are dropped. Read at most once a minute.
let seen = { at: 0, out: null };
const IST = 330 * 60 * 1000;
const istDay = (ms) => new Date(ms + IST).toISOString().slice(0, 10);
function activity() {
  if (seen.out && Date.now() - seen.at < 60 * 1000) return seen.out;
  const dir = require('../config').sharedDir;
  const me = self();
  const oldest = istDay(Date.now() - 70 * 86400000);
  const groups = {};
  let since = null;
  for (const name of ['chats.1.jsonl', 'chats.jsonl']) {
    let text = '';
    try {
      text = fs.readFileSync(path.join(dir, name), 'utf8');
    } catch (_) {
      continue;
    }
    for (const line of text.split('\n')) {
      if (!line.includes('"group":true')) continue;
      // Group messages are logged since 17 Nov: the first one says how far back "quiet" can be told.
      if (since === null && line.startsWith('{"at":"')) since = Date.parse(line.slice(7, 31)) || null;
      if (!line.includes('"dir":"in"')) continue;
      let e;
      try {
        e = JSON.parse(line);
      } catch (_) {
        continue; // a torn line
      }
      if (e.type === 'action' || e.sender === 'admin' || full(e.phone) === me) continue;
      const id = gid(e.chatId);
      const at = Date.parse(e.at);
      if (!id || !at) continue;
      const g = groups[id] || (groups[id] = { at: 0, by: null, days: {} });
      if (at >= g.at) {
        g.at = at;
        g.by = e.sender || (e.phone ? '+' + e.phone : null);
      }
      const d = istDay(at);
      if (d >= oldest) g.days[d] = (g.days[d] || 0) + 1;
    }
  }
  seen = { at: Date.now(), out: { since, groups } };
  return seen.out;
}

// -> { id, name, botAdmin, members: [{ phone, name, rank, self }] }
async function members(id) {
  const g = await call('GET', `/groups/${gid(id)}@g.us`);
  const people = (g.participants || []).map((x) => {
    const p = full(x.id);
    return { phone: p || String(x.id || ''), name: p ? nameOf(p) : String(x.id || ''), rank: x.rank || 'member', self: p === self() };
  });
  const me = people.find((x) => x.self);
  return { id: gid(id), name: g.name || gid(id), botAdmin: Boolean(me && /admin|creator/i.test(me.rank)), customer: linkedTo(id), members: people };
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

// THIS GROUP IS THAT CUSTOMER (founder, 24 Nov; live, CARTRENDS🤝NOIDA BUMPER REPAIR: made by hand, never linked,
// so Roshan Mishra's 39 part lists there were taken as staff talking in a group with no customer). The account as
// the Dealer Portal has it, its branch as the sales bot reads it; from then on the group is that customer
// (core/groupCustomer), as a group the bot made is. -> { ok, customer } | { error }
async function link(id, accountId, { by = 'dashboard' } = {}) {
  const acc = Number(String(accountId || '').replace(/\D/g, ''));
  if (!acc) return { error: 'Enter the customer’s account number.' };
  const portal = require('../integrations/dealerPortal');
  const a = await portal.account(acc).catch(() => null);
  if (!a || !a.id) return { error: 'No account with that number on the Dealer Portal.' };
  const phone = String(a.mobile || a.phone || '').replace(/\D/g, '').slice(-10);
  let c = null;
  if (phone.length === 10) {
    const lk = await portal.lookupCustomer(phone).catch(() => null);
    if (lk && lk.found && Number(lk.buyerId) === Number(a.id)) c = lk;
  }
  if (!c) {
    c = { found: true, buyerId: Number(a.id), branchId: require('./dataEntryRequests').branchFor({ state: a.state_name || '', city: '', address: a.address || '' }), name: a.name || '', phone: phone ? '91' + phone : null, gstNo: a.gst_no || null };
  }
  const gc = require('./groupCustomer');
  const chat = `wag-${gid(id)}@whapi`;
  const before = gc.get(chat);
  if (before && Number(before.buyerId) === Number(c.buyerId)) return { ok: true, customer: { accountId: c.buyerId, name: c.name }, already: true };
  if (!gc.set(chat, c, by, null)) return { error: 'This account’s number is one of our staff numbers, so it cannot be a group’s customer.' };
  cache.at = 0;
  return { ok: true, customer: { accountId: c.buyerId, name: c.name } };
}
// LINKED BY ITS MEMBERS (founder, 24 Nov: "customer number already in group 98684 88786"): a group no customer is
// linked to is linked to the one customer account among its members' numbers — our staff, the group number and
// anyone barred left aside. Two different customers in it (a staff group, a dealer's family): left alone, said in the
// log. Looked at once every six hours a group, when a message comes in it. -> { linked: customer } | { skipped }
const triedAt = new Map();
async function linkByMembers(chatOrId, { now = Date.now(), force = false } = {}) {
  const id = gid(chatOrId);
  const chat = `wag-${id}@whapi`;
  const gc = require('./groupCustomer');
  if (!id || gc.isInternal(chat)) return { skipped: 'internal group' };
  if (gc.get(chat)) return { skipped: 'already linked' };
  if (!force && now - (triedAt.get(id) || 0) < 6 * 60 * 60 * 1000) return { skipped: 'looked at lately' };
  triedAt.set(id, now);
  const g = await call('GET', `/groups/${id}@g.us`);
  const phones = (g.participants || []).map((x) => full(x.id)).filter((p) => p && p !== self() && !gc.isStaffNumber(p) && require('../config').notBarredFromGroups(p)).slice(0, 20);
  const found = new Map();
  for (const p of phones) {
    const who = await require('./customers').resolve(p).catch(() => null);
    if (who && who.found && who.buyerId) found.set(Number(who.buyerId), { who, phone: p });
  }
  if (found.size !== 1) {
    store.log('group', `${chat} (${g.name || id}): not linked by its members — ${found.size ? found.size + ' customer accounts among them' : 'no customer account among them'}`);
    return { skipped: found.size ? 'several customers' : 'no customer' };
  }
  const [{ who, phone }] = [...found.values()];
  if (!gc.set(chat, who, 'group members', phone)) return { skipped: 'not set' };
  store.log('group', `${chat} (${g.name || id}): linked to ${who.name} (account ${who.buyerId}) — its number +${phone} is a member`);
  cache.at = 0;
  return { linked: { accountId: who.buyerId, name: who.name } };
}

// The customer a group is linked to, or null.
function linkedTo(id) {
  try {
    const c = require('./groupCustomer').get(`wag-${gid(id)}@whapi`);
    return c ? { accountId: c.buyerId, name: c.name || null } : null;
  } catch (_) {
    return null;
  }
}

module.exports = { linkByMembers, link, linkedTo, defaults, defaultPhones, statePhones, stateName, saveDefaults, list, activity, members, add, remove, inManyCustomerGroups, _team: (counts) => { team = { at: Date.now(), counts: new Map(Object.entries(counts || {})) }; }, _reset: () => { saved = undefined; cache = { at: 0, groups: [] }; seen = { at: 0, out: null }; team = { at: 0, counts: new Map() }; } };
