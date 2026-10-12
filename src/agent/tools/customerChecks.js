'use strict';
// A CUSTOMER'S ANSWERS THAT A PATTERN USED TO READ (founder, 9 Oct: "make the
// agent fully agentic no regex or deterministic code used").
//
// For the customers core/agentic says the model decides for:
//   answer_order_check — their yes or no to the order sent to them to check
//                        ("reply OK to punch it"); the desk read it with a
//                        YES/NO pattern (customerBot.handleOrderSelfConfirm)
//   report_wrong_mrp   — a wrong MRP on a part; the desk spotted it with
//                        mrpIssues.looksLikeReport
//   mrp_report_status  — where a report they made stands ("MRP-0007 kya hua")
// Each carries out the desk's own step: customerBot.answerOrderCheck,
// customerBot.fileMrp, the MRP record.
const { tool } = require('langchain');
const { z } = require('zod');

const store = require('../../store');
const { contextFrom } = require('../context');

const botOf = (config) => (config && config.configurable && config.configurable.bot) || null;
const msgOf = (config) => (config && config.configurable && config.configurable.message) || null;
const t = (chatId) => require('../../core/lang').for(chatId);

function capture() {
  const said = [];
  const fn = async (x) => {
    if (x) said.push(String(x));
    return true;
  };
  fn.said = said;
  return fn;
}

const answerOrderCheck = tool(
  async ({ yes }, config) => {
    const ctx = contextFrom(config);
    const bot = botOf(config);
    if (!bot || !bot.answerOrderCheck || !ctx.chatId) return JSON.stringify({ error: 'it cannot be answered from here' });
    const m = { ...(msgOf(config) || {}), chatId: ctx.chatId, from: ctx.phone };
    const orderId = bot.orderCheckFor ? bot.orderCheckFor(ctx.phone) : null;
    if (!orderId) return JSON.stringify({ waiting: false, note: 'no order is waiting for their check — answer what they said as usual' });
    const reply = capture();
    const out = await bot.answerOrderCheck(m, Boolean(yes), reply, t(ctx.chatId));
    if (out === false) return JSON.stringify({ waiting: false, note: 'no order is waiting for their check — answer what they said as usual' });
    const o = store.orders().find((x) => x.id === orderId);
    return JSON.stringify({
      answered: yes ? 'yes' : 'no',
      placed: Boolean(o && o.status === 'confirmed'),
      orderNumber: (o && o.soNumber) || null,
      cancelled: Boolean(o && o.status === 'cancelled'),
      deskSaid: reply.said,
    });
  },
  {
    name: 'answer_order_check',
    description:
      'Their YES or NO to the order that was sent to them to check ("reply OK to punch it"). Call only when their message clearly answers that check — "ok", "haan punch karo", "theek hai", "nahi rehne do", "cancel". Yes punches it; no cancels it. Say it is placed only when this returns placed:true with an orderNumber.',
    schema: z.object({ yes: z.boolean() }),
  },
);

const reportWrongMrp = tool(
  async ({ partNumber, whatTheySaid }, config) => {
    const ctx = contextFrom(config);
    const bot = botOf(config);
    if (!bot || !bot.fileMrp || !ctx.chatId) return JSON.stringify({ error: 'it cannot be reported from here' });
    const m = { ...(msgOf(config) || {}), chatId: ctx.chatId, from: ctx.phone };
    const photo = m.mediaBase64 && String(m.mediaMime || '').startsWith('image/') ? { b64: m.mediaBase64, mime: m.mediaMime } : null;
    if (!partNumber && !photo) return JSON.stringify({ needs: 'which part — the part number, or a photo of the label' });
    const reply = capture();
    await bot.fileMrp(m, { text: String(whatTheySaid || '').slice(0, 300), partNo: partNumber || null, photo }, reply, t(ctx.chatId));
    const mine = require('../../core/mrpIssues')
      .all()
      .filter((x) => x && x.chatId === ctx.chatId)
      .sort((a, b) => (b.at || 0) - (a.at || 0))[0];
    return JSON.stringify({ reported: Boolean(mine), reportId: mine ? mine.id : null, deskSaid: reply.said, note: 'our team checks it; they are told when it is fixed' });
  },
  {
    name: 'report_wrong_mrp',
    description: 'They say the MRP of a part is wrong (on the label, the bill or our price). Pass the part number they gave (or none if they sent a photo of the label) and their words. It goes to our MRP team, who check and fix it.',
    schema: z.object({
      partNumber: z.string().optional(),
      whatTheySaid: z.string().describe('their message, as written'),
    }),
  },
);

const mrpReportStatus = tool(
  async ({ reportId }, config) => {
    const ctx = contextFrom(config);
    const mrpIssues = require('../../core/mrpIssues');
    const mine = mrpIssues.all().filter((x) => x && x.chatId === ctx.chatId);
    const pick = reportId ? mine.find((x) => String(x.id).toUpperCase() === String(reportId).toUpperCase()) : mine.sort((a, b) => (b.at || 0) - (a.at || 0))[0];
    if (!pick) return JSON.stringify({ found: false, note: 'no MRP report of theirs by that id' });
    return JSON.stringify({ reportId: pick.id, partNumber: pick.partNo || null, status: pick.status === 'open' ? 'with our team, being checked' : pick.status === 'checked' ? 'checked — the MRP was already right' : 'done — the MRP was corrected' });
  },
  {
    name: 'mrp_report_status',
    description: 'Where an MRP report they made stands. Pass its id (MRP-0007) when they give one; else their latest.',
    schema: z.object({ reportId: z.string().optional() }),
  },
);

module.exports = { TOOLS: [answerOrderCheck, reportWrongMrp, mrpReportStatus], answerOrderCheck, reportWrongMrp, mrpReportStatus };
