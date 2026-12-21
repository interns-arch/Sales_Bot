'use strict';
// THE CART.
//
// Everything here goes through core/orders, which owns the draft, the
// quantity rules, the staleness re-check and the one-punch-per-order lock.
// These tools add no logic of their own; they exist so the agent can reach
// that module without being given the chat id.
//
// confirm_order is the only tool in the whole set with a side effect the
// customer cannot undo, and the ORDER_CONFIRM_ENABLED gate sits inside
// core/orders.confirm, below this, where no prompt can reach it.
const { tool } = require('langchain');
const { z } = require('zod');

const orders = require('../../core/orders');
const availability = require('../../core/availability');
const store = require('../../store');
const { contextFrom } = require('../context');

const NO_CART = JSON.stringify({ cart: 'empty', note: 'nothing has been added yet' });

function draftFor(ctx, create) {
  if (!ctx.chatId) return null;
  const order = create ? orders.getOrCreateDraft(ctx.chatId, ctx.customer) : orders.findDraft(ctx.chatId);
  // THE CUSTOMER THE PORTAL PRICES AND BILLS. core/orders reads
  // order.portalCustomer — for the rate (their discount) and for
  // selected_buyer_id on confirm. The agent's carts only ever set
  // order.customer, so 25 Sep, live, portal order 1214 went in with no buyer:
  // no customer on the order, no Odoo SO, and Disc 0% on the line.
  if (order && ctx.customer && ctx.customer.buyerId && !(order.portalCustomer && order.portalCustomer.buyerId)) {
    order.portalCustomer = ctx.customer;
    store.save();
  }
  return order;
}

function cartState(order) {
  if (!order || !order.lines.length) return NO_CART;
  return JSON.stringify({
    cart: order.lines.map((l) => ({
      partNo: l.partNo || l.item,
      name: availability.displayName(l),
      qty: l.qty,
      // The stock in plain words, as check_stock_and_price gives it — a
      // cart of "2 pcs" with only 1 in stock says "partially available"
      // (founder, 13 Oct: ORD-1182 was shown as 2 + 2 with 1 short).
      ...require('./partFacts').stockOf(l, Number(l.qty) || 1),
      price: availability.priceOf(l).replace(/^\s*—\s*/, '') || null,
    })),
    // THE CART AS IT IS SHOWN, EVERY TIME (founder, 14 Oct: part number,
    // name, MRP, discount, stock — mandatory; core/partCard).
    // WHOSE CART, said every time to our agents (15 Oct, live, Pratik Sales:
    // "cart mein add kar diya" with no customer named — it was Vinod
    // Automobile Reg's, chosen two days before).
    show: (() => {
      const staff = require('../../core/salesOrder').isSalesPerson(String(order.chatId || '').split('@')[0]);
      const who = (order.portalCustomer && order.portalCustomer.name) || (order.customer && order.customer.name) || '';
      const body = require('../../core/partCard').render(order.lines, require('../../core/lang').for(order.chatId), { staff });
      return staff && who ? `🛒 *${who}* ka cart:\n\n${body}` : body;
    })(),
    showRule: 'List the cart by pasting "show" exactly as it is — every line, nothing reworded, dropped or added — then your question.',
    // THE PORTAL DID NOT ANSWER for some parts (22 Oct, live, Ronak): said
    // plainly, no order offered; the full cart follows by itself (cartRecheck).
    ...(() => {
      const n = orders.unchecked(order).length;
      if (!n) return {};
      // A LIST STILL BEING CHECKED sends the real list by itself (core/listJob): no half-empty cart meanwhile.
      if (require('../../core/listJob').checking(order.chatId)) {
        return {
          portalNotAnswering: n,
          show: orders.WAIT_TEXT(n, require('../../core/salesOrder').isSalesPerson(String(order.chatId || '').split('@')[0])),
          nextStep: 'Their list is still being checked: send "show" and nothing else. Do NOT ask to place the order and do not call place_order / confirm_order now — the complete list comes to this chat by itself.',
        };
      }
      try {
        require('../../core/portalQueue').add({ kind: 'cartRecheck', key: 'cartRecheck:' + order.id, chatId: order.chatId, label: 'Cart', data: { orderId: order.id }, important: false });
      } catch (_) {
        /* the next look at the cart asks again anyway */
      }
      return {
        portalNotAnswering: n,
        formSays: orders.WAIT_TEXT(n, require('../../core/salesOrder').isSalesPerson(String(order.chatId || '').split('@')[0])),
        nextStep: 'The Dealer Portal did not answer for ' + n + ' part(s): they have no name, MRP or stock yet. After "show", send formSays (in their language if they do not write Hinglish). Do NOT ask to place the order and do not call place_order / confirm_order now — the full cart comes to this chat by itself once the portal answers.',
      };
    })(),
    // No ready-made summary: the agent lists the cart itself, from these
    // lines, numbered the way the customer expects. It adds no total — a sum
    // it worked out is a figure no tool gave it.
  });
}

const showCart = tool(
  async (_input, config) => {
    const ctxS = contextFrom(config);
    const order = draftFor(ctxS, false);
    // Parts the portal did not answer for are asked again first.
    if (order) await orders.recheckUnchecked(order, ctxS.customer).catch(() => null);
    return cartState(order);
  },
  {
    name: 'show_cart',
    description:
      'Show EVERY part in this cart, with quantities, prices and stock — "cart dikhao", "full cart do", "poora cart", "saare parts ki detail", "dono image ke parts" — paste its "show" as it is. Reads only — changes nothing, sends no draft SO. Also when they ask what they have ordered, or before adding to it.',
    schema: z.object({}),
  },
);

// A QUANTITY THAT CAN BE READ TWO WAYS IS ASKED, NEVER GUESSED (founder,
// 10 Oct: "bot should ask if there is a confusion ... price vs part quantity
// ... to get on the solid conclusion"; live, Shubham: "Servo ecstar
// 0w20_1824" went into the cart as SERVO ECSTAR 0W20 x1824 — 1824 was part of
// the number SERVO ECSTAR 0W20_1824). Checked against the part's own data,
// not the wording: the quantity is the end of another catalogue number, or it
// is the part's MRP / price, or it is far more than a line usually is.
const BIG_QTY = Math.max(10, Number(process.env.CONFIRM_QTY_ABOVE) || 100);
async function doubtsAbout(wanted, resolved) {
  const norm = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const out = [];
  for (let i = 0; i < wanted.length; i++) {
    const w = wanted[i];
    const qty = Number(w.qty);
    const line = resolved[i] || {};
    const asked = String(w.partNumber).trim();
    const shown = line.partNo || asked;
    // 1. "<number><qty>" is itself a catalogue number.
    let longer = null;
    if (qty >= 2) {
      const want = norm(asked) + String(qty);
      const partsIndex = require('../../core/parts');
      const own = partsIndex.enabled() ? (await partsIndex.exactNumbers([want]).catch(() => null)) : null;
      if (own && own.get(want)) longer = own.get(want);
      if (!longer) {
        const rows = ((await availability.byName(asked).catch(() => null)) || {}).top || [];
        const hit = rows.find((r) => norm(r.partNo) === want);
        if (hit) longer = hit.partNo;
      }
    }
    if (longer) {
      out.push({ partNumber: asked, qty, why: 'part_of_number', ask: `Is ${qty} the quantity of ${shown}, or is the part ${longer}?`, readings: [`${shown} x${qty}`, `${longer} (quantity not said)`] });
      continue;
    }
    // 2. The quantity is the part's MRP or price.
    const money = [line.mrp, line.price].map((x) => Math.round(Number(x) || 0)).filter((x) => x > 0);
    if (qty >= 10 && money.includes(qty)) {
      out.push({ partNumber: asked, qty, why: 'price_or_qty', ask: `${qty} — is that the quantity of ${shown}, or its price (MRP ${Math.round(Number(line.mrp) || 0) || '?'})?`, readings: [`${shown} x${qty}`, `price ${qty}, quantity not said`] });
      continue;
    }
    // 3. Far more than a line usually is.
    if (qty > BIG_QTY) out.push({ partNumber: asked, qty, why: 'large_qty', ask: `${qty} pieces of ${shown} — is that right?`, readings: [`${shown} x${qty}`] });
  }
  return out;
}

const addedFor = require('../../core/chatState').slot('cart.addedFor', { maxAgeMs: 60 * 60 * 1000 }); // chatId -> { PART: message }
const repeatAsked = require('../../core/chatState').slot('cart.repeatAsked', { maxAgeMs: 24 * 60 * 60 * 1000 }); // chatId -> { PART: message that asked }
const addToOrder = tool(
  async ({ items, confirmed }, config) => {
    const asList = await require('./workflows').customerListFirst(config);
    if (asList) return asList;
    const ctx = contextFrom(config);
    const wanted = (items || []).filter((i) => i && String(i.partNumber || '').trim());
    if (!wanted.length) return JSON.stringify({ error: 'no part numbers were given' });
    // BOXES, CASES, PETI INTO PIECES (founder, 7 Nov: "if customer say 1 box/case/peti bot know how much pcs it has
    // inside"): from the pack-size list (core/packs). A box size we do not know is asked, never guessed.
    const boxed = [];
    const boxUnknown = [];
    for (const i of wanted) {
      if (!(Number(i.boxes) > 0)) continue;
      const p = require('../../core/packs').toPieces(i.boxes, i.partNumber);
      if (!p) {
        boxUnknown.push(i);
        continue;
      }
      i.qty = p.qty;
      boxed.push({ partNumber: String(i.partNumber).trim(), boxes: p.boxes, piecesPerBox: p.pcs, qty: p.qty });
    }
    if (boxUnknown.length) {
      return JSON.stringify({
        added: false,
        needsAnswer: true,
        boxSizeUnknown: boxUnknown.map((i) => ({ partNumber: String(i.partNumber).trim(), boxes: Number(i.boxes) })),
        note: 'NOTHING was added: how many pieces one box of this part holds is not known. Ask them ONE short question: how many pieces are in one box (peti). Then call again with qty = boxes × that number, without boxes.',
      });
    }
    // Gemini will not carry a minimum in the schema, so the floor lives here
    // — where the other guards live anyway. A zero or a minus quantity is a
    // misread, not an instruction to remove the line.
    const bad = wanted.find((i) => !Number.isInteger(Number(i.qty)) || Number(i.qty) < 1);
    if (bad) return JSON.stringify({ error: 'quantity for ' + bad.partNumber + ' must be a whole number of at least 1 — ask the customer how many they want' });

    // NO ACCOUNT, NO CART (founder, 28 Sep): a number with no account on the
    // portal can search parts and hear prices, but nothing goes into a cart
    // until the account exists - there is nobody to bill it to. Said at once,
    // at the moment they want to add it, not after a cart has been built.
    if (!(ctx.customer && (ctx.customer.buyerId || ctx.customer.accountId))) {
      store.log('agent', `${ctx.phone}: wanted ${wanted.map((i) => i.partNumber + ' x' + i.qty).join(', ')} in the cart — no account yet, nothing added`);
      return JSON.stringify({
        added: false,
        noAccount: true,
        wanted: wanted.map((i) => ({ partNumber: i.partNumber, qty: Number(i.qty) })),
        tellCustomer:
          'Nothing was added: this number has no account with us yet, and an order needs one. Tell them warmly and respectfully, in their language, that their account has to be created first and that you will add these parts to the cart as soon as it is; offer to create it now (account_form "start"). Do not say anything was added or reserved.',
      });
    }

    // ALREADY IN THE CART (founder, 7 Nov; test chat, M6124X2050300: 1 piece from a photo, then "2 peti" — the cart
    // said 601 and "600 of 601 in stock", the portal having been asked about 600 only). A quantity in boxes is the
    // whole quantity: it replaces what is there. And the stock is checked for what the line will hold, not only for
    // what is added: the portal confirms no more than it is asked about.
    const pkey = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const cartBefore = (draftFor(ctx, false) || {}).lines || [];
    const already = (i) => cartBefore.find((l) => [pkey(l.partNo), pkey(l.item)].some((k) => k && k === pkey(i.partNumber)));
    for (const i of wanted) if (Number(i.boxes) > 0 && already(i)) i._replace = true;
    const checkQty = (i) => (Number(i.qty) || 1) + (!i._replace && already(i) ? Number(already(i).qty) || 0 : 0);

    // OUR STAFF SENT ONLY THE PART NUMBER (founder, 8 Dec; live, Ronak, J9008562: the model put 1 piece in the cart
    // and the card said "In stock (1)" with 3 there — the prompt's "never put 1 in for them" was not kept). Nothing
    // goes in: the part's details with its actual stock, and how many is asked.
    const msg = ((config && config.configurable) || {}).message || null;
    const body = String((msg && msg.body) || '');
    const auto0 = Boolean(((config && config.configurable) || {}).autoCart);
    const noQty = !auto0 && !wanted.some((i) => Number(i.boxes) > 0) && require('../../core/qtySaid').noQuantity(body, wanted.map((i) => i.partNumber));
    // A CUSTOMER TOO (founder, 8 Dec: "bot not use default one it ask part qty if they not give already").
    if (noQty && !(ctx.phone && require('../../core/salesOrder').isSalesPerson(ctx.phone))) {
      store.log('agent', `${ctx.phone}: ${wanted.map((i) => i.partNumber).join(', ')} sent with no quantity — nothing added, how many asked`);
      return JSON.stringify({
        added: false,
        addedToCart: false,
        noQuantitySaid: true,
        needsQuantity: wanted.map((i) => String(i.partNumber).trim()),
        nextStep: 'NOTHING was added: they sent only the part number, no quantity — never take 1 for them. Ask in ONE short line how many pieces they need ("Kitne piece chahiye?"). With their number, check_stock_and_price again with quantities.',
      });
    }
    if (noQty && ctx.phone) {
      {
        store.log('agent', `${ctx.phone}: ${wanted.map((i) => i.partNumber).join(', ')} sent with no quantity — nothing added, stock shown and how many asked`);
        const details = await require('./staffOrders').partDetails.invoke({ items: wanted.map((i) => ({ partNumber: String(i.partNumber).trim() })) }, config).catch(() => null);
        let d = {};
        try {
          d = JSON.parse(typeof details === 'string' ? details : (details && details.content) || '{}');
        } catch (_) {}
        return JSON.stringify({
          added: false,
          addedToCart: false,
          noQuantitySaid: true,
          ...d,
          nextStep: 'NOTHING was added: they sent only the part number, no quantity. Paste "show" exactly (its stock is the actual count), then ask in ONE line how many pieces ("Kitne piece chahiye?"). Add only after they say, with that quantity.',
        });
      }
    }

    let resolved = [];
    try {
      resolved = await availability.resolve(
        wanted.map((i) => ({ item: String(i.partNumber).trim(), qty: checkQty(i) })),
        // Our agents get the portal's pack numbers ("…5PK") matched by themselves (core/availability).
        ctx.phone && require('../../core/salesOrder').isSalesPerson(ctx.phone) ? { ...ctx.customer, packVariants: true } : ctx.customer,
      );
    } catch (e) {
      store.log('agent', 'add to cart failed at the portal: ' + String((e && e.message) || e).slice(0, 80));
      return JSON.stringify({ error: 'the dealer portal did not answer, nothing was added', askAPerson: true });
    }
    // Checked at the line's new total; what is added is still what they asked.
    resolved = resolved.map((r, n) => (r && wanted[n] ? { ...r, qty: Number(wanted[n].qty) || 1 } : r));
    // An enquiry too (core/inquiries.recordAsked) — not a yes to our own offer, nor a list, which keeps its own.
    if (!((config && config.configurable) || {}).notAsked) require('../../core/inquiries').recordAsked(resolved, { customer: ctx.phone, chatId: ctx.chatId });

    // ONE MESSAGE ADDS A PART ONCE (founder, 5 Nov; live, Vinod Automobile, ORD-1667: "41800M67L02 3pcs"
    // was put in by the stock check and again by the agent, with confirmed, so 3 became 6 and the order
    // was punched at 4). In the cart from this very message at this quantity: nothing to do. "confirmed"
    // on a part already in the cart counts only when they were asked, in an earlier message. Calls from
    // the bot's own runs carry no message and are not touched.
    const key = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const said = ((config && config.configurable) || {}).message || null;
    const saidId = said ? said.id || said.body || null : null;
    const inCart = (draftFor(ctx, false) || {}).lines || [];
    const lineFor = (i, n) => {
      const r = resolved[n] || {};
      return inCart.find((l) => [key(l.partNo), key(l.item)].some((k) => k && (k === key(r.partNo) || k === key(i.partNumber))));
    };
    if (saidId) {
      const fromThis = addedFor.get(ctx.chatId) || {};
      const fresh = [];
      wanted.forEach((i, n) => {
        const have = lineFor(i, n);
        if (have && fromThis[key(i.partNumber)] === saidId && Number(have.qty) === Number(i.qty)) return;
        fresh.push(n);
      });
      if (!fresh.length) {
        store.log('agent', `${ctx.phone}: ${wanted.map((i) => i.partNumber).join(', ')} already in the cart from this message — not added twice`);
        return JSON.stringify({ added: wanted.map((i) => ({ partNumber: String(i.partNumber).trim(), qty: Number(i.qty) })), addedToCart: true, alreadyInCart: true, ...JSON.parse(cartState(draftFor(ctx, false))) });
      }
      if (fresh.length < wanted.length) {
        const keepW = fresh.map((n) => wanted[n]);
        const keepR = fresh.map((n) => resolved[n]);
        wanted.splice(0, wanted.length, ...keepW);
        resolved = keepR;
      }
    }
    // A PART ALREADY IN THE CART, ASKED FOR AGAIN (founder, 29 Oct, live,
    // ORD-1481, MUKUNDSIDDHI: "Motul CNg 50 pcs" at 07:33, the same message
    // again at 09:21 — 50 more were added, 100 punched, the portal refused
    // it on the advance). More, or the same order said again? They say.
    const repeats = () => {
      const out = [];
      wanted.forEach((i, n) => {
        const have = lineFor(i, n);
        if (!have || i._replace) return;
        const had = Number(have.qty) || 0;
        const more = Number(i.qty) || 0;
        out.push({
          partNumber: i.partNumber,
          qty: more,
          why: `already ${had} in the cart`,
          ask: `${have.partNo || i.partNumber} pehle se cart mein ${had} hai — total ${had + more} karun, ya ${more} hi rakhun?`,
          readings: [`add ${more} more — total ${had + more}: add_to_order with confirmed: true`, `the same order said again — keep ${more} in all: change_quantity to ${more}`],
        });
      });
      return out;
    };
    const askedBefore = repeatAsked.get(ctx.chatId) || {};
    const unasked = saidId && confirmed ? repeats().filter((d) => !askedBefore[key(d.partNumber)] || askedBefore[key(d.partNumber)] === saidId) : [];

    // Nothing is added while a quantity can be read two ways — unless they
    // have just answered that very question (confirmed).
    if (!confirmed || unasked.length) {
      const doubts = confirmed ? unasked : await doubtsAbout(wanted, resolved).catch(() => []);
      // One question for one part: "already 1 in the cart" goes WITH "600 — is that right?", not instead of it (7 Nov:
      // it was dropped, the "ha" to 600 was taken as "add 600 more", and the cart held 601).
      if (!confirmed) {
        for (const d of repeats()) {
          const same = doubts.find((x) => x.partNumber === d.partNumber);
          if (!same) doubts.push(d);
          else {
            same.ask = `${same.ask} ${d.ask}`;
            same.readings = [...(same.readings || []), ...d.readings];
            same.why = `${same.why}, ${d.why}`;
          }
        }
      }
      if (doubts.length) {
        if (saidId) {
          const asked = { ...askedBefore };
          for (const d of doubts) asked[key(d.partNumber)] = asked[key(d.partNumber)] || saidId;
          repeatAsked.set(ctx.chatId, asked);
        }
        store.log('agent', `${ctx.phone}: not added yet — ${doubts.map((d) => `${d.partNumber} x${d.qty} (${d.why})`).join(', ')}: asking`);
        return JSON.stringify({
          added: false,
          needsAnswer: true,
          doubts: doubts.map((d) => ({ partNumber: d.partNumber, qty: d.qty, question: d.ask, readings: d.readings })),
          nextStep:
            'NOTHING was added. Ask them these question(s) — short, in their language, giving the readings to choose from — and do not say anything was added. When they answer, call add_to_order again with what they meant (the other part number, or the quantity they confirm, with confirmed: true).',
        });
      }
    }

    // Put in by a search (core/offeredParts), not asked for: no signal of what they took,
    // no second Excel, and a cart with only such parts closes without a word.
    const auto = Boolean(((config && config.configurable) || {}).autoCart);
    const hadCart = Boolean(draftFor(ctx, false));
    const order = draftFor(ctx, true);
    if (!order) return JSON.stringify({ error: 'no conversation to attach a cart to' });
    if (!auto) delete order.fromSearch;
    else if (!hadCart) order.fromSearch = true;
    orders.addLines(order, resolved.filter((r, n) => !(wanted[n] && wanted[n]._replace)));
    const replaced = resolved.filter((r, n) => wanted[n] && wanted[n]._replace);
    if (replaced.length) orders.addLines(order, replaced, { replace: true });
    for (const b of boxed) if (wanted.some((i) => i._replace && pkey(i.partNumber) === pkey(b.partNumber))) b.replacedWhatWasInCart = true;
    if (saidId) addedFor.set(ctx.chatId, { ...(addedFor.get(ctx.chatId) || {}), ...Object.fromEntries(wanted.map((i) => [key(i.partNumber), saidId])) });
    // Parts already in the cart the portal had not answered for: asked again too.
    await orders.recheckUnchecked(order, ctx.customer).catch(() => null);
    try {
      const behavior = require('../../core/behavior');
      if (!auto) for (const i of wanted) behavior.tookPart(ctx.chatId, ctx.phone, i.partNumber);
    } catch (_) {
      /* a record, never a gate */
    }
    // SAID OUTRIGHT (28 Oct, live, TEST group: "Cart mein add kar diya" was
    // refused twice by the reply check — the tool showed the cart but never
    // said it had added anything — and the customer got a generic line).
    const state = JSON.parse(cartState(order));
    return JSON.stringify({ added: wanted.map((i) => ({ partNumber: String(i.partNumber).trim(), qty: Number(i.qty) })), ...(boxed.length ? { boxesAsPieces: boxed } : {}), addedToCart: true, ...state });
  },
  {
    name: 'add_to_order',
    description:
      'Add parts to the cart. Takes exact part numbers with quantities — never a description. ' +
      'check_stock_and_price already puts what is in stock in the cart: use this for what it lists in addThese, for a list they send, and for the answer to a question about a quantity. If they did not say how many, ask them first rather than assuming one. ' +
      'Prices and stock are re-checked as part of adding, so the cart it returns is current. Returns the updated cart — or needsAnswer: a quantity that can be read two ways (part of a longer part number, the price, or unusually large); then NOTHING was added: ask their question and call again. ' +
      'Never split a part number to make a quantity: "0w20_1824" is a part number, not 0w20 x1824.',
    schema: z.object({
      items: z
        .array(z.object({ partNumber: z.string(), qty: z.number().int(), boxes: z.number().int().optional().describe('ONLY when they asked in boxes, cases, cartons or peti: how many boxes. The bot turns it into pieces from the part\'s box size (qty is then ignored).') }))
        .describe('the parts to add, e.g. [{"partNumber":"CTWBSI26P-16 Inch","qty":10}]; "2 peti CT003529" is [{"partNumber":"CT003529","qty":2,"boxes":2}]'),
      confirmed: z.boolean().optional().describe('true ONLY when they have just answered the needsAnswer question and the quantities stand as given'),
    }),
  },
);

// ONE PART OUT, AND ONLY THAT ONE (founder, 18 Dec: "if customer say any specfic part to remove then bot remove only that
// part"). Out of the cart and of the list the summary is made from (core/enquirySession), or the summary brought it back.
// It says what came out: before, a name that fitted nothing returned the same cart and was reported as removed.
function takeOut(partNumber, config) {
  const ctx = contextFrom(config);
  const want = String(partNumber || '').trim();
  const order = draftFor(ctx, false);
  const hits = order ? orders.linesFor(order, want) : [];
  if (orders.severalParts(hits)) {
    return JSON.stringify({ removed: false, askWhich: hits.map((l) => ({ partNo: l.partNo || l.item, name: availability.displayName(l), qty: l.qty })), note: 'NOTHING was removed: more than one part fits. Ask in one line which of these, then call this again with its part number.' });
  }
  const names = [want, ...hits.map((l) => l.partNo || l.item)];
  if (hits.length) orders.removeItem(order, want);
  const buyer = (ctx.customer && ctx.customer.buyerId) || (order && order.portalCustomer && order.portalCustomer.buyerId) || null;
  const off = require('../../core/enquirySession').remove(ctx.chatId, buyer, names);
  if (ctx.chatId) require('../../core/offeredParts').forget(ctx.chatId, names);
  const out = [...new Set([...hits.map((l) => l.partNo || l.item), ...off.map((l) => l.partNo)])];
  const now = JSON.parse(order && order.lines.length ? cartState(order) : NO_CART);
  if (!out.length) return JSON.stringify({ removed: false, notInCart: true, ...now, note: `NOTHING was removed: "${want}" is not in the cart or the list. Say so, and ask for the part number.` });
  return JSON.stringify({ ...now, removed: out, ...(now.cart === 'empty' ? { note: 'That part is out, and nothing is left in the cart.' } : { removedNote: 'Only this part came out; every other part stays.' }) });
}

const changeQuantity = tool(
  async ({ partNumber, qty }, config) => {
    if (Number(qty) === 0) return takeOut(partNumber, config);
    const order = draftFor(contextFrom(config), false);
    if (!order) return NO_CART;
    await orders.setQty(order, String(partNumber || '').trim(), Number(qty));
    return cartState(order);
  },
  {
    name: 'change_quantity',
    description:
      'Change how many of one part is in the cart. Use for "make it 5 instead", "2 hi chahiye". Setting it to zero removes the line. Returns the updated cart.',
    schema: z.object({
      partNumber: z.string().describe('the part number as it appears in the cart'),
      qty: z.number().int().describe('the new quantity; 0 removes it'),
    }),
  },
);

const removeFromOrder = tool(
  async ({ partNumber }, config) => takeOut(partNumber, config),
  {
    name: 'remove_from_order',
    description: 'Take ONE part out of the cart and of the list they asked about; every other part stays. Use for "ye hata do", "3 number hata do", "cancel the brake pads". Say it is removed only for what "removed" lists. Returns the updated cart.',
    schema: z.object({ partNumber: z.string().describe('the part number as it appears in the cart') }),
  },
);

// ---- THE ETA QUESTION FOR A CUSTOMER'S ORDER (founder, 13 Oct: "when
// customer say confirm eta order then agent bot make advance order"; live,
// 918130669783: two parts not in stock, "dono order ker do", "ker do" to the
// advance order — and nothing was booked, because the ETA question was only
// ever opened for staff orders). The same question staff get, sent right
// after the reply; their yes opens the advance order (customerBot.
// answerEtaConsent, or eta_offer "accept"). A staff place_order asks it itself.
function notPunched(order) {
  const real = (order.lines || []).filter((l) => l.source !== 'unidentified' && l.source !== 'unknown');
  return {
    skipped: real.filter((l) => !(Number(l.available) > 0)),
    short: real.filter((l) => Number(l.available) > 0 && Number(l.available) < Number(l.qty)).map((l) => ({ partNo: l.partNo || l.item, item: l.item, asked: Number(l.qty), punched: Number(l.available) })),
  };
}
async function askEta(config, order, left, so) {
  const c = (config && config.configurable) || {};
  if (c.staffPlace || !c.bot || !c.bot.offerEta) return {};
  const asked = await c.bot.offerEta(order, left, so || null, { afterReply: true }).catch(() => null);
  if (asked && asked.consentAsked) {
    return {
      etaQuestionFollows: {
        parts: asked.lines.map((l) => `${l.partNo || l.item} x${l.qty}`),
        note: 'A SEPARATE message right after your reply asks them whether to order these on ETA (haan / nahi). Say in a line that those parts are not in stock now and that question follows. Do not ask it yourself. When they say yes, call eta_offer "accept" — it opens the advance order. Nothing is ordered for them before that.',
      },
    };
  }
  return {};
}

// ---- the slow punch's outcome, sent to the chat when it lands
const SLOW = Symbol('slow');
const SLOW_MS = Math.max(15000, Number(process.env.PUNCH_SLOW_MS) || 45000);
// Portal refusals already sent to the admins: order|reason (once each).
const refusalsTold = new Set();

// The order on the portal made in the last few minutes for this customer, or
// null: a punch that timed out may still have made it (12 Oct, live: 2160).
async function madeAnyway(order, since) {
  const name = (order.portalCustomer && order.portalCustomer.name) || (order.customer && order.customer.name);
  if (!name) return null;
  const portal = require('../../integrations/dealerPortal');
  const r = await portal.recentOrders(name, { limit: 5 }).catch(() => null);
  const rows = Array.isArray(r) ? r : (r && (r.items || r.orders)) || [];
  // The portal writes the time in IST with no zone.
  const at = (o) => Date.parse(String(o.created_at || o.order_date || '').replace(/(\.\d+)?$/, '') + '+05:30') || 0;
  const hit = rows.find((o) => at(o) >= since - 60000 && !/cancel/i.test(String(o.status || o.order_status || '')));
  return hit ? hit.id || hit.order_id : null;
}

async function finishLate(bot, chatId, order, res, err, startedAt) {
  if (!bot || !bot.transport || !chatId) return;
  const t = require('../../core/lang').for(chatId);
  let text;
  if (res && res.soNumber) {
    text = t(`✅ Order placed on the portal — order no. ${res.soNumber}.`, `✅ Order portal pe place ho gaya — order no. ${res.soNumber}.`);
  } else if (res && res.stale) {
    text = t('The order was NOT placed: stock changed while the portal was answering. Please check the cart and confirm again.', 'Order place NAHI hua: portal ke jawab dene tak stock badal gaya. Cart check karke dobara confirm kijiye.');
  } else if (res && (res.blocked || res.loss)) {
    // The late answer goes for approval exactly as a fast one does (26 Nov, ORD-2082: the portal answered loss billing
    // after the slow reply, only "final check" was said, nothing reached Prateek Sir, and a "hi" later dropped it).
    const sent = bot.requestOrderApproval ? await bot.requestOrderApproval(order, res.loss ? { loss: res.loss } : {}).catch((e) => (store.log('agent', `${order.id}: late approval not sent: ` + String((e && e.message) || e).slice(0, 90)), 0)) : 0;
    store.log('agent', `${order.id}: slow punch ended in ${res.loss ? 'loss billing' : 'approval'} — ${sent ? 'sent for approval' : 'NOT sent for approval'}`);
    const staffChat = require('../../core/salesOrder').isSalesPerson(String(chatId).split('@')[0]);
    if (!sent) text = t('⚠️ The order was NOT placed and could not be sent for its check. Please try placing it again.', '⚠️ Order place NAHI hua aur check ke liye bhi nahi ja paya. Order dobara punch kijiye.');
    // Our staff get the loss notice from requestOrderApproval itself (tellAgentLoss / the queued notice).
    else if (res.loss && staffChat) return;
    else text = t('The order has gone for its final check; the order number comes here once it is placed.', 'Order final check ke liye gaya hai; place hote hi order number yahin aayega.');
  } else {
    const found = await madeAnyway(order, startedAt).catch(() => null);
    text = found
      ? t(`The portal took long, but the order is on the portal as no. ${found}. Please do not place it again.`, `Portal ne der lagayi, par order portal pe no. ${found} se ban gaya hai. Dobara place mat kijiye.`)
      : t('⚠️ The dealer portal did not answer, so the order was NOT placed. Please try placing the order again after 5 minutes.', '⚠️ Dealer portal ne jawab nahi diya, isliye order place NAHI hua. 5 minute baad order dobara punch kijiye.');
    store.log('agent', `${order.id}: slow punch ${found ? 'found on the portal as ' + found : 'failed'}: ` + String((err && err.message) || (res && JSON.stringify(res)) || '').slice(0, 90));
  }
  try {
    const id = await bot.transport.sendToChat(chatId, text);
    if (bot.recordOutgoing) bot.recordOutgoing(chatId, id, text);
  } catch (e) {
    store.log('agent', `${order.id}: could not tell ${chatId} how the slow punch ended: ` + String((e && e.message) || e).slice(0, 80));
  }
}

// A CUSTOMER'S OWN ORDER STUCK ON THEIR ACCOUNT (founder, 15 Oct: "customer
// should only get to know about their pending payment and qr not the credit
// limit or any loss billing or any type of msg if their is stucked"). Money
// due: the order is held for it and the QR sent — the gentle reminder.
// Nothing due: a final check, and nothing more.
// WHAT A CUSTOMER'S AGENT MAY SAY OF A HOLD FOR AN OLD DUE: THAT A PAYMENT IS PENDING, NEVER HOW MUCH (founder, 28 Nov:
// "why it give due balnce as i said not to tell customer" — NOIDA BODY PARTS' group heard "Total due ₹72,150.41 …
// ₹37,780 ka cheque … ₹34,370.41 baaki"). No figure is given to the model, so none can be said; our staff, asking
// for a customer, still get them below.
function heldForCustomer(hold) {
  return JSON.stringify({
    placed: false,
    paymentDue: true,
    paymentRequest: hold.req.id,
    qrSent: hold.qrSent,
    ...(hold.chequeAmount > 0 ? { chequeReceived: true } : {}),
    why:
      'Their previous balance is not settled. Give them a GENTLE, warm reminder in their language - thank them for the order first' +
      (hold.chequeAmount > 0 ? ', thank them for the cheque (it has been received)' : '') +
      ', then say politely that an earlier payment is still pending on their account, and that the new order is kept ready and goes ahead the moment the payment is received' +
      (hold.qrSent ? '; the payment QR has been sent to them just now' : '; our team will share how to pay') +
      '. NEVER say any amount — not the due, not a total, not the cheque amount, not what is left; if they ask how much, say our accounts team will share it. Humbly ask them to send the payment screenshot here once paid. Nothing about credit, limits, the portal or any other reason. When they say they have paid, call payment_done. It is NOT placed yet.',
  });
}

// THE SAME HOLD, FOR OUR AGENT: held, the customer has been sent the QR — no amount (core/dueShare, DUE_TO_AGENTS).
function heldForAgent(hold) {
  return JSON.stringify({
    placed: false,
    paymentDue: true,
    paymentRequest: hold.req.id,
    qrSent: hold.qrSent,
    why:
      'NOT placed: the customer has an earlier payment pending, so the order is held until it is paid' +
      (hold.qrSent ? '; the payment reminder and QR have been sent to the customer' : '') +
      '. Tell the agent that in one or two lines and ask them to follow up the payment with the customer. NEVER say any amount — not the due, a total, a cheque sum or what is left; if they ask how much, say the accounts team has it. The order goes ahead by itself once the payment is confirmed.',
  });
}

async function customerStuck(bot, order, ctxNow, blockedBecause = []) {
  const hold = bot && bot.holdForPayment && ctxNow.customer && ctxNow.customer.buyerId ? await bot.holdForPayment(order, ctxNow.customer, { force: true }).catch(() => null) : null;
  if (hold && hold.due && !require('../../core/dueShare').toCustomers()) return heldForCustomer(hold);
  // NOTHING DUE, STILL HELD (founder, 28 Oct, live, "Test whapi 2": ORD-1464
  // was refused by credit control and the chat heard "final check … order
  // number in a minute" three times). Said plainly: NOT placed, and why.
  return JSON.stringify({
    placed: false,
    notPlaced: true,
    orderKept: true,
    ...(blockedBecause.length ? { because: blockedBecause } : {}),
    why: 'The order is NOT placed: their account is on hold for new orders right now. Say plainly, warmly, in their language and in one or two lines, that the order could not be placed yet' + (blockedBecause.length ? ' and why, in simple words from "because" (amounts as given)' : '') + ', that our team has been told, and that the cart is kept so it can be placed once the hold is cleared. NEVER say it is processing, being checked, or that a confirmation or order number is coming.',
  });
}

const confirmOrder = tool(
  async (input, config) => {
    // A message that waited for our person punches nothing (founder, 6 Nov; Samrat Motors, order 3501).
    if (config && config.configurable && config.configurable.message && config.configurable.message._resumed) {
      return JSON.stringify({ placed: false, waitedMessage: true, note: 'Nothing was done: this message waited for our person and is answered late. Ask them once, plainly, whether to place the order.' });
    }
    const order = draftFor(contextFrom(config), false);
    if (!order || !order.lines.length) return NO_CART;
    // A CUSTOMER'S OWN ORDER: DRAFT SO FIRST, PUNCHED ONLY ON "HAAN" (founder,
    // 17 Oct: "do it for customer also as agent same new flow"; core/cartDraft).
    // An agent's order comes through place_order, which has already done this.
    const cartDraft = require('../../core/cartDraft');
    const selfOrder = !((config && config.configurable) || {}).staffPlace;
    const answer = (input && input.answer) || null;
    if (answer !== 'no' && answer !== 'cancel') {
      const ask = cartDraft.askAfterReaction(order, ((config && config.configurable) || {}).message);
      if (ask) return JSON.stringify({ placed: false, asked: true, formSays: ask, note: 'Nothing done: they only reacted, so they are asked once. Say formSays exactly. Their "haan" or a positive reaction next → call this again, the same way.' });
    }
    if (selfOrder) {
      const chatId = contextFrom(config).chatId;
      if (answer === 'cancel') {
        orders.cancel(order);
        cartDraft.clear(chatId);
        store.log('agent', `${chatId}: confirm_order ${order.id} — cart cancelled at the draft, nothing punched`);
        return JSON.stringify({ placed: false, cancelled: true, formSays: cartDraft.TEXT.cancelledCustomer, note: 'Say formSays (in their language if they do not write Hinglish).' });
      }
      if (answer === 'no') {
        const round = cartDraft.no(chatId) || 1;
        return JSON.stringify({ placed: false, draftNo: round, formSays: round <= 1 ? cartDraft.TEXT.whatToChange : cartDraft.TEXT.changeOrCancel, next: 'make the change they ask in the cart, then call confirm_order (no answer) for the new draft; "cancel" → confirm_order answer "cancel"; "badlo" → ask what to change', note: 'Say formSays (in their language if they do not write Hinglish).' });
      }
      // No order while the portal has not answered for a part (22 Oct, live, Ronak).
      {
        const r = await orders.recheckUnchecked(order, contextFrom(config).customer).catch(() => ({ still: orders.unchecked(order).length }));
        if (r.still) {
          store.log('agent', `${chatId}: confirm_order ${order.id} — the portal has not answered for some parts; nothing offered`);
          return JSON.stringify({ placed: false, portalNotAnswering: r.still, formSays: orders.WAIT_TEXT(r.still, false), note: 'Nothing was punched and no draft was made. Send formSays (in their language if they do not write Hinglish); the full cart comes to this chat by itself once the portal answers.' });
        }
      }
    }

    // PAYMENT FIRST (founder, 25 Sep). A customer who still owes Rs 1 or
    // more gets no new order until it is settled: the order is held, the
    // amount and a payment QR go to them, and the accountant confirms it
    // (core/payments). The held order goes on by itself once it is settled.
    const bot = config && config.configurable && config.configurable.bot;
    const ctxNow = contextFrom(config);
    const cfgS = (config && config.configurable) || {};
    const staffAsk = Boolean(cfgS.staffPlace) || (cfgS.phone ? require('../../core/salesOrder').isSalesPerson(cfgS.phone) : false);
    if (bot && bot.holdForPayment && ctxNow.customer && ctxNow.customer.buyerId) {
      const hold = await bot.holdForPayment(order, ctxNow.customer, { checkLimit: true, alsoCustomer: staffAsk }).catch((e) => {
        store.log('agent', 'due check failed: ' + String((e && e.message) || e).slice(0, 90));
        return null;
      });
      // Nothing owed, but bigger than the credit limit (13 Oct, ORD-1195):
      // not punched — the figures, and what they can do.
      // A CUSTOMER ORDERING FOR THEMSELVES, NOTHING DUE, OVER THE LIMIT
      // (founder, 15 Oct: "customer should only get to know about their
      // pending payment and qr not the credit limit ... or any type of msg if
      // their is stucked"): nothing to pay, so nothing is said about it — the
      // order goes to Prateek Sir as a credit exception, quietly.
      if (hold && hold.overCreditLimit && !staffAsk) {
        order.creditHold = { due: 0, room: hold.overCreditLimit };
        order.status = 'awaitingCredit';
        store.save();
        await require('../../core/creditException').ask(bot, { order, reason: 'Customer ordered on WhatsApp; nothing due, but the order is over the credit free (asked automatically).', phone: cfgS.phone || ctxNow.phone, chatId: ctxNow.chatId, name: ctxNow.customer.name }).catch((e) => store.log('agent', `${order.id}: credit exception not asked: ` + String((e && e.message) || e).slice(0, 80)));
        return JSON.stringify({ placed: false, pendingFinalCheck: true, requestId: order.id, why: 'The order is received and goes through one final check by our team before it is placed; the order number comes as soon as it is placed. Thank them warmly and say exactly that. NEVER mention credit, limit, approval or any reason. It is NOT placed yet.' });
      }
      if (hold && hold.overCreditLimit) {
        const r = hold.overCreditLimit;
        const rs = (v) => (v == null ? null : 'Rs.' + Math.round(Number(v)).toLocaleString('en-IN'));
        // AN AGENT'S ORDER OVER THE LIMIT: the agent hears the figures; the
        // customer is not told (founder, 15 Oct: only a pending payment and its
        // QR ever reach a customer).
        return JSON.stringify({
          placed: false,
          overCreditLimit: { orderValue: rs(r.orderValue), creditFree: rs(r.available), overBy: rs(Math.max(0, Number(r.orderValue) - Number(r.available))) },
          why: 'NOT placed: the order is bigger than the credit this customer has free. Say it humbly with these figures — order value, credit free, how much it is over. They can pay something in advance or make the order smaller; if they cannot but still want it, ask_credit_exception (Prateek Sir decides). Nothing was sent for approval.',
        });
      }
      // A cheque is in but does not cover it all (founder, 29 Sep): the
      // total, the cheque and what is still to pay, all three said.
      // The figures go to the model only where core/dueShare allows: a customer with DUE_TO_CUSTOMERS=on, an agent with
      // DUE_TO_AGENTS=on (founder, 28 Nov: "only stop sharing due balnce to customer and agent from everywhere").
      if (hold && !staffAsk && !hold.overCreditLimit && !require('../../core/dueShare').toCustomers()) return heldForCustomer(hold);
      if (hold && staffAsk && !hold.overCreditLimit && !require('../../core/dueShare').toAgents()) return heldForAgent(hold);
      if (hold && hold.chequeAmount > 0) {
        return JSON.stringify({
          placed: false,
          paymentDue: true,
          totalDue: 'Rs.' + hold.owed,
          chequeReceived: 'Rs.' + hold.chequeAmount,
          cheques: hold.cheques.map((c) => ({ number: c.number, amount: 'Rs.' + c.amount, date: c.date, status: c.status })),
          stillToPay: 'Rs.' + hold.due,
          paymentRequest: hold.req.id,
          qrSent: hold.qrSent,
          why:
            'Their cheque has been received and counted, but it does not cover everything they owe. Tell them, in their language, all three: the total due (' + ('Rs.' + hold.owed) + '), the cheque received (' + ('Rs.' + hold.chequeAmount) + ', with its number and date), and the amount still to pay (' + ('Rs.' + hold.due) + '). The new order is kept and goes ahead once that remaining amount is paid and confirmed' +
            (hold.qrSent ? '; a payment QR for the remaining amount has been sent to them just now' : '; our team will share how to pay') +
            '. Humbly ask them to send the payment screenshot here once paid. When they say they have paid, call payment_done. It is NOT placed and NOT sent for approval yet.',
        });
      }
      // OVER THE CREDIT STILL FREE (founder, 10 Oct): ask humbly for the due or
      // at least the amount over; if they cannot pay and still want it,
      // ask_credit_exception takes it to Prateek Sir.
      // A customer hears the due and the QR only (the plain reminder below).
      // ADVANCE-ONLY, usually no agent mapped (core/creditBlock): our staff hear
      // that paying the due will not be enough. A customer hears the due and the QR only.
      if (hold && hold.room && hold.room.why === 'advance' && staffAsk) {
        return JSON.stringify({
          placed: false,
          paymentDue: true,
          amountDue: 'Rs.' + hold.due,
          orderId: order.id,
          paymentRequest: hold.req.id,
          qrSent: hold.qrSent,
          advanceOnly: require('../../core/payments').roomText(hold.room, require('../../core/lang').for(ctxNow.chatId)),
          why: 'NOT placed. Tell them both, in a few words: ' + ('Rs.' + hold.due) + ' is due, and "advanceOnly" exactly — paying the due alone will not get this order through. It is NOT placed.',
        });
      }
      if (hold && hold.room && hold.room.why === 'limit' && staffAsk) {
        const r = hold.room;
        return JSON.stringify({
          placed: false,
          paymentDue: true,
          overCreditLimit: true,
          amountDue: 'Rs.' + hold.due,
          creditFree: 'Rs.' + Math.max(0, r.available),
          orderValue: 'Rs.' + r.orderValue,
          overBy: 'Rs.' + r.excess,
          orderId: order.id,
          paymentRequest: hold.req.id,
          qrSent: hold.qrSent,
          why:
            'The order is more than the credit still free. Very humbly, in their language: thank them, say the order is ' + ('Rs.' + r.orderValue) + ' and ' + ('Rs.' + Math.max(0, r.available)) + ' of credit is free, so it is ' + ('Rs.' + r.excess) + ' over; we are sorry we cannot go ahead on credit as it is — kindly pay the due ' + ('Rs.' + hold.due) + ', or at least ' + ('Rs.' + r.excess) + ', and it goes ahead at once' +
            (hold.qrSent ? ' (the payment QR has been sent)' : '') +
            '. If they then say they cannot pay but still want the order, call ask_credit_exception with what they said. It is NOT placed.',
        });
      }
      if (hold) {
        return JSON.stringify({
          placed: false,
          paymentDue: true,
          amountDue: 'Rs.' + hold.due,
          paymentRequest: hold.req.id,
          qrSent: hold.qrSent,
          why:
            'Their previous balance is not settled. Give them a GENTLE, warm reminder in their language - thank them for the order first, then say politely that ' + ('Rs.' + hold.due) + ' from earlier is still pending on their account, and that the new order is kept ready and goes ahead the moment the payment is received' +
            (hold.qrSent ? '; the payment QR has been sent to them just now' : '; our team will share how to pay') +
            '. Humbly ask them to send the payment screenshot here once paid. Never sound like a demand or a refusal. When they say they have paid, call payment_done. It is NOT placed yet.',
        });
      }
    }

    // ORDERED THIS RECENTLY? A customer is asked here, once, before the draft; our staff
    // in place_order, told who (core/repeatOrder).
    // ALREADY ORDERED: OUT OF THE CART, and they are told where it is (founder, 7 Nov; core/repeatOrder.dropRepeats).
    if (selfOrder && !staffAsk && !cartDraft.agreed(order)) {
      const gone = await require('../../core/repeatOrder').dropRepeats(order, ctxNow.chatId, require('../../core/lang').for(ctxNow.chatId)).catch(() => null);
      if (gone && bot && bot.transport && ctxNow.chatId) {
        const id = await bot.transport.sendToChat(ctxNow.chatId, gone.text).catch(() => null);
        if (bot.recordOutgoing) bot.recordOutgoing(ctxNow.chatId, id, gone.text);
      }
      if (gone && gone.empty) {
        order.status = 'cancelled';
        order.cancelledWhy = 'every part already in a recent order';
        store.save();
        cartDraft.clear(ctxNow.chatId);
        return JSON.stringify({ placed: false, cartEmpty: true, alreadySaid: true, note: 'Every part of the cart is already in one of their recent orders, so the cart is closed and NOTHING is punched. They have ALREADY been told, by a message sent just now: say nothing more about it.' });
      }
    }
    if (selfOrder && !staffAsk && !cartDraft.agreed(order)) {
      const again = await require('../../core/repeatOrder').question(order, require('../../core/lang').for(ctxNow.chatId)).catch(() => null);
      if (again) return JSON.stringify({ placed: false, repeatAsked: true, formSays: again, note: 'NOTHING is punched. Send formSays exactly. Their "haan" -> confirm_order answer "yes" (the draft SO comes next); "nahi" is a cancel (founder, 6 Nov) -> confirm_order answer "cancel"; a change they name instead -> make it in the cart.' });
    }

    // Nothing owed and nothing held: the draft SO of this cart first, and the
    // punch only on their "haan" to that same cart.
    // Kalra Motors' group (core/cartDraft.directPunch): no draft — their message goes straight to the punch check.
    // THEIR YES TO A "YOU USUALLY BUY THIS" PITCH (founder, 14 Dec: "if send nudge customer reply bot should proceed and
    // punch on their yes"; agent/tools/repeatOffer, a cart of only the pitched parts): the same — no draft first.
    const pitchYes = Boolean(((config && config.configurable) || {}).pitchYes);
    if (selfOrder && !cartDraft.agreed(order) && !cartDraft.directPunch(ctxNow.chatId) && !pitchYes && (answer !== 'yes' || !cartDraft.seen(ctxNow.chatId, order))) {
      const d = await cartDraft.send(bot, ctxNow.chatId, order, { customer: ctxNow.customer });
      if (d.empty && (await cartDraft.offerAdvance(bot, ctxNow.chatId, order)))
        return JSON.stringify({ placed: false, draftSent: false, advanceAsked: true, formSays: cartDraft.TEXT.advanceAsked, note: 'No part of the cart is in stock, so no SO. The "advance order?" question goes as its own message right after your reply. Say formSays (in their language if they do not write Hinglish); add nothing about the parts.' });
      if (d.empty) return JSON.stringify({ placed: false, draftSent: false, formSays: cartDraft.TEXT.empty, note: 'Nothing in the cart is confirmed in stock: no draft SO. Say formSays (in their language if they do not write Hinglish).' });
      return JSON.stringify({
        placed: false,
        draftSent: d.sent,
        formSays: d.sent ? cartDraft.TEXT.draftAbove : d.lines.map((l, i) => `${i + 1}. ${l.partNo} × ${l.qty}`).join('\n') + '\n\n' + cartDraft.TEXT.inWords(d.again),
        note: 'NOTHING is punched yet — this is only the draft SO. Say formSays (in their language if they do not write Hinglish). Their "haan" → confirm_order answer "yes" (punches and confirms); "nahi" → answer "no"; "cancel" → answer "cancel".',
      });
    }

    // THE DRAFT WENT AFTER THEIR MESSAGE (founder, 16 Nov; core/cartDraft.answeredAfter): that message is not its yes.
    if (selfOrder && !cartDraft.agreed(order) && !pitchYes && !cartDraft.answeredAfter(ctxNow.chatId, ((config && config.configurable) || {}).message)) {
      store.log('tools', `${ctxNow.chatId}: confirm_order ${order.id} — their message came before the draft SO; not taken as its yes, nothing punched`);
      return JSON.stringify({ placed: false, draftSent: true, formSays: cartDraft.TEXT.draftAbove, note: 'NOTHING is punched. The draft SO went out just now, after their last message, so that message is NOT their answer to the draft. Say formSays (in their language if they do not write Hinglish) and wait for their reply; do not call confirm_order again this turn.' });
    }
    // THE PUNCH CHECK (founder, 13 Nov; core/punchCheck): their own words to the draft, read again on their own.
    if (selfOrder && !cartDraft.agreed(order)) {
      const pc = await require('../../core/punchCheck').check({ message: ((config && config.configurable) || {}).message, order, customerName: ctxNow.customer && ctxNow.customer.name, chatId: ctxNow.chatId });
      if (!pc.go) return require('../../core/punchCheck').notGoNote(pc, 'confirm_order');
    }
    if (selfOrder) cartDraft.agree(order);

    // The number this order came from, kept on it: an agent with his own
    // portal login is punched on that login (dealerPortal.punchIdentity).
    if (ctxNow.phone && order.punchedBy !== ctxNow.phone) {
      order.punchedBy = ctxNow.phone;
      require('../../core/salesAgents').stampOrder(order);
      store.save();
    }

    let res;
    // A SLOW PORTAL (founder, 12 Oct): the punch may take up to 5 minutes, and
    // a chat turn cannot wait that long. Past SLOW_MS the chat is answered
    // ("being placed, the number comes here") and the punch finishes on its
    // own; its outcome is then sent to this chat (finishLate).
    const startedAt = Date.now();
    const punching = orders.confirm(order);
    try {
      res = await Promise.race([punching, new Promise((r) => setTimeout(() => r(SLOW), SLOW_MS))]);
    } catch (e) {
      store.log('agent', 'confirm failed: ' + String((e && e.message) || e).slice(0, 90));
      // THE PORTAL IS DOWN (founder, 15 Oct): the order waits in the queue and
      // is placed by itself when the portal answers; the number comes here.
      if (e && e.portalDown) {
        const pq = require('../../core/portalQueue');
        const item = { kind: 'orderPunch', key: 'order:' + order.id, chatId: ctxNow.chatId, label: order.id, data: { orderId: order.id } };
        pq.add(item);
        // OUT OF THE CART, INTO THE QUEUE (founder, 29 Oct: "while waiting for
        // order confirm from dealer portal bot save its order in queue and
        // after that agent can send hii and work on new customer"). Agreed and
        // waiting for the portal, it is no longer the chat's cart: a "hi" does
        // not drop it, the next customer gets a cart of their own, and the
        // queue places it by itself.
        order.status = 'queued';
        order.queuedAt = new Date().toISOString();
        store.save();
        require('../../core/cartDraft').clear(ctxNow.chatId);
        // THE CONFIRMATION IS SENT, NOT LEFT TO THE MODEL'S WORDING (founder,
        // 29 Oct: "bot always send confirmation msg even dealer portal down"):
        // a fixed message, by code, that the order is saved and the number
        // follows. A customer never hears of the portal.
        const staffChat = ctxNow.chatId ? require('../../core/salesOrder').isSalesPerson(String(ctxNow.chatId).split('@')[0]) : false;
        const who = (order.portalCustomer && order.portalCustomer.name) || '';
        const saved = staffChat
          ? `⏳ ${order.id}${who ? ' — ' + who : ''}: order save ho gaya. Dealer Portal abhi jawab nahi de raha — portal wapas aate hi order khud place hoga aur order number (ya na hone ki wajah) yahin aayega. Dobara place mat kijiye.\nAap "hi" bhej kar agle customer ka kaam shuru kar sakte hain — ye order queue mein rahega.`
          : `⏳ Aapka order save ho gaya hai. Thodi der mein place hoga — order number yahin bhej denge.`;
        const told = bot && bot.transport && ctxNow.chatId ? await pq.say(bot, { ...item, important: true }, saved).catch(() => false) : false;
        if (told) return JSON.stringify({ placed: false, queued: true, orderId: order.id, alreadyTold: true, note: 'They have ALREADY been sent the message that the order is saved and will be placed by itself, with its number (or the reason it could not be) to follow here. Say nothing more about this order: reply exactly (no reply). Do not place it again.' });
        return JSON.stringify({ placed: false, queued: true, orderId: order.id, why: 'The Dealer Portal is not answering right now. The order is saved and will be placed by itself as soon as the portal is back — the order number comes in this chat then. Say exactly that in one or two lines; never mention an error, a code or a server. Do not place it again.' });
      }
      // THE PORTAL BROKE ON IT (founder, 6 Nov; live, ORD-1694: HTTP 500 "Internal Server Error", told to Krishna as
      // it was, and nobody came back to it). A 5xx is the portal failing, not saying no: the cart is kept, the admins
      // told once in plain words, and once the portal answers the chat is asked whether to punch it (core/punchAsk).
      if (require('../../core/punchAsk').portalBroke(e)) {
        const cfgB = (config && config.configurable) || {};
        const botB = cfgB.bot;
        const askerB = cfgB.phone || ctxNow.phone || null;
        const staffB = askerB ? require('../../core/salesOrder').isSalesPerson(askerB) : false;
        const pcB = order.portalCustomer || {};
        const keyB = order.id + '|broke';
        if (!refusalsTold.has(keyB)) {
          refusalsTold.add(keyB);
          const noteB = `⚠️ *${order.id}* — ${pcB.name || 'customer'}${pcB.buyerId ? ' (account ' + pcB.buyerId + ')' : ''}${askerB ? ', by +' + askerB : ''}\nDealer Portal punch karte waqt fail ho gaya (portal ki taraf se kharabi, refusal nahi). Order punch nahi hua, cart save hai. Portal theek hote hi agent se poocha jayega.`;
          for (const p of require('../../config').adminNumbers || []) {
            if (botB && botB.transport) await botB.transport.sendText(p, noteB).catch(() => null);
          }
        }
        order.portalBrokeAt = Date.now();
        store.save();
        require('../../core/punchAsk').note(order, ctxNow.chatId);
        return JSON.stringify({
          placed: false,
          orderKept: true,
          portalNotWorking: true,
          why: staffB
            ? 'NOT placed: the Dealer Portal is not working right now — it failed on this order, it did not refuse it. The cart is kept. Say in one or two plain lines: the portal is not working this minute, the order is saved, and as soon as the portal works they will be asked here whether to punch it. NEVER give the portal\'s words, an error, or a code.'
            : 'The order is not placed yet: our system is having a problem this minute. The cart is kept, and as soon as it works they will be asked here whether to place it. Say that warmly in one or two lines. NEVER give an error or a code.',
        });
      }
      // THE PORTAL'S OWN REASON, SAID AS IT IS (13 Oct, live: Friends Motors
      // "Customer dealer mapping is ambiguous", Acko "no Odoo state" — the
      // agents heard "technical dikkat" and "Prateek Sir ko bhej raha hoon",
      // which nobody had). The admins are told once per order and reason.
      const d = e && e.body && (e.body.detail !== undefined ? e.body.detail : e.body);
      const said = String((d && (d.message || d.detail)) || (typeof d === 'string' ? d : '') || (e && e.message) || '').slice(0, 300);
      if (!said) return JSON.stringify({ placed: false, error: 'the order could not be placed', askAPerson: true });
      const cfgC = (config && config.configurable) || {};
      const asker = cfgC.phone || ctxNow.phone || null;
      const staff = asker ? require('../../core/salesOrder').isSalesPerson(asker) : false;
      // LOSS BILLING THE PORTAL FOUND (13 Oct, live: Alam's ORD-1201 passed
      // our check, the portal refused it LOSS_BILLING_DETECTED, and he heard
      // only "Loss Billing detected" — nothing went for approval, nothing
      // showed as loss billing). It goes the loss way now: the portal's
      // approval request (or Prateek Sir), and the parts named.
      if (e && e.code === 'LOSS_BILLING_DETECTED') {
        const lp = require('../../core/lossPortal');
        const lb = require('../../core/lossBilling');
        const loss = lp.lossFromRefusal(order, e);
        const bot = cfgC.bot;
        let by;
        try {
          by = staff ? require('../../core/staffDirectory').whoIsSync(asker).name || '+' + asker : undefined;
        } catch (_) {
          by = staff ? '+' + asker : undefined;
        }
        const sentL = loss && bot && bot.requestOrderApproval ? await bot.requestOrderApproval(order, { loss, ...(by ? { by } : {}), refusal: e }).catch(() => 0) : 0;
        const where = order.lossPortalPlaced ? 'placed' : order.status === 'lossQueued' ? null : order.status === 'lossPortal' ? `the Dealer Portal for loss billing approval${order.lossPortal && order.lossPortal.requestNumber ? ' (' + order.lossPortal.requestNumber + ')' : ''}` : sentL ? 'Prateek Sir for loss billing approval' : null;
        if (order.lossPortalPlaced && order.soNumber) return JSON.stringify({ placed: true, orderNumber: order.soNumber });
        return JSON.stringify({
          placed: false,
          lossBilling: true,
          lossParts: loss ? lb.agentRows(loss) : [],
          sentFor: where,
          ...(order.status === 'lossQueued' ? { noRequestYet: true } : {}),
          why: staff && order.status === 'lossQueued'
            ? 'Loss billing: this order sells ' + (require('../../core/lossBilling').belowCost(loss) ? 'below our cost' : 'under the minimum margin (no loss on cost — never call it a loss)') + ' and is NOT punched, and NO approval request exists yet — the Dealer Portal has not taken it; the bot sends it again by itself and the request number comes to this chat once it is made. A separate message says so too. Say only that, in one line — never that it went, was sent or "chala gaya" to anyone, and never give a request number.'
            : staff && !where
            ? 'Loss billing: this order sells ' + (require('../../core/lossBilling').belowCost(loss) ? 'below our cost' : 'under the minimum margin (no loss on cost — never call it a loss)') + ' and is NOT punched, and it could not be sent for approval — the admins have it. Tell them WHICH parts cause it, each as in lossParts, and that they may lower the discount on those parts (reduce_discount) and confirm again. Never call it a technical issue.'
            : staff
            ? `Loss billing: this order sells ${require('../../core/lossBilling').belowCost(loss) ? 'below our cost' : 'under the minimum margin (no loss on cost — never call it a loss)'} and is NOT punched. A separate message follows your reply by itself, naming the parts and that the Finance Department is being asked — say only, in one line, "${require('../../core/lossBilling').partLine(loss).hi}, details aa rahi hain"; do not list the parts yourself, and do not say "loss billing", the portal or any name. Never call it a technical issue or a "final check by the team".`
            : 'The order is received and goes through one final check by our team before it is placed; the order number comes as soon as it is placed. Thank them and say exactly that. NEVER mention cost, margin or loss. It is NOT placed yet.',
        });
      }
      // CREDIT CONTROL: the portal's own reason, in plain words (core/creditBlock;
      // 13 Oct, live: ORD-1220 — a cheque dated past the collection window).
      const blockedBecause = /credit control/i.test(said) ? await require('../../core/creditBlock').why((order.portalCustomer || {}).buyerId, (order.lines || []).reduce((s, l) => s + (Number(l.rate) || Number(l.price) || 0) * Math.min(Number(l.qty) || 0, Number(l.available) || Number(l.qty) || 0), 0)) : [];
      // THE PORTAL'S REFUSAL IN PLAIN WORDS, to our staff and to the admins alike (founder, 10 Nov; live, Rahul Sinha,
      // Goel Auto Spares, ORD-1737: "Customer dealer mapping is ambiguous for account_id=182, odoo_partner_id=1651.
      // Correct the active dealer mapping and retry." went to him as it came). The portal's words stay in the log.
      const plain = require('../../core/portalWhy').portalWhy(said);
      store.log('agent', `${order.id}: the portal refused it — ${said.slice(0, 200)}`);
      const key = order.id + '|' + said.slice(0, 80);
      let adminsTold = refusalsTold.has(key);
      if (!refusalsTold.has(key)) {
        refusalsTold.add(key);
        const bot = cfgC.bot;
        const pcN = order.portalCustomer || {};
        const note = `⚠️ *Portal ne order ${order.id} nahi liya* — ${pcN.name || 'customer'}${pcN.buyerId ? ' (account ' + pcN.buyerId + ')' : ''}${asker ? ', by +' + asker : ''}\nKyun: ${plain.hi}${blockedBecause.length ? '\nWhy: ' + blockedBecause.join('\nWhy: ') : ''}\nOrder punch nahi hua. Portal par theek karwa dijiye; cart rakha hua hai — agent theek hone ke baad dobara confirm kar sakta hai.`;
        for (const p of require('../../config').adminNumbers || []) {
          if (bot && bot.transport && (await bot.transport.sendText(p, note).catch(() => null))) adminsTold = true;
        }
      }
      // A customer's own order: the due and its QR if credit control stopped it,
      // otherwise a final check — never the portal's words (founder, 15 Oct).
      if (!staff) {
        if (/credit control/i.test(said)) return customerStuck(cfgC.bot, order, ctxNow, blockedBecause);
        return JSON.stringify({ placed: false, notPlaced: true, orderKept: true, why: 'The order is NOT placed: something on their account needs our team first, and our team has been told. Say that plainly and warmly in one or two lines, and that the cart is kept. NEVER say it is processing, being checked, or that a confirmation or order number is coming. No portal words.' });
      }
      return JSON.stringify({
        placed: false,
        portalRefused: true,
        reason: plain.hi,
        reasonEnglish: plain.en,
        adminsTold,
        ...(blockedBecause.length ? { blockedBecause } : {}),
        orderKept: true,
        why: staff && blockedBecause.length
          ? 'NOT placed: the Dealer Portal\'s credit control blocks this customer. Tell them WHY in plain words from blockedBecause (amounts and dates as given) and what clears it — e.g. payment of the due, or an earlier-dated cheque. The cart is kept, so they confirm again once it is cleared; if the customer cannot clear it but needs the order, ask_credit_exception (Prateek Sir decides). Never call it a technical issue.'
          : staff
          ? `The dealer portal refused the order and placed nothing. Tell them why in exactly these plain words: "${plain.hi}" (in English: "${plain.en}") — never the portal's own words, codes, ids or English error. Then that ${adminsTold ? 'the admins have been told and ' : ''}the cart is kept, so they can confirm again once it is fixed. Never call it a technical issue, never say someone is checking.`
          : 'The order could not be placed this minute because something on the customer\'s account needs our team; our team has been told and the cart is kept. Say that warmly in one or two lines, without the portal\'s words. It is NOT placed.',
      });
    }
    if (res === SLOW) {
      const bot = config && config.configurable && config.configurable.bot;
      punching.then((r) => finishLate(bot, ctxNow.chatId, order, r, null, startedAt), (e) => finishLate(bot, ctxNow.chatId, order, null, e, startedAt));
      store.log('agent', `${order.id}: the portal is slow — the punch goes on, its outcome will be sent to ${ctxNow.chatId}`);
      return JSON.stringify({
        placed: false,
        stillPlacing: true,
        why: 'The dealer portal is slow to answer; the order is still being placed. Tell them in one line that the portal is slow, the order is going through, and the order number will come in this chat in a few minutes — if it has not come in 5 minutes, they should try placing it again. It is NOT placed yet; do not place it again now.',
      });
    }

    if (res && res.busy) return JSON.stringify({ placed: false, why: 'this order is already being placed — say nothing further about it' });
    // A number the portal has no account for: there is nobody to bill.
    if (res && res.noCustomer) {
      return JSON.stringify({ placed: false, why: 'this number has no account on our system, so the order cannot be placed - not on any other account either, whatever GST number or shop name they gave. Tell them in a line, and offer to open THEIR OWN account (account_form "start").' });
    }
    // Placing is switched off: the order goes to the Sales Head, and his
    // "OK ORD-…" places it on the portal (customerBot.decideOrder). 25 Sep,
    // live: this used to be handed to a person as a question, he answered
    // "Allow", nothing was placed, and the customer was told it had been.
    if (res && res.blocked) {
      const bot = config && config.configurable && config.configurable.bot;
      const sent = bot && bot.requestOrderApproval ? await bot.requestOrderApproval(order).catch(() => 0) : 0;
      if (!sent) return JSON.stringify({ placed: false, why: 'the order could not be sent for approval', askAPerson: true });
      return JSON.stringify({
        placed: false,
        sentForApproval: true,
        requestId: order.id,
        ...chequeFacts(order),
        why: require('../../config').dealerPortal.selfConfirm
          ? 'the full order (parts, names, quantities, prices, total) has just been sent to them to check; when they reply OK it is punched and they get the dealer portal order number. Say in one line that it is above for them to confirm with OK — it is NOT placed yet.'
          : 'orders are placed once the Sales Head approves them. It has gone to him; the customer will get the portal order number when he does. Say exactly that — it is NOT placed yet.',
      });
    }
    // LOSS BILLING (founder, 30 Sep): below our cost, so it waits for Prateek
    // Sir's OK before it is punched. Cost, margin and loss are ours alone.
    if (res && res.loss) {
      const sent = bot && bot.requestOrderApproval ? await bot.requestOrderApproval(order, { loss: res.loss }).catch(() => 0) : 0;
      // The portal's CREDIT CONTROL blocks it (13 Oct, ORD-1195): the credit
      // position, and what they can do — not a final check.
      const cb = order.creditBlocked;
      if (!sent && cb && Date.now() - cb.at < 5 * 60 * 1000 && !staffAsk) return customerStuck(bot, order, ctxNow);
      if (!sent && cb && Date.now() - cb.at < 5 * 60 * 1000) {
        const rs = (v) => (v == null ? null : 'Rs.' + Math.round(Number(v)).toLocaleString('en-IN'));
        return JSON.stringify({
          placed: false,
          overCreditLimit: { orderValue: rs(cb.orderValue), creditFree: rs(cb.free), overBy: cb.free != null ? rs(Math.max(0, cb.orderValue - Number(cb.free))) : null, overdue: Number(cb.overdue) > 0 ? rs(cb.overdue) : null, portalReasons: cb.reasons },
          why: 'NOT placed: the Dealer Portal\'s credit control blocks this order for this customer. Say it humbly with these figures — order value, credit free, how much it is over (and any overdue). Ask them to pay the due, or make the order smaller. If they cannot pay but still want it, ask_credit_exception (Prateek Sir decides). Nothing was sent for approval.',
        });
      }
      if (!sent) return JSON.stringify({ placed: false, why: 'the order could not be sent for its final check', askAPerson: true });
      // The Dealer Portal saw no loss and placed it (core/lossPortal).
      if (order.lossPortalPlaced && order.soNumber) return JSON.stringify({ placed: true, orderNumber: order.soNumber });
      // OUR STAFF ARE TOLD WHAT IT IS (14 Oct, founder, of Surender's ORD-1195:
      // "why you send msg like i will confirm from team") — loss billing, the
      // parts that cause it, and where it went. Only a customer hears of a
      // final check.
      const askerL = ((config && config.configurable) || {}).phone || null;
      if (askerL && require('../../core/salesOrder').isSalesPerson(askerL)) {
        const where = order.status === 'lossPortal' ? `the Dealer Portal for loss billing approval${order.lossPortal && order.lossPortal.requestNumber ? ' (' + order.lossPortal.requestNumber + ')' : ''}` : order.status === 'lossQueued' ? null : 'Prateek Sir for loss billing approval';
        if (order.status === 'lossQueued') return JSON.stringify({ placed: false, lossBilling: true, noRequestYet: true, lossParts: require('../../core/lossBilling').agentRows(res.loss), why: 'Loss billing: this order sells ' + (require('../../core/lossBilling').belowCost(res.loss) ? 'below our cost' : 'under the minimum margin (no loss on cost — never call it a loss)') + ' and is NOT punched, and NO approval request exists yet — the Dealer Portal has not taken it; the bot sends it again by itself and the request number comes to this chat once it is made. A separate message says so too. Say only that, in one line — never that it went, was sent or "chala gaya" to anyone, and never give a request number.' });
        return JSON.stringify({
          placed: false,
          lossBilling: true,
          ...(order.lossPortal && order.lossPortal.requestNumber ? { lossRequest: order.lossPortal.requestNumber } : {}),
          lossParts: require('../../core/lossBilling').agentRows(res.loss),
          sentFor: where,
          why: `Loss billing: this order sells ${require('../../core/lossBilling').belowCost(res.loss) ? 'below our cost' : 'under the minimum margin (no loss on cost — never call it a loss)'} and is NOT punched. A separate message follows your reply by itself, naming the parts and that the Finance Department is being asked — say only, in one line, "${require('../../core/lossBilling').partLine(res.loss).hi}, details aa rahi hain"; do not list the parts yourself, and do not say "loss billing", the portal or any name. Never call it a technical issue or a "final check by the team".`,
        });
      }
      return JSON.stringify({
        placed: false,
        pendingFinalCheck: true,
        requestId: order.id,
        why: 'the order is received and goes through one final check by our team before it is placed; the customer gets the order number as soon as it is placed. Thank them warmly and say exactly that. NEVER mention cost, margin, loss or approval of pricing - that is internal. It is NOT placed yet.',
      });
    }
    // Nothing in the cart is in stock, and only stock is punched (founder,
    // 14 Sep). No order exists: never let this read as placed.
    if (res && res.nothingInStock) {
      const eta = await askEta(config, order, { skipped: order.lines.filter((l) => l.source !== 'unidentified' && l.source !== 'unknown'), short: [] }, null);
      return JSON.stringify({
        placed: false,
        why: 'nothing in the cart is in stock, so no order was placed on the portal. They are on order; say when they can come.',
        ...eta,
      });
    }
    // Quantities moved between the quote and the yes. NOTHING was ordered.
    if (res && res.stale) {
      return JSON.stringify({
        placed: false,
        why: 'stock changed since you quoted — show these new figures and ask them to confirm again',
        cart: JSON.parse(cartState(order)),
      });
    }
    // What was not punched (not in stock, or short): the ETA question follows.
    const left = notPunched(order);
    const eta = left.skipped.length || left.short.length ? await askEta(config, order, left, res && res.soNumber) : {};
    // "Haan" to the draft: confirmed in the same step, the confirmed SO follows.
    const ap = selfOrder && res && res.soNumber ? await cartDraft.afterPunch(bot, ctxNow.chatId, order, res.soNumber, { who: (ctxNow.customer && ctxNow.customer.name) || '', customer: true, phone: ctxNow.phone }) : null;
    return JSON.stringify({ placed: true, orderNumber: res && res.soNumber, backordered: (res && res.backordered) || null, ...(ap ? { confirmed: ap.confirmed, formSays: ap.formSays } : {}), ...chequeFacts(order), ...eta });
  },
  {
    name: 'confirm_order',
    description:
      'Place the order that is in the cart. A positive reaction on your question counts as their yes: call it the same way, it asks them once first. Call it (no answer) only after the customer has clearly said yes to the cart you showed them — not on "ok", not on a part number, and never on your own initiative: it first sends the DRAFT SO PDF of the cart, nothing punched, and asks "Sahi hai? (haan / nahi)". Their reply to the draft: haan → answer "yes" (punches and confirms; CANNOT BE UNDONE); nahi → answer "no" (asks what to change; change the cart, then call again with no answer for a new draft); cancel → answer "cancel". ' +
      'If it comes back placed:false with "stale", the stock moved and nothing was ordered: show the new figures and wait for a fresh yes.',
    schema: z.object({ answer: z.enum(['yes', 'no', 'cancel']).optional().describe('Their reply to the draft SO: yes = haan, no = nahi, cancel = cancel. Leave out to send the draft.') }),
  },
);

// A due that Odoo still shows but their cheque covers (customerBot
// holdForPayment sets it): said with the news, so they know it was counted.
function chequeFacts(order) {
  const c = order && order.chequeCovered;
  if (!c) return {};
  return {
    dueCoveredByCheque: { totalDue: 'Rs.' + c.owed, chequeReceived: 'Rs.' + c.chequeAmount, stillToPay: 'Rs.0' },
    chequeNote: 'Their cheque covers what they owed, so the order went ahead: mention it in a line (total due, cheque received, nothing left to pay).',
  };
}

// THE ORDERS OF THIS CHAT WAITING ON SOMETHING: not punched, so still theirs to cancel (founder,
// 3 Nov, Seema Pandey, ORD-1629: in loss approval it had left the cart, so "cancle kar dgye"
// cancelled nothing, the reply said it had, and an approval would have made the order).
const CANCEL_BY_ITSELF_MS = 24 * 60 * 60 * 1000;
function heldOrders(ctx) {
  const held = require('../../core/repeatOrder').HELD;
  const buyer = Number(ctx.customer && ctx.customer.buyerId) || 0;
  return store.orders().filter((o) => o && o.chatId === ctx.chatId && held.has(o.status) && (!buyer || Number(o.portalCustomer && o.portalCustomer.buyerId) === buyer));
}
const heldRow = (o) => ({ orderId: o.id, customer: (o.portalCustomer && o.portalCustomer.name) || null, parts: (o.lines || []).length, placedAt: o.createdAt });

const NEW_CART = 'The cart is clean. The next part they send starts a NEW cart with only that part: never add, show or count the parts from before the cancel, unless they ask for them again.';
const STILL_WAITING = 'These orders are still waiting, not cancelled: say so in a line and ask if they want them cancelled too (cancel_order with its orderId).';

const cancelOrder = tool(
  async ({ orderId }, config) => {
    const ctx = contextFrom(config);
    const wanted = String(orderId || '').trim().toUpperCase();
    const order = draftFor(ctx, false);
    const held = heldOrders(ctx);
    // NO CART YET, ONLY PARTS ASKED ABOUT (founder, 18 Dec): those are what they cancel, unless an order was placed for
    // approval after them.
    if (!order && !wanted) {
      const buyer = (ctx.customer && ctx.customer.buyerId) || null;
      const es = require('../../core/enquirySession');
      const s = es.sessionFor(ctx.chatId, ctx.customer) || es.openFor(ctx.chatId);
      const askedAt = Math.max(0, ...((s && s.lines) || []).filter((l) => l.state === 'open').map((l) => Date.parse(l.at) || 0));
      const job = require('../../core/listJob').checking(ctx.chatId);
      if ((askedAt || job) && (job || !held.some((o) => (Date.parse(o.createdAt) || 0) > askedAt))) {
        const gone = require('../../core/cartClear').clear(ctx.chatId, buyer);
        if (gone.cleared) {
          require('../../core/offeredParts').forget(ctx.chatId);
          store.log('agent', `${ctx.chatId}: cancel_order — no cart yet, ${gone.parts} part(s) they asked about cleared`);
          return JSON.stringify({
            cancelled: true,
            cart: 'empty',
            newCart: NEW_CART,
            ...(held.length ? { stillWaiting: held.map(heldRow), stillWaitingNote: STILL_WAITING } : {}),
          });
        }
      }
    }
    if (!order || (wanted && order.id !== wanted)) {
      const age = (o) => Date.now() - (Date.parse(o.createdAt) || 0);
      const pick = wanted ? held.find((o) => o.id === wanted) : held.length === 1 && age(held[0]) < CANCEL_BY_ITSELF_MS ? held[0] : null;
      if (!held.length || (wanted && !pick))
        return JSON.stringify({ cancelled: false, nothingToCancel: true, note: 'NOTHING was cancelled: there is no cart and no order waiting here. Say so in a few words, and never that it is cancelled. An order already placed on the portal is not cancelled from this chat: our team does that on the portal.' });
      if (!pick)
        return JSON.stringify({ cancelled: false, askWhich: true, waiting: held.map(heldRow), note: 'NOTHING was cancelled. Show them these orders and ask which one; then cancel_order with its orderId.' });
      const t = require('../../core/lang').for(ctx.chatId);
      const name = (pick.portalCustomer && pick.portalCustomer.name) || '';
      const onPortal = pick.status === 'lossPortal' && pick.lossPortal;
      const bot = ((config && config.configurable) || {}).bot;
      if (onPortal && bot) await require('../../core/lossPortal').withdraw(bot, pick, ctx.phone);
      else orders.cancel(pick);
      store.log('agent', `${ctx.chatId}: cancel_order ${pick.id} — waiting, not punched: cancelled`);
      return JSON.stringify({
        cancelled: true,
        orderId: pick.id,
        formSays: onPortal
          ? t(`${pick.id} (${name}) is cancelled. Its approval request is still on the portal, and Management has been told to reject it.`, `${pick.id} (${name}) cancel kar diya. Iski approval request abhi portal pe hai; Management ko bata diya hai ki use reject kar dein.`)
          : t(`${pick.id} (${name}) is cancelled. It will not be punched.`, `${pick.id} (${name}) cancel kar diya. Ye order punch nahi hoga.`),
        note: 'Say formSays (in their language if they do not write Hinglish).',
      });
    }
    orders.cancel(order);
    try {
      require('../../core/behavior').record('order_cancelled', { phone: ctx.phone, accountId: ctx.customer && ctx.customer.buyerId, chatId: ctx.chatId, orderId: order.id, lines: (order.lines || []).length });
    } catch (_) {
      /* a record, never a gate */
    }
    return JSON.stringify({
      cancelled: true,
      cart: 'empty',
      newCart: NEW_CART,
      orderId: order.id,
      ...(held.length ? { stillWaiting: held.map(heldRow), stillWaitingNote: STILL_WAITING } : {}),
    });
  },
  {
    name: 'cancel_order',
    description:
      'Cancel without ordering: the cart, or if there is none, an order waiting for approval or a payment and not yet punched. Use for "rehne do", "cancel kar do". Say it is cancelled only when this returns cancelled: true. Does not touch orders already placed on the portal.',
    schema: z.object({ orderId: z.string().optional().describe('the order to cancel, when they named one or chose it from "waiting"') }),
  },
);

// "Payment kar diya", "paid", "transfer done", a payment screenshot: the
// accountant is asked to check it (core/payments, customerBot.paymentClaimed).
const paymentDone = tool(
  async ({ whatTheySaid }, config) => {
    const ctx = contextFrom(config);
    const bot = config && config.configurable && config.configurable.bot;
    if (!bot || !bot.paymentClaimed) return JSON.stringify({ error: 'payments are not available here', askAPerson: true });
    if (!ctx.customer || !ctx.customer.buyerId) return JSON.stringify({ error: 'this number has no account, so there is no balance to settle', askAPerson: true });
    const r = await bot.paymentClaimed(ctx.chatId, ctx.phone, ctx.customer, whatTheySaid || null).catch(() => ({ unknown: true }));
    if (r.nothingDue) return JSON.stringify({ nothingDue: true, note: 'their account shows nothing due — tell them their balance is already settled' });
    if (r.unknown) return JSON.stringify({ error: 'the balance could not be read right now', askAPerson: true });
    if (!r.sent) return JSON.stringify({ error: 'the accountant could not be reached', askAPerson: true });
    return JSON.stringify({
      sentToAccountant: true,
      paymentRequest: r.req.id,
      note: 'Tell them: thank you, our accounts team is checking the payment, and if they have not sent the payment screenshot, humbly ask for it; they will hear as soon as it is confirmed' + (r.req.orderId ? ', and then their order goes for approval' : '') + '. Do NOT say it is confirmed or settled.',
    });
  },
  {
    name: 'payment_done',
    description:
      'The customer says they have paid what they owed ("payment kar diya", "paid", "transfer ho gaya", or sends a payment screenshot). Sends it to our accounts team to check. Only when they say the money was PAID: asking for the invoice or asking about the order is not that (live, 2 Nov: "please get the invoice generated" went to accounts as a payment). Call it once per claim; the customer is told the result when it is confirmed.',
    schema: z.object({ whatTheySaid: z.string().optional().describe('their words about the payment, e.g. "22000 bhej diya UPI se"') }),
  },
);

// "Payment details bhejiye", "bank account details", "QR do" (founder, 3 Nov, KGN
// Radiators: the group asked twice and was told the Sales Team would share it): the
// company's QR and the photo of our bank details, into this chat. Never the balance — that is my_account's.
const sendPaymentQr = tool(
  async (_, config) => {
    const ctx = contextFrom(config);
    const bot = config && config.configurable && config.configurable.bot;
    if (!ctx.chatId || !bot || !bot.transport || !bot.transport.sendImage) return JSON.stringify({ error: 'the QR cannot be sent in this chat', askAPerson: true });
    const payments = require('../../core/payments');
    const q = await payments.qr(0).catch(() => null);
    if (!q) return JSON.stringify({ error: 'the QR is not available right now', askAPerson: true });
    const t = require('../../core/lang').for(ctx.chatId);
    const caption = t('Cartrends payment QR. Please scan to pay and send the payment screenshot here. Thank you', 'Cartrends payment QR. Kripya scan karke pay kijiye aur payment ka screenshot yahin bhej dijiye. Dhanyavaad');
    let id = null;
    try {
      id = await bot.transport.sendImage(ctx.chatId, q.buffer, q.mime, caption);
    } catch (e) {
      store.log('agent', `${ctx.chatId}: payment QR not sent: ${String((e && e.message) || e).slice(0, 80)}`);
    }
    if (!id) return JSON.stringify({ error: 'the QR could not be sent', askAPerson: true });
    if (bot.recordOutgoing) bot.recordOutgoing(ctx.chatId, id, caption);
    // The bank details photo beside it; the QR has gone even if this does not.
    const bank = payments.bankPhoto();
    let bankSent = false;
    if (bank) {
      const words = t('Cartrend Auto Parts Private Limited: bank account details', 'Cartrend Auto Parts Private Limited: bank account details');
      try {
        const bankId = await bot.transport.sendImage(ctx.chatId, bank.buffer, bank.mime, words);
        if (bankId && bot.recordOutgoing) bot.recordOutgoing(ctx.chatId, bankId, words);
        bankSent = !!bankId;
      } catch (e) {
        store.log('agent', `${ctx.chatId}: bank details photo not sent: ${String((e && e.message) || e).slice(0, 80)}`);
      }
    }
    return JSON.stringify({ qrSent: true, bankDetailsSent: bankSent, note: bankSent ? 'The QR and the photo with our bank account details are in the chat: say so in one short line.' : 'The QR is in the chat with its caption: say so in one short line. If they asked for an account number, say this QR is how to pay.' });
  },
  {
    name: 'send_payment_qr',
    description:
      'Send our company payment QR and the photo of our bank account details into this chat. Call it whenever they ask how to pay or for payment details, bank details, account details, UPI or a QR. It answers those questions: do not call ask_a_person or answer_business_question for them.',
    schema: z.object({}),
  },
);

module.exports = {
  cartStateOf: cartState, _doubtsAbout: doubtsAbout, _finishLate: finishLate, _askEta: askEta, showCart, addToOrder, changeQuantity, removeFromOrder, confirmOrder, cancelOrder, paymentDone, sendPaymentQr };
