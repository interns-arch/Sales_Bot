'use strict';
// The same store in memory, for tests: no database, nothing real touched.
function create() {
  const messages = new Map();
  const threads = new Map();
  const insights = new Map();
  const tasks = new Map();
  const links = new Map();
  let nextTask = 1;
  const memory = new Map();
  const partSearches = [];
  const handover = new Map();
  const orderChecks = [];
  const docLinks = [];
  const decisions = new Map();
  const promises = [];
  const held = [];
  const lossCases = new Map();
  const lossEvents = [];
  const handoverEvents = [];
  const discussions = new Map();
  let nextFact = 1;
  const factKey = (f) => [f.customer_id, f.kind, f.key].join('|');
  const dot = (a, b) => a.reduce((s, x, i) => s + x * b[i], 0);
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
    async rememberFact(f) {
      const k = factKey(f);
      const was = memory.get(k);
      if (!was) {
        memory.set(k, { id: nextFact++, customer_id: f.customer_id, kind: f.kind, key: f.key, value: copy(f.value) || {}, evidence_count: 1, first_at: f.at, last_at: f.at, sources: [copy(f.source)], status: 'active', corrected_by: null, corrected_at: null, correction_note: null });
      } else if (was.status === 'active') {
        was.evidence_count++;
        was.last_at = Math.max(was.last_at, f.at);
        was.sources = [...was.sources, copy(f.source)].slice(-(f.sourcesMax || 10));
      }
    },
    async correctFact(f) {
      const was = memory.get(factKey(f));
      if (!was) return false;
      Object.assign(was, { status: 'corrected', corrected_by: f.by, corrected_at: f.at, correction_note: f.note });
      return true;
    },
    async customerFacts(customerId) {
      return [...memory.values()].filter((x) => x.customer_id === customerId).sort((a, b) => b.last_at - a.last_at).map(copy);
    },
    async threadsToIndex(limit, quietBefore) {
      return [...threads.values()].filter((t) => t.customer_id && t.summary && t.last_at < quietBefore && (!discussions.has(t.id) || discussions.get(t.id).last_at < t.last_at)).slice(0, limit).map(copy);
    },
    async saveDiscussion(d) {
      discussions.set(d.thread_id, copy(d));
    },
    async nearDiscussions(customerId, vector, limit) {
      const v = JSON.parse(vector);
      return [...discussions.values()].filter((d) => d.customer_id === customerId).map((d) => ({ thread_id: d.thread_id, summary: d.summary, last_at: d.last_at, similarity: dot(v, JSON.parse(d.vector)) })).sort((a, b) => b.similarity - a.similarity).slice(0, limit);
    },
    async insertPartSearch(s) {
      if (partSearches.some((x) => x.msg_key === s.msg_key && x.asked === s.asked)) return;
      partSearches.push({ id: partSearches.length + 1, ...copy(s), bot_shown: null, verdict: null, answered_at: null });
    },
    async openPartSearches(chatKey, since) {
      return partSearches.filter((x) => x.chat_key === chatKey && x.verdict === null && x.at >= since).map(copy);
    },
    async settlePartSearch(s) {
      const x = partSearches.find((p) => p.id === s.id && p.verdict === null);
      if (x) Object.assign(x, { bot_shown: copy(s.shown), verdict: s.verdict, answered_at: s.at });
    },
    async partSearches(chatKey) {
      return partSearches.filter((x) => x.chat_key === chatKey).map(copy);
    },
    async handoverState(scope) {
      return handover.has(scope) ? copy(handover.get(scope)) : null;
    },
    async handoverStates(chatKey) {
      return [...handover.values()].filter((s) => s.chat_key === chatKey).map(copy);
    },
    async handoverWaiting(quietBefore) {
      return [...handover.values()].filter((s) => s.state === 'staff_engaged' && s.last_at < quietBefore && s.pending.length).map(copy);
    },
    async saveHandoverState(s) {
      handover.set(s.scope_key, copy(s));
    },
    async insertHandoverEvent(e) {
      if (!handoverEvents.some((x) => x.msg_key === e.msg_key && x.event === e.event)) handoverEvents.push(copy(e));
    },
    async insertOrderCheck(c) {
      if (orderChecks.some((x) => x.msg_key === c.msg_key && x.kind === c.kind)) return;
      orderChecks.push({ id: orderChecks.length + 1, said: null, verdict: null, answered_at: null, ...copy(c) });
    },
    async recentOrderChecks(chatKey, limit = 3) {
      return orderChecks.filter((x) => x.chat_key === chatKey && x.kind === 'asked' && x.result === 'found').sort((a, b) => b.at - a.at).slice(0, limit).map(copy);
    },
    async openOrderChecks(chatKey, since) {
      return orderChecks.filter((x) => x.chat_key === chatKey && x.kind === 'asked' && x.verdict === null && x.at >= since).map(copy);
    },
    async settleOrderCheck(c) {
      const x = orderChecks.find((o) => o.id === c.id && o.verdict === null);
      if (x) Object.assign(x, { said: c.said, verdict: c.verdict, answered_at: c.at });
    },
    async lossCase(orderId) {
      return lossCases.has(orderId) ? copy(lossCases.get(orderId)) : null;
    },
    async saveLossCase(c) {
      lossCases.set(c.order_id, copy(c));
      return c;
    },
    async insertLossEvent(e) {
      if (!lossEvents.some((x) => x.dedupe_key === e.dedupe_key)) lossEvents.push(copy(e));
    },
    async insertPromise(p) {
      if (!promises.some((x) => x.msg_key === p.msg_key)) promises.push(copy({ ...p, id: promises.length + 1, attempts: 0, done_at: null, outcome: null }));
      return p;
    },
    async openPromise(chatKey) {
      const hit = promises.find((x) => x.chat_key === chatKey && x.done_at == null);
      return hit ? copy(hit) : null;
    },
    async promisesDue(now) {
      return promises.filter((x) => x.done_at == null && x.next_at <= now).map(copy);
    },
    async bumpPromise(id, attempts, nextAt) {
      const p = promises.find((x) => x.id === id);
      if (p) Object.assign(p, { attempts, next_at: nextAt });
    },
    async finishPromise(id, outcome, at) {
      const p = promises.find((x) => x.id === id);
      if (p && p.done_at == null) Object.assign(p, { done_at: at, outcome });
    },
    _promises: () => promises.map(copy),
    async insertDecision(d) {
      if (!decisions.has(d.msg_key)) decisions.set(d.msg_key, copy({ ...d, bot_spoke_at: null }));
      return d;
    },
    async settleDecisions(chatKey, since, at) {
      let n = 0;
      for (const d of decisions.values()) {
        if (d.chat_key === chatKey && d.bot_spoke_at == null && d.at >= since && d.at <= at) {
          d.bot_spoke_at = at;
          n++;
        }
      }
      return n;
    },
    async holdMessage(h) {
      if (!held.some((x) => x.msg_id === h.msg_id)) held.push(copy({ ...h, id: held.length + 1, done_at: null, outcome: null }));
      return true;
    },
    async heldWaiting(before) {
      return held.filter((h) => h.done_at == null && h.at < before).map(copy);
    },
    async finishHeld(id, outcome, at) {
      const h = held.find((x) => x.id === id);
      if (h && h.done_at == null) Object.assign(h, { done_at: at, outcome });
    },
    _decisions: () => [...decisions.values()].map(copy),
    _held: () => held.map(copy),
    async insertDocLink(d) {
      if (!docLinks.some((x) => x.msg_key === d.msg_key)) docLinks.push(copy(d));
      return d;
    },
    async docLinksFor(chatKey) {
      return docLinks.filter((x) => x.chat_key === chatKey).map(copy);
    },
    async docElsewhere(orderId, chatKey) {
      return docLinks.some((x) => x.order_id === orderId && x.chat_key !== chatKey && x.doc_type !== 'bill');
    },
    async openTasks(chatKey, limit = 30) {
      return latest([...tasks.values()].filter((t) => t.chat_key === chatKey && t.status === 'open')).slice(0, limit).map(copy);
    },
    async customerTasks(customerId, limit = 20) {
      return latest([...tasks.values()].filter((t) => t.customer_id === customerId)).slice(0, limit).map(copy);
    },
    async task(id) {
      return copy(tasks.get(id));
    },
    async taskOfMessage(chatKey, msgId) {
      const m = [...messages.values()].find((x) => x.chat_key === chatKey && x.msg_id === msgId);
      const l = m && links.get(m.msg_key);
      return l && l.task_id ? copy(tasks.get(l.task_id)) : null;
    },
    async createTask(t) {
      const row = { status: 'open', message_count: 0, facts: [], asked: null, stage: null, order_ref: null, ...copy(t), id: nextTask++, last_at: t.created_at };
      tasks.set(row.id, row);
      return copy(row);
    },
    async saveTask(t) {
      tasks.set(t.id, copy(t));
    },
    async insertTaskLink(l) {
      if (!links.has(l.msg_key)) links.set(l.msg_key, copy(l));
    },
    async taskLink(msgKey) {
      return copy(links.get(msgKey));
    },
    async memberRoles(chatKey) {
      const out = new Map();
      for (const m of ordered([...messages.values()].filter((x) => x.chat_key === chatKey && x.sender_phone))) {
        const i = insights.get(m.msg_key);
        if (i) out.set(m.sender_phone, { phone: m.sender_phone, name: m.sender_name, role: i.sender_role });
      }
      return [...out.values()];
    },
    async recentInsights(chatKey, limit = 30) {
      return [...insights.values()].filter((i) => i.chat_key === chatKey).sort((a, b) => b.at - a.at).slice(0, limit).map(copy);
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
    _tasks: tasks,
    _memory: memory,
    _partSearches: partSearches,
    _handover: handover,
    _orderChecks: orderChecks,
    _lossCases: lossCases,
    _docLinks: docLinks,
    _lossEvents: lossEvents,
    _handoverEvents: handoverEvents,
    _links: links,
  };
}

module.exports = { create };
