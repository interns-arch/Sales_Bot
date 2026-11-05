'use strict';
// SO AND INVOICE LINKING, MODULE 9 (founder, 3 Nov). In shadow: each SO and bill PDF the bot sends, with
// its message id, and how a bill would come back as a reply to its SO. Sends nothing, and changes no
// send. It reads what already passes the engine (core/chatLog), so the live code is not touched.
//
// THE ORDER NUMBER IS THE ONLY MATCH. It comes from the bot's own file name ("SO 237903 - Order 3419"),
// which core/soReview, customerDocs, advanceOrders, orderUpdates and customerLookup write from the
// portal's order id. Never the newest SO, never a similar name, never another chat: a bill with no SO
// of its order in this chat gets the fallback, which names the order itself. A "Draft SO - <shop>" has
// no order number yet, so it is no target. A split order's bill finds its parent from the portal.
//
// THE PROVIDERS, read from the code, not tried (sending is what is being avoided):
//   a 1:1 chat    Cloud API takes context.message_id, but cloudTransport.sendDocument sends none yet
//   a group       Whapi takes `quoted`, and today uses it only within 10 minutes
//   a template    a bill outside the 24-hour window goes as invoice_pdf: no reply, so the fallback
// How old a message each will still quote is not known until it is tried with a real send.
const config = require('../../config');

const REPLY_TEXT = 'This is the invoice for your order.';
const enabled = () => config.conversationEngine.docLinks === 'shadow';
const norm = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

// Our own file names. -> { type, orderId, soName, invoiceNo, template } or null.
function parseDoc(text) {
  const t = String(text || '');
  if (!/\[file\]/i.test(t)) return null;
  const template = /\[template\s/i.test(t);
  let m = t.match(/\[file\]\s+SO\s+(\S+)\s+-\s+Order\s+(\d+)/i);
  if (m) return { type: 'so', soName: m[1], orderId: m[2], template };
  m = t.match(/\[file\]\s+Draft SO\s+(\S+)\s+-\s+Order\s+(\d+)/i);
  if (m) return { type: 'draft_so', soName: m[1], orderId: m[2], template };
  m = t.match(/\[file\]\s+Advance Order\s+-\s+(\d+)\b/i);
  if (m) return { type: 'advance_so', soName: null, orderId: m[1], template };
  m = t.match(/\[file\]\s+Bill\s+(.+?)\s+-\s+Order\s+(\d+)\.pdf/i);
  if (m) return { type: 'bill', invoiceNo: norm(m[1]), orderId: m[2], template };
  // The desk's: "Bill CT-1 - Shop.pdf - Shop · order 3402 · CT/1".
  m = t.match(/\[file\]\s+Bill\s+.*?\.pdf\s+-\s+.*?\border\s+(\d+)\b(?:\s+·\s+(\S+))?/i);
  if (m) return { type: 'bill', invoiceNo: m[2] ? norm(m[2]) : null, orderId: m[1], template };
  return null;
}

// The SO this bill belongs to, in this chat. A confirmed SO first, then an advance order, then a draft.
const RANK = { so: 0, advance_so: 1, draft_so: 2 };
const target = (docs, orderId) =>
  docs
    .filter((d) => d.doc_type !== 'bill' && d.order_id === String(orderId) && d.delivery !== 'failed' && d.message_id)
    .sort((a, b) => RANK[a.doc_type] - RANK[b.doc_type] || b.at - a.at)[0] || null;

// -> { verdict, plan }. Nothing here reads a database or sends.
function planFor(doc, { chatDocs, parentId = null, provider, otherChat = false }) {
  const label = [`order ${doc.orderId}`].join('');
  const bills = chatDocs.filter((d) => d.doc_type === 'bill' && d.order_id === doc.orderId && d.delivery !== 'failed');
  const already = bills.find((d) => !doc.invoiceNo || !d.invoice_no || d.invoice_no === doc.invoiceNo);
  if (already) return { verdict: 'duplicate', plan: { action: 'none', why: 'this bill already went to this chat', first: already.message_id } };
  const fallback = (why) => ({ verdict: 'fallback', plan: { action: 'fallback', why, text: `This is the invoice for ${label}.` } });
  if (doc.template) return fallback('a template cannot be a reply');
  const so = target(chatDocs, doc.orderId) || (parentId ? target(chatDocs, parentId) : null);
  if (!so) return fallback(otherChat ? 'its SO went to another chat' : 'no SO of this order in this chat');
  return { verdict: 'would_reply', plan: { action: 'reply', replyTo: so.message_id, to: so.doc_type, soOrder: so.order_id, soName: so.so_name || null, provider, viaParent: so.order_id !== doc.orderId, text: REPLY_TEXT } };
}

const defaults = () => ({ parentOf: async (id) => {
  const portal = require('../../integrations/dealerPortal');
  if (!portal.enabled()) return null;
  const o = await portal.order(id).catch(() => null);
  return o && o.parent_order_id ? String(o.parent_order_id) : null;
} });

async function onOutgoing(r, row, { deps = null } = {}) {
  if (!enabled() || row.dir !== 'out' || row.sender_kind !== 'bot') return null;
  const doc = parseDoc(row.text);
  if (!doc) return null;
  const base = { msg_key: row.msg_key, chat_key: row.chat_key, message_id: row.msg_id || null, doc_type: doc.type, order_id: String(doc.orderId), so_name: doc.soName || null, invoice_no: doc.invoiceNo || null, delivery: row.delivery || 'sent', at: row.at };
  // A bill that never went cannot be linked, and is not the first of anything.
  if (doc.type !== 'bill' || row.delivery === 'failed') return r.insertDocLink({ ...base, verdict: doc.type === 'bill' ? 'not_delivered' : null, plan: null });
  const chatDocs = await r.docLinksFor(row.chat_key);
  const here = chatDocs.some((d) => d.doc_type !== 'bill' && d.order_id === String(doc.orderId));
  const use = deps || defaults();
  const parentId = here ? null : await use.parentOf(doc.orderId).catch(() => null);
  const otherChat = !here && !parentId ? await r.docElsewhere(String(doc.orderId), row.chat_key) : false;
  const { verdict, plan } = planFor({ ...doc, orderId: String(doc.orderId) }, { chatDocs, parentId, otherChat, provider: row.chat_type === 'group' ? 'whapi quoted' : 'cloud context' });
  return r.insertDocLink({ ...base, verdict, plan });
}

module.exports = { enabled, onOutgoing, parseDoc, planFor, target, REPLY_TEXT };
