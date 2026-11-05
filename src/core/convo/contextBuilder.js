'use strict';
// THE THREE CONTEXTS, MODULE 3 (founder, 3 Nov): the group, the customer and the task, read back for
// one message. Focused, not the whole history; each fact keeps who said it and when. Read only: it
// writes nothing, and asks neither the portal nor a model. What it says of carts and held orders is
// the bot's own record, marked so: the portal stays the truth for stock, prices and orders (Module 7).
// What the portal said is only what it said when last asked, with when (Module 10): read it fresh to answer.
const store = require('../../store');

const CHARS = 2500;
const HELD = () => require('../repeatOrder').HELD;
const brief = (t) => ({ id: t.id, kind: t.kind, subject: t.subject, parts: t.parts, vehicle: t.vehicle, stage: t.stage, orderRef: t.order_ref, owner: t.owner_phone, lastAt: t.last_at, asked: t.asked });

// Never orders.findDraft: that retires an old draft, and this only reads.
function ourRecord(chatKey, customerId) {
  const digits = chatKey.slice(2);
  const here = (o) => (chatKey.startsWith('g:') ? String(o.chatId || '').includes(digits) : String(o.chatId || '').startsWith(digits));
  const mine = (o) => (customerId ? Number(o.portalCustomer && o.portalCustomer.buyerId) === Number(customerId) : here(o));
  const list = store.orders().filter((o) => o && mine(o));
  const row = (o) => ({ id: o.id, status: o.status, soNumber: o.soNumber || null, at: o.createdAt, parts: (o.lines || []).map((l) => ({ partNo: l.partNo || l.item, qty: l.qty })) });
  const recent = (a, n) => a.slice(-n).reverse().map(row);
  return {
    source: "the bot's own record, not checked against the portal",
    carts: recent(list.filter((o) => o.status === 'draft'), 3),
    held: recent(list.filter((o) => HELD().has(o.status)), 5),
    placed: recent(list.filter((o) => o.status === 'confirmed' && o.soNumber), 5),
  };
}

async function build(r, { chatKey, msgKey = null, customerId = null, recent = 15 } = {}) {
  const messages = await r.chatMessages(chatKey, Math.max(recent, 30));
  const latest = msgKey ? messages.find((m) => m.msg_key === msgKey) : messages.filter((m) => m.dir === 'in').pop();
  const threads = await r.recentThreads(chatKey, 20);
  const thread = latest && latest.thread_id ? threads.find((t) => t.id === latest.thread_id) || (await r.thread(latest.thread_id)) : threads[0] || null;
  const custId = customerId || (latest && latest.customer_id) || (thread && thread.customer_id) || null;
  const open = await r.openTasks(chatKey, 30);
  const quoted = latest && latest.quoted_id ? await r.messageById(chatKey, latest.quoted_id) : null;
  const link = latest ? await r.taskLink(latest.msg_key) : null;
  const active = link && link.task_id ? await r.task(link.task_id) : null;
  const custThreads = custId ? await r.customerThreads(custId, 20) : [];
  const custTasks = custId ? await r.customerTasks(custId, 20) : [];
  const members = await r.memberRoles(chatKey);
  const insights = await r.recentInsights(chatKey, 30);
  const memory = require('./memory');
  const remembered = custId && memory.enabled() ? await memory.recall(r, custId, { about: latest && latest.dir === 'in' ? latest.text : null }).catch(() => null) : null;
  const checks = custId && require('./orderStatus').enabled() ? await r.recentOrderChecks(chatKey, 3).catch(() => []) : [];
  const said = (m) => ({ msgId: m.msg_id || m.msg_key, by: m.sender_name || m.sender_phone || (m.dir === 'out' ? 'Bot' : 'Someone'), kind: m.sender_kind, at: m.at, text: m.text });

  return {
    latest: latest && { ...said(latest), type: latest.kind, isCaption: latest.is_caption, quotedId: latest.quoted_id },
    quoted: quoted && said(quoted),
    group: {
      key: chatKey,
      type: chatKey.startsWith('g:') ? 'group' : 'individual',
      members,
      recent: messages.slice(-recent).map(said),
      topics: open.filter((t) => t.status === 'open').slice(0, 10).map((t) => t.subject),
      decisions: insights.filter((i) => i.confirmation === 'yes' || i.confirmation === 'no').slice(0, 10).map((i) => ({ msgKey: i.msg_key, answer: i.confirmation, by: i.sender_role, at: i.at })),
      pendingQuestions: threads.filter((t) => t.pending_bot).map((t) => ({ ...t.pending_bot, threadId: t.id })),
      unanswered: threads.flatMap((t) => t.unresolved.map((u) => ({ ...u, threadId: t.id }))),
      handover: takenOver(chatKey),
      handling: await require('./handover').current(r, chatKey).catch(() => []),
    },
    customer: custId && {
      id: custId,
      name: (custThreads.find((t) => t.customer_name) || {}).customer_name || null,
      enquiries: custTasks.map(brief),
      outstanding: custTasks.filter((t) => t.status === 'open' && !['punched_said', 'billed_said'].includes(t.stage)).map(brief),
      lastSeen: custThreads.length ? custThreads[0].last_at : null,
      unanswered: custThreads.flatMap((t) => t.unresolved),
      record: ourRecord(chatKey, custId),
      ...(remembered ? { memory: remembered } : {}),
      verifiedOrders: checks.map((k) => ({ at: k.at, source: 'the portal, when it was asked', orders: k.orders.map((o) => ({ orderNo: o.orderNo, botId: o.botId, type: o.type, stage: o.stage, invoiceNo: o.invoiceNo, payment: o.payment, parts: o.parts })) })),
    },
    tasks: {
      active: active && { ...brief(active), facts: active.facts },
      how: link ? link.how : null,
      decision: link ? link.decision : null,
      couldBe: link && link.candidates && link.candidates.length ? open.filter((t) => link.candidates.includes(t.id)).map(brief) : [],
      open: open.filter((t) => t.status === 'open').map(brief),
    },
    conversation: thread && { id: thread.id, summary: thread.summary, unanswered: thread.unresolved, pendingQuestion: thread.pending_bot },
  };
}

function takenOver(chatKey) {
  try {
    const takeover = require('../takeover');
    return Boolean(takeover.active(chatKey.startsWith('g:') ? `wag-${chatKey.slice(2)}@whapi` : chatKey.slice(2) + '@cloud'));
  } catch (_) {
    return false;
  }
}

// What a model would be given, short. Internal figures are not here: the context holds none.
function asPrompt(c, chars = CHARS) {
  if (!c) return '';
  const line = (m) => `[${m.by}] ${String(m.text || '').slice(0, 160)}`;
  const task = (t) => `${t.kind}: ${t.subject || '-'}${t.parts && t.parts.length ? ' (' + t.parts.join(', ') + ')' : ''}${t.stage ? ' [' + t.stage + ']' : ''}`;
  const out = [
    c.latest && `Message: ${line(c.latest)}${c.latest.isCaption ? ' (words on an attachment)' : ''}`,
    c.quoted && `Replying to: ${line(c.quoted)}`,
    c.tasks.active && `This task: ${task(c.tasks.active)}`,
    c.tasks.couldBe.length ? `It could be any of: ${c.tasks.couldBe.map(task).join('; ')}` : null,
    c.tasks.open.length ? `Open tasks: ${c.tasks.open.slice(0, 6).map(task).join('; ')}` : null,
    c.group.pendingQuestions.length ? `We asked: ${c.group.pendingQuestions.map((q) => q.text).join(' | ')}` : null,
    c.group.handover ? 'A person has taken this chat over.' : null,
    ...(c.group.handling || []).filter((h) => h.state !== 'taken_over').map((h) => `${h.person || 'One of our people'} is handling a conversation here${h.waiting.length ? `; waiting for them: ${h.waiting.map((w) => w.text).join(' | ').slice(0, 200)}` : ''}.`),
    c.customer && c.customer.name ? `Customer: ${c.customer.name}` : null,
    c.customer && c.customer.verifiedOrders && c.customer.verifiedOrders.length ? `Portal, when last asked: ${c.customer.verifiedOrders[0].orders.slice(0, 5).map((o) => `${o.orderNo ? 'Order ' + o.orderNo : o.botId}: ${o.stage}`).join('; ')}` : null,
    c.customer && c.customer.memory && c.customer.memory.frequentVehicles.length ? `Their usual cars: ${c.customer.memory.frequentVehicles.join(', ')}` : null,
    c.customer && c.customer.memory && c.customer.memory.partsAsked.length ? `Asked before: ${c.customer.memory.partsAsked.slice(0, 8).map((p) => p.key).join(', ')}` : null,
    `Recent:\n${c.group.recent.slice(-8).map(line).join('\n')}`,
  ].filter(Boolean).join('\n');
  return out.length > chars ? out.slice(0, chars) : out;
}

module.exports = { build, asPrompt };
