'use strict';
// LOSS BILLING APPROVAL, MODULE 8 (founder, 3 Nov). In shadow: the private workflow, written down
// beside what really happens. It sends nothing, submits nothing, approves nothing.
//
// TODAY (founder, 10 Oct): a loss goes straight to the portal and Prateek Sir is told. THIS WORKFLOW:
// his approval comes first, then the portal's. Two separate steps. So each case has two lanes: `state`
// is what this workflow would be waiting for, and `live` is what core/lossPortal really did. In shadow
// nobody is asked, so `state` stays awaiting_approval however the live request ends. Going live is
// the founder's decision, not a date.
//
//   awaiting_approval --approve--> approved --submitted--> submitted --portal_approved--> portal_approved
//                     --reject---> rejected                         --portal_rejected--> portal_rejected
//
// THE SAFEGUARDS ARE IN decide(), as tests can reach them:
//   no bypass      nothing reaches the portal without his approval on these exact lines
//   who approves   the number the message came from against lossBilling's approvers, never words
//   once           a second approval, or a repeat of anything, does nothing, and submits nothing again
//   same lines     if the order changes after approval, it is asked again
//
// WHO SEES WHAT. lossBilling's own split: the approver sees cost and loss, our agent the parts and
// selling price, a customer one neutral line. decide() returns actions; here they are only kept.
const crypto = require('crypto');
const config = require('../../config');

const enabled = () => config.conversationEngine.loss === 'shadow';
const FINAL = ['rejected', 'portal_approved', 'portal_rejected', 'withdrawn'];

const CUSTOMER = {
  processing: ['Your order is being processed. We will update you shortly.', 'Aapka order process ho raha hai. Hum jaldi update karenge.'],
  approved: ['Your order has been approved and is moving ahead.', 'Aapka order approve ho gaya hai, aage badh raha hai.'],
  notProcessed: ['We could not process this order as it is. Our team will get in touch with you.', 'Is order ko abhi process nahi kar paye. Hamari team aapse baat karegi.'],
};

const signatureOf = (loss) =>
  crypto
    .createHash('sha256')
    .update(JSON.stringify(((loss && loss.lines) || []).map((l) => [String(l.partNo || '').toUpperCase(), Number(l.qty) || 0, Number(l.sell) || 0]).sort()))
    .digest('hex')
    .slice(0, 16);

// For the approver only. Every figure is one lossBilling or the portal gave; none is worked out here.
function approvalText({ orderId, customer, requestedBy = null, loss }) {
  const { lossRows, money } = require('../lossBilling');
  const lines = (loss && loss.lines) || [];
  return [
    `🔻 *Loss billing: your approval is needed* (${orderId})`,
    `Customer: ${customer || 'not known'}${requestedBy ? ` · placed by ${requestedBy}` : ''}`,
    '',
    ...lossRows({ lines }),
    '',
    `Total below cost: ${money(loss && loss.total)}`,
    `Reason: ${lines.length} line(s) sell below our cost.`,
    '',
    `Approve or reject ${orderId}. Nothing goes to the Dealer Portal until you approve.`,
  ].join('\n');
}

// What each reader may see of a case. A customer's never comes from the case's figures.
function viewFor(reader, c) {
  const { lossRows, agentRows, money } = require('../lossBilling');
  if (reader === 'approver') return [...lossRows(c.loss), `Total below cost: ${money(c.loss.total)}`].join('\n');
  if (reader === 'agent') return agentRows(c.loss).join('\n');
  return CUSTOMER.processing[0];
}

const blank = (e) => ({ order_id: e.orderId, customer: e.customer || null, chat_id: e.chatId || null, signature: signatureOf(e.loss), state: 'awaiting_approval', loss: e.loss || { lines: [], total: 0 }, approval: null, live: {}, proposed: {} });

// -> { next, actions, event, refused }. No database, nothing sent: the whole of the rules.
function decide(c, e) {
  const { isApprover, approverName } = require('../lossBilling');
  const none = (event, refused = null) => ({ next: c, actions: [], event, refused });
  switch (e.type) {
    case 'detected': {
      const sig = signatureOf(e.loss);
      if (c && c.signature === sig) return none('duplicate_ignored');
      if (c && FINAL.includes(c.state)) return none('already_closed');
      const next = { ...blank(e), live: c ? c.live : {} };
      next.proposed = { customer: CUSTOMER.processing, approver: approvalText({ orderId: e.orderId, customer: e.customer, requestedBy: e.requestedBy, loss: e.loss }) };
      return { next, actions: [{ type: 'tell_customer', text: CUSTOMER.processing }, { type: 'ask_approver', text: next.proposed.approver, buttons: [`LOSS_APPROVE_${e.orderId}`, `LOSS_REJECT_${e.orderId}`] }], event: c ? 'changed_asked_again' : 'detected', refused: null };
    }
    case 'approve':
    case 'reject': {
      if (!c) return none('refused', 'no such case');
      if (!e.fromPhone || !isApprover(e.fromPhone)) return none('refused', 'not an approver');
      if (c.state !== 'awaiting_approval') return none('duplicate_ignored');
      // Approved on what they saw: the order may have changed since.
      if (e.signature && e.signature !== c.signature) return none('refused', 'the order changed: asked again');
      const approval = { by: approverName(e.fromPhone), phone: e.fromPhone, at: e.at, decision: e.type, signature: c.signature };
      if (e.type === 'reject') {
        return { next: { ...c, state: 'rejected', approval }, actions: [{ type: 'notify_team', orderId: c.order_id }, { type: 'tell_customer', text: CUSTOMER.notProcessed }], event: 'rejected', refused: null };
      }
      return { next: { ...c, state: 'approved', approval }, actions: [{ type: 'submit_to_portal', idempotencyKey: `${c.order_id}:${c.signature}` }], event: 'approved', refused: null };
    }
    case 'submitted': {
      if (!c || c.state !== 'approved' || !c.approval || c.approval.signature !== c.signature) return none('refused', 'no approval on these lines: nothing goes to the portal');
      return { next: { ...c, state: 'submitted', live: { ...c.live, requestNumber: e.requestNumber } }, actions: [{ type: 'tell_approver', text: `${c.order_id}: request ${e.requestNumber} is with the Dealer Portal.` }], event: 'submitted', refused: null };
    }
    case 'portal_approved':
    case 'portal_rejected': {
      if (!c || c.state !== 'submitted') return none('refused', 'the portal cannot decide what was not submitted');
      if (e.type === 'portal_rejected') return { next: { ...c, state: 'portal_rejected' }, actions: [{ type: 'notify_team', orderId: c.order_id }, { type: 'tell_customer', text: CUSTOMER.notProcessed }], event: 'portal_rejected', refused: null };
      return { next: { ...c, state: 'portal_approved' }, actions: [{ type: 'tell_customer', text: CUSTOMER.approved }, { type: 'continue_order', orderId: c.order_id }], event: 'portal_approved', refused: null };
    }
    case 'withdrawn': {
      if (!c || FINAL.includes(c.state)) return none('duplicate_ignored');
      return { next: { ...c, state: 'withdrawn' }, actions: c.state === 'submitted' ? [{ type: 'tell_approver', text: `${c.order_id} was cancelled: please reject its request.` }] : [], event: 'withdrawn', refused: null };
    }
    default:
      return none('refused', 'not known');
  }
}

// WHAT REALLY HAPPENED, beside what this workflow would be doing.
async function observe(r, kind, { orderId, customer = null, chatId = null, requestedBy = null, loss = null, requestNumber = null, why = null, at }) {
  if (!enabled() || !orderId) return null;
  const was = await r.lossCase(orderId);
  const event = (name, detail = {}, key = name) => r.insertLossEvent({ dedupe_key: `${orderId}|${key}`, order_id: orderId, at, event: name, detail });
  if (kind === 'requested') {
    const d = loss && loss.lines && loss.lines.length ? decide(was, { type: 'detected', orderId, customer, chatId, requestedBy, loss }) : null;
    const base = (d && d.next) || was || blank({ orderId, customer, chatId, loss: loss || { lines: [], total: 0 } });
    const live = { ...base.live, requestNumber, requestedAt: at };
    if (d && (d.event === 'detected' || d.event === 'changed_asked_again')) await event(d.event, { total: loss.total, lines: loss.lines.length }, `${d.event}|${d.next.signature}`);
    // The same order, a second request on the portal: what "no duplicate requests" is there to stop.
    if (was && was.live && was.live.requestNumber && requestNumber && was.live.requestNumber !== requestNumber) await event('duplicate_request', { first: was.live.requestNumber, second: requestNumber }, `duplicate_request|${requestNumber}`);
    await event('live_requested_without_approval', { requestNumber }, `live_requested|${requestNumber || 'none'}`);
    return r.saveLossCase({ ...base, live });
  }
  if (!was) return null; // began before this was switched on
  const outcome = { live_approved: 'approved', live_rejected: 'rejected', live_withdrawn: 'withdrawn' }[kind];
  if (!outcome) return null;
  if (was.live && was.live.outcome === outcome) return null;
  const hours = was.live && was.live.requestedAt ? Math.round(((at - was.live.requestedAt) / 3600000) * 10) / 10 : null;
  await event(kind, { hours, why: why ? String(why).slice(0, 160) : null });
  return r.saveLossCase({ ...was, live: { ...was.live, outcome, outcomeAt: at, hours } });
}

// A LOSS WORD IN A CUSTOMER'S CHAT. Anything here is a fault, whoever caused it.
const LOSS_WORDS = /\b(loss|losses|below cost|base price|cost se kam|ghata|nuksan|nuksaan)\b/i;
function discloses(text) {
  const said = String(text || '');
  return LOSS_WORDS.test(said) || require('../teamNames').COST_TALK.test(said);
}
async function audit(r, row, { ours = false } = {}) {
  if (!enabled() || row.dir !== 'out' || row.delivery === 'failed' || ours || !discloses(row.text)) return false;
  await r.insertLossEvent({ dedupe_key: `disclosure|${row.msg_key}`, order_id: null, chat_key: row.chat_key, at: row.at, event: 'disclosure', actor: row.sender_kind, detail: { text: String(row.text || '').slice(0, 200) } });
  return true;
}

module.exports = { enabled, decide, observe, audit, discloses, approvalText, viewFor, signatureOf, CUSTOMER };
