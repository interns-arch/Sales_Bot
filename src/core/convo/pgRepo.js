'use strict';
// Where the conversation engine keeps its rows (migrations/011). `query` is
// core/kb/db.query, which never throws and answers `fallback` when the database cannot.
const fs = require('fs');
const path = require('path');

const THREAD = `id, chat_key, chat_type, customer_id, customer_name, owner_phone, owner_name, status,
  started_at, last_at, message_count, summary, parts, unresolved, pending_bot, participants`;

const num = (v) => (v == null ? null : Number(v));
const threadOf = (r) => (r ? { ...r, id: Number(r.id), customer_id: num(r.customer_id), started_at: new Date(r.started_at).getTime(), last_at: new Date(r.last_at).getTime() } : null);
const messageOf = (r) => (r ? { ...r, customer_id: num(r.customer_id), thread_id: num(r.thread_id), at: new Date(r.at).getTime() } : null);

function create(query) {
  let ready = false;
  const rows = (res) => (res && res.rows) || [];
  return {
    async ensure() {
      if (ready) return true;
      const sql = fs.readFileSync(path.join(__dirname, '../../../migrations/011_conversation_engine.sql'), 'utf8');
      ready = Boolean(await query(sql, undefined, null));
      return ready;
    },
    // -> true when this message is new.
    async insertMessage(m) {
      const res = await query(
        `INSERT INTO bot_conv_messages (msg_key, msg_id, chat_key, chat_type, group_id, customer_id, at, dir, sender_phone, sender_name, sender_kind, kind, text, is_caption, quoted_id, mentions, delivery)
         VALUES ($1,$2,$3,$4,$5,$6,to_timestamp($7 / 1000.0),$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
         ON CONFLICT (msg_key) DO NOTHING`,
        [m.msg_key, m.msg_id, m.chat_key, m.chat_type, m.group_id, m.customer_id, m.at, m.dir, m.sender_phone, m.sender_name, m.sender_kind, m.kind, m.text, m.is_caption, m.quoted_id, JSON.stringify(m.mentions || []), m.delivery],
        null,
      );
      return Boolean(res && res.rowCount);
    },
    async setMessageThread(key, id) {
      await query('UPDATE bot_conv_messages SET thread_id = $2 WHERE msg_key = $1', [key, id], null);
    },
    async threadOfMessage(chatKey, msgId) {
      const res = await query('SELECT thread_id FROM bot_conv_messages WHERE chat_key = $1 AND msg_id = $2 AND thread_id IS NOT NULL LIMIT 1', [chatKey, msgId], null);
      return num((rows(res)[0] || {}).thread_id);
    },
    async thread(id) {
      const res = await query(`SELECT ${THREAD} FROM bot_conv_threads WHERE id = $1`, [id], null);
      return threadOf(rows(res)[0]);
    },
    async recentThreads(chatKey, limit = 20) {
      const res = await query(`SELECT ${THREAD} FROM bot_conv_threads WHERE chat_key = $1 ORDER BY last_at DESC, id DESC LIMIT $2`, [chatKey, limit], null);
      return rows(res).map(threadOf);
    },
    async customerThreads(customerId, limit = 20) {
      const res = await query(`SELECT ${THREAD} FROM bot_conv_threads WHERE customer_id = $1 ORDER BY last_at DESC, id DESC LIMIT $2`, [customerId, limit], null);
      return rows(res).map(threadOf);
    },
    async createThread(t) {
      const res = await query(
        `INSERT INTO bot_conv_threads (chat_key, chat_type, customer_id, customer_name, owner_phone, owner_name, started_at, last_at)
         VALUES ($1,$2,$3,$4,$5,$6,to_timestamp($7 / 1000.0),to_timestamp($7 / 1000.0)) RETURNING ${THREAD}`,
        [t.chat_key, t.chat_type, t.customer_id, t.customer_name, t.owner_phone, t.owner_name, t.started_at],
        null,
      );
      return threadOf(rows(res)[0]);
    },
    async saveThread(t) {
      await query(
        `UPDATE bot_conv_threads SET customer_id = $2, customer_name = $3, last_at = to_timestamp($4 / 1000.0), message_count = $5, summary = $6, parts = $7, unresolved = $8, pending_bot = $9, participants = $10 WHERE id = $1`,
        [t.id, t.customer_id, t.customer_name, t.last_at, t.message_count, t.summary, JSON.stringify(t.parts), JSON.stringify(t.unresolved), t.pending_bot ? JSON.stringify(t.pending_bot) : null, JSON.stringify(t.participants)],
        null,
      );
    },
    // Newest `limit`, oldest first.
    async chatMessages(chatKey, limit = 30) {
      const res = await query('SELECT * FROM (SELECT * FROM bot_conv_messages WHERE chat_key = $1 ORDER BY at DESC, msg_key DESC LIMIT $2) x ORDER BY at, msg_key', [chatKey, limit], null);
      return rows(res).map(messageOf);
    },
    async threadMessages(id, limit = 30) {
      const res = await query('SELECT * FROM (SELECT * FROM bot_conv_messages WHERE thread_id = $1 ORDER BY at DESC, msg_key DESC LIMIT $2) x ORDER BY at, msg_key', [id, limit], null);
      return rows(res).map(messageOf);
    },
  };
}

module.exports = { create };
