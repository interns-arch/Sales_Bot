'use strict';
// AGENTS' BEAT ROUTES, SET ON THE DASHBOARD (founder, 19 Nov: "add a tab in super admin login to set agent beat route by
// selecting agent then i have two option — 1st upload csv file where it has customer name, day, and address like i share
// template file ... dashboard search all customer info and save the beat route; 2nd option is to select customer one by
// one using dealer portal info of customer; also this tab has option of send time of beat route; suppose if agent get beat
// route of customer who has different agent map bot highlight warning and say can i send request to map customer agent").
//
// A beat saved here replaces that agent's beat from the built-in file (core/beats.json); the others stay as they were.
// Each customer is matched to its Dealer Portal account — its phone first, then the exact same name — and kept with the
// account id, so the morning message finds it at once. The portal agent mapping is NEVER changed from a beat by itself
// (memory: beat route is separate from the mapping): a customer mapped to another agent is only shown with a warning, and
// a mapping request goes only when the Super Admin presses for it (core/agentChange).
//
// DATA_DIR/beats.json: { agents: { "91XXXXXXXXXX": { source, importedAt, by, customers: [{ name, phones, day, area, address,
// accountId }] } }, time: "HH:MM" }.
const fs = require('fs');
const path = require('path');
const config = require('../config');
const store = require('../store');

const file = () => path.join(process.env.DATA_DIR || path.join(__dirname, '..', '..', 'data'), 'beats.json');
const ten = (p) => String(p || '').replace(/\D/g, '').slice(-10);
const norm = (p) => (ten(p).length === 10 ? '91' + ten(p) : '');
const DAYS = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const plainName = (s) => String(s || '').toUpperCase().replace(/\(.*?\)/g, ' ').replace(/\d{6,}/g, ' ').replace(/[^A-Z0-9]+/g, ' ').trim();
const HHMM = /^([01]?\d|2[0-3]):([0-5]\d)$/;
const pad = (t) => {
  const m = String(t || '').trim().match(HHMM);
  return m ? m[1].padStart(2, '0') + ':' + m[2] : null;
};

let saved; // undefined = not read
function read() {
  if (saved !== undefined) return saved;
  try {
    saved = JSON.parse(fs.readFileSync(file(), 'utf8'));
  } catch (_) {
    saved = { agents: {} };
  }
  if (!saved.agents) saved.agents = {};
  return saved;
}
function write() {
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.writeFileSync(file() + '.tmp', JSON.stringify(saved, null, 1));
  fs.renameSync(file() + '.tmp', file());
}

// The dashboard's beats, by agent number (core/beatRoute lays them over the built-in file).
const agents = () => ({ ...read().agents });
function timeOf() {
  return pad(read().time) || pad(config.beatTime) || '09:00';
}
function setTime(t, { by = 'dashboard' } = {}) {
  const v = pad(t);
  if (!v) return { error: `"${t || ''}" is not a time — use HH:MM, like 09:00.` };
  read().time = v;
  write();
  store.log('beat', `beat route send time set to ${v} from the ${by}`);
  return { ok: true, time: v };
}

// "Mon", "monday", "MONDAY", "1" -> 1; anything else -> null.
function dayOf(v) {
  const s = String(v == null ? '' : v).trim().toLowerCase();
  if (/^[0-6]$/.test(s)) return Number(s);
  return Object.prototype.hasOwnProperty.call(DAYS, s.slice(0, 3)) ? DAYS[s.slice(0, 3)] : null;
}

// The rows of an uploaded CSV / Excel file: Customer Name, Phone Number, Agent Name, Days, Full Address.
function parseFile(buffer, filename = '') {
  const X = require('xlsx');
  const wb = /\.csv$/i.test(filename) ? X.read(buffer.toString('utf8').replace(/^﻿/, ''), { type: 'string' }) : X.read(buffer, { type: 'buffer' });
  const sheet = wb.Sheets[wb.SheetNames[0]];
  const rows = X.utils.sheet_to_json(sheet, { defval: '' });
  const pick = (r, ...names) => {
    for (const k of Object.keys(r)) if (names.includes(k.trim().toLowerCase())) return String(r[k] == null ? '' : r[k]).trim();
    return '';
  };
  const out = [];
  for (const r of rows) {
    const name = pick(r, 'customer name', 'customer', 'name').replace(/\s+/g, ' ');
    if (!name) continue;
    const dayRaw = pick(r, 'days', 'day');
    const phones = pick(r, 'phone number', 'phone', 'mobile', 'mobile number')
      .split(/[\/,;]+/)
      .map((p) => ten(p))
      .filter((p) => p.length === 10);
    out.push({ name, phones, day: dayOf(dayRaw), dayRaw, address: pick(r, 'full address', 'address').replace(/\s+/g, ' '), area: pick(r, 'short address', 'area') || null, agentName: pick(r, 'agent name', 'agent') || null });
  }
  return out;
}

// Each row, found on the Dealer Portal (the agent map: every portal customer with its agent). -> the row with
// { accountId, portalName, portalPhone, mappedAgent, match: 'phone' | 'name' | null, warn }.
function match(rows, agent) {
  const all = Object.values((require('./agentMap').load() || {}).byAccount || {}).filter(Boolean);
  const byPhone = new Map();
  const byName = new Map();
  for (const e of all) {
    for (const p of [e.phone].map(ten).filter((x) => x.length === 10)) if (!byPhone.has(p)) byPhone.set(p, e);
    const n = plainName(e.name);
    if (n) byName.set(n, [...(byName.get(n) || []), e]);
  }
  const agentName = String((agent && agent.name) || '').toLowerCase();
  return rows.map((r) => {
    let e = r.accountId ? (require('./agentMap').load() || {}).byAccount[r.accountId] || null : null;
    let how = e ? 'chosen' : null;
    if (!e) for (const p of r.phones || []) if (byPhone.has(p)) { e = byPhone.get(p); how = 'phone'; break; }
    if (!e) {
      const same = byName.get(plainName(r.name)) || [];
      if (same.length === 1) { e = same[0]; how = 'name'; }
    }
    const mapped = e && e.agent ? String(e.agent) : null;
    const other = Boolean(mapped && agentName && mapped.toLowerCase() !== agentName);
    return {
      ...r,
      accountId: e ? Number(e.id) : null,
      portalName: e ? e.name : null,
      portalPhone: e && e.phone ? ten(e.phone) : null,
      mappedAgent: mapped,
      match: how,
      warn: r.day == null ? `No visit day ("${r.dayRaw || ''}") — kept out of the daily visits` : !e ? 'Not found on the Dealer Portal' : other ? `Mapped to ${mapped} on the portal, not ${agent.name}` : !mapped ? 'No agent on the portal' : null,
      otherAgent: other,
    };
  });
}

// Saved for one agent. rows: [{ name, phones, day, address, area, accountId }].
function save(agentPhone, rows, { by = 'dashboard', source = 'dashboard' } = {}) {
  const p = norm(agentPhone);
  if (!p) return { error: 'Choose the agent.' };
  const customers = [];
  for (const r of rows || []) {
    const name = String((r && r.name) || '').replace(/\s+/g, ' ').trim();
    const day = dayOf(r && r.day);
    if (!name || day == null) continue;
    customers.push({ name, phones: [...new Set((r.phones || []).map(ten).filter((x) => x.length === 10))], day, area: r.area || null, address: String(r.address || '').trim(), ...(r.accountId ? { accountId: Number(r.accountId) } : {}) });
  }
  if (!customers.length) return { error: 'No customer with a visit day to save.' };
  read().agents[p] = { source, importedAt: new Date().toISOString().slice(0, 10), by, customers };
  write();
  try {
    require('./beatRoute')._reload && require('./beatRoute')._reload();
  } catch (_) {
    /* read again next time */
  }
  store.log('beat', `+${p}: beat route saved from the ${by} (${source}) — ${customers.length} customer(s)`);
  return { ok: true, count: customers.length };
}
function remove(agentPhone, { by = 'dashboard' } = {}) {
  const p = norm(agentPhone);
  if (!read().agents[p]) return { ok: true };
  delete read().agents[p];
  write();
  try {
    require('./beatRoute')._reload && require('./beatRoute')._reload();
  } catch (_) {
    /* read again next time */
  }
  store.log('beat', `+${p}: dashboard beat route removed by the ${by} — the built-in one (if any) is used`);
  return { ok: true };
}

// Every half minute (scheduler): the beat route's time today, once.
let lastRun = null;
function due(now = new Date()) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: config.tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(now).map((x) => [x.type, x.value]));
  const hhmm = `${parts.hour === '24' ? '00' : parts.hour}:${parts.minute}`;
  const ymd = `${parts.year}-${parts.month}-${parts.day}`;
  if (hhmm !== timeOf() || lastRun === ymd || read().ranOn === ymd) return false;
  lastRun = ymd;
  read().ranOn = ymd;
  write();
  return true;
}

const TEMPLATE = 'Customer Name,Phone Number,Agent Name,Days,Full Address\r\n';

module.exports = { agents, timeOf, setTime, parseFile, match, save, remove, due, dayOf, DAY_NAMES, TEMPLATE, _reset: () => { saved = undefined; lastRun = null; } };
