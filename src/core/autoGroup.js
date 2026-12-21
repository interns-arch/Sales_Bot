'use strict';
// EVERY DEALER CUSTOMER IN A WHATSAPP GROUP, BY ITSELF (founder, 15 Dec: "bot check both group msg and find customer
// … if there has any customer whose group is not created bot made automatically without asking for permission but
// maximum 15 group per day … next morning 9 am … if customer has group but not linked then link customer and send one
// time greeting … show bot not do extra work").
//
// Where customers come from: every bill the bot posts to the Sales Invoice group (core/invoiceGroup — its account id),
// that group's earlier bills once, and phone / GST numbers written in CARTRENDS_FIELD_SALES (wa/relayPoller).
//
// Each customer is settled at the first step that answers, cheapest first, and remembered, so nothing is done twice:
//   1. looked at in the last 7 days, or a dummy phone (9000000001…)            -> stop
//   2. a group already linked to the account                                    -> stop
//   3. no sales agent mapped on the portal (online / retail buyers)             -> stop
//   4. a group with their own number in it (the group list, read once an hour)  -> link it, greet once
//   5. none                                                                     -> make one (core/customerGroup.create):
//      at most AUTO_GROUPS_PER_DAY (15) a day, between 9 am and 9 pm IST; the rest wait in a queue made from 9 am.
// A number in several groups (our own staff, a team phone) never decides a link, and neither does a group with more
// than one customer's number, or a big one: then nothing is linked and nothing is made — a person looks.
//
//   AUTO_GROUPS=off            nothing is looked at, linked or made
//   AUTO_GROUPS_PER_DAY        new groups a day (15)
//   FIELD_SALES_GROUP_ID       the field sales group (120363431298128298)
const store = require('../store');

const DAY = 24 * 60 * 60 * 1000;
const RECHECK = 7 * DAY;
const LIST_MS = 60 * 60 * 1000;
const BIG_GROUP = 40;
const SALES_INVOICE = '120363430505171361';
const on = () => String(process.env.AUTO_GROUPS || '').toLowerCase() !== 'off';
const perDay = () => Math.max(0, Number(process.env.AUTO_GROUPS_PER_DAY) || 15);
const fieldSalesGroup = () => String(process.env.FIELD_SALES_GROUP_ID || '120363431298128298').replace(/\D/g, '');
const ten = (v) => String(v || '').replace(/\D/g, '').slice(-10);
const gid = (v) => String(v || '').replace(/^wag-/, '').replace(/@.*$/, '').replace(/\D/g, '');

// India time: the date (for the day's count) and the hour.
const ist = (now) => new Date(now + 5.5 * 60 * 60 * 1000);
const dayOf = (now) => ist(now).toISOString().slice(0, 10);
const hourOf = (now) => ist(now).getUTCHours();
const workingHours = (now) => hourOf(now) >= 9 && hourOf(now) < 21;

// A placeholder number the portal holds for an online buyer: 9000000001, 9800000013, 9999999999.
function dummyPhone(p) {
  const t = ten(p);
  if (t.length !== 10) return true;
  return /^(\d)\1{9}$/.test(t) || /0{4,}/.test(t.slice(2)) || /^(\d)\1{5}/.test(t.slice(1));
}

function root() {
  const st = store.load();
  if (!st.autoGroups || typeof st.autoGroups !== 'object') st.autoGroups = {};
  const r = st.autoGroups;
  r.seen = r.seen || {}; // account -> { at, result }
  r.queue = r.queue || []; // [{ accountId, name, phone, from, at }]
  r.made = r.made || {}; // 'YYYY-MM-DD' -> count
  r.greeted = r.greeted || {}; // group id -> at
  r.madeLog = r.madeLog || []; // [{ accountId, name, from, at, groupId }], newest last, 30 days
  return r;
}
function remember(accountId, result) {
  root().seen[accountId] = { at: Date.now(), result };
  store.save();
}

// THE GROUP LIST WITH WHO IS IN EACH, read at most once an hour: ten-digit number -> [{ id, name, size }].
let groups = { at: 0, byPhone: new Map() };
async function groupsByPhone() {
  if (Date.now() - groups.at < LIST_MS) return groups.byPhone;
  const s = require('../integrations/whapi')._settings();
  if (!s.token) return new Map();
  const byPhone = new Map();
  for (let offset = 0; offset < 5000; offset += 500) {
    const r = await fetch(`${s.url}/groups?count=500&offset=${offset}`, { headers: { Authorization: 'Bearer ' + s.token }, signal: AbortSignal.timeout(30000) });
    if (!r.ok) throw new Error('group list HTTP ' + r.status);
    const page = (await r.json()).groups || [];
    for (const g of page) {
      const id = gid(g.id);
      const size = (g.participants || []).length;
      for (const p of g.participants || []) {
        const k = ten(p.id);
        if (k.length !== 10) continue;
        if (!byPhone.has(k)) byPhone.set(k, []);
        byPhone.get(k).push({ id, name: g.name || id, size, members: (g.participants || []).map((x) => ten(x.id)) });
      }
    }
    if (page.length < 500) break;
  }
  groups = { at: Date.now(), byPhone };
  return byPhone;
}

// The customer's own group among those their number is in, or a reason there is none to link.
// -> { group } | { none } | { unsure: why }
async function ownGroup(phone, accountId) {
  const gc = require('./groupCustomer');
  const k = ten(phone);
  if (gc.isStaffNumber(k)) return { unsure: 'their number is a staff number' };
  const all = ((await groupsByPhone()).get(k) || []).filter((g) => g.id !== SALES_INVOICE && g.id !== fieldSalesGroup() && !gc.isInternal(`wag-${g.id}@whapi`));
  // In many groups: a team phone, not one customer's.
  if (all.length >= 3) return { unsure: `their number is in ${all.length} groups` };
  const fit = all.filter((g) => {
    if (g.size > BIG_GROUP) return false;
    const other = gc.get(`wag-${g.id}@whapi`);
    return !other || Number(other.buyerId) === Number(accountId);
  });
  if (!fit.length) return all.length ? { unsure: 'their only group is big or another customer\'s' } : { none: true };
  if (fit.length > 1) return { unsure: `their number is in ${fit.length} groups` };
  return { group: fit[0] };
}

// The one-time greeting, in the founder's words (core/customerGroup). Never twice in a group, also after a restart.
async function greetOnce(groupId, name) {
  const r = root();
  if (r.greeted[groupId]) return false;
  r.greeted[groupId] = Date.now();
  store.save();
  const whapi = require('../integrations/whapi');
  const text = require('./customerGroup').greetingText();
  const id = await whapi.postToGroup(text, { group: groupId }).catch(() => null);
  if (id) require('./chatLog').groupMessage({ group: groupId, dir: 'out', text, id });
  store.log('auto-group', `${name}: greeting ${id ? 'posted' : 'NOT posted'} in ${groupId}`);
  return Boolean(id);
}

// The account for a phone or GST number written somewhere, or null.
async function accountOf({ phone, gst }) {
  if (ten(phone).length === 10 && !dummyPhone(phone)) {
    const who = await require('./customers').resolve(ten(phone)).catch(() => null);
    if (who && who.found && who.buyerId) return { accountId: Number(who.buyerId), name: who.name || '', phone: ten(phone), branchId: who.branchId || null };
  }
  if (gst) {
    const rows = require('./customerMatch').byKey({ gst });
    if (rows.length === 1 && rows[0].id) return { accountId: Number(rows[0].id), name: rows[0].name || '', phone: ten(rows[0].phone), branchId: rows[0].branchId || null };
  }
  return null;
}

// ONE CUSTOMER SEEN. -> what was decided: 'off' | 'recent' | 'dummy' | 'linked' | 'no agent' | 'linked now' | 'unsure' |
// 'queued' | 'made' | 'no account'. Never throws.
async function consider(c, from, { now = Date.now() } = {}) {
  if (!on()) return 'off';
  try {
    let who = c && c.accountId ? { accountId: Number(c.accountId), name: c.name || '', phone: ten(c.phone), branchId: c.branchId || null } : null;
    if (!who) who = await accountOf(c || {});
    if (!who) return 'no account';
    const id = who.accountId;
    const r = root();
    // 1. Already looked at this week, or waiting in the queue.
    const seen = r.seen[id];
    if (seen && now - seen.at < RECHECK) return 'recent';
    if (r.queue.some((q) => Number(q.accountId) === id)) return 'recent';
    // 2. A group already linked.
    const gc = require('./groupCustomer');
    if (gc.groupFor(id)) return remember(id, 'linked'), 'linked';
    // The account's own number, from the portal, when the message gave none.
    const portal = require('../integrations/dealerPortal');
    const acct = !who.phone || !who.name ? await portal.account(id).catch(() => null) : null;
    if (acct) {
      who.name = who.name || acct.name || '';
      who.phone = who.phone || ten(acct.phone || acct.mobile);
    }
    if (dummyPhone(who.phone)) return remember(id, 'dummy'), 'dummy';
    // 3. A dealer: a sales agent mapped on the portal. Online / retail buyers have none.
    const agent = await require('./customerAgent').agentFor(id, who.name).catch(() => null);
    if (!agent) {
      store.log('auto-group', `${who.name} (${id}, from ${from}): no sales agent on the portal — no group`);
      return remember(id, 'no agent'), 'no agent';
    }
    // A group made for the account before and never linked (a restart mid-way).
    const made = (store.load().customerGroups || {})[id];
    let own = made && made.groupId ? { group: { id: String(made.groupId), name: made.name || made.groupId } } : null;
    // 4. A group their number is in.
    if (!own) own = await ownGroup(who.phone, id);
    if (own.group) {
      gc.set(`wag-${own.group.id}@whapi`, { found: true, buyerId: id, branchId: who.branchId, name: who.name }, 'auto group (member)', who.phone);
      store.log('auto-group', `${who.name} (${id}, from ${from}): linked to their group "${own.group.name}" (${own.group.id})`);
      if (!(made && made.groupId)) await greetOnce(own.group.id, who.name);
      return remember(id, 'linked now'), 'linked now';
    }
    if (own.unsure) {
      store.log('auto-group', `${who.name} (${id}, from ${from}): not linked, no group made — ${own.unsure}`);
      return remember(id, 'unsure'), 'unsure';
    }
    // 5. No group: made now within the day's count and working hours, else queued for 9 am.
    r.queue.push({ accountId: id, name: who.name, phone: who.phone, branchId: who.branchId, from, at: now });
    store.save();
    store.log('auto-group', `${who.name} (${id}, from ${from}): no group — queued`);
    const done = await runQueue(module.exports._bot, { now });
    return done.includes(id) ? 'made' : 'queued';
  } catch (e) {
    store.log('auto-group', `${(c && (c.name || c.accountId || c.phone)) || '?'}: not looked at — ` + String((e && e.message) || e).slice(0, 120));
    return 'error';
  }
}

// THE QUEUE, oldest first, while today's count allows and it is 9 am – 9 pm IST. -> the accounts made.
let running = false;
// THE CUSTOMERS WHATSAPP'S LIMIT STOPPED (17 Dec; core/customerGroup "limited"): every account whose group failed
// with "too many requests" and has none yet joins the end of the queue, once — given up after 8 tries or not — so it
// is seen on the dashboard, can be dragged up, and is made 15 a day after the pause. -> how many joined.
const LIMIT_FROM = 'Not made yet — WhatsApp limit';
function adoptLimited() {
  // Auto groups off: nobody joins a queue. A new customer's and an asked-for group wait on their own (customerGroup.makeWaiting).
  if (!on()) return 0;
  const cg = require('./customerGroup');
  const st = store.load();
  const r = root();
  const inQueue = new Set(r.queue.map((q) => String(q.accountId)));
  const add = Object.entries(st.customerGroups || {})
    .filter(([id, g]) => g && !g.groupId && g.retry && cg.limited(g.failed) && !inQueue.has(String(id)))
    .filter(([id]) => !require('./groupCustomer').groupFor(Number(id) || id))
    .sort((a, b) => (a[1].failedAt || 0) - (b[1].failedAt || 0));
  for (const [id, g] of add) {
    const a = g.retry.answers || {};
    r.queue.push({ accountId: Number(id) || id, name: g.retry.firm, phone: a.phone || null, branchId: g.retry.branchId || null, from: LIMIT_FROM, at: g.failedAt || Date.now() });
  }
  if (add.length) {
    store.save();
    store.log('auto-group', `${add.length} customer(s) stopped by the WhatsApp limit put in the queue: ${add.map(([, g]) => g.retry.firm).slice(0, 5).join(', ')}${add.length > 5 ? ' …' : ''}`);
  }
  return add.length;
}

async function runQueue(bot, { now = Date.now() } = {}) {
  if (running || !on()) return [];
  try {
    adoptLimited();
  } catch (e) {
    store.log('auto-group', 'limit queue: ' + String((e && e.message) || e).slice(0, 100));
  }
  if (!workingHours(now) || require('./customerGroup').pausedUntil()) return [];
  running = true;
  const out = [];
  try {
    const r = root();
    const today = dayOf(now);
    for (const k of Object.keys(r.made)) if (k < dayOf(now - 7 * DAY)) delete r.made[k];
    while (r.queue.length && (r.made[today] || 0) < perDay()) {
      const q = r.queue[0];
      // ONLY WHAT COMES IN NOW (founder, 15 Dec evening, after 11 groups were made from old bills: "when any msg or
      // invoice come in … check that customer group is not made then make"): one queued from the earlier bills is dropped.
      if (/earlier bills/.test(String(q.from || '')) && process.env.AUTO_GROUPS_BACKFILL !== 'on') {
        r.queue.shift();
        store.log('auto-group', `${q.name} (${q.accountId}): from an old bill — dropped, not made`);
        store.save();
        continue;
      }
      // Linked meanwhile (a group made by hand, "iska group bana do"): nothing to make.
      if (require('./groupCustomer').groupFor(q.accountId)) {
        r.queue.shift();
        store.save();
        continue;
      }
      // One group at a time, a gap between (Whapi answered "too many requests" on the 11th in a row).
      if (out.length && module.exports._gapMs) await new Promise((ok) => setTimeout(ok, module.exports._gapMs));
      const res = await require('./customerGroup').create(bot, { accountId: q.accountId, firm: q.name, answers: { phone: q.phone }, branchId: q.branchId || null });
      // WhatsApp's limit again: it keeps its place at the top and nothing more is tried until the pause ends.
      if (res && !res.groupId && require('./customerGroup').limited(res.failed)) {
        store.log('auto-group', `${q.name} (${q.accountId}): WhatsApp limit — stays first, queue paused`);
        store.save();
        break;
      }
      r.queue.shift();
      if (res && res.groupId) {
        r.made[today] = (r.made[today] || 0) + 1;
        r.greeted[String(res.groupId)] = Date.now(); // create() posts the greeting itself
        r.seen[q.accountId] = { at: Date.now(), result: 'made' };
        out.push(Number(q.accountId));
        r.madeLog.push({ accountId: Number(q.accountId), name: q.name, phone: q.phone || null, from: q.from || null, queuedAt: q.at || null, at: Date.now(), groupId: String(res.groupId) });
        r.madeLog = r.madeLog.filter((x) => x && Date.now() - x.at < 30 * DAY);
        store.log('auto-group', `${q.name} (${q.accountId}): group made (${r.made[today]}/${perDay()} today)`);
      } else {
        // create() keeps a failed one and tries it again itself (customerGroup.retryFailed).
        r.seen[q.accountId] = { at: Date.now(), result: (res && (res.skipped || res.failed)) || 'not made' };
        store.log('auto-group', `${q.name} (${q.accountId}): group not made — ${(res && (res.skipped || res.failed)) || '?'}`);
      }
      store.save();
    }
    if (r.queue.length && (r.made[today] || 0) >= perDay()) store.log('auto-group', `${perDay()} groups made today — ${r.queue.length} wait for 9 am`);
  } finally {
    running = false;
  }
  return out;
}

// WHY A GROUP WAS NOT MADE, in plain words for the dashboard (founder, 17 Dec: "why it still not make").
function plainWhy(failed) {
  const w = String(failed || '');
  if (!w) return '';
  if (require('./customerGroup').limited(w)) return 'WhatsApp said too many new groups from the group number';
  if (/channel|authori[sz]ation|not connected|401|403/i.test(w)) return 'the group number is not connected on Whapi';
  if (/timeout|ETIMEDOUT|ECONN|socket/i.test(w)) return 'Whapi did not answer in time';
  if (/participant|member|invalid.*phone|not.*whatsapp/i.test(w)) return "WhatsApp refused the members' numbers";
  return 'WhatsApp did not make it';
}
const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const istClock = (t) => {
  const d = ist(t);
  const h = d.getUTCHours();
  return `${h % 12 || 12}:${String(d.getUTCMinutes()).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`;
};
const istWhen = (t, now = Date.now()) => (dayOf(t) === dayOf(now) ? 'today ' : `${ist(t).getUTCDate()} ${MON[ist(t).getUTCMonth()]}, `) + istClock(t);

// THE QUEUE ON THE DASHBOARD (founder, 17 Dec: "i want to see how much group are till in queue and who made it in
// dashboard customer group tab where i can priortize queue customer who made on next 15 batch by drag and drop to top").
// -> { on, perDay, madeToday, leftToday, working, queue: [{ …, nextBatch }], made: [newest first, 7 days] }
function queueView(now = Date.now()) {
  try {
    adoptLimited();
  } catch (_) {
    /* shown next time */
  }
  const r = root();
  const today = dayOf(now);
  const madeToday = r.made[today] || 0;
  const leftToday = Math.max(0, perDay() - madeToday);
  const working = workingHours(now);
  // The next batch: what is still allowed today while it is 9 am – 9 pm, else the next morning's full count.
  const batch = working && leftToday && !require('./customerGroup').pausedUntil(now) ? leftToday : perDay();
  const cgAll = store.load().customerGroups || {};
  const cg = require('./customerGroup');
  const paused = cg.pausedUntil(now);
  const queue = r.queue.map((q, i) => {
    const g = cgAll[q.accountId];
    const stuck = !!(g && !g.groupId && cg.limited(g.failed));
    const failedBefore = !!(g && !g.groupId && g.failed);
    // Why it waits: what stopped the last try, then what it waits for now.
    const last = failedBefore ? `Not made: ${plainWhy(g.failed)} — tried ${g.tries || 1} time${(g.tries || 1) === 1 ? '' : 's'}, last ${istWhen(g.failedAt || now, now)}.` : '';
    const wait = !on()
      ? 'Automatic groups are switched off.'
      : paused
        ? `Paused until ${istWhen(paused, now)}.`
        : i >= batch
          ? `Waiting its turn: number ${i + 1}, ${perDay()} groups a day.`
          : !working
            ? 'Next batch: groups are made from 9 am to 9 pm.'
            : 'Next: made within 5 minutes.';
    return { accountId: Number(q.accountId), name: q.name || '', phone: q.phone || null, from: q.from || null, at: q.at || null, pos: i + 1, nextBatch: i < batch, stuck, tries: failedBefore ? g.tries || 0 : 0, why: [last, wait].filter(Boolean).join(' ') };
  });
  // Groups made before the log existed (15–17 Dec): from what was looked at, named from the customer-group record.
  const logged = new Set((r.madeLog || []).map((x) => String(x.accountId)));
  const groupsRec = store.load().customerGroups || {};
  const older = Object.entries(r.seen)
    .filter(([id, x]) => x && x.result === 'made' && !logged.has(String(id)) && now - x.at < 7 * DAY)
    .map(([id, x]) => ({ accountId: Number(id), name: (groupsRec[id] && (groupsRec[id].firm || groupsRec[id].name)) || '', from: null, at: x.at, groupId: (groupsRec[id] && groupsRec[id].groupId) || null }));
  const made = [...(r.madeLog || []).filter((x) => x && now - x.at < 7 * DAY), ...older].map((x, i) => [x, i]).sort((p, q) => q[0].at - p[0].at || q[1] - p[1]).map((p) => p[0]);
  return { on: on(), perDay: perDay(), madeToday, leftToday, working, batchToday: working && leftToday > 0 && !paused, pausedUntil: paused || null, queue, made };
}

// "TRY NOW" on the dashboard: the pause lifted and the queue run at once (the top first; on a new "too many requests"
// it pauses again). -> { ok, started }
function tryNow(by = 'dashboard') {
  const bot = module.exports._bot;
  if (!bot) return { ok: false, error: 'the bot is not running here' };
  require('./customerGroup').clearPause();
  store.log('auto-group', `try now pressed by ${by}`);
  runQueue(bot).catch((e) => store.log('auto-group', 'try now: ' + String((e && e.message) || e).slice(0, 100)));
  return { ok: true, started: true };
}

// "MAKE GROUP" on one customer, from the dashboard (founder, 17 Dec): tried now, whatever the pause or the day's count
// (an admin asked, as "iska group bana do"). Made -> out of the queue, counted today. Not made -> stays, and why.
// -> { ok, made, name, groupId? , why? }
let makingOne = false;
async function makeOne(accountId, by = 'dashboard', now = Date.now()) {
  const bot = module.exports._bot;
  const r = root();
  const i = r.queue.findIndex((q) => Number(q.accountId) === Number(accountId));
  if (i < 0) return { ok: false, error: 'This customer is not in the queue any more.' };
  if (!bot) return { ok: false, error: 'Groups cannot be made from here right now.' };
  if (makingOne || running) return { ok: false, error: 'A group is being made just now. Try again in a minute.' };
  const q = r.queue[i];
  makingOne = true;
  try {
    if (require('./groupCustomer').groupFor(q.accountId)) {
      r.queue.splice(i, 1);
      store.save();
      return { ok: true, made: false, name: q.name, why: 'It already has a group, linked meanwhile. Taken out of the queue.' };
    }
    store.log('auto-group', `${q.name} (${q.accountId}): make group pressed by ${by}`);
    const res = await require('./customerGroup').create(bot, { accountId: q.accountId, firm: q.name, answers: { phone: q.phone }, branchId: q.branchId || null, now: true });
    const k = r.queue.findIndex((x) => Number(x.accountId) === Number(q.accountId));
    if (res && res.groupId) {
      if (k >= 0) r.queue.splice(k, 1);
      const today = dayOf(now);
      r.made[today] = (r.made[today] || 0) + 1;
      r.greeted[String(res.groupId)] = Date.now();
      r.seen[q.accountId] = { at: Date.now(), result: 'made' };
      r.madeLog.push({ accountId: Number(q.accountId), name: q.name, phone: q.phone || null, from: (q.from || '') + ' · made by hand', queuedAt: q.at || null, at: Date.now(), groupId: String(res.groupId) });
      store.save();
      store.log('auto-group', `${q.name} (${q.accountId}): group made by hand (${by})`);
      return { ok: true, made: true, name: q.name, groupId: String(res.groupId) };
    }
    if (res && res.skipped === 'already has a group') {
      if (k >= 0) r.queue.splice(k, 1);
      store.save();
      return { ok: true, made: false, name: q.name, why: 'It already has a group. Taken out of the queue.' };
    }
    return { ok: true, made: false, name: q.name, why: plainWhy((res && (res.failed || res.skipped)) || '') || 'WhatsApp did not make it' };
  } finally {
    makingOne = false;
  }
}

// A NEW ORDER for the queue, from the dashboard: the account ids in the order wanted. One queued meanwhile and not in
// the list keeps its place after them; an id no longer in the queue is ignored. -> { ok, queue } | { error }
function reorder(order, by = 'dashboard') {
  if (!Array.isArray(order)) return { error: 'order must be a list of account ids' };
  const r = root();
  const want = order.map(Number).filter((x) => Number.isInteger(x) && x > 0);
  const byId = new Map(r.queue.map((q) => [Number(q.accountId), q]));
  const seenIds = new Set();
  const next = [];
  for (const id of want) if (byId.has(id) && !seenIds.has(id)) (seenIds.add(id), next.push(byId.get(id)));
  for (const q of r.queue) if (!seenIds.has(Number(q.accountId))) next.push(q);
  const moved = next.some((q, i) => Number(q.accountId) !== Number((r.queue[i] || {}).accountId));
  r.queue = next;
  store.save();
  if (moved) store.log('auto-group', `queue reordered by ${by}: ${next.slice(0, 5).map((q) => q.name || q.accountId).join(', ')}${next.length > 5 ? ' …' : ''} first`);
  return { ok: true, queue: queueView().queue };
}

// A MESSAGE IN THE FIELD SALES GROUP: each phone or GST number in it.
async function fromText(text, from = 'field sales') {
  const t = String(text || '');
  const phones = [...new Set((t.match(/(?:\+?91[\s-]?)?[6-9]\d{4}[\s-]?\d{5}/g) || []).map(ten))];
  const gsts = [...new Set(t.toUpperCase().match(/\b\d{2}[A-Z]{5}\d{4}[A-Z][0-9A-Z]Z[0-9A-Z]\b/g) || [])];
  const out = [];
  for (const phone of phones) out.push(await consider({ phone }, from));
  for (const gst of gsts) out.push(await consider({ gst }, from));
  return out;
}
const isFieldSales = (group) => gid(group) === fieldSalesGroup();

// THE SALES INVOICE GROUP'S EARLIER BILLS, once: the phone and GST in each caption.
async function backfill() {
  const r = root();
  if (r.backfilledAt) return 0;
  r.backfilledAt = Date.now();
  store.save();
  const msgs = await require('./chatLog').historyMessages(`wag-${SALES_INVOICE}@whapi`).catch(() => []);
  const seen = new Set();
  let n = 0;
  for (const m of msgs || []) {
    const t = String(m.text || '');
    const phone = (/Phone:\s*\+?(\d{10,12})/.exec(t) || [])[1];
    const gst = (/GST:\s*([0-9A-Z]{15})/.exec(t) || [])[1];
    const key = ten(phone) || gst;
    if (!key || seen.has(key)) continue;
    seen.add(key);
    await consider({ phone, gst }, 'Sales Invoice (earlier bills)');
    n++;
  }
  store.log('auto-group', `Sales Invoice: ${n} earlier customers looked at`);
  return n;
}

// A GROUP FROM AN OLD BILL THAT FAILED is not tried again (15 Dec: Kwality Motors 304 got "too many requests" in the
// old-bill run, and customerGroup.retryFailed would have made it later). Once.
function dropOldBillRetries() {
  try {
    const st = store.load();
    const r = root();
    if (r.oldRetriesDropped || !r.backfilledAt || process.env.AUTO_GROUPS_BACKFILL === 'on') return;
    r.oldRetriesDropped = Date.now();
    const until = r.backfilledAt + 3 * 60 * 60 * 1000;
    for (const [id, g] of Object.entries(st.customerGroups || {})) {
      if (!g || g.groupId || !g.retry || !(r.seen[id] && r.seen[id].at >= r.backfilledAt && r.seen[id].at <= until)) continue;
      delete g.retry;
      store.log('auto-group', `${g.firm || id}: from an old bill, failed — not tried again`);
    }
    store.save();
  } catch (e) {
    store.log('auto-group', 'old retries: ' + String((e && e.message) || e).slice(0, 100));
  }
}

// AUTO GROUPS OFF: THE QUEUE IS EMPTIED (founder, 18 Dec: "bot only make customer group auto when it created and if any
// agent want to make group then he able to do like before and also clear all the queue of customer to make auto group").
// Only the list goes: no customer, group or new-customer request is touched. -> how many left it.
function clearQueue() {
  const r = root();
  const n = r.queue.length;
  if (on() || !n) return 0;
  store.log('auto-group', `auto groups are off — queue cleared (${n}): ${r.queue.map((q) => q.name).slice(0, 10).join(', ')}${n > 10 ? ' …' : ''}`);
  r.queue = [];
  store.save();
  return n;
}

let timer = null;
function start(bot) {
  module.exports._bot = bot;
  clearQueue();
  dropOldBillRetries();
  if (timer || !on()) return;
  timer = setInterval(() => runQueue(bot).catch((e) => store.log('auto-group', 'queue: ' + String((e && e.message) || e).slice(0, 100))), 5 * 60 * 1000);
  if (timer.unref) timer.unref();
  // The earlier bills only when told (AUTO_GROUPS_BACKFILL=on): the founder wants only new bills and messages.
  if (process.env.AUTO_GROUPS_BACKFILL !== 'on') return;
  const t = setTimeout(() => backfill().catch((e) => store.log('auto-group', 'earlier bills: ' + String((e && e.message) || e).slice(0, 100))), 2 * 60 * 1000);
  if (t.unref) t.unref();
}

module.exports = { clearQueue, on, workingHours, perDay, consider, fromText, isFieldSales, runQueue, queueView, reorder, adoptLimited, tryNow, makeOne, plainWhy, backfill, start, dummyPhone, _bot: null, _gapMs: 60 * 1000, _setGroups: (byPhone) => { groups = { at: Date.now(), byPhone }; }, _ist: { dayOf, hourOf } };
