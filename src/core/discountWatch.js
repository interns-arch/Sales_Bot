'use strict';
// A DISCOUNT RULE WAITING ON THE PORTAL'S SUPER ADMIN.
//
// Founder, 28 Sep: "super admin approve the discount manually, and for
// discount approval don't send to sales head - directly send to dealer portal
// for approval, and as it is approved customers are able to punch orders with
// the discount, same time it gets approved".
//
// So the bot writes the rule to the portal as PENDING and nothing else; the
// Super Admin approves it on the portal; the portal applies it at the next
// order punch. This watches the rules the bot wrote and tells the agent who
// asked the moment one is approved (or rejected) - so nobody has to keep
// opening the portal to find out, and nobody is told "done" before it is.
const store = require('../store');
const chatState = require('./chatState');

const waiting = chatState.slot('discount.awaitingPortal'); // ruleId -> { chatId, name, what, at }
const EVERY_MS = 5 * 60 * 1000;
const GIVE_UP_MS = 14 * 24 * 60 * 60 * 1000;

// customerPhone: the CUSTOMER the rule is for (founder, 29 Sep: "the approved
// msg goes to agent but not to customer ... send msg to both that agent and
// customer"). Told too, on their own number, when the portal approves it.
// requestId: the DSC-… it came from, so the day's report pairs the Super
// Admin's decision with the WhatsApp one.
// batchId: the bulk batch (core/bulkDiscount) it came in — its rules are told
// together, one message per pass, not one each.
function watch(ruleId, { chatId, name, what, customerPhone, customerName, requestId, batchId }) {
  if (!ruleId || !chatId) return;
  waiting.set(String(ruleId), { chatId, name: name || null, what: what || null, customerPhone: customerPhone || null, customerName: customerName || null, requestId: requestId || null, batchId: batchId || null, at: Date.now() });
  store.log('discount', `rule ${ruleId} is waiting for the Super Admin on the portal (${name || what || ''})`);
}

function pending() {
  return [...waiting.entries()].map(([ruleId, w]) => ({ ruleId, ...w }));
}

// One pass. -> [{ ruleId, status }] for the rules it reported on.
async function checkOnce(bot) {
  const list = pending();
  if (!list.length) return [];
  const portal = require('../integrations/dealerPortal');
  let rules;
  try {
    rules = await portal.listDiscountRules();
  } catch (e) {
    store.log('discount', 'could not read the rules to check approvals: ' + String((e && e.message) || e).slice(0, 100));
    return [];
  }
  const lang = require('./lang');
  const done = [];
  const groups = new Map(); // batchId -> what the Super Admin decided on its rules this pass
  for (const w of list) {
    const r = rules.find((x) => String(x.rule_id || x.id) === String(w.ruleId));
    const status = r ? String(r.approval_status || '').toUpperCase() : 'GONE';
    const label = w.name || (r && r.rule_name) || `rule #${w.ruleId}`;
    const t = lang.for(w.chatId);
    let text = null;
    if (status === 'APPROVED') {
      text = t(
        `✅ ${label} (rule #${w.ruleId}) is approved on the Dealer Portal — orders punched from now get the discount.`,
        `✅ ${label} (rule #${w.ruleId}) Dealer Portal pe approve ho gaya — ab se order pe discount lagega.`,
      );
    } else if (status === 'REJECTED') {
      text = t(`❌ ${label} (rule #${w.ruleId}) was rejected on the Dealer Portal — no discount.`, `❌ ${label} (rule #${w.ruleId}) Dealer Portal pe reject ho gaya — discount nahi lagega.`);
    } else if (status === 'GONE') {
      text = t(`${label} (rule #${w.ruleId}) is no longer on the Dealer Portal.`, `${label} (rule #${w.ruleId}) ab Dealer Portal pe nahi hai.`);
    } else if (Date.now() - w.at > GIVE_UP_MS) {
      waiting.delete(String(w.ruleId));
      store.log('discount', `rule ${w.ruleId} still ${status} after 14 days — no longer watched`);
      continue;
    }
    if (!text) continue;
    waiting.delete(String(w.ruleId));
    // The Super Admin's decision, for the day's report: "approved" there is
    // the only approval that gives a discount (founder, 8 Oct).
    if (status === 'APPROVED' || status === 'REJECTED') {
      try {
        require('./approvalLog').record({ kind: 'discount', id: w.requestId || 'RULE-' + w.ruleId, event: status === 'APPROVED' ? 'portal approved' : 'portal rejected', by: 'Super Admin', customer: w.customerName || null, detail: `rule #${w.ruleId} ${label}` });
      } catch (_) {
        /* the log is a record, not a gate */
      }
    }
    // A BULK BATCH'S RULES are told together, after this pass (below).
    if (w.batchId) {
      const g = groups.get(w.batchId) || { chatId: w.chatId, customerPhone: w.customerPhone, customerName: w.customerName, approved: [], rejected: [], gone: [] };
      (status === 'APPROVED' ? g.approved : status === 'REJECTED' ? g.rejected : g.gone).push({ label, ruleId: w.ruleId, r });
      groups.set(w.batchId, g);
      done.push({ ruleId: w.ruleId, status, told: ['with its batch'] });
      continue;
    }
    // THE CUSTOMER TOO — only on an approval (founder, 8 Oct: "if in portal
    // discount rejected then discount not shown in anywhere, discount only
    // show when it approve by super admin"). A rejection reaches the agent,
    // never the customer.
    const custChat = w.customerPhone && status === 'APPROVED' ? store.normPhone(w.customerPhone) + '@cloud' : null;
    const toCustomer = custChat && custChat.split('@')[0] !== String(w.chatId).split('@')[0] ? customerText(status, r, w, lang.for(custChat)) : null;
    if (toCustomer) text += t('\n\nThe customer has been told as well.', '\n\nCustomer ko bhi bata diya hai.');
    const told = [];
    try {
      const id = await bot.transport.sendToChat(w.chatId, text);
      if (bot.recordOutgoing) bot.recordOutgoing(w.chatId, id, text);
      told.push('agent');
    } catch (e) {
      store.log('discount', `could not tell ${w.chatId} about rule ${w.ruleId}: ` + String((e && e.message) || e).slice(0, 80));
    }
    if (toCustomer) {
      try {
        const phone = custChat.split('@')[0];
        await require('./escalation').ensureWindow(bot.transport, phone, 'Your discount — details follow', w.customerName || 'Discount').catch(() => {});
        const id = await bot.transport.sendToChat(custChat, toCustomer);
        if (bot.recordOutgoing) bot.recordOutgoing(custChat, id, toCustomer);
        told.push('customer ' + phone);
      } catch (e) {
        store.log('discount', `could not tell the customer ${w.customerPhone} about rule ${w.ruleId}: ` + String((e && e.message) || e).slice(0, 80));
      }
    }
    done.push({ ruleId: w.ruleId, status, told });
    store.log('discount', `rule ${w.ruleId} is ${status} on the portal — told: ${told.join(', ') || 'nobody'}`);
  }
  // One message per batch to the agent, and one to the customer for what was
  // approved — never one per rule (a sheet can hold fifty).
  for (const [batchId, g] of groups) {
    const t = lang.for(g.chatId);
    const list = (xs) => xs.map((x) => `• ${x.label} (#${x.ruleId})`).join('\n');
    const parts = [
      g.approved.length ? t(`✅ ${g.approved.length} approved on the Dealer Portal — orders get the discount from now:\n${list(g.approved)}`, `✅ ${g.approved.length} Dealer Portal pe approve — ab se order pe discount lagega:\n${list(g.approved)}`) : null,
      g.rejected.length ? t(`❌ ${g.rejected.length} rejected on the Dealer Portal — no discount:\n${list(g.rejected)}`, `❌ ${g.rejected.length} Dealer Portal pe reject — discount nahi lagega:\n${list(g.rejected)}`) : null,
      g.gone.length ? t(`${g.gone.length} no longer on the Dealer Portal:\n${list(g.gone)}`, `${g.gone.length} ab Dealer Portal pe nahi:\n${list(g.gone)}`) : null,
    ].filter(Boolean);
    const custChat = g.customerPhone && g.approved.length ? store.normPhone(g.customerPhone) + '@cloud' : null;
    const toCustomer = custChat && custChat.split('@')[0] !== String(g.chatId).split('@')[0];
    const head = t(`Bulk discount ${batchId}${g.customerName ? ' — ' + g.customerName : ''}:`, `Bulk discount ${batchId}${g.customerName ? ' — ' + g.customerName : ''}:`);
    try {
      const text = [head, ...parts].join('\n\n') + (toCustomer ? t('\n\nThe customer has been told as well.', '\n\nCustomer ko bhi bata diya hai.') : '');
      const id = await bot.transport.sendToChat(g.chatId, text);
      if (bot.recordOutgoing) bot.recordOutgoing(g.chatId, id, text);
    } catch (e) {
      store.log('discount', `could not tell ${g.chatId} about batch ${batchId}: ` + String((e && e.message) || e).slice(0, 80));
    }
    if (toCustomer) {
      const ct = lang.for(custChat);
      const who = g.customerName ? g.customerName + ' ji' : 'ji';
      const lines = g.approved.map((x) => {
        const r = x.r || {};
        const on = String(r.rule_type).toUpperCase() === 'ITEM' ? r.part_no : r.brand ? r.brand + ' parts' : 'all parts';
        return `• ${on} — ${r.discount_value}%`;
      });
      const msg = ct(`Good news, ${who} — these discounts are now set on your account and apply on your orders from now:\n${lines.join('\n')}\nThank you for your business!`, `Khushkhabri ${who} — aapke account pe ye discount set ho gaye, ab se aapke orders pe lagenge:\n${lines.join('\n')}\nDhanyavaad!`);
      try {
        await require('./escalation').ensureWindow(bot.transport, custChat.split('@')[0], 'Your discount — details follow', g.customerName || 'Discount').catch(() => {});
        const id = await bot.transport.sendToChat(custChat, msg);
        if (bot.recordOutgoing) bot.recordOutgoing(custChat, id, msg);
      } catch (e) {
        store.log('discount', `could not tell the customer about batch ${batchId}: ` + String((e && e.message) || e).slice(0, 80));
      }
    }
    store.log('discount', `batch ${batchId}: ${g.approved.length} approved, ${g.rejected.length} rejected, ${g.gone.length} gone on the portal — told together`);
  }
  return done;
}

// What the CUSTOMER reads: their discount in plain words, as the portal has
// it now (the value the Super Admin approved, which may differ from the ask).
function customerText(status, r, w, t) {
  const who = w.customerName ? w.customerName + ' ji' : 'ji';
  const on = r ? (String(r.rule_type).toUpperCase() === 'ITEM' ? 'part ' + r.part_no : r.brand ? r.brand + ' parts' : 'all parts') : null;
  const pct = r && r.discount_value != null ? r.discount_value + '%' : null;
  const till = r && r.valid_to ? new Date(r.valid_to).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : null;
  return t(
    `Good news, ${who} — a ${pct ? pct + ' ' : ''}discount${on ? ' on ' + on : ''} is now set on your account${till ? ', valid till ' + till : ''}. It applies on your orders from now. Thank you for your business!`,
    `Khushkhabri ${who} — aapke account pe${on ? ' ' + on + ' par' : ''} ${pct ? pct + ' ka ' : ''}discount set ho gaya hai${till ? ', ' + till + ' tak' : ''}. Ab se aapke orders pe lagega. Dhanyavaad!`,
  );
}

let timer = null;
function start(bot) {
  if (timer) return;
  timer = setInterval(() => checkOnce(bot).catch(() => {}), EVERY_MS);
  if (timer.unref) timer.unref();
}

module.exports = { watch, pending, checkOnce, start, _clear: () => waiting.clear() };
