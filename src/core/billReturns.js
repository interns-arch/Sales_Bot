'use strict';
// A RETURN WRITTEN ON THE SIGNED BILL (founder, 23 Nov: "i want bot read the signed bill and if it written as return on
// bill bot send this to informer also make this on dashboard that i select who get which return part notification under
// approval categroy tab"; the example: CT-DL-26-27/4681, Noida Body Parts — "Return" written by hand beside line 1,
// 1703AW500011N, circled).
//
// When the portal says a signed bill (POD) is up, the bot reads it once (Gemini vision) for anything the customer or
// the delivery person marked as returned: "return", "R/T", "wapas", a cross with "return", a circled line with "return"
// beside it. Nothing marked: nothing is said. Marked: the people set on the dashboard (Approvals › "Returns marked on
// signed bill") are told which parts, with the signed bill — the category's own list for every return, and each
// sub-category's list for the returns it covers (its brands and/or its agents' customers).
//
// Read only while someone is set to be told (nobody: not even read). Each bill read once (its POD id). A bill uploaded
// over 3 days ago is not read.
const store = require('../store');
const config = require('../config');

const MAX_AGE_MS = 3 * 24 * 60 * 60 * 1000;
// The janitor keys its age on the value (a time), so the value is the time the bill was taken up.
const checked = require('./chatState').slot('billReturns.checked', { maxAgeMs: 30 * 24 * 60 * 60 * 1000 }); // '<order>:<pod id>' -> when

const PROMPT = `This is a SIGNED DELIVERY BILL (GST invoice) of Cartrend Auto Parts, photographed or scanned after delivery.
Find every line the customer or the delivery person MARKED AS RETURNED by hand: the word "return" / "returned" / "RTN" / "R/T" /
"wapas" / "vapas" written next to a line, a line circled or ticked with "return" beside it, an arrow from "return" to a line,
or "return" written over a line. A plain signature, a stamp, "received", "OK", a date, a tick alone or a circle alone are NOT returns.
A mark belongs to the line it is beside, circles, underlines or points to — only that line. Look at which printed row the
circle, arrow or line touches: a "return" in the margin with a circle round one part number is that ONE line, not the bill.
A note written in the empty space BELOW the printed lines (not beside one row) belongs to the line it NAMES: by part name
("air filter", "brake pad"), by part number, or by its quantity ("6 PC return" = the line whose printed Qty is 6, not
another line). Read the printed Qty column of every line before you decide. When the note still fits no single line,
give ONE entry with partNo "" and name "not clear which line", and "written" as it reads.
wholeBill is true ONLY when the writing clearly says the whole bill goes back ("full return", "all return", "sab return",
"pura return", the whole bill crossed out with "return"); a single "return" mark is never the whole bill.

Reply with JSON only:
{"marked": true|false,
 "wholeBill": true|false,
 "lines": [{"sr": <line number on the bill or null>, "partNo": "<the part / UPC code printed on that line, exactly>", "name": "<its particulars, short>", "qty": <the quantity printed on that line, or the returned quantity if one is written>, "written": "<what is written by hand, as it reads>", "where": "<how the mark points to this line: circled part number / arrow / beside the row>"}],
 "invoiceNo": "<the invoice number printed on the bill, or null>",
 "customer": "<the customer name printed on the bill, or null>"}
Only lines that are really marked. Copy part numbers exactly as printed, character by character (they mix letters and
digits: 0 and O, 5 and S, 1 and I are different; copy what is printed). If unsure whether it says return, leave the line out.`;

// -> { marked, wholeBill, lines: [...], invoiceNo, customer } | null (not read)
async function read(buffer, mime) {
  if (!buffer || !config.gemini.apiKey) return null;
  const r = await require('./ai')
    .geminiJson(null, [{ type: 'text', text: PROMPT }, { type: 'image', source: { media_type: mime || 'application/pdf', data: Buffer.from(buffer).toString('base64') } }], { feature: 'signed bill return check', timeoutMs: 60000 })
    .catch((e) => {
      store.log('bill-returns', 'signed bill not read: ' + String((e && e.message) || e).slice(0, 120));
      return null;
    });
  if (!r) return null;
  const lines = (Array.isArray(r.lines) ? r.lines : [])
    .map((l) => ({
      sr: Number.isFinite(Number(l && l.sr)) ? Number(l.sr) : null,
      partNo: String((l && l.partNo) || '').replace(/\s+/g, '').trim().slice(0, 40),
      name: String((l && l.name) || '').replace(/\s+/g, ' ').trim().slice(0, 80),
      qty: Number(l && l.qty) > 0 ? Number(l.qty) : null,
      written: String((l && l.written) || '').trim().slice(0, 40),
    }))
    .filter((l) => l.partNo || l.name)
    .slice(0, 40);
  const out = { marked: Boolean(r.marked) && (lines.length > 0 || Boolean(r.wholeBill)), wholeBill: Boolean(r.wholeBill), lines, invoiceNo: r.invoiceNo ? String(r.invoiceNo).slice(0, 40) : null, customer: r.customer ? String(r.customer).slice(0, 80) : null };
  return out.marked ? confirm(buffer, mime, out) : out;
}

// A SECOND LOOK BEFORE ANYONE IS TOLD (founder, 5 Dec; live, ATUL TRADING CO, CT-DL-26-27/4984: the warehouse's ticks
// beside each line and a circled "Box-3" were read as "R/T" on all 4 lines, and Prateek Sir was told of a return that
// was never written). Only what the first read found is asked about, one line at a time: is a return word really
// handwritten there? Only the lines seen again are kept. The second look failing: nobody is told on a guess.
const CONFIRM_PROMPT = (found) => `This is a signed delivery bill of Cartrend Auto Parts. A first reading said these lines are MARKED AS RETURNED by hand:
${found.wholeBill ? '- THE WHOLE BILL ("full return" written)\n' : ''}${found.lines.map((l, i) => `${i + 1}. ${l.partNo || ''} ${l.name || ''} — read as "${l.written || 'return'}"`).join('\n')}

Look again, slowly, at each of them. Say a line is returned ONLY if a RETURN WORD is really handwritten beside it or on it:
"return", "returned", "RTN", "R/T", "wapas" or "vapas" (in any hand, any case). NOT a return: a tick or check mark, a
circle or underline alone, a number, a quantity, a box / packing note ("Box-3", "B-2", "ctn"), a signature, a stamp, a date,
"OK", "received". When you cannot clearly read a return word there, it is NOT a return.

Reply with JSON only:
{"wholeBill": true|false, "lines": [{"n": <the number above>, "returned": true|false, "seen": "<the handwriting you actually see there>"}]}`;
async function confirm(buffer, mime, found) {
  const r = await require('./ai')
    .geminiJson(null, [{ type: 'text', text: CONFIRM_PROMPT(found) }, { type: 'image', source: { media_type: mime || 'application/pdf', data: Buffer.from(buffer).toString('base64') } }], { feature: 'signed bill return check (second look)', timeoutMs: 60000 })
    .catch((e) => {
      store.log('bill-returns', 'second look failed: ' + String((e && e.message) || e).slice(0, 120));
      return null;
    });
  if (!r) return null; // not read: looked at again on the next event, never told on the first read alone
  const said = new Map((Array.isArray(r.lines) ? r.lines : []).map((x) => [Number(x && x.n), x || {}]));
  const kept = found.lines.filter((l, i) => said.get(i + 1) && said.get(i + 1).returned === true);
  const dropped = found.lines.filter((l) => !kept.includes(l));
  const wholeBill = Boolean(found.wholeBill && r.wholeBill === true);
  if (dropped.length || (found.wholeBill && !wholeBill)) {
    store.log('bill-returns', `second look: ${dropped.length ? 'not a return — ' + dropped.map((l, i) => `${l.partNo} (seen: "${String((said.get(found.lines.indexOf(l) + 1) || {}).seen || '').slice(0, 30)}")`).join(', ') : ''}${found.wholeBill && !wholeBill ? ' whole bill not confirmed' : ''}`);
  }
  return { ...found, wholeBill, lines: kept, marked: kept.length > 0 || wholeBill };
}

function text({ customer, invoiceNo, so, found, fromPhoto }) {
  const head = `↩️ *Return marked on ${fromPhoto ? 'a bill photo the customer sent' : 'the signed bill'}*\n${customer || 'Customer'}\n🧾 ${invoiceNo ? 'Bill ' + invoiceNo : ''}${invoiceNo && so ? ' · ' : ''}${so ? 'Order ' + so : ''}`;
  const body = found.lines.length
    ? found.lines.map((l) => `• *${l.partNo || '—'}*${l.name ? ' — ' + l.name : ''}${l.qty ? ' × ' + l.qty : ''}${l.written ? `\n   _written: "${l.written}"_` : ''}`).join('\n')
    : '• The whole bill is marked as returned.';
  return `${head}\n\n${body}\n\nPlease check the ${fromPhoto ? 'photo' : 'signed bill'} (attached) and arrange the return.`;
}

// ONE SIGNED BILL. ev: { so, podOrder, podId, customer, buyerId, dealerId, invoiceNo, at }. -> how many were told.
async function check(bot, ev) {
  if (String(process.env.BILL_RETURNS || 'on').toLowerCase() === 'off') return 0;
  if (!bot || !bot.transport || !ev || !ev.so) return 0;
  const routes = require('./approvalRoutes');
  if (!routes.returnAnyone()) return 0; // nobody to tell: not read
  const at = ev.at ? Date.parse(String(ev.at).replace(' ', 'T')) : 0;
  if (at && Date.now() - at > MAX_AGE_MS) return 0;
  const key = `${ev.so}:${ev.podId || 'pod'}`;
  if (checked.get(key)) return 0;
  checked.set(key, Date.now());
  store.save();
  const portal = require('../integrations/dealerPortal');
  const pod = await portal.podFor(ev.podOrder || ev.so).catch((e) => {
    store.log('bill-returns', `order ${ev.so}: signed bill not fetched: ` + String((e && e.message) || e).slice(0, 100));
    return null;
  });
  if (!pod || !pod.found || !pod.buffer) {
    checked.delete(key); // looked for again on the next event
    store.save();
    return 0;
  }
  const found = await read(pod.buffer, pod.mime);
  if (!found) {
    checked.delete(key);
    store.save();
    return 0;
  }
  if (!found.marked) {
    store.log('bill-returns', `order ${ev.so}: signed bill read — no return marked`);
    return 0;
  }
  // Who: the category's list, and each sub-category that covers a returned part (by brand) or the customer's agent.
  let buyerId = ev.buyerId || null;
  if (!buyerId && ev.dealerId) buyerId = await portal.accountIdForDealer(ev.dealerId).catch(() => null);
  const customer = ev.customer || found.customer || '';
  const agent = buyerId ? await require('./customerAgent').agentFor(buyerId, customer).catch(() => null) : null;
  const brands = await require('./parts').brandsOf(found.lines.map((l) => l.partNo)).catch(() => new Map());
  const norm = (x) => String(x || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const lineBrands = found.lines.map((l) => brands.get(norm(l.partNo)) || '').filter(Boolean);
  const who = routes.returnRecipients({ agent: agent && agent.phone, brands: lineBrands });
  const invoiceNo = ev.invoiceNo || pod.invoiceNo || found.invoiceNo || null;
  const msg = text({ customer, invoiceNo, so: ev.so, found });
  const file = require('./signedBillName').file(invoiceNo || 'Order ' + ev.so, customer || pod.customer, pod.mime === 'application/pdf' ? '.pdf' : '.jpg');
  const caption = 'Signed bill — ' + (invoiceNo || 'Order ' + ev.so) + require('./signedBillName').tag(customer || pod.customer) + ' (return marked)';
  let told = 0;
  for (const phone of Object.keys(who)) {
    try {
      await require('./fyi').toOne(bot.transport, phone, 'Return on signed bill', msg);
      told++;
      // The bill itself. Inside the chat window: the file. Outside it (founder, 23 Nov: "send the signed bill pdf to
      // rahul and thakur also"): a PDF goes only in a template with a document header — BILL_TEMPLATE ("invoice_pdf":
      // "Your bill {{1}} for order {{2}} is attached."), the one the bills already go in.
      if (require('./escalation').windowOpen(phone)) {
        if (pod.mime === 'application/pdf' && bot.transport.sendDocument) await bot.transport.sendDocument(phone, pod.buffer, file, 'application/pdf', caption).catch(() => null);
        else if (bot.transport.sendImage) await bot.transport.sendImage(phone, pod.buffer, pod.mime, caption).catch(() => null);
      } else if (pod.mime === 'application/pdf' && bot.transport.sendDocumentTemplate) {
        const tpl = String(process.env.BILL_TEMPLATE || 'invoice_pdf').trim();
        await bot.transport
          .sendDocumentTemplate(phone, tpl, 'en', pod.buffer, file, [(invoiceNo || '-') + ' (signed, return marked)', `${ev.so}${customer ? ' - ' + customer : ''}`])
          .catch((e) => store.log('bill-returns', `order ${ev.so}: signed bill to ${phone} not sent in ${tpl}: ` + String((e && e.message) || e).slice(0, 100)));
      }
    } catch (e) {
      store.log('bill-returns', `order ${ev.so}: notice to ${phone} failed: ` + String((e && e.message) || e).slice(0, 100));
    }
  }
  const parts = found.lines.map((l) => l.partNo || l.name).join(', ') || 'whole bill';
  store.log('bill-returns', `order ${ev.so} (${customer || '?'}): return marked on the signed bill — ${parts}; told ${told} of ${Object.keys(who).length}`);
  try {
    require('./approvalLog').record({ kind: 'return_parts', id: 'RET-' + ev.so, at: new Date().toISOString(), customer, invoiceNo, so: ev.so, lines: found.lines, told: Object.keys(who) });
  } catch (_) {
    /* the log is a record only */
  }
  return told;
}

// A PHOTO OF OUR OWN BILL SENT IN CHAT (founder, 7 Dec; live: Goel Auto Spares sent bill CT-DL-26-27/4949 with
// "Air filter 6 PC Return" written by hand — in their group the two printed lines were answered as an enquiry, and in
// the personal chat the bot asked "Order punch kar dun?" and made a draft SO of the parts being sent back).
// A customer's photo the reader calls an invoice is read here first. Our bill (a CT-… invoice number):
//   * a return written on it -> the returns people (Approvals › "Returns marked on signed bill") are told with the
//     photo, and the customer hears it is noted; the same bill's return told once (7 days);
//   * nothing written -> it is not an order: the customer is asked what they want done with it.
// Another firm's bill (a list of parts to buy from us) or a photo not read: null, and the chat goes on as before.
const photoTold = require('./chatState').slot('billReturns.photoTold', { maxAgeMs: 7 * 24 * 60 * 60 * 1000 }); // '<invoice>|<parts>' -> when
const OUR_BILL = /^\s*CT[\s-]*[A-Z]{2}[\s-]*\d{2}[\s-]*\d{2}\s*\/\s*\d+/i;
async function fromPhoto(bot, { buffer, mime, chatId, caption }, t = (en, hi) => hi) {
  if (String(process.env.BILL_RETURNS || 'on').toLowerCase() === 'off' || !buffer) return null;
  const found = await read(buffer, mime || 'image/jpeg');
  if (!found || !found.invoiceNo || !OUR_BILL.test(found.invoiceNo)) return null;
  const inv = found.invoiceNo.replace(/\s+/g, '');
  if (!found.marked) {
    if (String(caption || '').trim()) return null; // they said what it is for: the agent answers that
    store.log('bill-returns', `${chatId}: photo of our bill ${inv} — no return written; asked what they want`);
    return {
      reply: t(
        `Got the photo of bill ${inv}. What would you like done with it — a return of some parts, or the same parts ordered again?`,
        `Bill ${inv} ki photo mil gayi ji. Iske saath kya karna hai — kuch parts return karne hain, ya yahi parts dobara mangwane hain?`,
      ),
    };
  }
  const list = found.lines.map((l) => `• *${l.partNo || l.name}*${l.qty ? ' × ' + l.qty : ''}`).join('\n') || t('• the whole bill', '• poora bill');
  const said = t(`Noted — return on bill ${inv}:\n${list}\n\nOur team will arrange the pickup and let you know.`, `Return note ho gaya ji — bill ${inv}:\n${list}\n\nHamari team return arrange karke aapko batayegi.`);
  const key = inv + '|' + (found.wholeBill ? 'all' : found.lines.map((l) => l.partNo).sort().join(','));
  if (photoTold.get(key)) {
    store.log('bill-returns', `${chatId}: return on ${inv} sent again — already told`);
    return { reply: said };
  }
  const routes = require('./approvalRoutes');
  const brands = await require('./parts').brandsOf(found.lines.map((l) => l.partNo)).catch(() => new Map());
  const norm = (x) => String(x || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const who = routes.returnRecipients({ brands: found.lines.map((l) => brands.get(norm(l.partNo)) || '').filter(Boolean) });
  if (!Object.keys(who).length) {
    store.log('bill-returns', `${chatId}: return on ${inv} — nobody set to be told; left to the agent`);
    return null;
  }
  const msg = text({ customer: found.customer, invoiceNo: inv, so: null, found, fromPhoto: true });
  const label = `Bill ${inv}${found.customer ? ' — ' + found.customer : ''} (return written, customer's photo)`;
  let told = 0;
  for (const phone of Object.keys(who)) {
    try {
      await require('./fyi').toOne(bot.transport, phone, 'Return on bill photo', msg);
      told++;
      if (require('./escalation').windowOpen(phone) && bot.transport.sendImage) await bot.transport.sendImage(phone, buffer, mime || 'image/jpeg', label).catch(() => null);
    } catch (e) {
      store.log('bill-returns', `${chatId}: return notice to ${phone} failed: ` + String((e && e.message) || e).slice(0, 100));
    }
  }
  if (!told) return null;
  photoTold.set(key, Date.now());
  store.save();
  store.log('bill-returns', `${chatId} (${found.customer || '?'}): return written on a photo of ${inv} — ${found.lines.map((l) => l.partNo || l.name).join(', ') || 'whole bill'}; told ${told} of ${Object.keys(who).length}`);
  try {
    require('./approvalLog').record({ kind: 'return_parts', id: 'RET-' + inv, at: new Date().toISOString(), customer: found.customer, invoiceNo: inv, so: null, lines: found.lines, told: Object.keys(who) });
  } catch (_) {
    /* the log is a record only */
  }
  return { reply: said, told };
}

module.exports = { check, read, fromPhoto, OUR_BILL, _text: text, _checked: checked, _photoTold: photoTold, PROMPT };
