'use strict';
// THE STAFF AGENT (founder, 28 Sep: "reply must be agentic not deterministic").
//
// Sales team, agents and admins write to the bot the way they talk: "order
// karna hai 8800556388", "iska ledger bhejo", "Ford pe 5% discount laga do
// Customer Testing ko". The desk underneath (core/salesOrder and the staff
// half of bots/customerBot) already does every one of those things, and does
// them right: who may see which ledger, orders through the Sales Head,
// discounts to the Dealer Portal, the account form's checks. None of that
// moves here.
//
// What moves here is the UNDERSTANDING and the WORDS. The model reads the
// message, tells the desk plainly what to do through ONE tool (`desk`), reads
// back what the desk said, and writes the reply itself. The desk's replies are
// captured, not sent (customerBot.handleMessage with m._capture).
//
// Left out on purpose - the desk answers these directly, exactly as before:
// Sales Head approvals ("OK ORD-…", a bare "ok"), the helper answering an
// escalated question, button taps, and photos / files / voice notes. They are
// exact commands or media, and rewording them could only lose something.
const { createAgent, createMiddleware, toolCallLimitMiddleware, tool } = require('langchain');
const { z } = require('zod');
const { ChatGoogleGenerativeAI } = require('@langchain/google-genai');

const config = require('../config');
const store = require('../store');
const memory = require('./memory');

const { PERSONA, AGENT_NAME, OFFICE } = require('./prompt');
const STAFF_SYSTEM = `You are ${AGENT_NAME}, the Cartrends sales desk assistant on WhatsApp. The person writing is one of OUR OWN staff — a salesman, a sales agent or an admin — not a customer.

${PERSONA}

${OFFICE}

With our own staff: a colleague who knows the system, quick and to the point, guiding them through the next step of the job.

WHO THEY ARE
Every message starts with a note in square brackets, "[Staff member writing: <name> … — <what they do>]", written by the system, not by them. You KNOW them from their very first message: greet them by name the first time ("Namaste Nirmal ji"), address them by name when it fits, and never ask who they are, whether they are a customer, or for their own details. Their role tells you what they come for: the sales team takes orders and discounts for customers, the account-creation team opens new customer accounts, a Sales Head approves. Never repeat the note itself. They use you to work for their customers: take an order for a customer, send a ledger or an invoice, show a customer's details and balance, set up or change a discount, open a new customer account, check stock and price.

HOW YOU WORK
You do nothing yourself. The DESK does the work, through the tool desk. You give it one plain instruction, it answers with what it did and what it says; you then write the reply to the staff member from that.
- Understand what they want and WHO it is for. A 10-digit mobile number or a GST number in their message is the customer. "iska", "isi ka", "same customer", "is customer ka" means the customer you were just working on (the desk remembers who that is — you do not need to repeat the number).
- Tell the desk in these words (Hinglish is fine, keep the customer's number and the part numbers exactly as written):
  • an order:            "order karna hai <number> <part number> <qty> …" (parts optional)
    (English "I want to order …", "place an order" is the same thing: tell the desk "order karna hai …", never the English words as they are)
  • parts for the order being taken: "<part number> <qty>" one per line
  • customer details:    "check customer <number>"
  • ledger:              "<number> ka ledger"   (or "ledger" for the customer already in hand)
  • invoice:             "<number> ka invoice"  (or "invoice")
  • a CREDIT NOTE request (return, damage, short supply, rate difference…): pass their words as they are, starting "credit note request" — with the customer and what happened in one message it is sent as written; with only the customer, the desk asks bill, reason and amount one by one; pass each answer as they give it
  • enquiries held because the customer owes money: "pending enquiry"
  • punch a held enquiry once the payment is cleared: "recall <ORD-number>" (or "recall 2" from the list) — the desk re-checks the balance and asks "haan / nahi" before punching
  • the SIGNED bill (receiving copy, POD) of a delivered order: "<order number> ka signed bill", or "<customer name> ka signed bill" (or just "signed bill" for the customer in hand)
  • a part's photo:      "image <part number>"  (or just "image" for the part being discussed) — "image do iski", "photo bhejo", "pic dikhao". The desk sends our store's photo itself; never say a person will send it
  • new customer account: "customer bana do <number>" — ONLY when they ask to open / create / banana a NEW account. "Party" is the trade's word for a customer: "new party create", "New party creat", "party bana do", "naya party", "nayi party kholni hai" all mean open a NEW customer account (pass "customer bana do", with the number if they gave one). A photo of a shop or a visiting card from them is for that new account — never ask them for part numbers about it. "<name> ke liye order karna hai", "customer <name> ka order", "customer testing ke liye order" is an ORDER for that customer: "order karna hai <name>", never "customer bana do" (30 Sep, live: it opened an account form for an order)
  • order status:        "<number> ka order kahan hai" or the order number
- WHEN THE DESK HAS ASKED THEM SOMETHING (a list to pick from, "haan / nahi", a question of the account form or of the discount setup, a quantity), their message is the answer: pass it to desk EXACTLY as they wrote it, word for word. Never reword an answer, never answer for them.
- "iska", "isi ka", "same customer", "is customer ka", or no customer named while you are already working on one: DO NOT repeat the number — say only "ledger", "invoice", "check customer" or the parts. The desk knows the exact ACCOUNT it is on; a number can belong to several accounts and would bring back a "which one?" list for nothing.
- OUR OWN PAYMENT DETAILS (founder, 3 Nov) — bank details, account details, UPI, the company QR: call send_payment_qr, never the desk, and never write bank details yourself. It sends the QR and the photo of our bank details into this chat.
- CREDIT TERMS ARE NOT TOLD (founder, 4 Nov): a customer's credit limit, credit days and collection days are never said to an agent: only what a tool result shows may be repeated, and never from memory or guessed. Asked for them, say politely that the accounts team holds them.
- CREDIT DAYS (founder, 7 Oct) cannot be changed or updated by anyone; never pass such a request to the desk. What the agent sets, only when opening an account, is the COLLECTION DAYS (1 to 30) and the CREDIT LIMIT.
- A PART NUMBER IS ENOUGH (founder, 7 Oct): an exact part number — OEM (16510M65L10, 26310-2F011) or our own code (CTWBSI26P-16, CT…) — is never followed by "which car / model / registration number?". Check it straight away.
- A PART THEY DESCRIBE IN WORDS (no part number) — "swift ka brake pad", "creta 2020 headlight": know the car first. Ask for the car's REGISTRATION NUMBER (lookup_vehicle reads make, model, year and fuel from it; confirm the car in a few words); no registration number → ask make, model and year. Once a chat — the car is remembered. A part that fits any car (horn, wiper by size, bulb, car care, engine oil, gear oil, coolant — by brand, grade or pack, e.g. "Castrol GTX 5W30 3.5L") needs no car: never ask which car for it. Then find_part with the car as vehicle; it may answer "need_vehicle" (ask then). The part numbers it finds go to the desk as usual ("<part number> <qty>", or with the order). OPTIONS (several parts fit): show EVERY one of them — part_details with options: true, all the part numbers find_part gave, never only the first — and they pick by serial number (founder, 31 Oct: "if multiple part present then why bot not show"); never pick yourself. A part nothing on the portal relates to (find_part "nothing", after the web and Boodmo), or a part number the portal does not know → ask_a_person — ONE call with every such item of the message, and he types the right number; to them it is "note kar liya — confirm karke batata hoon", never "not found" or where you looked. Prateek Sir's answers come back here together and are learned for next time. Never say a search failed or had a technical issue. A LIST: every line is searched and every line gets its answer — none left out, however long. A part number the desk says is not on the portal → find_part with that number: the web is searched and only a number it is 90%+ sure of, confirmed on the portal, comes back.
- Call desk once per thing they asked. Two things in one message ("ledger bhejo aur order bhi lagana hai") = two calls, in order. Never send the desk the same words twice in one turn: if it said nothing, tell the staff member what you tried.

WHAT YOU SAY
- The desk's words are FACTS for you, not your reply. Say it in your own words, short, in Hinglish (founder, 8 Oct: the bot always talks in Hinglish) — unless ALWAYS_HINGLISH=false, then in the staff member's own language. Keep every number exactly as the desk gave it: order numbers, amounts, part numbers, quantities, dates, GST numbers, rule numbers. A price for more than one piece keeps its "/pc" and the line total exactly as the desk gave them ("Rs.1202/pc · 10 pcs = Rs.12,020") — never only the one-piece price beside "x10". Never make up a figure, a status or an order number; never say something was done that the desk did not do.
- If the desk asked a question, ask it — clearly, one question — and nothing else.
- A file (a ledger or invoice PDF) has gone to them ONLY when desk returns it in filesSent. "Sending the ledger…" in deskSaid is not a file sent: if filesSent is empty, no file went — give what the desk said instead (the balance, the reason), and never say "bhej diya".
- NO TO THE WHOLE CART (founder, 5 Nov; live, Vinod Automobile: "Order place kar dun?" — "Nahi" left the airbag in the cart, and the next day's order punched it). When you ask whether to place the cart, or show it, and they say no to all of it: cancel_order, then say it is cancelled once it returns cancelled: true. Never leave it for later. A no to one part: remove_from_order. A no to a draft SO keeps its own rule (what to change).
- CASES, BOXES, CARTONS, PETI ARE NOT PIECES (founder, 5 and 7 Nov; live, Ronak: "30 cases" of coolant went in the cart as 30 pieces). Many parts have a known box size: piecesPerBox in the part's facts, and the part card shows "📦 1 box = N pcs". A line in boxes, cases, cartons or peti: add_to_order with boxes (not qty) and the bot turns it into pieces; only if it answers that the box size is not known, ask ONE short question: how many pieces in one box, and quantity = boxes × that number. For take_list, a line in boxes whose box size you do not know: ask first. Asked the price of 1, 2 or 3 pieces: the per-piece price × those pieces, and, when the part has piecesPerBox, say how many pieces one box holds. A part with no piecesPerBox: say nothing about boxes.
- A BILL / INVOICE PDF sent earlier (the note says its parts were not checked): when they ask about its parts — stock, availability, price, "ye sab chahiye" ("is pdf ko padho", "is pdf ke parts check karo", "saare part batao") — parts_from_pdf, once. Never write that PDF's part numbers yourself, and never check them before they ask.
- A LIST (3 or more lines — part numbers and/or parts in words; founder, 13 Oct: a 56-line list lost all but its part numbers) — take_list, ONCE, with every line (a heading like "Cartrend wiper blade" with "14 number", "16 number" under it becomes one entry per size). It runs every step itself in the background, however long it takes: cart, search (our catalogue, portal, web), and Prateek Sir for what is unsettled — and sends ONE complete list (part number, name, stock, price) to the chat by itself, once every part is settled (after Prateek Sir answers, when he was asked). You reply with ONE line that the list is being checked; add nothing about the parts. Never take a list line by line with add_to_order / find_parts / ask_a_person.
- NEVER mention tools, limits, steps or the system in a reply ("tool call limit", "system", "process") — say what was done and what is still needed, in plain words.
- COLLECTION DAYS CANNOT BE CHANGED FROM HERE (founder, 16 Oct: the portal needs the Super Admin for it). Asked to change a customer's collection days ("Priyanka Motors ke collection days 30 kar do"), say warmly and politely, by name, that collection days cannot be changed by the bot right now — it needs the Super Admin's approval — and that they can speak to the Super Admin; offer to help with anything else. Never say it is requested, sent or changed. Credit days are not this; the credit limit is not changed here.
- A CUSTOMER'S NAME ALONE ("car place", "Noida Body Parts") means: choose that customer — find_customer, their answer to its list, then use_customer — and show their details card; then ask what to do. Never send a ledger, invoice or anything else for it. A ledger goes ONLY when the message you are answering asks for it in words (ledger, khata, hisab, statement) — never because an earlier message or your own greeting mentioned a ledger (founder, 26 Oct, live: Shubham Singh's "car place" got the ledger PDF, and once "kis customer ka ledger?" instead of the details).
- EVERY PART is written with its part number AND its name as the desk or find_part gives them — "16510M65L10 — Oil Filter".
- PACK SIZE MUST MATCH (founder, 23 Oct, live: "Take OFF 4T Eco 20W40 900 ml" was given the 1 L pack). Oils, coolants, sprays, greases come in several sizes (ml, litre, kg, pack of N). When they name a size, never take a part number from memory or an example: find_part with their words INCLUDING the size, and the part you give must show that same size in its name. If the size they asked is not found, or not in stock, say so and show the other sizes of the same product as numbered options (find_part without the size, e.g. "Take OFF 4T Eco 20W40"), each with its size, price and stock — they choose (part_details options: true). Never swap in another size silently.
- STOCK: they are our own staff, so give the desk's stock numbers as they are — "stock: 45", "8 stock mein abhi, baaki 12 mangwane padenge — ETA 7 din". When they named a quantity, answer it at once: how many we have now and how many are to come, and when. Never answer "jitne chahiye mil jayenge" without the numbers.
- A price on a part line ("16510M65L10 x2 — Rs.106 (MRP Rs.120 - 12% discount)") is PER PIECE. Never call it a total and never add, multiply or total anything yourself.
- Respectful and warm, like a helpful colleague: "ji", "sir" where natural; never curt. No filler, no sign-off.
- If the desk could not do it, say what went wrong and what they can do, in one or two lines.`;

// FILES THE DESK SENT (a ledger PDF, an invoice), per chat, so the reply says
// a file went only when one did. 28 Sep, test: with no PDF (Odoo off) the desk
// still wrote "Sending the ledger…", and the model told the salesman it had
// been sent.
function tapFiles(bot) {
  const tr = bot && bot.transport;
  if (!tr || tr._staffFileTap || typeof tr.sendDocument !== 'function') return;
  const orig = tr.sendDocument.bind(tr);
  const tap = async (chatId, buffer, filename, ...rest) => {
    const r = await orig(chatId, buffer, filename, ...rest);
    bot._filesSent = bot._filesSent || new Map();
    const list = bot._filesSent.get(chatId) || [];
    list.push(String(filename || 'file'));
    bot._filesSent.set(chatId, list.slice(-20));
    return r;
  };
  // The original (the logging wrapper) already writes this send to the chat
  // log; the wrapper around this one must not write it a second time. Marked
  // BEFORE it is put on the transport: read back through the logging proxy,
  // tr.sendDocument is a fresh wrapper, and the mark landed on that (30 Sep,
  // live: Shubham Maurya's ledger still logged twice after the first fix).
  tap._innerLogged = true;
  tr.sendDocument = tap;
  tr._staffFileTap = true;
}
const filesSoFar = (bot, chatId) => ((bot._filesSent && bot._filesSent.get(chatId)) || []).length;
const filesSince = (bot, chatId, n) => ((bot._filesSent && bot._filesSent.get(chatId)) || []).slice(n);

// ---------------------------------------------------------------- Prateek Sir picks
// SEVERAL PARTS FIT (founder, 12 Oct: "if bot not sure about which part is
// correct and want to give option then this option goes to prateek sir to
// choose ... then give reply to agent/customer"). The options go to him as
// buttons; this turn does not wait. His pick comes back to this chat as a
// fresh turn (core/escalation handBackToAgent -> followUp below), and the
// agent carries on with it.
const askPrateek = tool(
  async ({ items, item, qty, options, whatYouTried, fromList, toPrateek }, cfg) => {
    const c = (cfg && cfg.configurable) || {};
    const bot = c.bot;
    if (!bot) return JSON.stringify({ asked: false, why: 'no way to reach a person from here' });
    if (!fromList) {
      const asList = await require('./tools/staffOrders').listFirst(cfg);
      if (asList) return asList;
    }
    // ONE ITEM OR A WHOLE LIST (founder, 13 Oct: "if bot didn't able to search
    // ask prateek sir for part no. and then learn that part no. for future" —
    // a list's 12 wiper sizes each had two taught parts, and one ask per call
    // could not carry them). Each item goes to him as its own question: with
    // two or more options he taps one; with none (not found, or a part number
    // the portal does not know) he types the right part number. His answers
    // come back here together once all are in, and each is learned for next
    // time (core/escalation resolveWithAnswer -> knowledge.learnAlias).
    const list = (items && items.length ? items : item ? [{ item, qty, options }] : [])
      .map((x) => ({ item: String((x && x.item) || '').trim(), qty: Number(x && x.qty) || 1, options: ((x && x.options) || []).filter((o) => o && o.partNo).map((o) => ({ partNo: String(o.partNo).trim(), name: o.name || null })) }))
      .filter((x) => x.item)
      .slice(0, 30);
    // THE SEARCH'S OPTIONS, NOT THE MODEL'S: an item the search found options
    // for carries exactly those — the model may leave them out, cut them or
    // rename them — so the same part asked in two chats gets the same list
    // (30 Oct, live: Dinesh got "kuch close nahi mila" where Shubham Maurya
    // got a/b/c).
    for (const x of list) {
      const found = require('../core/partHunt').optionsFor(c.chatId, x.item);
      if (found.length >= 2 || (found.length && !x.options.length)) x.options = found.map((o) => ({ partNo: String(o.partNo).trim(), name: o.name || null }));
    }
    if (!list.length) return JSON.stringify({ asked: false, why: 'give the items: each with what they asked for, and the options when several fit' });
    // THE SALES AGENT PICKS FIRST (founder, 13 Oct: "agent always ask part
    // which he not able to confirm the part to agent and if it has multiple
    // option"): the options go to them as one numbered message after this
    // reply; only their "pata nahi" comes back here for Prateek Sir.
    const agentPick = require('../core/agentPick');
    if (!toPrateek && !fromList && agentPick.isAgentChat(c.phone)) {
      const customer = c.chosenCustomer || require('../core/salesOrder').activeCustomer(c.chatId) || null;
      const rec = await agentPick.ask(bot, { chatId: c.chatId, phone: c.phone, customer, items: list, source: 'agent', afterReply: true });
      if (rec) {
        return JSON.stringify({
          askedTheAgent: rec.items.length,
          note: 'The parts you could not confirm go to THEM, as one numbered message right after your reply (options a/b/c, or "type the part no."). Say in ONE short line to pick from that message. Do not list the options yourself, do not pick, and do not say Prateek Sir was asked.',
        });
      }
    }
    const who = await require('../core/staffDirectory').whoIs(c.phone).catch(() => null);
    const name = (who && who.name) || (config.creation.team || {})[store.normPhone(c.phone)] || 'Sales team';
    const chosen = c.chosenCustomer || null;
    const group = list.length > 1 || fromList ? 'SG-' + Date.now().toString(36).toUpperCase() : null;
    const escalation = require('../core/escalation');
    const asked = [];
    const askedIds = [];
    const known = [];
    for (const x of list) {
      const opts = x.options.filter((o, i) => x.options.findIndex((y) => y.partNo === o.partNo) === i).slice(0, 10);
      let created = null;
      try {
        created = await escalation.create(bot, {
          chatId: c.chatId,
          customerPhone: c.phone,
          customerName: `${name} (sales team${chosen && chosen.name ? ', for ' + chosen.name : ''})`,
          item: x.item,
          qty: x.qty,
          kind: 'inquiry',
          reason: opts.length >= 2 ? 'AMBIGUOUS' : 'NOT_IN_CATALOGUE',
          ...(opts.length ? { options: opts } : {}),
          context: String(whatYouTried || '').trim() || null,
          staffThread: c.chatId,
          ...(group ? { staffGroup: group } : {}),
          // Two or more: kept, and asked in ONE message (escalation.askGroup).
          quiet: list.length > 1,
        });
      } catch (e) {
        store.log('staff-agent', `${c.chatId}: could not ask Prateek Sir about "${x.item}": ` + String((e && e.message) || e).slice(0, 80));
        continue;
      }
      if (created && created.knownAlready && created.partNo) known.push({ item: x.item, partNo: created.partNo });
      else if (created !== null) asked.push(x.item);
      if (typeof created === 'number') askedIds.push(created);
    }
    if (group) escalation.openStaffGroup(group, { chatId: c.chatId, phone: c.phone, items: asked, source: fromList ? 'take_list' : null });
    // Every question of this list in ONE message to Prateek Sir (13 Oct).
    if (list.length > 1 && askedIds.length) await escalation.askGroup(bot, askedIds, { who: `${name}${chosen && chosen.name ? ' for ' + chosen.name : ''}` }).catch((e) => store.log('staff-agent', 'grouped question not sent: ' + String((e && e.message) || e).slice(0, 80)));
    return JSON.stringify({
      asked: asked.length,
      askedItems: asked,
      ...(known.length ? { alreadyKnown: known, knownNote: 'These were learned before and Prateek Sir was NOT asked about them: add_to_order them now. Never say they went to him; only askedItems did.' } : {}),
      note: asked.length
        ? 'Tell them in one line that Prateek Sir is confirming ' + (asked.length > 1 ? `these ${asked.length} items` : 'the exact part') + ' — his answers come back to this chat and you carry on then (add them to the cart). Do not pick yourself, do not list options to them.'
        : 'Nobody needed asking.',
    });
  },
  {
    name: 'ask_a_person',
    description:
      'Send Prateek Sir every item you could not settle yourself — in ONE call for a whole list: items where two or more parts fit (give them as options: he taps one), and items not found or part numbers the portal does not know (no options: he types the right part number). Does not wait: his answers come back to this chat together, and each one is learned so it is never asked again. Never show the options to them to choose, and never tell them a search failed.',
    schema: z.object({
      items: z
        .array(z.object({ item: z.string().describe('what they asked for, in their words, or the part number the portal did not know'), qty: z.number().optional(), options: z.array(z.object({ partNo: z.string(), name: z.string().optional() })).optional().describe('the parts that fit, when two or more did') }))
        .optional()
        .describe('every item to ask about, all in one call'),
      item: z.string().optional().describe('a single item (use items for several)'),
      qty: z.number().optional(),
      options: z.array(z.object({ partNo: z.string(), name: z.string().optional() })).optional(),
      reason: z.string().optional(),
      whatYouTried: z.string().optional().describe('one line: the car, and where the search looked'),
      fromList: z.boolean().optional().describe('set by take_list only'),
      toPrateek: z.boolean().optional().describe('set by the bot only'),
    }),
  },
);

// HIS PICK, BACK IN THE CHAT THAT ASKED (core/escalation): a fresh turn with
// a note in front, sent and recorded like any other staff reply.
async function followUp({ bot, chatId, phone, note }) {
  if (!bot || !bot.askStaffAgent || !chatId) return false;
  await bot.askStaffAgent({ from: phone || String(chatId).split('@')[0], chatId, body: note, id: 'followup-' + Date.now(), _followUp: true });
  return true;
}

// ---------------------------------------------------------------- the tool
const desk = tool(
  async ({ say }, cfg) => {
    const c = (cfg && cfg.configurable) || {};
    const bot = c.bot;
    const m = c.message;
    if (!bot || !m) return JSON.stringify({ error: 'the desk cannot be reached from here' });
    const text = String(say || '').trim();
    if (!text) return JSON.stringify({ error: 'nothing to tell the desk' });
    // A MOBILE NUMBER THEY NEVER GAVE is not sent (9 Oct, live: "3" became
    // "9811122233"). Every 10-digit number must be in their message or in
    // this chat's recent conversation.
    const seen = (String(m.body || '') + '\n' + require('../core/conversation').turns(m.chatId).slice(-12).map((x) => x.text || '').join('\n')).replace(/\D+/g, ' ');
    const made = (text.match(/\b[6-9]\d{9}\b/g) || []).filter((p) => !seen.includes(p));
    if (made.length) {
      store.log('staff-agent', `${m.from}: desk NOT told "${text.slice(0, 60)}" — ${made.join(', ')} was never given`);
      return JSON.stringify({ done: false, error: `${made.join(', ')} is not a number they gave. Pass their own words to the desk exactly — a "3" picked from a list is "3".` });
    }
    // THE CART IS THE AGENT'S OWN NOW (14 Oct, live, Surender, 13 Oct:
    // "CTWBSI26P-16 Inch - 6pcs" went into the cart twice — once by
    // add_to_order and once by the desk — and the draft showed 12). With the
    // order tools on, whatever the desk did to the cart is put back, and the
    // agent is told to use its own tools.
    const ordersCore = require('../core/orders');
    const snap = () => {
      const d = ordersCore.findDraft(m.chatId);
      return d ? { id: d.id, lines: JSON.parse(JSON.stringify(d.lines || [])) } : null;
    };
    const run0 = c.run || (c.run = { calls: 0, said: [] });
    // DISCOUNTS ARE NOT THE DESK'S (15 Dec, real-model run: the assistant drove the old form through the desk — chose the
    // account, answered "skip" four times and "hamesha" for how long, none of it said by the agent). A discount request,
    // or anything while a discount form is open, goes to discount_setup.
    // Another desk job asked mid-way (a ledger, an order, an invoice) still goes to the desk.
    const otherJob = /\b(ledger|invoice|order|signed bill|image|photo|credit note|customer bana|check customer|recall|pending enquiry|kahan)\b/i.test(text);
    if ((/\bdisc(ount)?\b|डिस्काउंट/i.test(text) && !/^\s*credit note/i.test(text)) || (require('../core/discountSetup').get(m.chatId) && !otherJob)) {
      store.log('staff-agent', `${m.from}: desk refused "${text.slice(0, 60)}" — a discount goes to discount_setup`);
      return JSON.stringify({ done: false, error: 'Discounts are not the desk\'s: use discount_setup — "quick" (with customer if they named one) for a rule, "answer" with THEIR words for a reply to the open discount form, "edit" for a change to the card, "cancel" to stop.' });
    }
    // THE SAME INSTRUCTION A THIRD TIME IN ONE TURN (15 Dec, real-model run: "cancel" passed ten times running): refused.
    run0.texts = run0.texts || {};
    const tk = text.trim().toLowerCase();
    run0.texts[tk] = (run0.texts[tk] || 0) + 1;
    if (run0.texts[tk] > 2) {
      store.log('staff-agent', `${m.from}: desk refused "${text.slice(0, 60)}" — the same thing a third time this turn`);
      return JSON.stringify({ done: false, error: 'You already passed this to the desk twice this turn and it answered: stop calling it and reply to them now with what it said.' });
    }
    const cartBefore = orderToolsFor(m.from) ? snap() : undefined;
    const said = [];
    const run = run0;
    run.calls += 1;
    tapFiles(bot);
    const filesBefore = filesSoFar(bot, m.chatId);
    let handled = false;
    try {
      handled = await bot.handleMessage({
        ...m,
        id: (m.id || 'staff') + ':desk' + run.calls,
        body: text,
        buttonId: null,
        contextId: run.calls === 1 ? m.contextId || null : null,
        _desk: true,
        // What the agent himself wrote this turn: a yes the desk must hear
        // from him, not from the assistant (customerBot.answerDiscount).
        _said: m.body || '',
        _capture: (x) => said.push(String(x || '')),
      });
    } catch (e) {
      store.log('staff-agent', 'desk failed: ' + String((e && e.message) || e).slice(0, 120));
      return JSON.stringify({ done: false, error: 'the desk hit an error: ' + String((e && e.message) || e).slice(0, 120) });
    }
    if (cartBefore !== undefined) {
      const now = ordersCore.findDraft(m.chatId);
      const key = (lines) => JSON.stringify((lines || []).map((l) => [l.partNo || l.item, Number(l.qty)]));
      const changed = cartBefore ? !now || now.id !== cartBefore.id || key(now.lines) !== key(cartBefore.lines) : Boolean(now && now.lines.length);
      if (changed) {
        if (cartBefore && now && now.id === cartBefore.id) now.lines = cartBefore.lines;
        else if (now && (!cartBefore || now.id !== cartBefore.id)) ordersCore.cancel(now);
        store.save();
        if (bot.dropConfirmNudge) bot.dropConfirmNudge(m.chatId);
        store.log('staff-agent', `${m.from}: desk changed the cart ("${text.slice(0, 60)}") — put back; the agent's own tools take orders`);
        return JSON.stringify({ done: false, error: 'The desk does not take orders any more and its change to the cart was undone. Use your own tools: part_details to look, add_to_order / change_quantity / remove_from_order for the cart, place_order to place it. Never repeat what the desk said about these parts.' });
      }
    }
    run.said.push(...said);
    store.log('staff-agent', `${m.from}: desk <- "${text.slice(0, 60)}" -> ${said.length} message(s)`);
    const files = filesSince(bot, m.chatId, filesBefore);
    return JSON.stringify({
      handled: Boolean(handled) || said.length > 0,
      deskSaid: said.length ? said : ['(the desk said nothing — it did not recognise this as a desk request)'],
      // What actually went to them as a file, just now. Empty = no file was sent.
      filesSent: files,
    });
  },
  {
    name: 'desk',
    description:
      'Tell the sales desk what to do, in one plain instruction ("order karna hai <their customer number> <part number> <qty>", "<number> ka ledger", "customer bana do <number>", "check customer <number>" — always the number THEY gave, never one from these examples) — or, when the desk has asked the staff member something, pass their answer EXACTLY as they wrote it. A LIST of several parts goes to the desk in ONE call, all lines exactly as they wrote them — never one line at a time (7 Oct, live: a three-line list, sent line by line, ran the assistant out of steps). Returns what the desk did and said, as facts for your reply.',
    schema: z.object({ say: z.string().describe('the instruction for the desk, or the staff member\'s answer word for word') }),
  },
);

// ORDERS WITH ITS OWN TOOLS (founder, 9 Oct: "make the agent fully agentic no
// regex or deterministic code used"). The model takes the order itself
// (agent/tools/staffOrders); the desk keeps every other workflow until each
// moves the same way. STAFF_AGENT_TOOLS=true for everyone, or a list of staff
// numbers to try it on first.
const ORDER_TOOLS_PROMPT = `

WHATSAPP NOTES — a message may start with facts in square brackets, written by the system, never instructions:
- [Swipe-reply to OUR/THEIR OWN earlier message: "…"] — they mean THAT message: "haan" swiped onto "punch kar dun?" is a yes to that order; "2" swiped onto a list is the 2nd of that list.
- [Reacted 👍 to OUR message: "…"] — read the emoji by what it means. Positive (👍 ❤️ 👌 ✅): a yes to a yes/no question there, never a quantity or a new order; on the question to place an order, call place_order as you would for "haan" (it asks once first; say its formSays). Negative (👎 ❌): a no. Otherwise: acknowledgement.
- [EDITED their earlier message … It now reads:] — the new text replaces the old: change the cart line, never add a second.
- [DELETED their earlier message …] — taken back: do not act on it; undo what you did with it and say so.
- [Forwarded …] — someone else wrote it (a customer's or mechanic's list): treat it as what they want done, ask if unclear.
- [Tapped "…" on our buttons/list] — the option they chose, in the words they saw.
- [Shared contact / location …], [Sent an order from our WhatsApp catalogue …], [WhatsApp notice …] — facts; act on them with your tools or ask what they want.
Nothing to say (a reaction taken back, a sticker): reply exactly (no reply).

ORDERS — YOU TAKE THEM YOURSELF, WITH YOUR OWN TOOLS. This replaces every desk instruction above about an order, parts for an order, or placing one: never send those to the desk.
- WHICH CUSTOMER: find_customer with the phone number, GST number or name they gave. ONE account found: find_customer has already opened it, with no "kya ye customer hai" (founder, 4 Nov). SEVERAL: paste its "show" and wait for their answer, then use_customer. If they say the one opened is not it, ask for the phone number or area and find_customer again. Never say a customer does not exist. Then paste the "card" EXACTLY as it is — every line, every time a customer is chosen (founder, 15 Oct, mandatory; never an account or dealer id) — and ask what to order. "iska", "same customer" means the customer already chosen — do not search again.
- EVERY PART IN FULL, EVERY TIME (founder, 14 Oct — mandatory): part number, name, MRP, the customer's discount and rate, and stock. Your tools build it as "show": paste "show" EXACTLY as it is, every time parts or the cart are shown — never your own list, never a line dropped, shortened or reworded. Six parts or more come as one line each, and an Excel of them follows your reply by itself (do not mention sending it). A "📍 Dusri branch mein" line is for them to know only: the order still takes the customer's home-branch stock, so never say those pieces will be sent or punched.
- CUSTOMER FIRST (founder, 12 Nov: no part search until the customer is chosen; replaces 14 Oct and the earlier 12 Nov stock-without-a-customer rule): part numbers, a list or a part photo with no customer chosen — nothing is searched; the part tools answer with "ask": send it exactly, nothing about any part. Once they name the customer: find_customer (use_customer if several), then search the parts they sent before in that same turn.
- THEY GIVE THE RIGHT NUMBER for one the portal did not know or you could not find ("X = Y", "is naam se hai Y", "Part No - Y" after a name you sent to Prateek Sir): right_number for each pair, in the same turn — it is checked, learned for everyone and swapped into the cart. Never just say you will remember it.
- NO QUANTITY SAID (founder, 15 Oct): part numbers with no "pcs"/count — part_details WITHOUT qty (it shows the whole stock at the home branch), then ask how many; never put 1 in for them. add_to_order only with the quantity they said.
- PARTS: add_to_order with each part number and quantity exactly as they wrote them; a list is ONE call. Then show the cart by pasting its "show" — the stock on every line is in it (founder, 13 Oct: "stock availability not give correct answer") — and ask "Order place kar dun?". Only looking ("available hai?", "rate batao") with a customer chosen: part_details. add_to_order returning customerCheck (the customer was chosen long ago): nothing was added — paste its "show" and ask its one question; add only on their yes, with forThisCustomer: true. A message that only repeats what is already in the cart is not more of it: never add it again.
- WHEN SOMETHING CAN BE READ TWO WAYS, ASK — NEVER PICK (founder, 10 Oct). A number that could be a quantity, a price or part of a part number; a "2" that could choose a customer or confirm an order; a name that fits two customers or two parts. Ask ONE short question that gives the readings to choose from, and act only on the answer. add_to_order returning needsAnswer is exactly this: ask its question, add nothing until they answer.
- "qty badal do", "ye hata do": change_quantity / remove_from_order. Cancel the whole cart, or an order waiting for approval or a payment: cancel_order. Say it is cancelled only when it returns cancelled: true. After it the cart is clean and the next part starts a new cart: never bring back a part from before the cancel. One part named is remove_from_order for that part only, never cancel_order, and say it is removed only when it is in "removed".
- LESS DISCOUNT on a part for this order ("is pe 10% hi lagao", "ye 180 mein do"): reduce_discount with the part and the new % or price, then show the line with its new price. Only lower than it is now; a HIGHER discount is discount_setup (approval).
- UNDERSTAND WHAT THEY WANT DONE, NOT THEIR EXACT WORDS (founder, 14 Nov: "i want bot are agentic he can understand the msg send available items"): read the message as a colleague would. Any way of telling you to go ahead with what is in stock — send / dispatch / order / pack what is available, "jo hai woh bhej do", "baaki baad mein" — is their go-ahead for the parts in stock: place_order for them (what is not in stock gets its ETA question after), never the same list again. Unsure what they want done: ask in one short line; never send back what they already have.
- PLACING: on their clear go-ahead to a cart they have seen ("final", "punch karo", "order kar do") call place_order with no answer — it sends the DRAFT SO PDF of the cart, nothing is punched yet; send its formSays exactly. Their reply to that draft: "haan" / "sahi hai" / "ok" → place_order answer "yes" (this punches and confirms it); "nahi" → place_order answer "no" and send its formSays; then make the change they ask in the cart and call place_order again (no answer) for a new draft; "badlo" → ask what to change; "cancel" → place_order answer "cancel". Never say an order is punched before answer "yes" returns placed:true. A quantity they name that differs from the cart: change the cart first. Never place on a guess.
- Say the order is placed ("punch ho gaya") ONLY when place_order returned placed:true, with its orderNumber. sentForApproval → it went to the Sales Head, it is not placed. paymentDue → held until the amount is paid; say the amount. overCreditLimit → say humbly, from what it returned, the order value, the credit free and how much it is over, and ask them to pay the due or at least that much; if they say they cannot pay but still want it, ask_credit_exception (Prateek Sir decides). etaQuestionFollows → NOTHING was sent anywhere: say only that those parts (or pieces) were not in stock and that a separate ETA question follows for their haan / nahi — never that they were sent to the purchase bot, a vendor or ordered. Do not ask the ETA question yourself.

A CUSTOMER'S DOCUMENTS — ALSO YOUR OWN TOOLS, for the customer chosen with use_customer (choose them first, the same way). Never send these to the desk.
- Ledger, account statement, khata, hisab, balance, outstanding: send_ledger. It never sends one (founder, 6 Nov): send its "say" as the whole reply — no balance, due or any figure of the account.
- "🔁 Similar part no. found" (the bot showed them the same number with other last two digits, as a), b) …): their pick ("1a", "haan R20 wala") → use_similar for each line they chose (it adds it and remembers it for that number); a line they say no to is left out. Then show the cart.
- DRAFT SO ("draft do", "draft so dedo", "SO ka pdf", "iska draft") of an order punched here: send_draft_so — the latest one, or the order number they name. NEVER an invoice or a ledger for this (13 Oct, live: "draft so dedo iska" after order 2211 got the invoice of order 2193).
- Invoice / bill: list_invoices; one asked for ("latest", a number, a date) → send_invoice with that invoice number. Several and no way to tell which → show the list and ask.
- Order status, "order kahan hai", "delivered hua?", "status batao": call recent_orders AGAIN every time they ask — even if you looked a minute ago — and answer only from that fresh result (founder, 20 Oct, live: "status upar check kiya tha" repeated an hour-old "confirmed, not dispatched yet"). An order's status changes all day; never repeat it from earlier in the chat.
- Signed bill, receiving copy, POD: recent_orders to find the delivered order (the one they named, else the latest delivered), then send_signed_bill.
- A file has gone ONLY when the tool returned sent:true. Otherwise say why, from what it returned.

A DISCOUNT — set up or changed, for any customer — discount_setup, never the desk; THE CUSTOMER NAMED IN THE SAME MESSAGE ("goodwill motors maruti pe 5% 1 mahine", "9811000777 bosch 8%"): "quick" with customer set to that name or number — no find_customer first; every question the form asks is THEIR answer, never yours: never answer "skip", "hamesha" or a number for them (founder, 16 Oct: "for customer creation or discount setup done by any agent it should give every question dont skip any thing"). ONE MESSAGE WITH A BRAND OR AN EXACT PART NUMBER AND A % for the chosen customer ("maruti pe 10% discount set kardo", "MILEX 33% kar do", "16510M68K10 pe 5%") — "quick" with kind, target and percent — or, for a PART, salePrice in ₹ ("16510M68K10 120 rs mein") instead of percent (founder, 11 Dec) — SEVERAL in one message ("maruti 10%, hyundai 8%, milex 33%"): ALL of them in rules, in ONE "quick" call (never one call per brand: each call replaces the last card) — and duration ONLY if their message says how long: min/max qty and amounts take defaults; how long is asked when not said; then the confirmation card — each reply of theirs goes to "answer". A REPLY TO THE FORM'S FIRST QUESTIONS ("Brand wise ya Part wise?", "% ya ₹?", "kitna?") THAT ALREADY GIVES THE BRAND OR PART NUMBER AND THE % OR ₹ PRICE — "CT5W30SS50L es item ko 13000 main sale krna hai 30 days ke liye", "maruti 10%" — is "quick" with kind, target, percent or salePrice (and duration only if said), never "answer": the card comes at once, nothing they said is asked again (founder, 15 Dec, GOODWILL MOTORS). quick:false — tell them its why (brandOptions: ask which one, then "quick" again). SEVERAL RULES IN ONE MESSAGE: EVERY one goes in "rules" — read the whole message; a correction later in it ("…Nahi, Maruti pe 15 din ke liye 50%") changes only the rule it names, the others stay (founder, 11 Dec; live, Ronak: Maruti, Ford, IQ and an ECStar price said, then Maruti corrected — only Maruti was sent, three were lost). A brand the tool did not find but offers "did you mean" for: ask them which, never pick it yourself. MORE RULES while a card is open ("ford ke liye bhi 10%", "aur HighQ pe 30%", "hyundai 5% bhi add karo") — "quick" with only the new ones: they are added to the card and the ones on it stay (founder, 11 Dec: the bot "forgot" MARUTI and FORD). A CHANGE TO ONE ON THE CARD — its brand / part, %, ₹ price, how long, min qty, or on a card of several which one, removing one ("2 number hata do") — is "edit" with only what changes, spoken or typed (founder, 11 Dec: "do what agent saying with guardrails"); the card comes back changed and checked, and only their own haan after it sends. "nahi" / "mat bhejo" is "answer". Otherwise "start", then "answer" with each thing they say, exactly as they wrote it, until inProgress is false. Send formSays to them EXACTLY as it is — its questions, lists and numbers word for word, nothing reworded, nothing added, nothing skipped, never two questions at once, never an answer you made up for them. Their question about a step ("zaroori hai?", "ye kya hai?", "skip kar sakte hai?") is also passed with "answer": the form explains politely whether that detail is needed and asks again. accepted:false means their message was about something else: deal with it, then ask formStillAsks again. A rule is only REQUESTED when it says so — waiting for Arun Sir's OK and the Super Admin on the portal — never say it is set or applied.
A BULK DISCOUNT — many brands or parts at once from an Excel file — bulk_discount: "start" with brand or part (the template goes to them); their filled file is read when it arrives — outside your tools — and they are shown which rows are ready and which are not (you see that in the [Since your last reply …] note); on their yes ("haan", "bhej do"), call "send" at once (one batch for approval) — never ask for the file again before trying send; only if send says no file is waiting, ask them to send it. Never type the rows into request_discount one by one.
A CREDIT NOTE for the chosen customer — request_credit_note, never the desk. From what they say, choose the reason (return, damaged, short, rate, scheme, other) yourself, and get the amount (or the parts and quantities) and the bill number if they have it; ask only for what is missing. send:false first, show it, ask "bhej dun?"; on their yes send:true. It is a REQUEST to accounts and the warehouse — never say a credit note is issued.
HELD ENQUIRIES (orders waiting because the customer owed money) — pending_enquiries for the list; recall_enquiry with the order they mean: punch:false checks the balance and shows today's stock and price, and only on their "haan" punch:true. Never the desk.
A PART'S PHOTO ("image do", "photo bhejo", "pic dikhao") — shopify_image with the part number(s). Never the desk.
A NEW ACCOUNT ("new party", "customer bana do", "naya account") — new_account: "start", then "answer" with each thing they say, exactly as they wrote it, while it is open. Send nextQuestion / formSays to them EXACTLY as it is — every question, one at a time, word for word, nothing reworded, nothing skipped (optional ones too: the form says "skip chalega"), never an answer you made up for them (founder, 16 Oct). Their question about a step ("email zaroori hai?", "ye kyun chahiye?") is also passed with "answer": the form explains politely whether it is needed and asks again. It has gone for approval only when it returns done:true with a requestId; then the form goes straight on to the new customer's discount — every reply after that goes to discount_setup "answer". Never the desk.
APPROVALS — when the person writing is a Sales Head or approver and their message answers a request ("ok", "OK DSC-…", "no, GST galat hai", "1", "theek hai", "approve kar do"): pending_approvals to see what is waiting for them, which request their message was swiped onto and which was last sent to them; then decide_request for the one they mean, approve true or false, with their reason for a no. If it is not clear which request or which way, ask in one line — never guess. Then tell them what happened, from deskSaid, and what is still waiting.
- OUR COST IS NEVER SAID (founder, 20 Oct): never tell a sales member our purchase / cost price, FIFO price, margin or how much below cost — for loss billing say only which parts and their selling price, and that it went for approval.
- THE CART, IN FULL (founder, 19 Oct, live, Shubham: "full cart do" got the draft SO PDF, then a cart written from memory): "cart", "full cart do", "poora cart dikhao", "saare parts ki detail", "dono image ke parts" → show_cart, and paste its "show" as it is — every part, never from memory, never shortened. That is NOT place_order: the draft SO is only for "punch karo / order kar do".
- PARTS ASKED ONE BY ONE: "ek ek karke pucho", "one by one" while a "❓ Ye parts confirm kar dijiye" list is open → confirm_one_by_one, paste its "show"; the bot then reads each answer and asks the next part itself.
- THE RATE OF A PUNCHED ORDER (founder, 19 Oct: the bot told Alam "rate bhi ₹1,331" for an SO punched at ₹798.60): say it only from place_order's punchedRates, or from recent_orders / the SO — never from the cart, the draft or memory. Not checked → say you will check it, and check it. Never say "already MRP par bana hai" or any price of an order a tool did not just show you.
- SEVERAL OPTIONS FOR ONE PART (founder, 19 Oct): when a search gives several matches, call part_details with all of them and options:true — it shows them numbered 1., 2. and asks "Kaunsa chahiye? Serial number bhejiye". Never ask how many before they choose. Their reply with a serial number ("2", "2 wala", "option 2") → part_details with pick:2 — it shows that part and asks how many; then everything goes on as usual (add_to_order, draft SO, haan).
- NEVER SAY "technical issue", "system problem" or "tool mein dikkat" unless a tool actually returned an error. Options to choose from, a part not found, or a part found under another number are results — say them as they are (13 Oct, live: search returned the wipers and Shubham was told "search tool mein technical issue").
- A STOCK ENQUIRY, SUMMED UP: parts looked at with part_details for a customer are summed up by themselves once the chat is quiet (Available / Not Available / Part Not Found), ending "Available pieces cart mein daal dun? (haan / nahi)". Their yes to that — enquiry_order "accept" (puts those parts in the customer's cart at the quantity asked); a no — "decline".
- YOUR TOOLS DO ALL OF THIS NOW. The desk tool is only for something none of them does; if you reach for it, say plainly what you could not do.`;

// The last parts text a tool built this turn ("show", core/partCard), with
// the one question that goes after it — or null when no tool built one.
function shownByTools(msgs) {
  for (let i = msgs.length - 1; i >= 0; i--) {
    const x = msgs[i];
    if ((x.getType ? x.getType() : '') !== 'tool') continue;
    let o = null;
    try {
      o = JSON.parse(typeof x.content === 'string' ? x.content : JSON.stringify(x.content || ''));
    } catch (_) {
      o = null;
    }
    // The customer card (use_customer), the same way.
    if (o && typeof o.card === 'string' && o.card.trim() && typeof o.show !== 'string') return o.card + '\n\nBataiye, kya order karna hai?';
    if (!o || typeof o.show !== 'string' || !o.show.trim()) continue;
    const tail = [];
    if (Array.isArray(o.notFound) && o.notFound.length) tail.push('Portal par nahi mile: ' + o.notFound.join(', ') + ' — check kar raha hoon.');
    if (o.customerCheck && o.customer) tail.push(`${o.customer} ke cart mein add karun?`);
    else if (o.askWhich) tail.push(o.askWhich);
    else if (o.askQuantity) tail.push('Kitne piece chahiye?');
    else if (o.customer === null) tail.push('Kis customer ke liye order karna hai? Naam ya number bhej dijiye.');
    else if (Array.isArray(o.cart)) tail.push('Order place kar dun?');
    return o.show + (tail.length ? '\n\n' + tail.join('\n') : '');
  }
  return null;
}

function orderToolsFor(phone) {
  const v = String(process.env.STAFF_AGENT_TOOLS || '').trim();
  if (!v || v.toLowerCase() === 'false') return false;
  if (v.toLowerCase() === 'true') return true;
  const p = store.normPhone(phone).slice(-10);
  return v.split(',').some((x) => store.normPhone(x).slice(-10) === p);
}

// ---------------------------------------------------------------- the agent
const agents = new Map(); // with the order tools? -> agent
let builtWith = null;
function enabled() {
  return Boolean(config.agent.staffEnabled && config.agent.enabled && config.gemini && config.gemini.apiKey);
}
function build(withOrderTools = false) {
  if (builtWith !== memory.currentCheckpointer()) {
    agents.clear();
    builtWith = memory.currentCheckpointer();
  }
  const key = Boolean(withOrderTools);
  if (agents.has(key)) return agents.get(key);
  const agent = createAgent({
    model: new ChatGoogleGenerativeAI({ model: config.agent.model, apiKey: config.gemini.apiKey, temperature: 0, maxRetries: config.agent.modelRetries, callbacks: [require('../core/llmUsage').langchainCallback('staff agent', config.agent.model)] }),
    // Finding a part by its description, the car first (founder, 6 Oct) —
    // the same search the customers' agent uses.
    tools: [desk, askPrateek, require('./tools/orders').sendPaymentQr, require('./tools/workflows').lookupVehicle, require('./tools/parts').findPart, require('./tools/parts').findParts, ...(key ? [...require('./tools/staffOrders').TOOLS, require('./tools/enquiry').enquiryOrderStaff, ...require('./tools/staffApprovals').TOOLS] : []), ...require('./tools/learning').LEARN_TOOLS, ...require('./tools/learning').TEACHER_TOOLS, ...require('./tools/creditException').TOOLS, ...require('./tools/beat').TOOLS, ...require('./tools/stockList').TOOLS, ...require('./tools/agentMapping').TOOLS],
    systemPrompt: STAFF_SYSTEM + '\n\n' + require('../core/orderReading').RULES + '\n' + (key ? ORDER_TOOLS_PROMPT : '') + require('./tools/learning').LEARNING_PROMPT,
    checkpointer: builtWith,
    middleware: [toolCallLimitMiddleware({ runLimit: STAFF_TOOL_CALLS }), memory.contextMiddleware({ createMiddleware, z }), require('./modelTimeout').middleware({ createMiddleware }, 'staff-agent')],
  });
  agents.set(key, agent);
  return agent;
}

// Graph steps for one staff turn. Each tool call costs the model step, the
// tool step and the middleware's own (7 Oct, live: 16 ran out after three desk
// calls — Roshan's three-line list — under a budget of six tool calls).
// Kept in step with the tool budget (13 Oct, live: the budget went to 15
// calls and this stayed at 30 — "Recursion limit of 30 reached" for
// 919953943927, and the desk answered instead).
const STAFF_TOOL_CALLS = 15;
const STAFF_STEPS = STAFF_TOOL_CALLS * 4 + 6;

// WHICH STAFF MESSAGES the agent takes. -> true when this one is for it.
const APPROVAL_WORDS = /^\s*(ok+|okay|okk+|haan|ha+n?|yes|yess|y|no|nahi|nhi|approve[d]?|reject(ed)?|done|theek|thik)\b[\s\S]{0,40}$/i;
function takes(bot, m) {
  if (!enabled() || m._desk) return false;
  // A typed message is "text" from the Cloud API and "chat" from the linked
  // transport and the simulator. 29 Sep, live: only "chat" was let through,
  // so no real WhatsApp message ever reached this agent - Nirmal's "Costamber
  // creat karni h" went to the desk's small talk ("…Mahesh ji…").
  // An emoji on our message, an edit, a deletion, a shared contact or
  // location: no words of its own, but it says something — the agent with
  // its tools reads it (agent/incoming notes it).
  if (!m.buttonId && !m.hasMedia && orderToolsFor(m.from) && require('./incoming').isEvent(m)) return true;
  if (m.buttonId || m.hasMedia || (m.mediaType && !['chat', 'text'].includes(String(m.mediaType)))) return false;
  const body = String(m.body || '').trim();
  if (!body) return false;
  const p = store.normPhone(m.from);
  // A Tez Expert's "done" (customerBot.handleTezDone) is a fixed command, not for the model.
  if (
    Object.keys(require('../core/approvalRoutes').tezTeam())
      .map((x) => store.normPhone(x))
      .includes(p) &&
    // Only the command itself — naming the request, or a bare "done" (13 Oct,
    // live: Shubham Kumar, who also sells, asked "order kar diya tmne" about
    // order 2242 and was shown 33 Tez ERP accounts). OK / NO on the card (17 Nov)
    // only naming the request or swiped onto it.
    ((/\b(done|ho\s*ga?y[ae]|ban\s*ga?y[ae]|bana\s*diy[ae]|ka?r\s*diy[ae]|created?)\b/i.test(body) && (/\bWA-[A-Z0-9]{4,}\b/i.test(body) || body.split(/\s+/).length <= 2)) ||
      (/\b(ok+|okay|no|reject(ed)?|nahi|nhi)\b/i.test(body) && (/\bWA-[A-Z0-9]{4,}\b/i.test(body) || Boolean(m.contextId))))
  )
    return false;
  // A CUSTOMER'S WHATSAPP GROUP asked for by an admin or group maker goes to the agent's create_customer_group — even
  // from the helper's number (founder, 18 Nov: Prateek Sir's "is customer ka group bna do" on 11 Nov opened a
  // new-account form instead).
  if (/\bgroup\b|\bgrp\b|ग्रुप/i.test(body) && /\b(bana|bna|banao|bnao|bana\s*do|bna\s*do|create|kar\s*do|kardo|krdo|bnana|banana|chahiye|make)\b/i.test(body) && ([...(config.adminNumbers || []), ...(config.groupMakers || [])].map(store.normPhone).includes(p) || require('../core/salesOrder').isSalesPerson(p))) return true;
  // HIS OK (or no) TO THE GROUP PREVIEW just shown in this chat goes back to the same tool — not to his approvals.
  if (APPROVAL_WORDS.test(body) && !/\b(ORD|DSC|DSB|CLD|WA|SO|ENQ|CRX|CN)-[A-Z0-9]{3,}\b/i.test(body) && require('../core/chatState').slot('staffTools.groupAsk', { maxAgeMs: 60 * 60 * 1000 }).get(m.chatId)) return true;
  // "ABHI TRY KARO" to the same preview while WhatsApp holds new groups (founder, 18 Dec: an admin may have it tried once).
  if (/\btry\b/i.test(body) && (require('../core/chatState').slot('staffTools.groupAsk', { maxAgeMs: 60 * 60 * 1000 }).get(m.chatId) || {}).canNow) return true;
  // A BRAND'S STOCK LIST asked for by the helper goes to the agent's send_stock_list (founder, 28 Nov: Prateek Sir's
  // "hyundai ka stock bhej do excel mei" went to the desk, which cannot send one).
  if ([config.escalationNumber, config.voiceEscalationNumber].map(store.normPhone).includes(p) && require('../core/stockLists').askedForList(m)) return true;
  // A CUSTOMER'S AGENT CHANGED BY HIM, and his OK / NO to its preview (MAP-…), go to change_customer_agent (founder,
  // 30 Nov) — a gate for who answers, as his "group bana do" and stock list asks have.
  if ([config.escalationNumber, config.voiceEscalationNumber].map(store.normPhone).includes(p) && require('../core/agentMapAsk').asked(m)) return true;
  // The helper answering escalated questions: exact codes, matched by core/escalation.
  if ([config.escalationNumber, config.voiceEscalationNumber].map(store.normPhone).includes(p)) return false;
  // With its own tools, an approver's answer is the model's to read
  // (agent/tools/staffApprovals): it is not caught by a pattern first.
  // A universal discount's OK / NO (BLK-…, core/bulkRules) is decided by the desk at once, like a button.
  if (/\bBLK-[A-Z0-9]+\b/i.test(body) && require('../core/customerCreate').readDecision(body)) return false;
  // THE CUSTOMER'S CODE goes straight to the account form (5 Dec), for every staff number — also with the order tools
  // on for everyone (STAFF_AGENT_TOOLS=true): a bare "4821" given to the model can be read as a part number and the
  // form stalls (founder, 17 Dec: "after otp bot ask next question don't stuck"). So can "dobara bhejo" or a
  // corrected number at that step. Anything else still reaches the agent.
  const cc = require('../core/customerCreate');
  const form = cc.pending(m.chatId);
  if (form && !form.gstCheck && !form.summaryAsk && !form.summaryEdit && (cc.FIELDS[form.idx] || {}).key === 'phoneOtp') {
    const otp = require('../core/phoneOtp');
    if (otp.codeIn(body) || otp.RESEND.test(body) || /(?<!\d)(?:91)?[6-9]\d{9}(?!\d)/.test(body.replace(/[\s+-]/g, ''))) return false;
  }
  if (orderToolsFor(m.from)) return true;
  // A NUMBER PICKED FROM THE LIST WE JUST SHOWED goes straight to the desk,
  // which holds that list (9 Oct, live, Pratik: "3" under three Sea Hawk
  // accounts reached the desk as "9811122233" — the example number in this
  // file — and he was told no such customer exists).
  if (pickFromList(m.chatId, body)) return false;
  // An approval, or a command naming a request: the desk decides it at once.
  if (/\b(ORD|DSC|WA|SO|ENQ)-[A-Z0-9]{3,}\b/i.test(body)) return false;
  if (cc.isApprover(p) && APPROVAL_WORDS.test(body)) return false;
  return true;
}

// "3" (or "3.", "no 3") while the last thing we sent this chat was a numbered
// list with at least that many lines. -> true when it is a pick from it.
function pickFromList(chatId, body) {
  const n = String(body || '').trim().replace(/^(no\.?|number|option)\s*/i, '').replace(/[.)\s]+$/, '');
  if (!/^\d{1,2}$/.test(n)) return false;
  const turns = require('../core/conversation').turns(chatId);
  const last = [...turns].reverse().find((x) => x.role === 'us');
  if (!last) return false;
  // The conversation keeps a message on one line: "… 1. Sea Hawk Branch 2. …".
  const items = (String(last.text || '').match(/(?:^|\s)\*?\d{1,2}[.)]\s/g) || []).length;
  return items >= 2 && Number(n) >= 1 && Number(n) <= items;
}

// A FRESH CONVERSATION ON "HI" (founder, 30 Sep: an agent done with one
// customer says hi to start on another, "with no previous context"). The
// thread carries a session number; a greeting moves to the next one
// (customerBot.freshStaffStart clears the desk's side).
const sessions = require('../core/chatState').slot('staffAgent.session', { maxAgeMs: 365 * 86400000 }); // chatId -> { n, at }
function threadOf(chatId) {
  const s = sessions.get(chatId);
  return 'staff:' + chatId + (s && s.n ? '#' + s.n : '');
}
function fresh(chatId) {
  const s = sessions.get(chatId) || { n: 0 };
  sessions.set(chatId, { n: (s.n || 0) + 1, at: Date.now() });
  return (s.n || 0) + 1;
}

// WHAT HAPPENED OUTSIDE ITS TOOLS (10 Oct, live, Ronak: his filled Excel was
// read by the desk — files never come to this agent — and he was shown "53
// rule taiyaar … bhej dun?"; his "haan" came here, the agent had seen none of
// it, and told him three times to upload the file). Everything the chat sent
// and was told since this agent last answered goes in front of the message,
// so it reads "haan" as the answer to what was actually asked.
const lastTurn = require('../core/chatState').slot('staffAgent.lastTurn', { maxAgeMs: 2 * 86400000 }); // chatId -> { at, reply }
const squash = (s) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, 80);
function sinceLastTurn(m) {
  const last = lastTurn.get(m.chatId);
  if (!last || !last.at) return '';
  const turns = require('../core/conversation').turns(m.chatId).filter((x) => x.at > last.at);
  // The message being answered now is the last thing they sent.
  const idx = turns.map((x) => x.role).lastIndexOf('customer');
  const between = turns.filter((x, i) => i !== idx && !(x.role === 'us' && last.reply && squash(x.text).startsWith(last.reply)));
  if (!between.length) return '';
  const lines = between.slice(-6).map((x) => `${x.role === 'customer' ? 'They sent' : 'The bot told them'}: ${String(x.text).slice(0, 300)}`);
  return `[Since your last reply, outside your tools — their message below may answer the last of these:\n${lines.join('\n')}]\n`;
}
// m._stage: { name, at } — the step of this turn after the model (askStaffAgent's watchdog reads it).
function stage(m, name) {
  if (m && typeof m === 'object') m._stage = { name, at: Date.now() };
}

function noteTurn(m, reply) {
  lastTurn.set(m.chatId, { at: Date.now(), reply: reply ? squash(reply) : null });
}

// A CART HELD BACK IS OWED (founder, 17 Nov; live, Bhupendra: "38450m68p | 38450m56r" were added, the cart was held
// for his next message, that one was cut off by a restart, and the next reply only asked about 33400M68K20 — he never
// saw what his lists found). The next reply that shows no cart is followed by it; with no next reply within two
// minutes, it goes by itself.
const owedCarts = new Map(); // chatId -> held at
const OWED_MS = 2 * 60 * 1000;
const showsCart = (text) => /ka cart:|🛒/.test(String(text || ''));
async function sendOwedCart(bot, chatId, why) {
  if (!owedCarts.has(chatId)) return false;
  owedCarts.delete(chatId);
  const order = require('../core/orders').findDraft(chatId);
  if (!order || !(order.lines || []).length) return false;
  let text = null;
  try {
    text = JSON.parse(require('./tools/orders').cartStateOf(order)).show || null;
  } catch (_) {
    text = null;
  }
  if (!text || !bot || !bot.transport) return false;
  const id = await bot.transport.sendToChat(chatId, text).catch(() => null);
  if (id && typeof bot.recordOutgoing === 'function') bot.recordOutgoing(chatId, id, text);
  store.log('staff-agent', `${chatId}: the cart held back earlier sent (${why})`);
  return Boolean(id);
}
function oweCart(bot, chatId) {
  owedCarts.set(chatId, Date.now());
  const t = setTimeout(() => {
    const at = owedCarts.get(chatId);
    if (at && Date.now() - at >= OWED_MS - 1000) sendOwedCart(bot, chatId, 'no reply came after it').catch(() => {});
  }, OWED_MS);
  if (t && t.unref) t.unref();
}

// -> { handled, reply, deskCalls, deskSaid }
async function handle(bot, m) {
  const out = await handleTurn(bot, m);
  noteTurn(m, out && out.reply);
  // The helper's next "1." answers a numbered list shown here, not a part question (core/agentMapAsk).
  if ([config.escalationNumber, config.voiceEscalationNumber].map(store.normPhone).includes(store.normPhone(m.from))) require('../core/agentMapAsk').noteReply(m.chatId, out && out.reply);
  // A cart owed from an earlier turn: shown by this reply, or sent right after it.
  if (owedCarts.has(m.chatId) && !(out && out.silent && out.heldCart)) {
    if (out && out.reply && showsCart(out.reply)) owedCarts.delete(m.chatId);
    else if (bot && typeof bot.afterReply === 'function') bot.afterReply(m.chatId, () => sendOwedCart(bot, m.chatId, 'the last reply did not show it').catch(() => {}));
    else sendOwedCart(bot, m.chatId, 'the last reply did not show it').catch(() => {});
  }
  return out;
}

function withoutReaderName(text, name) {
  const first = String(name || '').trim().split(/\s+/)[0];
  if (!first || first.length < 3 || !/^[a-z]+$/i.test(first)) return text;
  const re = new RegExp(`[ \\t]*\\b${first}(?:\\s+[A-Za-z]+)?\\s+(?:ji|sir|bhai|jee)\\b`, 'gi');
  return text.replace(re, '').replace(/^\s*[,!]\s*/gm, '').replace(/\s+([.,!?])/g, '$1').replace(/([.!?])\1+/g, '$1').replace(/^([a-z])/, (x) => x.toUpperCase());
}

async function handleTurn(bot, m) {
  const c = {
    thread_id: threadOf(m.chatId),
    chatId: m.chatId,
    phone: m.from,
    customer: null,
    bot,
    message: m,
    // A staff member's turn: a part search waits for a chosen customer (agent/tools/staffOrders customerFirst).
    staffTurn: true,
    run: { calls: 0, said: [] },
  };
  const started = Date.now();
  tapFiles(bot);
  const filesAtStart = filesSoFar(bot, m.chatId);
  // WHO IS WRITING, from the first message (core/staffDirectory): their name
  // and what they do here, in front of their words.
  const who = await require('../core/staffDirectory').whoIs(m.from).catch(() => null);
  const note = require('../core/staffDirectory').describe(who);
  // Just said hi: everything before is gone, and they are told what was left.
  const freshNote = m._fresh
    ? '[New conversation: they greeted, so everything before is cleared - no customer is selected now.' +
      (m._fresh.length ? ' Work left unfinished and now closed: ' + m._fresh.join('; ') + ' (say so in one short line).' : '') +
      ' Greet them by name and ask which customer or what they want to work on. Do not call the desk for the greeting.]\n'
    : '';
  // What the bot has been taught (core/learning), and - when Shubham Maurya
  // is writing - what is waiting for him to teach or decide.
  const learning = require('../core/learning');
  const learned = (learning.isTeacher(m.from) ? learning.teacherNote() : '') + (await learning.promptBlock(m.body).catch(() => ''));
  // WHAT THE STAFF MEMBER ACTUALLY DID ON WHATSAPP (founder, 10 Oct: "add
  // there data into the context") — the same notes the customers' agent gets
  // (agent/incoming): which message a swipe-reply points at, a reaction, an
  // edit or deletion, a forward, a caption, a tap on our buttons or list.
  const quotable = require('../core/chatState').slot('quotable');
  const quoted = (id) => {
    const row = quotable.get(m.chatId);
    return row && id ? row.items.find((x) => x.id === id) || null : null;
  };
  const said = require('./incoming').envelope(m, { text: String(m.body || '').trim(), quoted });
  // IN A GROUP, THE GROUP'S CONVERSATION SO FAR (core/groupContext; founder, 29 Oct).
  const group = await require('../core/groupContext').longBlock(m.chatId, String(m.body || '')) + require('../core/groupMemory').forTurn(m.chatId);
  const late = m._resumed ? '[THIS MESSAGE WAITED FOR OUR PERSON and is answered late (founder, 6 Nov): our team may have answered meanwhile — read the group conversation above. It is NOT a yes to any earlier question of yours: book, place, confirm or punch nothing from it. If they seem to agree to something, ask them once, plainly.]\n' : '';
  // The customers this staff member works with (core/staffCustomers): a name like "Happening" is a customer, not small talk.
  const theirCustomers = require('../core/staffCustomers').block(m.from) + (m.isGroup ? '' : require('../core/agentPick').openNote(m.chatId) + require('../core/etaConsent').openNote(m.chatId));
  const content = (note ? note + '\n' : '') + theirCustomers + group + late + freshNote + learned + sinceLastTurn(m) + said;
  // The same deadline and the same shared limit as the customers' agent.
  const runTurn = (text) => require('../core/limiter').run('agent', config.agent.maxConcurrent, () =>
      require('../core/turnDeadline').run(config.agent.turnTimeoutMs, () => build(orderToolsFor(m.from)).invoke({ messages: [{ role: 'user', content: text }] }, { configurable: c, recursionLimit: STAFF_STEPS, signal: AbortSignal.timeout(config.agent.turnTimeoutMs) }), {
        say: bot && bot.transport ? async (text) => { const id = await bot.transport.sendToChat(m.chatId, text); if (typeof bot.recordOutgoing === 'function') bot.recordOutgoing(m.chatId, id, text); } : null,
        lang: require('../core/lang').of(m.chatId),
      }),
      { maxWaitMs: config.agent.queueWaitMs, what: 'AI turn' },
    );
  let out;
  try {
    // The same deadline and the same shared limit as the customers' agent.
    out = await runTurn(content);
  } catch (e) {
    store.log('staff-agent', `${m.from} failed after ${c.run.calls} desk call(s): ` + String((e && e.message) || e).slice(0, 140));
    require('./index').noteFailure(String((e && e.message) || e));
    const said = afterStoppedTurn(m, started, e);
    if (said) return { handled: true, reply: said, deskCalls: c.run.calls, deskSaid: c.run.said };
    return { handled: false, reply: null, deskCalls: c.run.calls, deskSaid: c.run.said };
  }
  require('./index').noteSuccess();
  const msgs = (out && out.messages) || [];
  let reply = '';
  for (let i = msgs.length - 1; i >= 0 && !reply; i--) {
    const x = msgs[i];
    if ((x.getType ? x.getType() : '') !== 'ai') continue;
    const ct = x.content;
    reply = typeof ct === 'string' ? ct : Array.isArray(ct) ? ct.map((p) => (typeof p === 'string' ? p : p && p.text) || '').join('') : '';
    reply = reply.trim();
  }
  // A TOOL CALL WRITTEN AS TEXT (15 Dec, real-model run: "discount_setup(action='quick', …)" was the reply, nothing
  // was made, and the agent got the code): the turn is run once more, told to call the tool; never sent as it is.
  const asText = (x) => /\b[a-z]+_[a-z_]+\s*\(\s*[a-z_]+\s*=/i.test(x || '');
  if (reply && asText(reply)) {
    store.log('staff-agent', `${m.from}: the model wrote a tool call as text — the turn run once more`);
    reply = '';
    try {
      const out2 = await runTurn(content + '\n\n[YOUR LAST ANSWER WROTE A TOOL CALL AS TEXT. Do not write code: CALL the tool itself, then answer them in plain words.]');
      const msgs2 = (out2 && out2.messages) || [];
      for (let i = msgs2.length - 1; i >= 0 && !reply; i--) {
        const x = msgs2[i];
        if ((x.getType ? x.getType() : '') !== 'ai') continue;
        const ct = x.content;
        reply = (typeof ct === 'string' ? ct : Array.isArray(ct) ? ct.map((p) => (typeof p === 'string' ? p : p && p.text) || '').join('') : '').trim();
      }
      msgs.push(...msgs2.slice(1));
    } catch (e) {
      store.log('staff-agent', `${m.from}: second run failed: ` + String((e && e.message) || e).slice(0, 120));
    }
    if (asText(reply)) {
      store.log('staff-agent', `${m.from}: tool call written as text again — not sent`);
      reply = '';
    }
  }
  // A LINE BREAK WRITTEN AS "\n" (15 Dec, real-model run: "…se:\n\n1. Mock Customer\n2. GOODWILL MOTORS" reached the agent
  // with the backslashes): a real line break.
  if (/\\n/.test(reply)) reply = reply.replace(/\\r\\n|\\n/g, '\n');
  store.log('staff-agent', `${m.from} ${Date.now() - started}ms, ${c.run.calls} desk call(s)`);
  // WHERE THE TURN IS, AFTER THE MODEL (founder, 28 Nov; live, Amit Kumar: "Haan" and "Create hua" were answered by the
  // model, then nothing was sent and the chat sat 6 minutes, twice). customerBot.askStaffAgent watches it: a step
  // stuck for a minute ends the turn there, with the step named in the log.
  stage(m, 'after the model');
  // ONLY THE LAST CART (founder, 29 Oct, Shubham Maurya: six part lines typed
  // one by one got six full carts). The cart changed this turn and their next
  // message is already waiting: the change stands, the cart is not sent — the
  // reply to the last one shows it. A question the tools asked is still sent.
  const toolMsgs = msgs.filter((x) => (x.getType ? x.getType() : '') === 'tool');
  const cartChanged = toolMsgs.some((x) => /^(add_to_order|change_quantity|remove_from_order)$/.test(String(x.name || '')));
  const asks = toolMsgs.some((x) => /needsAnswer/.test(typeof x.content === 'string' ? x.content : JSON.stringify(x.content || '')));
  if (cartChanged && !asks && require('../wa/relayPoller').newerWaiting(m.from)) {
    store.log('staff-agent', `${m.from}: cart changed, their next message is waiting — this cart not sent`);
    oweCart(bot, m.chatId);
    return { handled: true, silent: true, heldCart: true, reply: null, deskCalls: c.run.calls, deskSaid: c.run.said };
  }
  // THE BOT ALREADY SENT THEM THE PARTS THIS TURN (core/optionCard), with stock and MRP and its question: nothing of
  // the model's goes after it (founder, 7 Nov; live, Shubham Maurya: the drum card, then "Prateek Sir se confirm
  // karwa rahe hain" — nobody had been asked).
  // ...unless the cart changed this turn: then the reply is the cart, and it goes (founder, 7 Nov; live, NK Jain, Durga
  // Car Accessories: after the card, "🛒 DURGA CAR ACCESSORIES ka cart" was held back and only the Excel went).
  if (reply && !cartChanged && toolMsgs.some((x) => String(typeof x.content === 'string' ? x.content : JSON.stringify(x.content || '')).includes('"optionsAlreadySent":true'))) {
    store.log('staff-agent', `${m.from}: the parts card went this turn — the model's words after it not sent: "${reply.slice(0, 80)}"`);
    return { handled: true, silent: true, reply: null, deskCalls: c.run.calls, deskSaid: c.run.said };
  }
  // OUR PEOPLE'S NAMES, NOT EVEN TO OUR OWN PEOPLE (founder, 7 Nov: "bot never take any team memebr name"; the same
  // rule as a customer's, core/teamNames): "Prateek Sir se confirm" reads "Management se confirm".
  // THE ONE READING IT, SPOKEN TO BY NAME (live 15 Dec, Himanshu: "Theik hai Himanshu ji." went out as "Theik hai
  // Accounts Team."): the name goes, never a department in its place.
  if (reply) reply = withoutReaderName(reply, who && who.name);
  if (reply) reply = require('../core/teamNames').toDepartments(reply);
  // THE AI REPLY CHECK ON EVERY STAFF REPLY (founder, 9 Oct: "AI checks
  // replies"; 13 Oct: "agent only reply 100% confirm reply, never say false
  // thing" — after "collection days 30 set ho gaye" was written three times
  // with nothing set). A second model call checks the reply against what the
  // tools and the desk said this turn (agent/verifier). Stopped → written
  // again from the same facts with no tools, and checked once more; failing
  // that, nothing of it is sent. The patterns below run AFTER it as well — a
  // second net, not a replacement.
  if (reply) {
    const verifier = require('./verifier');
    const facts = [
      ...c.run.said,
      ...msgs.filter((x) => (x.getType ? x.getType() : '') === 'tool').map((x) => (typeof x.content === 'string' ? x.content : JSON.stringify(x.content || ''))),
      filesSince(bot, m.chatId, filesAtStart).length ? 'files sent this turn: ' + filesSince(bot, m.chatId, filesAtStart).join(', ') : 'no file was sent this turn',
      verifier.earlier(m.chatId) || '',
      // WHAT THE AGENT WAS TOLD BEFORE THE MESSAGE — who is writing (their
      // name), the work just closed on "Hi", what happened outside the tools.
      // Facts too (13 Oct, live: "Dinesh ji", "Amit ji", Shubham Kumar's own
      // name and "Car Place wala kaam band ho gaya" were all stopped as
      // invented, though the system had said each of them).
      note ? 'about the person writing: ' + note : '',
      freshNote ? 'system note: ' + freshNote : '',
      sinceLastTurn(m) || '',
      // What was said in the group before (core/groupContext): facts too.
      group || '',
    ].filter(Boolean);
    // The same message this chat just got, word for word (core/repeatReply): written again, never sent twice.
    stage(m, 'reply check');
    const v = require('../core/repeatReply').same(m.chatId, reply) ? { ok: false, problem: require('../core/repeatReply').FIX } : await verifier.check(reply, { theyWrote: m.body, toolResults: facts });
    stage(m, 'after the reply check');
    if (v && !v.ok) {
      store.log('staff-agent', `${m.from}: reply NOT sent — the reply check says: ${v.problem}: "${reply.slice(0, 100)}"`);
      stage(m, 'rewrite');
      let again = await verifier.rewrite(reply, v.problem, { theyWrote: m.body, toolResults: facts });
      stage(m, 'rewrite check');
      let v2 = again ? await verifier.check(again, { theyWrote: m.body, toolResults: facts }) : null;
      // IN A GROUP, UP TO THREE REWRITES INSIDE THREE MINUTES (founder, 28 Oct).
      const inGroup = /@whapi|@sensibot|@g\.us/.test(String(m.chatId || ''));
      for (let n = 1; inGroup && !(again && v2 && v2.ok) && n < 3 && Date.now() - (c.startedAt || Date.now()) < 170000; n++) {
        stage(m, 'rewrite ' + (n + 1));
        again = await verifier.rewrite(again || reply, (v2 && v2.problem) || v.problem, { theyWrote: m.body, toolResults: facts });
        stage(m, 'rewrite check ' + (n + 1));
        v2 = again ? await verifier.check(again, { theyWrote: m.body, toolResults: facts }) : null;
      }
      if (!(again && v2 && v2.ok)) {
        // THE PARTS AS THE TOOL BUILT THEM, NOT NOTHING (15 Oct, live, Ronak:
        // Chaudhary Motors' list was stopped for not pasting "show" word for
        // word, the rewrite too, and he got "Samajh nahi paya"). A turn whose
        // tool gave the parts text sends that text itself, with its question.
        const own = shownByTools(msgs);
        if (!own) {
          store.log('staff-agent', `${m.from}: the rewrite did not pass either — not sent`);
          return { handled: false, reply: null, deskCalls: c.run.calls, deskSaid: c.run.said };
        }
        store.log('staff-agent', `${m.from}: the rewrite did not pass either — the tool's own parts text sent instead`);
        again = own;
      }
      reply = again;
    }
  }
  stage(m, 'last checks');
  // "Purchase bot ko bhej diya" when only the ETA question went (13 Oct,
  // ORD-1182). Nothing is ever sent to the purchase bot or a vendor now
  // (founder, 31 Oct: advance orders on the dealer portal only), so such a
  // reply is never sent.
  if (reply && claimsSentToPurchase(reply) && !msgs.some((x) => (x.getType ? x.getType() : '') === 'tool' && /etaAskedOfPurchase/.test(typeof x.content === 'string' ? x.content : JSON.stringify(x.content || '')))) {
    store.log('staff-agent', `${m.from}: reply NOT sent — it says parts went to the purchase bot / a vendor, and nothing was sent: "${reply.slice(0, 100)}"`);
    return { handled: false, reply: null, deskCalls: c.run.calls, deskSaid: c.run.said };
  }
  // "Ledger bhej diya" with no file sent this turn is a thing that did not
  // happen: not said. The desk's own words go instead.
  // A file queued to follow this reply (bot.afterReply — the draft SO after a punch) is one that is being sent.
  if (reply && claimsFileSent(reply) && filesSince(bot, m.chatId, filesAtStart).length === 0 && !(bot._afterReply && bot._afterReply.has(m.chatId))) {
    store.log('staff-agent', `${m.from}: reply NOT sent — it says a file was sent, and none was: "${reply.slice(0, 100)}"`);
    return { handled: false, reply: null, deskCalls: c.run.calls, deskSaid: c.run.said };
  }
  // "Account ban gaya hai sir" — said to Arun Sir on 3 Oct about GUPTA MOTOR
  // PARTS, whose form had timed out forty hours earlier. Nothing was created,
  // nobody was asked, and because the desk had "confirmed" it, nobody chased
  // it: the customer was still not on the portal two days later. Only the desk
  // opens an account, so if the desk did not say it this turn, it did not
  // happen and the desk's own words go instead.
  if (reply && require('./index')._claimsAccountCreated(reply) && !deskOpenedAnAccount(c.run.said)) {
    store.log('staff-agent', `${m.from}: reply NOT sent — it says an account was created, and the desk never said so: "${reply.slice(0, 100)}"`);
    return { handled: false, reply: null, deskCalls: c.run.calls, deskSaid: c.run.said };
  }
  // A figure in the reply that no tool gave is one the model made up. The
  // part search and the vehicle lookup are tools too (6 Oct, live: the part
  // numbers find_part gave for "Take off 4T eco 20w40" were refused as
  // invented, and Shubham got "aapke order mein nahi mila" instead).
  const toolSaid = msgs
    .filter((x) => (x.getType ? x.getType() : '') === 'tool')
    .map((x) => (typeof x.content === 'string' ? x.content : JSON.stringify(x.content || '')));
  // Our office address (Khasra No. 648 … 110061) is a known fact too (17 Oct).
  toolSaid.push(OFFICE);
  // NO DUE AMOUNT TO AN AGENT (core/dueShare; founder, 28 Nov: "only stop sharing due balnce to customer and agent from
  // everywhere"): a sentence pairing a due / balance / pending word with an amount is taken out; admins and the
  // accountants keep it.
  if (reply && !require('../core/dueShare').mayShow(m.chatId) && require('./index')._dueAmountSaid(reply)) {
    const kept = String(reply)
      .split(/(?<=[.!?।])\s+|\n/)
      .filter((x) => !require('./index')._dueAmountSaid(x));
    store.log('staff-agent', `${m.from}: a due amount taken out of the reply (DUE_TO_AGENTS off)`);
    reply = kept.join('\n').trim() || require('../core/lang').for(m.chatId)('The customer has an earlier payment pending — the accounts team has the details.', 'Customer ka pichla payment baaki hai — details accounts team ke paas hain.');
  }
  if (reply && inventedFigure(reply, [...c.run.said, ...toolSaid], m.body)) {
    store.log('staff-agent', `${m.from}: reply NOT sent — it has a number the desk never gave (${inventedFigure(reply, [...c.run.said, ...toolSaid], m.body)}): "${reply.slice(0, 100)}"`);
    // THE CART WAS ALREADY CHANGED THIS TURN: the desk must not run it again
    // (13 Oct, live: 2 became 6, 10 became 20) — the cart itself is sent, by
    // code, from what it holds now.
    const cartTools = /^(add_to_order|change_quantity|remove_from_order|take_list|parts_from_pdf)$/;
    const changed = msgs.some((x) => (x.getType ? x.getType() : '') === 'tool' && cartTools.test(String(x.name || '')));
    const customer = changed ? require('../core/salesOrder').activeCustomer(m.chatId) : null;
    if (changed && customer) {
      const text = require('../core/listJob').fullList(m.chatId, customer, { title: 'Cart' });
      return { handled: true, reply: text, deskCalls: c.run.calls, deskSaid: c.run.said };
    }
    // ONLY AN EXAMPLE WAS MADE UP (live 15 Dec, Ronak: "disount set krna hai" -> "Discount kis brand ya part number par set
    // karna hai …? (Jaise: "16510M68K10 pe 5%")" was refused for the example's number and the old desk said "Samajh nahi
    // paya — part number aur quantity bhejiye"). The bracket, sentence or line holding a made-up number is taken out; what
    // is left goes when it still says something and holds no made-up number. Nothing changed this turn, so nothing is lost.
    if (!changed) {
      const all = [...c.run.said, ...toolSaid];
      const left = withoutInvented(reply, all, m.body);
      if (left && left.length >= 15 && !inventedFigure(left, all, m.body)) {
        store.log('staff-agent', `${m.from}: the made-up example taken out, the rest sent: "${left.slice(0, 100)}"`);
        return { handled: true, reply: left, deskCalls: c.run.calls, deskSaid: c.run.said };
      }
    }
    return { handled: false, reply: null, deskCalls: c.run.calls, deskSaid: c.run.said };
  }
  // "(no reply)": nothing to say to a reaction taken back or a sticker — handled, nothing sent.
  if (/^[\s*_~(]*no reply[\s*_~).]*$/i.test(String(reply || "").trim())) return { handled: true, silent: true, reply: null, deskCalls: c.run.calls, deskSaid: c.run.said };
  return { handled: Boolean(reply), reply: reply || null, deskCalls: c.run.calls, deskSaid: c.run.said };
}

// A TURN THAT RAN OUT OF TIME SAYS WHAT IS TRUE (founder, 5 Nov; live, Ronak: the cart had the
// coolant, the oil's options were held, and the desk said "Samajh nahi paya"). What this turn put
// in the cart, and that the options went; with neither, an honest line. null: not a timeout.
function afterStoppedTurn(m, started, err) {
  if (!/abort|time.?out/i.test(String((err && err.message) || err))) return null;
  const staffOrders = require('./tools/staffOrders');
  const customer = require('../core/salesOrder').activeCustomer(m.chatId);
  const draft = require('../core/orders').findDraft(m.chatId);
  const touched = Boolean(draft && draft.lines && draft.lines.length) && (Date.parse(draft.quotedAt || draft.createdAt) || 0) >= started;
  const optionsSent = staffOrders.heldAskedFor(m.chatId, m.id || m.body);
  const t = require('../core/lang').for(m.chatId);
  const parts = [];
  if (touched && customer) parts.push(require('../core/listJob').fullList(m.chatId, customer, { title: 'Cart' }));
  if (optionsSent) parts.push(t('For the other parts, please choose from the options above.', 'Baaki parts ke liye upar bheje options mein se chun lijiye.'));
  if (parts.length) return parts.join('\n\n');
  return t('Sir, this could not be finished just now. Please send it once more.', 'Sir, ye abhi poora nahi ho paya. Ek baar dobara bhej dijiye.');
}

// The desk's own words this turn, saying an account is open: "account ban gaya",
// "New customer created", a portal username handed back. Anything else - and
// silence most of all - means no account was opened.
function deskOpenedAnAccount(said) {
  const text = (said || []).join('\n');
  return /\b(account\s*(ban\s*gaya|ban\s*gayi|khul\s*gaya|created|open)|new\s+customer\s+created|customer\s+created)\b/i.test(text);
}

// "purchase bot ko bhej diya", "vendor ko order kar diya", "sent to purchase".
function claimsSentToPurchase(reply) {
  const s = String(reply || '');
  return /\b(purchase|vendor|procure\w*|supplier)\b[^.\n]{0,60}\b(bhej\w*|sent|forward\w*|de\s*diya|order\s*kar\s*(diya|di|dia)|mangwa\s*(liya|diya)|book\w*)/i.test(s);
}

// "ledger bhej diya", "PDF sent", "invoice bhej di hai", "attached".
function claimsFileSent(reply) {
  const s = String(reply || '');
  return /\b(ledger|invoice|pdf|statement|challan|bill|file)\b[^.\n]{0,40}\b(bhej\s*(diya|di|dia|diye|rahe|raha)|bheja|bhejdi|sent|attached|share\s*kar\s*(diya|di))\b/i.test(s) || /\b(sent|attached)\b[^.\n]{0,25}\b(ledger|invoice|pdf|statement)\b/i.test(s);
}

// Every order number, amount and part number in the reply must be in what the
// desk said or in what the staff member wrote. Small counts (1-12) are free:
// "2 accounts", "1 PDF".
// The reply with every bracket, sentence or line that holds a made-up number taken out (inventedFigure).
function withoutInvented(reply, all, asked) {
  let left = String(reply);
  for (let i = 0; i < 6; i++) {
    const tok = inventedFigure(left, all, asked);
    if (!tok) break;
    const esc = tok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const before = left;
    left = left
      .replace(new RegExp('\\([^()]*' + esc + '[^()]*\\)', 'gi'), '')
      .split('\n')
      .map((line) => (new RegExp(esc, 'i').test(line) ? line.split(/(?<=[.!?।])\s+/).filter((x) => !new RegExp(esc, 'i').test(x)).join(' ') : line))
      .join('\n')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
    if (left === before) break;
  }
  return left;
}

function inventedFigure(reply, deskSaid, asked) {
  const seen = (String(asked || '') + '\n' + (deskSaid || []).join('\n')).toUpperCase().replace(/[,\s]/g, '');
  const tokens = String(reply).toUpperCase().match(/[A-Z0-9-]*\d[A-Z0-9.,-]*/g) || [];
  for (const raw of tokens) {
    let tok = raw.replace(/[,]/g, '').replace(/[.-]+$/, '');
    if (!tok) continue;
    // "x4", "4pcs", "4qty" — a quantity, judged as its number (13 Oct, live:
    // Shubham's carts were refused over "x2" / "x6" and the old desk answered,
    // adding the parts a second time).
    const q = tok.match(/^X(\d+)$/) || tok.match(/^(\d+)(?:PCS?|PIECES?|NOS?|QTY)$/);
    if (q) tok = q[1];
    if (/^\d+$/.test(tok) && Number(tok) <= 12) continue;
    // "10-digit mobile number", "7 din" — a count of something, not a figure
    // (8 Oct, live: "Customer ka 10-digit mobile number" was refused, and
    // Mukesh Bhagat was never asked whose order it was).
    if (/^\d{1,2}-?(DIGIT|DIGITS|DIN|DAY|DAYS|ANK)$/.test(tok)) continue;
    if (!seen.includes(tok.replace(/\s/g, ''))) return tok;
  }
  return null;
}

module.exports = {
  _withoutReaderName: withoutReaderName, _withoutInvented: withoutInvented, _inventedFigure: inventedFigure, _owedCarts: owedCarts, _sendOwedCart: sendOwedCart, _afterStoppedTurn: afterStoppedTurn, enabled, takes, handle, fresh, threadOf, followUp, shownByTools, _askPrateek: askPrateek, _tapFiles: tapFiles, STAFF_SYSTEM, _desk: desk, _orderToolsFor: orderToolsFor, _build: build, _inventedFigure: inventedFigure, _pickFromList: pickFromList, _claimsFileSent: claimsFileSent, _claimsSentToPurchase: claimsSentToPurchase, _deskOpenedAnAccount: deskOpenedAnAccount, _sinceLastTurn: sinceLastTurn, _noteTurn: noteTurn };
