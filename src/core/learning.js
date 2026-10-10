'use strict';
// THE BOT LEARNS — FROM ITS MISTAKES, AND FROM SHUBHAM MAURYA (founder, 10
// Oct: "dont make regex determinsitic changes. made changes that bot learn
// from there mistake and never do again ... create a folder or anything where
// he store slang word / local language used by agent and customer if bot not
// understand the slang ask shubham maurya to tech the bot about the that
// slang and bot learn that slang meaning for future use").
//
// No patterns. The agents decide (agent/tools/learning):
//   - a word they do not understand -> ask_teacher: Shubham is asked on
//     WhatsApp (LRN-…); his answer is kept, the person who wrote it is told,
//     and their message is read again with the meaning known.
//   - a mistake they were told about -> note_mistake: a one-line lesson goes
//     to Shubham with Approve / Reject (LSN-…). Approved, it is in front of
//     both agents on every message from then on; rejected, it is dropped.
//   - Shubham can teach a word or a lesson any time (teach_bot).
//
// Everything learned is kept as plain JSON, one folder, readable by a person:
//   DATA_DIR/learning/slang.json    word -> { meaning, examples, taughtBy, at, uses }
//   DATA_DIR/learning/lessons.json  LSN-n -> { lesson, what, by, status, at, decidedBy }
//   DATA_DIR/learning/asks.json     LRN-n -> { term, meaning, status, waiting: [...] }
const fs = require('fs');
const path = require('path');
const config = require('../config');
const store = require('../store');

const DIR = path.join(config.dataDir, 'learning');
const FILES = { slang: 'slang.json', lessons: 'lessons.json', asks: 'asks.json' };
const cache = {};

function read(name) {
  if (cache[name]) return cache[name];
  let v = {};
  try {
    v = JSON.parse(fs.readFileSync(path.join(DIR, FILES[name]), 'utf8')) || {};
  } catch (_) {
    v = {};
  }
  cache[name] = v;
  return v;
}
function write(name) {
  try {
    fs.mkdirSync(DIR, { recursive: true });
    const file = path.join(DIR, FILES[name]);
    fs.writeFileSync(file + '.tmp', JSON.stringify(cache[name] || {}, null, 2));
    fs.renameSync(file + '.tmp', file);
  } catch (e) {
    store.log('learning', `could not save ${name}: ${e.message}`);
  }
}

// ---------------------------------------------------------------- who teaches

function teacher() {
  const raw = String(process.env.LEARNING_TEACHER || '917355374975:Shubham Maurya');
  const [num, ...rest] = raw.split(':');
  return { phone: store.normPhone(num), name: rest.join(':').trim() || 'Shubham Maurya' };
}
const isTeacher = (phone) => Boolean(phone) && store.normPhone(phone) === teacher().phone;

const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
function nextId(prefix, obj) {
  let n = 0;
  for (const k of Object.keys(obj)) n = Math.max(n, parseInt(String(k).split('-')[1], 10) || 0);
  return `${prefix}-${n + 1}`;
}

// ---------------------------------------------------------------- slang

function meaningOf(term) {
  const e = read('slang')[norm(term)];
  return e ? e.meaning : null;
}

// The learned words that appear in this message (a lookup of what was taught,
// not a reading of the message).
function wordsIn(text) {
  const t = ' ' + norm(text).replace(/[^\p{L}\p{N}]+/gu, ' ') + ' ';
  const out = [];
  for (const [term, e] of Object.entries(read('slang'))) {
    const k = ' ' + term.replace(/[^\p{L}\p{N}]+/gu, ' ').trim() + ' ';
    if (k.trim() && t.includes(k)) out.push({ term, meaning: e.meaning });
  }
  return out;
}

function teachSlang(term, meaning, by, example = null) {
  const k = norm(term);
  if (!k || !String(meaning || '').trim()) return null;
  const s = read('slang');
  const prev = s[k] || { examples: [], uses: 0 };
  s[k] = { ...prev, term: String(term).trim(), meaning: String(meaning).trim().slice(0, 300), taughtBy: by || null, at: new Date().toISOString() };
  if (example && !prev.examples.includes(example)) s[k].examples = [...prev.examples, String(example).slice(0, 200)].slice(-5);
  write('slang');
  store.log('learning', `learned "${k}" = ${s[k].meaning} (from ${by || '?'})`);
  vectorSave(k, s[k]).catch(() => null);
  return s[k];
}

function forget(term) {
  const s = read('slang');
  const k = norm(term);
  if (!s[k]) return false;
  delete s[k];
  write('slang');
  store.log('learning', `forgot "${k}"`);
  require('./kb/db')
    .query('DELETE FROM bot_slang WHERE norm_term = $1', [k])
    .catch(() => null);
  return true;
}

// ---------------------------------------------------------------- the vector store
// RAG over what was taught (founder, 10 Oct: "use rag and vector db so he know
// the context of that word"). Each word is embedded WITH its meaning and the
// sentences it was used in (migrations/009_slang); each message is embedded
// and the nearest words come back — a different spelling, a different
// sentence, the same meaning. The JSON folder stays the readable copy and the
// fallback when the database or the embedding model is not there.
const MATCH = Number(process.env.SLANG_MATCH || 0.6); // cosine similarity to count as the same word in context
let schemaReady = null;
function vectorOn() {
  try {
    return require('./kb/db').configured() && require('./kb/embeddings').available();
  } catch (_) {
    return false;
  }
}
async function ensureSchema() {
  if (!schemaReady)
    schemaReady = (async () => {
      const sql = fs.readFileSync(path.join(__dirname, '../../migrations/009_slang.sql'), 'utf8');
      const ok = await require('./kb/db').query(sql, [], null);
      if (!ok) schemaReady = null; // try again next time
      return Boolean(ok);
    })();
  return schemaReady;
}
const contextText = (e) => `${e.term}: ${e.meaning}.${(e.examples || []).length ? ' Used like: ' + e.examples.join(' | ') : ''}`;

async function vectorSave(k, e) {
  if (!vectorOn() || !(await ensureSchema())) return false;
  const em = require('./kb/embeddings');
  const vec = await em.embed(contextText(e));
  if (!vec) return false;
  const res = await require('./kb/db').query(
    `INSERT INTO bot_slang (term, norm_term, meaning, examples, taught_by, embedding)
     VALUES ($1, $2, $3, $4, $5, $6::vector)
     ON CONFLICT (norm_term) DO UPDATE SET term = EXCLUDED.term, meaning = EXCLUDED.meaning, examples = EXCLUDED.examples,
       taught_by = EXCLUDED.taught_by, embedding = EXCLUDED.embedding, updated_at = now()`,
    [e.term || k, k, e.meaning, e.examples || [], e.taughtBy || null, em.toSqlVector(vec)],
    null,
  );
  return Boolean(res);
}

// -> [{ term, meaning, examples, similarity }] nearest to this text, by meaning.
async function nearestWords(text, limit = 5) {
  if (!Object.keys(read('slang')).length || !vectorOn() || !(await ensureSchema())) return [];
  const em = require('./kb/embeddings');
  const vec = await em.embed(String(text || '').slice(0, 1000)).catch(() => null);
  if (!vec) return [];
  const res = await require('./kb/db').query(
    `SELECT term, norm_term, meaning, examples, 1 - (embedding <=> $1::vector) AS similarity
       FROM bot_slang WHERE embedding IS NOT NULL
      ORDER BY embedding <=> $1::vector LIMIT $2`,
    [em.toSqlVector(vec), limit],
    { rows: [] },
  );
  return ((res && res.rows) || []).filter((r) => Number(r.similarity) >= MATCH);
}

// Words taught while the database was down, or before it existed: embedded now.
async function syncVectors() {
  if (!vectorOn() || !(await ensureSchema())) return 0;
  const have = await require('./kb/db').query('SELECT norm_term FROM bot_slang WHERE embedding IS NOT NULL', [], { rows: [] });
  const done = new Set(((have && have.rows) || []).map((r) => r.norm_term));
  let n = 0;
  for (const [k, e] of Object.entries(read('slang'))) if (!done.has(k) && (await vectorSave(k, e).catch(() => false))) n++;
  if (n) store.log('learning', `${n} learned word(s) added to the vector store`);
  return n;
}

// ---------------------------------------------------------------- lessons

function approvedLessons() {
  return Object.entries(read('lessons'))
    .filter(([, l]) => l.status === 'approved')
    .map(([id, l]) => ({ id, lesson: l.lesson }));
}
function pendingLessons() {
  return Object.entries(read('lessons'))
    .filter(([, l]) => l.status === 'pending')
    .map(([id, l]) => ({ id, lesson: l.lesson, what: l.what, by: l.by }));
}

function addLesson({ lesson, what, by, status = 'pending' }) {
  const ls = read('lessons');
  const same = Object.entries(ls).find(([, l]) => norm(l.lesson) === norm(lesson) && l.status !== 'rejected');
  if (same) return { id: same[0], ...same[1], duplicate: true };
  const id = nextId('LSN', ls);
  ls[id] = { lesson: String(lesson).trim().slice(0, 400), what: String(what || '').slice(0, 400) || null, by: by || null, status, at: new Date().toISOString() };
  write('lessons');
  store.log('learning', `${id} ${status}: ${ls[id].lesson} (from ${by || '?'})`);
  return { id, ...ls[id] };
}

function decideLesson(id, approve, by, edited = null) {
  const ls = read('lessons');
  const k = String(id || '').toUpperCase();
  const l = ls[k];
  if (!l) return { error: `${k} not found` };
  if (l.status !== 'pending') return { error: `${k} is already ${l.status}`, lesson: l.lesson };
  l.status = approve ? 'approved' : 'rejected';
  if (approve && edited) l.lesson = String(edited).trim().slice(0, 400);
  l.decidedBy = by || null;
  l.decidedAt = new Date().toISOString();
  write('lessons');
  store.log('learning', `${k} ${l.status} by ${by || '?'}: ${l.lesson}`);
  return { id: k, ...l };
}

// ---------------------------------------------------------------- asks

function openAsks() {
  return Object.entries(read('asks'))
    .filter(([, a]) => a.status === 'open')
    .map(([id, a]) => ({ id, term: a.term, message: a.message, from: (a.waiting[0] || {}).name || (a.waiting[0] || {}).phone || null }));
}

const DAY = 24 * 60 * 60 * 1000;
async function sendTo(bot, phone, text, ref = null) {
  if (!bot || !bot.transport) return null;
  try {
    await require('./escalation').ensureWindow(bot.transport, phone, 'Bot has a question for you').catch(() => {});
  } catch (_) {
    /* no window helper: plain text */
  }
  if (ref && bot.sendForApproval) return bot.sendForApproval(phone, text, ref);
  return bot.transport.sendText(phone, text);
}

// A word the agent did not understand -> { known } | { asked, id }.
async function askTeacher(bot, { term, message, phone, chatId, name, stillAsk = false }) {
  const known = meaningOf(term);
  if (known) return { known };
  // Taught already under another spelling or in other words? The agent
  // decides whether one of these is the same word (stillAsk when none is).
  if (!stillAsk) {
    const near = await nearestWords(`${term} — ${message || ''}`, 3).catch(() => []);
    if (near.length) return { possiblySame: near.map((r) => ({ term: r.term, meaning: r.meaning, usedLike: (r.examples || []).slice(-1)[0] || null })) };
  }
  const asks = read('asks');
  const waiter = { phone: store.normPhone(phone), chatId, name: name || null, message: String(message || '').slice(0, 500), at: Date.now() };
  const open = Object.entries(asks).find(([, a]) => a.status === 'open' && norm(a.term) === norm(term));
  if (open) {
    const [id, a] = open;
    if (!a.waiting.some((w) => w.chatId === chatId)) a.waiting.push(waiter);
    write('asks');
    return { asked: true, id, already: true };
  }
  const id = nextId('LRN', asks);
  asks[id] = { term: String(term).trim().slice(0, 80), message: waiter.message, status: 'open', at: Date.now(), waiting: [waiter] };
  write('asks');
  const T = teacher();
  const text =
    `🧠 *${id}* — bot ko ye samajh nahi aaya: *"${asks[id].term}"*\n` +
    `${name || '+' + waiter.phone} ne likha: "${waiter.message}"\n\n` +
    `Iska matlab kya hai? Jawab bhejiye (jaise: "${asks[id].term} matlab …") — bot hamesha ke liye yaad rakhega.`;
  const sent = await sendTo(bot, T.phone, text).catch((e) => {
    store.log('learning', `${id}: could not ask ${T.name}: ${String(e.message || e).slice(0, 80)}`);
    return null;
  });
  store.log('learning', `${id}: asked ${T.name} what "${asks[id].term}" means (from ${name || waiter.phone})`);
  return { asked: true, id, reached: Boolean(sent) };
}

// The teacher's answer to an ask: kept, the people waiting told, their
// message read again with the meaning known. -> { term, meaning, told }
async function answerAsk(bot, idOrTerm, meaning, by) {
  const asks = read('asks');
  const key = String(idOrTerm || '');
  const entry =
    Object.entries(asks).find(([id, a]) => id === key.toUpperCase() && a.status === 'open') ||
    Object.entries(asks).find(([, a]) => a.status === 'open' && norm(a.term) === norm(key));
  if (!entry) return { error: `no open question for "${key}"`, open: openAsks() };
  const [id, a] = entry;
  teachSlang(a.term, meaning, by, a.message);
  a.status = 'answered';
  a.meaning = String(meaning).trim();
  a.answeredAt = Date.now();
  write('asks');
  let told = 0;
  for (const w of a.waiting) {
    if (Date.now() - w.at > 3 * DAY) continue;
    try {
      const t = require('./lang').for(w.chatId);
      await bot.transport.sendText(w.phone, t(`Got it — "${a.term}" means ${a.meaning}. Here is your answer:`, `Samajh gaya — "${a.term}" matlab ${a.meaning}. Aapke message ka jawab:`));
      told++;
      // Their message again, now that the word is known.
      if (bot.handleMessage && w.message)
        await bot.handleMessage({ from: w.phone, chatId: w.chatId, body: w.message, mediaType: 'text', isGroup: false, id: null, _relearn: id, profileName: w.name || '' });
    } catch (e) {
      store.log('learning', `${id}: could not answer ${w.phone} again: ${String(e.message || e).slice(0, 80)}`);
    }
  }
  return { id, term: a.term, meaning: a.meaning, told };
}

// A mistake the agent was told about -> a lesson Shubham approves.
async function proposeLesson(bot, { lesson, what, phone, name }) {
  const l = addLesson({ lesson, what, by: name || store.normPhone(phone) });
  if (l.duplicate) return { id: l.id, status: l.status, duplicate: true };
  const T = teacher();
  const text =
    `🧠 *${l.id}* — bot se galti hui, ye seekh lena chahiye?\n` +
    `Kya hua: ${l.what || '-'}${name ? ` (${name})` : ''}\n` +
    `Seekh: *${l.lesson}*\n\n` +
    `Approve karein to bot isse hamesha follow karega.`;
  await sendTo(bot, T.phone, text, l.id).catch((e) => store.log('learning', `${l.id}: could not send to ${T.name}: ${String(e.message || e).slice(0, 80)}`));
  return { id: l.id, status: 'pending' };
}

// A tap on the lesson's Approve / Reject buttons ("OK LSN-3" / "NO LSN-3" —
// the id is ours, set on the button). -> reply text, or null when not one.
function buttonDecision(m) {
  const b = String((m && m.buttonId) || '');
  const [verb, id] = b.split(' ');
  if (!/^LSN-\d+$/i.test(String(id || '')) || !isTeacher(m.from)) return null;
  const r = decideLesson(id, verb.toUpperCase() === 'OK', teacher().name);
  if (r.error) return r.error;
  return r.status === 'approved' ? `✅ ${r.id} approved — bot ab ye follow karega: ${r.lesson}` : `❌ ${r.id} rejected — bot ye nahi seekhega.`;
}

// ---------------------------------------------------------------- for the agents

// What the agent should know before reading this message: the learned words
// in it, and every approved lesson. '' when there is nothing.
let synced = false;
async function promptBlock(text) {
  if (!synced) {
    synced = true;
    syncVectors().catch(() => 0);
  }
  // By meaning from the vector store, and by exact word from the folder (what
  // the store has not embedded yet, or when it cannot be reached).
  const near = await nearestWords(text).catch(() => []);
  const byTerm = new Map();
  for (const r of near) byTerm.set(r.norm_term, { term: r.term, meaning: r.meaning, examples: r.examples || [] });
  for (const w of wordsIn(text)) if (!byTerm.has(w.term)) byTerm.set(w.term, { term: w.term, meaning: w.meaning, examples: (read('slang')[w.term] || {}).examples || [] });
  const words = [...byTerm.entries()];
  for (const [k] of words) {
    const e = read('slang')[k];
    if (e) e.uses = (e.uses || 0) + 1;
  }
  if (words.length) {
    write('slang');
    require('./kb/db')
      .query('UPDATE bot_slang SET uses = uses + 1, last_used_at = now() WHERE norm_term = ANY($1)', [words.map(([k]) => k)])
      .catch(() => null);
  }
  const lessons = approvedLessons().slice(-30);
  const parts = [];
  if (words.length)
    parts.push(
      'Words taught to the bot that may be in this message (spelling may differ — use the meaning when it fits): ' +
        words.map(([, w]) => `"${w.term}" = ${w.meaning}${w.examples.length ? ` (used like: "${w.examples[w.examples.length - 1]}")` : ''}`).join('; ') +
        '.',
    );
  if (lessons.length) parts.push('Lessons from past mistakes — always follow: ' + lessons.map((l) => l.lesson).join(' | '));
  return parts.length ? `[Learned: ${parts.join(' ')}]\n` : '';
}

// For the teacher's own conversation: what is waiting for him.
function teacherNote() {
  const asks = openAsks();
  const lessons = pendingLessons();
  const s = read('slang');
  return (
    `[This is ${teacher().name}, who teaches the bot. Use teach_bot / answer_learning_question / decide_lesson for what he teaches or decides.` +
    (asks.length ? ` Words waiting for his meaning: ${asks.map((a) => `${a.id} "${a.term}"`).join(', ')}.` : '') +
    (lessons.length ? ` Lessons waiting for his approval: ${lessons.map((l) => `${l.id} "${l.lesson}"`).join(', ')}.` : '') +
    ` The bot knows ${Object.keys(s).length} word(s) and ${approvedLessons().length} lesson(s).]\n`
  );
}

function status() {
  return { teacher: teacher(), words: read('slang'), lessons: read('lessons'), openQuestions: openAsks() };
}

function _reset() {
  for (const k of Object.keys(cache)) delete cache[k];
}

module.exports = {
  DIR,
  teacher,
  isTeacher,
  meaningOf,
  wordsIn,
  teachSlang,
  forget,
  nearestWords,
  syncVectors,
  approvedLessons,
  pendingLessons,
  addLesson,
  decideLesson,
  openAsks,
  askTeacher,
  answerAsk,
  proposeLesson,
  buttonDecision,
  promptBlock,
  teacherNote,
  status,
  _reset,
};
