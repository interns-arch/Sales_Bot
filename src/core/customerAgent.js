'use strict';
// THE SALES AGENT WHO LOOKS AFTER A CUSTOMER — for telling him what he should
// follow up (founder, 15 Oct: "agent should get a msg about the customer
// pending payment so they can follow up regarding the payment").
//
// The portal keeps it two ways: the account's group, "Agent Roshan Mishra-
// 9953943927" (name and number), or only the agent's login on the agent
// mapping, "ronak_sales". A login is matched by name against our own sales
// team, so a number is only ever one of ours.
const config = require('../config');
const store = require('../store');

const cache = new Map(); // accountId -> { at, value }
const HOUR_MS = 60 * 60 * 1000;

const firstWord = (s) => String(s || '').trim().split(/[\s_]+/)[0].toLowerCase();

// One of our sales team, by name. TWO WITH THE SAME FIRST NAME (founder, 19 Dec: "anil sales agent open customer but
// bot add diffrent anil on group why?" — live, M s motors 9066: the portal's agent was anil_sahani_sales, Anil Kumar
// Sahani …8625, and the first "Anil" on the team, …6361, was put in the group and told): the one whose name holds
// every other word of it; none or two, nobody — never the first one found.
const nameWords = (s) => String(s || '').toLowerCase().split(/[^a-z]+/).filter((w) => w.length > 1 && !/^(sales|sale|mobile|sir|ji|mr)$/.test(w));
async function teamMember(fullName) {
  const want = firstWord(fullName);
  if (!want) return null;
  const staff = require('./staffDirectory');
  const ourOwn = require('./agentMap').ourOwn;
  const found = [];
  for (const p of config.salesTeamNumbers || []) {
    const who = await staff.whoIs(p).catch(() => staff.whoIsSync(p));
    if (who && who.name && firstWord(who.name) === want && !ourOwn(p) && !found.some((f) => f.phone === store.normPhone(p))) found.push({ name: who.name, phone: store.normPhone(p) });
  }
  if (found.length <= 1) return found[0] || null;
  const rest = nameWords(fullName).slice(1);
  const fit = rest.length ? found.filter((f) => rest.every((w) => nameWords(f.name).includes(w))) : [];
  return fit.length === 1 ? fit[0] : null;
}

// The team number whose OWN portal login is exactly this one (DEALER_PORTAL_STAFF_LOGINS and the dashboard's agents).
function memberByLogin(login) {
  const want = String(login || '').trim().toLowerCase();
  if (!want) return null;
  const ourOwn = require('./agentMap').ourOwn;
  for (const [p, l] of Object.entries((config.dealerPortal && config.dealerPortal.staffLogins) || {})) {
    if (l && String(l.username || '').trim().toLowerCase() === want && !ourOwn('91' + String(p).slice(-10))) return '91' + String(p).slice(-10);
  }
  return null;
}

async function agentFor(accountId, customerName) {
  const id = Number(accountId);
  if (!id) return null;
  const hit = cache.get(id);
  if (hit && Date.now() - hit.at < HOUR_MS) return hit.value;
  const portal = require('../integrations/dealerPortal');
  const staff = require('./staffDirectory');
  let value = null;
  try {
    const map = await portal.agentMappingOf(id, customerName).catch(() => null);
    const mapLogin = map && (map.AgentDisplayName || map.Agent);
    const acct = mapLogin && map.GroupName ? null : await portal.account(id).catch(() => null);
    // THE AGENT COLUMN FIRST (founder, 6 Nov: "in dealer portal ashish motor has agent bhupendra but in chat it
    // show hajra and bot send so to agent ashok why?" — chose "Use the Agent column"). The portal's Agent is the
    // login on the account (achead2name, "bhupendra_sales"); its group, "Agent Hajra- 9217030422", is an older
    // label and its number was Ashok's. The login is matched by name on our own sales team; the group only when
    // there is no login, or the login is nobody on our team.
        const login = mapLogin || (acct && acct.achead2name) || '';
    if (login) {
      // The login itself first: the agent who has it, exactly.
      const p = memberByLogin(login);
      if (p) {
        const who = await staff.whoIs(p).catch(() => staff.whoIsSync(p));
        value = { name: (who && who.name) || (staff._nameFromUsername && staff._nameFromUsername(login)) || login, phone: p };
      } else value = await teamMember(staff._nameFromUsername ? staff._nameFromUsername(login) || login : login);
    }
    const group = String((map && map.GroupName) || (acct && acct.group_name) || '');
    const g = value ? null : group.match(/Agent\s*([A-Za-z .]+?)\s*-\s*\+?(\d[\d ]{9,})/i);
    if (g) value = { name: g[1].trim(), phone: '91' + g[2].replace(/\D/g, '').slice(-10) };
    // The portal gives the bot's own number (core/agentMap): the same person on our own sales team, by name.
    if (value && require('./agentMap').ourOwn(value.phone)) {
      const named = value.name;
      value = await teamMember(named);
      store.log('agent', `account ${id}: the portal gives ${named} our own bot's number — ${value ? 'using their number on our sales team' : 'not on our sales team, so nobody by that name'}`);
    }
  } catch (e) {
    store.log('agent', `agent of account ${id} not found: ` + String((e && e.message) || e).slice(0, 80));
  }
  // None on the portal: the agent set on the dashboard (core/agentAssign).
  if (!value) value = require('./agentAssign').chosen(id);
  cache.set(id, { at: Date.now(), value });
  return value;
}

// WHEN NO AGENT IS MAPPED: Ronak (founder, 15 Oct: "if no agent is selected
// send the details of the customer also to the agents ronak").
// BY HIS LOGIN, NOT A FIXED NUMBER (founder, 19 Nov: Ronak's and Seema's numbers swapped on the portal — …30415
// is Seema's now): ronak_sales' number as the sales agents list has it; FALLBACK_AGENT_PHONE still wins when set.
function fallback() {
  // Set on the dashboard: Approval categories › Customer enquiry › no agent mapped (founder, 26 Nov).
  try {
    const h = require('./approvalRoutes').enquiryHandler('no_agent');
    if (h) return h;
  } catch (_) {
    /* the .env person below */
  }
  let byLogin = null;
  try {
    const login = String(process.env.FALLBACK_AGENT_LOGIN || 'ronak_sales').toLowerCase();
    const a = require('./salesAgents').list().find((x) => String(x.username || '').toLowerCase() === login && x.salesTeam);
    if (a) byLogin = a.phone;
  } catch (_) {
    /* the list is read at boot; the old number below */
  }
  const phone = store.normPhone(process.env.FALLBACK_AGENT_PHONE || byLogin || '919217030415');
  let name = 'Ronak';
  try {
    name = require('./staffDirectory').whoIsSync(phone).name || name;
  } catch (_) {
    /* the name is only a label */
  }
  return { name, phone: phone.length === 10 ? '91' + phone : phone };
}

module.exports = { agentFor, fallback, _forget: (id) => cache.delete(Number(id)) };
