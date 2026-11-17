'use strict';
// WHAT THE BOT TOOK, AND HOW IT WENT (QA review, 7 Oct: there was no record of
// reply times, model or portal latency, failures — only 85 minutes of log).
//
// One JSON line per event in DATA_DIR/metrics/YYYY-MM-DD.jsonl, kept 30 days:
//   reply        a customer waited `ms` from their message to our reply
//   agent_turn   one model turn: ms, tools, outcome (replied | silent | paused |
//                rewrite | failed | timeout | guard:<kind>)
//   portal       one dealer-portal call: ms, ok, status
//   crash        a message the bot failed on
// summary(hours) adds them up for the console (GET /api/metrics).

const fs = require('fs');
const path = require('path');
const config = require('../config');

const KEEP_DAYS = 30;
let stream = null;
let day = '';
const dir = () => path.join(config.dataDir, 'metrics');

function record(type, fields = {}) {
  try {
    const at = new Date().toISOString();
    const d = at.slice(0, 10);
    if (d !== day || !stream) {
      fs.mkdirSync(dir(), { recursive: true });
      if (stream) stream.end();
      stream = fs.createWriteStream(path.join(dir(), d + '.jsonl'), { flags: 'a' });
      stream.on('error', () => {});
      day = d;
      const cutoff = new Date(Date.now() - KEEP_DAYS * 86400000).toISOString().slice(0, 10);
      for (const f of fs.readdirSync(dir())) if (/^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f) && f.slice(0, 10) < cutoff) fs.unlinkSync(path.join(dir(), f));
    }
    stream.write(JSON.stringify({ at, type, ...fields }) + '\n');
    // Counted by the hour too, for the console's API calls tab (core/apiStats).
    if (type === 'portal') require('./apiStats').note('portal', fields);
  } catch (_) {
    /* a measurement is never worth a failure */
  }
}

function read(hours) {
  const since = Date.now() - hours * 3600000;
  const days = Math.ceil(hours / 24) + 1;
  const out = [];
  for (let i = 0; i < days; i++) {
    const d = new Date(Date.now() - i * 86400000).toISOString().slice(0, 10);
    let text = '';
    try {
      text = fs.readFileSync(path.join(dir(), d + '.jsonl'), 'utf8');
    } catch (_) {
      continue;
    }
    for (const line of text.split('\n')) {
      if (!line) continue;
      try {
        const r = JSON.parse(line);
        if (Date.parse(r.at) >= since) out.push(r);
      } catch (_) {
        /* torn line */
      }
    }
  }
  return out;
}

const pct = (xs, p) => {
  const s = xs.filter(Number.isFinite).sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * p))] : null;
};

function summary(hours = 24) {
  const rows = read(hours);
  const of = (t) => rows.filter((r) => r.type === t);
  const replies = of('reply').map((r) => r.ms);
  const turns = of('agent_turn');
  const portal = of('portal');
  const outcomes = {};
  for (const t of turns) outcomes[t.outcome] = (outcomes[t.outcome] || 0) + 1;
  return {
    hours,
    replies: { n: replies.length, p50: pct(replies, 0.5), p90: pct(replies, 0.9), p99: pct(replies, 0.99) },
    agentTurns: { n: turns.length, p50: pct(turns.map((t) => t.ms), 0.5), p90: pct(turns.map((t) => t.ms), 0.9), avgTools: turns.length ? +(turns.reduce((s, t) => s + (t.tools || 0), 0) / turns.length).toFixed(1) : null, outcomes },
    portal: { n: portal.length, errors: portal.filter((p) => !p.ok).length, p50: pct(portal.map((p) => p.ms), 0.5), p90: pct(portal.map((p) => p.ms), 0.9) },
    crashes: of('crash').length,
  };
}

module.exports = { record, read, summary };
