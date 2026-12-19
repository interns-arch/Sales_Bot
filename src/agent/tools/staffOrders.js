'use strict';
// Parts the discount form offered for a pick, per chat (a numbered pick names one the agent never typed).
const OFFERED = new Map();
// THE STAFF ASSISTANT TAKES AN ORDER ITSELF (founder, 9 Oct: "make the agent
// fully agentic no regex or deterministic code used").
//
// Until now a salesman's order went through ONE tool, `desk`, which typed his
// words into the regex desk (bots/customerBot + core/salesOrder) — and the
// desk decided what "Final", "8 order krdo" or "haan" meant. 8 Oct, live,
// Bhupendra: "Final" became the same line again (x8 -> x16) and "8 order krdo"
// was read as nothing; he was told the order was punched and it never was.
//
// Here the MODEL decides — which customer, what goes in the cart, when he has
// said to place it — and these tools only DO: search the accounts, set the
// customer, change the cart, place the order. The cart tools are the
// customers' own (agent/tools/orders), run for the customer this salesman has
// chosen (core/salesOrder keeps who that is, exactly as the desk did), so the
// pricing, the payment hold, the approval route and the one-punch lock are the
// same code as before.
const { tool } = require('langchain');
const { z } = require('zod');

const store = require('../../store');
const orders = require('../../core/orders');
const salesOrder = require('../../core/salesOrder');
const chatState = require('../../core/chatState');
const cart = require('./orders');

// What find_customer last showed this chat: use_customer picks from it.
const found = chatState.slot('staffTools.found');
const customerMatch = require('../../core/customerMatch');

const cfgOf = (config) => (config && config.configurable) || {};
const chatOf = (config) => cfgOf(config).chatId || null;
const t = (chatId) => require('../../core/lang').for(chatId);

const shortRow = (r, i) => ({
  n: i + 1,
  accountId: Number(r.id),
  name: r.name || null,
  phone: r.phone || r.mobile || null,
  gst: r.gst_no || null,
  place: r.state_name || null,
});

// THE NAME THEY TYPED, HOWEVER THEY SPELT IT (founder, 4 Nov; core/customerMatch):
// one account opens at once, several are a list to choose from (founder, 4 Nov: "if
// only one customer has then show his detail directly"), never a flat "not found".
// In a list, another agent's or an unmapped customer's number shows only in part.
const maskPhone = (p) => {
  const d = String(p || '').replace(/\D/g, '').slice(-10);
  return d.length === 10 ? d.slice(0, 2) + 'xxxxxx' + d.slice(-2) : null;
};
// The full address of an account row, as one line: street, city, state, PIN (the PIN once).
function fullAddress(r) {
  const raw = r.raw || {};
  const street = String(r.addr || r.address || raw.address || raw.addr || '').replace(/\s+/g, ' ').replace(/[,\s]+$/, '').trim();
  const pin = String(r.pin || r.pincode || raw.pincode || raw.pin || '').replace(/\D/g, '');
  const bits = [street];
  for (const p of [r.city || r.city_name || raw.city, r.state || r.state_name || raw.state]) if (p && !street.toLowerCase().includes(String(p).toLowerCase())) bits.push(String(p).trim());
  let out = bits.filter(Boolean).join(', ');
  if (pin.length === 6 && !out.includes(pin)) out += (out ? ' – ' : '') + pin;
  return out;
}
const isGroupChat = (chatId) => /@whapi|@sensibot|@g\.us/.test(String(chatId || ''));

function confirmText(rows, chatId, from, fullPhones) {
  const say = t(chatId);
  // IN A PRIVATE CHAT: THE REGISTERED PHONE AND THE FULL ADDRESS OF EACH (founder, 5 Dec: "display the registered phone
  // number and complete address for each customer … to avoid customer confusion"). In a group, where customers read,
  // only the name and the place, as before.
  const group = isGroupChat(chatId);
  const line = (r) => {
    const phone = r.phone || r.mobile;
    if (!group) {
      const p = String(phone || '').replace(/\D/g, '').slice(-10);
      const addr = fullAddress(r);
      return [`*${r.name}*`, `   ${say('Phone', 'Phone No.')}: ${p.length === 10 ? p : say('not on record', 'record mein nahi')}`, `   ${say('Address', 'Address')}: ${addr || say('not on record', 'record mein nahi')}`].join('\n');
    }
    const shown = fullPhones || customerMatch.isOwn(r, from) ? phone : maskPhone(phone);
    const place = r.city || r.city_name || r.state_name || r.state;
    return [`*${r.name}*`, place, shown].filter(Boolean).join(', ');
  };
  if (rows.length === 1) return say(`Is this the customer?\n${line(rows[0])}\n\n(yes / no)`, `Kya ye customer hai?\n${line(rows[0])}\n\n(haan / nahi)`);
  const list = rows.map((r, i) => `${i + 1}. ${line(r)}`).join(group ? '\n' : '\n\n');
  return say(
    `Which one is it?\n${list}\n\nSend the number. If it is none of these, send the customer's phone number or area, or say "new account".`,
    `Inme se kaun sa hai?\n${list}\n\nNumber bhejiye. Inme nahi hai to customer ka phone number ya area bhejiye, ya "naya account" boliye.`,
  );
}

async function openRow(row, last, config, { learn = true } = {}) {
    const chatId = chatOf(config);
    // The bot's own copy found them: the account itself is read by its id, for its
    // balance and details as they are now (founder, 4 Nov).
    if (row.credit_limit === undefined) {
      const fresh = await require('../../integrations/dealerPortal').account(row.id).catch(() => null);
      if (fresh && Number(fresh.id) === Number(row.id)) Object.assign(row, fresh);
    }
    // Only what they picked is learned: one opened by itself may be the wrong one.
    if (learn) customerMatch.remember(last.query, row.id, cfgOf(config).phone);
    // The same two steps the desk takes when a salesman picks from its list.
    salesOrder.start(chatId, [row], null, 'order');
    const chosen = await salesOrder.choose(chatId, 0);
    if (!chosen || !chosen.customer) return { error: 'the account could not be opened — try again' };
    // Remembered against this staff member, so their customers' names are known next time (core/staffCustomers).
    require('../../core/staffCustomers').note(cfgOf(config).phone, { id: row.id, name: row.name || chosen.customer.name });
    // ONE CART PER CUSTOMER (14 Oct, live, Shubham: "kalra ka cart" showed
    // Priyanka Motors' parts — the cart is the chat's, so it followed him to
    // the next customer, priced and billed as Priyanka's). Another customer's
    // cart is set aside, not closed, and comes back when they are chosen again.
    const buyer = Number(chosen.customer.buyerId || row.id);
    const ownerOf = (o) => Number((o.portalCustomer && o.portalCustomer.buyerId) || (o.customer && o.customer.buyerId) || 0);
    const inHand = orders.findDraft(chatId);
    let setAside = null;
    let restored = null;
    if (inHand && inHand.lines.length && ownerOf(inHand) && ownerOf(inHand) !== buyer) {
      inHand.status = 'parked';
      setAside = { orderId: inHand.id, customer: (inHand.portalCustomer && inHand.portalCustomer.name) || null, items: inHand.lines.length };
    }
    if (!orders.findDraft(chatId)) {
      const back = store.orders().filter((o) => o.chatId === chatId && o.status === 'parked' && ownerOf(o) === buyer).pop();
      if (back) {
        back.status = 'draft';
        back.quotedAt = new Date().toISOString();
        restored = { orderId: back.id, items: back.lines.length };
      }
    }
    if (setAside || restored) {
      store.save();
      store.log('staff-tools', `${chatId}: cart ${setAside ? setAside.orderId + ' (' + setAside.customer + ') set aside' : ''}${setAside && restored ? '; ' : ''}${restored ? restored.orderId + ' back for ' + row.name : ''}`);
    }
    // The account row itself, for the ledger, invoices and orders below.
    found.set(chatId, { ...last, chosen: row, at: Date.now() });
    // THE CUSTOMER'S OWN GROUP (founder, 4 Nov; live, Khalsa Motors: an agent's "55810m75J30 4 pcs"
    // posted the account's GST, phone and address in the group, and the part went unanswered).
    const inTheirGroup = /@whapi|@sensibot|@g\.us/.test(String(chatId)) && Boolean(require('../../core/groupCustomer').get(chatId));
    let card = null;
    if (!inTheirGroup) {
      try {
        card = await salesOrder.customerCard(row, t(chatId), { viewer: (cfgOf(config) || {}).phone, chatId });
      } catch (_) {
        card = null;
      }
    }
    store.log('staff-tools', `${chatId}: use_customer ${row.id} ${row.name}`);
    return {
      customer: { accountId: chosen.customer.buyerId || Number(row.id), name: chosen.customer.name || row.name },
      card,
      ...(setAside ? { otherCartSetAside: `${setAside.customer || 'the previous customer'}'s cart (${setAside.items} item(s)) is kept aside — it comes back when they are chosen again; it is NOT this customer's` } : {}),
      ...(restored ? { cartRestored: `this customer's earlier cart (${restored.items} item(s)) is back — show_cart shows it` } : {}),
      next: inTheirGroup
        ? "this is the customer's own group: never show their account details here. Carry on with what was just asked; if parts were named, check them now"
        : 'the cart and the order are for this customer now; ask what to order',
    };
}

const findCustomer = tool(
  async ({ phone, gst, name }, config) => {
    const chatId = chatOf(config);
    const from = cfgOf(config).phone;
    let rows = [];
    if (phone || gst) {
      const key = phone ? { phone: '91' + store.normPhone(phone).slice(-10) } : { gst: String(gst).trim().toUpperCase() };
      rows = await salesOrder.findByKey(key).catch(() => []);
      if (!rows.length) rows = customerMatch.byKey(key);
    } else if (name) {
      try {
        rows = (await customerMatch.find(name, { phone: from })).top || [];
      } catch (e) {
        // Logged (founder, 28 Nov; live: Shubham Singh Rajput's "Tirupati motor" failed 5 times on a missing ai.model,
        // and nothing in the log said so).
        store.log('staff-tools', `${chatId}: find_customer ${name} FAILED: ${String((e && e.message) || e).slice(0, 120)}`);
        return JSON.stringify({ error: 'the customer list could not be read just now — try again in a minute' });
      }
    } else return JSON.stringify({ error: 'give a phone number, a GST number or a name' });
    rows = (rows || []).slice(0, 8);
    if (chatId) found.set(chatId, { rows, query: name || null, at: Date.now() });
    store.log('staff-tools', `${chatId}: find_customer ${phone || gst || name} -> ${rows.length}`);
    const say = t(chatId);
    // A PART NUMBER IS NOT A CUSTOMER (founder, 7 Nov: "check shubham maurya todays msg log"; live, Shubham:
    // "P001034" six times, each searched as a customer — "ye kaun sa customer hai" — while the portal had it
    // as a part). No customer by that name and the portal has that exact part number: it is said so, and
    // the agent checks it as a part. The portal's answer decides, not the look of the words.
    if (!rows.length && name && !/\s/.test(String(name).trim())) {
      const want = String(name).toUpperCase().replace(/[^A-Z0-9]/g, '');
      const hit = want.length >= 4 ? await require('../../integrations/dealerPortal').searchByName(String(name).trim(), 5).then((r) => ((r && r.top) || []).find((p) => String(p.partNo || '').toUpperCase().replace(/[^A-Z0-9]/g, '') === want), () => null) : null;
      if (hit) {
        store.log('staff-tools', `${chatId}: find_customer ${name}: no customer, but a part number on the portal — checked as a part`);
        return JSON.stringify({
          found: 0,
          isPartNumber: true,
          part: { partNo: hit.partNo, name: hit.name || null },
          next: `"${name}" is a PART NUMBER on the portal (${hit.partNo}${hit.name ? ' — ' + hit.name : ''}), not a customer. Do not search customers for it again. Check it as a part now with your part tools, for the customer that is open; if no customer is open, check it and ask which customer it is for.`,
        });
      }
    }
    if (!rows.length) {
      return JSON.stringify({
        found: 0,
        show: say(
          'I could not tell which customer this is. Send their phone number or area, or say "new account".',
          'Ye kaun sa customer hai, samajh nahi aaya. Customer ka phone number ya area bhejiye, ya "naya account" boliye.',
        ),
        showRule: 'Reply by pasting "show" exactly as it is.',
      });
    }
    // ONE ACCOUNT: OPEN, WITH ITS DETAILS (founder, 4 Nov; live, Shubham Maurya: "Khalsa
    // motors" got "Kya ye customer hai?" with only one account to ask about).
    if (rows.length === 1 && chatId) {
      const opened = await openRow(rows[0], found.get(chatId), config, { learn: false }).catch(() => null);
      if (opened && opened.customer) {
        store.log('staff-tools', `${chatId}: find_customer ${phone || gst || name}: one account, opened`);
        return JSON.stringify({ found: 1, opened: true, ...opened, next: 'This is the only match and it is open now: paste "card" and ask what to order. If they say it is not this one, ask for the phone number or the area, and find_customer again.' });
      }
    }
    const fullPhones = Boolean(phone || gst) || require('../../config').adminNumbers.includes(from);
    const customers = rows.map(shortRow).map((c, i) => (fullPhones || customerMatch.isOwn(rows[i], from) ? c : { ...c, phone: maskPhone(c.phone) }));
    if (phone || gst) {
      return JSON.stringify({ found: rows.length, customers, next: 'show the list numbered and ask which one; then use_customer with its accountId' });
    }
    return JSON.stringify({
      found: rows.length,
      customers,
      show: confirmText(rows, chatId, from, fullPhones),
      showRule: 'Reply by pasting "show" exactly as it is — every line, nothing reworded, dropped or added.',
      next: 'The name may be misspelt, so nothing is chosen yet: wait for their answer. Their number, "haan", or the name of one listed -> use_customer with its accountId. "Nahi", or none of these -> ask for the phone number or the area. Another name, phone or area -> find_customer again.',
    });
  },
  {
    name: 'find_customer',
    description:
      'Find a customer account by the phone number, the GST number or the name the staff member gave. Give ONE of the three. A name may be misspelt: it finds the closest accounts. One account: it is opened, with its card. Several: a list to choose from, none chosen.',
    schema: z.object({
      phone: z.string().optional().describe('a 10-digit mobile number, as written'),
      gst: z.string().optional().describe('a 15-character GSTIN'),
      name: z.string().optional().describe('the shop or customer name as written, with its area if they gave one'),
    }),
  },
);

const useCustomer = tool(
  async ({ accountId }, config) => {
    const chatId = chatOf(config);
    if (!chatId) return JSON.stringify({ error: 'no chat' });
    const last = found.get(chatId);
    const row = last && (last.rows || []).find((r) => Number(r.id) === Number(accountId));
    if (!row) return JSON.stringify({ error: 'that account was not in the last find_customer result — call find_customer first' });
    return JSON.stringify(await openRow(row, last, config));
  },
  {
    name: 'use_customer',
    description: 'Work for this customer from now on: every cart and order tool acts for them. Pass the accountId from find_customer. Returns their details (balance, agent) to show.',
    schema: z.object({ accountId: z.number().describe('the accountId from find_customer') }),
  },
);

// The customer's own cart tool, run for the customer this salesman has chosen.
function forChosen(base) {
  return tool(
    async (input, config) => {
      const c = cfgOf(config);
      const customer = c.chatId ? salesOrder.activeCustomer(c.chatId) : null;
      if (!customer) return JSON.stringify({ error: 'no customer is chosen yet — find_customer, then use_customer' });
      return base.invoke(input, { configurable: { ...c, customer } });
    },
    { name: base.name, description: 'For the customer chosen with use_customer. ' + base.description, schema: base.schema },
  );
}

const showCart = forChosen(cart.showCart);
// LOOKING IS NOT ORDERING (founder, 15 Oct, Pratik Sales: Vinod Automobile
// Reg was chosen on 13 Oct and never closed, so two days later his bare part
// numbers — "just searching for the part availability" — went into Vinod's
// cart). A customer chosen hours ago, with the cart untouched as long: the
// parts are shown in full and he is asked whether they are for that
// customer's cart. Only his yes (forThisCustomer) adds them.
const STALE_MS = 2 * 60 * 60 * 1000;
const baseAdd = forChosen(cart.addToOrder);
function chosenLongAgo(chatId) {
  const picked = found.get(chatId);
  const chosenAt = picked && picked.chosen ? Number(picked.at) || 0 : 0;
  const draft = orders.findDraft(chatId);
  const touchedAt = draft && draft.lines.length ? Date.parse(draft.quotedAt || draft.createdAt) || 0 : 0;
  return Date.now() - Math.max(chosenAt, touchedAt) > STALE_MS;
}

// A CATALOGUE NUMBER WITH SPACES IN IT, AS THEY WROTE IT (founder, 7 Dec; live, Amit Kumar, Shreem
// Automobiles: "CT002 THROTTLE BODY 500ML 25pcs" went in as CT002, the 150 ml can, three times — the
// agent passed only the first word). When their own line holds a longer number that the catalogue has
// whole (core/parts exactNumbers), that number is used. A quantity is never part of it: "CT00335 1"
// must not become CT003351, another oil.
const isQtyWord = (w) => /^\d+(pcs?|pc|pieces?|nos?|qty)?$/i.test(w);
async function wholeNumbersAsWritten(items, body) {
  const list = items || [];
  const norm = require('../../core/parts/parse').normPartNo;
  const lines = String(body || '').split('\n').map((l) => l.trim().split(/\s+/).filter(Boolean));
  const longer = new Map(); // item index -> the longer spellings on their line, longest first
  list.forEach((it, i) => {
    const want = norm(it && it.partNumber);
    if (want.length < 3) return;
    const texts = [];
    for (const words of lines) {
      const at = words.findIndex((w) => norm(w) === want);
      if (at < 0) continue;
      let end = at + 1;
      while (end < words.length && !isQtyWord(words[end])) end++;
      for (let e = end; e > at + 1; e--) texts.push(words.slice(at, e).join(' '));
    }
    if (texts.length) longer.set(i, texts);
  });
  if (!longer.size) return list;
  const known = await require('../../core/parts').exactNumbers([...longer.values()].flat()).catch(() => null);
  if (!known || !known.size) return list;
  return list.map((it, i) => {
    const whole = (longer.get(i) || []).map((t) => known.get(norm(t))).find(Boolean);
    if (!whole || norm(whole) === norm(it.partNumber)) return it;
    store.log('staff-tools', `"${it.partNumber}" is "${whole}" as they wrote it — the whole catalogue number used`);
    return { ...it, partNumber: whole };
  });
}

// A LIST GOES THROUGH take_list, WHATEVER TOOL THE AGENT REACHED FOR (founder, 4 Nov; live,
// Bhupendra: 8 lines taken line by line, the horn known but never added, and the reply said
// Prateek Sir had it). add_to_order and ask_a_person hand such a message back once, to be sent
// with the agent's own reading of each line; a second try starts the list from the message
// itself. null: not a list, carry on.
const listTurns = new Map(); // chatId -> { id, refusedAt, started }
const SAME_STEP_MS = 1500; // calls made together are one attempt
async function listFirst(config) {
  const c = cfgOf(config);
  const m = c.message;
  if (!m || m._followUp || !c.chatId || !listJob.readsAsList(m.body)) return null;
  if (!salesOrder.activeCustomer(c.chatId) || chosenLongAgo(c.chatId)) return null;
  if (require('../../core/agentPick').get(c.chatId)) return null; // their answer to a numbered question
  const id = m.id || m.body;
  let turn = listTurns.get(c.chatId);
  if (!turn || turn.id !== id) {
    turn = { id };
    listTurns.set(c.chatId, turn);
  }
  if (turn.started) return JSON.stringify({ done: false, listStarted: true, note: 'This list is already being checked. Tell them so in ONE short line, nothing about any part.' });
  if (!turn.refusedAt || Date.now() - turn.refusedAt < SAME_STEP_MS) {
    turn.refusedAt = turn.refusedAt || Date.now();
    store.log('staff-tools', `${c.chatId}: a list came to a line-by-line tool — sent to take_list`);
    return JSON.stringify({ done: false, useTakeList: true, note: 'NOTHING was done: this message is a list. Call take_list now, once, with every part line: a number exactly as written (never one they did not write), an item in words with its brand and size in full, e.g. "Cartrend wiper blade 16 inch". Leave out lines that are no part.' });
  }
  store.log('staff-tools', `${c.chatId}: list started by code, from the message`);
  return takeList.invoke({ items: [] }, config);
}

const heldAsked = chatState.slot('staffTools.heldAsked', { maxAgeMs: 60 * 60 * 1000 }); // chatId -> { id, items, at }
const HELD_NOTE = 'The bot has ALREADY sent them the options for these parts. Do not list them, do not call add_to_order for them again. Say in ONE short line what was added, if anything, and that they choose from that message.';
// AN INCOMPLETE PART NUMBER (founder, 17 Nov; live, Bhupendra: "38450m74", "13700m72r", "22100m66r" — the start of a
// number — went into the cart as "portal par recognize nahi ho raha"). A number the portal does not know, while full
// numbers on the portal start with it, comes out of the cart again and those parts are sent with stock and MRP for
// him to choose (core/optionCard). -> the tool's answer instead, or null to keep the original one.
const prefixKey = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
async function incompleteNumbers(c, customer, items, result) {
  if (!c.chatId || !items.length) return null;
  const order = require('../../core/orders').findDraft(c.chatId);
  if (!order) return null;
  const lost = [];
  for (const i of items) {
    const k = prefixKey(i.partNumber);
    if (k.length < 5) continue;
    const line = (order.lines || []).find((l) => [prefixKey(l.partNo), prefixKey(l.item)].includes(k));
    if (!line || !['unknown', 'unidentified'].includes(line.source)) continue;
    const rows = ((await require('../../integrations/dealerPortal').searchByName(k, 20).catch(() => null)) || {}).top || [];
    if (rows.some((r) => prefixKey(r.partNo) === k)) continue;
    const full = [...new Set(rows.map((r) => r.partNo).filter((p) => prefixKey(p).startsWith(k) && prefixKey(p) !== k))].slice(0, 8);
    if (full.length) lost.push({ asked: String(i.partNumber).trim(), qty: Number(i.qty) || 1, full, line });
  }
  if (!lost.length) return null;
  for (const x of lost) require('../../core/orders').removeItem(order, x.line.partNo || x.line.item);
  store.save();
  const out = [];
  for (const x of lost) {
    const sent = await require('../../core/optionCard')
      .send({ bot: c.bot, chatId: c.chatId, parts: x.full, customer, staff: true, asked: x.asked })
      .catch(() => null);
    const shown = sent && !sent.none ? sent : null;
    if (shown) require('../../core/partOptions').markChoice(c.chatId, x.asked, shown.parts.map((p) => ({ partNo: p.partNo, name: p.name })));
    out.push({ asked: x.asked, qty: x.qty, options: shown ? shown.parts : x.full.map((p, n) => ({ sno: n + 1, partNo: p })), sentByBot: Boolean(shown) });
  }
  store.log('staff-tools', `${c.chatId}: incomplete number(s) ${lost.map((x) => x.asked).join(', ')} — not in the cart; full numbers shown`);
  let base = {};
  try {
    base = JSON.parse(result);
  } catch (_) {
    base = {};
  }
  return JSON.stringify({
    ...base,
    incompleteNumbers: out,
    optionsAlreadySent: out.every((x) => x.sentByBot),
    nextStep:
      `NOT in the cart: ${out.map((x) => x.asked).join(', ')} — each is only the start of a part number; the portal has full numbers starting with it` +
      (out.every((x) => x.sentByBot) ? ', and the bot has ALREADY sent them numbered with stock and MRP. Do not list them again; ask which one(s) he wants (e.g. "1" or "1, 3").' : ': list them with stock and MRP and ask which one.') +
      ' Never say "not recognised" for these. The rest of the call went as the tool says.',
  });
}

const addToOrder = tool(
  async (input, config) => {
    const c = cfgOf(config);
    input = { ...(input || {}), items: await wholeNumbersAsWritten((input || {}).items, (c.message || {}).body) };
    const customer = c.chatId ? salesOrder.activeCustomer(c.chatId) : null;
    if (customer && !input.forThisCustomer) {
      if (chosenLongAgo(c.chatId)) {
        const shown = JSON.parse(await partDetails.invoke({ items: (input.items || []).map((i) => ({ partNumber: i.partNumber, qty: i.qty })) }, config));
        store.log('staff-tools', `${c.chatId}: ${customer.name} was chosen long ago — parts shown, asked before adding`);
        return JSON.stringify({
          added: false,
          customerCheck: true,
          customer: customer.name,
          ...shown,
          nextStep: `NOTHING was added. ${customer.name} was chosen a while ago, so these may be only an availability check. Paste "show" exactly, then ask ONE line: "${customer.name} ke cart mein add karun?" — yes: add_to_order again with forThisCustomer: true; another customer named: find_customer / use_customer, then add; no / just checking: nothing more.`,
        });
      }
    }
    const asList = await listFirst(config);
    if (asList) return asList;
    const { forThisCustomer, ...rest } = input || {};
    // SEVERAL PARTS FOUND FOR ONE THING: THEY CHOOSE, NOT THE BOT (founder,
    // 31 Oct, Shubham Singh's horn / Motul / Abro — core/partOptions). Such a
    // part goes in only once the options were shown in an earlier reply, or
    // when they wrote its number themselves; the rest of the call goes ahead.
    const m = c.message || {};
    const since = Number(m.receivedAt) || Number(m.sentAt) || Date.now();
    const held = require('../../core/partOptions').unchosen(c.chatId, (rest.items || []).map((i) => i.partNumber), m.body, since);
    if (held.length) {
      const heldNos = new Set(held.map((h) => h.partNo));
      const go = (rest.items || []).filter((i) => !heldNos.has(i.partNumber));
      const byAsked = new Map();
      for (const h of held) byAsked.set(h.asked, h.parts);
      // ASKED ONCE A MESSAGE, BY THE BOT ITSELF (founder, 5 Nov; live, Ronak: told to show the options,
      // the agent tried to add the part three times, 15 seconds each, until the turn timed out and
      // Ronak got "Samajh nahi paya"). They have the question: nothing more to do for these parts.
      const messageId = m.id || m.body;
      const asked = heldAsked.get(c.chatId);
      // Or the option card already sent them, for this same message (founder, 6 Nov; live, Krishna Kumar: the
      // same ten oils came twice, 16 seconds apart).
      const cardSent = held.every((h) => h.shownAt && h.shownAt >= since);
      if (cardSent || (asked && asked.id === messageId && [...byAsked.keys()].every((a) => asked.items.includes(a)))) {
        const addedNow = go.length ? JSON.parse(await baseAdd.invoke({ ...rest, items: go }, config)) : { added: false };
        return JSON.stringify({ ...addedNow, notAdded: [...byAsked.keys()], optionsAlreadySent: true, note: HELD_NOTE });
      }
      store.log('staff-tools', `${c.chatId}: add_to_order held back ${held.map((h) => h.partNo).join(', ')} — several parts were found for it, not yet shown`);
      const added = go.length ? JSON.parse(await baseAdd.invoke({ ...rest, items: go }, config)) : { added: false };
      // The options themselves, in this answer: their names and stock (core/partOptions).
      const partOptions = require('../../core/partOptions');
      const allParts = [...new Set([...byAsked.values()].flat())];
      const read = await require('../../core/availability').resolve(allParts.map((p) => ({ item: p, qty: 1 })), { ...customer, packVariants: true }).catch(() => null);
      const home185 = Number((customer && customer.branchId) || require('../../config').dealerPortal.sourceBranchDealerId) || null;
      await Promise.all(
        (read || []).map(async (l) => {
          const res = await require('../../integrations/dealerPortal').searchByName(l.partNo || l.item, 3).catch(() => null);
          const row = ((res && res.top) || []).find((r) => String(r.partNo).toUpperCase() === String(l.partNo || l.item).toUpperCase());
          if (!row) return;
          const dealers = row.dealers || [];
          l.stockTotal = dealers.filter((d) => Number(d.dealerId) === home185).reduce((s, d) => s + (Number(d.qty) || 0), 0);
          l.otherBranches = dealers.filter((d) => Number(d.dealerId) !== home185 && Number(d.qty) > 0).map((d) => ({ name: require('../../core/partCard').placeName(d.name), qty: Number(d.qty), tatDays: null }));
        }),
      );
      const options = read ? partOptions.heldText([...byAsked], read, require('../../core/lang').for(c.chatId)) : null;
      if (options) partOptions.markShown(c.chatId, allParts);
      let sentByBot = false;
      if (options && c.bot && c.bot.transport) {
        try {
          const id = await c.bot.transport.sendToChat(c.chatId, options.text);
          if (c.bot.recordOutgoing) c.bot.recordOutgoing(c.chatId, id, options.text);
          sentByBot = true;
          heldAsked.set(c.chatId, { id: messageId, items: [...byAsked.keys()], at: Date.now() });
        } catch (e) {
          store.log('staff-tools', `${c.chatId}: options not sent — ` + String((e && e.message) || e).slice(0, 80));
        }
      }
      const wantedQty = new Map(held.map((h) => [h.asked, ((rest.items || []).find((i) => i.partNumber === h.partNo) || {}).qty]));
      return JSON.stringify({
        ...added,
        notAdded: [...byAsked].map(([asked, parts]) => ({ asked, options: parts })),
        ...(sentByBot
          ? {
              optionsAlreadySent: true,
              note: HELD_NOTE,
              chooseFrom: options.chooseFrom.map((x) => ({ ...x, qty: wantedQty.get(x.asked) || null })),
              notAddedStep: 'Their answer ("1a 2b") -> add_to_order those parts, each at its qty.',
            }
          : options
          ? {
              show: [added.show, options.text].filter(Boolean).join('\n\n'),
              showRule: 'Reply by pasting "show" exactly as it is — every line, nothing reworded, dropped or added.',
              chooseFrom: options.chooseFrom.map((x) => ({ ...x, qty: wantedQty.get(x.asked) || null })),
              notAddedStep: 'These are NOT in the cart. Their answer ("1a 2b") -> add_to_order those parts, each at its qty. "Available wala" / "jo stock mein hai": for each line with exactly one option inStock, add that one; for a line with several in stock, ask which, and for a line with none in stock, say so. Never pick otherwise.',
            }
          : {
              notAddedStep: `NOT added: ${[...byAsked.keys()].map((a) => `"${a}"`).join(', ')} — the search found several parts (or only a near one) for ${byAsked.size === 1 ? 'it' : 'each'}. For each, part_details with its options and options: true, and paste its numbered list; they choose by serial number. Never pick one for them.`,
            }),
      });
    }
    const result = await baseAdd.invoke(rest, config);
    return (await incompleteNumbers(c, customer, rest.items || [], result).catch((e) => {
      store.log('staff-tools', `${c.chatId}: incomplete-number check failed: ` + String((e && e.message) || e).slice(0, 100));
      return null;
    })) || result;
  },
  {
    name: 'add_to_order',
    description: 'For the customer chosen with use_customer. Add parts to the cart: exact part numbers with the quantity they said (never a description, never a quantity they did not say). Prices and stock are re-checked as it adds; returns the cart, or needsAnswer (a quantity read two ways — ask, add nothing). If it returns customerCheck, nothing was added: ask its question, and call again with forThisCustomer: true only on their yes.',
    // Its own schema (the same fields as the cart's add_to_order): read at load
    // time, the cart module may not have finished loading yet.
    schema: z.object({
      items: z.array(z.object({ partNumber: z.string(), qty: z.number().int() })).describe('the parts to add, e.g. [{"partNumber":"CTWBSI26P-16 Inch","qty":10}]'),
      confirmed: z.boolean().optional().describe('true ONLY when they have just answered the needsAnswer question and the quantities stand as given'),
      forThisCustomer: z.boolean().optional().describe('true ONLY after they said yes to "<customer> ke cart mein add karun?"'),
    }),
  },
);
const changeQuantity = forChosen(cart.changeQuantity);
const removeFromOrder = forChosen(cart.removeFromOrder);
const cancelOrder = forChosen(cart.cancelOrder);

// A WHOLE LIST, EVERY STEP, NO MATTER HOW LONG IT TAKES (founder, 13 Oct) —
// the run itself is core/listJob, shared with the customer agent: part
// numbers in batches, named items searched, Prateek Sir asked once, the
// complete list, saved step by step so a
// restart picks it up.
const listJob = require('../../core/listJob');

const takeList = tool(
  async ({ items }, config) => {
    const held = customerFirst(config);
    if (held) return held;
    const c = cfgOf(config);
    const customer = c.chatId ? salesOrder.activeCustomer(c.chatId) : null;
    // NO CUSTOMER IS NEEDED TO SEE STOCK (founder, 12 Nov: "There should not be necessary to select customer to
    // search for part stock availability"; live, 11 Nov 12:44, Shubham Maurya's Maruti list got "customer ka naam ya
    // mobile number bata sakte hain"). With none chosen, the list's part numbers go to part_details: stock and MRP,
    // nothing put in a cart. A customer is needed only to order.
    if (!customer) {
      const read = listJob.readList(c.message && c.message.body, items);
      const numbers = read.items.filter((x) => listJob.looksLikeNumber(x.text));
      const words = read.items.filter((x) => !listJob.looksLikeNumber(x.text)).map((x) => x.text);
      if (!numbers.length && !words.length) return JSON.stringify({ error: 'no items given' });
      store.log('staff-tools', `${c.chatId}: list with no customer chosen — stock only for ${numbers.length} number(s)${words.length ? ', ' + words.length + ' in words' : ''}`);
      const details = numbers.length ? JSON.parse(await partDetails.invoke({ items: numbers.map((x) => ({ partNumber: x.text, qty: x.qty })) }, config)) : {};
      return JSON.stringify({
        ...details,
        noCustomer: true,
        ...(words.length ? { inWords: words, wordsNote: 'These lines are in words, not part numbers: find_part for each, then show what it finds.' } : {}),
        note: 'No customer is chosen and none is needed to see stock: show every part as given. Do NOT ask which customer it is for; say only, in one short line at the end, that to order they can name the customer.',
      });
    }
    // READ FROM THE MESSAGE ITSELF (phase 1): the model's copy of a long list
    // drops lines; its items are only the fallback.
    const list = listJob.readList(c.message && c.message.body, items);
    if (!list.items.length) return JSON.stringify({ error: 'no items given' });
    const r = listJob.start(c.bot, { chatId: c.chatId, phone: c.phone, customer, list: list.items, received: list.received, unreadable: list.unreadable, asker: `${(require('../../config').creation.team || {})[store.normPhone(c.phone)] || 'Sales team'} for ${customer.name || 'the customer'}` });
    if (r.error) return JSON.stringify(r);
    if (c.message) listTurns.set(c.chatId, { id: c.message.id || c.message.body, started: true });
    const n = r.lines;
    return JSON.stringify({
      started: true,
      lines: n,
      note: `Tell them in ONE short line that you are checking all ${n} lines for ${customer.name || 'the customer'} and the complete list (part number, name, stock, price) comes here once every part is found and checked. Say nothing about any part yet, and send nothing else — the list itself is sent separately.`,
    });
  },
  {
    name: 'take_list',
    description:
      'A LIST of parts for the chosen customer (3 or more lines — part numbers and/or parts named in words). Starts the whole check and returns at once: every part number goes in the cart, every named item is searched (our catalogue, the portal, then the web), what is found goes in the cart, and whatever is still unsettled goes to Prateek Sir. The complete list (part number, name, stock, price) is sent to the chat by itself only once every part is settled — after Prateek Sir has answered, when he was asked. Never take a list line by line.',
    schema: z.object({
      items: z
        .array(z.object({ text: z.string().describe('the part number exactly as written, or the item in words with its brand and size (a heading like "Cartrend wiper blade" + "14 number" becomes "Cartrend wiper blade 14 inch")'), qty: z.number().optional(), anyCar: z.boolean().optional().describe('true for a named item that fits any car: car care, additives, oils, wipers or bulbs by size, horns') }))
        .describe('every line of their list, one entry per part'),
    }),
  },
);

// THE PARTS OF A BILL PDF SENT EARLIER, ONLY WHEN ASKED (founder, 28 Nov; core/billPdf).
const partsFromPdf = tool(
  async (_input, config) => {
    const c = cfgOf(config);
    const h = c.chatId ? require('../../core/billPdf').get(c.chatId) : null;
    if (!h) return JSON.stringify({ started: false, why: 'no bill PDF with parts has been sent in this chat lately', note: 'Say you cannot see the parts of that PDF and ask them to send it again or type the part numbers. NEVER write part numbers yourself.' });
    store.log('staff-tools', `${c.chatId}: parts_from_pdf — ${h.lines.length} line(s) of "${h.fileName || 'the PDF'}"`);
    const items = h.lines.map((l) => ({ text: l.item, qty: l.qty }));
    return takeList.invoke({ items }, require('../../core/billPdf').configWithPdf(config, h));
  },
  {
    name: 'parts_from_pdf',
    description:
      'The parts of the bill / invoice / SO PDF sent in this chat earlier, which were NOT checked when it came. Call it only when they ask about that PDF parts ("is pdf ke parts check karo", "inka stock", "ye sab order karna hai", "saare part batao"). It runs every line of the PDF as a list, exactly like take_list. Never type the PDF part numbers yourself.',
    schema: z.object({}),
  },
);

const finishList = listJob.finish;

// THE DRAFT SO OF AN ORDER PUNCHED HERE (founder, 13 Oct: "draft give by
// agent/bot is wrong" — Shubham Singh Rajput's "draft so dedo iska" after
// order 2211 got the INVOICE of order 2193, and "draft do" got the ledger:
// there was no tool for it, so the nearest one was used).
const sendDraftSo = tool(
  async ({ orderNumber }, config) => {
    const c = cfgOf(config);
    const bot = c.bot;
    if (!bot || !bot.transport) return JSON.stringify({ sent: false, why: 'it cannot be sent from here' });
    // ONLY THE CHOSEN CUSTOMER'S (15 Oct, live: Kwality Motors' draft was
    // asked for and THE GARAGE's order 1972 went — the chat's latest order).
    const chosen = c.chatId ? salesOrder.activeCustomer(c.chatId) : null;
    const theirs = (o) => !chosen || !chosen.buyerId || Number((o.portalCustomer && o.portalCustomer.buyerId) || 0) === Number(chosen.buyerId);
    const mine = store
      .orders()
      .filter((o) => o.soNumber && theirs(o) && (o.chatId === c.chatId || String(o.soNumber) === String(orderNumber || '')))
      .sort((a, b) => String(b.confirmedAt || b.updatedAt || '').localeCompare(String(a.confirmedAt || a.updatedAt || '')));
    const order = orderNumber ? mine.find((o) => String(o.soNumber).split(/[,\s]+/).includes(String(orderNumber).replace(/\D/g, '')) || o.id === String(orderNumber).toUpperCase()) : mine[0];
    if (!order) return JSON.stringify({ sent: false, why: orderNumber ? `no order ${orderNumber} punched from this chat` : 'no order has been punched from this chat yet' });
    const soReview = require('../../core/soReview');
    const t = require('../../core/lang').for(c.chatId);
    const reply = async (text) => {
      const id = await bot.transport.sendToChat(c.chatId, text);
      if (bot.recordOutgoing) bot.recordOutgoing(c.chatId, id, text);
      return true;
    };
    const ids = String(order.soNumber).split(/[,\s]+/).filter(Boolean);
    const name = (order.portalCustomer && order.portalCustomer.name) || null;
    await soReview.start(bot, { chatId: c.chatId, from: c.phone }, { soNumber: ids[0], placed: ids.map((soNumber) => ({ soNumber })) }, reply, t, { order, customerName: name });
    const st = soReview.get(c.chatId);
    if (st) soReview.open(c.chatId, { ...st, fromAgent: true });
    store.log('staff-tools', `${c.chatId}: send_draft_so ${order.id} (${order.soNumber})`);
    return JSON.stringify({ sent: true, orderNumber: order.soNumber, customer: name, note: 'the draft SO PDF has been sent to this chat for their check — "haan" confirms it, "2 hata do" or "cancel" corrects it. Say only that it is above.' });
  },
  {
    name: 'send_draft_so',
    description: 'The DRAFT SO (sales order PDF) of an order punched from this chat — "draft do", "draft so dedo", "SO ka pdf", "iska draft" right after an order: the latest one, or the order number they name. Never send an invoice or a ledger for this; an invoice is only for a bill that already exists.',
    schema: z.object({ orderNumber: z.string().optional().describe('the portal order number (e.g. 2211) when they name one') }),
  },
);

// A SIMILAR PART NO. THE AGENT CHOSE, ADDED AND LEARNED (founder, 13 Oct: "in
// maruti partno. after R before last two digit give which part available bot
// learn this"): 23710M69R00 asked, 23710M69R20 picked — into the cart, and
// the next time anyone asks for 23710M69R00 it goes straight to 23710M69R20.
// PART DETAILS, WITH OR WITHOUT A CUSTOMER (founder, 14 Oct: "when no
// customer is selected by an agent and if they search for part number it is
// fine but at last ask for customer selection and if they again part number
// for search then again you will reply with the details"). Every part in
// full (core/partCard); priced for the chosen customer when there is one,
// otherwise MRP only, and the customer is asked for at the end.
const partDetails = tool(
  async ({ items, options, pick }, config) => {
    const held = customerFirst(config);
    if (held) return held;
    const c = cfgOf(config);
    const partOptions = require('../../core/partOptions');
    // A SERIAL NUMBER FROM THE OPTIONS LIST JUST SHOWN (founder, 19 Oct): that part, then how many.
    let picked = null;
    if (pick != null) {
      picked = partOptions.pick(c.chatId, pick);
      if (!picked) return JSON.stringify({ error: 'no options list with that serial number is open in this chat — ask which part they mean' });
      items = [{ partNumber: picked }];
      partOptions.clear(c.chatId);
    }
    const wanted = (items || []).map((i) => ({ item: String((i && i.partNumber) || '').trim(), qty: Math.max(1, Math.floor(Number(i && i.qty)) || 1), qtyGiven: Number(i && i.qty) > 0 })).filter((i) => i.item);
    if (!wanted.length) return JSON.stringify({ error: 'no part numbers were given' });
    const customer = c.chatId ? salesOrder.activeCustomer(c.chatId) : null;
    let lines;
    try {
      lines = await require('../../core/availability').resolve(wanted, { ...(customer || {}), packVariants: !picked });
    } catch (e) {
      store.log('staff-tools', `${c.chatId}: part_details failed: ` + String((e && e.message) || e).slice(0, 80));
      return JSON.stringify({ error: 'the dealer portal did not answer — say you are checking and try again shortly' });
    }
    // Looked up is asked (core/inquiries.recordAsked); a search's several matches are not all asked for.
    if (options !== true) require('../../core/inquiries').recordAsked(lines, { customer: c.phone, chatId: c.chatId });
    // THE SAME PART UNDER ITS OTHER NUMBERS (core/partFamily): all of them, numbered
    // when one thing was asked. Not on their pick from such a list.
    const askedCount = wanted.length;
    const family = !picked && options !== true
      ? await require('../../core/partFamily').expand({ chatId: c.chatId, asked: wanted.map((w) => w.item), lines, ctx: customer || {}, qtyOf: (i) => wanted[i].qty })
      : { add: [], replace: new Map(), found: false };
    for (const [i, r] of family.replace) {
      wanted[i] = { ...wanted[i], item: r.item };
      lines[i] = r.line;
    }
    for (const a of family.add) {
      wanted.push({ item: a.item, qty: a.qty, qtyGiven: false });
      lines.push(a.line);
    }
    // NO QUANTITY SAID: THE WHOLE STOCK (founder, 15 Oct: "if the customer or
    // agent search for any part number and has not mentioned any quantity
    // then in stock details show total available stock in next step you will
    // confirm the quantity" — agents for now). The order check answers only
    // for the quantity asked, so the total is read from the portal's stock
    // list, per branch: the home branch's count, and where else it is.
    const home = Number((customer && customer.branchId) || require('../../config').dealerPortal.sourceBranchDealerId) || null;
    const portal = require('../../integrations/dealerPortal');
    await Promise.all(
      lines.map(async (l, i) => {
        if (!l || wanted[i].qtyGiven || l.source === 'unidentified' || l.source === 'unknown') return;
        const res = await portal.searchByName(l.partNo || wanted[i].item, 3).catch(() => null);
        const row = ((res && res.top) || []).find((r) => String(r.partNo).toUpperCase() === String(l.partNo || wanted[i].item).toUpperCase());
        if (!row) return;
        const dealers = row.dealers || [];
        l.stockTotal = dealers.filter((d) => Number(d.dealerId) === home).reduce((s, d) => s + (Number(d.qty) || 0), 0);
        // Every other place with stock; a vendor's name is shown only as its
        // CT_ code (core/partCard.vendorCode — founder, 20 Oct).
        l.otherBranches = dealers.filter((d) => Number(d.dealerId) !== home && Number(d.qty) > 0).map((d) => ({ name: require('../../core/partCard').placeName(d.name), qty: Number(d.qty), tatDays: null })); // the CT_ code, never a vendor's name
        l.qtyMissing = true;
      }),
    );
    const partCard = require('../../core/partCard');
    const known = lines.filter((l) => l && l.source !== 'unidentified' && l.source !== 'unknown');
    // WHAT IS SHOWN HERE HAS BEEN SHOWN, however many (31 Oct, live, Rahul
    // Sinha: "Masking tape abro" found 10 parts, part_details showed all ten
    // and the Excel, he wrote "1 dedo" then "300" — and add_to_order held
    // M6124X2050300 back nine times as "not yet shown": only a list of five
    // or fewer was ever marked shown).
    partOptions.markShown(c.chatId, known.map((l) => l.partNo || l.item));
    // SEVERAL OPTIONS FOR ONE THING ASKED (a search's matches, or one number
    // with its pack variants): numbered, and "which one?" before any quantity.
    const isOptions = !picked && known.length >= 2 && known.length <= partCard.BLOCKS_UP_TO && (options === true || askedCount === 1);
    if (isOptions) {
      partOptions.set(c.chatId, known.map((l) => l.partNo || l.item));
      partOptions.markShown(c.chatId, known.map((l) => l.partNo || l.item));
      store.log('staff-tools', `${c.chatId}: part_details — ${known.length} options shown, asking which one`);
      return JSON.stringify({
        show: partCard.render(known, require('../../core/lang').for(c.chatId), { staff: true, numbered: true }),
        showRule: 'Reply by pasting "show" exactly as it is — every line, nothing reworded, dropped or added.',
        askWhich: partOptions.ASK(known.length),
        note: 'These are OPTIONS for one thing: end with askWhich exactly and nothing else — no quantity question yet. Their serial number ("2") → part_details with pick 2.',
      });
    }
    // Chosen by serial number: how many is always the next question.
    const askQty = Boolean(picked) || lines.some((l) => l && l.qtyMissing);
    const hasOthers = new Set((family.instead || []).map((x) => String(x.asked).toUpperCase().replace(/[^A-Z0-9]/g, '')));
    const notFound = lines.map((l, i) => (!l || l.source === 'unidentified' ? wanted[i].item : null)).filter((x) => x && !hasOthers.has(String(x).toUpperCase().replace(/[^A-Z0-9]/g, '')));
    store.log('staff-tools', `${c.chatId}: part_details ${wanted.length} part(s) for ${customer ? customer.name : 'no customer yet'}`);
    // ONE STOCK ENQUIRY FOR THE CHOSEN CUSTOMER (core/enquirySession, founder 4 Dec): summed up once the chat is quiet.
    if (customer && customer.buyerId) {
      try {
        require('../../core/enquirySession').record({ chatId: c.chatId, customer, staff: true, group: false, lines: lines.map((l, i) => (l ? { ...l, qty: wanted[i] ? wanted[i].qty : 1, qtyKnown: Boolean(wanted[i] && wanted[i].qtyGiven) } : null)).filter(Boolean) });
      } catch (e) {
        store.log('staff-tools', `${c.chatId}: enquiry not kept: ` + String((e && e.message) || e).slice(0, 80));
      }
    }
    return JSON.stringify({
      show: (picked ? '✅ ' : '') + partCard.render(known, require('../../core/lang').for(c.chatId), { staff: true }),
      ...(family.found ? { sameParts: 'The number asked for is not available; the same item is available with another vendor code (shown). Say so in one line and ask if they want it; put only that one in the cart.' } : {}),
      showRule: 'Reply by pasting "show" exactly as it is — every line, nothing reworded, dropped or added.',
      ...(notFound.length ? { notFound, notFoundNote: 'Not on the portal as typed: search EVERY one of them with find_parts in this same turn (taught answers, similar numbers, the web and Boodmo, then Prateek Sir) and show what it finds after "show". A line still not settled is "note kar liya — confirm karke batata hoon", never "not found".' } : {}),
      ...(askQty ? { askQuantity: 'They did not say how many: the stock shown is the whole count. End with ONE line asking how many pieces ("Kitne piece chahiye?"); add nothing until they say. Then add_to_order with that quantity (or part_details again with it, with no customer chosen).' } : {}),
      ...(customer
        ? { customer: customer.name, note: 'Priced for this customer. To order them: add_to_order.' }
        : { customer: null, note: 'No customer is chosen: the discount is shown once one is. End the reply with ONE line asking which customer it is for ("Kis customer ke liye order karna hai? Naam ya number bhej dijiye."). If they send more part numbers instead, call part_details again and ask again — never hold the details back for the customer.' }),
    });
  },
  {
    name: 'part_details',
    description:
      'Full details of part numbers they sent — part number, name, MRP, the customer\'s discount and rate, and stock — with or without a customer chosen. Use whenever they send part numbers to look at ("available hai?", "rate batao", a part number alone) and when no customer is chosen yet. To put parts in the cart for a chosen customer, add_to_order instead (it shows the same details).',
    schema: z.object({
      items: z.array(z.object({ partNumber: z.string(), qty: z.number().optional() })).optional().describe('the part numbers exactly as they wrote them, with the quantity if they said one'),
      options: z.boolean().optional().describe('true when these parts are OPTIONS for one thing they asked (several matches of a search) — they choose one by serial number first'),
      pick: z.number().optional().describe('their serial number from the numbered options list just shown ("2", "2 wala") — leave items out'),
    }),
  },
);

// AN AGENT GIVES THE RIGHT NUMBER — IT IS LEARNED (founder, 15 Oct; live,
// Ronak: "77220M82P00 = 77220M82P005PK", "Part No - CT001 GREEN" for "Green
// Coolant CarTrends" — the bot used them once and forgot them, because only
// Shubham Maurya may teach_bot). The portal must know the number he gives;
// then it is learned for everyone, by words and by meaning, and put in the
// cart in place of the one the portal did not know.
const rightNumber = tool(
  async ({ asked, partNumber, qty }, config) => {
    const c = cfgOf(config);
    const was = String(asked || '').trim();
    const pn = String(partNumber || '').trim().toUpperCase();
    if (!was || !pn) return JSON.stringify({ error: 'give what was asked and the right part number' });
    const customer = c.chatId ? salesOrder.activeCustomer(c.chatId) : null;
    const draft = c.chatId ? orders.findDraft(c.chatId) : null;
    const old = draft ? draft.lines.find((l) => String(l.item || l.partNo).toUpperCase() === was.toUpperCase() || String(l.requested || '').toUpperCase() === was.toUpperCase()) : null;
    const want = Math.max(1, Math.floor(Number(qty)) || (old && Number(old.qty)) || 1);
    let line = null;
    try {
      [line] = await require('../../core/availability').resolve([{ item: pn, qty: want }], customer || null);
    } catch (e) {
      return JSON.stringify({ error: 'the dealer portal did not answer — nothing learned yet; try again shortly' });
    }
    if (!line || line.source === 'unidentified' || line.source === 'unknown') return JSON.stringify({ learned: false, why: `the Dealer Portal does not know ${pn} either — ask them to check it` });
    require('../../core/inquiries').recordAsked([line], { customer: c.phone, chatId: c.chatId });
    let by = null;
    try {
      by = require('../../core/staffDirectory').whoIsSync(c.phone).name || null;
    } catch (_) {
      by = null;
    }
    require('../../core/knowledge').learnAlias(was, line.partNo || pn, 'agent' + (by ? ':' + by : ''));
    require('../../core/parts').rememberPhrase({ phrase: was, partNo: line.partNo || pn, partName: null, source: 'agent' }).catch(() => {});
    store.log('staff-tools', `${c.chatId}: learned "${was}" -> ${line.partNo || pn} from ${by || c.phone}`);
    if (customer && draft) {
      if (old) orders.removeItem(draft, old.partNo || old.item);
      orders.addLines(draft, [{ ...line, qty: want }]);
      return JSON.stringify({ learned: true, asked: was, partNo: line.partNo || pn, ...JSON.parse(cart.cartStateOf(draft)), note: `Learned for everyone: "${was}" is ${line.partNo || pn}. It is in the cart${old ? ' in place of ' + was : ''}. Say so in one line, then paste "show".` });
    }
    return JSON.stringify({ learned: true, asked: was, partNo: line.partNo || pn, note: `Learned for everyone: "${was}" is ${line.partNo || pn}. Say so in one line; to order it, add_to_order with ${line.partNo || pn}.` });
  },
  {
    name: 'right_number',
    description: 'They give the RIGHT part number for one the portal did not know or the bot could not find ("77220M82P00 = 77220M82P005PK", "is naam se hai 71711M78L015PK", "Part No - CT001 GREEN" after a name sent to Prateek Sir). One call per pair, all in the same turn. It is checked on the portal, learned for everyone, and swapped into the cart.',
    schema: z.object({
      asked: z.string().describe('what was asked first — the number or the words the bot could not find'),
      partNumber: z.string().describe('the right part number they gave'),
      qty: z.number().optional().describe('the quantity, if they said one'),
    }),
  },
);

const useSimilar = tool(
  async ({ asked, partNo, qty }, config) => {
    const c = cfgOf(config);
    if (!c.chatId || !salesOrder.activeCustomer(c.chatId)) return NOT_CHOSEN;
    const added = JSON.parse(await addToOrder.invoke({ items: [{ partNumber: partNo, qty: Number(qty) || 1 }], confirmed: true }, { ...config, configurable: { ...(config && config.configurable), notAsked: true } }));
    require('../../core/knowledge').learnAlias(asked, partNo, 'agent');
    require('../../core/parts').rememberPhrase({ phrase: asked, partNo, partName: null, source: 'agent' }).catch(() => {});
    store.log('staff-tools', `${c.chatId}: use_similar ${asked} -> ${partNo} (learned)`);
    return JSON.stringify({ ...added, learned: `${asked} -> ${partNo}`, note: 'added, and remembered: the next time this number is asked, this part is used. Show the cart line.' });
  },
  {
    name: 'use_similar',
    description: 'They chose one of the "🔁 Similar part no. found" variants (same number, other last two digits) — e.g. "1a", "haan R20 wala": adds it to the cart with the quantity they asked for and REMEMBERS it for that number. One call per line they chose; a line they said no to is left out.',
    schema: z.object({
      asked: z.string().describe('the part number they asked for (as listed)'),
      partNo: z.string().describe('the variant they chose'),
      qty: z.number().optional(),
    }),
  },
);

// LESS DISCOUNT ON A PART, FOR THIS ORDER (founder, 10 Oct: "add a feature
// agent can reduce the discount on part while punching order"). Only DOWN from
// what the cart line carries — a higher % is a discount request and goes to
// approval (request_discount). Kept on the line (discountCap), so the punch
// sends it in place of the customer's rule (dealerPortal.discountForPunch).
const reduceDiscount = tool(
  async ({ partNo, percent, salePrice }, config) => {
    const c = cfgOf(config);
    const customer = c.chatId ? salesOrder.activeCustomer(c.chatId) : null;
    if (!customer) return JSON.stringify({ error: 'no customer is chosen yet — find_customer, then use_customer' });
    const order = orders.findDraft(c.chatId);
    if (!order || !order.lines.length) return JSON.stringify({ error: 'the cart is empty' });
    const norm = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const line = order.lines.find((l) => norm(l.partNo || l.item) === norm(partNo));
    if (!line) return JSON.stringify({ error: `${partNo} is not in the cart`, inCart: order.lines.map((l) => l.partNo || l.item) });
    const mrp = Number(line.mrp) || 0;
    const now = Number(line.discountPercent) || 0;
    let pct = percent;
    if (pct == null && salePrice != null) {
      if (!mrp) return JSON.stringify({ error: `${line.partNo || line.item} has no MRP here — give the discount as a %` });
      pct = Math.round((1 - Number(salePrice) / mrp) * 10000) / 100;
    }
    pct = Number(pct);
    if (!Number.isFinite(pct) || pct < 0) return JSON.stringify({ error: 'give the new discount as a % (0 or more), or the sale price per piece' });
    if (pct >= now) {
      return JSON.stringify({
        changed: false,
        currentPercent: now,
        why: pct === now ? 'that is already the discount on this part' : `this can only LOWER the discount (it is ${now}% now); a higher discount is a request for approval — discount_setup`,
      });
    }
    const round2 = (v) => Math.round(v * 100) / 100;
    line.discountCap = pct;
    line.discountPercent = pct;
    if (mrp) line.rate = line.price = round2(mrp * (1 - pct / 100));
    store.save();
    store.log('staff-tools', `${c.chatId}: reduce_discount ${order.id} ${line.partNo || line.item} ${now}% -> ${pct}%`);
    return JSON.stringify({
      changed: true,
      partNo: line.partNo || line.item,
      from: now + '%',
      to: pct + '%',
      pricePerPiece: line.rate != null ? 'Rs.' + line.rate : null,
      mrp: mrp ? 'Rs.' + mrp : null,
      note: 'only for this order — the customer\'s discount rule is unchanged. Show the cart line with the new price.',
    });
  },
  {
    name: 'reduce_discount',
    description:
      'Give LESS discount on one part in the chosen customer\'s cart, for this order only — "is part pe 10% hi lagao", "ye 180 mein do". The new % (or the sale price per piece) must be lower than the discount the line has now; it is used when the order is punched instead of the customer\'s discount rule. A HIGHER discount is never this — that is discount_setup, for approval.',
    schema: z.object({
      partNo: z.string().describe('the part in the cart'),
      percent: z.number().optional().describe('the new, lower discount %'),
      salePrice: z.number().optional().describe('or: the price per piece to sell at (MRP minus the new discount)'),
    }),
  },
);

// What the punch left out — not in stock, or the rest of a short line — read
// off the cart after it (core/orders keeps each line's stock on it).
function leftOut(order) {
  const real = (order.lines || []).filter((l) => l.source !== 'unidentified' && l.source !== 'unknown');
  return {
    skipped: real.filter((l) => !(Number(l.available) > 0)),
    short: real
      .filter((l) => Number(l.available) > 0 && Number(l.available) < Number(l.qty))
      .map((l) => ({ partNo: l.partNo || l.item, item: l.item, asked: Number(l.qty), punched: Number(l.available) })),
  };
}

const placeOrder = tool(
  async (input, config) => {
    const c = cfgOf(config);
    const answer = (input && input.answer) || null;
    const cartDraft = require('../../core/cartDraft');
    const customer = c.chatId ? salesOrder.activeCustomer(c.chatId) : null;
    if (!customer) return JSON.stringify({ placed: false, error: 'no customer is chosen yet — find_customer, then use_customer' });
    const order = orders.findDraft(c.chatId);
    if (!order || !order.lines.length) return JSON.stringify({ placed: false, error: 'the cart is empty' });
    if (answer !== 'no' && answer !== 'cancel') {
      const ask = cartDraft.askAfterReaction(order, c.message);
      if (ask) return JSON.stringify({ placed: false, asked: true, formSays: ask, note: 'Nothing done: they only reacted, so they are asked once. Say formSays exactly. Their "haan" or a positive reaction next → call this again, the same way.' });
    }
    // DRAFT SO FIRST, PUNCHED ONLY ON "HAAN" (founder, 17 Oct; core/cartDraft).
    if (answer === 'cancel') {
      orders.cancel(order);
      cartDraft.clear(c.chatId);
      store.log('staff-tools', `${c.chatId}: place_order ${order.id} — cart cancelled at the draft, nothing punched`);
      return JSON.stringify({ placed: false, cancelled: true, formSays: cartDraft.TEXT.cancelled });
    }
    if (answer === 'no') {
      const round = cartDraft.no(c.chatId) || 1;
      return JSON.stringify({ placed: false, draftNo: round, formSays: round <= 1 ? cartDraft.TEXT.whatToChange : cartDraft.TEXT.changeOrCancel, next: 'make the change they ask with your cart tools, then call place_order (no answer) for the new draft; "cancel" → place_order answer "cancel"; "badlo" → ask what to change' });
    }
    // No order while the portal has not answered for a part (22 Oct, live, Ronak).
    {
      const r = await orders.recheckUnchecked(order, customer).catch(() => ({ still: orders.unchecked(order).length }));
      if (r.still) {
        store.log('staff-tools', `${c.chatId}: place_order ${order.id} — the portal has not answered for some parts; nothing offered`);
        return JSON.stringify({ placed: false, portalNotAnswering: r.still, formSays: orders.WAIT_TEXT(r.still), note: 'Nothing was punched and no draft was made. Send formSays (in their language if they do not write Hinglish); the full cart comes to this chat by itself once the portal answers.' });
      }
    }
    // THIS CUSTOMER HAS IT ON ORDER ALREADY: who ordered it, and repeat or not (core/repeatOrder).
    if (!cartDraft.agreed(order)) {
      const again = await require('../../core/repeatOrder').question(order, require('../../core/lang').for(c.chatId), { phone: c.phone, customer }).catch(() => null);
      if (again) return JSON.stringify({ placed: false, repeatAsked: true, formSays: again, note: 'NOTHING is punched. Send formSays exactly. Their "haan" -> place_order answer "yes" (the draft SO comes next); "nahi" is a cancel (founder, 6 Nov) -> place_order answer "cancel"; a change they name instead -> make it in the cart.' });
    }
    if (!cartDraft.agreed(order) && (answer !== 'yes' || !cartDraft.seen(c.chatId, order))) {
      const by = (require('../../core/staffDirectory').whoIsSync(c.phone) || {}).name || null;
      const d = await cartDraft.send(c.bot, c.chatId, order, { customer, by });
      if (d.empty && (await cartDraft.offerAdvance(c.bot, c.chatId, order)))
        return JSON.stringify({ placed: false, draftSent: false, advanceAsked: true, formSays: cartDraft.TEXT.advanceAsked, note: 'No part of this cart is in stock, so no SO. The "advance order?" question for all of them goes as its own message right after your reply. Send formSays exactly; add nothing about the parts.' });
      if (d.empty) return JSON.stringify({ placed: false, draftSent: false, formSays: cartDraft.TEXT.empty, note: 'Nothing in this cart is confirmed in stock: no draft SO was made. Send formSays exactly.' });
      return JSON.stringify({
        placed: false,
        draftSent: d.sent,
        draftLines: d.lines.length,
        formSays: d.sent ? cartDraft.TEXT.draftAbove : d.lines.map((l, i) => `${i + 1}. ${l.partNo} × ${l.qty}`).join('\n') + '\n\n' + cartDraft.TEXT.inWords(d.again),
        note: 'NOTHING is punched yet — this is only the draft. Send formSays exactly. Their "haan" → place_order answer "yes" (punches and confirms); "nahi" → place_order answer "no"; "cancel" → answer "cancel".',
      });
    }
    // THE DRAFT WENT AFTER THEIR MESSAGE (founder, 16 Nov; core/cartDraft.answeredAfter): that message is not its yes.
    if (!cartDraft.agreed(order) && !cartDraft.answeredAfter(c.chatId, c.message)) {
      store.log('staff-tools', `${c.chatId}: place_order ${order.id} — their message came before the draft SO; not taken as its yes, nothing punched`);
      return JSON.stringify({ placed: false, draftSent: true, formSays: cartDraft.TEXT.draftAbove, note: 'NOTHING is punched. The draft SO went out just now, after their last message, so that message is NOT their answer to the draft. Send formSays exactly and wait for their reply; do not call place_order again this turn.' });
    }
    // THE PUNCH CHECK (founder, 13 Nov; core/punchCheck): a second reading of what they actually wrote to the draft.
    // Only a clear go-ahead punches; a complaint, a question or a change punches nothing.
    if (!cartDraft.agreed(order)) {
      const pc = await require('../../core/punchCheck').check({ message: c.message, order, customerName: customer && customer.name, chatId: c.chatId });
      if (!pc.go) return require('../../core/punchCheck').notGoNote(pc, 'place_order');
    }
    cartDraft.agree(order);
    const out = JSON.parse(await cart.confirmOrder.invoke({}, { configurable: { ...c, customer, staffPlace: true } }));
    if (out.placed) cartDraft.clear(c.chatId);
    // The parts it could not punch are offered as an advance order on the
    // portal, as on every other way an order is placed.
    const bot = c.bot;
    // PUNCHED AND CONFIRMED IN ONE STEP (founder, 17 Oct): the draft was
    // already seen and agreed before this punch (core/cartDraft), so the SO is
    // confirmed at once — allocation starts — and the confirmed SO PDF follows
    // the reply. One that will not confirm stays open for "haan" (core/soReview).
    if (out.placed && out.orderNumber) {
      const who = (customer && customer.name) || (order.portalCustomer && order.portalCustomer.name) || '';
      const ap = await cartDraft.afterPunch(bot, c.chatId, order, out.orderNumber, { who, phone: c.phone });
      out.confirmed = ap.confirmed;
      out.formSays = ap.formSays;
      out.punchedRates = ap.rates;
      out.note = 'Send formSays exactly. punchedRates are the rates the portal really punched (read back from the SO): if they ask the rate or price of this order, say ONLY these — never a figure from the cart, the draft or memory.';
    }
    const nothingInStock = !out.placed && order.lines.every((l) => !(Number(l.available) > 0));
    if (bot && bot.offerEta && (out.placed || nothingInStock)) {
      const res = out.placed ? leftOut(order) : { skipped: order.lines, short: [] };
      if (res.skipped.length || res.short.length) {
        // ASKED SEPARATELY, AFTER THIS REPLY (founder, 13 Oct: "for ETA order
        // ask agent/customer sepratly for approval. and this problem never
        // come again" — ORD-1182: the ETA question went out before "order
        // placed"). The question is queued and sent right after the agent's
        // reply; nothing is booked until they say haan.
        const asked = await bot.offerEta(order, res, out.orderNumber || null, { afterReply: true }).catch(() => null);
        if (asked && asked.consentAsked) {
          out.etaQuestionFollows = {
            parts: asked.lines.map((l) => `${l.partNo || l.item} x${l.qty}`),
            note: 'NOTHING has been booked yet. Right after your reply, a SEPARATE message asks them whether to get these on ETA (haan / nahi). In your reply say only that these parts (or pieces) were not in stock and that a separate ETA question follows for their yes or no — never that anything was sent, ordered or asked for them.',
          };
        }
      }
    }
    store.log('staff-tools', `${c.chatId}: place_order ${order.id} -> ${out.placed ? 'placed ' + (out.orderNumber || '') : JSON.stringify(out).slice(0, 120)}`);
    return JSON.stringify(out);
  },
  {
    name: 'place_order',
    description:
      'Place the order in the cart for the chosen customer — only when they say to punch / place it ("punch karo", "order kar do", "final"); never for "cart dikhao" or "full cart" (that is show_cart). FIRST call (no answer): sends the DRAFT SO PDF of the cart to this chat — nothing punched — and asks "Sahi hai? (haan / nahi)". Their reply: haan → answer "yes" (punches on the dealer portal and confirms it; CANNOT BE UNDONE); nahi → answer "no" (asks what to change; change the cart, then call again with no answer for a new draft); cancel → answer "cancel" (cart cancelled). Only what is in stock is punched. Say "placed" only when it returns placed:true with an orderNumber. Send formSays exactly.',
    schema: z.object({ answer: z.enum(['yes', 'no', 'cancel']).optional().describe('Their reply to the draft SO: yes = haan, no = nahi, cancel = cancel. Leave out to send the draft.') }),
  },
);

// ---------------------------------------------------------------- documents
// The chosen customer's ledger, invoices, orders and signed bills — slice 2.
// Which invoice or which order is the model's choice, from the lists these
// return; the desk used to pick them out of the message with patterns.

// The account row use_customer chose, or null.
function chosenRow(config) {
  const chatId = chatOf(config);
  const f = chatId ? found.get(chatId) : null;
  const active = chatId ? salesOrder.activeCustomer(chatId) : null;
  if (!f || !f.chosen || !active) return null;
  return Number(f.chosen.id) === Number(active.buyerId || f.chosen.id) ? f.chosen : null;
}
const NOT_CHOSEN = JSON.stringify({ error: 'no customer is chosen yet — find_customer, then use_customer' });
// CUSTOMER FIRST (founder, 12 Nov: "Customer first" — an agent's part search waits until a customer is chosen; a
// customer's own search is always for their own account). Only in a staff turn; a customer's group counts as chosen.
// -> the answer to give instead of searching, or null to go on.
function customerFirst(config) {
  const c = cfgOf(config);
  if (!c.staffTurn || !c.chatId) return null;
  if (salesOrder.activeCustomer(c.chatId)) return null;
  try {
    if (require('../../core/groupCustomer').get(c.chatId)) return null;
  } catch (_) {
    /* not a group */
  }
  store.log('staff-tools', `${c.chatId}: part search held — no customer chosen yet`);
  return JSON.stringify({
    done: false,
    noCustomer: true,
    nothingSearched: true,
    ask: t(c.chatId)('Which customer is this for? Send their name, mobile number or GST number.', 'Kis customer ke liye? Customer ka naam, mobile number ya GST number bhejiye.'),
    note: 'NOTHING was searched: the customer must be chosen first. Reply with "ask" exactly — no part, stock, price or name. When they name the customer: find_customer (use_customer if several), then search the parts they sent before, in that same turn.',
  });
}
// The message the senders expect: where to send, and who asked.
const msgOf = (config) => ({ chatId: chatOf(config), from: cfgOf(config).phone || null });

const sendLedger = tool(
  async (_input, config) => {
    const row = chosenRow(config);
    if (!row) return NOT_CHOSEN;
    const bot = cfgOf(config).bot;
    if (!bot) return JSON.stringify({ sent: false, why: 'files cannot be sent from here' });
    // Never sent (founder, 6 Nov): the balance only, and that the ledger is not shared.
    if (!salesOrder.LEDGER_SHARED) {
      const said = await require('../../core/customerLookup').answer(row, 'ledger', t(chatOf(config))).catch(() => null);
      return JSON.stringify({ sent: false, notShared: true, say: said, note: 'Send "say" as the whole reply (founder, 6 Nov): no balance, no due, no cheque, no figure of the account. Never say it will be sent.' });
    }
    const ok = await salesOrder.sendLedgerPdf(bot, msgOf(config), row, t(chatOf(config))).catch(() => false);
    return JSON.stringify(ok ? { sent: true, file: 'ledger PDF of ' + row.name } : { sent: false, why: 'the ledger could not be made — the account may not be linked to Odoo, or Odoo did not answer' });
  },
  { name: 'send_ledger', description: 'Send the chosen customer\'s ledger (account statement, khata, hisab) as a PDF into this chat — ONLY when the message you are answering asks for it in words (ledger, khata, hisab, statement). A customer\'s name alone ("car place") is NOT a ledger request: choose them (find_customer / use_customer) and show their details, nothing more. Say it was sent only when this returns sent:true.', schema: z.object({}) },
);

const listInvoices = tool(
  async (_input, config) => {
    const row = chosenRow(config);
    if (!row) return NOT_CHOSEN;
    const odoo = require('../../integrations/odoo');
    const full = await salesOrder.withOdooPartner(row).catch(() => row);
    if (!odoo.enabled() || !full.odoo_partner_id) return JSON.stringify({ invoices: [], why: 'this account is not linked to Odoo, so its invoices cannot be read' });
    let list = [];
    try {
      list = await odoo.invoices(full.odoo_partner_id, { limit: 5 });
    } catch (_) {
      return JSON.stringify({ invoices: [], why: 'the invoices could not be read just now — try again in a minute' });
    }
    return JSON.stringify({ invoices: list.map((v) => ({ invoice: v.name, date: v.date || null, total: v.total, paid: Boolean(v.paid), pending: v.pending || 0 })) });
  },
  { name: 'list_invoices', description: 'List the chosen customer\'s latest invoices (newest first), to say which they have or to pick one to send.', schema: z.object({}) },
);

const sendInvoice = tool(
  async ({ invoice }, config) => {
    const row = chosenRow(config);
    if (!row) return NOT_CHOSEN;
    const bot = cfgOf(config).bot;
    const odoo = require('../../integrations/odoo');
    const full = await salesOrder.withOdooPartner(row).catch(() => row);
    if (!bot || !odoo.enabled() || !full.odoo_partner_id) return JSON.stringify({ sent: false, why: 'invoices cannot be read for this account' });
    const list = await odoo.invoices(full.odoo_partner_id, { limit: 20 }).catch(() => []);
    const inv = list.find((v) => String(v.name) === String(invoice));
    if (!inv) return JSON.stringify({ sent: false, why: 'no such invoice for this customer — use list_invoices' });
    const ok = await salesOrder.sendInvoicePdf(bot, msgOf(config), full, inv, t(chatOf(config))).catch(() => false);
    return JSON.stringify(ok ? { sent: true, file: 'invoice ' + inv.name } : { sent: false, why: 'the PDF of ' + inv.name + ' is not on the portal yet' });
  },
  { name: 'send_invoice', description: 'Send one invoice of the chosen customer as a PDF into this chat. Pass the invoice number exactly as list_invoices gave it. Say it was sent only when this returns sent:true.', schema: z.object({ invoice: z.string() }) },
);

const recentOrders = tool(
  async (_input, config) => {
    const row = chosenRow(config);
    if (!row) return NOT_CHOSEN;
    const facts = await require('../../core/customerLookup').orderListFacts(row).catch(() => null);
    return JSON.stringify(facts || { orders: [], why: 'the orders could not be read just now' });
  },
  { name: 'recent_orders', description: 'The chosen customer\'s recent orders on the dealer portal, read LIVE: order number, date, stage (delivered, dispatched, packed, picking, cancelled), invoice, dispatch date. Call it every time they ask for a status — never answer a status from earlier in the chat. Also to pick the order for a signed bill.', schema: z.object({}) },
);

const sendSignedBill = tool(
  async ({ orderId }, config) => {
    if (!chosenRow(config)) return NOT_CHOSEN;
    const bot = cfgOf(config).bot;
    if (!bot) return JSON.stringify({ sent: false, why: 'files cannot be sent from here' });
    let said = null;
    const ok = await require('../../core/customerLookup')
      .sendPod(bot, msgOf(config), String(orderId), async (x) => {
        said = String(x || '');
        return true;
      }, t(chatOf(config)))
      .catch(() => false);
    // sendPod answers in words when there is no file; a file sent returns true without words.
    return JSON.stringify(ok === true && !said ? { sent: true, file: 'signed bill of order ' + orderId } : { sent: false, why: said || 'the signed bill could not be fetched' });
  },
  { name: 'send_signed_bill', description: 'Send the SIGNED bill (receiving copy, POD) of one of the chosen customer\'s delivered orders into this chat. Pass the portal order number from recent_orders. Say it was sent only when this returns sent:true.', schema: z.object({ orderId: z.string() }) },
);

// ---------------------------------------------------------------- discount
// Slice 3: a discount for the chosen customer. The desk walked a step form
// (Brand wise ya Part wise? — which — how much — min qty — max — amounts —
// how long — send?) and read each answer with patterns (readMode, SKIP,
// readDuration's "3 mahine"). Here the model gathers what the salesman wants
// in its own conversation and calls this once to check it, once to send it;
// the checks and the approval route are the desk's own.
const requestDiscount = tool(
  async (input, config) => {
    const row = chosenRow(config);
    if (!row) return NOT_CHOSEN;
    const c = cfgOf(config);
    const bot = c.bot;
    const chatId = chatOf(config);
    const tt = t(chatId);
    const portal = require('../../integrations/dealerPortal');
    const discountSetup = require('../../core/discountSetup');
    const accountId = Number(row.id);
    // Rules name the DEALER the portal bills this account as.
    let dealer;
    try {
      dealer = await portal.dealerIdForAccount(accountId, row);
    } catch (_) {
      return JSON.stringify({ error: 'the portal did not answer — try again in a minute' });
    }
    if (!dealer || !dealer.dealerId) return JSON.stringify({ error: 'a discount cannot be set for this customer: ' + ((dealer && dealer.why) || 'their dealer record is not found') + '. The portal team must fix the account first.' });

    // The checks a single rule and every row of a bulk sheet share (core/discountCheck).
    const checked = await require('../../core/discountCheck').checkRule(input, { row, dealer, bot });
    if (!checked.ok) return JSON.stringify(checked.needsChoice ? { needsChoice: checked.needsChoice, options: checked.options, next: 'ask which of these' } : checked.needs ? { needs: checked.needs } : { error: checked.why });
    const { d, change } = checked;

    if (!input.send) {
      return JSON.stringify({
        preview: discountSetup.describe(d, tt),
        sellsAt: d.mrp ? discountSetup.priceAt(d.mrp, d.value) : null,
        mrp: d.mrp || null,
        changesExistingRule: change ? { rule: change.ruleId, from: change.oldValue + '%', to: d.value + '%' } : null,
        next: 'show this to the staff member and ask whether to send it for approval; on their yes call request_discount again with the same fields and send:true',
      });
    }
    if (!bot || !bot.discountToApprover) return JSON.stringify({ sent: false, why: 'the request cannot be sent from here' });
    const by = (require('../../core/staffDirectory').whoIsSync(c.phone) || {}).name || null;
    const req = discountSetup.file({
      type: change ? 'change' : 'new',
      rule: d,
      customer: row.name,
      accountId,
      dealerId: dealer.dealerId,
      odooPartnerId: dealer.odooPartnerId || row.odoo_partner_id || null,
      phone: row.phone || row.mobile || null,
      by,
      byPhone: store.normPhone(c.phone),
      chatId,
      ...(change || {}),
    });
    require('../../core/approvalLog').record({ kind: 'discount', id: req.id, event: 'requested', by, customer: row.name, detail: `${change ? 'change ' + change.oldValue + '% → ' : ''}${d.kind} ${d.target} ${d.value}%` });
    const sent = await bot.discountToApprover(req, chatId);
    store.log('staff-tools', `${chatId}: request_discount ${req.id} ${row.name} ${d.target} ${d.value}% -> ${sent.ok ? 'sent to ' + sent.approvers : 'NOT sent: ' + sent.why}`);
    return JSON.stringify(sent.ok ? { sent: true, requestId: req.id, approvers: sent.approvers, note: 'it waits for their OK on WhatsApp, then for the Super Admin on the portal — it is not applied yet' } : { sent: false, why: sent.why });
  },
  {
    name: 'request_discount',
    description:
      'Ask for a discount for the chosen customer — brand-wise (all parts of one brand) or part-wise (one part number). First call with send:false: it checks the brand or part on the portal, works out the % from a sale price, and returns the rule to show. Only after the staff member says yes to that rule, call again with the same fields and send:true — it then goes to the Sales Head for approval, and to the Super Admin on the portal after. Never say a discount is set or applied: it is only requested.',
    schema: z.object({
      kind: z.enum(['brand', 'part']),
      target: z.string().describe('the brand name or the part number, as they gave it'),
      percent: z.number().optional().describe('the discount in %'),
      salePrice: z.number().optional().describe('part-wise only: the price per piece to sell at, instead of a %'),
      minQty: z.number().optional().describe('minimum quantity (1 when not said)'),
      maxQty: z.number().optional(),
      minAmount: z.number().optional(),
      maxAmount: z.number().optional(),
      validDays: z.number().optional().describe('how many days it lasts from approval; leave out for no end date'),
      send: z.boolean().describe('false to check and preview; true only after their yes to the preview'),
    }),
  },
);

// ---------------------------------------------------------------- credit note
// Slice 4: a credit note request for the chosen customer. The desk asked
// bill, reason and amount one by one and guessed the reason from words
// (creditNotes.readReason: "wapas", "tuta", "kam aaya"…). The model chooses
// the reason from the fixed list and calls this; filing and sending to the
// accounts team and the warehouse are the desk's own (submitCreditNote).
const requestCreditNote = tool(
  async ({ reason, note, bill, amount, send }, config) => {
    const row = chosenRow(config);
    if (!row) return NOT_CHOSEN;
    const c = cfgOf(config);
    const creditNotes = require('../../core/creditNotes');
    const r = creditNotes.REASONS.find(([code]) => code === reason);
    if (!r) return JSON.stringify({ error: 'reason must be one of: ' + creditNotes.REASONS.map(([code]) => code).join(', ') });
    if (!amount) return JSON.stringify({ needs: 'the amount, or which parts and how many' });
    const f = {
      customer: { name: row.name, accountId: Number(row.id), phone: row.phone || row.mobile || null, found: true },
      bill: bill || null,
      reason: { code: r[0], label: r[1], note: note || null },
      amount: String(amount).slice(0, 200),
    };
    const tt = t(chatOf(config));
    if (!send) return JSON.stringify({ preview: creditNotes.summary(f, tt), next: 'show this and ask whether to send it; on their yes call again with the same fields and send:true' });
    const bot = c.bot;
    if (!bot || !bot.submitCreditNote) return JSON.stringify({ sent: false, why: 'it cannot be sent from here' });
    let said = '';
    await bot.submitCreditNote({ chatId: chatOf(config), from: c.phone }, f, async (x) => {
      said = String(x || '');
      return true;
    }, tt);
    // The request just filed from this chat, read off the records.
    const mine = creditNotes
      .all()
      .filter((x) => x.agent && x.agent.chatId === chatOf(config))
      .sort((a, b) => (b.at || 0) - (a.at || 0))[0];
    store.log('staff-tools', `${chatOf(config)}: request_credit_note ${row.name} ${r[0]} -> ${mine ? mine.id : '?'}`);
    return JSON.stringify({ sent: Boolean(mine), requestId: mine ? mine.id : null, deskSaid: said, note: 'it is a REQUEST: accounts and the warehouse decide; their answer comes back to this chat' });
  },
  {
    name: 'request_credit_note',
    description:
      'Ask for a credit note for the chosen customer — a return, damaged goods, short supply, a rate difference, a scheme/discount, or other. First call with send:false to show it; only after the staff member says yes, the same call with send:true. It goes to the accounts team and the warehouse; never say a credit note is issued.',
    schema: z.object({
      reason: z.enum(['return', 'damaged', 'short', 'rate', 'scheme', 'other']),
      note: z.string().optional().describe('what happened, in their words'),
      bill: z.string().optional().describe('the bill / invoice number, if they gave one'),
      amount: z.string().optional().describe('the amount, or the parts and quantities'),
      send: z.boolean(),
    }),
  },
);

// ---------------------------------------------------------------- held enquiries
// Slice 5: orders held because the customer owed money ("pending enquiry",
// "recall ORD-…"). The desk read "recall 2" / "recall ORD-1234" and a later
// "haan" with patterns; here the model picks the order from the list and
// says when to punch it.
const pendingEnquiries = tool(
  async (_input, config) => {
    const c = cfgOf(config);
    const held = require('../../core/pendency').heldFor(c.phone);
    return JSON.stringify({
      held: held.map((h, i) => ({ n: i + 1, order: h.id, customer: h.customer, items: h.items, value: h.value || null, owed: h.due || null, heldAt: h.heldAt ? new Date(h.heldAt).toISOString().slice(0, 10) : null })),
      note: held.length ? 'held until the customer pays; recall_enquiry to check and punch one' : 'nothing is held for this staff member',
    });
  },
  { name: 'pending_enquiries', description: 'The orders this staff member took that are held because the customer owes money.', schema: z.object({}) },
);

const recallEnquiry = tool(
  async ({ order: orderId, punch }, config) => {
    const c = cfgOf(config);
    const bot = c.bot;
    const order = store.orders().find((o) => o.id === String(orderId));
    if (!order || order.status !== 'awaitingPayment') return JSON.stringify({ error: `${orderId} is not waiting on a payment — pending_enquiries for the list` });
    const payments = require('../../core/payments');
    const due = await payments.dueOf(order.portalCustomer).catch(() => null);
    if (!due) return JSON.stringify({ error: 'the balance could not be read just now — try again in a minute' });
    // No amount to the agent unless DUE_TO_AGENTS=on (core/dueShare; founder, 28 Nov).
    if (!payments.settled(due.due)) return JSON.stringify({ held: true, ...(require('../../core/dueShare').mayShow(c.chatId) ? { owed: payments.money(due.due) } : { earlierPaymentPending: true }), note: 'it stays held until the earlier payment is paid' + (require('../../core/dueShare').mayShow(c.chatId) ? '' : ' — never say an amount') });
    if (!punch) {
      // Today's stock and price, re-read, to show before it is punched.
      const fresh = await require('../../core/availability')
        .resolve(order.lines.map((l) => ({ item: l.partNo || l.item, qty: l.qty, ref: l.ref, key: l.key })), order.portalCustomer)
        .catch(() => null);
      if (fresh && fresh.length === order.lines.length) {
        order.lines = fresh.map((r, i) => ({ ...order.lines[i], ...r, qty: order.lines[i].qty }));
        store.save();
      }
      return JSON.stringify({
        balanceClear: true,
        customer: order.portalCustomer && order.portalCustomer.name,
        lines: order.lines.map((l) => ({ partNo: l.partNo || l.item, qty: l.qty, inStock: Number(l.available) || 0, price: l.price != null ? l.price : null })),
        next: 'show these with today\'s stock and ask "punch karun?"; on their yes call again with punch:true',
      });
    }
    if (!bot || !bot.punchRecalled) return JSON.stringify({ error: 'it cannot be punched from here' });
    let said = '';
    await bot.punchRecalled({ chatId: chatOf(config), from: c.phone }, order.id, async (x) => {
      said = String(x || '');
      return true;
    }, t(chatOf(config)));
    const after = store.orders().find((o) => o.id === order.id) || order;
    return JSON.stringify({ placed: after.status === 'confirmed', orderNumber: after.soNumber || null, status: after.status, deskSaid: said });
  },
  {
    name: 'recall_enquiry',
    description:
      'A held order (from pending_enquiries), once the customer has paid. punch:false re-checks the balance and today\'s stock and price, to show. Only after the staff member says to punch it, punch:true places it. Say it is placed only when this returns placed:true with an orderNumber.',
    schema: z.object({ order: z.string().describe('the order id, e.g. ORD-1234'), punch: z.boolean() }),
  },
);

// ---------------------------------------------------------------- new account
// Slice 6: a NEW customer account, opened by the salesman for a customer. The
// form (core/customerCreate) still holds what an account needs and checks it
// (the GST register, the shop photo, the location, a number already taken);
// the model starts it, asks its questions in its own words and hands each
// answer over — the desk used to decide from patterns whether a message was
// "customer bana do", an answer, or something else.
const newAccount = tool(
  async ({ action, answer }, config) => {
    const c = cfgOf(config);
    const bot = c.bot;
    const chatId = chatOf(config);
    if (!chatId || !bot) return JSON.stringify({ error: 'no chat to open an account in' });
    const customerCreate = require('../../core/customerCreate');
    // The form's words go to the agent as they are (16 Oct), so in his language —
    // English-only here sent "Noted — no GST. Let us fill…" into a Hinglish chat.
    const facts = t(chatId);
    if (action === 'cancel') {
      customerCreate.cancel(chatId);
      return JSON.stringify({ cancelled: true });
    }
    const open = customerCreate.pending(chatId);
    if (action === 'start') {
      if (open) return JSON.stringify({ alreadyInProgress: true, note: 'a form is already open — use answer with what they say' });
      if (customerCreate.inGroup(chatId)) return JSON.stringify({ started: false, refused: 'group', say: customerCreate.GROUP_REFUSAL(facts), note: 'No account is opened in a group. Send "say" as it is; open no form.' });
      const first = customerCreate.start(chatId, c.phone, facts, { forSomeoneElse: true });
      store.log('staff-tools', `${chatId}: new_account start`);
      return JSON.stringify({ started: true, nextQuestion: first });
    }
    if (action === 'answer') {
      if (!open) return JSON.stringify({ inProgress: false, note: 'no account form is open — start one if they want a new account' });
      const m = { ...(c.message || { chatId, from: c.phone }), chatId, from: c.phone };
      const said = String(answer != null ? answer : m.body || '').trim();
      const step = await customerCreate.answer(chatId, m, said, facts);
      if (!step) {
        const still = customerCreate.waitingFor(chatId);
        if (still) return JSON.stringify({ inProgress: true, accepted: false, stillWaitingFor: still.key, formAsks: still.ask[1], note: 'not an answer to the form, which still waits for this; nothing is sent yet' });
        return JSON.stringify({ inProgress: false });
      }
      const said2 = [];
      const reply = async (x) => {
        if (x) said2.push(String(x));
        return true;
      };
      if (step.done) {
        await bot.finishNewCustomer(m, step.form, reply, facts);
        return JSON.stringify({ done: true, requestId: (step.form && step.form.answers && step.form.answers.requestId) || null, whatHappened: said2 });
      }
      if (step.review) {
        await bot.reviewNewCustomer(m, step, reply, facts);
        return JSON.stringify({ done: 'sent_for_review', whatHappened: said2 });
      }
      return JSON.stringify({ inProgress: Boolean(customerCreate.pending(chatId)), formSays: step.reply || null });
    }
    if (open) {
      const still = customerCreate.waitingFor(chatId);
      return JSON.stringify({ inProgress: true, stillWaitingFor: still && still.key, sentForApproval: false });
    }
    const filed = customerCreate.parkedFor(chatId);
    if (filed) return JSON.stringify({ inProgress: false, withApprover: true, requestId: filed.requestId, name: filed.name });
    return JSON.stringify({ inProgress: false });
  },
  {
    name: 'new_account',
    description:
      'Open a NEW customer account on the portal for a customer of this salesman ("new party", "customer bana do", "naya account"). action "start"; then "answer" with each thing they say, exactly as they wrote it, while the form is open (a photo or location pin they send reaches the form by itself); "cancel" if they drop it; "status" to check. It returns the form\'s next question (nextQuestion / formSays): send it to them EXACTLY as it is, one at a time — nothing reworded, nothing skipped. Their question about a step ("zaroori hai?") goes in as an answer too: the form explains it politely and asks again. It has gone for approval ONLY when it returns done:true with a requestId.',
    schema: z.object({
      action: z.enum(['start', 'answer', 'cancel', 'status']),
      answer: z.string().optional().describe('their answer, exactly as they wrote it'),
    }),
  },
);

// ---------------------------------------------------------------- discount setup
// AN AGENT'S DISCOUNT, EVERY QUESTION ASKED (founder, 16 Oct: "for customer
// creation or discount setup done by any agent it should give every question
// dont skip any thing"; Jagdish's DSC-IWO6 went with no min/max, amounts or
// time asked). The desk's step form (customerBot.startDiscountChange /
// answerDiscount) asks them one by one; this tool drives it and hands back
// its words, which go to the agent as they are.
const discountSetupTool = tool(
  async ({ action, answer, kind, target, percent, salePrice, duration, rules, which, remove, minQty, customer }, config) => {
    const c = cfgOf(config);
    const bot = c.bot;
    const chatId = chatOf(config);
    if (!chatId || !bot) return JSON.stringify({ error: 'no chat to set a discount in' });
    if (action === 'answer' && target && !kind) kind = /\d/.test(String(target)) ? 'part' : 'brand';
    const ds = require('../../core/discountSetup');
    if (action === 'cancel') {
      ds.cancel(chatId);
      return JSON.stringify({ cancelled: true });
    }
    const said = [];
    const capture = async (x) => {
      if (x) said.push(String(x));
      return true;
    };
    // _viaTool + _said: the step that sends a rule for approval takes its yes only from the agent's own words, to a
    // summary shown in an earlier message (customerBot GATED) — as from the desk (founder, 18 Nov; live, Ronak: his
    // "Cartrend CNG 20w50 -1 Ltr -2 Box @225 Rs" became DSC-TZ81 at 62.06%, every step and the "haan" answered by the
    // assistant in one turn).
    const m = { ...(c.message || {}), chatId, from: c.phone, _capture: (x) => said.push(String(x)), _viaTool: true, _said: String((c.message && c.message.body) || '') };
    const tt = t(chatId);
    const open = ds.get(chatId);
    // EVERYTHING IN A REPLY TO THE OPEN FORM (founder, 15 Dec, GOODWILL MOTORS: "discount set krna hai", then
    // "*CT5W30SS50L* es item ko 13000 main sale krna hia 30 days ke liye" — the form took the part and asked % or ₹,
    // the rate and so on again): a new rule's form, not yet at its card, answered with the brand/part AND a % or ₹
    // price is taken as one message — the card at once, as "quick".
    // 'customer' / 'confirmCustomer' too (15 Dec, real-model run: "CT5W30SS50L es item ko 13000 main sale krna hia 30 days
    // ke liye" to "Isi customer ka discount setup karein? (haan / nahi)" was asked again): the whole rule there is a yes.
    const EARLY = ['customer', 'confirmCustomer', 'type', 'target', 'price', 'valueMode', 'saleRate', 'value'];
    const priced = (x) => x && (Number(x.percent) > 0 || Number(x.salePrice) > 0);
    // Only the price (and maybe how long) in the reply, the part or brand already on the form ("13000 rs 30 din" to
    // "% ya ₹?"): that part or brand.
    if (action === 'answer' && open && !open.bulk && EARLY.includes(open.step) && !target && !(rules && rules.length) && priced({ percent, salePrice }) && open.draft && open.draft.target) {
      target = open.draft.target;
      kind = kind || open.draft.kind;
    }
    if (action === 'answer' && open && !open.bulk && EARLY.includes(open.step) && ((target && priced({ percent, salePrice })) || (rules && rules.length && rules.every(priced)))) {
      store.log('staff-tools', `${chatId}: discount_setup answer at "${open.step}" carries ${rules && rules.length ? rules.length + ' rules' : target} with a price — taken as quick`);
      action = 'quick';
    }
    // ONE MESSAGE (founder, 11 Dec): "maruti pe 10% set kardo" for the chosen customer -> the confirmation card at once.
    if (action === 'quick') {
      // EVERY % AND ₹ FIGURE IS THEIRS (15 Dec, real-model run: an agent who only typed "CT5W30SS50L" got a card at
      // ₹13,000 / 53.5% — another agent's figure from earlier). Each must be in what they wrote in the last 15 minutes.
      {
        const since = Date.now() - 15 * 60 * 1000;
        let earlier = '';
        try {
          earlier = require('../../core/conversation').turns(chatId).filter((x) => x && x.role !== 'us' && x.at >= since).map((x) => x.text).join('\n');
        } catch (_) {
          earlier = '';
        }
        const own = String((c.message && c.message.body) || '') + '\n' + earlier;
        const nums = (own.replace(/(\d),(?=\d{2,3}\b)/g, '$1').match(/\d+(?:\.\d+)?/g) || []).map(Number);
        const theirs = (v) => v == null || !(Number(v) > 0) || nums.some((n) => Math.abs(n - Number(v)) < 0.005);
        // The brand / part is theirs too (case 5: an invented "Maruti" for "discount lagana hai goodwill motors").
        // A part the bot itself offered (a numbered pick from partOptions) counts: both sides of the last 15 minutes.
        let both = '';
        try {
          both = require('../../core/conversation').turns(chatId).filter((x) => x && x.at >= since).map((x) => x.text).join('\n');
        } catch (_) {
          both = '';
        }
        const off = OFFERED.get(chatId);
        const offered = off && Date.now() - off.at < 15 * 60 * 1000 ? off.parts.join(' ') : '';
        const ownFlat = (own + '\n' + both + '\n' + offered + '\n' + JSON.stringify((c.run && c.run.said) || [])).toLowerCase().replace(/[^a-z0-9]+/g, ' ');
        const targets = rules && rules.length ? rules.map((x) => x.target) : [target];
        const madeUp = targets.filter((x) => x && !String(x).toLowerCase().replace(/[^a-z0-9]+/g, ' ').split(' ').some((w) => w.length >= 3 && ownFlat.includes(w)));
        if (madeUp.length) {
          store.log('staff-tools', `${chatId}: discount_setup quick refused — "${madeUp.join(', ')}" is not in their own words`);
          return JSON.stringify({ quick: false, why: `"${madeUp.join(', ')}" is not a brand or part they wrote`, next: 'ask them which brand or part and how much — never name one for them' });
        }
        const figs = rules && rules.length ? rules.flatMap((x) => [x.percent, x.salePrice]) : [percent, salePrice];
        const bad = figs.filter((v) => !theirs(v));
        if (bad.length) {
          store.log('staff-tools', `${chatId}: discount_setup quick refused — ${bad.join(', ')} is not in their own words`);
          return JSON.stringify({ quick: false, why: `${bad.join(', ')} is not a figure they wrote`, next: 'ask them how much discount they want (% or ₹ sale price) for that brand/part — never use a figure they did not write' });
        }
      }
      // The customer the open form already showed them ("Isi customer ka discount setup karein?").
      let row = chosenRow(config) || (open && open.row && open.step === 'confirmCustomer' && !customer ? open.row : null);
      // THE CUSTOMER IN THE SAME MESSAGE (15 Dec, real-model run: "goodwill motors maruti pe 5% discount 1 mahine ke
      // liye" went to the desk, which asked for their number): found here, by phone, GST or name; one account -> chosen.
      if (!row && customer) {
        const k = String(customer).trim();
        const digits = k.replace(/\D/g, '');
        const gst = /^\d{2}[A-Z]{5}\d{4}[A-Z][0-9A-Z]Z[0-9A-Z]$/i.test(k.replace(/\s/g, '')) ? k.replace(/\s/g, '').toUpperCase() : null;
        const args = gst ? { gst } : digits.length >= 10 && digits.length <= 12 ? { phone: digits.slice(-10) } : { name: k };
        const fr = JSON.parse(await findCustomer.invoke(args, config));
        row = chosenRow(config);
        store.log('staff-tools', `${chatId}: discount_setup quick: customer "${k.slice(0, 40)}" -> ${row ? 'chosen' : (fr.found || 0) + ' found, not chosen'}`);
        if (!row) return JSON.stringify({ quick: false, customerSearch: fr, next: 'they must pick the customer first: show customerSearch as find_customer says; once chosen (use_customer), call quick again with the SAME rule — do not ask for the rule again' });
      }
      if (!row) return NOT_CHOSEN;
      if (open) ds.cancel(chatId);
      const r = await bot.quickDiscount(m, row, { kind, target, percent, salePrice, duration, rules }, capture, tt);
      // The parts offered for a pick are the bot's own words for the next quick (a numbered pick).
      if (r && Array.isArray(r.partOptions)) OFFERED.set(chatId, { at: Date.now(), parts: r.partOptions.map((p) => String((p && p.partNo) || p || '')) });
      store.log('staff-tools', `${chatId}: discount_setup quick ${rules && rules.length ? rules.length + ' rules' : kind + ' ' + target + ' ' + percent + '%'} -> ${r.quick ? 'card shown' : 'not taken: ' + r.why}`);
      if (!r.quick) {
        return JSON.stringify({
          quick: false,
          why: r.why,
          ...(r.brandOptions ? { brandOptions: r.brandOptions } : {}),
          ...(r.partOptions ? { partOptions: r.partOptions } : {}),
          next: r.brandOptions
            ? 'ask them which of brandOptions they mean (a numbered list), then call quick again with that exact brand and the same %'
            : r.partOptions
            ? 'show them partOptions as a numbered list (part number and name, exactly as given) and ask which one; then call quick again with that exact part number and the same % or ₹ price (and how long, if they said it)'
            : 'tell them why in one plain line; for a part not found exactly, ask for the exact part number — or use action "start" for the full question-by-question setup',
        });
      }
      // HOW LONG, ASKED THOUGH THEY SAID IT (15 Dec, real-model run: "…on Bosch for Goodwill Motors for 2 weeks" got "Kitne
      // time ke liye?"): the model looks again at their message — a time in it goes in with "edit" now, not asked.
      const asksHowLong = (ds.get(chatId) || {}).step === 'duration';
      if (asksHowLong && !duration) said.length && store.log('staff-tools', `${chatId}: discount_setup quick asks how long — the model is told to check their message`);
      return JSON.stringify({ quick: true, inProgress: true, ...(asksHowLong && !duration ? { checkFirst: 'The form asks how long. If THEIR message already says it ("2 weeks", "30 din", "1 mahina", "hamesha"), do NOT send formSays: call discount_setup edit with duration exactly as they wrote it, and send what that returns. Only if they did not say it, send formSays.' } : {}), ...(r.notTaken && r.notTaken.length ? { notTaken: r.notTaken } : {}), formSays: said.join('\n\n') || null, note: 'send formSays EXACTLY as it is; their reply to it (how long, then haan / nahi) goes to action "answer"' });
    }
    // CHANGING THE CARD (founder, 11 Dec: "understand the msg do what agent saying with guardrails"): "ford nahi maruti
    // kar do", "8% kar do", "30 din", "2 number hata do", "hyundai 5% bhi add karo". Checked again as when first asked.
    if (action === 'edit') {
      if (!open) return JSON.stringify({ edited: false, note: 'no discount is being set up — use quick (or start)' });
      const r = await bot.editDiscount(m, { which, remove, kind, target, percent, salePrice, duration, minQty }, tt);
      store.log('staff-tools', `${chatId}: discount_setup edit ${JSON.stringify({ which, remove, kind, target, percent, salePrice, duration, minQty }).slice(0, 140)} -> ${r.ok ? 'card shown' : 'refused: ' + r.why}`);
      if (!r.ok) return JSON.stringify({ edited: false, why: r.why, ...(r.brandOptions ? { brandOptions: r.brandOptions } : {}), formStillAsks: (ds.get(chatId) || {}).lastAsked || null, note: 'nothing changed — tell them why in one plain line; the card as it was still waits' });
      return JSON.stringify({ edited: true, inProgress: Boolean(ds.get(chatId)), formSays: said.join('\n\n') || null, note: 'send formSays EXACTLY; only their own haan to it, in a later message, sends it' });
    }
    if (action === 'start') {
      if (open) return JSON.stringify({ inProgress: true, formSays: open.lastAsked || null, note: 'a discount setup is already open — use answer with what they say' });
      await bot.startDiscountChange({ ...m, body: 'discount set karna hai' }, 'discount set karna hai', capture, tt);
      store.log('staff-tools', `${chatId}: discount_setup start`);
      return JSON.stringify({ inProgress: Boolean(ds.get(chatId)), formSays: said.join('\n\n') || null });
    }
    if (action === 'answer') {
      if (!open) return JSON.stringify({ inProgress: false, note: 'no discount setup is open — start one if they want a discount' });
      // ONE ANSWER PER MESSAGE OF THEIRS (15 Dec, real-model run: one "skip" to "Minimum quantity?" was passed four times
      // in one turn — max qty, min and max amount skipped for him). Every question is asked (founder, 16 Oct).
      const turn = c.run || (c.run = { calls: 0, said: [] });
      // Their message ITSELF is the next answer ("bosch 8%" sent while the account was picked, now at "Brand wise ya
      // Part wise?" — the form reads brand + % there): it goes to the form once more, as they wrote it.
      const own00 = String((c.message && c.message.body) || '').trim();
      const st00 = ds.get(chatId);
      if (turn.discountAnswered && !turn.ownGiven && st00 && st00.step === 'type' && /\d/.test(own00) && /[a-z]{3,}/i.test(own00.replace(/\d+/g, ''))) {
        turn.ownGiven = true;
        store.log('staff-tools', `${chatId}: discount_setup second answer — their own "${own00.slice(0, 30)}" to the form at "type"`);
        const done0 = await bot.answerDiscount({ ...m, body: own00 }, own00, capture, tt);
        return JSON.stringify({ inProgress: Boolean(ds.get(chatId)), accepted: Boolean(done0), formSays: said.join('\n\n') || null });
      }
      if (turn.discountAnswered) {
        store.log('staff-tools', `${chatId}: discount_setup answer again in the same turn — refused`);
        const still = ds.get(chatId);
        // Their message also carries the rule ("bosch 8%" sent while the account was being picked): quick, now.
        const own0 = String((c.message && c.message.body) || '');
        if (still && still.row && /\d/.test(own0) && /[a-z]{3,}/i.test(own0.replace(/\d+/g, '')) && !/^\s*\d+\s*(din|days?|mahin|months?|saal|years?)\b/i.test(own0)) {
          store.log('staff-tools', `${chatId}: discount_setup second answer, their message is a rule — quick asked for`);
          return JSON.stringify({ accepted: false, next: `The customer is now ${still.row.name}. THEIR message also holds the rule: call discount_setup action "quick" with kind, target, percent or salePrice (and duration if they said it) exactly from their message — no customer param.` });
        }
        return JSON.stringify({ accepted: false, formStillAsks: (still && still.lastAsked) || null, note: 'Their message answered ONE question and it is taken. Send them the question the form asks now (formStillAsks) and wait for their reply — never answer it for them.' });
      }
      turn.discountAnswered = true;
      // The whole rule written to "Isi customer ka discount setup karein?": quick, with the customer shown — not an answer.
      {
        const st1 = ds.get(chatId);
        const own1 = String((c.message && c.message.body) || '');
        if (st1 && st1.step === 'confirmCustomer' && st1.row && /\d/.test(own1) && own1.trim().split(/\s+/).length >= 3) {
          turn.discountAnswered = false;
          store.log('staff-tools', `${chatId}: discount_setup answer at confirmCustomer is a whole rule — quick asked for`);
          return JSON.stringify({ accepted: false, next: `Their message is the rule itself for ${st1.row.name} (the customer shown is taken): call discount_setup action "quick" now with kind, target, percent or salePrice, and duration exactly from THEIR message — no customer param.` });
        }
      }
      let text = String(answer != null ? answer : m.body || '').trim();
      // THEIR WORDS, NEVER THE ASSISTANT'S (15 Dec, real-model run: to "bosch 8%" the assistant answered the account list
      // "2" and "haan" itself, and cut "15 din" to "15", which became the minimum quantity). An answer not in what they
      // wrote this turn: their message itself goes to the form.
      const own = String((c.message && c.message.body) || '').trim();
      const flat = (x) => String(x || '').toLowerCase().replace(/\s+/g, ' ').trim();
      if (own && text && !flat(own).includes(flat(text))) {
        store.log('staff-tools', `${chatId}: discount_setup answer "${text.slice(0, 40)}" is not in their message — their own words "${own.slice(0, 40)}" go to the form`);
        text = own;
      }
      const done = await bot.answerDiscount({ ...m, body: text }, text, capture, tt);
      if (!done && !said.length) {
        const still = ds.get(chatId);
        return JSON.stringify({ inProgress: Boolean(still), accepted: false, formStillAsks: (still && still.lastAsked) || null, note: 'not an answer to the discount question — deal with it, then ask formStillAsks again' });
      }
      return JSON.stringify({ inProgress: Boolean(ds.get(chatId)), formSays: said.join('\n\n') || null });
    }
    return JSON.stringify({ inProgress: Boolean(open), formSays: (open && open.lastAsked) || null });
  },
  {
    name: 'discount_setup',
    description:
      'Set up or change a discount rule for a customer — every time a staff member wants a discount ("discount set karna hai", "isko 10% de do", "discount badhao"). THE CUSTOMER NAMED IN THE SAME MESSAGE AS THE RULE ("goodwill motors maruti pe 5% 1 mahine"): action "quick" with customer set to that name/number — never the desk, never find_customer first. ONE MESSAGE WITH THE BRAND OR EXACT PART NUMBER AND THE %, a customer already chosen ("maruti pe 10% discount set kardo", "16510M68K10 pe 5% kar do"): A CHANGE TO THE CARD on screen ("ford nahi maruti kar do", "8% kar do", "30 din kar do", "min qty 5", "2 number hata do", "hyundai 5% bhi add karo"): action "edit" with only what changes (which, for a card of several) — never "answer", never a new "quick". action "quick" with kind, target (the brand or part number as they wrote it) and percent (several in one message: all of them in rules, ONE call — never one call per brand) — min qty, max qty and amounts take their defaults (1, none, none); how long is asked unless their message says it (pass it as duration only then); then the confirmation card; each reply of theirs goes to "answer". A REPLY TO AN OPEN FORM THAT ALREADY GIVES THE BRAND OR PART NUMBER AND THE % OR ₹ PRICE (and maybe how long) — "CT5W30SS50L es item ko 13000 main sale krna hai 30 days ke liye", "maruti 10%": action "quick" with them (it replaces the form; never one question at a time for what they already said). A part with a ₹ sale price ("16510M68K10 120 rs mein") is quick too, with salePrice instead of percent (a brand takes a % only). Without a brand/part AND a % or ₹ price, or a part name rather than its number: action "start"; then "answer" with each thing they say, exactly as they wrote it, while it is open (also after new_account, which opens it by itself for the new customer); "cancel" if they drop it; "status" for the question it waits on. It returns formSays: send it to them EXACTLY as it is — every question, one at a time, nothing skipped, nothing answered for them. If they ask about a question ("zaroori hai?", "ye kya hai?"), pass that too: the form answers it politely and asks again.',
    schema: z.object({
      action: z.enum(['quick', 'edit', 'start', 'answer', 'cancel', 'status']),
      answer: z.string().optional().describe('their reply, exactly as they wrote it'),
      kind: z.enum(['brand', 'part']).optional().describe('quick: brand-wise or part-wise'),
      target: z.string().optional().describe('quick: the brand name or the part number, as they wrote it'),
      percent: z.number().optional().describe('quick: the discount %, e.g. 10'),
      salePrice: z.number().optional().describe('quick, a PART only: the ₹ price to sell it at ("120 rs mein"), instead of percent — turned into a % against its MRP'),
      rules: z
        .array(z.object({ kind: z.enum(['brand', 'part']), target: z.string(), percent: z.number().optional(), salePrice: z.number().optional().describe('a part sold at this ₹ price, instead of a %') }))
        .optional()
        .describe('quick, TWO OR MORE brands/parts in one message ("maruti 10%, hyundai 8%"): every one of them here, instead of kind/target/percent — one card, one haan sends all'),
      which: z.string().optional().describe('edit, on a card of several: the rule to change — its number on the card ("2"), or its brand / part'),
      remove: z.boolean().optional().describe('edit, on a card of several: true drops that rule'),
      minQty: z.number().optional().describe('quick / edit: minimum quantity, only if they say it'),
      duration: z.string().optional().describe('quick: how long, ONLY if their message says it ("30 din", "3 mahine", "1 saal", "hamesha") — never filled in otherwise'),
      customer: z.string().optional().describe('quick: the customer as they wrote it in THIS message (name, phone or GST) when no customer is chosen yet — found and chosen here, no find_customer first'),
    }),
  },
);

// ---------------------------------------------------------------- bulk discount
// Many rules from one Excel file (founder, 9 Oct; core/bulkDiscount). "start"
// opens the discount setup for the chosen customer at the brand/part step and
// sends the template; the file they send back is read when it arrives (a file
// goes to the desk, never to the model) and they are shown which rows are
// ready; "send" after their yes files the batch for approval.
const bulkDiscountTool = tool(
  async ({ action, kind }, config) => {
    const c = cfgOf(config);
    const bot = c.bot;
    const chatId = chatOf(config);
    const discountSetup = require('../../core/discountSetup');
    const capture = [];
    const reply = async (x) => {
      if (x) capture.push(String(x));
      return true;
    };
    const m = { ...(c.message || {}), chatId, from: c.phone };
    if (action === 'cancel') {
      discountSetup.cancel(chatId);
      return JSON.stringify({ cancelled: true });
    }
    if (action === 'send') {
      const st = discountSetup.get(chatId);
      if (!st || st.step !== 'bulkConfirm') return JSON.stringify({ sent: false, why: 'no checked file is waiting — they must send the Excel first' });
      await bot.bulkDiscountSend(m, st, reply, t(chatId));
      return JSON.stringify({ sent: true, deskSaid: capture, note: 'it is REQUESTED: waiting for the approver\'s OK, then the Super Admin on the portal' });
    }
    const row = chosenRow(config);
    if (!row) return NOT_CHOSEN;
    if (!bot || !bot.sendBulkTemplate) return JSON.stringify({ error: 'it cannot be done from here' });
    const dealer = await require('../../integrations/dealerPortal').dealerIdForAccount(Number(row.id), row).catch(() => null);
    if (!dealer || !dealer.dealerId) return JSON.stringify({ error: 'a discount cannot be set for this customer: ' + ((dealer && dealer.why) || 'their dealer record is not found') });
    const st = {
      mode: 'change',
      step: 'target',
      draft: { kind: kind === 'part' ? 'part' : 'brand' },
      count: 0,
      setBy: (require('../../core/staffDirectory').whoIsSync(c.phone) || {}).name || null,
      customer: row.name,
      accountId: Number(row.id),
      dealerId: dealer.dealerId,
      odooPartnerId: dealer.odooPartnerId || null,
      lookedUpRow: row,
    };
    discountSetup.save(chatId, st);
    await bot.sendBulkTemplate(m, st, reply, t(chatId));
    return JSON.stringify({ started: true, templateSent: true, deskSaid: capture, next: 'ask them to fill it (or their own sheet) and send the Excel here; when it arrives they are shown which rows are ready — then, on their yes, bulk_discount send' });
  },
  {
    name: 'bulk_discount',
    description:
      'Many discount rules for the chosen customer from one Excel file — brand-wise or part-wise, each row a % or a sale rate, with optional min/max quantity, min/max amount and days. "start" with the kind sends them the template and waits for their file (it is read when it arrives, and they see which rows are ready). "send" only after their yes to those rows — one batch goes for approval. "cancel" to drop it.',
    schema: z.object({ action: z.enum(['start', 'send', 'cancel']), kind: z.enum(['brand', 'part']).optional() }),
  },
);

// "RE TRY KRO" (5 Dec, live, Ronak, Gautam Moters): the open confirm list searched again, each line by what the model
// understands it to mean — dealer spelling and Hindi made right ("Wagnor 69R staring Asb" -> "WagonR steering
// assembly"). What it finds becomes that line's options; the question is shown again and the bot reads the answer.
const searchOpenAgain = tool(
  async ({ items }, config) => {
    const c = cfgOf(config);
    const agentPick = require('../../core/agentPick');
    const rec = agentPick.get(c.chatId);
    if (!rec) return JSON.stringify({ searched: false, why: 'no parts are waiting to be confirmed in this chat — ask them to send the photo or list again' });
    const todo = (items || []).filter((x) => x && rec.items[Number(x.n) - 1] && rec.answers[rec.items[Number(x.n) - 1].item] === undefined && String(x.searchAs || '').trim());
    if (!todo.length) return JSON.stringify({ searched: false, why: 'give each open line number with what it means in catalogue words' });
    const quiet = { configurable: { ...(config && config.configurable), noCards: true } };
    const fp = JSON.parse(await require('./parts').findParts.invoke({ items: todo.map((x) => ({ description: String(x.searchAs).trim(), qty: rec.items[Number(x.n) - 1].qty, anyCar: true })) }, quiet).catch(() => '{}'));
    const updates = {};
    let found = 0;
    for (let k = 0; k < todo.length; k++) {
      const parts = (((fp.items || [])[k] || {}).parts || []).map((p) => ({ partNo: p.partNo, name: p.name || undefined })).filter((p) => p.partNo);
      if (!parts.length) continue;
      updates[todo[k].n] = await require('../../core/listJob').withStock(parts, rec.customer, rec.items[Number(todo[k].n) - 1].qty).catch(() => parts);
      found++;
    }
    store.log('agent-pick', `${c.chatId}: ${rec.id} searched again — ${found}/${todo.length} line(s) now have options`);
    const q = agentPick.refresh(c.chatId, updates);
    return JSON.stringify({ searched: true, linesWithOptionsNow: found, of: todo.length, show: q, showRule: 'Reply by pasting "show" exactly as it is — nothing added.' });
  },
  {
    name: 'search_open_parts_again',
    description:
      'They ask to search the parts in the open "❓ confirm kar dijiye" question AGAIN — "retry", "re try kro", "dobara dhundo", "phir se search karo". For each line still open give its number and what it MEANS in plain catalogue words: spelling and dealer/Hindi words made right, the car named properly, model codes (69R, 74L) and MRP kept as written, nothing invented. Shows the question again with what was found.',
    schema: z.object({ items: z.array(z.object({ n: z.number().describe('the line number in the question'), searchAs: z.string().describe('what the line means, e.g. "WagonR 69R steering assembly"') })) }),
  },
);

// "EK EK KARKE PUCHO" (founder, 19 Oct): the parts still to confirm, asked
// one at a time (core/agentPick).
const oneByOne = tool(
  async (_input, config) => {
    const c = cfgOf(config);
    const q = require('../../core/agentPick').oneByOne(c.chatId);
    if (!q) return JSON.stringify({ asked: false, why: 'no parts are waiting to be confirmed in this chat' });
    return JSON.stringify({ asked: true, show: q, showRule: 'Reply by pasting "show" exactly as it is — nothing added.', note: 'Their next replies (a letter, a part no., no, pata nahi) are read by the bot itself, one part after another.' });
  },
  {
    name: 'confirm_one_by_one',
    description: 'They want the parts waiting to be confirmed (the "❓ Ye parts confirm kar dijiye" list) asked ONE AT A TIME — "ek ek karke pucho", "one by one", "ek ek part batao". Asks the first one alone; the bot reads each answer and asks the next.',
    schema: z.object({}),
  },
);

// A WHATSAPP GROUP FOR AN EXISTING CUSTOMER, ON AN ADMIN'S WORD (founder, 31
// Oct: "only admin can make group and by saying customer number iska group
// bna do and bot check that customer information on dealer portal and then
// send msg of like templete it create like customer name X cartrend and when
// admin say ok then create group"). Only ADMIN_NUMBERS. The number is looked
// up on the Dealer Portal; the admin is shown what will be made; his own "ok"
// in a later message makes it — the same group a new account gets
// (core/customerGroup): the customer, the staff, their portal agent, the
// greeting and the invite links. A customer with a group gets no second one.
const groupAsks = chatState.slot('staffTools.groupAsk', { maxAgeMs: 60 * 60 * 1000 }); // chatId -> { accountId, name, phone, askedOn, at }
const ten10 = (p) => String(p || '').replace(/\D/g, '').slice(-10);
const customerGroupTool = tool(
  async ({ customerNumber, confirm }, config) => {
    const c = cfgOf(config);
    const chatId = chatOf(config);
    const m = c.message || {};
    const me = ten10(c.phone || m.from);
    const cfg = require('../../config');
    // EVERY SALES AGENT TOO (founder, 26 Nov: "make every sales agent make group of customer using same template which is
    // used by prateek sir, shubham maurya"): the same preview, the same OK, the same group.
    if (![...cfg.adminNumbers, ...(cfg.groupMakers || [])].some((a) => ten10(a) === me) && !require('../../core/salesOrder').isSalesPerson('91' + me)) {
      store.log('staff-tools', `${chatId}: customer group asked by someone not in the sales team — refused`);
      return JSON.stringify({ made: false, why: 'only the sales team or an admin can have a customer group made', say: 'Group sirf sales team ya admin banwa sakte hain.' });
    }
    const turn = String(m.id || '').split(':desk')[0];
    const cg = require('../../core/customerGroup');
    const asked = groupAsks.get(chatId);
    // AN ADMIN MAY HAVE IT TRIED ONCE in WhatsApp's pause (founder, 18 Dec: "Yes, add it"; live, The MANIC MECHANIC was
    // made at 6:33 pm by the dashboard's try, 14 hours before the pause ended). Warned first: a refusal starts it again.
    const canNow = Boolean(cg.pausedUntil()) && cfg.adminNumbers.some((a) => ten10(a) === me);

    if (confirm) {
      // HIS OWN OK, to the preview put in an earlier message.
      const shown = asked && asked.askedOn && asked.askedOn !== turn;
      const own = shown && m.body ? await require('../../core/replyReader').readReply({ question: `Make the WhatsApp group "${cg.nameFor(asked.name)}"?`, reply: String(m.body), options: { yes: canNow ? 'ok, make the group when the pause ends' : 'ok, make the group', no: 'do not make it', ...(canNow && asked.canNow ? { now: 'do not wait for the pause to end, try making it once right now ("abhi try karo", "try now")' } : {}) }, phone: me }).catch(() => null) : null;
      const tryNow = Boolean(own && own.answer === 'now' && canNow);
      if (!own || (own.answer !== 'yes' && !tryNow)) {
        if (own && own.answer === 'no') groupAsks.delete(chatId);
        store.log('staff-tools', `${chatId}: customer group ${asked ? 'for ' + asked.name : ''} — not made, ${shown ? 'his words are not an ok' : 'nothing shown to him yet'}`);
        return JSON.stringify({ made: false, nextStep: own && own.answer === 'no' ? 'He said no: nothing is made. Say so in one line.' : asked ? `NOT made. Paste the preview again and wait for HIS own "ok".` : 'NOT made. Ask for the customer\'s 10-digit number first.' });
      }
      groupAsks.delete(chatId);
      const answers = { phone: asked.phone, createdByPhone: '91' + me };
      const g = await cg.create(c.bot || null, { accountId: asked.accountId, firm: asked.name, answers, branchId: asked.branchId || null, askedBy: chatId, now: tryNow }).catch((e) => ({ failed: String((e && e.message) || e).slice(0, 120) }));
      store.log('staff-tools', `${chatId}: customer group for ${asked.name} (account ${asked.accountId}) on the admin's ${tryNow ? '"try now"' : 'ok'} — ${g.groupId ? 'made ' + g.groupId : g.skipped || g.failed}`);
      if (!g.groupId && g.skipped !== 'already has a group' && (cg.limited(g.failed) || cg.pausedUntil())) {
        // Kept to make later; an admin may still say "abhi try karo" to this message. Not after a try just refused.
        const offer = canNow && !tryNow;
        if (offer) groupAsks.set(chatId, { ...asked, askedOn: turn, canNow: true, at: Date.now() });
        return JSON.stringify({
          made: false,
          why: "WhatsApp's limit on new groups",
          say: (tryNow ? 'Abhi ek baar try kiya — WhatsApp ne phir mana kar diya.\n' : '') + groupLimitSay(cg.nameFor(asked.name)) + (offer ? '\n\n' + tryNowLine() : ''),
          sayRule: 'Paste "say" exactly, and nothing else.' + (offer ? ' If HIS next message asks to try it now, call create_customer_group with confirm: true.' : ''),
        });
      }
      if (!g.groupId) return JSON.stringify({ made: false, why: g.skipped === 'already has a group' ? 'it already has a group' : 'the group could not be made just now — it can be made by hand', say: g.skipped === 'already has a group' ? `${asked.name} ka group pehle se hai.` : `${cg.nameFor(asked.name)} abhi nahi ban paya — haath se bana dijiye.` });
      return JSON.stringify({ made: true, say: `👥 *${g.name}* ban gaya — invite link ${(g.sentTo || []).length} logon ko bhej diya.${(g.failed || []).length ? ' (' + g.failed.length + ' ko nahi gaya)' : ''}${g.link ? '\n' + g.link : ''}`, sayRule: 'Paste "say" exactly.' });
    }

    // THE CUSTOMER, BY THE NUMBER HE GAVE — read from the Dealer Portal. Named instead ("group create kardo Andhra ka",
    // 18 Nov, N.K. Jain Sir): the customer just chosen in this chat, by its number.
    let num = ten10(customerNumber);
    if (num.length !== 10) {
      const active = require('../../core/salesOrder').activeCustomer(chatId);
      if (active && ten10(active.phone).length === 10) num = ten10(active.phone);
    }
    if (num.length !== 10) return JSON.stringify({ made: false, nextStep: 'Ask him for the customer\'s 10-digit mobile number.' });
    const cust = await require('../../core/customers').resolve('91' + num).catch(() => null);
    if (!cust || cust.found === null) return JSON.stringify({ made: false, say: 'Dealer Portal abhi jawab nahi de raha — thodi der baad dobara bhejiye.' });
    if (!cust.found) return JSON.stringify({ made: false, say: `+91 ${num} ka koi account Dealer Portal pe nahi mila.` });
    const name = cust.name || ('Account ' + cust.buyerId);
    const existing = require('../../core/groupCustomer').groupFor(cust.buyerId) || ((store.load().customerGroups || {})[cust.buyerId] || {}).groupId;
    if (existing) return JSON.stringify({ made: false, say: `${name} ka WhatsApp group pehle se hai — dusra nahi banega.` });
    const agent = await require('../../core/customerAgent').agentFor(cust.buyerId, name).catch(() => null);
    const state = await cg.stateFor(cust.buyerId, { gstNo: cust.gstNo });
    const members = cg.membersFor({ phone: '91' + num, createdByPhone: '91' + me, state, agentPhone: agent && agent.phone });
    groupAsks.set(chatId, { accountId: Number(cust.buyerId), name, phone: '91' + num, branchId: cust.branchId || null, askedOn: turn, canNow, at: Date.now() });
    store.log('staff-tools', `${chatId}: customer group for ${name} (account ${cust.buyerId}, +91${num}) — shown to the admin, waiting for his ok`);
    const show = [
      '👥 *Naya WhatsApp group*',
      '',
      `*Group:* ${cg.nameFor(name)}`,
      `*Customer:* ${name} (account ${cust.buyerId})`,
      `*Number:* +91 ${num}`,
      `*Agent:* ${agent ? agent.name || '+' + agent.phone : 'portal pe nahi — aap add honge'}`,
      `*Members:* ${members.length}`,
      '',
      ...(cg.pausedUntil() ? [`⚠️ WhatsApp ne abhi naye group rok diye hain — OK karenge to ${limitEnds()} ke baad khud ban jayega.`, ...(canNow ? [tryNowLine(Number(cust.buyerId))] : []), ''] : []),
      'Bana dun? *OK* likhiye.',
    ].join('\n');
    return JSON.stringify({ made: false, show, showRule: `Paste "show" exactly as it is and nothing else. Only after HIS own reply says ok/haan${canNow ? ' (or asks to try it now)' : ''}, call create_customer_group with confirm: true.` });
  },
  {
    name: 'create_customer_group',
    description: 'ADMINS, GROUP MAKERS AND EVERY SALES AGENT. Make the WhatsApp group "<Customer> X Cartrends" for an existing customer when an admin gives the customer\'s number and asks ("9868332898 iska group bana do"). First call with customerNumber: it is looked up on the Dealer Portal and a preview comes back to paste. Call again with confirm: true only after the admin\'s own reply says ok, or "abhi try karo" when the preview or the last message offered it. A customer who already has a group gets no second one.',
    schema: z.object({
      customerNumber: z.string().optional().describe('the customer\'s 10-digit mobile number, as the admin gave it — or leave it out when he named the customer and find_customer / use_customer has just chosen it'),
      confirm: z.boolean().optional().describe('true only after the admin said ok (or "abhi try karo") to the preview'),
    }),
  },
);

const TOOLS = [customerGroupTool, oneByOne, searchOpenAgain, findCustomer, useCustomer, takeList, partsFromPdf, partDetails, rightNumber, showCart, addToOrder, changeQuantity, removeFromOrder, reduceDiscount, sendDraftSo, useSimilar, cancelOrder, placeOrder, sendLedger, listInvoices, sendInvoice, recentOrders, sendSignedBill, discountSetupTool, requestCreditNote, pendingEnquiries, recallEnquiry, require('./web').shopifyImage, newAccount, bulkDiscountTool];

// request_discount stays for its checks (scripts/smoke); agents get discount_setup.

// WHATSAPP'S LIMIT ON NEW GROUPS (founder, 17 Dec, Shubham Maurya's D.C INTERNATIONAL: "abhi nahi ban paya — haath se
// bana dijiye" said nothing of why). The group number may make no new group until the pause core/customerGroup set.
function limitEnds(now = Date.now()) {
  const until = require('../../core/customerGroup').pausedUntil(now);
  return until ? new Date(until).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', hour12: true }) : '';
}
// The warning an admin sees before "abhi try karo": a refusal starts the wait again for everyone in line.
function tryNowLine(accountId = null) {
  const list = require('../../core/customerGroup').waitingList().map(([id]) => Number(id));
  const n = new Set(accountId ? [...list, accountId] : list).size;
  const hours = Math.max(1, Number(process.env.WA_GROUP_PAUSE_HOURS) || 24);
  return `Abhi ek baar try karna ho to *abhi try karo* likhiye — WhatsApp ne phir mana kiya to ${hours} ghante ka wait ${n > 1 ? `sabhi ${n} groups ke liye ` : ''}dobara shuru hoga.`;
}
// It is kept and made by itself after the pause, and he is told (founder, 18 Dec; customerGroup.makeWaiting).
function groupLimitSay(groupName, now = Date.now()) {
  const when = limitEnds(now);
  return `⚠️ *${groupName}* abhi nahi ban sakta — WhatsApp ne hamare group number se naye group banana kuch der ke liye rok diya hai (ek din mein bahut group bane).` +
    `\n${when ? when + ' ke baad' : 'Rok hatne ke baad'} main khud bana dunga aur yahan bata dunga — dobara bolne ki zaroorat nahi.` +
    '\nJaldi chahiye to kisi aur phone se group bana ke customer aur hamara group number add kar dijiye.';
}

module.exports = { _groupLimitSay: groupLimitSay, _incompleteNumbers: incompleteNumbers, _wholeNumbersAsWritten: wholeNumbersAsWritten, customerFirst, TOOLS, partDetails, listFirst, heldAskedFor: (chatId, id) => { const h = heldAsked.get(chatId); return Boolean(h && h.id === id); }, _retired: [requestDiscount], findCustomer, useCustomer, placeOrder, takeList, finishList, _looksLikeNumber: listJob.looksLikeNumber, _fullList: listJob.fullList, _found: found, _leftOut: leftOut };
