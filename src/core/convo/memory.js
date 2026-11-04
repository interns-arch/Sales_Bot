'use strict';
// CUSTOMER MEMORY, MODULE 4 (founder, 3 Nov): what a customer has asked for, kept across chats and
// days, with the messages it rests on. In shadow: written down, and nothing the bot says uses it.
//
// ONLY A VERIFIED CUSTOMER. The key is the portal's account id, as Module 1 found it from a linked
// group, a known number or the customer an agent chose. No account, no memory: a similar name is
// never matched. Our own groups have no customer, so nothing from them lands here.
//
// IT DOES NOT MAKE ANYTHING UP. A fact here is a count of real messages, each with its source, and
// a pattern shows only with its evidence. What they bought comes from placed orders, marked as the
// bot's record until Module 7 reads the portal. Preferences are core/behavior's, reused as they are.
// A wrong fact can be corrected: it stays on record, marked, and new mentions do not revive it.
//
// Search by meaning (pgvector) costs credit to embed, so it is off unless
// CONVERSATION_MEMORY_EMBED=on, and with no vector it finds nothing: there is no rough fallback.
// It only ever looks inside one customer's own conversations.
const config = require('../../config');
const store = require('../../store');

const SOURCES_MAX = 10;
const FREQUENT = 2;
const SUMMARY_FOR_INDEX_MS = 60 * 60 * 1000;
const MATCH = 0.7;

const enabled = () => config.conversationEngine.memory === 'shadow';
const embedOn = () => config.conversationEngine.memoryEmbed === true;

// -> [{ kind, key, value }] this message says about the customer. By rule, from what is on its task.
function factsFrom(row, task) {
  if (!row.customer_id || row.dir !== 'in' || row.is_caption || !task) return [];
  // Only an enquiry says what they want: a bank reference on a payment looks like a part number.
  if (['payment', 'approval', 'complaint'].includes(task.kind)) return [];
  const facts = [];
  const { partsIn } = require('./tasks');
  for (const partNo of partsIn(row.text)) facts.push({ kind: 'part_enquired', key: partNo, value: { partNo } });
  if (task.vehicle) facts.push({ kind: 'vehicle', key: task.vehicle, value: { vehicle: task.vehicle } });
  if (task.noun && task.message_count === 0) facts.push({ kind: 'part_named', key: [task.noun, task.vehicle].filter(Boolean).join(' | '), value: { part: task.noun, vehicle: task.vehicle || null } });
  return facts;
}

async function learn(r, row, task) {
  const facts = factsFrom(row, task);
  const source = { msgId: row.msg_id || row.msg_key, chat: row.chat_key, by: row.sender_name || row.sender_phone || 'Someone', at: row.at };
  for (const f of facts) await r.rememberFact({ customer_id: row.customer_id, ...f, at: row.at, source, sourcesMax: SOURCES_MAX });
  return facts.length;
}

// A person says a fact is wrong. It stays, marked; `replacement` is kept as a new fact on their word.
async function correct(r, { customerId, kind, key, by, note = null, replacement = null, at = Date.now() }) {
  if (!customerId || !kind || !key || !by) return { corrected: false, why: 'customer, fact and who said so are all needed' };
  const hit = await r.correctFact({ customer_id: customerId, kind, key, by, note, at });
  if (!hit) return { corrected: false, why: 'no such fact on this customer' };
  if (replacement) await r.rememberFact({ customer_id: customerId, kind, key: String(replacement), value: { [kind === 'vehicle' ? 'vehicle' : 'value']: replacement }, at, source: { msgId: null, chat: null, by, at, correction: true }, sourcesMax: SOURCES_MAX });
  return { corrected: true };
}

// Placed orders on the bot's own record. Marked so: it can be out of date (Module 7 reads the portal).
function purchases(customerId) {
  const counts = new Map();
  for (const o of store.orders()) {
    if (!o || o.status !== 'confirmed' || !o.soNumber || Number(o.portalCustomer && o.portalCustomer.buyerId) !== Number(customerId)) continue;
    for (const l of o.lines || []) {
      const partNo = l.partNo || l.item;
      if (!partNo) continue;
      const was = counts.get(partNo) || { partNo, orders: 0, lastAt: null, orderNo: null };
      was.orders++;
      if (!was.lastAt || String(o.createdAt) > String(was.lastAt)) Object.assign(was, { lastAt: o.createdAt, orderNo: o.soNumber });
      counts.set(partNo, was);
    }
  }
  return { source: "the bot's own record, not checked against the portal", parts: [...counts.values()].sort((a, b) => b.orders - a.orders || String(b.lastAt).localeCompare(String(a.lastAt))).slice(0, 15) };
}

function preferences(customerId) {
  try {
    const p = require('../behavior').profile.cached({ accountId: customerId });
    return p && p.traits ? p.traits.map((t) => ({ text: t.text, evidence: t.evidence })) : [];
  } catch (_) {
    return [];
  }
}

// EVERYTHING KNOWN OF THEM. Read only.
async function recall(r, customerId, { now = Date.now(), about = null } = {}) {
  if (!customerId) return null;
  const facts = await r.customerFacts(customerId);
  const live = facts.filter((f) => f.status === 'active');
  const show = (f) => ({ key: f.key, value: f.value, evidence: f.evidence_count, firstAt: f.first_at, lastAt: f.last_at, sources: f.sources });
  const of = (kind) => live.filter((f) => f.kind === kind).sort((a, b) => b.evidence_count - a.evidence_count || b.last_at - a.last_at);
  const threads = await r.customerThreads(customerId, 20);
  const tasks = await r.customerTasks(customerId, 20);
  const done = ['punched_said', 'billed_said'];
  return {
    customerId,
    name: (threads.find((t) => t.customer_name) || {}).customer_name || null,
    vehicles: of('vehicle').map(show),
    frequentVehicles: of('vehicle').filter((f) => f.evidence_count >= FREQUENT).map((f) => f.key),
    partsAsked: of('part_enquired').slice(0, 20).map(show),
    repeatedParts: of('part_enquired').filter((f) => f.evidence_count >= FREQUENT).map(show),
    partsNamed: of('part_named').slice(0, 20).map(show),
    bought: purchases(customerId),
    preferences: preferences(customerId),
    unresolved: {
      enquiries: tasks.filter((t) => t.status === 'open' && !done.includes(t.stage) && !['approval'].includes(t.kind)).map((t) => ({ taskId: t.id, kind: t.kind, subject: t.subject, parts: t.parts, lastAt: t.last_at })),
      messages: threads.flatMap((t) => t.unresolved.map((u) => ({ ...u, threadId: t.id }))),
    },
    discussions: threads.slice(0, 5).map((t) => ({ threadId: t.id, chat: t.chat_key, lastAt: t.last_at, summary: t.summary })),
    related: about ? await searchDiscussions(r, customerId, about) : [],
    corrected: facts.filter((f) => f.status === 'corrected').map((f) => ({ kind: f.kind, key: f.key, by: f.corrected_by, at: f.corrected_at, note: f.correction_note })),
    daysSinceLastSeen: threads.length ? Math.floor((now - threads[0].last_at) / (24 * 60 * 60 * 1000)) : null,
  };
}

// ------------------------------------------------------------- search by meaning, flag on only

async function indexDiscussions(r, { limit = 20, embed = null, now = Date.now() } = {}) {
  if (!embedOn()) return 0;
  const em = embed || require('../kb/embeddings');
  const list = await r.threadsToIndex(limit, now - SUMMARY_FOR_INDEX_MS);
  let n = 0;
  for (const t of list) {
    const vec = await em.embed(String(t.summary).slice(0, 1500)).catch(() => null);
    if (!vec) continue;
    await r.saveDiscussion({ thread_id: t.id, customer_id: t.customer_id, last_at: t.last_at, summary: t.summary, vector: em.toSqlVector(vec) });
    n++;
  }
  return n;
}

// Only inside this customer. No vector, no result: never a rough match.
async function searchDiscussions(r, customerId, text, { embed = null, limit = 3 } = {}) {
  if (!embedOn() || !customerId || !String(text || '').trim()) return [];
  const em = embed || require('../kb/embeddings');
  const vec = await em.embed(String(text).slice(0, 1000)).catch(() => null);
  if (!vec) return [];
  const rows = await r.nearDiscussions(customerId, em.toSqlVector(vec), limit);
  return rows.filter((x) => Number(x.similarity) >= MATCH);
}

module.exports = { enabled, learn, correct, recall, factsFrom, purchases, indexDiscussions, searchDiscussions };
