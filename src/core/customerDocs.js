'use strict';
// THE CUSTOMER'S DOCUMENTS, AS SOON AS THEY ARE MADE (founder, 30 Oct: "all
// these thing send in customer group as soon as it come . if customer has no
// any group send him in personal msg and his agent (if assign)").
//
//   confirmed SO   the moment Confirm SO goes through (soReview.sendPdfs)
//   bill           once the confirmed invoice is made (orderUpdates, every 15 min)
//   credit note    accounts' "done CNR-…" (customerBot.decideCreditNote) — in
//                  words: the portal has no credit note PDF
//
// Only the bot's own orders and the credit notes agents ask for through it
// (founder, 30 Oct). Where it goes:
//   - the customer's group, when they have one (core/groupCustomer) — only there;
//   - else the customer's own number AND the agent the portal maps to them
//     (core/customerAgent). Outside someone's 24-hour window the order_update
//     template says it is ready and the document waits until they write.
// Each document once (by key); a chat that already has it is not sent it again.
const store = require('../store');
const chatState = require('./chatState');

const DAY = 24 * 60 * 60 * 1000;
const sent = chatState.slot('customerDocs.sent', { maxAgeMs: 30 * DAY }); // key -> { at, to: [] }
const held = chatState.slot('customerDocs.held', { maxAgeMs: 14 * DAY }); // phone (10) -> [{ key, make, label }]
const nowhere = chatState.slot('customerDocs.nowhere', { maxAgeMs: DAY }); // key -> when nobody was found to send it to
const told = chatState.slot('customerDocs.told', { maxAgeMs: 30 * DAY }); // key -> when the accounts team heard nobody can be sent it

const ten = (p) => String(p || '').replace(/\D/g, '').slice(-10);
const fileSafe = (s) => String(s || '').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim();

// OUR OWN NUMBERS ARE NOBODY TO SEND TO (founder, 4 Nov; live: the portal gives agent "Seema" the bot's
// own number on 8 of 117 accounts, WhatsApp refuses a message to itself with (#100), and Priyanka
// Motors' bill 3287 failed every 15 minutes from 2 Nov, reaching no one).
function ourOwn(phone) {
  const mine = Object.values(require('../config').bots || {}).map((b) => ten(b && b.number)).filter((p) => p.length === 10);
  return mine.includes(ten(phone));
}

// NOBODY CAN BE SENT IT, AND A PERSON CAN FIX THAT: the accounts team hears once. Only when no copy goes
// anywhere: `have` is the customer's own number, which the caller is sending to itself.
async function tellAccounts(bot, doc) {
  if (told.get(doc.key) || (doc.have || []).some(Boolean)) return;
  const team = { ...((require('../config').payments || {}).accountants || {}), ...(require('../config').creditNoteAccounts || {}) };
  const text = `⚠️ ${doc.label || 'A document'}${doc.firm ? ' for ' + doc.firm : ''} could not be sent. There is no customer number on the Dealer Portal, and the agent's number there is our bot's own. Please send it by hand and correct the number.`;
  let reached = false;
  for (const p of Object.keys(team)) {
    if (ourOwn(p)) continue;
    try {
      await require('./escalation').ensureWindow(bot.transport, p, 'A document could not be sent — details follow', doc.key).catch(() => {});
      await bot.transport.sendText(p, text);
      reached = true;
    } catch (e) {
      store.log('customer-docs', `${doc.key}: could not tell ${p}: ${String((e && e.message) || e).slice(0, 80)}`);
    }
  }
  // Not reached: tried again at the next look, six hours on.
  if (reached) told.set(doc.key, Date.now());
}

// What goes: { buffer, filename, caption } for a file, { text } for words. null = not made yet.
//   make: { kind: 'so', orderId, odooSoName, firm } | { kind: 'bill', so, invoiceNo, odoo } | { kind: 'text', text }
async function contentOf(make) {
  const portal = require('../integrations/dealerPortal');
  if (make.kind === 'text') return { text: make.text };
  if (make.kind === 'so') {
    const pdf = await portal.soPdf(make.orderId, make.odooSoName || null).catch(() => null);
    if (!pdf) return null;
    const title = fileSafe('SO ' + pdf.name + ' - Order ' + make.orderId + (make.firm ? ' - ' + make.firm : ''));
    return { buffer: pdf.buffer, filename: title + '.pdf', caption: title };
  }
  if (make.kind === 'bill') {
    const pdf = await portal.invoicePdf(make.so, { confirmedOnly: true }).catch(() => null);
    if (!pdf) return null;
    const title = fileSafe(['Bill', make.invoiceNo, '- Order', make.so].filter(Boolean).join(' '));
    return { billOrder: make.so, buffer: pdf, filename: title + '.pdf', caption: `🧾 Aapka bill ${make.invoiceNo || ''} — Order ${make.so}${make.odoo ? ' · SO ' + make.odoo : ''}`.replace(/\s+/g, ' ') };
  }
  return null;
}

// -> the message id, or null.
async function put(bot, chatId, c) {
  if (c.text) return bot.transport.sendToChat ? bot.transport.sendToChat(chatId, c.text) : bot.transport.sendText(chatId, c.text);
  const opts = c.billOrder ? await require('./convo/live').billReply(chatId, c.billOrder) : null;
  return opts ? bot.transport.sendDocument(chatId, c.buffer, c.filename, 'application/pdf', c.caption, opts) : bot.transport.sendDocument(chatId, c.buffer, c.filename, 'application/pdf', c.caption);
}

// One person, 1:1. Inside their 24-hour window: now. Outside it: the
// order_update template carries the notice (or the words themselves), and a
// file waits until they write (deliverHeld). -> true when told either way.
async function toPerson(bot, phone, key, make, label, c) {
  const p = '91' + ten(phone);
  const esc = require('./escalation');
  try {
    if (esc.windowOpen && esc.windowOpen(p)) {
      if (!(await put(bot, p + '@cloud', c))) return false;
      store.log('customer-docs', `${key}: sent to +${p}`);
      return true;
    }
    if (!bot.transport.sendTemplate) return false;
    const line = c.text ? String(c.text).replace(/\s+/g, ' ').replace(/[*_~]/g, '').slice(0, 500) : `${label} ban gaya. PDF ke liye yahan koi bhi message bhejiye`;
    await bot.transport.sendTemplate(p, (process.env.ESCALATION_TEMPLATE || 'order_update').trim(), 'en', [
      { type: 'body', parameters: [{ type: 'text', text: String(label).slice(0, 60) }, { type: 'text', text: line }] },
    ]);
    if (!c.text) held.set(ten(p), [...(held.get(ten(p)) || []).filter((x) => x.key !== key), { key, make, label }]);
    store.log('customer-docs', `${key}: template sent to +${p}${c.text ? '' : ', PDF kept until they write'}`);
    return true;
  } catch (e) {
    store.log('customer-docs', `${key}: NOT sent to +${p}: ` + String((e && e.message) || e).slice(0, 120));
    return false;
  }
}

// THE ACCOUNT'S OWN NUMBER ON THE DEALER PORTAL, when the order did not keep one (founder, 18 Nov: "r.k.motor why his
// msg delivery update not goes"; live, SO 4051: r. k. motors was chosen by name, the order kept phone null, and the SO
// PDF, the bill, dispatched and delivered all went only to the agent Rajeev — the portal has 9162572220). Never one of
// our own numbers or a sales agent's (some accounts carry the agent's). Kept 6 hours. -> '91XXXXXXXXXX' | null
const accountPhones = chatState.slot('customerDocs.accountPhone', { maxAgeMs: 6 * 60 * 60 * 1000 }); // buyerId -> { phone }
async function accountPhone(buyerId) {
  if (!buyerId) return null;
  const kept = accountPhones.get(String(buyerId));
  if (kept) return kept.phone || null;
  const a = await require('../integrations/dealerPortal').account(buyerId).catch(() => null);
  if (!a) return null; // not read: asked again next time
  const p = ten(a.mobile || a.phone);
  let ok = p.length === 10 && /^[6-9]/.test(p) && !ourOwn(p);
  try {
    if (ok && require('./salesOrder').isSalesPerson('91' + p)) ok = false;
  } catch (_) {
    /* a guard only */
  }
  accountPhones.set(String(buyerId), { phone: ok ? '91' + p : null });
  return ok ? '91' + p : null;
}

// THE ONE CALL. doc: { key, buyerId, firm, customerPhone, make, label,
// have: [chat ids / phones that already have it], content? }. -> where it went ([]).
// ONE AT A TIME PER DOCUMENT (Kalra Motors, 5 Dec: SO 239007 went to the group twice, 0.5 s apart — the staff punch
// and the portal's status push both shared it while the first was still posting). A second call while one is in
// flight waits for it and sends nothing.
const inFlight = new Map(); // key -> promise
async function share(bot, doc) {
  if (!bot || !bot.transport || !doc || !doc.key || !doc.make) return [];
  if (inFlight.has(doc.key)) {
    await inFlight.get(doc.key).catch(() => null);
    return [];
  }
  const p = shareOnce(bot, doc);
  inFlight.set(doc.key, p);
  try {
    return await p;
  } finally {
    inFlight.delete(doc.key);
  }
}
// A SEND OF THE SAME DOCUMENT MADE OUTSIDE share() (the SO in the chat it was punched from, core/soReview) takes the
// same turn (founder, 7 Dec, Kalra Motors: Order 5051's SO posted by the portal's status push, then again 5 s later by
// the punch's own send — the 5 Dec lock covered only share()). Waits for anything in flight, then runs fn.
async function exclusive(key, fn) {
  while (inFlight.has(key)) await inFlight.get(key).catch(() => null);
  const p = Promise.resolve().then(fn);
  inFlight.set(key, p);
  try {
    return await p;
  } finally {
    if (inFlight.get(key) === p) inFlight.delete(key);
  }
}
// Has this chat already got the document? (a group by its id, a person by ten digits)
function hasIt(key, chatId) {
  const was = sent.get(key);
  if (!was || !Array.isArray(was.to)) return false;
  const k = String(chatId || '').includes('@whapi') ? String(chatId) : ten(String(chatId || '').split('@')[0]);
  return was.to.includes(k);
}
async function shareOnce(bot, doc) {
  const was = sent.get(doc.key);
  if (was) return [];
  // NOBODY TO SEND IT TO — no group, no customer number, no agent on the
  // portal (31 Oct, live: five bills were fetched every 15 minutes and went
  // nowhere). Looked at again after six hours, and the PDF is not fetched for it.
  const none = nowhere.get(doc.key);
  if (none && Date.now() - none < 6 * 60 * 60 * 1000) return [];
  const have = new Set((doc.have || []).map((x) => (String(x).includes('@whapi') ? String(x) : ten(String(x).split('@')[0]))).filter(Boolean));
  // noGroup: the caller has tried the group already.
  const group = doc.buyerId && !doc.noGroup ? require('./groupCustomer').groupFor(doc.buyerId) : null;
  let people = null;
  let onlyOurs = false;
  const peopleOf = async () => {
    if (people) return people;
    const agent = doc.buyerId ? await require('./customerAgent').agentFor(doc.buyerId, doc.firm).catch(() => null) : null;
    const own = ten(doc.customerPhone).length === 10 ? doc.customerPhone : await accountPhone(doc.buyerId);
    const all = [...new Set([own, agent && agent.phone].map(ten).filter((p) => p.length === 10))];
    people = all.filter((p) => !ourOwn(p));
    if (people.length < all.length) {
      onlyOurs = !people.length;
      store.log('customer-docs', `${doc.key}${doc.firm ? ' (' + doc.firm + ')' : ''}: the number on record is our own bot's — not sent to it`);
    }
    return people;
  };
  if (!group && !(await peopleOf()).length) {
    nowhere.set(doc.key, Date.now());
    if (onlyOurs) await tellAccounts(bot, doc);
    store.log('customer-docs', `${doc.key}${doc.firm ? ' (' + doc.firm + ')' : ''}: no group, no customer number, no agent on the portal — nothing sent (looked at again in 6 hours)`);
    return [];
  }
  const c = doc.content || (await contentOf(doc.make)); // content: already in hand
  if (!c) {
    store.log('customer-docs', `${doc.key}: not made yet — nothing sent`);
    return [];
  }
  const to = [];
  if (group) {
    if (have.has(group)) to.push(group);
    else if (await put(bot, group, c).catch(() => null)) to.push(group);
    else {
      // A customer with a group hears only there (founder, 23 Nov): not sent 1:1 instead; not marked, so the caller's
      // next try (the SO PDF looks again after 2 and 10 minutes) posts it in the group.
      store.log('customer-docs', `${doc.key}: the group ${group} refused it — not sent 1:1, kept to post when the group number works`);
      // Sent again by core/groupRetry (14 Dec): the document is made again then, not kept.
      const { content, ...keep } = doc;
      require('./groupRetry').add('doc:' + doc.key, 'doc', { doc: keep }, `${doc.key}${doc.firm ? ' (' + doc.firm + ')' : ''} to ${group}`);
      return [];
    }
  }
  if (!to.length) {
    for (const p of await peopleOf()) {
      if (have.has(p)) to.push(p);
      else if (await toPerson(bot, p, doc.key, doc.make, doc.label || doc.key, c)) to.push(p);
    }
  }
  // Marked once anyone has it: a retry would send the rest a second copy.
  if (to.length) sent.set(doc.key, { at: Date.now(), to });
  store.log('customer-docs', `${doc.key}${doc.firm ? ' (' + doc.firm + ')' : ''}: ${to.length ? 'to ' + to.join(', ') : 'went nowhere'}`);
  return to;
}

// They wrote: the files kept while their window was shut go now.
async function deliverHeld(bot, chatId, from) {
  const k = ten(from);
  const kept = k ? held.get(k) : null;
  if (!kept || !kept.length) return 0;
  held.delete(k);
  let n = 0;
  for (const h of kept) {
    const c = await contentOf(h.make).catch(() => null);
    if (c && (await put(bot, chatId, c).catch(() => null))) n++;
    else store.log('customer-docs', `${h.key}: kept PDF NOT sent to +91${k}`);
  }
  return n;
}

// A document the group refused (core/groupRetry): posted once the number works again; one sent since is done.
require('./groupRetry').handle('doc', async (bot, { doc }) => Boolean(sent.get(doc.key)) || (await share(bot, doc)).length > 0);

module.exports = { share, exclusive, hasIt, deliverHeld, ourOwn, accountPhone, _sent: sent, _held: held, _nowhere: nowhere, _told: told };
