'use strict';
// HOW MANY API CALLS (founder, 14 Nov: "in dashbaord of console add tab which show how much api call on dealer portal
// and bot api call").
//
// Two kinds, counted by the hour:
//   portal  every call the bot makes to the Dealer Portal (integrations/dealerPortal, through core/metrics)
//   bot     every call made to the bot's own HTTP API (/api/…, /webhook/…) on the console and dashboard servers
// Each hour keeps the calls, the failures, the total time, and the same per endpoint. 30 days are kept, in
// DATA_DIR/api-stats.json (small: totals, never the calls themselves), saved every minute. The first time, the
// portal's last days are filled in from core/metrics' own files, so the tab is not empty on the first day.

const fs = require('fs');
const path = require('path');
const config = require('../config');

const KEEP_HOURS = 30 * 24;
const KINDS = ['portal', 'bot'];
const file = () => path.join(config.dataDir, 'api-stats.json');

let data = null; // { portal: { 'YYYY-MM-DDTHH': bucket }, bot: { … }, filledFrom: ISO | null }
let dirty = false;
let timer = null;

const hourOf = (ms) => new Date(ms).toISOString().slice(0, 13);
const blank = () => ({ n: 0, err: 0, ms: 0, paths: {} });

function load() {
  if (data) return data;
  try {
    data = JSON.parse(fs.readFileSync(file(), 'utf8'));
  } catch (_) {
    data = null;
  }
  if (!data || typeof data !== 'object') data = { portal: {}, bot: {}, filledFrom: null };
  for (const k of KINDS) data[k] = data[k] || {};
  if (!timer) {
    timer = setInterval(save, 60 * 1000);
    if (timer.unref) timer.unref();
    const later = setTimeout(() => backfill().catch(() => null), 90 * 1000);
    if (later.unref) later.unref();
  }
  return data;
}

function prune() {
  const cut = hourOf(Date.now() - KEEP_HOURS * 3600000);
  for (const k of KINDS) for (const h of Object.keys(data[k])) if (h < cut) delete data[k][h];
}

function save() {
  if (!data || !dirty) return;
  dirty = false;
  try {
    prune();
    fs.mkdirSync(config.dataDir, { recursive: true });
    const tmp = file() + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data));
    fs.renameSync(tmp, file());
  } catch (_) {
    /* a count is never worth a failure */
  }
}

// One call. `path` is the endpoint with its ids folded (/orders/:id), `ok` false for a failure or a 4xx/5xx answer.
function note(kind, { method = 'GET', path: p = '', ms = 0, ok = true, at = Date.now() } = {}) {
  if (!KINDS.includes(kind)) return;
  try {
    const d = load();
    const h = hourOf(at);
    const b = (d[kind][h] = d[kind][h] || blank());
    const key = `${String(method).toUpperCase()} ${String(p).split('?')[0].slice(0, 90)}`;
    const e = (b.paths[key] = b.paths[key] || { n: 0, err: 0, ms: 0 });
    const t = Math.max(0, Math.round(Number(ms) || 0));
    b.n++;
    e.n++;
    b.ms += t;
    e.ms += t;
    if (!ok) {
      b.err++;
      e.err++;
    }
    dirty = true;
  } catch (_) {
    /* never in the way */
  }
}

// THE PORTAL'S PAST, ONCE: core/metrics has every portal call of the last 30 days; the hours not counted here yet are
// added from it, a day file at a time, line by line.
async function backfill() {
  const d = load();
  if (d.filledFrom) return;
  const firstOwn = Object.keys(d.portal).sort()[0] || hourOf(Date.now());
  const dir = path.join(config.dataDir, 'metrics');
  let files = [];
  try {
    files = fs.readdirSync(dir).filter((f) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)).sort();
  } catch (_) {
    files = [];
  }
  const readline = require('readline');
  for (const f of files) {
    if (f.slice(0, 10) > firstOwn.slice(0, 10)) continue;
    const rl = readline.createInterface({ input: fs.createReadStream(path.join(dir, f)), crlfDelay: Infinity });
    for await (const line of rl) {
      if (!line.includes('"portal"')) continue;
      let r;
      try {
        r = JSON.parse(line);
      } catch (_) {
        continue;
      }
      if (r.type !== 'portal' || !r.at) continue;
      const at = Date.parse(r.at);
      if (hourOf(at) >= firstOwn) continue; // counted live already
      note('portal', { method: r.method, path: r.path, ms: r.ms, ok: r.ok !== false, at });
    }
  }
  d.filledFrom = new Date().toISOString();
  dirty = true;
  save();
}

// The totals for the last `hours`: per kind — calls, failures, average time, a series (per hour up to two days, else
// per day), and the busiest endpoints.
function summary(hours = 24) {
  const d = load();
  const H = Math.max(1, Math.min(KEEP_HOURS, Math.floor(Number(hours) || 24)));
  const now = Date.now();
  const byDay = H > 48;
  const slots = [];
  if (byDay) {
    const days = Math.ceil(H / 24);
    for (let i = days - 1; i >= 0; i--) slots.push(new Date(now - i * 86400000).toISOString().slice(0, 10));
  } else for (let i = H - 1; i >= 0; i--) slots.push(hourOf(now - i * 3600000));
  const since = hourOf(now - (H - 1) * 3600000);
  const out = { hours: H, by: byDay ? 'day' : 'hour', slots, since: since + ':00:00Z', backfilled: Boolean(d.filledFrom) };
  for (const k of KINDS) {
    const series = slots.map(() => ({ n: 0, err: 0 }));
    const paths = {};
    let n = 0;
    let err = 0;
    let ms = 0;
    for (const [h, b] of Object.entries(d[k])) {
      if (h < since) continue;
      const i = slots.indexOf(byDay ? h.slice(0, 10) : h);
      if (i < 0) continue;
      series[i].n += b.n;
      series[i].err += b.err;
      n += b.n;
      err += b.err;
      ms += b.ms;
      for (const [key, e] of Object.entries(b.paths || {})) {
        const p = (paths[key] = paths[key] || { n: 0, err: 0, ms: 0 });
        p.n += e.n;
        p.err += e.err;
        p.ms += e.ms;
      }
    }
    out[k] = {
      calls: n,
      errors: err,
      avgMs: n ? Math.round(ms / n) : null,
      series,
      endpoints: Object.entries(paths)
        .map(([key, p]) => ({ method: key.split(' ')[0], path: key.slice(key.indexOf(' ') + 1), calls: p.n, errors: p.err, avgMs: p.n ? Math.round(p.ms / p.n) : null }))
        .sort((a, b) => b.calls - a.calls)
        .slice(0, 40),
    };
  }
  return out;
}

// The bot's own API, counted as each answer finishes: the route as written (/api/chats/:id), not the id itself.
function middleware(server) {
  return (req, res, next) => {
    const p = req.path || '';
    if (!/^\/(api|webhook)\//.test(p)) return next();
    const t0 = Date.now();
    res.on('finish', () => {
      const route = req.route && req.route.path && typeof req.route.path === 'string' ? (req.baseUrl || '') + req.route.path : p.replace(/\/\d[\w-]*(?=\/|$)/g, '/:id').replace(/\/(wag|sbg)-[^/]+/g, '/:id').replace(/\/[0-9a-f]{16,}(?=\/|$)/gi, '/:id');
      note('bot', { method: req.method, path: route + (server ? '' : ''), ms: Date.now() - t0, ok: res.statusCode < 400 });
    });
    next();
  };
}

module.exports = { note, summary, middleware, save, _backfill: backfill, _reset: () => { data = null; } };
