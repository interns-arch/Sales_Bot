'use strict';
// WHAT IT COSTS AND WHETHER WE HAVE IT — from the portal, every time.
//
// This is the only tool that may talk about money, and it is written so that
// the model cannot see a number it must not repeat. The portal prices against
// an ACCOUNT; when it does not know the customer it prices against ours, and
// on 23 Sep that meant a Rs.187 rate against a Rs.799 MRP — a 76% discount
// belonging to account 3822 and to nobody who was asking.
//
// So priceOf() runs in here and only its OUTPUT is returned. The raw rate
// never enters the conversation.
const { tool } = require('langchain');
const { z } = require('zod');

// Named apart from the tools' own `config` argument (LangChain's run config).
const appConfig = require('../../config');
const availability = require('../../core/availability');
const store = require('../../store');
const { contextFrom } = require('../context');
const portal = require('../../integrations/dealerPortal');
const { partFacts } = require('./partFacts');

// The customer's discounts that apply today — so the reply can say "aapka
// MARUTI par 10% discount laga hai" under the list. Empty for a number the
// portal does not know: nobody else's discount is ever shown.
async function discountsOf(customer) {
  if (!customer || !customer.buyerId) return [];
  return portal.activeDiscounts(customer.buyerId).catch(() => []);
}

// What each status means, and how the reply is built. Shared with
// resolve_order_list (agent/tools/workflows), which answers a whole list.
const STATUS_HELP =
  'Each part: "in_stock" — their quantity is there; "partially_available" — say the words "partially available" and BOTH numbers: canSupplyNow of the qtyAsked now, the rest (restOnOrder) in about etaDays days (its "say" line, in their language); "not_available" — say "not available" and when it comes (about etaDays days), as its "say" line; "not_recognised_by_portal" — never say it does not exist; when the part carries "searched" the bot has ALREADY searched further (our catalogue, then the web) — follow its searchedNote and do not call find_part again; without "searched", call find_part with it before any ask_a_person; "not_confirmed_yet" — say you are confirming it. ' +
  'When they sent a part number or a list, answer by pasting "show" EXACTLY as it is (founder, 14 Oct, mandatory: part number, name, MRP, discount, rate and stock for every part) — never your own list; parts not in "show" get a line each after it. Six parts or more: an Excel follows by itself, do not mention it. ' +
  'Where a part has "discount", its line says so: MRP, their discount % and the price after it (GST included) — e.g. "35121M55RB0 — MRP Rs.21310, 10% discount → Rs.19179 (GST incl.)". If yourDiscounts is not empty, end with one line naming them (e.g. "Aapka MARUTI parts par 10% discount laga hai, 26 Sep tak"). ' +
  'The price field is already right for THIS customer — quote it exactly; never calculate, discount, total or convert a price yourself. Never tell them how many we have in stock; the only count you may say is canSupplyNow when we are short. If qtyAsked is null they did not say how many: ask.';

// Is the Dealer Portal down right now? The queue's own health check (core/portalQueue), read fresh.
async function portalDownNow() {
  try {
    // Stock checks paused (the portal failed just now): the parts cannot be checked — as down, so they are kept and
    // answered by themselves when the checks go again (5 Dec, live, Chawala Motors).
    if (require('../../integrations/dealerPortal').brakeOn()) return true;
    const pq = require('../../core/portalQueue');
    const h = pq._health;
    if (h && h.checkedAt && Date.now() - h.checkedAt < 60 * 1000) return !h.up;
    return !(await pq.checkHealth());
  } catch (_) {
    return false;
  }
}
// The plain line for the chat, and the parts kept for when the portal is back (one job per chat; parts added).
function portalDownReply(config, ctx, wanted, quantities) {
  const c = (config && config.configurable) || {};
  const msg = c.message || {};
  const inGroup = Boolean(msg.isGroup || msg.whapiGroup || msg.groupId);
  const items = wanted.map((p, i) => ({ partNo: p, qty: Number((quantities || [])[i]) > 0 ? Math.floor(Number(quantities[i])) : null }));
  const pq = require('../../core/portalQueue');
  const key = 'partRecheck:' + ctx.chatId;
  const was = pq.list().find((x) => x.key === key);
  if (was) {
    const have = new Set((was.data.items || []).map((x) => String(x.partNo).toUpperCase()));
    was.data.items = [...(was.data.items || []), ...items.filter((x) => !have.has(String(x.partNo).toUpperCase()))];
    store.save();
  } else {
    pq.add({ kind: 'partRecheck', key, chatId: ctx.chatId, label: 'parts check', data: { items, phone: inGroup ? store.normPhone(msg.from) : ctx.phone || null }, important: false });
  }
  store.log('agent', `${ctx.chatId}: the Dealer Portal is down — ${wanted.join(', ')} kept to be checked when it is back`);
  const t = require('../../core/lang').for(ctx.chatId);
  const names = wanted.map((p) => '*' + p + '*').join(', ');
  return JSON.stringify({
    portalDown: true,
    show: t(`Our system is not answering right now, so I cannot see the stock and rate of ${names}. I will post it here as soon as it is back.`, `Abhi hamara system jawab nahi de raha, isliye ${names} ka stock aur rate nahi dekh pa raha. System chalte hi yahin bata dunga.`),
    showRule: 'Send "show" as the whole reply: nothing added, no question.',
    portalDownNote: 'These parts are checked again by themselves the moment the system answers, and the answer is posted in this chat. Do not call any other part tool, ask_a_person or ask_my_agent for them now.',
  });
}

// PARTS ASKED ABOUT WHILE THE PORTAL WAS DOWN, the portalQueue "partRecheck" job: it answers again, so the bot looks
// again with its tools and answers in that chat, as if they had just asked.
async function recheckParts(bot, item) {
  const d = item.data || {};
  if (require('../../core/takeover').active(item.chatId)) return;
  const list = (d.items || []).map((x) => x.partNo + (x.qty ? ' x' + x.qty : '')).join(', ');
  if (!list) return;
  const note = `[Our Dealer Portal was down when they asked about ${list}, and they were told the stock and rate would be posted here once it is back. It answers again now: call check_stock_and_price on ${list.includes(' x') ? 'these parts with these quantities' : 'these parts'} and answer them as usual. Begin with a few words saying the system is working again.]`;
  const sent = await require('../index').followUp({ bot, chatId: item.chatId, phone: d.phone || '', note });
  store.log('portal-queue', `${item.chatId}: ${list} checked again now the portal answers — ${sent ? 'answered in the chat' : 'nothing sent'}`);
}

const checkStockAndPrice = tool(
  async ({ partNumbers, quantities }, config) => {
    const asList = await require('./workflows').customerListFirst(config);
    if (asList) return asList;
    const ctx = contextFrom(config);
    const wanted = (partNumbers || []).map((p) => String(p || '').trim()).filter(Boolean);
    if (!wanted.length) return JSON.stringify({ error: 'no part numbers were given' });
    // NO QUANTITY IN THEIR MESSAGE, NONE TAKEN (founder, 8 Dec: "bot not use default one it ask part qty if they not
    // give already"): a 1 the model filled in by itself is dropped, so the whole stock is shown and how many is asked.
    {
      const said = ((config && config.configurable) || {}).message || null;
      if (quantities && quantities.length && require('../../core/qtySaid').noQuantity(said && said.body, wanted)) {
        store.log('agent', `${ctx.phone}: ${wanted.join(', ')} — no quantity in their message, the model's ${quantities.join(', ')} dropped`);
        quantities = undefined;
      }
    }

    let lines = [];
    try {
      // AGAINST THE QUANTITY THEY NEED. Asked for one piece, "in stock" is true
      // with five on the shelf and twenty wanted — and the customer is told
      // yes. With their quantity, the portal answers for their order.
      const qtyOf = (i) => Math.max(1, Math.floor(Number((quantities || [])[i])) || 1);
      lines = await availability.resolve(wanted.map((p, i) => ({ item: p, qty: qtyOf(i) })), ctx.customer);
    } catch (e) {
      store.log('agent', 'stock check failed: ' + String((e && e.message) || e).slice(0, 90));
      if (await portalDownNow()) return portalDownReply(config, ctx, wanted, quantities);
      return JSON.stringify({ error: 'the dealer portal did not answer', askAPerson: true });
    }
    // THE PORTAL IS DOWN (founder, 17 Nov: "why bot send this msg in samrat group?"; live, Samrat group, 8:37 IST:
    // the portal was down 7:09-9:09, 55910M76T00 came back unknown, the bot said "note kar liya — confirm karke
    // batata hoon", handed it to a person at 8:49 and the customer heard nothing more). Said plainly, and the parts
    // are checked again by themselves the moment the portal answers (portalQueue "partRecheck").
    if (lines.some((l) => !l || l.source === 'unknown' || l.source === 'unidentified') && (await portalDownNow())) return portalDownReply(config, ctx, wanted, quantities);

    // FACTS, NOT A SENTENCE. This used to hand back a finished line ("… - hai
    // — MRP Rs.310") and the model forwarded it; now the model writes the
    // reply itself. The facts are the ones that line was built from, with the
    // statuses named for what they MEAN to the customer — "unavailable" read
    // as "not available", which is the one thing the founder said never to
    // say: we can get it, and the answer is when.
    const qtyAt = (i) => Math.max(1, Math.floor(Number((quantities || [])[i])) || 1);
    const given = (i) => Number((quantities || [])[i]) > 0;

    // THE PRODUCT'S PHOTO GOES WITH IT (founder, 3 Oct: "when bot is
    // searching for the product in dealer portal it should call the nested
    // image checking tool and give the image along with product"). Called
    // here, inside the portal lookup, so it never depends on the model
    // remembering. Only for a part the portal knows, and only when they asked
    // about one to three parts: a twenty-line order list is answered as a
    // list, not as twenty photographs. Capped at 12 seconds — a slow store
    // never holds up the price.
    // A part not in stock gets no photo: its answer is one short message.
    const known = [...new Set(lines.map((l, i) => (l && l.source !== 'unidentified' && l.source !== 'unknown' && l.source !== 'unavailable' && Number(l.available) > 0 ? l.partNo || wanted[i] : null)).filter(Boolean))];
    let photos = null;
    if (require('./web').autoPhotos() && known.length >= 1 && known.length <= 3) {
      photos = await Promise.race([
        require('./web').sendProductImages(config, known).catch(() => null),
        new Promise((r) => setTimeout(() => r(null), 12000)),
      ]);
    }

    // EVERY ENQUIRY IS KEPT (core/inquiries) — what was asked, how many, and
    // how many we had. A part short or not in stock is what core/restockWatch
    // tells them about when it comes back.
    try {
      require('../../core/inquiries').recordMany(
        lines.map((l, i) => (l ? { ...l, qty: qtyAt(i) } : l)).filter(Boolean),
        { customer: ctx.phone, chatId: ctx.chatId },
      );
    } catch (e) {
      store.log('agent', 'enquiry not recorded: ' + String((e && e.message) || e).slice(0, 80));
    }
    // THE SAME PART UNDER ITS OTHER NUMBERS (core/partFamily): all of them, and they
    // choose. Kept apart from the enquiries above: they did not ask for these.
    const family = await require('../../core/partFamily').expand({ chatId: ctx.chatId, asked: wanted, lines, ctx: ctx.customer, qtyOf: qtyAt });
    const qtyBefore = wanted.map((_, i) => qtyAt(i));
    for (const [i, r] of family.replace) {
      wanted[i] = r.item;
      lines[i] = r.line;
    }
    for (const a of family.add) {
      wanted.push(a.item);
      lines.push(a.line);
      qtyBefore.push(a.qty);
    }
    if (family.found && quantities) quantities = qtyBefore;

    // A PART NUMBER THE PORTAL DOES NOT HAVE EXACTLY IS SEARCHED ON THE WEB
    // (founder, 6 Oct: "agent search web search if part no. exactly not
    // match") — here, at once, not left to the model remembering find_part.
    // The hunt (core/partHunt) takes the number to the web — what part it is,
    // Boodmo, the number that replaced it — and only numbers the portal then
    // confirms come back as found.
    // EVERY ONE OF THEM (founder, 31 Oct: "no matter how much part list are
    // big bot always search each and every part"): it was the first three.
    // Four at a time; a search still running at 90 seconds goes on by itself
    // (the hunt keeps its answer for everyone) and that line is noted.
    const searched = new Map();
    const hunt = require('../../core/partHunt');
    const familyKey = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const haveInstead = new Set((family.instead || []).map((x) => familyKey(x.asked)));
    const stuck = lines.map((l, i) => (l && l.source === 'unidentified' && hunt.isNumberQuery(wanted[i]) && !haveInstead.has(familyKey(wanted[i])) ? i : -1)).filter((i) => i >= 0);
    if (stuck.length) {
      let next = 0;
      const worker = async () => {
        while (next < stuck.length) {
          const i = stuck[next++];
          await hunt
            .hunt({ chatId: ctx.chatId, phrase: wanted[i], customer: ctx.customer })
            .then((h) => searched.set(i, h))
            .catch(() => null);
        }
      };
      await Promise.race([Promise.all(Array.from({ length: Math.min(4, stuck.length) }, worker)), new Promise((r) => setTimeout(r, 90000))]);
    }
    const stillSearching = new Set(stuck.filter((i) => !searched.has(i)));
    const searchFacts = (i) => {
      const h = searched.get(i);
      if (!h && stillSearching.has(i)) return { searchedNote: 'Still being searched (the web and Boodmo). Say "note kar liya hai ji — confirm karke batata hoon" for this part, naming it; never "not found".' };
      if (!h) return {};
      const parts = (h.candidates || []).map((c) => ({ partNo: c.partNo, name: c.name, how: c.how }));
      const searchedNote =
        h.status === 'found'
          ? 'Not in our catalogue as they typed it; the search says it is ' + parts[0].partNo + '. Tell them so, call check_stock_and_price on it and ask if it is their part.'
          : h.status === 'options'
            ? parts.length >= 2
              ? 'Not in our catalogue as they typed it; these are the closest. check_stock_and_price on them, show them as a numbered list and ask which one is theirs — never pick (founder, 15 Oct: back to the rule before 12 Oct). Only if none is: ask_a_person.'
              : 'Not in our catalogue as they typed it; the closest is ' + ((parts[0] && parts[0].partNo) || 'the part below') + '. Call check_stock_and_price on it and ask them if it is their part — never assume it.'
            : h.status === 'not_carried'
              ? 'We were told before that we do not carry this — tell them so, politely.'
              : 'Searched our catalogue, the web and Boodmo: nothing confirmed. Never say it was not found or where you looked: "note kar liya hai ji — confirm karke batata hoon", naming it, and a photo of the label helps; ask_a_person — pass webCandidates.';
      return { searched: { result: h.status, parts, webCandidates: h.webCandidates || [], rounds: (h.rounds || []).map((r) => `${r.source}: ${r.confidence}`).join('; ') }, searchedNote };
    };

    // THE PARTS AS THEY ARE SHOWN, EVERY TIME (founder, 14 Oct: part number,
    // name, MRP, discount, stock — mandatory; core/partCard). Only the parts
    // the portal knows; the rest are answered from their own facts.
    const shown = lines.map((l, i) => (l && l.source !== 'unidentified' && l.source !== 'unknown' ? { ...l, qty: qtyAt(i), qtyKnown: given(i) } : null)).filter(Boolean);
    // NO NUMBER SAID: HOW MANY THERE ARE (founder, 5 Nov). The order check only answers for one piece.
    if (shown.length <= 3) {
      await Promise.all(shown.map(async (l) => {
        if (l.qtyKnown || !(Number(l.available) > 0) || l.stockTotal != null) return;
        const count = await require('../../core/partFamily').homeStock(l.partNo || l.item, ctx.customer);
        if (count != null && count > 0) l.stockTotal = count;
      }));
    }
    const partCard = require('../../core/partCard');
    const c = (config && config.configurable) || {};
    // NOT IN STOCK (founder, 2 Nov): nothing there -> one short message with the
    // advance order question in it. Some there -> what is there in full, what is
    // not in a short list, and the nudge to order; the advance order question
    // comes after the punch. Only for an account, which an advance order needs.
    const inq = require('../../core/etaInquiry');
    const t = require('../../core/lang').for(ctx.chatId);
    const canBook = Boolean(c.bot && ctx.customer && ctx.customer.buyerId && !(c.message && c.message.groupId) && require('../../config').advanceAskFirst);
    const inGroup = Boolean(c.message && (c.message.isGroup || c.message.whapiGroup));
    const short = canBook ? inq.missing(shown) : [];
    const none = (l) => l.source === 'unavailable' || !(Number(l.available) > 0);
    const stocked = shown.filter((l) => !none(l));
    let showText = shown.length ? partCard.sections(shown, t, { unpriced: '—' }) : null;
    let extra = {};
    // THE PARTS THEY SEARCHED ONE BY ONE, TOGETHER (founder, 3 Nov; core/offeredParts).
    const offered = require('../../core/offeredParts');
    const hasAccount = Boolean(ctx.customer && ctx.customer.buyerId);
    // Found in place of the number they wrote: said, and asked, before any cart (core/partOptions).
    const insteadOf = require('../../core/partOptions').takeInstead(ctx.chatId, shown.map((l) => l.partNo || l.item));
    // ONE ENQUIRY, PART BY PART (founder, 4 Dec; core/enquirySession): each part answered by itself, nothing put in
    // the cart and nothing asked yet — the summary with the order question goes once the chat is quiet.
    const enquiry = require('../../core/enquirySession');
    const flow = enquiry.on() && shown.length > 0 && !family.found && !insteadOf.length && !require('../../core/groupCustomer').isStaffNumber(ctx.phone);
    const allKnown = !flow && hasAccount && !family.found && !insteadOf.length && shown.length > 0 && shown.every((l) => l.qtyKnown);
    // WHAT IS IN STOCK GOES IN THE CART AS THEY SEND IT (founder, 3 Nov: "bot take all the
    // avilable part by adding in cart and showing customer your current available part cart,
    // as he giving one by one part and always saying order punch kardu"). Their "haan" makes
    // the draft SO, and the punch still waits for their yes to that (cartDraft).
    const added = allKnown ? await offered.addInStock({ chatId: ctx.chatId, shown, config }) : { doubts: [], added: new Set() };
    const cartNow = allKnown ? (require('../../core/orders').findDraft(ctx.chatId) || {}).lines || [] : [];
    const before = allKnown ? offered.earlier(ctx.chatId, shown, cartNow) : [];
    if (allKnown) {
      const held = new Set(added.doubts.map((d) => offered.lineKey({ partNo: d.partNumber })));
      offered.note(ctx.chatId, shown.filter((l) => !held.has(offered.lineKey(l)) && !cartNow.some((x) => offered.lineKey(x) === offered.lineKey(l))));
    }
    // THE PART AND ITS RELATED ONES, NONE THERE (founder, 4 Nov: "if customer ask for part exact part and
    // related part all are not avaialable then bot directly say not available sir don't show list of all
    // not available"). Not a list they wrote themselves, which they check line by line, and not our staff.
    // ...or wrote a little earlier (founder, 5 Nov; live, AUTOPRTZ LLP's voice note, "the rate of the
    // part numbers in this", was answered "not available" for the 12 numbers they had typed).
    const theirWords = [c.message && c.message.body, ...require('../../core/conversation').turns(ctx.chatId).filter((x) => x.role === 'customer').slice(-6).map((x) => x.text)].join(' ').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const typedIt = (l) => theirWords.includes(String(l.partNo || l.item || '').toUpperCase().replace(/[^A-Z0-9]/g, ''));
    const noneThere = !flow && shown.length > 0 && !stocked.length && !before.some(offered.inStock) && shown.filter(typedIt).length < 2 && !require('../../core/groupCustomer').isStaffNumber(ctx.phone);
    if (noneThere) {
      const asks = shown.length === 1 && short.length === 1 && inq.openInline({ chatId: ctx.chatId, customer: ctx.customer, lines: shown, bot: c.bot, asker: inGroup ? store.normPhone(c.message.from) : null });
      // The days it can take — from our other branch when one holds it (agent/tools/partFacts etaFor), else the usual wait.
      const days = Math.max(...shown.map((l) => require('./partFacts').etaFor(l, Math.max(1, Math.floor(Number(l.qty) || 1)))));
      showText = asks
        ? t(`Not available right now, sir. It can be ordered in advance — about ${days} days. Shall I book it? (yes / no)`, `Abhi available nahi hai sir. Advance order ho sakta hai — lagbhag ${days} din mein aa jayega. Book kar dun? (haan / nahi)`)
        : t('Not available right now, sir.', 'Abhi available nahi hai sir.');
      // The number they asked for, named (founder, 5 Nov).
      // Typed another way ("71711 M 55T00"), or found under a longer number: still named (founder, 13 Nov; live, Bansal
      // Auto Parts got only "Abhi available nahi hai sir" for two parts).
      const nameOf = (l) => String(l.partName || l.name || '').split('|')[0].trim().slice(0, 40);
      const namedNo = (shown.filter(typedIt).length ? shown.filter(typedIt) : shown.slice(0, 6)).map((l) => `*${l.partNo || l.item}*${nameOf(l) ? ' — ' + nameOf(l) : ''} – Not Available`);
      if (namedNo.length) showText = namedNo.join('\n') + '\n' + showText;
      extra = { ...(asks ? { advanceAsked: true } : {}), noneThere: true, noneNote: 'Send "show" as the whole reply: add nothing, list no part numbers or options, and do not offer to look further. Their yes or no to a booking is handled by itself.' };
    } else if (insteadOf.length) {
      const said = [...new Set(insteadOf.map((x) => x.asked))].join(', ');
      showText = t(`You wrote *${said}*. We did not find that number; this is the closest:`, `Aapne *${said}* likha tha. Ye number nahi mila; sabse milta-julta ye hai:`) + '\n\n' + partCard.render(shown, t, { unpriced: '—' }) + '\n' + t('Is this the part you need? (yes / no)', 'Kya yahi part chahiye? (haan / nahi)');
      extra = { insteadAsked: true, insteadNote: 'The question is already in "show": send "show" as the whole reply. Nothing is in the cart. Their yes: check_stock_and_price on that number with their quantity. Their no: ask for the right number or a photo.' };
    } else if (family.found) {
      // THE NUMBER THEY ASKED FOR, NOT THERE, AND THE SAME ITEM UNDER ANOTHER VENDOR CODE (founder, 5 Nov).
      // No order or advance order question yet: it may not be the one they want.
      const inBlock = new Set((family.instead || []).flatMap((x) => [x.asked, ...x.parts.map((l) => l.partNo)]).map(familyKey));
      const others = shown.filter((l) => !inBlock.has(familyKey(l.partNo || l.item)));
      showText = [others.length ? partCard.render(others, t, { unpriced: '—' }) : null, require('../../core/partFamily').insteadText(family.instead, t)].filter(Boolean).join('\n\n');
      extra = { askWhich: true, whichNote: 'The question is already in "show": send "show" as the whole reply. Their pick: check_stock_and_price on that number alone, then go on as usual. Never put more than one of these numbers in the cart.' };
    } else if (flow) {
      // Not found as they wrote it, and nothing better found: kept for the "Part Not Found" summary.
      const notFound = lines
        .map((l, i) => (l && l.source === 'unidentified' && !haveInstead.has(familyKey(wanted[i])) && !stillSearching.has(i) && !['found', 'options', 'not_carried'].includes((searched.get(i) || {}).status) ? { item: wanted[i], qty: qtyAt(i) } : null))
        .filter(Boolean);
      const rows = enquiry.record({ chatId: ctx.chatId, customer: hasAccount ? ctx.customer : null, lines: shown, notFound });
      const serial = (l) => (rows.find((r) => familyKey(r.partNo) === familyKey(l.partNo || l.item)) || {}).n;
      const nameOf = (l) => String(l.partName || l.name || '').split('|')[0].trim().slice(0, 40);
      const cards = shown.map((l) => {
        const n = serial(l);
        if (none(l)) return `${n ? n + '. ' : ''}*${l.partNo || l.item}*${nameOf(l) ? ' — ' + nameOf(l) : ''}${l.qtyKnown ? ' × ' + l.qty : ''} – ❌ Not Available`;
        return partCard.block(l, t, { unpriced: '—', n, split: true });
      });
      showText = cards.join('\n\n');
      // 10+ PARTS AT ONCE: the PDF and its short message now, by code (core/enquirySession, founder 4 Dec).
      const asPdf = rows.length >= enquiry.PDF_FROM() && c.bot && (await enquiry.sendNow(c.bot, ctx.chatId, hasAccount ? ctx.customer : null));
      if (asPdf) showText = t('The full list is in the PDF above.', 'Poori list upar PDF mein hai ji.');
      extra = {
        enquiry: true,
        ...(asPdf ? { sentAsPdf: true, pdfNote: 'The parts went as a PDF with a short message and the order question, already in the chat. Send "show" alone; ask nothing more.' } : {}),
        ...(shown.some((l) => !l.qtyKnown) ? { askQuantity: true, quantityNote: 'After "show", ask in one short line how many pieces they need; with their number, check_stock_and_price again with quantities.' } : {}),
        enquiryNote:
          'Send "show" as the whole reply (plus the quantity question if askQuantity). Do NOT ask whether to place the order, do NOT add anything to the cart and do NOT repeat parts answered earlier: a summary of the whole enquiry, with the order question, goes by itself once they are quiet for a few minutes. Their yes / haan / punch kar do — now or after that summary — is enquiry_order "accept"; a no is "decline".',
      };
    } else if (added.doubts.length) {
      extra = {
        needsAnswer: true,
        doubts: added.doubts,
        doubtNote: 'After "show", ask these question(s) in one short line, giving the readings to choose from, and nothing else: no order question yet. These parts are NOT in the cart until they answer: then add_to_order with what they meant, with confirmed: true.',
      };
    } else if (allKnown && (stocked.length || before.some(offered.inStock))) {
      // THE PART JUST ASKED FOR ON TOP (founder, 19 Nov), marked 🆕; then what was held before, newest first.
      const all = [
        ...shown.map((l) => ({ ...(added.added.has(offered.lineKey(l)) || cartNow.some((x) => offered.lineKey(x) === offered.lineKey(l)) ? { ...l, inCart: true } : l), _new: before.length > 0 })),
        ...[...before].reverse(),
      ];
      showText = (stocked.length ? partCard.sections(canBook ? stocked : shown, t, { unpriced: '—' }) + '\n\n' : '') + offered.text(all, t, { withLater: canBook });
      // No yes or no and nothing more from them: asked again, by itself (core/cartNudge).
      if (inGroup) require('../../core/cartNudge').arm(ctx.chatId, (require('../../core/orders').findDraft(ctx.chatId) || {}).id, 'cart');
      const addThese = all.filter((l) => !l.inCart && (canBook || offered.inStock(l))).map((l) => ({ partNumber: l.partNo || l.item, qty: Math.max(1, Number(l.qty) || 1) }));
      extra = {
        compiled: true,
        addThese,
        orderNote: 'What is in stock is ALREADY IN THE CART, and "show" lists the cart with the question: send "show" as the whole reply and do not ask it again. Their yes: add_to_order only the parts in addThese, if any (those not in stock: only what is in stock is punched, and the advance order question for the rest follows the punch by itself), then confirm_order, which sends the draft SO for their final yes. "Only what is available" ("jo available hai uska daalo"): a yes to what is in stock, so confirm_order without adding addThese. A part they do not want: remove_from_order and forget_offered_parts. A plain no: the cart stays; say so in a few words, and that they can have parts taken out or cancel it.',
      };
    } else if (short.length && !stocked.length && inq.openInline({ chatId: ctx.chatId, customer: ctx.customer, lines: shown, bot: c.bot, asker: inGroup ? store.normPhone(c.message.from) : null })) {
      showText = inq.inlineText(shown, t);
      extra = { advanceAsked: true, advanceNote: 'The advance order question is already in "show": their yes or no is handled by itself. Send "show" as the whole reply: add nothing, and do not ask it again.' };
    } else if (short.length && stocked.length) {
      showText = partCard.sections(stocked, t, { unpriced: '—' }) + '\n\n' + inq.nudgeText(shown, t);
      extra = {
        sellInStockFirst: true,
        orderNote: 'Send "show" as the whole reply. If they say yes, put EVERY part in the cart with add_to_order, those not in stock too, each at the quantity they asked: only what is in stock is punched, and the advance order question for the rest follows the punch by itself. Never ask about the advance order yourself.',
      };
    } else if (shown.some((l) => !l.qtyKnown)) {
      extra = { askQuantity: true, quantityNote: 'After "show", ask in one short line how many pieces they need; with their number, check_stock_and_price again with quantities.' };
    } else if (ctx.customer && ctx.customer.buyerId && shown.length === lines.length && stocked.length === shown.length && !short.length) {
      // ALL THERE: ASKED TO ORDER, IN THE ANSWER (founder, 2 Nov: "bot not ask for to punch order
      // in group of available part"; live, Kalra Motors 10:00: two parts in stock, no question at
      // 10:00, the same question at 09:50: it was left to the model).
      showText += '\n' + t('Shall I place the order? (yes / no)', 'Order place kar dun? (haan / nahi)');
      extra = { orderAsked: true, orderNote: 'The question to order is already in "show": send "show" as the whole reply and do not ask it again. Their yes: add_to_order each part at its quantity, then confirm_order.' };
    }
    return JSON.stringify({
      ...extra,
      ...(shown.length ? { show: showText, showRule: 'Answer by pasting "show" exactly as it is — every line, nothing reworded, dropped or added. Parts not in "show" (not recognised, being confirmed) get a line of their own after it.' } : {}),
      parts: lines.map((l, i) => ({ ...partFacts(l, { asked: wanted[i], qty: qtyAt(i), qtyGiven: given(i) }), ...searchFacts(i) })),
      yourDiscounts: await discountsOf(ctx.customer),
      ...(photos && photos.shown && photos.shown.length
        ? { productPhotosSent: photos.shown, photoNote: 'The product photo(s) for these parts are already in the chat, captioned with the part number. Do not mention them, and do not call shopify_image for these parts.' }
        : {}),
    });
  },
  {
    name: 'check_stock_and_price',
    description:
      'Ask the dealer portal whether we have these parts and what they cost. ALWAYS call this once you have a part number — the customer should get the price without having to ask for it. ' +
      'For an account with the quantity known, what is in stock also goes into the cart here: never add it again. ' +
      'Takes exact part numbers only, never a description; get the number from lookup_known_part, search_catalogue_index or search_portal_catalogue first. Several numbers in one call is cheaper than one call each. ' +
      'Returns FACTS per part; you write the reply. The "price" field is already correct for THIS customer and is the only money you may state — quote it exactly as given. If it is null, say nothing about price. Never calculate, discount, total or convert a price yourself. ' +
      STATUS_HELP,
    schema: z.object({
      partNumbers: z.array(z.string()).describe('exact dealer part numbers, e.g. ["CTWBSI26P-16 Inch", "13780M68P01"]'),
      quantities: z
        .array(z.number())
        .optional()
        .describe('how many pieces they need of each part, in the same order as partNumbers — give it whenever they have said, so "in_stock" means THEIR quantity is there'),
    }),
  },
);

const forgetOfferedParts = tool(
  async ({ partNumbers }, config) => {
    require('../../core/offeredParts').forget(contextFrom(config).chatId, partNumbers || []);
    return JSON.stringify({ forgotten: true });
  },
  {
    name: 'forget_offered_parts',
    description: 'They said no to the parts brought together to order, or do not want one of them: it is left out of the list next time. Name the parts, or none for all of them.',
    schema: z.object({ partNumbers: z.array(z.string()).optional().describe('the parts they do not want; leave out for all of them') }),
  },
);

// "Mera discount kitna hai", "kis par discount hai" — the customer's own
// rules that apply today. 25 Sep, live: that question went to a person.
const myDiscounts = tool(
  async (_input, config) => {
    const ctx = contextFrom(config);
    if (!ctx.customer || !ctx.customer.buyerId) return JSON.stringify({ registered: false, note: 'this number has no account, so no discount — prices are MRP' });
    const list = await discountsOf(ctx.customer);
    return JSON.stringify(
      list.length
        ? { discounts: list, note: 'these are already in every price check_stock_and_price gives them. Discounts are set up only by our sales team: if they want a new one or a change, say their sales representative will take it up, and call ask_a_person with what they asked.' }
        : { discounts: [], note: 'no discount on this account today — prices are MRP. Discounts are set up only by our sales team: if they want one, say their sales representative will take it up, and call ask_a_person with what they asked.' },
    );
  },
  {
    name: 'my_discounts',
    description:
      "The customer's own discounts that apply today: on which brand or part, how much %, from what quantity, and until when. Use when they ask what discount they get, or which parts have one. Reads only.",
    schema: z.object({}),
  },
);

module.exports = { forgetOfferedParts, checkStockAndPrice, myDiscounts, STATUS_HELP, discountsOf, recheckParts };
