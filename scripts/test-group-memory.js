'use strict';
// A group's long memory and how people talk in it (core/groupMemory; founder, 13 Nov). No real Gemini: a stand-in.
const path = require('path');
const os = require('os');
const fs = require('fs');
process.env.DATA_DIR = path.join(os.tmpdir(), 'ct-group-memory-' + process.pid);
process.env.SHARED_DIR = path.join(process.env.DATA_DIR, 'shared');
fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
for (const k of ['DEALER_PORTAL_BASE_URL', 'WHAPI_TOKEN', 'DATABASE_URL', 'GROUP_MEMORY']) process.env[k] = '';
process.env.GEMINI_API_KEY = 'test-key-not-used';
const config = require('../src/config');
const chatLog = require('../src/core/chatLog');
const gm = require('../src/core/groupMemory');

let pass = 0,
  fail = 0;
const check = (n, ok, extra) => {
  if (ok) {
    pass++;
    console.log('  ok   ' + n);
  } else {
    fail++;
    console.log('  FAIL ' + n, extra === undefined ? '' : JSON.stringify(extra).slice(0, 500));
  }
};

(async () => {
  const G = '120363000000000001';
  const key = `wag-${G}@whapi`;
  const member = key + '~919811111111';
  const say = (text, sender = '919811111111', name = 'Ramesh') => chatLog.groupMessage({ group: G, dir: 'in', text, sender, senderName: name, id: 'm' + Math.random() });
  for (let i = 0; i < 9; i++) say(i === 0 ? 'bhai swift ka brake pad ka rate bata do' : 'aur ek baat ' + i);

  let asked = null;
  gm._setModel(async (system, user) => {
    asked = { system, user };
    return JSON.stringify({
      summary: 'Ramesh asked the rate of the Swift brake pad, told ₹450 by someone.',
      open: [
        { kind: 'question', who: 'Ramesh', what: 'Swift brake pad rate', since: new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short' }) + ' 10:00' },
        { kind: 'other', who: 'x', what: 'not an item' },
      ],
      people: [{ name: 'Ramesh', role: 'customer', notes: 'Swift parts' }],
      style: { language: 'Hinglish, mostly Hindi', script: 'Latin', length: 'one-liners', honorifics: 'bhai often, ji never', tone: 'casual', phrases: ['bhai rate bata do', 'jaldi bhejo', 'part 13780M68P01'] },
    });
  });

  // off: nothing runs, nothing is told.
  config.groupMemory.mode = 'off';
  check('off: no tick', (await gm.tick()) === 0);
  check('off: nothing at reply time', gm.forTurn(member) === '');

  config.groupMemory.mode = 'shadow';
  const n = await gm.tick();
  check('shadow: 9 new messages make the update due', n === 1 && gm.get(member) && gm.get(member).summary, { n, mem: gm.get(member) });
  check('the model reads who wrote what', asked && /Ramesh/.test(asked.user) && /brake pad/.test(asked.user), asked && asked.user.slice(0, 300));
  check('the model is told never to keep a price', asked && /NEVER write a price/.test(asked.system));
  const mem = gm.get(member);
  check('a price that slipped in is struck out', !/450/.test(mem.summary), mem.summary);
  check('only questions and promises are open items', mem.open.length === 1 && mem.open[0].kind === 'question', mem.open);
  check('a phrase with a part number is not kept as style', mem.style.phrases.length === 2, mem.style.phrases);
  check('shadow: the reply gets nothing', gm.forTurn(member) === '');
  check('shadow: what it would have read is kept', gm.get(member).lastBrief && /Swift brake pad rate/.test(gm.get(member).lastBrief.text));
  check('nothing new: not due again', (await gm.tick()) === 0);

  config.groupMemory.mode = 'on';
  const b = gm.forTurn(member);
  check('on: the memory goes in front of the reply', /LONG MEMORY/.test(b) && /STILL OPEN/.test(b) && /Swift brake pad rate/.test(b), b);
  check('on: how they write, and the talk rule', /bhai often, ji never/.test(b) && /"ji" ONLY where/.test(b) && /humble and helpful/.test(b), b);
  check('on: a one-to-one chat gets only the ji rule', /HOW TO TALK/.test(gm.forTurn('919811111111@c.us')) && !/LONG MEMORY/.test(gm.forTurn('919811111111@c.us')));

  // A model that fails leaves the old memory, and does not try again at once.
  for (let i = 0; i < 9; i++) say('naya msg ' + i);
  gm._setModel(async () => 'not json');
  const before = gm.get(member).summary;
  check('a failed update keeps the old memory', (await gm.update(key, { force: true })) === 'failed' && gm.get(member).summary === before);
  check('…and waits before the next try', (await gm.update(key)) === 'not due');

  // Kept on disk: a restart remembers.
  gm._reset();
  check('kept across a restart', gm.get(member) && gm.get(member).summary === before);

  // The agents read it in a group.
  const idx = fs.readFileSync(path.join(__dirname, '../src/agent/index.js'), 'utf8');
  const stf = fs.readFileSync(path.join(__dirname, '../src/agent/staff.js'), 'utf8');
  check('customer and staff agents both read it', /groupMemory'\)\.forTurn\(chatId\)/.test(idx) && /groupMemory'\)\.forTurn\(m\.chatId\)/.test(stf));

  gm._setModel(null);
  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
