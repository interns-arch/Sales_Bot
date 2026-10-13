'use strict';
// HOW EACH SALES AGENT USES THE BOT (founder, 12 Oct: "create a section of
// agent leaderboard of how agent performing on bot feature which feature
// they use and which they still not use and also feature which they try to
// use but unable to complete the process").
//
// Nothing new is recorded for this: it is read from what the bot already
// keeps, so it has history from the first day.
//   * state.orders          — every cart and order, with the chat it came from
//   * shared/approvals.jsonl — accounts, discounts, credit notes, cheques,
//                              payments, MRP reports, and how each ended
//   * logs/*.jsonl          — work left midway ("said hi … dropped"), the
//                              part searches, ledgers/invoices sent, the
//                              portal refusing an account
//   * shared/chats.jsonl    — how active they are
// Per agent and feature: used, done, not finished (with why), still open.
const fs = require('fs');
const path = require('path');
const config = require('../config');
const store = require('../store');

const FEATURES = [
  { key: 'orders', label: 'Order punch', weight: 3 },
  { key: 'accounts', label: 'New customer account', weight: 3 },
  { key: 'discounts', label: 'Discount request', weight: 2 },
  { key: 'partSearch', label: 'Part search', weight: 1 },
  { key: 'docs', label: 'Ledger / invoice / bill', weight: 1 },
  { key: 'creditNotes', label: 'Credit note', weight: 1 },
  { key: 'cheques', label: 'Cheque submission', weight: 1 },
  { key: 'payments', label: 'Payment update', weight: 1 },
  { key: 'mrp', label: 'Wrong MRP report', weight: 1 },
  { key: 'collectionDays', label: 'Collection days change', weight: 1 },
];

const ten = (v) => String(v == null ? '' : v).replace(/\D/g, '').slice(-10);
const low = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().toLowerCase();
const ms = (v) => (typeof v === 'number' ? v : Date.parse(v || '')) || 0;

function readJsonl(file) {
  try {
    return fs
      .readFileSync(file, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => {
        try {
          return JSON.parse(l);
        } catch (_) {
          return null;
        }
      })
      .filter(Boolean);
  } catch (_) {
    return [];
  }
}

function logLines(since) {
  const dir = path.join(config.dataDir, 'logs');
  let files = [];
  try {
    files = fs.readdirSync(dir).filter((f) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f) && Date.parse(f.slice(0, 10)) >= since - 86400000);
  } catch (_) {
    return [];
  }
  return files.flatMap((f) => readJsonl(path.join(dir, f)));
}

// The chat's number: "919217030413@cloud", a group member "<group>~<phone>".
const chatPhone = (chatId) => ten(String(chatId || '').split('~').pop().split('@')[0]);

let cached = { key: null, at: 0, data: null };

function build({ days = 30 } = {}) {
  const key = String(days);
  if (cached.key === key && Date.now() - cached.at < 5 * 60 * 1000) return cached.data;
  const since = Date.now() - days * 86400000;
  const agents = require('./salesAgents').list();
  const byPhone = new Map(agents.map((a) => [ten(a.phone), a]));
  // "Ronak", "Rajeev Kumar", "Ronak (sales team)", "customer (9198…)".
  const byName = new Map();
  for (const a of agents) if (a.name) byName.set(low(a.name), a);
  const who = (by) => {
    const s = String(by || '');
    const d = ten((s.match(/\d{10,12}/) || [])[0]);
    if (d && byPhone.has(d)) return byPhone.get(d);
    if (/^customer\b/i.test(s)) return null;
    const n = low(s.replace(/\(.*\)/, ''));
    if (byName.has(n)) return byName.get(n);
    const first = [...byName.entries()].filter(([k]) => k.split(' ')[0] === n.split(' ')[0]);
    return first.length === 1 ? first[0][1] : null;
  };

  const rows = new Map(); // phone -> { feature -> stat }
  const stat = (a, f) => {
    const p = ten(a.phone);
    if (!rows.has(p)) rows.set(p, {});
    const r = rows.get(p);
    if (!r[f]) r[f] = { used: 0, done: 0, notDone: 0, open: 0, why: {}, last: 0 };
    return r[f];
  };
  const mark = (a, f, outcome, at, why) => {
    if (!a) return;
    const s = stat(a, f);
    s.used++;
    if (outcome === 'done') s.done++;
    else if (outcome === 'open') s.open++;
    else {
      s.notDone++;
      const w = why || 'not finished';
      s.why[w] = (s.why[w] || 0) + 1;
    }
    s.last = Math.max(s.last, ms(at));
  };

  // ---- orders: every cart started from an agent's chat
  for (const o of store.load().orders || []) {
    const at = ms(o.createdAt);
    if (at < since) continue;
    const a = byPhone.get(chatPhone(o.chatId));
    if (!a) continue;
    const st = String(o.status || '');
    if (st === 'confirmed' || o.placed) mark(a, 'orders', 'done', at);
    else if (o.punchRefused) mark(a, 'orders', 'fail', at, 'portal refused the punch');
    else if (st === 'expired') mark(a, 'orders', 'fail', at, 'cart left, never confirmed');
    else if (st === 'rejected') mark(a, 'orders', 'fail', at, 'rejected by the Sales Head');
    else if (st === 'cancelled') mark(a, 'orders', 'fail', at, o.portalCancelled ? 'cancelled on the portal' : 'cancelled before punch');
    else mark(a, 'orders', 'open', at); // draft, waiting approval / payment / ETA
  }

  // ---- approvals: how each request ended
  const ev = readJsonl(path.join(config.sharedDir, 'approvals.jsonl')).filter((r) => ms(r.at) >= since);
  const byId = new Map();
  for (const r of ev) {
    if (!r.id) continue;
    if (!byId.has(r.id)) byId.set(r.id, []);
    byId.get(r.id).push(r);
  }
  // The portal refusing a new account (logs, not the approvals file).
  const logs = logLines(since);
  const createFailed = new Map();
  for (const l of logs) {
    const m = String(l.msg || '').match(/^(WA-[A-Z0-9]+) create FAILED: (.*)$/);
    if (m) createFailed.set(m[1], (m[2].match(/"detail":"([^"]+)"/) || [])[1] || m[2].slice(0, 80));
  }
  for (const [id, list] of byId) {
    const kind = list[0].kind;
    const asked = list.find((r) => r.event === 'requested' || r.event === 'queued' || r.event === 'sent to accounts' || r.event === 'reported') || list[0];
    const a = who(asked.by);
    if (!a) continue;
    const has = (e) => list.some((r) => r.event === e);
    if (kind === 'account') {
      if (has('rejected')) mark(a, 'accounts', 'fail', asked.at, 'rejected by the approver');
      else if (createFailed.has(id) && !has('tez created')) mark(a, 'accounts', 'fail', asked.at, 'portal refused: ' + createFailed.get(id));
      else if (has('approved') || has('tez created')) mark(a, 'accounts', 'done', asked.at);
      else mark(a, 'accounts', 'open', asked.at);
    } else if (kind === 'discount') {
      if (has('portal approved')) mark(a, 'discounts', 'done', asked.at);
      else if (has('rejected')) mark(a, 'discounts', 'fail', asked.at, 'rejected by Arun Sir');
      else if (has('portal rejected')) mark(a, 'discounts', 'fail', asked.at, 'rejected on the portal');
      else mark(a, 'discounts', 'open', asked.at);
    } else if (kind === 'creditNote') {
      mark(a, 'creditNotes', has('done') || has('issued') ? 'done' : 'open', asked.at);
    } else if (kind === 'cheque') {
      mark(a, 'cheques', has('PDC entered') ? 'done' : 'open', asked.at);
    } else if (kind === 'payment') {
      if (has('rejected')) mark(a, 'payments', 'fail', asked.at, 'not confirmed by accounts');
      else mark(a, 'payments', has('settled') || has('on credit') ? 'done' : 'open', asked.at);
    } else if (kind === 'collectionDays') {
      if (has('rejected')) mark(a, 'collectionDays', 'fail', asked.at, 'rejected by Arun Sir');
      else if (has('failed') && !has('approved')) mark(a, 'collectionDays', 'fail', asked.at, 'portal did not take it');
      else mark(a, 'collectionDays', has('approved') ? 'done' : 'open', asked.at);
    } else if (kind === 'mrp') {
      mark(a, 'mrp', has('fixed') ? 'done' : 'open', asked.at);
    }
  }

  // ---- logs: left midway, part searches, documents
  for (const l of logs) {
    const at = ms(l.ts);
    if (at < since) continue;
    const msg = String(l.msg || '');
    let m = msg.match(/^(\S+) said hi — fresh start, dropped: (.*)$/);
    if (m) {
      const a = byPhone.get(chatPhone(m[1]));
      if (!a) continue;
      if (/discount setup/i.test(m[2])) mark(a, 'discounts', 'fail', at, 'left midway (started again with "hi")');
      if (/account form|customer form/i.test(m[2])) mark(a, 'accounts', 'fail', at, 'left midway (started again with "hi")');
      continue;
    }
    if (l.tag === 'hunt') {
      m = msg.match(/^(\S+@\S+) ".*" => (\w+)/);
      if (m) {
        const a = byPhone.get(chatPhone(m[1]));
        if (a) mark(a, 'partSearch', /^(found|options)$/.test(m[2]) ? 'done' : 'fail', at, m[2] === 'not_carried' ? 'we do not carry it' : 'part not found');
      }
      continue;
    }
    if (l.tag === 'staff-tools') {
      m = msg.match(/^(\S+): (send_ledger|send_invoice|send_signed_bill|list_invoices)\b(.*)$/);
      if (m) {
        const a = byPhone.get(chatPhone(m[1]));
        if (a) mark(a, 'docs', /"error"|failed|not found/i.test(m[3]) ? 'fail' : 'done', at, 'could not be sent');
      }
    }
  }

  // ---- activity
  const active = new Map();
  for (const c of readJsonl(path.join(config.sharedDir, 'chats.jsonl'))) {
    if (c.dir !== 'in' || ms(c.at) < since) continue;
    const p = ten(c.phone);
    if (!byPhone.has(p)) continue;
    const x = active.get(p) || { messages: 0, last: 0 };
    x.messages++;
    x.last = Math.max(x.last, ms(c.at));
    active.set(p, x);
  }

  const board = agents.map((a) => {
    const p = ten(a.phone);
    const r = rows.get(p) || {};
    const features = FEATURES.map((f) => {
      const s = r[f.key] || { used: 0, done: 0, notDone: 0, open: 0, why: {}, last: 0 };
      return { key: f.key, label: f.label, used: s.used, done: s.done, notDone: s.notDone, open: s.open, why: Object.entries(s.why).sort((x, y) => y[1] - x[1]).map(([w, n]) => ({ why: w, n })), last: s.last ? new Date(s.last).toISOString() : null };
    });
    const act = active.get(p) || { messages: 0, last: 0 };
    const score = features.reduce((n, f) => n + f.done * FEATURES.find((x) => x.key === f.key).weight, 0) + features.filter((f) => f.used).length;
    return {
      phone: a.phone,
      name: a.name,
      score,
      messages: act.messages,
      lastActive: act.last ? new Date(act.last).toISOString() : null,
      used: features.filter((f) => f.used).map((f) => f.label),
      notUsed: features.filter((f) => !f.used).map((f) => f.label),
      stuck: features.filter((f) => f.notDone).map((f) => ({ label: f.label, n: f.notDone, why: f.why })),
      features,
    };
  });
  board.sort((x, y) => y.score - x.score || y.messages - x.messages || String(x.name).localeCompare(String(y.name)));
  board.forEach((b, i) => (b.rank = i + 1));
  const data = { days, at: new Date().toISOString(), features: FEATURES.map((f) => ({ key: f.key, label: f.label, weight: f.weight })), agents: board };
  cached = { key, at: Date.now(), data };
  return data;
}

module.exports = { build, FEATURES, _reset: () => { cached = { key: null, at: 0, data: null }; } };
