'use strict';
// A WHATSAPP GROUP FOR EVERY NEW CUSTOMER (founder, 28 Oct: "when a new customer
// create through agent after all approval of customer creation bot send a
// invite list of group … customer + poc number + staff (prateek sir, agent who
// open the account + ronak) … group name as firm name X cartrends").
//
// Once the account is open (customerBot, after the approvals), the group number
// on Whapi (+91 92170 30421) makes "<Firm> X Cartrends" with them in it, gets
// its invite link, and every one of them is sent the link — from the sales
// number, else (outside WhatsApp's 24-hour window there) from the group number.
// The group IS that customer from the first message (core/groupCustomer), and
// being new it is answered (integrations/whapi "new").
//
//   NEW_CUSTOMER_GROUP_STAFF   the staff in every such group, comma-separated
//                              (default N.K. Jain 919810238966, Arun Sir
//                              919773900582 — founder, 29 Oct); the customer's
//                              own agent is added to them (the portal's agent
//                              mapping, else the agent who opened the account).
//                              Prateek Sir is never in a group (config.neverInGroups)
//   NEW_CUSTOMER_GROUP         "false" turns it off
const store = require('../store');

const ten = (v) => String(v || '').replace(/\D/g, '').slice(-10);
const full = (v) => (ten(v).length === 10 ? '91' + ten(v) : '');

// Set on the dashboard (core/groupMembers, 19 Nov); until then NEW_CUSTOMER_GROUP_STAFF as before.
function staff() {
  return require('./groupMembers').defaultPhones();
}
// WHATSAPP'S LIMIT ON NEW GROUPS (17 Dec: from 16 Dec 9 am Whapi answered every new group "429 too many requests";
// the retries every 15–30 min kept it shut and 25 customers waited, D.C International given up after 9 tries).
// One such answer pauses every AUTOMATIC group (retries, the auto-group queue) for WA_GROUP_PAUSE_HOURS (24); then one
// is tried, and the rest follow, 15 a day. Founder, 18 Dec: "bot now make group like before when new customer create and
// when agent say to make group" — live, three approvals at 8:44 am each tried in the pause and pushed it a day on. A new
// customer's group and one an agent asked for now WAIT during the pause, untried, and retryFailed() makes them after it
// and tells whoever asked. Only the dashboard's own "Make group" and an admin's "abhi try karo" (now: true) try in the pause.
const limited = (why) => /\b429\b|too many requests|rate.?limit/i.test(String(why || ''));
const pauseMs = () => Math.max(1, Number(process.env.WA_GROUP_PAUSE_HOURS) || 24) * 60 * 60 * 1000;
function pausedUntil(now = Date.now()) {
  const t = Number(store.load().customerGroupsPausedUntil) || 0;
  return t > now ? t : 0;
}
function clearPause() {
  const st = store.load();
  if (!st.customerGroupsPausedUntil) return false;
  delete st.customerGroupsPausedUntil;
  store.save();
  store.log('group', 'new-group pause lifted by hand');
  return true;
}
const nameFor = (firm) => `${String(firm || 'Customer').replace(/\s+/g, ' ').trim().slice(0, 80)} X Cartrends`;

// Who goes in: the customer's number, their contact (POC) number, the staff,
// the staff kept for the customer's state (a.state; founder, 4 Dec), the
// customer's agent (agentPhone; else the agent who opened it) — once each,
// never the group number itself.
function membersFor(answers) {
  const a = answers || {};
  const own = full((require('../integrations/whapi')._settings().self) || '919217030421');
  const gm = require('./groupMembers');
  const withAgent = gm.defaults().addAgent;
  const list = [a.phone, a.contactPhone, ...(Array.isArray(a.pocNumbers) ? a.pocNumbers : []), ...staff(), ...gm.statePhones(a.state), withAgent ? a.agentPhone || a.createdByPhone : null].map(full).filter(Boolean);
  return [...new Set(list)].filter((p) => p !== own && require('../config').notBarredFromGroups(p));
}

// THE FIRST MESSAGE IN THE GROUP (founder, 29 Oct: "when bot created group bot
// also send greeting msg"). The words are the founder's own (30 Oct).
// THE CUSTOMER'S STATE, for the people kept by state: the account form's, else its GSTIN's, else the Dealer Portal's
// account. -> a state name or null. Never throws.
async function stateFor(accountId, answers) {
  const a = answers || {};
  const gm = require('./groupMembers');
  const n = gm.stateName(a.state) || gm.stateName(require('./dataEntryRequests').stateFromGst(a.gstNo || a.gst));
  if (n) return n;
  if (!accountId) return null;
  const acc = await require('../integrations/dealerPortal').account(Number(accountId)).catch(() => null);
  return (acc && (gm.stateName(acc.state_name) || gm.stateName(require('./dataEntryRequests').stateFromGst(acc.gst_no)))) || null;
}

function greetingText() {
  return 'Jai Jinendra! Thank you for becoming a Valuable Part of the Cartrends family. This is our Catalogue https://catalogue.cartrends.co.in';
}

function inviteText(firm, link, t) {
  return t(
    `Namaste 🙏\nA WhatsApp group for *${firm}* with Cartrends is ready — for orders, rates and updates:\n*${nameFor(firm)}*\n\nJoin here: ${link}`,
    `Namaste 🙏\n*${firm}* ke liye Cartrends ka WhatsApp group ban gaya hai — order, rate aur update ke liye:\n*${nameFor(firm)}*\n\nJoin karein: ${link}`,
  );
}

// -> { groupId, link, sentTo, failed } | { skipped }. Never throws: the account
// is open whatever happens to its group.
// askedBy: the chat told when a group that had to wait is made. Not made because of the limit -> { failed, waiting, until }.
async function create(bot, { accountId, firm, answers, branchId, askedBy, now = false } = {}) {
  const whapi = require('../integrations/whapi');
  if (String(process.env.NEW_CUSTOMER_GROUP || 'true') === 'false') return { skipped: 'switched off' };
  if (!whapi._settings().token) return { skipped: 'Whapi is not set up' };
  if (!accountId || !firm) return { skipped: 'no account' };
  const st = store.load();
  st.customerGroups = st.customerGroups || {};
  // NO SECOND GROUP for the same account (a retry, a restart).
  const had = st.customerGroups[accountId];
  if (had && had.groupId) return { skipped: 'already has a group', ...had };
  // THE CUSTOMER'S AGENT, as the portal maps the account (founder, 29 Oct).
  const state = await stateFor(accountId, answers);
  const asked = [...new Set([...((had && had.retry && had.retry.askedBy) || []), askedBy].filter(Boolean))];
  const a = answers || {};
  const retry = { firm, branchId: branchId || null, askedBy: asked, answers: { state: state || null, phone: a.phone || null, contactPhone: a.contactPhone || null, pocNumbers: Array.isArray(a.pocNumbers) ? a.pocNumbers : [], createdByPhone: a.createdByPhone || null } };
  if (!now && pausedUntil()) {
    const failed = 'too many requests — waiting for the pause to end, not tried';
    st.customerGroups[accountId] = { ...(had || {}), failed, failedAt: (had && had.retry && had.failedAt) || Date.now(), tries: (had && had.tries) || 0, retry };
    store.save();
    store.log('group', `${firm}: customer group waits for WhatsApp's limit to end — made by itself after`);
    return { failed, waiting: true, until: pausedUntil() };
  }
  const agent = await require('./customerAgent').agentFor(accountId, firm).catch(() => null);
  const members = membersFor({ ...(answers || {}), state, agentPhone: agent && agent.phone });
  let groupId;
  let link;
  try {
    groupId = await whapi.createGroup(nameFor(firm), members);
    link = await whapi.inviteLink(groupId).catch((e) => (store.log('group', `${firm}: group ${groupId} made, no invite link: ` + String(e.message || e).slice(0, 120)), null));
  } catch (e) {
    // TRIED AGAIN BY ITSELF (founder, 20 Nov; live, RAJ MOTORS(ROYAL AUTOMOBILES): Whapi answered "need channel
    // authorization for create group" once, and nothing tried again). Kept with what it needs; retryFailed() makes it.
    const why = String((e && e.message) || e).slice(0, 160);
    const tries = ((had && had.tries) || 0) + 1;
    st.customerGroups[accountId] = {
      ...(had || {}),
      failed: why,
      failedAt: Date.now(),
      tries,
      retry,
    };
    if (limited(why)) {
      st.customerGroupsPausedUntil = Date.now() + pauseMs();
      store.log('group', `WhatsApp limit on new groups — automatic groups paused until ${new Date(st.customerGroupsPausedUntil + 19800000).toISOString().slice(0, 16).replace('T', ' ')} IST`);
    }
    store.save();
    store.log('group', `${firm}: customer group NOT made (try ${tries}) — ${why}${tries < MAX_TRIES ? ' — tried again by itself' : ' — given up; ask the bot "<number> iska group bana do"'}`);
    return limited(why) ? { failed: why, waiting: true, until: pausedUntil() } : { failed: why };
  }
  st.customerGroups[accountId] = { groupId, link, name: nameFor(firm), members, at: new Date().toISOString() };
  delete st.customerGroupsPausedUntil;
  st.customerGroupsOkAt = Date.now(); // Whapi makes groups again: the ones given up before this get another round (retryFailed)
  store.save();
  // The group is this customer from the first message.
  require('./groupCustomer').set(`wag-${groupId}@whapi`, { found: true, buyerId: accountId, branchId: branchId || null, name: firm }, 'account opened', (answers || {}).phone);
  store.log('group', `${firm}: group "${nameFor(firm)}" made (${groupId}) with ${members.length} member(s)${state ? ' — state ' + state : ''}`);
  // The greeting, first thing in the group. Best effort: the group stands without it.
  const greeted = await whapi.postToGroup(greetingText(), { group: groupId }).catch(() => null);
  if (greeted) require('./chatLog').groupMessage({ group: groupId, dir: 'out', text: greetingText(), id: greeted });
  if (!greeted) store.log('group', `${firm}: greeting not posted in ${groupId}`);

  const sentTo = [];
  const failed = [];
  if (link) {
    const lang = require('./lang');
    for (const p of members) {
      const text = inviteText(firm, link, lang.for(p + '@cloud'));
      try {
        if (bot && bot.transport) {
          await require('./escalation').ensureWindow(bot.transport, p, 'Cartrends WhatsApp group invite', firm).catch(() => {});
          await bot.transport.sendText(p, text);
        } else throw new Error('no sales line');
        sentTo.push(p);
      } catch (e) {
        // Outside the sales number's window: from the group number instead.
        try {
          await whapi.sendDirect(p, text);
          require('./chatLog').outgoing('group', p, text, 'text');
          sentTo.push(p);
        } catch (e2) {
          failed.push(p);
          store.log('group', `${firm}: invite not sent to ${p} — ${String((e2 && e2.message) || e2).slice(0, 100)}`);
        }
      }
    }
  }
  st.customerGroups[accountId] = { ...st.customerGroups[accountId], sentTo, failed };
  store.save();
  // WHOEVER ASKED WHILE IT HAD TO WAIT is told now (the one asking in this very call hears it from the caller).
  for (const chat of asked.filter((c) => c !== askedBy)) {
    try {
      const text = require('./lang').for(chat)(`👥 WhatsApp group *${nameFor(firm)}* is made now.\n${link || ''}`.trim(), `👥 WhatsApp group *${nameFor(firm)}* ab ban gaya.\n${link || ''}`.trim());
      const id = await bot.transport.sendToChat(chat, text);
      if (bot.recordOutgoing) bot.recordOutgoing(chat, id, text);
    } catch (e) {
      store.log('group', `${firm}: ${chat} not told the group is made — ${String((e && e.message) || e).slice(0, 100)}`);
    }
  }
  return { groupId, link, name: nameFor(firm), members, sentTo, failed };
}

// THE GROUPS THAT COULD NOT BE MADE, TRIED AGAIN: 15 minutes after the first failure, then 30, 45 … — up to
// MAX_TRIES in all. A group made meanwhile another way ("iska group bana do") is left alone.
const MAX_TRIES = 8;
let retrying = false;
async function retryFailed(bot, now = Date.now()) {
  if (retrying || pausedUntil(now)) return 0;
  retrying = true;
  let made = 0;
  try {
    const st = store.load();
    const all = st.customerGroups || {};
    // GIVEN UP DURING AN OUTAGE, TRIED AGAIN ONCE WHAPI WORKS (founder, 7 Dec: "customer which created after whapi stop
    // … make there group"; live, Ashoka Automotives Ct: 8 tries on 5-6 Dec all "Channel not found", then never again,
    // while groups were made fine from 7 Dec). A group made after the last failure means Whapi is back: one more round.
    const okAt = Math.max(Number(st.customerGroupsOkAt) || 0, ...Object.values(all).map((x) => (x && x.groupId && Date.parse(x.at)) || 0));
    for (const [accountId, g] of Object.entries(all)) {
      if (!g || g.groupId || !g.retry) continue;
      // Stopped by WhatsApp's limit: makeWaiting() below, one at a time — not here, all at once.
      if (limited(g.failed)) continue;
      if (pausedUntil()) break;
      const backAfterOutage = (g.tries || 0) >= MAX_TRIES && okAt > (g.failedAt || 0);
      if ((g.tries || 0) >= MAX_TRIES && !backAfterOutage) continue;
      if (!backAfterOutage && now - (g.failedAt || 0) < 15 * 60 * 1000 * (g.tries || 1)) continue;
      const r = await create(bot, { accountId: Number(accountId) || accountId, firm: g.retry.firm, answers: g.retry.answers, branchId: g.retry.branchId });
      if (r && r.groupId) {
        made++;
        store.log('group', `${g.retry.firm}: customer group made on try ${(g.tries || 0) + 1}`);
      }
    }
    made += await makeWaiting(bot, now);
  } finally {
    retrying = false;
  }
  return made;
}
// THE GROUPS THAT WAITED FOR WHATSAPP'S LIMIT (founder, 18 Dec): after the pause, the one waiting longest, one a pass (a
// pass is 5 minutes), 9 am – 9 pm, at most 15 groups a day. Refused again, create() sets the pause again and all wait.
// With AUTO_GROUPS on, the auto-group queue makes them instead (core/autoGroup.adoptLimited).
function waitingList() {
  return Object.entries(store.load().customerGroups || {})
    .filter(([, g]) => g && !g.groupId && g.retry && limited(g.failed))
    .filter(([id]) => !require('./groupCustomer').groupFor(Number(id) || id)) // made by hand meanwhile
    .sort((x, y) => (x[1].failedAt || 0) - (y[1].failedAt || 0));
}
async function makeWaiting(bot, now = Date.now()) {
  const ag = require('./autoGroup');
  if (ag.on() || pausedUntil(now) || !ag.workingHours(now)) return 0;
  const all = Object.entries(store.load().customerGroups || {});
  const today = ag._ist.dayOf(now);
  if (all.filter(([, g]) => g && g.groupId && g.at && ag._ist.dayOf(Date.parse(g.at)) === today).length >= ag.perDay()) return 0;
  const waiting = waitingList();
  if (!waiting.length) return 0;
  const [id, g] = waiting[0];
  const r = await create(bot, { accountId: Number(id) || id, firm: g.retry.firm, answers: g.retry.answers, branchId: g.retry.branchId });
  if (!r || !r.groupId) return 0;
  store.log('group', `${g.retry.firm}: group made after WhatsApp's limit — ${waiting.length - 1} more wait`);
  return 1;
}
let timer = null;
function start(bot) {
  if (timer) return;
  timer = setInterval(() => retryFailed(bot).catch((e) => store.log('group', 'group retry: ' + String((e && e.message) || e).slice(0, 100))), 5 * 60 * 1000);
  if (timer.unref) timer.unref();
}

module.exports = { waitingList, create, retryFailed, start, MAX_TRIES, limited, pausedUntil, clearPause, membersFor, stateFor, nameFor, greetingText, _staff: staff };
