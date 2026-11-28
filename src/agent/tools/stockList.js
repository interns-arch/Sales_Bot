'use strict';
// send_stock_list — a brand's stock list PDF, made from the warehouse's stock mail (core/stockLists; founder, 28 Nov:
// "when anyone say maruti ka stock list or ford ka stocklist like that bot send that pdf"). Customers and staff alike.
const { tool } = require('langchain');
const { z } = require('zod');
const store = require('../../store');

const sendStockList = tool(
  async ({ brand, excel }, config) => {
    const c = (config && config.configurable) || {};
    const bot = c.bot || null;
    const chatId = c.chatId || c.thread_id || (c.message && c.message.chatId) || null;
    const lists = require('../../core/stockLists');
    if (!bot || !bot.transport || typeof bot.transport.sendDocument !== 'function' || !chatId) return JSON.stringify({ sent: false, why: 'it cannot be sent from here' });
    const all = lists.brands();
    if (!all.length) return JSON.stringify({ sent: false, say: 'Stock list abhi taiyaar nahi hai — thodi der baad dobara poochiye.' });
    const hits = lists.match(brand);
    if (!hits.length) {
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
    }),
  },
);

module.exports = { sendStockList, TOOLS: [sendStockList] };
