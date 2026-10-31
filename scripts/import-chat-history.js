#!/usr/bin/env node
'use strict';
// THE CHAT HISTORY FROM DAY ONE, into Postgres (founder, 31 Oct: "i want
// complete history of chat from day one of all customer/agent"). Run inside
// the bot's container, where SHARED_DIR, DATA_DIR and the database are:
//
//   node scripts/import-chat-history.js /shared/chats.jsonl [more.jsonl|.gz …]
//        [--source pc]      the lines came from the PC bot's days
//        [--logs /data/logs] [--until 2026-10-31T06:36:53Z]
//
// Chat log files: every line, as core/chatLog wrote it. The same message gets
// the same key however often it is imported, so running this again adds
// nothing. --logs: the button and template sends the chat log did not record
// before 31 Oct, read from the daily logs (shortened there to ~200
// characters, and marked so), up to --until — from then on the chat log
// records them itself. A template already in the chat log (the console's
// notify sends wrote it) is not added again.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const chatLog = require('../src/core/chatLog');

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(name);
  if (i < 0) return dflt;
  const v = args[i + 1];
  args.splice(i, 2);
  return v;
};
const source = opt('--source', 'file');
const logsDir = opt('--logs', null);
const until = opt('--until', '2026-10-31T06:36:53Z');
const files = args;

function linesOf(f) {
  const buf = fs.readFileSync(f);
  return (f.endsWith('.gz') ? zlib.gunzipSync(buf) : buf).toString('utf8').split('\n');
}

// "send -> 919811… [cloud]: [choices 1. A/2. B] Text | more" and
// "send -> 919811… [cloud template:order_update]" -> a chat log entry.
function fromLogLine(entry) {
  const m = /^send -> (\S+) \[cloud(?: template:([\w-]+))?\](?::\s*([\s\S]*))?$/.exec(String(entry.msg || ''));
  if (!m) return null;
  const to = m[1];
  if (m[2]) return { to, template: m[2], text: `[template ${m[2]}]` };
  const body = String(m[3] || '');
  const ch = /^\[choices ([^\]]*)\]\s*([\s\S]*)$/.exec(body);
  if (!ch) return null; // plain text: the chat log has it already
  const choices = ch[1].split('/').map((c) => '[' + c.trim() + ']').join(' ');
  return { to, text: ch[2].replace(/ \| /g, '\n').trim() + '\n' + choices + '\n(from the log, shortened)' };
}

async function main() {
  const seen = { lines: 0, queued: 0 };
  // Template sends already in the chat log, per number, by minute.
  const templated = new Set();
  for (const f of files) {
    for (const l of linesOf(f)) {
      if (!l.trim()) continue;
      let e;
      try {
        e = JSON.parse(l);
      } catch (_) {
        continue;
      }
      seen.lines++;
      if (e.dir === 'out' && /^\[(template )?[\w-]+\]/.test(String(e.text || ''))) templated.add(String(e.phone) + '|' + String(e.at).slice(0, 15));
      chatLog._toDb(e, source);
      seen.queued++;
    }
    const added = await chatLog._drain();
    console.log(`${f}: ${seen.lines} lines read, ${added} new`);
    seen.lines = 0;
  }
  if (logsDir) {
    let n = 0;
    for (const f of fs.readdirSync(logsDir).filter((x) => /^\d{4}-\d{2}-\d{2}\.jsonl$/.test(x)).sort()) {
      for (const l of linesOf(path.join(logsDir, f))) {
        if (!l.includes('send -> ')) continue;
        let entry;
        try {
          entry = JSON.parse(l);
        } catch (_) {
          continue;
        }
        if (!entry.ts || entry.ts >= until) continue;
        const got = fromLogLine(entry);
        if (!got) continue;
        const phone = got.to.replace(/\D/g, '');
        // ten-minute buckets either side: the console's own log line was written a moment after
        if (got.template && [-1, 0, 1].some((d) => templated.has(phone + '|' + new Date(Date.parse(entry.ts) + d * 600000).toISOString().slice(0, 15)))) continue;
        chatLog._toDb({ at: entry.ts, bot: entry.tag || 'customer', dir: 'out', chatId: got.to, phone, group: false, kind: 'text', media: null, text: got.text, fromLog: true }, 'log');
        n++;
      }
    }
    console.log(`daily logs: ${n} button / template sends, ${await chatLog._drain()} new`);
  }
  await require('../src/core/kb/db').close();
}

main().catch((e) => {
  console.error(e && e.stack ? e.stack : e);
  process.exit(1);
});
