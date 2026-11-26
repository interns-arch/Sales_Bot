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

// One of our sales team, by first name.
async function teamMember(want) {
  if (!want) return null;
  const staff = require('./staffDirectory');
  const ourOwn = require('./agentMap').ourOwn;
  for (const p of config.salesTeamNumbers || []) {
    const who = await staff.whoIs(p).catch(() => staff.whoIsSync(p));
    if (who && who.name && firstWord(who.name) === want && !ourOwn(p)) return { name: who.name, phone: store.normPhone(p) };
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
    if (login) value = await teamMember(firstWord(staff._nameFromUsername ? staff._nameFromUsername(login) || login : login));
    const group = String((map && map.GroupName) || (acct && acct.group_name) || '');
    const g = value ? null : group.match(/Agent\s*([A-Za-z .]+?)\s*-\s*\+?(\d[\d ]{9,})/i);
    if (g) value = { name: g[1].trim(), phone: '91' + g[2].replace(/\D/g, '').slice(-10) };
    // The portal gives the bot's own number (core/agentMap): the same person on our own sales team, by name.
    if (value && require('./agentMap').ourOwn(value.phone)) {
      const named = value.name;
      value = await teamMember(firstWord(named));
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
