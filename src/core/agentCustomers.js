'use strict';
// HOW MANY CUSTOMERS EACH SALES AGENT HAS (founder, 12 Oct: "add agent wise
// customer count in sales agents tab").
//
// From the portal's customer-agent mapping — the screen where an account's
// agent is set — read whole (8,413 accounts on 12 Oct, 100 a page) and kept
// in DATA_DIR/agent-customers.json, read once a night (2 AM IST). A customer is an
// agent's when the mapping names his portal login, or his name (display or
// legacy agent name), or its ledger group carries his mobile ("Agent Ronak-
// 9217030415"). One account counts once per agent however many of those match.
const fs = require('fs');
const path = require('path');
const config = require('../config');
const store = require('../store');

const file = () => path.join(config.dataDir, 'agent-customers.json');

let cache = null; // { at, total, rows: [[id, login, display, legacy, groupPhone, source, name]] }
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
        return [Number(x.id), low(x.Agent), low(x.AgentDisplayName), low(x.LegacyAgentName), g.agentPhone ? ten(g.agentPhone) : '', low(x.AgentMappingSource), String(x.Name || '').trim()];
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

// ONCE A DAY, AT NIGHT (founder, 30 Nov: "bot update this in night time one time at a day"): read at 2 AM IST, when
// the last read is 20+ hours old; on start only when never read. "Read from portal" on the dashboard still reads now.
const NIGHT_HOUR = 2;
const istHour = (ms) => Number(new Intl.DateTimeFormat('en-GB', { timeZone: config.tz || 'Asia/Kolkata', hour: '2-digit', hour12: false }).format(new Date(ms)));
function nightDue(now = Date.now()) {
  const c = read();
  return istHour(now) === NIGHT_HOUR && (!c || now - (c.at || 0) > 20 * 60 * 60 * 1000);
}
function start() {
  if (!read()) refresh().catch(() => {});
  if (timer) return;
  timer = setInterval(() => { if (!loading && nightDue()) refresh().catch(() => {}); }, 10 * 60 * 1000);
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

// EVERY CUSTOMER AND THEIR AGENT, for the Sales agents tab (founder, 30 Nov: "in same sales agent tab bot show which
// customer has not mapped or mapped all on dashbaord it also has filter to see customer with gst, and not agent mapped
// or no phone number, also has option to select customer with no GST"). The portal's agent mapping (read above, once a
// night, 2 AM IST) with the customer's name, mobile, GST and city from the agent map. An archived account is left out.
//   mapping: 'agent' — mapped to one of our sales agents; 'other' — the portal names an agent who is not on our sales
//   team (e.g. "Instagram Agent"); 'none' — no agent on the portal.
// opts: { q, mapping: all|agent|other|none|unmapped, gst: all|yes|no, phone: all|yes|no, agent: <phone>, offset, limit }
// -> { rows, total, matched, counts, at } | null until the mapping has been read once.
function table(opts = {}) {
  const c = read();
  if (!c || !c.rows) {
    if (!loading) refresh().catch(() => {});
    return null;
  }
  const { listed, load } = require('./agentMap');
  const byAccount = (load() || {}).byAccount || {};
  const team = require('./salesAgents').list().filter((a) => a.salesTeam);
  const byLogin = new Map();
  const byName = new Map();
  const byPhone = new Map();
  for (const a of team) {
    const who = { phone: a.phone, name: a.name || a.username || a.phone };
    if (a.username) byLogin.set(low(a.username), who);
    if (a.name) byName.set(low(a.name), who);
    byPhone.set(ten(a.phone), who);
  }
  const all = [];
  for (const [id, l, display, legacy, groupPhone, , name] of c.rows) {
    if (listed(id) === false) continue;
    const e = byAccount[id] || {};
    const agent = (l && byLogin.get(l)) || (display && byName.get(display)) || (legacy && byName.get(legacy)) || (groupPhone && byPhone.get(groupPhone)) || null;
    const portalAgent = l || legacy || display || (groupPhone ? 'group ' + groupPhone : '');
    // "Instagram Agent", "Shopify Agent": a channel the portal names, no person (live 30 Nov: 6,400 of 8,066 accounts).
    // Counted as not mapped; the placeholder is shown beside it.
    const placeholder = !agent && [l, display, legacy].some((x) => /^(instagram|shopify|website|online|whatsapp|facebook)[\s_-]*agent$/i.test(String(x || '')));
    const gst = String(e.gst || '').trim();
    const phone = e.phone ? ten(e.phone) : '';
    all.push({
      id,
      name: e.name || name || null,
      phone: phone.length === 10 ? phone : null,
      gst: gst && !/^(null|na|n\/a|-|0)$/i.test(gst) ? gst.toUpperCase() : null,
      city: e.city || null,
      state: e.state || null,
      mapping: agent ? 'agent' : portalAgent && !placeholder ? 'other' : 'none',
      placeholder: placeholder || undefined,
      agent: agent ? agent.name : null,
      agentPhone: agent ? agent.phone : null,
      portalAgent: portalAgent || null,
      portalAgentName: display && display !== l ? display : null,
    });
  }
  const counts = {
    total: all.length,
    agent: all.filter((r) => r.mapping === 'agent').length,
    other: all.filter((r) => r.mapping === 'other').length,
    none: all.filter((r) => r.mapping === 'none').length,
    gst: all.filter((r) => r.gst).length,
    noGst: all.filter((r) => !r.gst).length,
    noPhone: all.filter((r) => !r.phone).length,
  };
  const q = low(opts.q);
  const qd = ten(opts.q);
  const m = String(opts.mapping || 'all');
  const rows = all.filter((r) => {
    if (m === 'unmapped' ? r.mapping === 'agent' : m !== 'all' && r.mapping !== m) return false;
    if (opts.gst === 'yes' && !r.gst) return false;
    if (opts.gst === 'no' && r.gst) return false;
    if (opts.phone === 'yes' && !r.phone) return false;
    if (opts.phone === 'no' && r.phone) return false;
    if (opts.agent && ten(r.agentPhone) !== ten(opts.agent)) return false;
    if (q && !(low(r.name).includes(q) || (qd.length >= 4 && String(r.phone || '').includes(qd)) || low(r.gst).includes(q) || low(r.city).includes(q) || low(r.portalAgent).includes(q) || String(r.id) === q)) return false;
    return true;
  });
  rows.sort((x, y) => String(x.name || '').localeCompare(String(y.name || '')));
  const offset = Math.max(0, parseInt(opts.offset, 10) || 0);
  const limit = opts.limit === 'all' ? rows.length : Math.min(500, Math.max(1, parseInt(opts.limit, 10) || 100));
  return { rows: rows.slice(offset, offset + limit), matched: rows.length, counts, at: new Date(c.at).toISOString(), loading: Boolean(loading), offset, limit };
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

module.exports = { table, start, nightDue, refresh, countsFor, customersOf, loginOf, _set: (c) => { cache = c; } };
