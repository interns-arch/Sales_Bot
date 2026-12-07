'use strict';
// EVERY ACCOUNT AN AGENT OPENS IS THAT AGENT'S ON THE PORTAL (10 Oct, live:
// Bhaskar Automobiles, opened by Ronak, showed "Agent: —"; founder: "every
// new account is mapped to its agent automatically. I also fix the 10
// existing accounts").
//
// The portal keeps the agent as the account's GROUP ("Agent Ronak-
// 9217030415") — what the agent mapping, the agent-wise reports and the
// pendency read. An account the bot creates gets no group, and setting one is
// refused to the bot's admin login today ("Only Super Admin can manage
// mapping approvals") until the portal team allows it. So every account that
// needs its group is KEPT here and tried again — at boot and every six hours
// — and the day the portal allows it, all of them are set with nobody having
// to remember. The accounts opened before this are found in the approval log
// (who opened each) and kept the same way.
const config = require('../config');
const store = require('../store');
const chatState = require('./chatState');

const pending = chatState.slot('agentGroups.pending', { maxAgeMs: 120 * 24 * 60 * 60 * 1000 }); // accountId -> { name, agent, phone, at, tries }
const EVERY_MS = 6 * 60 * 60 * 1000;
const last10 = (p) => String(p || '').replace(/\D/g, '').slice(-10);
let timer = null;
let lastRefusal = null;
// A REFUSAL THAT WILL NOT CHANGE IS NOT TRIED AGAIN (founder, 7 Dec: 103 accounts refused "Parent dealer in GroupName
// was not found" or "Customer account name is duplicated" were written again at every start and every six hours, up to 748 times each). Such an account stays
// listed (waiting(), gaveUp) for someone to fix on the portal; an agent opening it again still tries it once.
const permanent = (msg) => /HTTP 400\b/.test(String(msg || '')); // the portal refused the data itself (not found, duplicated name ...)
const gaveUp = (e) => !!(e && (e.gaveUp || permanent(e.lastError)));

function keep(accountId, name, agent, phone) {
  if (!accountId || !agent || !last10(phone)) return;
  const prev = pending.get(String(accountId)) || {};
  pending.set(String(accountId), { ...prev, name, agent: String(agent).trim(), phone: last10(phone), at: prev.at || Date.now(), tries: prev.tries || 0 });
}

// One account: set its group, unless it already has one. -> 'set' | 'had' | 'refused' | 'failed'
// Our sales agent by portal login ("ronak_sales") or by name: { name, phone, login } | null.
function ourAgent({ login, name, phone } = {}) {
  const fw = (s) => String(s || '').trim().split(/[\s_]+/)[0].toLowerCase();
  const team = require('./salesAgents').list().filter((a) => a.salesTeam);
  const a =
    (login && team.find((x) => String(x.username || '').toLowerCase() === String(login).toLowerCase())) ||
    (phone && team.find((x) => last10(x.phone) === last10(phone))) ||
    (name && team.find((x) => fw(x.name) === fw(name)));
  return a ? { name: a.name || a.username, phone: last10(a.phone), login: a.username || null } : null;
}

async function tryOne(accountId, e) {
  const portal = require('../integrations/dealerPortal');
  const map = await portal.agentMappingOf(accountId, e.name).catch(() => null);
  if (map && String(map.GroupName || '').trim()) {
    pending.delete(String(accountId));
    return 'had';
  }
  // THE LABEL FOLLOWS THE PORTAL'S AGENT AS IT IS NOW (founder, 30 Nov): an account kept here for weeks may have
  // another agent since (Prateek Sir's change, the portal) — the Agent column is left as it is and the label names
  // that agent. No Agent yet: the one kept here, by their login. An Agent not on our sales team: left alone.
  const nowLogin = map && String(map.Agent || '').trim();
  let who = null;
  if (nowLogin) {
    who = ourAgent({ login: nowLogin });
    if (!who) {
      pending.delete(String(accountId));
      store.log('agents', `account ${accountId} ${e.name}: its Agent on the portal is ${nowLogin}, not one of our sales team — group label left alone`);
      return 'had';
    }
    if (who.login !== (ourAgent({ name: e.agent, phone: e.phone }) || {}).login) store.log('agents', `account ${accountId} ${e.name}: kept for ${e.agent}, but the portal's Agent is now ${who.name} — labelled ${who.name}`);
  } else {
    who = ourAgent({ name: e.agent, phone: e.phone }) || { name: e.agent, phone: e.phone, login: null };
    if (!who.login) {
      pending.set(String(accountId), { ...e, tries: (e.tries || 0) + 1, lastError: `${e.agent} has no portal login on the sales agents list` });
      return 'failed';
    }
  }
  try {
    await portal.setAgentGroup(accountId, who.name, who.phone, { login: nowLogin || who.login });
    // Read back: the label is there, and the Agent is the one meant.
    const after = await portal.agentMappingOf(accountId, e.name).catch(() => null);
    if (after && !String(after.GroupName || '').trim()) {
      pending.set(String(accountId), { ...e, tries: (e.tries || 0) + 1, lastError: 'the portal took it but shows no group' });
      return 'failed';
    }
    e = { ...e, agent: who.name, phone: who.phone };
    pending.delete(String(accountId));
    try {
      require('./agentMap').note(accountId, e.agent, e.phone);
    } catch (_) {
      /* the map catches up at its next read */
    }
    store.log('agents', `account ${accountId} ${e.name}: mapped to ${e.agent}`);
    return 'set';
  } catch (err) {
    const msg = String((err && err.message) || err).slice(0, 160);
    pending.set(String(accountId), { ...e, tries: (e.tries || 0) + 1, lastError: msg, gaveUp: permanent(msg) || undefined });
    if (permanent(msg)) return 'given_up';
    if (err && err.status === 403) {
      lastRefusal = String(err.message || '').slice(0, 200);
      return 'refused';
    }
    return 'failed';
  }
}

// The account the agent just opened: mapped now, or kept until the portal allows it.
async function assign(accountId, name, agent, phone) {
  keep(accountId, name, agent, phone);
  const e = pending.get(String(accountId));
  if (!e) return null;
  const r = await tryOne(accountId, e).catch(() => 'failed');
  if (r === 'refused') store.log('agents', `account ${accountId} ${name}: agent group kept for later — the portal refuses the bot (${lastRefusal})`);
  return r;
}

// The accounts the bot opened before this, from the approval log.
function seedFromLog() {
  let n = 0;
  for (const e of require('./approvalLog').between('2020-01-01', '2100-01-01')) {
    if (e.kind !== 'account' || e.event !== 'approved' || !e.openedBy || !e.agentPhone) continue;
    const name = e.customer || e.name;
    if (!name) continue;
    if ([...pending.entries()].some(([, v]) => v.name === name)) continue;
    // The account id is found when it is tried (by name and phone).
    pending.set('name:' + name, { name, agent: e.openedBy, phone: last10(e.agentPhone), customerPhone: last10(e.phone), at: Date.now(), tries: 0 });
    n++;
  }
  return n;
}

// Everything kept: tried again. Stops at the first refusal — the rest would be refused too.
async function retryAll() {
  const portal = require('../integrations/dealerPortal');
  const out = { set: 0, had: 0, refused: 0, failed: 0, left: 0 };
  for (const [key, e] of [...pending.entries()]) {
    if (gaveUp(e)) {
      out.given_up = (out.given_up || 0) + 1;
      continue;
    }
    let id = key;
    if (key.startsWith('name:')) {
      const rows = await portal.searchAccounts(e.name).catch(() => []);
      const acct = rows.find((r) => last10(r.phone || r.mobile) === e.customerPhone) || (rows.length === 1 ? rows[0] : null);
      if (!acct) continue;
      pending.delete(key);
      if (pending.get(String(acct.id))) continue;
      pending.set(String(acct.id), { ...e, name: acct.name || e.name });
      id = String(acct.id);
    }
    const r = await tryOne(id, pending.get(id)).catch(() => 'failed');
    out[r] = (out[r] || 0) + 1;
    if (r === 'refused') break;
  }
  out.left = pending.size;
  if (out.set || out.refused || out.failed)
    store.log('agents', `agent groups: ${out.set} set, ${out.had} already had one, ${out.left} still waiting${out.refused ? ' — the portal refuses the bot: ' + lastRefusal : ''}`);
  return out;
}

function start() {
  if (timer || process.env.NODE_ENV === 'test') return;
  const run = () => {
    try {
      seedFromLog();
    } catch (_) {
      /* no log yet */
    }
    retryAll().catch((e) => store.log('agents', 'agent groups retry failed: ' + String((e && e.message) || e).slice(0, 100)));
  };
  setTimeout(run, 60 * 1000).unref?.();
  timer = setInterval(run, EVERY_MS);
  if (timer.unref) timer.unref();
}

const waiting = () => [...pending.entries()].map(([id, e]) => ({ id, ...e, gaveUp: gaveUp(e) }));

module.exports = { assign, retryAll, seedFromLog, start, waiting, lastRefusal: () => lastRefusal, _permanent: permanent };
