'use strict';
// WHO GETS EACH REPORT, SET ON THE DASHBOARD (founder, 19 Nov: "add option in dashboard tab of approval of report sending
// so there i add number and bot send report to only those number whatsapp"). Shown on the Approval categories page;
// until it is saved there, each report goes to its server setting (DAY_REPORT_TO: Prateek Sir, Arun Sir).
// And WHEN (founder, 19 Nov: "also in dashboard i can add time of report when bot send this report"): a time per report,
// HH:MM in India time; the weekly one on its day. Read every half minute (scheduler), so a change works without a restart.
// Saved in DATA_DIR/report-recipients.json: { reports: { key: { phone: name } }, times: { key: 'HH:MM' }, at, by }.
const fs = require('fs');
const path = require('path');
const config = require('../config');
const store = require('../store');

const file = () => path.join(process.env.DATA_DIR || path.join(__dirname, '..', '..', 'data'), 'report-recipients.json');
const ten = (p) => String(p || '').replace(/\D/g, '').slice(-10);
const norm = (p) => (ten(p).length === 10 ? '91' + ten(p) : '');

const REPORTS = {
  daySales: { name: 'Daily sales report (PDF)', days: 'Every day', weekday: null, baseTime: () => config.dayReportTime, base: () => config.dayReportTo || {} },
  weeklyDemand: { name: 'Weekly parts in demand, out of stock (PDF)', days: 'Mondays', weekday: 1, baseTime: () => config.weeklyDemandTime, base: () => config.dayReportTo || {} },
  // Brand-wise enquiry vs fulfilment (core/brandFulfilment; founder, 16 Dec): every day, with the day report.
  brandFulfilment: { name: 'Daily brand-wise enquiry vs fulfilment (PDF)', days: 'Every day', weekday: null, baseTime: () => config.dayReportTime, base: () => config.dayReportTo || {} },
  // The month's part trend, for minimum stock (core/monthTrend; founder, 7 Dec): the last day of each month.
  monthlyTrend: { name: 'Monthly part trend — enquiries, orders, min stock (PDF)', days: 'Last day of the month', weekday: null, monthEnd: true, baseTime: () => config.monthlyTrendTime, base: () => config.dayReportTo || {} },
};
const HHMM = /^([01]?\d|2[0-3]):([0-5]\d)$/;
const pad = (t) => {
  const m = String(t || '').trim().match(HHMM);
  return m ? m[1].padStart(2, '0') + ':' + m[2] : null;
};

let saved; // undefined = not read; null = no file
let savedTimes = null;
function read() {
  if (saved !== undefined) return saved;
  try {
    const j = JSON.parse(fs.readFileSync(file(), 'utf8'));
    saved = j.reports || null;
    savedTimes = j.times || null;
  } catch (_) {
    saved = null;
    savedTimes = null;
  }
  return saved;
}
// When one report goes: 'HH:MM'.
function timeOf(key) {
  read();
  const r = REPORTS[key];
  return (savedTimes && pad(savedTimes[key])) || (r ? pad(r.baseTime()) : null);
}
const clean = (o) => {
  const out = {};
  for (const [p, n] of Object.entries(o || {})) if (norm(p)) out[norm(p)] = String(n || '').trim() || '+' + norm(p);
  return out;
};

// Every report: { key: { name, when, to: { phone: name }, fromServer } }.
function all() {
  const s = read() || {};
  const out = {};
  for (const [k, r] of Object.entries(REPORTS)) {
    const has = Object.prototype.hasOwnProperty.call(s, k);
    out[k] = { name: r.name, days: r.days, weekday: r.weekday, time: timeOf(k), when: `${r.days} at ${timeOf(k)}`, to: clean(has ? s[k] : r.base()), fromServer: !has };
  }
  return out;
}
// The numbers one report goes to: { phone: name }.
function to(key) {
  const r = all()[key];
  return r ? { ...r.to } : {};
}

// From the dashboard: { key: { to: { phone: name }, time: 'HH:MM' } } (or just { phone: name }). -> { ok, reports } | { error }
function save(input, { by = 'dashboard' } = {}) {
  if (!input || typeof input !== 'object') return { error: 'Nothing to save.' };
  const next = { ...(read() || {}) };
  const times = { ...(savedTimes || {}) };
  for (const [k, v] of Object.entries(input)) {
    if (!REPORTS[k]) continue;
    if (v && typeof v === 'object' && !Array.isArray(v) && 'time' in v) {
      const t = pad(v.time);
      if (!t) return { error: `${REPORTS[k].name}: "${v.time || ''}" is not a time — use HH:MM, like 21:00.` };
      times[k] = t;
    }
    const people = v && typeof v === 'object' && !Array.isArray(v) && ('to' in v || 'time' in v) ? v.to || (Object.prototype.hasOwnProperty.call(next, k) ? next[k] : REPORTS[k].base()) : v;
    const list = Array.isArray(people) ? people : Object.entries(people || {}).map(([phone, name]) => ({ phone, name }));
    const out = {};
    for (const x of list) {
      const p = norm(x && x.phone);
      if (!/^91[6-9]\d{9}$/.test(p)) return { error: `${REPORTS[k].name}: "${(x && x.phone) || ''}" is not a 10-digit mobile number.` };
      out[p] = String((x && x.name) || '').trim().slice(0, 60) || '+' + p;
    }
    next[k] = out;
  }
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.writeFileSync(file() + '.tmp', JSON.stringify({ reports: next, times, at: new Date().toISOString(), by }, null, 1));
  fs.renameSync(file() + '.tmp', file());
  saved = next;
  savedTimes = times;
  store.log('reports', `report recipients saved from the ${by}: ` + Object.entries(next).map(([k, v]) => `${k} ${Object.keys(v).length} at ${timeOf(k)}`).join(', '));
  return { ok: true, reports: all() };
}
function reset({ by = 'dashboard' } = {}) {
  try {
    fs.unlinkSync(file());
  } catch (_) {
    /* nothing saved */
  }
  saved = null;
  savedTimes = null;
  store.log('reports', `report recipients back to the server settings — ${by}`);
  return { ok: true, reports: all() };
}

// Every half minute (scheduler): a report whose time has come today (India time) and that has not been SENT today is
// sent — up to CATCH_UP_MS after its time. DONE IS MARKED WHEN IT IS SENT, NOT WHEN IT STARTS (founder, 19 Nov: "check
// why daily report pdf bot not send"; live: the 19:00 PDF was still being made at 19:10 when a deploy restarted the
// bot — it had been marked "ran" at 19:00, so it was never sent). A restart before it is sent runs it again.
const CATCH_UP_MS = 4 * 60 * 60 * 1000;
const running = {}; // key -> 'YYYY-MM-DD' it is being made for, in this process
function today(now) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: config.tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short', hour12: false }).formatToParts(now).map((p) => [p.type, p.value]));
  const hh = parts.hour === '24' ? '00' : parts.hour;
  return { ymd: `${parts.year}-${parts.month}-${parts.day}`, mins: Number(hh) * 60 + Number(parts.minute), wd: { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 }[parts.weekday] };
}
function due(now = new Date()) {
  const { ymd, mins, wd } = today(now);
  const st = store.load();
  const sent = st.reportSent || {};
  const out = [];
  for (const [k, r] of Object.entries(REPORTS)) {
    if (r.weekday != null && r.weekday !== wd) continue;
    if (r.monthEnd && !require('./monthTrend').isMonthEnd(now)) continue;
    const at = String(timeOf(k) || '').split(':').map(Number);
    if (at.length !== 2 || !Number.isFinite(at[0])) continue;
    const late = mins - (at[0] * 60 + at[1]);
    if (late < 0 || late * 60000 > CATCH_UP_MS) continue;
    if (sent[k] === ymd || running[k] === ymd) continue;
    running[k] = ymd;
    out.push({ key: k, ymd, late });
  }
  return out;
}
// The report went out (or failed for good): not made again today.
function done(key, ymd) {
  const st = store.load();
  st.reportSent = { ...(st.reportSent || {}), [key]: ymd };
  store.save();
}

module.exports = { all, to, timeOf, due, done, save, reset, REPORTS, _reset: () => { saved = undefined; savedTimes = null; } };
