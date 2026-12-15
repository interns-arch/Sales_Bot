'use strict';
// PARTS ON ORDER, OFFERED WITH AN ETA (founder, 26 Sep): once an order is
// placed, whatever could not be punched is offered to the customer with its
// ETA (core/advanceOrders), and booked on the portal as an ADVANCE ORDER only
// when they say yes. The offer goes out as a message; their answer comes to
// the agent, which acts on it with this tool.
//
// Returns FACTS, never sentences: the agent words the reply. The booking
// itself, and telling the salesman and the Sales Heads, happen inside
// customerBot.etaOfferAnswered - the same code the no-agent path uses.
const { tool } = require('langchain');
const { z } = require('zod');

const advanceOrders = require('../../core/advanceOrders');
const { contextFrom } = require('../context');

const ETA_MEANS =
  'ETA = "estimated time of arrival": the date we expect these parts to reach our warehouse from the supplier. It is an estimate and can move by a day or two. Booked in advance, the parts are reserved in their name and sent as soon as they arrive — no need to order again — and nothing is billed until dispatch.';

function offerFacts(o) {
  return {
    order: o.orderId,
    placedOrderNo: o.soNumber || null,
    etaDate: o.etaDate,
    etaDateWords: advanceOrders.pretty(o.etaDate),
    parts: o.lines.map((l) => ({ partNo: l.partNo, name: l.item && l.item !== l.partNo ? String(l.item).split('|')[0].trim() : null, qty: l.qty, eta: advanceOrders.pretty(l.etaDate) })),
    whatEtaMeans: ETA_MEANS,
  };
}

// Whether the message the agent is answering is a yes to the advance order question. A button "yes" is; a photo or
// file is not (its words are about it); typed words are read against the question. Not read (no model) — the fixed
// yes/no words.
async function saidYes(m, o, ctx, questionText = null, about = null) {
  if (!m) return false;
  if (m.buttonId) return advanceOrders.readReply('', m.buttonId) === 'yes';
  if (m.hasMedia && !['ptt', 'audio'].includes(m.mediaType)) return false;
  // A voice note's words too (founder, 14 Dec: "also voice note work"; pipeline/media keeps them on the message).
  const said = String(m.body || '').trim() || String(m._transcript || '').trim();
  if (!said || said.split(/\s+/).length > 12) return false;
  const read = await require('../../core/replyReader')
    .readFormReply({
      flow: about ? about.flow : questionText ? 'back-in-stock parts: whether to punch an order for the available pieces' : 'an offer to book out-of-stock parts in advance',
      step: about ? about.step : questionText
        ? 'A yes or a no: punch an order for the available pieces of the parts that have come back in stock (a no, or not wanting them, is a no). A quantity ("2pc", "1set"), a part, a photo or anything about other parts is neither yes nor no: that is "new". value: "yes" or "no".'
        : advanceOrders.YESNO_STEP,
      question: questionText || (o ? advanceOrders.offerText(o, (en) => en) : 'Order these out-of-stock parts on ETA (advance order)? haan / nahi'),
      reply: said,
      phone: String(m.from || ctx.chatId || '').replace(/\D/g, ''),
    })
    .catch(() => null);
  if (read) return read.intent === 'answer' && String(read.value).toLowerCase() === 'yes';
  return advanceOrders.readReply(said, null) === 'yes';
}

const etaOffer = tool(
  async ({ action }, config) => {
    // A message that waited for our person books nothing (founder, 6 Nov; Samrat Motors, order 3501).
    if (config && config.configurable && config.configurable.message && config.configurable.message._resumed && action === 'accept') {
      return JSON.stringify({ booked: false, waitedMessage: true, note: 'Nothing was booked: this message waited for our person and is answered late. Ask them once, plainly, whether to book the advance order.' });
    }
    const ctx = contextFrom(config);
    const bot = config && config.configurable && config.configurable.bot;
    const o = ctx.chatId ? advanceOrders.pending(ctx.chatId) : null;
    // THEIR OWN WORDS MUST SAY YES (4 Dec, live: Kalra Motors sent a part photo with "2pc" on 3 Dec — the model called
    // "accept" and advance order 4898 was booked for 5 parts they had never said yes to; on 2 Dec they had asked for
    // the available items only). The message is read against the question as the fixed path reads it: a photo, a
    // quantity or other parts is not a yes.
    if (action === 'accept' && (o || (ctx.chatId && require('../../core/etaConsent').get(ctx.chatId)))) {
      const yes = await saidYes(config && config.configurable && config.configurable.message, o, ctx);
      if (!yes) return JSON.stringify({ booked: false, notAYes: true, note: 'Nothing was booked: their message is not a yes to the advance order (a photo, a quantity or another part is a new request). Answer what they asked now. Do not book it.' });
    }
    // THE ETA QUESTION ("ETA pe mangwaun? haan / nahi", core/etaConsent): their
    // yes in the agent's hands opens the advance order exactly as a typed
    // "haan" does (founder, 13 Oct: "when customer say confirm eta order then
    // agent bot make advance order").
    const ec = require('../../core/etaConsent');
    const q = !o && ctx.chatId ? ec.get(ctx.chatId) : null;
    if (q) {
      if (action === 'show') return JSON.stringify({ open: true, question: 'whether to order these on ETA', parts: (q.lines || []).map((l) => `${l.partNo || l.item} x${l.qty}`), note: 'To order them on ETA they have to say yes; then call eta_offer "accept".' });
      ec.close(ctx.chatId);
      if (action === 'decline') return JSON.stringify({ declined: true, note: 'Nothing was ordered on ETA. Tell them that is fine.' });
      const order = require('../../store').orders().find((x) => x.id === q.orderId);
      if (!order || !bot || !bot.offerEta) return JSON.stringify({ error: 'the order is no longer here — ask them to send the parts again' });
      const a = await bot.offerEta(order, q.res, q.so, { consented: true, customerChat: q.customerChat }).catch(() => null);
      if (a && a.booked) return JSON.stringify({ booked: true, advanceOrderNo: a.orderNo, ...offerFacts(a.offer), note: 'Booked on the dealer portal as an advance order. Tell them the order number, the parts and the expected date (etaDateWords); they are sent as soon as they arrive.' });
      if (a && a.bookingFailed) return JSON.stringify({ bookingPending: true, note: 'The portal did not take it just now; the Sales Head has the parts to book by hand. Say the team will confirm shortly — do NOT say it is booked.' });
      return JSON.stringify({ bookingPending: true, note: 'It could not be opened just now; the team has been told. Say the team will confirm shortly — do NOT say it is booked.' });
    }
    if (!o) return JSON.stringify({ open: false, note: 'no ETA offer or ETA question is waiting for this customer — nothing to accept or decline' });
    if (action === 'show') {
      return JSON.stringify({
        open: true,
        ...offerFacts(o),
        note: 'Answer their question from these facts. To book, they have to say yes; then call eta_offer with action "accept".',
      });
    }
    if (!bot || !bot.etaOfferAnswered) return JSON.stringify({ error: 'booking is not available here', askAPerson: true });
    const r = await bot.etaOfferAnswered(ctx.chatId, action === 'accept').catch((e) => ({ error: String((e && e.message) || e).slice(0, 120) }));
    if (r.none) return JSON.stringify({ open: false, note: 'the offer had already been answered or has expired' });
    if (r.declined) {
      return JSON.stringify({ declined: true, note: 'Nothing was booked. Tell them that is fine, and they can message us whenever they need these parts.' });
    }
    if (r.booked) {
      return JSON.stringify({
        booked: true,
        advanceOrderNo: r.orderNo,
        ...offerFacts(r.offer),
        note: 'Booked on our system as an advance order. Tell them the order number, the parts, and the expected date; they will be sent as soon as they arrive. Say the date as etaDateWords.',
      });
    }
    return JSON.stringify({
      bookingPending: true,
      note: 'The system could not book it just now and our team has been told to book it by hand. Thank them and say the team is booking it and will confirm shortly. Do NOT say it is booked.',
    });
  },
  {
    name: 'eta_offer',
    description:
      'The parts from their order that were NOT in stock, offered as an ADVANCE ORDER — an ETA offer, or the ETA question ("ETA pe mangwaun? haan / nahi") sent after their order. "show": the parts, the ETA date and what ETA means — for questions like "kab tak aayega?", "ETA kya hai?". "accept": they said yes/haan/ok/ker do/book kar do — opens the advance order and returns its number or ref. "decline": they said no/nahi chahiye — books nothing. Only when an ETA OFFER is open (it says so in your instructions). Never accept on their behalf without a clear yes.',
    schema: z.object({ action: z.enum(['show', 'accept', 'decline']) }),
  },
);

module.exports = { etaOffer, ETA_MEANS, saidYes };
