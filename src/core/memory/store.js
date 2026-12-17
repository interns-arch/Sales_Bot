'use strict';
// WHERE THE LONG MEMORY IS KEPT (founder, 17 Dec: episodic + semantic memory, "makesure without deleting any data").
//
// Postgres when it is there (the bot's own database, next to bot_chat_messages), else files in DATA_DIR/memory —
// tests, and a machine with no database. Only new tables / files: nothing that exists is changed or removed, and
// nothing in here is ever deleted — a profile change is a new version, the old one kept.
//
//   bot_episodes                 one row per finished conversation (a session of one chat)
//   bot_memory_marks             per chat: up to when its messages are in episodes
//   bot_customer_profiles        per chat: the profile now (JSON)
//   bot_customer_profile_history every profile ever written, with who and why
const fs = require('fs');
const path = require('path');
const config = require('../../config');

const db = () => require('../kb/db');
const usePg = () => db().configured();
let ready = false;

async function ensure() {
  if (ready) return true;
  const dim = (config.kb && config.kb.embeddingDim) || 768;
  const r = await db().query(
    `CREATE TABLE IF NOT EXISTS bot_episodes (
       id          bigserial PRIMARY KEY,
       chat_key    text NOT NULL,
       is_group    boolean NOT NULL DEFAULT false,
       started_at  timestamptz NOT NULL,
       ended_at    timestamptz NOT NULL,
       messages    int NOT NULL,
       summary     text NOT NULL,
       outcome     text,
       parts       text[] NOT NULL DEFAULT '{}',
       cars        text[] NOT NULL DEFAULT '{}',
       orders      text[] NOT NULL DEFAULT '{}',
       open_items  text,
       source      text NOT NULL DEFAULT 'live',
       created_at  timestamptz NOT NULL DEFAULT now(),
       UNIQUE (chat_key, started_at)
     );
     CREATE INDEX IF NOT EXISTS bot_episodes_chat ON bot_episodes (chat_key, ended_at DESC);
     CREATE TABLE IF NOT EXISTS bot_memory_marks (chat_key text PRIMARY KEY, done_through timestamptz NOT NULL, updated_at timestamptz NOT NULL DEFAULT now());
     CREATE TABLE IF NOT EXISTS bot_customer_profiles (chat_key text PRIMARY KEY, profile jsonb NOT NULL, locked text[] NOT NULL DEFAULT '{}', updated_at timestamptz NOT NULL DEFAULT now(), updated_by text);
     CREATE TABLE IF NOT EXISTS bot_customer_profile_history (id bigserial PRIMARY KEY, chat_key text NOT NULL, profile jsonb NOT NULL, locked text[] NOT NULL DEFAULT '{}', at timestamptz NOT NULL DEFAULT now(), by text, why text);
     CREATE INDEX IF NOT EXISTS bot_customer_profile_history_chat ON bot_customer_profile_history (chat_key, at DESC);`,
    undefined,
  );
  if (!r) return false;
  // The embedding column only where pgvector is there (it is, for the knowledge base); recall by meaning needs it.
  await db().query(`ALTER TABLE bot_episodes ADD COLUMN IF NOT EXISTS embedding vector(${dim})`, undefined);
  ready = true;
  return true;
}

// ------------------------------------------------------------------ files (no database)
const dir = () => path.join(config.dataDir, 'memory');
function readJson(f, d) {
  try {
    return JSON.parse(fs.readFileSync(path.join(dir(), f), 'utf8'));
  } catch (_) {
    return d;
  }
}
function writeJson(f, v) {
  fs.mkdirSync(dir(), { recursive: true });
  const p = path.join(dir(), f);
  fs.writeFileSync(p + '.tmp', JSON.stringify(v));
  fs.renameSync(p + '.tmp', p);
}
function appendJsonl(f, v) {
  fs.mkdirSync(dir(), { recursive: true });
  fs.appendFileSync(path.join(dir(), f), JSON.stringify(v) + '\n');
}
function readJsonl(f) {
  try {
    return fs
      .readFileSync(path.join(dir(), f), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l));
  } catch (_) {
    return [];
  }
}

// ------------------------------------------------------------------ episodes
const rowOut = (x) => ({
  id: x.id != null ? Number(x.id) : null,
  chatKey: x.chat_key,
  isGroup: Boolean(x.is_group),
  startedAt: new Date(x.started_at).toISOString(),
  endedAt: new Date(x.ended_at).toISOString(),
  messages: Number(x.messages),
  summary: x.summary,
  outcome: x.outcome || null,
  parts: x.parts || [],
  cars: x.cars || [],
  orders: x.orders || [],
  open: x.open_items || null,
  source: x.source || 'live',
  score: x.score != null ? Number(x.score) : undefined,
});

// -> true when kept (false: the same episode was there already)
async function addEpisode(ep, embedding = null) {
  const row = {
    chat_key: ep.chatKey,
    is_group: Boolean(ep.isGroup),
    started_at: ep.startedAt,
    ended_at: ep.endedAt,
    messages: ep.messages,
    summary: ep.summary,
    outcome: ep.outcome || null,
    parts: ep.parts || [],
    cars: ep.cars || [],
    orders: ep.orders || [],
    open_items: ep.open || null,
    source: ep.source || 'live',
  };
  if (usePg() && (await ensure())) {
    const vec = embedding && embedding.length ? require('../kb/embeddings').toSqlVector(embedding) : null;
    const r = await db().query(
      `INSERT INTO bot_episodes (chat_key, is_group, started_at, ended_at, messages, summary, outcome, parts, cars, orders, open_items, source, embedding)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) ON CONFLICT (chat_key, started_at) DO NOTHING`,
      [row.chat_key, row.is_group, row.started_at, row.ended_at, row.messages, row.summary, row.outcome, row.parts, row.cars, row.orders, row.open_items, row.source, vec],
    );
    return Boolean(r && r.rowCount);
  }
  const all = readJsonl('episodes.jsonl');
  if (all.some((x) => x.chat_key === row.chat_key && x.started_at === row.started_at)) return false;
  appendJsonl('episodes.jsonl', { ...row, id: all.length + 1, embedding: embedding || null, created_at: new Date().toISOString() });
  return true;
}

async function recentEpisodes(chatKey, n = 5) {
  if (usePg() && (await ensure())) {
    const r = await db().query('SELECT * FROM bot_episodes WHERE chat_key = $1 ORDER BY ended_at DESC LIMIT $2', [chatKey, n]);
    return r ? r.rows.map(rowOut) : [];
  }
  return readJsonl('episodes.jsonl')
    .filter((x) => x.chat_key === chatKey)
    .sort((a, b) => Date.parse(b.ended_at) - Date.parse(a.ended_at))
    .slice(0, n)
    .map(rowOut);
}

// The episodes of this chat closest in meaning to `vec`, leaving out ids already shown.
async function similarEpisodes(chatKey, vec, n = 3, notIds = []) {
  if (!vec || !vec.length) return [];
  if (usePg() && (await ensure())) {
    const r = await db().query(
      `SELECT *, 1 - (embedding <=> $2::vector) AS score FROM bot_episodes
        WHERE chat_key = $1 AND embedding IS NOT NULL AND NOT (id = ANY($3::bigint[]))
        ORDER BY embedding <=> $2::vector LIMIT $4`,
      [chatKey, require('../kb/embeddings').toSqlVector(vec), notIds, n],
    );
    return r ? r.rows.map(rowOut) : [];
  }
  const cos = require('../kb/embeddings').cosine;
  return readJsonl('episodes.jsonl')
    .filter((x) => x.chat_key === chatKey && x.embedding && !notIds.includes(x.id))
    .map((x) => ({ ...x, score: cos(vec, x.embedding) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, n)
    .map(rowOut);
}

async function firstEpisodeStart(chatKey) {
  if (usePg() && (await ensure())) {
    const r = await db().query('SELECT min(started_at) s FROM bot_episodes WHERE chat_key = $1', [chatKey]);
    return r && r.rows[0] && r.rows[0].s ? new Date(r.rows[0].s).toISOString() : null;
  }
  const l = readJsonl('episodes.jsonl').filter((x) => x.chat_key === chatKey).map((x) => x.started_at).sort();
  return l[0] || null;
}

async function countEpisodes(chatKey) {
  if (usePg() && (await ensure())) {
    const r = await db().query('SELECT count(*) n FROM bot_episodes WHERE chat_key = $1', [chatKey]);
    return r ? Number(r.rows[0].n) : 0;
  }
  return readJsonl('episodes.jsonl').filter((x) => x.chat_key === chatKey).length;
}

// ------------------------------------------------------------------ marks
async function markOf(chatKey) {
  if (usePg() && (await ensure())) {
    const r = await db().query('SELECT done_through FROM bot_memory_marks WHERE chat_key = $1', [chatKey]);
    return r && r.rows[0] ? new Date(r.rows[0].done_through).toISOString() : null;
  }
  return readJson('marks.json', {})[chatKey] || null;
}
async function setMark(chatKey, iso) {
  if (usePg() && (await ensure())) {
    await db().query(
      `INSERT INTO bot_memory_marks (chat_key, done_through) VALUES ($1, $2)
       ON CONFLICT (chat_key) DO UPDATE SET done_through = GREATEST(bot_memory_marks.done_through, EXCLUDED.done_through), updated_at = now()`,
      [chatKey, iso],
    );
    return;
  }
  const m = readJson('marks.json', {});
  if (!m[chatKey] || Date.parse(iso) > Date.parse(m[chatKey])) m[chatKey] = iso;
  writeJson('marks.json', m);
}

// ------------------------------------------------------------------ profiles
async function getProfile(chatKey) {
  if (usePg() && (await ensure())) {
    const r = await db().query('SELECT profile, locked, updated_at, updated_by FROM bot_customer_profiles WHERE chat_key = $1', [chatKey]);
    const x = r && r.rows[0];
    return x ? { profile: x.profile || {}, locked: x.locked || [], updatedAt: new Date(x.updated_at).toISOString(), updatedBy: x.updated_by || null } : null;
  }
  return readJson('profiles.json', {})[chatKey] || null;
}
// Writes the profile now AND a history row: the old one is never lost.
async function putProfile(chatKey, profile, locked, by, why) {
  const at = new Date().toISOString();
  if (usePg() && (await ensure())) {
    await db().query(
      `INSERT INTO bot_customer_profiles (chat_key, profile, locked, updated_at, updated_by) VALUES ($1, $2, $3, now(), $4)
       ON CONFLICT (chat_key) DO UPDATE SET profile = EXCLUDED.profile, locked = EXCLUDED.locked, updated_at = now(), updated_by = EXCLUDED.updated_by`,
      [chatKey, JSON.stringify(profile), locked, by],
    );
    await db().query('INSERT INTO bot_customer_profile_history (chat_key, profile, locked, by, why) VALUES ($1, $2, $3, $4, $5)', [chatKey, JSON.stringify(profile), locked, by, why || null]);
    return { profile, locked, updatedAt: at, updatedBy: by };
  }
  const all = readJson('profiles.json', {});
  all[chatKey] = { profile, locked, updatedAt: at, updatedBy: by };
  writeJson('profiles.json', all);
  appendJsonl('profile-history.jsonl', { chat_key: chatKey, profile, locked, at, by, why: why || null });
  return all[chatKey];
}
async function profileHistory(chatKey, n = 20) {
  if (usePg() && (await ensure())) {
    const r = await db().query('SELECT profile, locked, at, by, why FROM bot_customer_profile_history WHERE chat_key = $1 ORDER BY at DESC LIMIT $2', [chatKey, n]);
    return r ? r.rows.map((x) => ({ profile: x.profile, locked: x.locked || [], at: new Date(x.at).toISOString(), by: x.by, why: x.why })) : [];
  }
  return readJsonl('profile-history.jsonl')
    .filter((x) => x.chat_key === chatKey)
    .reverse()
    .slice(0, n);
}

// ------------------------------------------------------------------ the messages episodes are made from
// From bot_chat_messages (every message since day one, chatLog), else the chat log file.
async function messagesAfter(chatKey, afterIso, limit = 800) {
  if (usePg() && (await require('../chatLog')._ensureTable().catch(() => false))) {
    const r = await db().query(
      `SELECT e FROM bot_chat_messages WHERE chat_key = $1 AND at > $2 AND dir <> 'note' ORDER BY at ASC LIMIT $3`,
      [chatKey, afterIso || '1970-01-01T00:00:00Z', limit],
    );
    return r ? r.rows.map((x) => x.e) : [];
  }
  const after = Date.parse(afterIso || 0) || 0;
  return (await require('../chatLog').historyMessages(chatKey, { limit: 5000 })).filter((e) => e.dir !== 'note' && Date.parse(e.at) > after).slice(0, limit);
}

// Chats with messages since `sinceIso` whose last message is older than `quietIso`: their talk may be over.
async function quietChats(sinceIso, quietIso, limit = 200) {
  if (usePg() && (await require('../chatLog')._ensureTable().catch(() => false))) {
    const r = await db().query(
      `SELECT chat_key, max(at) last_at, bool_or(coalesce((e->>'group')::boolean, false)) grp FROM bot_chat_messages
        WHERE at > $1 AND dir <> 'note' GROUP BY chat_key HAVING max(at) < $2 ORDER BY max(at) DESC LIMIT $3`,
      [sinceIso, quietIso, limit],
    );
    return r ? r.rows.map((x) => ({ chatKey: x.chat_key, lastAt: new Date(x.last_at).toISOString(), group: Boolean(x.grp) })) : [];
  }
  const since = Date.parse(sinceIso);
  const quiet = Date.parse(quietIso);
  return (await require('../chatLog').historyChats({ limit: 5000 }))
    .filter((c) => Date.parse(c.at) > since && Date.parse(c.at) < quiet)
    .slice(0, limit)
    .map((c) => ({ chatKey: c.key, lastAt: c.at, group: c.group }));
}

module.exports = { usePg, ensure, addEpisode, recentEpisodes, similarEpisodes, countEpisodes, firstEpisodeStart, markOf, setMark, getProfile, putProfile, profileHistory, messagesAfter, quietChats, _reset: () => (ready = false) };
