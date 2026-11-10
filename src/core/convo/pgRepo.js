'use strict';
// Where the conversation engine keeps its rows (migrations/011). `query` is
// core/kb/db.query, which never throws and answers `fallback` when the database cannot.
const fs = require('fs');
const path = require('path');

const THREAD = `id, chat_key, chat_type, customer_id, customer_name, owner_phone, owner_name, status,
  started_at, last_at, message_count, summary, parts, unresolved, pending_bot, participants`;

const num = (v) => (v == null ? null : Number(v));
const threadOf = (r) => (r ? { ...r, id: Number(r.id), customer_id: num(r.customer_id), started_at: new Date(r.started_at).getTime(), last_at: new Date(r.last_at).getTime() } : null);
const taskOf = (r) => (r ? { ...r, id: Number(r.id), thread_id: num(r.thread_id), customer_id: num(r.customer_id), created_at: new Date(r.created_at).getTime(), last_at: new Date(r.last_at).getTime() } : null);
const factOf = (r) => (r ? { ...r, id: Number(r.id), customer_id: num(r.customer_id), first_at: new Date(r.first_at).getTime(), last_at: new Date(r.last_at).getTime(), corrected_at: r.corrected_at ? new Date(r.corrected_at).getTime() : null } : null);
const partSearchOf = (r) => ({ ...r, id: Number(r.id), customer_id: num(r.customer_id), at: new Date(r.at).getTime(), answered_at: r.answered_at ? new Date(r.answered_at).getTime() : null });
const handoverOf = (r) => (r ? { ...r, thread_id: num(r.thread_id), since: r.since ? new Date(r.since).getTime() : null, last_at: r.last_at ? new Date(r.last_at).getTime() : null } : null);
const orderCheckOf = (r) => ({ ...r, id: Number(r.id), customer_id: num(r.customer_id), at: new Date(r.at).getTime(), answered_at: r.answered_at ? new Date(r.answered_at).getTime() : null });
const lossCaseOf = (r) => (r ? { ...r } : null);
const docLinkOf = (r) => ({ ...r, id: Number(r.id), at: new Date(r.at).getTime() });
const messageOf = (r) => (r ? { ...r, customer_id: num(r.customer_id), thread_id: num(r.thread_id), at: new Date(r.at).getTime() } : null);

function create(query) {
  let ready = false;
  let memoryReady = false;
  let partSearchReady = false;
  let handoverReady = false;
  let orderChecksReady = false;
  let lossReady = false;
  let docLinksReady = false;
  let promisesReady = false;
  const ensurePromises = async () => {
    if (promisesReady) return true;
    promisesReady = Boolean(await query(fs.readFileSync(path.join(__dirname, '../../../migrations/021_promises.sql'), 'utf8'), [], null));
    return promisesReady;
  };
  const promiseOf = (p) => ({ ...p, id: Number(p.id), at: new Date(p.at).getTime(), next_at: new Date(p.next_at).getTime() });
  let decisionsReady = false;
  const ensureDecisions = async () => {
    if (decisionsReady) return true;
    decisionsReady = Boolean(await query(fs.readFileSync(path.join(__dirname, '../../../migrations/020_decisions.sql'), 'utf8'), [], null));
    return decisionsReady;
  };
  const ensureDocLinks = async () => {
    if (docLinksReady) return true;
    docLinksReady = Boolean(await query(fs.readFileSync(path.join(__dirname, '../../../migrations/019_doc_links.sql'), 'utf8'), undefined, null));
    return docLinksReady;
  };
  const ensureLoss = async () => {
    if (lossReady) return true;
    lossReady = Boolean(await query(fs.readFileSync(path.join(__dirname, '../../../migrations/018_loss_approvals.sql'), 'utf8'), undefined, null));
    return lossReady;
  };
  const ensureOrderChecks = async () => {
    if (orderChecksReady) return true;
    orderChecksReady = Boolean(await query(fs.readFileSync(path.join(__dirname, '../../../migrations/017_order_checks.sql'), 'utf8'), undefined, null));
    return orderChecksReady;
  };
  const ensureHandover = async () => {
    if (handoverReady) return true;
    handoverReady = Boolean(await query(fs.readFileSync(path.join(__dirname, '../../../migrations/016_handover.sql'), 'utf8'), undefined, null));
    return handoverReady;
  };
  const ensurePartSearch = async () => {
    if (partSearchReady) return true;
    partSearchReady = Boolean(await query(fs.readFileSync(path.join(__dirname, '../../../migrations/015_part_search.sql'), 'utf8'), undefined, null));
    return partSearchReady;
  };
  // On its own: a database without pgvector must not cost the modules before it.
  const ensureMemory = async () => {
    if (memoryReady) return true;
    memoryReady = Boolean(await query(fs.readFileSync(path.join(__dirname, '../../../migrations/014_customer_memory.sql'), 'utf8'), undefined, null));
    return memoryReady;
  };
  const rows = (res) => (res && res.rows) || [];
  return {
    async ensure() {
      if (ready) return true;
      const dir = path.join(__dirname, '../../../migrations');
      const sql = ['011_conversation_engine.sql', '012_message_insights.sql', '013_conversation_tasks.sql'].map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n');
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
    async messageById(chatKey, msgId) {
      const res = await query('SELECT * FROM bot_conv_messages WHERE chat_key = $1 AND msg_id = $2 LIMIT 1', [chatKey, msgId], null);
      return messageOf(rows(res)[0]);
    },
    async insertInsight(i) {
      await query(
        `INSERT INTO bot_conv_insights (msg_key, chat_key, thread_id, at, sender_role, role_source, audience, audience_target, audience_sure, intent, intent_sure, intent_source, attachment, continuation, confirmation, answers_pending, answers_msg_id, needs_response, reasons, version)
         VALUES ($1,$2,$3,to_timestamp($4 / 1000.0),$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)
         ON CONFLICT (msg_key) DO NOTHING`,
        [i.msg_key, i.chat_key, i.thread_id, i.at, i.sender_role, i.role_source, i.audience, i.audience_target, i.audience_sure, i.intent, i.intent_sure, i.intent_source, i.attachment, i.continuation, i.confirmation, i.answers_pending, i.answers_msg_id, i.needs_response, JSON.stringify(i.reasons), i.version],
        null,
      );
    },
    // A corrected fact takes the mention as evidence of nothing: it stays as it was.
    async rememberFact(f) {
      if (!(await ensureMemory())) return;
      await query(
        `INSERT INTO bot_customer_memory (customer_id, kind, key, value, first_at, last_at, sources)
         VALUES ($1,$2,$3,$4,to_timestamp($5 / 1000.0),to_timestamp($5 / 1000.0),$6)
         ON CONFLICT (customer_id, kind, key) DO UPDATE SET
           evidence_count = bot_customer_memory.evidence_count + 1,
           last_at = GREATEST(bot_customer_memory.last_at, EXCLUDED.last_at),
           sources = (SELECT COALESCE(jsonb_agg(s ORDER BY n), '[]') FROM (SELECT s, n FROM jsonb_array_elements(bot_customer_memory.sources || EXCLUDED.sources) WITH ORDINALITY AS x(s, n) ORDER BY n DESC LIMIT $7) y)
         WHERE bot_customer_memory.status = 'active'`,
        [f.customer_id, f.kind, f.key, JSON.stringify(f.value || {}), f.at, JSON.stringify([f.source]), f.sourcesMax || 10],
        null,
      );
    },
    async correctFact(f) {
      if (!(await ensureMemory())) return false;
      const res = await query(
        `UPDATE bot_customer_memory SET status = 'corrected', corrected_by = $4, corrected_at = to_timestamp($6 / 1000.0), correction_note = $5 WHERE customer_id = $1 AND kind = $2 AND key = $3`,
        [f.customer_id, f.kind, f.key, f.by, f.note, f.at],
        null,
      );
      return Boolean(res && res.rowCount);
    },
    async customerFacts(customerId) {
      if (!(await ensureMemory())) return [];
      const res = await query('SELECT * FROM bot_customer_memory WHERE customer_id = $1 ORDER BY last_at DESC LIMIT 200', [customerId], null);
      return rows(res).map(factOf);
    },
    // Quiet long enough to have settled, and new or changed since it was indexed.
    async threadsToIndex(limit, quietBefore) {
      if (!(await ensureMemory())) return [];
      const res = await query(
        `SELECT t.id, t.customer_id, t.last_at, t.summary FROM bot_conv_threads t LEFT JOIN bot_customer_discussions d ON d.thread_id = t.id
         WHERE t.customer_id IS NOT NULL AND t.summary <> '' AND t.last_at < to_timestamp($2 / 1000.0) AND (d.thread_id IS NULL OR d.last_at < t.last_at - interval '1 second') ORDER BY t.last_at DESC LIMIT $1`,
        [limit, quietBefore],
        null,
      );
      return rows(res).map((t) => ({ ...t, id: Number(t.id), customer_id: num(t.customer_id), last_at: new Date(t.last_at).getTime() }));
    },
    async saveDiscussion(d) {
      await query(
        `INSERT INTO bot_customer_discussions (thread_id, customer_id, last_at, summary, embedding) VALUES ($1,$2,to_timestamp($3 / 1000.0),$4,$5::vector)
         ON CONFLICT (thread_id) DO UPDATE SET last_at = EXCLUDED.last_at, summary = EXCLUDED.summary, embedding = EXCLUDED.embedding, indexed_at = now()`,
        [d.thread_id, d.customer_id, d.last_at, d.summary, d.vector],
        null,
      );
    },
    async nearDiscussions(customerId, vector, limit) {
      const res = await query(
        `SELECT thread_id, summary, last_at, 1 - (embedding <=> $2::vector) AS similarity FROM bot_customer_discussions WHERE customer_id = $1 ORDER BY embedding <=> $2::vector LIMIT $3`,
        [customerId, vector, limit],
        null,
      );
      return rows(res).map((x) => ({ ...x, thread_id: Number(x.thread_id), last_at: new Date(x.last_at).getTime(), similarity: Number(x.similarity) }));
    },
    async insertPartSearch(s) {
      if (!(await ensurePartSearch())) return;
      await query(
        `INSERT INTO bot_part_searches (msg_key, chat_key, customer_id, at, sender, asked, search_case, result, proposed, exact_policy)
         VALUES ($1,$2,$3,to_timestamp($4 / 1000.0),$5,$6,$7,$8,$9,$10) ON CONFLICT (msg_key, asked) DO NOTHING`,
        [s.msg_key, s.chat_key, s.customer_id, s.at, s.sender, s.asked, s.search_case, JSON.stringify(s.result || {}), s.proposed, s.exact_policy],
        null,
      );
    },
    async openPartSearches(chatKey, since) {
      if (!(await ensurePartSearch())) return [];
      const res = await query('SELECT * FROM bot_part_searches WHERE chat_key = $1 AND verdict IS NULL AND at >= to_timestamp($2 / 1000.0) ORDER BY at DESC LIMIT 20', [chatKey, since], null);
      return rows(res).map(partSearchOf);
    },
    async settlePartSearch(s) {
      await query('UPDATE bot_part_searches SET bot_shown = $2, verdict = $3, answered_at = to_timestamp($4 / 1000.0) WHERE id = $1 AND verdict IS NULL', [s.id, JSON.stringify(s.shown), s.verdict, s.at], null);
    },
    async partSearches(chatKey) {
      if (!(await ensurePartSearch())) return [];
      const res = await query('SELECT * FROM bot_part_searches WHERE chat_key = $1 ORDER BY at DESC LIMIT 50', [chatKey], null);
      return rows(res).map(partSearchOf);
    },
    async handoverState(scope) {
      if (!(await ensureHandover())) return null;
      const res = await query('SELECT * FROM bot_handover_states WHERE scope_key = $1', [scope], null);
      return handoverOf(rows(res)[0]);
    },
    async handoverStates(chatKey) {
      if (!(await ensureHandover())) return [];
      const res = await query('SELECT * FROM bot_handover_states WHERE chat_key = $1', [chatKey], null);
      return rows(res).map(handoverOf);
    },
    async handoverWaiting(quietBefore) {
      if (!(await ensureHandover())) return [];
      const res = await query("SELECT * FROM bot_handover_states WHERE state = 'staff_engaged' AND last_at < to_timestamp($1 / 1000.0) AND jsonb_array_length(pending) > 0 LIMIT 20", [quietBefore], null);
      return rows(res).map(handoverOf);
    },
    async saveHandoverState(s) {
      if (!(await ensureHandover())) return;
      await query(
        `INSERT INTO bot_handover_states (scope_key, chat_key, thread_id, state, person, since, last_at, pending, replied_to, staff_replies, updated_at)
         VALUES ($1,$2,$3,$4,$5,to_timestamp($6 / 1000.0),to_timestamp($7 / 1000.0),$8,$9,$10,now())
         ON CONFLICT (scope_key) DO UPDATE SET state = EXCLUDED.state, person = EXCLUDED.person, since = EXCLUDED.since, last_at = EXCLUDED.last_at,
           pending = EXCLUDED.pending, replied_to = EXCLUDED.replied_to, staff_replies = EXCLUDED.staff_replies, updated_at = now()`,
        [s.scope_key, s.chat_key, s.thread_id, s.state, s.person, s.since, s.last_at, JSON.stringify(s.pending), JSON.stringify(s.replied_to), JSON.stringify(s.staff_replies)],
        null,
      );
    },
    async insertHandoverEvent(e) {
      if (!(await ensureHandover())) return;
      await query(
        `INSERT INTO bot_handover_events (scope_key, chat_key, msg_key, at, event, state_from, state_to, detail)
         VALUES ($1,$2,$3,to_timestamp($4 / 1000.0),$5,$6,$7,$8) ON CONFLICT (msg_key, event) DO NOTHING`,
        [e.scope_key, e.chat_key, e.msg_key, e.at, e.event, e.state_from, e.state_to, JSON.stringify(e.detail || {})],
        null,
      );
    },
    async insertOrderCheck(c) {
      if (!(await ensureOrderChecks())) return;
      await query(
        `INSERT INTO bot_order_checks (msg_key, chat_key, customer_id, at, kind, ref, reader, result, orders, proposed, said, verdict, answered_at)
         VALUES ($1,$2,$3,to_timestamp($4 / 1000.0),$5,$6,$7,$8,$9,$10,$11,$12,to_timestamp($13 / 1000.0)) ON CONFLICT (msg_key, kind) DO NOTHING`,
        [c.msg_key, c.chat_key, c.customer_id, c.at, c.kind, c.ref, c.reader, c.result, JSON.stringify(c.orders || []), c.proposed, c.said || null, c.verdict || null, c.answered_at || null],
        null,
      );
    },
    async recentOrderChecks(chatKey, limit = 3) {
      if (!(await ensureOrderChecks())) return [];
      const res = await query("SELECT * FROM bot_order_checks WHERE chat_key = $1 AND kind = 'asked' AND result = 'found' ORDER BY at DESC LIMIT $2", [chatKey, limit], null);
      return rows(res).map(orderCheckOf);
    },
    async openOrderChecks(chatKey, since) {
      if (!(await ensureOrderChecks())) return [];
      const res = await query("SELECT * FROM bot_order_checks WHERE chat_key = $1 AND kind = 'asked' AND verdict IS NULL AND at >= to_timestamp($2 / 1000.0) ORDER BY at DESC LIMIT 10", [chatKey, since], null);
      return rows(res).map(orderCheckOf);
    },
    async settleOrderCheck(c) {
      await query('UPDATE bot_order_checks SET said = $2, verdict = $3, answered_at = to_timestamp($4 / 1000.0) WHERE id = $1 AND verdict IS NULL', [c.id, c.said, c.verdict, c.at], null);
    },
    async lossCase(orderId) {
      if (!(await ensureLoss())) return null;
      const res = await query('SELECT * FROM bot_loss_cases WHERE order_id = $1', [orderId], null);
      return lossCaseOf(rows(res)[0]);
    },
    async saveLossCase(c) {
      if (!(await ensureLoss())) return null;
      await query(
        `INSERT INTO bot_loss_cases (order_id, customer, chat_id, signature, state, loss, approval, live, proposed, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,now())
         ON CONFLICT (order_id) DO UPDATE SET signature = EXCLUDED.signature, state = EXCLUDED.state, loss = EXCLUDED.loss, approval = EXCLUDED.approval, live = EXCLUDED.live, proposed = EXCLUDED.proposed, updated_at = now()`,
        [c.order_id, c.customer, c.chat_id, c.signature, c.state, JSON.stringify(c.loss || {}), c.approval ? JSON.stringify(c.approval) : null, JSON.stringify(c.live || {}), JSON.stringify(c.proposed || {})],
        null,
      );
      return c;
    },
    async insertLossEvent(e) {
      if (!(await ensureLoss())) return;
      await query(
        `INSERT INTO bot_loss_events (dedupe_key, order_id, chat_key, at, event, actor, detail) VALUES ($1,$2,$3,to_timestamp($4 / 1000.0),$5,$6,$7) ON CONFLICT (dedupe_key) DO NOTHING`,
        [e.dedupe_key, e.order_id || null, e.chat_key || null, e.at, e.event, e.actor || null, JSON.stringify(e.detail || {})],
        null,
      );
    },
    async insertPromise(p) {
      if (!(await ensurePromises())) return null;
      await query('INSERT INTO bot_conv_promises (msg_key, chat_key, text, at, next_at) VALUES ($1,$2,$3,to_timestamp($4 / 1000.0),to_timestamp($5 / 1000.0)) ON CONFLICT (msg_key) DO NOTHING', [p.msg_key, p.chat_key, p.text, p.at, p.next_at], null);
      return p;
    },
    async openPromise(chatKey) {
      if (!(await ensurePromises())) return null;
      const res = await query('SELECT * FROM bot_conv_promises WHERE chat_key = $1 AND done_at IS NULL LIMIT 1', [chatKey], null);
      const row = rows(res)[0];
      return row ? promiseOf(row) : null;
    },
    async promisesDue(now) {
      if (!(await ensurePromises())) return [];
      const res = await query('SELECT * FROM bot_conv_promises WHERE done_at IS NULL AND next_at <= to_timestamp($1 / 1000.0) ORDER BY next_at LIMIT 50', [now], null);
      return rows(res).map(promiseOf);
    },
    async bumpPromise(id, attempts, nextAt) {
      if (!(await ensurePromises())) return;
      await query('UPDATE bot_conv_promises SET attempts = $2, next_at = to_timestamp($3 / 1000.0) WHERE id = $1', [id, attempts, nextAt], null);
    },
    async finishPromise(id, outcome, at) {
      if (!(await ensurePromises())) return;
      await query('UPDATE bot_conv_promises SET done_at = to_timestamp($3 / 1000.0), outcome = $2 WHERE id = $1 AND done_at IS NULL', [id, outcome, at], null);
    },
    async insertDecision(d) {
      if (!(await ensureDecisions())) return null;
      await query(
        `INSERT INTO bot_conv_decisions (msg_key, chat_key, thread_id, at, sender_role, action, sure, why, facts)
         VALUES ($1,$2,$3,to_timestamp($4 / 1000.0),$5,$6,$7,$8,$9) ON CONFLICT (msg_key) DO NOTHING`,
        [d.msg_key, d.chat_key, d.thread_id, d.at, d.sender_role, d.action, d.sure, d.why, JSON.stringify(d.facts || {})],
        null,
      );
      return d;
    },
    async settleDecisions(chatKey, since, at) {
      if (!(await ensureDecisions())) return 0;
      const res = await query('UPDATE bot_conv_decisions SET bot_spoke_at = to_timestamp($3 / 1000.0) WHERE chat_key = $1 AND bot_spoke_at IS NULL AND at >= to_timestamp($2 / 1000.0) AND at <= to_timestamp($3 / 1000.0)', [chatKey, since, at], null);
      return res ? res.rowCount || 0 : 0;
    },
    // -> true only once it is safely written: a message that could not be kept is not held.
    async holdMessage(h) {
      if (!(await ensureDecisions())) return false;
      const res = await query(
        `INSERT INTO bot_conv_held (msg_id, chat_key, group_id, phone, name, body, why, at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,to_timestamp($8 / 1000.0)) ON CONFLICT (msg_id) DO NOTHING`,
        [h.msg_id, h.chat_key, h.group_id, h.phone, h.name, h.body, h.why, h.at],
        null,
      );
      return Boolean(res);
    },
    async heldWaiting(before) {
      if (!(await ensureDecisions())) return [];
      const res = await query('SELECT * FROM bot_conv_held WHERE done_at IS NULL AND at < to_timestamp($1 / 1000.0) ORDER BY at LIMIT 200', [before], null);
      return rows(res).map((h) => ({ ...h, id: Number(h.id), at: new Date(h.at).getTime() }));
    },
    async finishHeld(id, outcome, at) {
      if (!(await ensureDecisions())) return;
      await query('UPDATE bot_conv_held SET done_at = to_timestamp($3 / 1000.0), outcome = $2 WHERE id = $1 AND done_at IS NULL', [id, outcome, at], null);
    },
    async insertDocLink(d) {
      if (!(await ensureDocLinks())) return null;
      await query(
        `INSERT INTO bot_doc_links (msg_key, chat_key, message_id, doc_type, order_id, so_name, invoice_no, delivery, at, verdict, plan)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,to_timestamp($9 / 1000.0),$10,$11) ON CONFLICT (msg_key) DO NOTHING`,
        [d.msg_key, d.chat_key, d.message_id, d.doc_type, d.order_id, d.so_name, d.invoice_no, d.delivery, d.at, d.verdict, d.plan ? JSON.stringify(d.plan) : null],
        null,
      );
      return d;
    },
    async docLinksFor(chatKey) {
      if (!(await ensureDocLinks())) return [];
      const res = await query('SELECT * FROM bot_doc_links WHERE chat_key = $1 ORDER BY at DESC LIMIT 300', [chatKey], null);
      return rows(res).map(docLinkOf);
    },
    async docElsewhere(orderId, chatKey) {
      if (!(await ensureDocLinks())) return false;
      const res = await query("SELECT 1 FROM bot_doc_links WHERE order_id = $1 AND chat_key <> $2 AND doc_type <> 'bill' LIMIT 1", [orderId, chatKey], null);
      return rows(res).length > 0;
    },
    async openTasks(chatKey, limit = 30) {
      const res = await query("SELECT * FROM bot_conv_tasks WHERE chat_key = $1 AND status = 'open' ORDER BY last_at DESC, id DESC LIMIT $2", [chatKey, limit], null);
      return rows(res).map(taskOf);
    },
    async customerTasks(customerId, limit = 20) {
      const res = await query('SELECT * FROM bot_conv_tasks WHERE customer_id = $1 ORDER BY last_at DESC, id DESC LIMIT $2', [customerId, limit], null);
      return rows(res).map(taskOf);
    },
    async task(id) {
      const res = await query('SELECT * FROM bot_conv_tasks WHERE id = $1', [id], null);
      return taskOf(rows(res)[0]);
    },
    async taskOfMessage(chatKey, msgId) {
      const res = await query(
        `SELECT t.* FROM bot_conv_messages m JOIN bot_conv_task_links l ON l.msg_key = m.msg_key JOIN bot_conv_tasks t ON t.id = l.task_id WHERE m.chat_key = $1 AND m.msg_id = $2 LIMIT 1`,
        [chatKey, msgId],
        null,
      );
      return taskOf(rows(res)[0]);
    },
    async createTask(t) {
      const res = await query(
        `INSERT INTO bot_conv_tasks (chat_key, thread_id, customer_id, owner_phone, kind, subject, noun, vehicle, parts, ref, created_at, last_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,to_timestamp($11 / 1000.0),to_timestamp($11 / 1000.0)) RETURNING *`,
        [t.chat_key, t.thread_id, t.customer_id, t.owner_phone, t.kind, t.subject, t.noun, t.vehicle, JSON.stringify(t.parts || []), t.ref, t.created_at],
        null,
      );
      return taskOf(rows(res)[0]);
    },
    async saveTask(t) {
      await query(
        'UPDATE bot_conv_tasks SET parts = $2, stage = $3, order_ref = $4, last_at = to_timestamp($5 / 1000.0), message_count = $6, facts = $7, asked = $8, customer_id = COALESCE(customer_id, $9) WHERE id = $1',
        [t.id, JSON.stringify(t.parts), t.stage || null, t.order_ref || null, t.last_at, t.message_count, JSON.stringify(t.facts), t.asked ? JSON.stringify(t.asked) : null, t.customer_id],
        null,
      );
    },
    async insertTaskLink(l) {
      await query(
        `INSERT INTO bot_conv_task_links (msg_key, task_id, chat_key, at, decision, how, candidates) VALUES ($1,$2,$3,to_timestamp($4 / 1000.0),$5,$6,$7) ON CONFLICT (msg_key) DO NOTHING`,
        [l.msg_key, l.task_id, l.chat_key, l.at, l.decision, l.how, JSON.stringify(l.candidates || [])],
        null,
      );
    },
    async taskLink(msgKey) {
      const res = await query('SELECT * FROM bot_conv_task_links WHERE msg_key = $1', [msgKey], null);
      const r = rows(res)[0];
      return r ? { ...r, task_id: num(r.task_id) } : null;
    },
    // Each person's latest role in this chat.
    async memberRoles(chatKey) {
      const res = await query(
        `SELECT DISTINCT ON (m.sender_phone) m.sender_phone AS phone, m.sender_name AS name, i.sender_role AS role FROM bot_conv_messages m JOIN bot_conv_insights i ON i.msg_key = m.msg_key WHERE m.chat_key = $1 AND m.sender_phone IS NOT NULL ORDER BY m.sender_phone, m.at DESC`,
        [chatKey],
        null,
      );
      return rows(res);
    },
    async recentInsights(chatKey, limit = 30) {
      const res = await query('SELECT * FROM bot_conv_insights WHERE chat_key = $1 ORDER BY at DESC LIMIT $2', [chatKey, limit], null);
      return rows(res).map((r) => ({ ...r, at: new Date(r.at).getTime() }));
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
