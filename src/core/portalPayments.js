'use strict';
// A PAYMENT FINANCE APPROVED ON THE DEALER PORTAL, TOLD (founder, 24 Nov: "In case we have cheque or Card or UPI
// payemnt received in dealer portal and finance team approves that payment then we need to send notification to
// relevant user (agent, customer, customer group)").
//
// Two ways in:
//   - CHEQUES: the portal's cheque list (PDC) is read every 15 minutes; a cheque that reaches "verified" (finance's
//     approval) — or deposited / cleared, if it got there before we looked — is told once.
//   - CARD / UPI / BANK / CASH (and cheques too): the portal calls POST /api/portal/payment-status with the same key as
//     the order status (PORTAL_STATUS_API_KEY), when finance approves one.
// Who hears it: the customer's WhatsApp group when they have one (only there); else the customer's own number and
// the agent the portal maps to them. Outside someone's 24 hours, the order_update template carries the words.
// Each payment once. One already approved on WhatsApp by the collection group (the same cheque / UPI ref, core/
// paymentDupes) is not told again. The first look only learns what is already there: nobody is told history.
const store = require('../store');
const chatState = require('./chatState');

const EVERY_MS = 15 * 60 * 1000;
// { seenAt } not { at }: kept for good, a forgotten payment would be told again.
const told = chatState.slot('portalPayments.told');
const money = (v) => '₹' + Number(v || 0).toLocaleString('en-IN', { maximumFractionDigits: 2 });
const ten = (v) => String(v || '').replace(/\D/g, '').slice(-10);
const APPROVED_CHEQUE = /^(verified|deposited|cleared)$/i;
const MODES = { cheque: 'Cheque', upi: 'UPI', card: 'Card', bank: 'Bank transfer', neft: 'Bank transfer', rtgs: 'Bank transfer', imps: 'Bank transfer', cash: 'Cash' };

function line(p) {
  const kind = MODES[String(p.mode || '').toLowerCase()] || 'Payment';
  return [kind, p.ref ? (String(p.mode).toLowerCase() === 'cheque' ? 'no. ' : 'ref ') + p.ref : null, p.bank || null].filter(Boolean).join(' · ');
}

// The words: what came in, and what is still due when it can be read.
async function textFor(p, { forAgent = false, firm = '' } = {}) {
  let left = null;
  try {
    const d = await require('./payments').dueOf({ buyerId: p.accountId, name: firm });
    if (d && d.due != null) left = Number(d.due);
  } catch (_) {
    left = null;
  }
  const due = left == null ? null : left >= 1 ? `Abhi baaki: ${money(left)}` : 'Ab kuch baaki nahi.';
  const head = forAgent ? `✅ *${firm || 'Customer'}* ka payment approve ho gaya — ${money(p.amount)}` : `✅ Payment mil gaya — ${money(p.amount)}`;
  return [head, line(p), due, forAgent ? null : 'Shukriya! 🙏'].filter(Boolean).join('\n');
}

// One number: as text inside their 24 hours, else the order_update template with the same words.
async function toNumber(bot, phone, label, text) {
  const esc = require('./escalation');
  if (esc.windowOpen && esc.windowOpen(phone)) return bot.transport.sendText(phone, text);
  if (!bot.transport.sendTemplate) throw new Error('outside 24 hours, no template sender');
  const flat = text.replace(/\s*\n\s*/g, ' · ').slice(0, 900);
  return bot.transport.sendTemplate(phone, (process.env.ESCALATION_TEMPLATE || 'order_update').trim(), 'en', [
    { type: 'body', parameters: [{ type: 'text', text: label.slice(0, 60) }, { type: 'text', text: flat }] },
  ]);
}

// p: { key, mode, amount, ref, bank, accountId, firm? } -> { told: [...] } | { skipped }
async function announce(bot, p) {
  if (!bot || !bot.transport) return { skipped: 'no bot' };
  if (!p || !p.key || !p.accountId || !(Number(p.amount) > 0)) return { skipped: 'not enough to tell' };
  if (told.get(p.key)) return { skipped: 'already told' };
  // Already approved on WhatsApp (the collection group's OK told them then).
  if (p.ref) {
    const kind = String(p.mode || '').toLowerCase() === 'cheque' ? 'cheque' : String(p.mode || '').toLowerCase() === 'upi' ? 'upi' : null;
    const hit = require('./paymentDupes').find({ ocr: { kind, number: String(p.ref), amount: Number(p.amount) }, hashes: [] });
    if (hit) {
      told.set(p.key, { seenAt: Date.now(), via: 'whatsapp ' + hit.id });
      store.log('payments', `portal payment ${p.key} (${money(p.amount)}, account ${p.accountId}) was approved on WhatsApp as ${hit.id} — not told twice`);
      return { skipped: 'told on WhatsApp' };
    }
  }
  told.set(p.key, { seenAt: Date.now() });
  const portal = require('../integrations/dealerPortal');
  let firm = p.firm || '';
  if (!firm) firm = ((await portal.account(p.accountId).catch(() => null)) || {}).name || '';
  const out = [];
  const group = require('./groupCustomer').groupFor(p.accountId);
  if (group) {
    const text = await textFor(p, { firm });
    const id = await bot.transport.sendToChat(group, text).catch(() => null);
    if (id && bot.recordOutgoing) bot.recordOutgoing(group, id, text);
    if (id) out.push('group');
  } else {
    const phone = await portal.accountPhone(p.accountId).catch(() => null);
    if (phone) {
      const text = await textFor(p, { firm });
      try {
        await toNumber(bot, phone, 'Payment received', text);
        out.push('customer');
      } catch (e) {
        store.log('payments', `portal payment ${p.key}: customer not told — ` + String((e && e.message) || e).slice(0, 100));
      }
    }
    const agent = await require('./customerAgent').agentFor(p.accountId, firm).catch(() => null);
    const ap = agent && agent.phone ? '91' + ten(agent.phone) : null;
    if (ap && ten(ap) !== ten(phone) && !require('./agentMap').ourOwn(ap)) {
      try {
        await toNumber(bot, ap, `${firm || 'Customer'} payment`, await textFor(p, { forAgent: true, firm }));
        out.push('agent ' + (agent.name || ap));
      } catch (e) {
        store.log('payments', `portal payment ${p.key}: agent not told — ` + String((e && e.message) || e).slice(0, 100));
      }
    }
  }
  store.log('payments', `portal payment ${p.key} (${line(p)}, ${money(p.amount)}, ${firm || 'account ' + p.accountId}) approved — told: ${out.join(', ') || 'nobody (no group, number or agent)'}`);
  require('./approvalLog').record({ kind: 'payment', id: p.key, event: 'settled', by: 'Dealer Portal (finance)', customer: firm || null, detail: `${line(p)} approved on the portal`, amount: Number(p.amount) });
  return { told: out };
}

// ---- cheques, from the portal's list ----
const chequeOf = (c) => ({ key: 'pdc:' + c.txn_id, mode: 'cheque', amount: Number(c.pdc_amount) || 0, ref: c.pdc_number || null, bank: c.bank_name || null, accountId: Number(c.acc_id) || null, firm: c.dealer_name || '' });
async function checkOnce(bot) {
  const list = await require('../integrations/dealerPortal').pdcChequeList({});
  const approved = (list || []).filter((c) => APPROVED_CHEQUE.test(String(c.status || '').trim()));
  if (!told.get('__primed')) {
    for (const c of approved) told.set('pdc:' + c.txn_id, { seenAt: Date.now(), via: 'already there' });
    told.set('__primed', { seenAt: Date.now() });
    store.log('payments', `portal cheque watch started: ${approved.length} cheque(s) already approved — noted, nobody told`);
    return [];
  }
  const fresh = approved.filter((c) => !told.get('pdc:' + c.txn_id));
  const done = [];
  for (const c of fresh) {
    const r = await announce(bot, chequeOf(c)).catch((e) => ({ error: String((e && e.message) || e) }));
    done.push({ txn: c.txn_id, ...r });
  }
  return done;
}

// ---- card / UPI / bank / cash (and cheques), pushed by the portal ----
// -> { ev } | { error }
function checkPush(e) {
  const b = e || {};
  const accountId = Number(b.account_id || b.buyer_id || b.customer_id);
  const amount = Number(b.amount);
  const mode = String(b.mode || b.payment_mode || '').toLowerCase().trim();
  const id = String(b.payment_id || b.id || '').trim();
  const status = String(b.status || 'approved').toLowerCase();
  if (!accountId) return { error: 'account_id is required' };
  if (!(amount > 0)) return { error: 'amount must be more than 0' };
  if (!MODES[mode]) return { error: 'mode must be one of ' + Object.keys(MODES).join(', ') };
  if (!id) return { error: 'payment_id is required (the portal’s own id for this payment)' };
  if (!/^(approved|verified|received|success|cleared|deposited)$/.test(status)) return { error: 'only an approved payment is told (status "approved")' };
  return { ev: { key: 'push:' + id, mode, amount, ref: String(b.reference || b.utr || b.cheque_no || '').trim() || null, bank: String(b.bank || '').trim() || null, accountId } };
}

let timer = null;
function start(bot) {
  if (timer || String(process.env.PORTAL_PAYMENT_WATCH || 'on').toLowerCase() === 'off') return;
  const run = () => checkOnce(bot).catch((e) => store.log('payments', 'portal cheque watch: ' + String((e && e.message) || e).slice(0, 120)));
  setTimeout(run, 60 * 1000).unref?.();
  timer = setInterval(run, EVERY_MS);
  if (timer.unref) timer.unref();
}

module.exports = { start, checkOnce, announce, checkPush, _textFor: textFor, _told: told };
