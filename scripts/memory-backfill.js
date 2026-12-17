#!/usr/bin/env node
'use strict';
// Turn the chat history before the memory started (core/memory) into episodes and profiles.
// One model call per episode plus one per profile update, so it costs money: run --dry first (free, read-only),
// and the real run only when the founder has said yes.
//
//   node scripts/memory-backfill.js --dry              count chats, sessions and the estimated cost
//   node scripts/memory-backfill.js --days 120 --limit 200   write episodes for up to 200 chats
//
// Reads bot_chat_messages; writes only the new memory tables. Nothing existing is changed or deleted.
const args = process.argv.slice(2);
const opt = (k, d) => {
  const i = args.indexOf('--' + k);
  return i >= 0 ? args[i + 1] : d;
};
const dry = args.includes('--dry');
const days = Number(opt('days', 120));
const limit = Number(opt('limit', 100000));
process.env.MEMORY_BACKFILL_DAYS = String(days);

(async () => {
  const memory = require('../src/core/memory');
  const now = Date.now();
  const chats = await memory.store.quietChats(new Date(now - days * 86400000).toISOString(), new Date(now - 90 * 60000).toISOString(), 100000);
  let sessions = 0;
  let withCustomer = 0;
  let msgs = 0;
  let chars = 0;
  let made = 0;
  let n = 0;
  for (const c of chats) {
    if (n >= limit) break;
    n++;
    if (dry) {
      const mark = (await memory.store.markOf(c.chatKey)) || new Date(now - days * 86400000).toISOString();
      const ss = memory.episodes.split(await memory.store.messagesAfter(c.chatKey, mark, 5000));
      sessions += ss.length;
      for (const s of ss) {
        if (!s.list.some((e) => e.dir === 'in')) continue;
        withCustomer++;
        msgs += s.list.length;
        chars += memory.episodes.transcript(s.list).length;
      }
      continue;
    }
    // A chat that already has episodes: the talk before its first one. Else from the start of the stretch.
    const first = await memory.store.firstEpisodeStart(c.chatKey);
    const from = new Date(now - days * 86400000).toISOString();
    made += first
      ? Date.parse(first) > Date.parse(from) ? await memory.episodes.closeChat(c.chatKey, { isGroup: c.group, now, source: 'backfill', max: 400, from, before: first }) : 0
      : await memory.episodes.closeChat(c.chatKey, { isGroup: c.group, now, source: 'backfill', max: 400 });
    if (n % 25 === 0) console.log(`${n}/${Math.min(chats.length, limit)} chats, ${made} episodes`);
  }
  if (dry) {
    // Episode call: the transcript + ~350 tokens of instructions in, ~150 out. Profile call: ~600 in, ~150 out.
    const inTok = Math.round(chars / 4) + withCustomer * (350 + 600);
    const outTok = withCustomer * 300;
    // Rates as actually billed for the same model (group memory, 7 days to 17 Dec: $6.65 for 8.1M in + 1.7M out).
    const usd = (inTok + outTok) * (6.65 / 9.77e6);
    console.log(JSON.stringify({ days, chats: n, sessions, toRemember: withCustomer, messages: msgs, inputTokens: inTok, outputTokens: outTok, estUsd: Math.round(usd * 100) / 100 }));
  } else console.log(`done: ${n} chats, ${made} episodes written`);
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
