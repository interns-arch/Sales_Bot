'use strict';
// send_stock_list — a brand's stock list PDF, made from the warehouse's stock mail (core/stockLists; founder, 28 Nov:
// "when anyone say maruti ka stock list or ford ka stocklist like that bot send that pdf"). Customers and staff alike.
const { tool } = require('langchain');
const { z } = require('zod');
const store = require('../../store');

const sentTo = new Map(); // chatId -> times a brand list went, for the flood check

const sendStockList = tool(
  async ({ brand, excel, all: everything }, config) => {
    const c = (config && config.configurable) || {};
    const bot = c.bot || null;
    const chatId = c.chatId || c.thread_id || (c.message && c.message.chatId) || null;
    const lists = require('../../core/stockLists');
    if (!bot || !bot.transport || typeof bot.transport.sendDocument !== 'function' || !chatId) return JSON.stringify({ sent: false, why: 'it cannot be sent from here' });
    const all = lists.brands();
    if (!all.length) return JSON.stringify({ sent: false, say: 'Stock list abhi taiyaar nahi hai — thodi der baad dobara poochiye.' });
    // EVERY BRAND: one Excel file, never a PDF per brand. A brand named with it that has its own list wins (founder,
    // 28 Nov; live: "cartrend stock" was sent as all: true + brand "CARTREND", and got the complete file).
    const allWord = /^(all|every|everything|sab|sabhi|complete|full|pura|poora)$/i.test(String(brand || '').trim());
    if (allWord || (everything && !(String(brand || '').trim() && lists.match(brand).length))) {
      const f = lists.fullExcel();
      if (!f) return JSON.stringify({ sent: false, say: 'Stock list abhi taiyaar nahi hai — thodi der baad dobara poochiye.' });
      try {
        await bot.transport.sendDocument(chatId, f.buffer, f.filename, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', f.caption);
      } catch (e) {
        store.log('stock-lists', `${chatId}: complete list not sent: ` + String((e && e.message) || e).slice(0, 100));
        return JSON.stringify({ sent: false, say: 'Stock list abhi nahi bhej paya — thodi der baad dobara poochiye.' });
      }
      store.log('stock-lists', `${chatId}: complete stock list sent (Excel, ${f.parts} parts)`);
      return JSON.stringify({ sent: true, complete: true, parts: f.parts, note: 'The complete stock list (every brand, one Excel file) is already in the chat with its caption. Say at most one short line. Do NOT also send brand lists. It is a copy of this morning\'s report — never evidence for one part\'s stock or price.' });
    }
    // NOT A FLOOD: more than 6 brand lists to one chat in 10 minutes -> the complete file instead.
    const now = Date.now();
    const recent = (sentTo.get(chatId) || []).filter((x) => now - x < 10 * 60 * 1000);
    if (recent.length >= 6) return JSON.stringify({ sent: false, tooMany: true, nextStep: 'Six brand lists already went to this chat in the last few minutes. Do not send more one by one: call send_stock_list with all: true to send the complete list (every brand) as one Excel file, or ask which brands they still need.' });
    const hits = lists.match(brand);
    if (!hits.length) {
      store.log('stock-lists', `${chatId}: stock list asked for "${brand}" — no brand that close`);
      return JSON.stringify({
        sent: false,
        brandsThereAre: all.map((b) => b.brand),
        nextStep: 'No list has exactly that brand. If one of brandsThereAre is the brand they mean (another spelling, a short form, the car maker: Chevrolet = GENERAL MOTORS, Suzuki = MARUTI, VW = VOLKSWAGEN), call send_stock_list again with that name exactly. If none is, tell them in one line that there is no stock list for that brand, and name a few of the brands there are.',
      });
    }
    const sent = [];
    for (const b of hits.slice(0, 3)) {
      const pdf = excel ? lists.excelOf(b) : lists.pdfOf(b);
      if (!pdf) continue;
      try {
        await bot.transport.sendDocument(chatId, pdf.buffer, pdf.filename, excel ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'application/pdf', pdf.caption);
        sent.push({ brand: b, parts: pdf.parts });
        sentTo.set(chatId, [...recent, Date.now()]);
      } catch (e) {
        store.log('stock-lists', `${chatId}: ${b} list not sent: ` + String((e && e.message) || e).slice(0, 100));
      }
    }
    store.log('stock-lists', `${chatId}: stock list asked for "${brand}"${excel ? ' (Excel)' : ''} — sent ${sent.map((s) => s.brand).join(', ') || 'nothing'}`);
    if (!sent.length) return JSON.stringify({ sent: false, say: 'Stock list abhi nahi bhej paya — thodi der baad dobara poochiye.' });
    return JSON.stringify({ sent: true, lists: sent, note: 'The PDF is already in the chat with its own caption. Say at most one short line (e.g. "Ye rahi stock list 👆"), or nothing more. Never list the parts yourself. The list is only a copy of this morning\'s report: for any one part\'s stock, availability or price, use the part tools (live from the system), never this list.' });
  },
  {
    name: 'send_stock_list',
    description: 'A BRAND\'S STOCK LIST as a PDF ("maruti ka stock list", "ford ki stocklist", "Honda stock list bhejo", "send hyundai stock"): every part of that brand in our warehouse with its stock and MRP, from today\'s warehouse report. For anyone who asks — customers and our staff. Pass the brand as they said it (e.g. "MARUTI"); the file goes straight to this chat — a PDF, or an Excel sheet when they ask for Excel / xls / sheet ("hyundai ka stock excel mei bhejo"). NOT EVIDENCE: it is a copy of the morning report for them to read — never use it, or anything it says, for a part\'s stock, availability or MRP; those come only from the part tools (live). Not for one part\'s stock: that is the part tools.',
    schema: z.object({
      brand: z.string().describe('the brand they asked for, e.g. MARUTI, FORD, HONDA, GENERAL MOTORS'),
      excel: z.boolean().optional().describe('true when they asked for it in Excel (excel, xls, xlsx, sheet); else the PDF'),
      all: z.boolean().optional().describe('true when they want EVERY brand / the complete or full stock list ("sab brands ka stock", "pura stock list", "complete stock") — one Excel file with everything; never call once per brand for that'),
    }),
  },
);

module.exports = { sendStockList, TOOLS: [sendStockList] };
