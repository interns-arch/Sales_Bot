#!/usr/bin/env node
'use strict';
// THE AGENT READS THE LONGER GROUP CONVERSATION, OFFLINE (founder, 6 Nov: "bot must store group msg context in
// long term and understand whole conversation"). No database here: the chat log file stands in for it.
//   node scripts/test-group-history.js
const path = require('path');
const os = require('os');
const fs = require('fs');
const scratch = path.join(os.tmpdir(), 'autoflow-grouphist-' + process.pid);
fs.mkdirSync(scratch, { recursive: true });
fs.writeFileSync(path.join(scratch, 'state.json'), '{}');
Object.assign(process.env, { DATA_DIR: scratch, SHARED_DIR: scratch, DATABASE_URL: '', GEMINI_API_KEY: '', WA_CLOUD_TOKEN: '', WHAPI_TOKEN: '' });
require('dotenv').config = () => ({});

let pass = 0;
let fail = 0;
const check = (name, cond, detail) => {
  if (cond) {
    pass++;
    console.log('  PASS ' + name);
  } else {
    fail++;
    console.log('  FAIL ' + name + (detail !== undefined ? '  -> ' + JSON.stringify(detail).slice(0, 500) : ''));
  }
};

(async () => {
  const G = '120363000000000555';
  const CHAT = `wag-${G}@whapi`;
  const now = Date.now();
  const H = 60 * 60 * 1000;
  const row = (hoursAgo, text, dir = 'in') => JSON.stringify({ at: new Date(now - hoursAgo * H).toISOString(), bot: 'customer', dir, chatId: CHAT, phone: dir === 'in' ? '919000000555' : G, group: true, sender: 'Shubham', kind: 'text', text });
  const lines = [row(24 * 10, 'TEN DAYS OLD')];
  for (let i = 60; i >= 1; i--) lines.push(row(i * 2, `msg ${i}`));
  lines.push(row(1.5, 'Sir pehle confirm kar do ki pakka mil jayega'));
  lines.push(row(1, 'Nahin sir, abhi confirmation ek baar milne dijiye', 'out'));
  lines.push(row(0.5, 'Okk Tbhi kh rha hu'));
  fs.writeFileSync(path.join(scratch, 'chats.jsonl'), lines.join('\n') + '\n');

  const gc = require('../src/core/groupContext');
  const longL = await gc._longLines(CHAT, 'Okk Tbhi kh rha hu');
  const shortL = gc.recentLines(CHAT, 'Okk Tbhi kh rha hu');
  check('the agent gets 40 messages, where the old view had at most 15 of one day', longL.length === 40 && shortL.length <= 15, [longL.length, shortL.length]);
  check('...going back past one day', longL.some((l) => /msg 2[0-9]/.test(l)) && !shortL.some((l) => /msg 2[0-9]/.test(l)), longL.slice(0, 3));
  check('...each with its day and time', /^\d{1,2} [A-Z][a-z]{2} \d{2}:\d{2} /.test(longL[0]), longL[0]);
  check('...nothing older than a week', !longL.some((l) => /TEN DAYS OLD/.test(l)));
  check('...our team\'s reply in between is in it', longL.some((l) => /confirmation ek baar milne dijiye/.test(l)), longL.slice(-3));
  check('...and the message in hand is not repeated as history', !/Okk Tbhi/.test(longL[longL.length - 1]), longL[longL.length - 1]);
  const block = await gc.longBlock(CHAT, 'Okk Tbhi kh rha hu');
  check('it goes in front of the message as one block', /THE GROUP CONVERSATION SO FAR/.test(block) && /pakka mil jayega/.test(block));
  check('a one-to-one chat gets none', (await gc.longBlock('919000000555@cloud', 'x')) === '');

  console.log(`\n${pass} passed, ${fail} failed`);
  try {
    fs.rmSync(scratch, { recursive: true, force: true });
  } catch (_) {
    /* a temp folder */
  }
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
