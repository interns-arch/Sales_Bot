'use strict';
// THE WORK THE TEMPLATES USED TO DO — as tools that return FACTS.
//
// A customer's message is answered by the agent and only by the agent, which
// writes every word itself. What the template path did for them is still
// needed — an order list read off a photo, an account opened, a number plate
// looked up, their own balance — so each is a tool here. Each one does the
// same work with the same code, keeps every side effect (the account request
// still reaches the Sales Head, the portal is still asked), and hands the
// agent what happened as facts to write from.
//
// Where the existing workflow speaks in sentences — the account form's
// questions, the account summary — the sentence comes back as a FACT ("what
// the form needs next") in English, and the agent says it in the customer's
// language and its own voice. A capturing `reply` stands in for the one that
// used to send it, so nothing here reaches the customer directly.
const { tool } = require('langchain');
const { z } = require('zod');

const availability = require('../../core/availability');
const { partFacts } = require('./partFacts');
const { STATUS_HELP, discountsOf } = require('./commerce');
const customerCreate = require('../../core/customerCreate');
const customers = require('../../core/customers');
const lookup = require('../../core/customerLookup');
const vahan = require('../../integrations/vahan');
const store = require('../../store');
// Named apart from the tools' own `config` argument (LangChain's run config).
const appConfig = require('../../config');
const { contextFrom } = require('../context');

// English, whichever language the customer writes: these are facts for the
// model, which writes the reply in theirs.
const facts = (en) => en;

// Stands in for the bot's `reply`: collects what the workflow would have sent,
// sends nothing.
function capture() {
  const said = [];
  const fn = async (text) => {
    if (text) said.push(String(text));
    return true;
  };
  fn.said = said;
  return fn;
}

const botOf = (config) => (config && config.configurable && config.configurable.bot) || null;
const messageOf = (config) => (config && config.configurable && config.configurable.message) || null;

const packOf = (partNo) => {
  const m = /(\d{1,2})PK$/i.exec(String(partNo || ''));
  return m ? Number(m[1]) : null;
};

// Status names for what they mean to the customer, as check_stock_and_price
// gives them.
function statusOf(src) {
  return src === 'available'
    ? 'in_stock'
    : src === 'partial'
      ? 'part_in_stock_rest_on_order'
      : src === 'unavailable'
        ? 'on_order'
        : src === 'unidentified'
          ? 'not_recognised_by_portal'
          : 'not_confirmed_yet';
}

// ----------------------------------------------------------- order lists
const resolveOrderList = tool(
  async ({ items }, config) => {
    const asList = await customerListFirst(config);
    if (asList) return asList;
    const ctx = contextFrom(config);
    const want = (items || [])
      .map((i) => ({ part: String((i && i.part) || '').trim(), qty: Math.max(1, Math.floor(Number(i && i.qty)) || 1), qtyGiven: Number(i && i.qty) > 0 }))
      .filter((i) => i.part);
    if (!want.length) return JSON.stringify({ error: 'no parts were given' });

    let lines = [];
    try {
      lines = await availability.resolve(want.map((w) => ({ item: w.part, qty: w.qty })), ctx.customer);
    } catch (e) {
      return JSON.stringify({ error: 'the dealer portal did not answer', askAPerson: true });
    }

    // THE CLOSE MATCHES the template used to walk through one by one: a
    // number the portal does not know, where a catalogue part starts the
    // same way ("72371M56R00" -> "72371M56R005PK", the pack of five).
    const unknown = lines.map((l, i) => ({ l, i })).filter(({ l }) => (l.source || 'unknown') === 'unidentified');
    let close = new Map();
    const bot = botOf(config);
    if (unknown.length && bot && typeof bot.closestMatches === 'function') {
      try {
        close = await bot.closestMatches(unknown.map(({ i }) => want[i].part));
      } catch (e) {
        store.log('agent', 'closest-match search failed: ' + String((e && e.message) || e).slice(0, 80));
      }
    }

    const eta = appConfig.onOrderEtaDays;
    return JSON.stringify({
      lines: lines.map((l, i) => {
        const w = want[i] || {};
        const src = l.source || 'unknown';
        const base = { asked: w.part, qty: w.qty, qtyGiven: Boolean(w.qtyGiven) };
        if (src === 'unidentified') {
          const c = close.get(w.part);
          return c
            ? { ...base, status: 'close_match_only', closeMatch: { partNo: c.partNo, name: c.name || null, packOf: packOf(c.partNo) } }
            : { ...base, status: 'not_recognised_by_portal' };
        }
        return {
          ...base,
          ...partFacts(l, { asked: w.part, qty: w.qty, qtyGiven: w.qtyGiven }),
          packOf: packOf(l.partNo),
        };
      }),
      yourDiscounts: await discountsOf(ctx.customer),
    });
  },
  {
    name: 'resolve_order_list',
    description:
      'Check a whole ORDER LIST in one call — several part numbers with quantities, typed or read off a photo or a document. Faster than one check_stock_and_price per part, and it also finds the CLOSE MATCH for a number the portal does not know (a catalogue part that starts the same way, often the pack version). ' +
      'Returns facts per line, and for "close_match_only" the suggested part. It adds nothing to the cart: when they are ordering, add the matched lines with add_to_order, then ask about each close match (a short numbered list is fine). ' +
      STATUS_HELP,
    schema: z.object({
      items: z
        .array(z.object({ part: z.string().describe('the part number as written'), qty: z.number().optional().describe('how many they want, if they said') }))
        .describe('every line of the list'),
    }),
  },
);

// ----------------------------------------------------------- the account form
const accountForm = tool(
  async ({ action, forSomeoneElse, answer }, config) => {
    const ctx = contextFrom(config);
    const bot = botOf(config);
    const chatId = ctx.chatId;
    if (!chatId || !bot) return JSON.stringify({ error: 'no conversation to open an account in' });

    if (action === 'cancel') {
      customerCreate.cancel(chatId);
      return JSON.stringify({ cancelled: true });
    }

    const open = customerCreate.pending(chatId);

    if (action === 'start') {
      if (open) return JSON.stringify({ alreadyInProgress: true, note: 'a form is already open — use action "answer" with what they say' });
      // A CUSTOMER OPENS ONLY THEIR OWN ACCOUNT (founder, 28 Sep). An account
      // for somebody else - another shop, another number - is opened by our
      // sales team, not on this chat: one number cannot speak for another.
      // (Every caller of this tool is a customer: staff never reach the agent.)
      if (forSomeoneElse) {
        store.log('agent', `${ctx.phone}: asked to open an account for someone else — customers cannot; told the sales team does it`);
        return JSON.stringify({
          started: false,
          refused: 'account_for_someone_else',
          tellCustomer:
            'An account for someone else is opened by our sales team, not on this chat - that person can message us from their own number to open theirs. Tell them that in a line, in their language. Do not ask for anyone\'s GST number or details.',
        });
      }
      // ALREADY FILED and waiting on the Sales Head: say its real id.
      const filed = customerCreate.parkedFor(chatId);
      if (filed) {
        return JSON.stringify({
          started: false,
          withSalesHead: true,
          requestId: filed.requestId,
          name: filed.name,
          note: 'Their account request is already with the Sales Head under this id. Tell them so; they will hear as soon as it is open. Do not open another form.',
        });
      }
      // THIS number already has an account: there is nothing to open.
      const already = await customers.resolve(ctx.phone).catch(() => ({ found: null }));
      if (already && already.found === null) return JSON.stringify({ error: 'the portal is not answering, so we cannot tell whether they already have an account — ask them to try again in a few minutes' });
      if (already && already.found) {
        return JSON.stringify({
          alreadyRegistered: true,
          name: already.name || null,
          note: 'this number already has an account. Tell them so; they can order on it. An account for someone else is not opened on this chat.',
        });
      }
      if (customerCreate.inGroup(chatId)) return JSON.stringify({ started: false, refused: 'group', say: customerCreate.GROUP_REFUSAL(facts), note: 'No account is opened in a group. Send "say" as it is; open no form.' });
      const first = customerCreate.start(chatId, ctx.phone, facts, { forSomeoneElse: false });
      return JSON.stringify({ started: true, nextQuestion: first });
    }
    if (action === 'answer') {
      if (!open) return JSON.stringify({ inProgress: false, note: 'no account form is open' });
      // The message itself, so a shop photo or a dropped pin reaches the form.
      const m = { ...(messageOf(config) || { chatId, from: ctx.phone }), chatId, from: ctx.phone };
      const said = String(answer != null ? answer : m.body || '').trim();
      const step = await customerCreate.answer(chatId, m, said, facts);
      // NOT AN ANSWER IS NOT "NO FORM" (1 Oct, live): this said inProgress
      // false when the form had only passed on a message it could not use,
      // and the model took the form for finished — "request Sales Head ke
      // paas bhej di gayi" — while it still waited for the shop photo.
      if (!step) {
        const still = customerCreate.waitingFor(chatId);
        if (still) {
          return JSON.stringify({
            inProgress: true,
            accepted: false,
            stillWaitingFor: still.key,
            formAsks: still.ask[1],
            note: 'That was not an answer to the form, which is still open and waiting for this. NOTHING has been sent for approval and there is NO request id yet. Answer what they said if it was a question, then ask the form\'s question again.',
          });
        }
        return JSON.stringify({ inProgress: false });
      }
      const reply = capture();
      if (step.done) {
        await bot.finishNewCustomer(m, step.form, reply, facts);
        return JSON.stringify({ done: true, requestId: (step.form && step.form.answers && step.form.answers.requestId) || null, whatHappened: reply.said });
      }
      if (step.review) {
        await bot.reviewNewCustomer(m, step, reply, facts);
        return JSON.stringify({ done: 'sent_for_review', whatHappened: reply.said });
      }
      // The next question, or what was wrong with the answer — as a fact.
      return JSON.stringify({ inProgress: Boolean(customerCreate.pending(chatId)), formSays: step.reply || null });
    }

    // status
    if (open) {
      const still = customerCreate.waitingFor(chatId);
      return JSON.stringify({ inProgress: true, forSomeoneElse: Boolean(open.forSomeoneElse), stillWaitingFor: still && still.key, sentForApproval: false });
    }
    const filed = customerCreate.parkedFor(chatId);
    if (filed) return JSON.stringify({ inProgress: false, withSalesHead: true, requestId: filed.requestId, name: filed.name });
    return JSON.stringify({ inProgress: false });
  },
  {
    name: 'account_form',
    description:
      'Open THIS customer\'s OWN account on the portal, one question at a time: GST number, shop name, a photo of the shop, a location pin and so on. The request then goes to the Sales Head for approval. ' +
      'action "start" when they ask to open their own account. An account for SOMEONE ELSE is not opened here (our sales team does that): "start" with forSomeoneElse: true only returns that answer. "answer" with what they said whenever a form is open — a photo or a location they send is passed on automatically; "cancel" if they drop it; "status" to check. ' +
      'A GST number that is already another account is refused by the form: tell them exactly what the form says (send their OWN valid GST number) and nothing else — do not offer to take an order on it. ' +
      'It returns what the form needs next ("nextQuestion" / "formSays") as a fact: ask it in your own words and the customer\'s language, one question at a time. ' +
      'The shop photo and the shop location are REQUIRED: if they say they cannot send one ("photo not available", "location nahi hai"), still call "answer" with exactly what they said — the form explains it is required and asks again; tell them that. A photo taken with a GPS camera app carries the location, and then the location is not asked for. Owner date of birth and bank details are optional ("skip" moves on). ' +
      'The request has gone for approval ONLY when this tool returns done:true with a requestId — then say so and give the requestId. Until then it has NOT been sent: never say it has, and never name an approver.',
    schema: z.object({
      action: z.enum(['start', 'answer', 'cancel', 'status']),
      forSomeoneElse: z.boolean().optional().describe('the account is for another person or shop, not this number'),
      answer: z.string().optional().describe('the customer\'s answer, exactly as they wrote it'),
    }),
  },
);

// ----------------------------------------------------------- vehicles
const lookupVehicle = tool(
  async ({ plate }, cfg) => {
    if (!vahan.enabled()) return JSON.stringify({ found: false, why: 'vehicle lookup is not available — ask them for the make, model and year' });
    const p = vahan.plateIn(plate) || String(plate || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (!p) return JSON.stringify({ found: false, why: 'that is not a number plate' });
    let car = null;
    try {
      car = await vahan.lookup(p);
    } catch (e) {
      return JSON.stringify({ found: false, why: 'the vehicle registry did not answer — ask for the make, model and year' });
    }
    if (!car) return JSON.stringify({ found: false, plate: p, why: 'no record for this plate — ask for the make, model and year' });
    // This chat's car from now on: every part search narrows to it (core/vehicle, partHunt).
    const chatId = require('../context').contextFrom(cfg).chatId;
    if (chatId) require('../../core/vehicle').remember(chatId, { ...car, plate: p });
    return JSON.stringify({ found: true, plate: p, maker: car.maker || null, model: car.model || null, variant: car.variant || null, fuel: car.fuel || null, year: car.year || null });
  },
  {
    name: 'lookup_vehicle',
    description:
      'Look up a car from its NUMBER PLATE (e.g. "DL7CW1692"): maker, model, variant, fuel and year from the national registry. Use it when they send a plate instead of naming the car, then find the part for that car. Confirm the car with them in a few words before you rely on it.',
    schema: z.object({ plate: z.string().describe('the number plate as they wrote it') }),
  },
);

// ----------------------------------------------------------- their own account
const myAccount = tool(
  async ({ about }, config) => {
    const ctx = contextFrom(config);
    const intent = about === 'credit_notes' ? 'credit' : about === 'billed' ? 'billed' : about === 'orders' ? 'status' : 'ledger';
    let said = null;
    try {
      said = await lookup.answerOwn(require('../context').accountPhone(ctx), intent, facts);
    } catch (e) {
      return JSON.stringify({ error: 'the account could not be opened right now' });
    }
    if (!said) return JSON.stringify({ found: false, why: 'no account for this number, or nothing on it' });
    // The account system's own summary, as facts: their balance and bills are
    // theirs to see. Say it plainly in your words; every figure exactly as it is.
    return JSON.stringify({ found: true, account: said });
  },
  {
    name: 'my_account',
    description:
      'THIS customer\'s own account: "balance" (what they owe, recent bills), "credit_notes", "billed" (whether recent orders were billed) or "orders". Only ever their own — never another customer\'s. Returns the account system\'s summary as facts; tell them in your own words, every figure exactly as given.',
    schema: z.object({ about: z.enum(['balance', 'credit_notes', 'billed', 'orders']) }),
  },
);

// A LONG LIST FROM THE CUSTOMER (founder, 13 Oct, the 100+ line plan, phase 6):
// the same run the sales team has (core/listJob) — read from the message by
// code, part numbers in batches, named items searched, Prateek Sir asked once,
// the complete list sent by itself, then the
// final list once he answers. Saved step by step; a restart picks it up.
// A CUSTOMER'S LONG LIST GOES THROUGH take_list, WHATEVER TOOL THE AGENT REACHED FOR (founder,
// 5 Nov; live, AUTOPRTZ LLP's 15 lines: searched one by one, the 3 numbers not found were left
// out of the answer, and what they wrote beside each part was refused as invented). The same
// rule as the sales team (agent/tools/staffOrders listFirst): handed back once, then started
// from the message itself. null: not such a list, carry on.
// THREE LINES MAKE A LIST (founder, 13 Nov, "Fix all"; live, Bansal Auto Parts: Roshan's 5 lines were answered one at
// a time, and 57611M56R00 ×4 and "front shoker 66T" were never searched; Sandeep's 3 lines lost 57611M71P00 ×4). As for
// the sales team: every line gets its answer on the Complete list.
const LONG_LIST_LINES = 3;
// A PHOTO OF A PART LIST (founder, 12 Nov; live, Orix 🤝 Cartrends, 11 Nov: two photos of 14 and 15 Mahindra numbers,
// each searched, and only the 2 found were answered; "baki numbers hamare stock mein nahi mil rahe" for the rest,
// and nobody was asked for them). Three lines read from it make it a list: every line gets its answer, and what we
// do not have goes to Management, as with a typed list. -> [{ text, qty }] | null
const PHOTO_LIST_LINES = 3;
function photoList(message) {
  const lines = (message && Array.isArray(message._photoLines) ? message._photoLines : [])
    .map((l) => ({ text: String((l && (l.item || l.text)) || '').trim(), qty: Math.max(1, Math.floor(Number(l && l.qty)) || 1) }))
    .filter((x) => x.text);
  return lines.length >= PHOTO_LIST_LINES ? lines : null;
}
const customerListTurns = new Map(); // chatId -> { id, refusedAt, started }
const SAME_STEP_MS = 1500; // calls made together are one attempt
async function customerListFirst(config) {
  const message = config && config.configurable && config.configurable.message;
  if (!message || message._followUp) return null;
  const ctx = contextFrom(config);
  if (!ctx.chatId || !(ctx.customer && ctx.customer.buyerId)) return null;
  if (!photoList(message) && !require('../../core/listJob').readsAsList(message.body, LONG_LIST_LINES)) return null;
  const agentPick = require('../../core/agentPick');
  if (agentPick.isAgentChat(ctx.phone) || require('../../core/groupCustomer').isStaffNumber(ctx.phone) || agentPick.get(ctx.chatId)) return null;
  const id = message.id || message.body;
  let turn = customerListTurns.get(ctx.chatId);
  if (!turn || turn.id !== id) {
    turn = { id };
    customerListTurns.set(ctx.chatId, turn);
  }
  if (turn.started) return JSON.stringify({ done: false, listStarted: true, note: 'This list is already being checked. Tell them so in ONE short line, nothing about any part.' });
  if (!turn.refusedAt || Date.now() - turn.refusedAt < SAME_STEP_MS) {
    turn.refusedAt = turn.refusedAt || Date.now();
    store.log('agent', `${ctx.chatId}: a long list came to a line-by-line tool — sent to take_list`);
    return JSON.stringify({ done: false, useTakeList: true, note: 'NOTHING was done: this message is a long list. Call take_list now, once, with every part line: a number exactly as written, an item in words with its brand and size. Leave out lines that are no part.' });
  }
  store.log('agent', `${ctx.chatId}: long list started by code, from the message`);
  return takeList.invoke({ items: [] }, config);
}

const takeList = tool(
  async ({ items }, config) => {
    const ctx = contextFrom(config);
    const bot = botOf(config);
    if (!(ctx.customer && ctx.customer.buyerId)) return JSON.stringify({ error: 'this number has no portal account yet — use resolve_order_list for prices, or account_form to open one' });
    const message = (config && config.configurable && config.configurable.message) || null;
    // A photo's list is what was read from the photo, line by line; the caption is not a part.
    const fromPhoto = photoList(message);
    const list = fromPhoto ? { items: fromPhoto, received: fromPhoto.length, unreadable: [] } : require('../../core/listJob').readList(message && message.body, items);
    if (!list.items.length) return JSON.stringify({ error: 'no items given' });
    const r = require('../../core/listJob').start(bot, { chatId: ctx.chatId, phone: ctx.phone, customer: ctx.customer, list: list.items, received: list.received, unreadable: list.unreadable, asker: ctx.customer.name || null });
    if (r.error) return JSON.stringify(r);
    if (message) customerListTurns.set(ctx.chatId, { id: message.id || message.body, started: true });
    // THE CHECKING LINE, WORD FOR WORD (founder, 1 Dec sample).
    const who = (ctx.customer && ctx.customer.name) || 'Aapki list';
    const said = require('../../core/lang').for(ctx.chatId)(`🔎 *${who}* — ${r.lines} parts are being checked…\nStock and rate come here in about a minute.`, `🔎 *${who}* — ${r.lines} parts check ho rahe hain…\nStock aur rate 1 minute mein yahin aayega.`);
    return JSON.stringify({
      started: true,
      lines: r.lines,
      reply: said,
      note: 'Send exactly the "reply" text, word for word, as your whole answer — nothing before or after it. Say nothing about any part yet; the list itself is sent separately.',
    });
  },
  {
    name: 'take_list',
    description:
      'A LONG LIST of parts from the customer (10 or more lines — part numbers and/or parts named in words). Starts the whole check and returns at once: every part number goes in the cart, every named item is searched, what is found goes in the cart, and whatever is still unsettled goes to Prateek Sir. The complete list (part number, name, stock, price) is sent to the chat by itself only once every part is settled — after Prateek Sir has answered, when he was asked. Never take such a list line by line.',
    schema: z.object({
      items: z.array(z.object({ text: z.string().describe('the part number as written, or the item in words with its brand and size'), qty: z.number().optional() })).describe('every line of their list, one entry per part'),
    }),
  },
);

// THE PARTS OF A BILL PDF SENT EARLIER, ONLY WHEN ASKED (founder, 28 Nov; core/billPdf).
const partsFromPdf = tool(
  async (_input, config) => {
    const ctx = contextFrom(config);
    const h = ctx.chatId ? require('../../core/billPdf').get(ctx.chatId) : null;
    if (!h) return JSON.stringify({ started: false, why: 'no bill PDF with parts has been sent in this chat lately', note: 'Say you cannot see the parts of that PDF and ask them to send it again or type the part numbers. NEVER write part numbers yourself.' });
    store.log('agent', `${ctx.chatId}: parts_from_pdf — ${h.lines.length} line(s) of "${h.fileName || 'the PDF'}"`);
    return takeList.invoke({ items: h.lines.map((l) => ({ text: l.item, qty: l.qty })) }, require('../../core/billPdf').configWithPdf(config, h));
  },
  {
    name: 'parts_from_pdf',
    description:
      'The parts of the bill / invoice PDF they sent in this chat earlier, which were NOT checked when it came. Call it only when they ask about that PDF parts (availability, stock, price, "ye sab chahiye"). It runs every line of the PDF as a list, like take_list. Never type the PDF part numbers yourself.',
    schema: z.object({}),
  },
);

module.exports = { _photoList: photoList, customerListFirst, takeList, partsFromPdf, resolveOrderList, accountForm, lookupVehicle, myAccount };
