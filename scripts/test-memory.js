'use strict';
// core/memory (founder, 17 Dec): episodic + semantic memory. Offline: no database (file storage), the model and the
// embeddings stubbed, the chat log written to a temp folder. Nothing is sent anywhere.
const fs = require('fs');
const os = require('os');
const path = require('path');
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mem-'));
process.env.DATA_DIR = DIR;
process.env.SHARED_DIR = DIR;
for (const k of Object.keys(process.env)) if (/^(DEALER_PORTAL_|DATABASE_URL|KB_DB|PG|GEMINI)/.test(k)) process.env[k] = '';
fs.writeFileSync(path.join(DIR, 'state.json'), '{}');

let fails = 0;
const check = (name, ok, d) => {
  console.log((ok ? '  ok   ' : '  FAIL ') + name + (!ok && d !== undefined ? ' — ' + JSON.stringify(d).slice(0, 300) : ''));
  if (!ok) fails++;
};

const H = 3600000;
const T0 = Date.parse('2026-12-10T05:00:00Z');
const lines = [];
const msg = (at, dir, text, extra = {}) => lines.push(JSON.stringify({ at: new Date(at).toISOString(), bot: 'customer', dir, chatId: '919876500001@cloud', phone: '919876500001', group: false, kind: 'text', text, ...extra }));
// Session 1 (10 Dec): an enquiry that became an order.
msg(T0, 'in', 'Swift brake pad 55810M68K10 chahiye 2 set');
msg(T0 + 60000, 'out', 'Available: 55810M68K10 — MRP ₹1,450, 2 in stock. Order karun?');
msg(T0 + 120000, 'in', 'haan kardo, Bosch mat dena');
msg(T0 + 180000, 'out', 'Order ORD-2201 punched.');
// Session 2 (12 Dec): only our reminder, nobody answered — not remembered.
msg(T0 + 50 * H, 'out', 'Reminder: your cart is waiting.');
// Session 3 (14 Dec): a complaint.
msg(T0 + 98 * H, 'in', 'hi');
msg(T0 + 98 * H + 60000, 'in', 'ORD-2201 mein ek pad tuta hua aaya');
msg(T0 + 98 * H + 120000, 'out', 'Sorry — our team will call you.');
// Session 4 (now, still going).
const NOW = T0 + 170 * H;
msg(NOW - 10 * 60000, 'in', 'Dzire ke wiper blade');
fs.writeFileSync(path.join(DIR, 'chats.jsonl'), lines.join('\n') + '\n');

const memory = require('../src/core/memory');
const ep = memory.episodes;
const prof = memory.profile;
const seen = [];
ep._setSummarizer(async (text) => {
  seen.push(text);
  if (/tuta/.test(text)) return { summary: 'Said one brake pad of ORD-2201 came broken; our team will call. Rate was ₹1,450.', outcome: 'complaint', parts: [], cars: [], open: 'call back about the broken pad' };
  return { summary: 'Asked for 2 sets of 55810M68K10 for Swift and ordered them (MRP ₹1,450, 12% off).', outcome: 'ordered', parts: ['55810M68K10'], cars: ['Swift'], open: '' };
});
ep._setEmbedder(async (t) => (/broken|tuta/.test(t) ? [0, 1, 0] : [1, 0, 0]));
memory._setEmbedder(async (t) => (/tuta|broken|pad/.test(t) ? [0, 1, 0] : [1, 0, 0]));
let learned = 0;
prof._setLearner(async (user) => {
  learned++;
  const u = JSON.parse(user);
  if (u.conversation.outcome === 'ordered') return { cars: ['Swift'], brandsAvoided: ['Bosch'], usualParts: ['55810M68K10'], language: 'Hinglish', notes: ['gets 12% discount', 'credit 30 days'] };
  return { ...u.profileNow, notes: ['had a broken pad once (ORD-2201)'] };
});

(async () => {
  const KEY = '919876500001';
  console.log('\n[sessions]');
  const msgs = await memory.store.messagesAfter(KEY, '2026-12-01T00:00:00Z');
  const ss = ep.split(msgs);
  check('read from the chat log: 9 messages', msgs.length === 9, msgs.length);
  check('split at quiet gaps and at "hi": 4 sessions', ss.length === 4 && ss.map((s) => s.list.length).join() === '4,1,3,1', ss.map((s) => s.list.length));

  console.log('\n[episodes]');
  process.env.MEMORY_BACKFILL_DAYS = '30';
  const made = await ep.closeChat(KEY, { now: NOW });
  const eps = await memory.store.recentEpisodes(KEY, 10);
  check('2 episodes: the order and the complaint (our unanswered reminder and the session still going left out)', made === 2 && eps.length === 2, { made, eps });
  check('newest first', eps[0].outcome === 'complaint' && eps[1].outcome === 'ordered');
  check('no money in a summary, from the model or not', !/₹|1,450|12%/.test(eps.map((e) => e.summary).join(' ')), eps.map((e) => e.summary));
  check('order ids kept', eps[1].orders.includes('ORD-2201') && eps[0].orders.includes('ORD-2201'));
  check('parts and cars kept', eps[1].parts[0] === '55810M68K10' && eps[1].cars[0] === 'Swift');
  const mark = await memory.store.markOf(KEY);
  check('mark moved to the end of the last finished one', mark === eps[0].endedAt);
  const again = await ep.closeChat(KEY, { now: NOW });
  check('run again: nothing written twice', again === 0 && (await memory.store.countEpisodes(KEY)) === 2);
  check('the model never read the session still going', !seen.some((t) => /wiper/.test(t)));

  console.log('\n[profile]');
  const p = await prof.get(KEY);
  check('learned from the episodes', learned === 2 && p.profile.cars[0] === 'Swift' && p.profile.brandsAvoided[0] === 'Bosch', p);
  check('discount and credit terms never kept', !JSON.stringify(p.profile).match(/12%|credit/), p.profile.notes);
  const h = await memory.store.profileHistory(KEY);
  check('every version kept', h.length === 2, h.length);
  let r = await prof.edit(KEY, { delivery: 'Transport via Gupta Roadways, Jaipur', brandsAvoided: ['Bosch', 'Valeo'] }, { by: 'Super Admin' });
  check('a person edits: saved and locked', r.ok && r.locked.includes('delivery') && r.locked.includes('brandsAvoided'), r);
  r = await prof.edit(KEY, { notes: ['MRP 599 always'] });
  check('a price typed by a person: refused, nothing saved', Boolean(r.error) && !(await prof.get(KEY)).profile.notes.some((n) => /599/.test(n)), r);
  prof._setLearner(async () => ({ brandsAvoided: [], delivery: 'courier', city: 'Jaipur' }));
  await prof.learn(KEY, { startedAt: new Date(NOW).toISOString(), summary: 'x', outcome: 'other', parts: [], cars: [] });
  const p2 = (await prof.get(KEY)).profile;
  check('the bot never changes a locked field', p2.delivery === 'Transport via Gupta Roadways, Jaipur' && p2.brandsAvoided.join() === 'Bosch,Valeo' && p2.city === 'Jaipur', p2);
  r = await prof.edit(KEY, {}, { unlock: ['delivery'] });
  check('handed back to the bot: unlocked', r.ok && !r.locked.includes('delivery'));
  check('history still has every version (nothing deleted): 2 learned + edit + learn + unlock', (await memory.store.profileHistory(KEY, 50)).length === 5);

  console.log('\n[recall]');
  let b = await memory.block('919876500001@cloud', { phone: '919876500001', said: 'Dzire ke wiper blade' });
  check('block: profile + both conversations, newest first', /Profile: .*Swift/.test(b) && b.indexOf('complaint') < b.indexOf('ordered'), b);
  check('block says it is background, prices always fresh', /background only/.test(b) && /fetch them fresh/.test(b));
  check('block has no money', !/₹|\d+%/.test(b));
  check('block is small (under 5,000 chars)', b.length < 5000, b.length);
  process.env.MEMORY_RECALL_RECENT = '1';
  b = await memory.block('919876500001@cloud', { phone: '919876500001', said: 'same as my last Swift order' });
  check('older ones found by meaning (the order, not only the newest complaint)', /Older conversations that match[\s\S]*ordered/.test(b), b);
  delete process.env.MEMORY_RECALL_RECENT;
  check('an unknown chat: nothing', (await memory.block('919000000000@cloud', { phone: '919000000000', said: 'hi' })) === '');
  process.env.MEMORY_RECALL = 'off';
  check('MEMORY_RECALL=off: nothing', (await memory.block('919876500001@cloud', { phone: '919876500001' })) === '');
  delete process.env.MEMORY_RECALL;
  check('group key kept as the group id', memory.keyFor('120363000000000001@g.us') === '120363000000000001@g.us' && memory.keyFor('919876500001@cloud') === '919876500001');

  console.log('\n[a "hi" closes the session before it]');
  lines.push(JSON.stringify({ at: new Date(NOW - 5 * 60000).toISOString(), dir: 'out', chatId: '919876500001@cloud', phone: KEY, kind: 'text', text: 'Wiper blade: available.' }));
  lines.push(JSON.stringify({ at: new Date().toISOString(), dir: 'in', chatId: '919876500001@cloud', phone: KEY, kind: 'text', text: 'hi' }));
  fs.writeFileSync(path.join(DIR, 'chats.jsonl'), lines.join('\n') + '\n');
  ep._setSummarizer(async () => ({ summary: 'Asked for Dzire wiper blades.', outcome: 'enquiry', parts: [], cars: ['Dzire'], open: '' }));
  const n = await ep.onGreeting(KEY);
  check('the wiper talk written at once, the "hi" left for the new session', n === 1 && (await memory.store.recentEpisodes(KEY, 1))[0].cars[0] === 'Dzire', n);

  console.log('\n[off switch, failures]');
  process.env.MEMORY_EPISODES = 'off';
  check('MEMORY_EPISODES=off: the run does nothing', (await ep.run(NOW)) === 0);
  delete process.env.MEMORY_EPISODES;
  ep._setSummarizer(async () => { throw new Error('model down'); });
  lines.push(JSON.stringify({ at: new Date(Date.now() + 1000).toISOString(), dir: 'in', chatId: '919876500001@cloud', phone: KEY, kind: 'text', text: 'brake oil' }));
  fs.writeFileSync(path.join(DIR, 'chats.jsonl'), lines.join('\n') + '\n');
  const before = await memory.store.markOf(KEY);
  await ep.closeChat(KEY, { now: Date.now() + 10 * H });
  check('model down: nothing written, the mark stays (tried again later)', (await memory.store.markOf(KEY)) === before);

  console.log('\n[backfill: older talk of a chat that already has episodes]');
  ep._setSummarizer(async () => ({ summary: 'Older: asked for clutch plates.', outcome: 'enquiry', parts: [], cars: [], open: '' }));
  const OLD = '919811100001';
  const ol = [];
  const om = (at, dir, text) => ol.push(JSON.stringify({ at: new Date(at).toISOString(), dir, chatId: OLD + '@cloud', phone: OLD, kind: 'text', text }));
  om(T0 - 20 * 24 * H, 'in', 'clutch plate chahiye'); om(T0 - 20 * 24 * H + 60000, 'out', 'Checking.');
  om(T0, 'in', 'brake shoe'); om(T0 + 60000, 'out', 'Available.');
  fs.appendFileSync(path.join(DIR, 'chats.jsonl'), ol.join('\n') + '\n');
  await memory.store.addEpisode({ chatKey: OLD, startedAt: new Date(T0).toISOString(), endedAt: new Date(T0 + 60000).toISOString(), messages: 2, summary: 'Asked for brake shoes.', outcome: 'enquiry' });
  await memory.store.setMark(OLD, new Date(T0 + 60000).toISOString());
  const first = await memory.store.firstEpisodeStart(OLD);
  const nb = await ep.closeChat(OLD, { from: new Date(T0 - 60 * 24 * H).toISOString(), before: first, source: 'backfill', max: 400 });
  const all = await memory.store.recentEpisodes(OLD, 10);
  check('the older session written, the one already there not again', nb === 1 && all.length === 2 && all[1].summary.startsWith('Older') && all[1].source === 'backfill', all);
  check('the mark did not go back', (await memory.store.markOf(OLD)) === new Date(T0 + 60000).toISOString());

  console.log('\n[wired in]');
  const src = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  check('the agent: memory once per session, "hi" closes first', /memoryShown\.get\(chatId\) === thread/.test(src('src/agent/index.js')) && /episodes\.onGreeting/.test(src('src/agent/index.js')) && /content: remembered \+ group/.test(src('src/agent/index.js')));
  check('the chat reply reads it', /require\('\.\/memory'\)\.block\(chatId/.test(src('src/core/smallTalk.js')));
  check('the bot starts it', /require\('\.\.\/core\/memory'\)\.start\(\)/.test(src('src/bots/customerBot.js')));
  check('dashboard routes', /\/api\/memory\/chat'/.test(src('src/console/server.js')));

  console.log(fails ? `\n${fails} FAILED` : '\nall passed');
  process.exit(fails ? 1 : 0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
