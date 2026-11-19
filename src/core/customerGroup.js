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
const nameFor = (firm) => `${String(firm || 'Customer').replace(/\s+/g, ' ').trim().slice(0, 80)} X Cartrends`;

// Who goes in: the customer's number, their contact (POC) number, the staff,
// the customer's agent (agentPhone; else the agent who opened it) — once
// each, never the group number itself.
function membersFor(answers) {
  const a = answers || {};
  const own = full((require('../integrations/whapi')._settings().self) || '919217030421');
  const withAgent = require('./groupMembers').defaults().addAgent;
  const list = [a.phone, a.contactPhone, ...(Array.isArray(a.pocNumbers) ? a.pocNumbers : []), ...staff(), withAgent ? a.agentPhone || a.createdByPhone : null].map(full).filter(Boolean);
  return [...new Set(list)].filter((p) => p !== own && require('../config').notBarredFromGroups(p));
}

// THE FIRST MESSAGE IN THE GROUP (founder, 29 Oct: "when bot created group bot
// also send greeting msg"). The words are the founder's own (30 Oct).
function greetingText() {
  return 'Jai Jinendra! Thank you for becoming a Valuable Part of the Cartrends family. This is our Cateloge https://catalogue.cartrends.co.in';
}

function inviteText(firm, link, t) {
  return t(
    `Namaste 🙏\nA WhatsApp group for *${firm}* with Cartrends is ready — for orders, rates and updates:\n*${nameFor(firm)}*\n\nJoin here: ${link}`,
    `Namaste 🙏\n*${firm}* ke liye Cartrends ka WhatsApp group ban gaya hai — order, rate aur update ke liye:\n*${nameFor(firm)}*\n\nJoin karein: ${link}`,
  );
}

// -> { groupId, link, sentTo, failed } | { skipped }. Never throws: the account
// is open whatever happens to its group.
async function create(bot, { accountId, firm, answers, branchId } = {}) {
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
  const agent = await require('./customerAgent').agentFor(accountId, firm).catch(() => null);
  const members = membersFor({ ...(answers || {}), agentPhone: agent && agent.phone });
  let groupId;
  let link;
  try {
    groupId = await whapi.createGroup(nameFor(firm), members);
    link = await whapi.inviteLink(groupId).catch((e) => (store.log('group', `${firm}: group ${groupId} made, no invite link: ` + String(e.message || e).slice(0, 120)), null));
  } catch (e) {
    store.log('group', `${firm}: customer group NOT made — ${String((e && e.message) || e).slice(0, 160)}`);
    return { failed: String((e && e.message) || e).slice(0, 160) };
  }
  st.customerGroups[accountId] = { groupId, link, name: nameFor(firm), members, at: new Date().toISOString() };
  store.save();
  // The group is this customer from the first message.
  require('./groupCustomer').set(`wag-${groupId}@whapi`, { found: true, buyerId: accountId, branchId: branchId || null, name: firm }, 'account opened', (answers || {}).phone);
  store.log('group', `${firm}: group "${nameFor(firm)}" made (${groupId}) with ${members.length} member(s)`);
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
  return { groupId, link, name: nameFor(firm), members, sentTo, failed };
}

module.exports = { create, membersFor, nameFor, greetingText, _staff: staff };
