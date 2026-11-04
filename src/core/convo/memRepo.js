'use strict';
// The same store in memory, for tests: no database, nothing real touched.
function create() {
  const messages = new Map();
  const threads = new Map();
  const insights = new Map();
  let nextId = 1;
  const copy = (x) => (x ? JSON.parse(JSON.stringify(x)) : null);
  const ordered = (list) => list.slice().sort((a, b) => a.at - b.at || String(a.msg_key).localeCompare(String(b.msg_key)));
  const latest = (list) => list.slice().sort((a, b) => b.last_at - a.last_at || b.id - a.id);
  return {
    async ensure() {
      return true;
    },
    async insertMessage(m) {
      if (messages.has(m.msg_key)) return false;
      messages.set(m.msg_key, { ...copy(m), thread_id: null });
      return true;
    },
    async setMessageThread(key, id) {
      if (messages.has(key)) messages.get(key).thread_id = id;
    },
    async threadOfMessage(chatKey, msgId) {
      const hit = [...messages.values()].find((m) => m.chat_key === chatKey && m.msg_id === msgId && m.thread_id != null);
      return hit ? hit.thread_id : null;
    },
    async thread(id) {
      return copy(threads.get(id));
    },
    async recentThreads(chatKey, limit = 20) {
      return latest([...threads.values()].filter((t) => t.chat_key === chatKey)).slice(0, limit).map(copy);
    },
    async customerThreads(customerId, limit = 20) {
      return latest([...threads.values()].filter((t) => t.customer_id === customerId)).slice(0, limit).map(copy);
    },
    async createThread(t) {
      const row = { status: 'open', message_count: 0, summary: '', parts: [], unresolved: [], pending_bot: null, participants: {}, ...copy(t), id: nextId++, last_at: t.started_at };
      threads.set(row.id, row);
      return copy(row);
    },
    async saveThread(t) {
      threads.set(t.id, copy(t));
    },
    async messageById(chatKey, msgId) {
      return copy([...messages.values()].find((m) => m.chat_key === chatKey && m.msg_id === msgId));
    },
    async insertInsight(i) {
      if (!insights.has(i.msg_key)) insights.set(i.msg_key, copy(i));
    },
    async chatMessages(chatKey, limit = 30) {
      return ordered([...messages.values()].filter((m) => m.chat_key === chatKey)).slice(-limit).map(copy);
    },
    async threadMessages(id, limit = 30) {
      return ordered([...messages.values()].filter((m) => m.thread_id === id)).slice(-limit).map(copy);
    },
    _messages: messages,
    _threads: threads,
    _insights: insights,
  };
}

module.exports = { create };
