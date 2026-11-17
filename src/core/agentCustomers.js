'use strict';
// HOW MANY CUSTOMERS EACH SALES AGENT HAS (founder, 12 Oct: "add agent wise
// customer count in sales agents tab").
//
// From the portal's customer-agent mapping — the screen where an account's
// agent is set — read whole (8,413 accounts on 12 Oct, 100 a page) and kept
// in DATA_DIR/agent-customers.json, refreshed every 6 hours. A customer is an
// agent's when the mapping names his portal login, or his name (display or
// legacy agent name), or its ledger group carries his mobile ("Agent Ronak-
// 9217030415"). One account counts once per agent however many of those match.
const fs = require('fs');
const path = require('path');
const config = require('../config');
const store = require('../store');

const file = () => path.join(config.dataDir, 'agent-customers.json');
const EVERY_MS = 6 * 60 * 60 * 1000;
let cache = null; // { at, total, rows: [[id, login, display, legacy, groupPhone, active]] }
let loading = null;
let timer = null;

const low = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().toLowerCase();
const ten = (v) => String(v == null ? '' : v).replace(/\D/g, '').slice(-10);

function read() {
  if (cache) return cache;
  try {
    cache = JSON.parse(fs.readFileSync(file(), 'utf8'));
  } catch (_) {
    cache = null;
  }
  return cache;
}

// The whole mapping from the portal, five pages at a time.
async function refresh() {
  if (loading) return loading;
  loading = (async () => {
    const portal = require('../integrations/dealerPortal');
    const t0 = Date.now();
    try {
      const first = await portal.agentMappingPage(0, 100);
      const items = [...first.items];
      const offsets = [];
      for (let o = 100; o < first.total; o += 100) offsets.push(o);
      for (let i = 0; i < offsets.length; i += 5) {
        const pages = await Promise.all(offsets.slice(i, i + 5).map((o) => portal.agentMappingPage(o, 100)));
        for (const pg of pages) items.push(...pg.items);
      }
      const { parseGroup } = require('./agentMap');
      const rows = items.map((x) => {
        const g = parseGroup(x.GroupName);
        return [Number(x.id), low(x.Agent), low(x.AgentDisplayName), low(x.LegacyAgentName), g.agentPhone ? ten(g.agentPhone) : '', low(x.AgentMappingSource)];
      });
      cache = { at: Date.now(), total: first.total, rows };
      fs.mkdirSync(path.dirname(file()), { recursive: true });
      fs.writeFileSync(file() + '.tmp', JSON.stringify(cache));
      fs.renameSync(file() + '.tmp', file());
      store.log('agents', `agent-wise customers: ${rows.length} accounts read from the portal mapping in ${((Date.now() - t0) / 1000).toFixed(0)}s`);
      return cache;
    } catch (e) {
      store.log('agents', 'agent-wise customers not read: ' + String((e && e.message) || e).slice(0, 120));
      return read();
    } finally {
      loading = null;
    }
  })();
  return loading;
}

// Read now when missing or 6 hours old, then every 6 hours. Never blocks.
function start() {
  const c = read();
  if (!c || Date.now() - (c.at || 0) > EVERY_MS) refresh().catch(() => {});
  if (timer) return;
  timer = setInterval(() => refresh().catch(() => {}), EVERY_MS);
  if (timer.unref) timer.unref();
}

// agents: [{ phone, name, username }] -> { counts: { phone: n }, at, total }
// counts is null until the mapping has been read once.
function countsFor(agents) {
  const c = read();
  if (!c || !c.rows) {
    if (!loading) refresh().catch(() => {});
    return { counts: null, at: null, total: null, loading: true };
  }
  const counts = {};
  // Archived accounts are nobody's customers (founder, 28 Oct).
  const listed = require('./agentMap').listed;
  const rows = c.rows.filter(([id]) => listed(id) !== false);
  for (const a of agents || []) {
    const login = low(a.username);
    const name = low(a.name);
    const phone = ten(a.phone);
    let n = 0;
    for (const [, l, display, legacy, groupPhone] of rows) {
      if ((login && l === login) || (name && (display === name || legacy === name)) || (phone && groupPhone === phone)) n++;
    }
    counts[a.phone] = n;
  }
  return { counts, at: new Date(c.at).toISOString(), total: c.total, loading: Boolean(loading) };
}

// THE PORTAL'S AGENT COLUMN FOR ONE ACCOUNT ("nirmal_sales"), from the mapping read above; '' when none.
// The customer list the agent map is built from has no such column (7 Nov: 0 of 7,851 rows).
function loginOf(id) {
  const c = read();
  if (!c || !c.rows) return '';
  if (!c._byId || c._byId.n !== c.rows.length) {
    const m = new Map();
    for (const r of c.rows) m.set(Number(r[0]), r[1] || r[3] || '');
    Object.defineProperty(c, '_byId', { value: { n: c.rows.length, m }, enumerable: false, configurable: true });
  }
  return c._byId.m.get(Number(id)) || '';
}

// ONE AGENT'S CUSTOMERS, by the same rules as countsFor (founder, 17 Nov: the dashboard report of an agent lists
// "customer of agent"). agent: { phone, name, username } -> { customers: [{ id, name, phone, city }], at } | null
// until the mapping has been read once. Names and numbers come from the agent map (core/agentMap).
function customersOf(agent) {
  const c = read();
  if (!c || !c.rows) {
    if (!loading) refresh().catch(() => {});
    return null;
  }
  const { listed, load } = require('./agentMap');
  const byAccount = (load() || {}).byAccount || {};
  const login = low(agent && agent.username);
  const name = low(agent && agent.name);
  const phone = ten(agent && agent.phone);
  const out = [];
  for (const [id, l, display, legacy, groupPhone] of c.rows) {
    if (listed(id) === false) continue;
    if (!((login && l === login) || (name && (display === name || legacy === name)) || (phone && groupPhone === phone))) continue;
    const e = byAccount[id] || {};
    out.push({ id, name: e.name || null, phone: e.phone ? ten(e.phone) : null, city: e.city || null });
  }
  return { customers: out, at: new Date(c.at).toISOString() };
}

module.exports = { start, refresh, countsFor, customersOf, loginOf, _set: (c) => { cache = c; } };
