'use strict';
// THE SALES AGENT PICKS THE PART (founder, 13 Oct: "agent always ask part
// which he not able to confirm the part to agent and if it has multiple
// option"). In a sales agent's own chat, a part the bot could not confirm —
// several parts fit, or nothing was found, or a part number the portal does
// not know — goes back to THAT agent as one numbered message:
//
//   ❓ Ye parts confirm kar dijiye:
//   1. "55810M50B00" ×4
//      a) 55810M50S00 — Brake Pad | Front | Baleno
//      b) 55810M50S10 — …
//   2. "Cartend ka horn" ×10   (kuch close nahi mila — part no. likhiye)
//   Reply: 1a 2 CTHNKAM889WP — "no" = nahi chahiye, "pata nahi" = Prateek Sir se poochun
//
// Their picks go in the cart and are learned (the next time those words come
// in, nobody is asked); only "pata nahi" goes on to Prateek Sir. A customer's
// own chat is not this: there Prateek Sir is asked, as before.
const store = require('../store');
const chatState = require('./chatState');

const picks = chatState.slot('agentPick', { maxAgeMs: 3 * 24 * 60 * 60 * 1000 }); // chatId -> { id, items, answers, source, customer, phone, asker, at }
const LETTERS = 'abcdefghij';
// The whole name, so two options that differ only at the end (size, car, pack)
// can be told apart (founder, 29 Oct: "PERFOMAX | KWID/TRIBER/DUSTER | 5W40
// 8000 | 3" was cut at 45 characters).
// The portal's own "#PARTNO" piece is left out (it can hold a space: "#5W30 3.5LTR MOTUL").
const clean = (n) => String(n || '').split('|').map((x) => x.trim()).filter((x) => x && !x.startsWith('#')).join(' | ');

// A sales agent's chat (not a customer's): only there the agent is asked.
function isAgentChat(phone) {
  try {
    return require('./salesOrder').isSalesPerson(String(phone || '').replace(/@.*$/, ''));
  } catch (_) {
    return false;
  }
}

const get = (chatId) => picks.get(chatId) || null;

// Stock and MRP of an option, when the list looked them up (core/listJob).
const stockOf = (o, t) =>
  o.available == null ? '' : ` · ${o.mrp ? 'MRP ₹' + Math.round(o.mrp).toLocaleString('en-IN') + ' · ' : ''}${o.available > 0 ? t(`✅ ${o.available} available`, `✅ ${o.available} available`) : t('❌ not in stock', '❌ stock nahi')}`;
const optLine = (o, k, t) => `   ${LETTERS[k]}) ${o.partNo}${o.name ? ' — ' + clean(o.name) : ''}${stockOf(o, t)}`;
// The heading of one line, as for a single part (founder, 7 Nov): a number not on the portal is said to be so.
function head(it, i, t) {
  const qty = it.qty > 1 ? ' ×' + it.qty : '';
  if (it.notOnPortal && (it.options || []).length) return `*${i + 1}.* ${t(`You wrote *${it.item}*${qty}. We did not find that number; the closest:`, `Aapne *${it.item}*${qty} likha tha. Ye number nahi mila; sabse milta-julta:`)}`;
  if (it.notOnPortal) return `*${i + 1}.* *${it.item}*${qty} – Not Available`;
  return `*${i + 1}.* "${it.item}"${qty}`;
}

function text(rec, t) {
  // A customer's own list: they choose; plain words, no names of our people.
  if (rec.forCustomer) {
    const rows = rec.items
      .map((it, i) => `${head(it, i, t)}\n` + (it.options || []).map((o, k) => optLine(o, k, t)).join('\n'))
      .join('\n\n');
    return `❓ *Inme se kaunsa chahiye, bata dijiye:*\n\n${rows}\n\nJawab aise bhejiye: *1a 2b* — *no* = nahi chahiye`;
  }
  const body = rec.items
    .map((it, i) => {
      const opts = (it.options || []).map((o, k) => optLine(o, k, t)).join('\n');
      const none = it.notOnPortal ? t('   (the number is not on the portal, nothing of the same kind either — type the right part no., or *no*)', '   (ye number portal par nahi hai, isi tarah ka part bhi nahi mila — sahi part no. likhiye, ya *no*)') : t('   (nothing close found — type the part no.)', '   (kuch close nahi mila — part no. likhiye)');
      return `${head(it, i, t)}\n${opts || none}`;
    })
    .join('\n\n');
  return t(
    `❓ *Please confirm ${rec.items.length === 1 ? 'this part' : 'these ' + rec.items.length + ' parts'}*${rec.customer && rec.customer.name ? ' — ' + rec.customer.name : ''}:\n\n${body}\n\n*Reply in one message:* number + letter, or the part no. — e.g. *1a 2 16510M65L10*. *no* = not needed, *pata nahi* = I ask Prateek Sir.`,
    `❓ *${rec.items.length === 1 ? 'Ye part' : 'Ye ' + rec.items.length + ' parts'} confirm kar dijiye*${rec.customer && rec.customer.name ? ' — ' + rec.customer.name : ''}:\n\n${body}\n\n*Ek message mein reply:* number + letter, ya part no. — jaise *1a 2 16510M65L10*. *no* = nahi chahiye, *pata nahi* = Prateek Sir se poochun.`,
  );
}

// -> the record (the question is sent after the reply when it can be).
async function ask(bot, { chatId, phone, customer, items, source = 'agent', asker = null, afterReply = false, forCustomer = false }) {
  if (!bot || !bot.transport || !chatId || !items || !items.length) return null;
  const rec = {
    id: 'AP-' + Date.now().toString(36).toUpperCase(),
    items: items.slice(0, 20).map((it) => ({ item: String(it.item), qty: Math.max(1, Number(it.qty) || 1), ...(it.notOnPortal ? { notOnPortal: true } : {}), options: (it.options || []).filter((o, i, all) => o && o.partNo && all.findIndex((y) => y.partNo === o.partNo) === i).slice(0, 10) })),
    answers: {},
    source,
    forCustomer: Boolean(forCustomer),
    customer: customer ? { buyerId: customer.buyerId, name: customer.name || null, branchId: customer.branchId || null, phone: customer.phone || null } : null,
    phone: phone || String(chatId).split('@')[0],
    asker,
    at: Date.now(),
  };
  // A LIST'S QUESTIONS, ONE AT A TIME, ON THE CHOOSE CARD (founder, 30 Nov) — every part in them has an option in stock.
  if (source === 'list' && rec.items.every((it) => (it.options || []).length)) {
    rec.oneByOne = true;
    rec.cards = true;
    rec.cursor = 1;
  }
  picks.set(chatId, rec);
  const send = async () => {
    const q = rec.oneByOne ? oneText(rec, require('./lang').for(chatId)) : text(rec, require('./lang').for(chatId));
    const id = await bot.transport.sendToChat(chatId, q);
    if (bot.recordOutgoing) bot.recordOutgoing(chatId, id, q);
    store.log('agent-pick', `${chatId}: asked the agent to confirm ${rec.items.length} part(s) (${rec.id})`);
  };
  if (afterReply && bot.afterReply) bot.afterReply(chatId, () => send().catch(() => {}));
  else await send().catch((e) => store.log('agent-pick', `${chatId}: question not sent: ` + String((e && e.message) || e).slice(0, 80)));
  return rec;
}

// "1a 2b 3 16510M65L10 4 no 5 pata nahi" -> { n: answer } ('PARTNO' | 'no' |
// 'prateek'), or null when the message is not an answer list. With one part
// asked, a bare "a" or a bare part number is its answer.
function read(rec, body) {
  const text = String(body || '').trim();
  if (!text) return null;
  const out = {};
  const pick = (it, ans) => {
    const a = String(ans).trim();
    if (/^(pata\s*nahi|pta\s*nahi|nahi\s*pata|prateek|don'?t\s*know|not\s*sure)$/i.test(a)) return 'prateek';
    if (/^(no|nahi|nhi|nahi\s*chahiye|not\s*needed|cancel)$/i.test(a)) return 'no';
    if (/^[a-j]$/i.test(a)) {
      const o = (it.options || [])[LETTERS.indexOf(a.toLowerCase())];
      return o ? o.partNo : null;
    }
    if (/^(?=[A-Za-z0-9-]*\d)[A-Za-z0-9][A-Za-z0-9-]{4,}$/.test(a)) return a.toUpperCase();
    return null;
  };
  if (rec.items.length === 1) {
    const one = pick(rec.items[0], text.replace(/^1\s*[-:.)]?\s*/, ''));
    if (one) return { 1: one };
  }
  // The serial number is set apart from a part-number answer — by a space or
  // "-:.)" — so a part number that starts with digits is never split (24 Oct,
  // live, Ronak: "12860M83M00" was read as part 12 = "860M83M00"). Only a
  // letter option may follow it directly ("1a 2b").
  const re = /(?:^|[\s,;\n])(\d{1,2})(?:\s*[-:.)]\s*|\s+|(?=[a-j](?![a-z0-9])))(pata\s*nahi|pta\s*nahi|nahi\s*pata|prateek|nahi\s*chahiye|[a-j](?![a-z0-9])|no|nahi|nhi|(?=[A-Za-z0-9-]*[0-9])[A-Za-z0-9][A-Za-z0-9-]{4,})/gi;
  let m;
  while ((m = re.exec(text))) {
    const n = Number(m[1]);
    const it = rec.items[n - 1];
    if (!it) continue;
    const a = pick(it, m[2]);
    if (a) out[n] = a;
  }
  // An answer list, not a sentence that happens to hold numbers.
  const rest = text.replace(re, ' ').replace(/[\s,;.:\-]+/g, ' ').trim();
  if (!Object.keys(out).length || rest.split(' ').filter((w) => w.length > 2).length > 2) return null;
  return out;
}

// ONE BY ONE (founder, 19 Oct, live, Shubham Maurya: "ek ek karke pucho" to
// six parts at once, and the bot went on to the cart). The open question is
// asked one part at a time: that part and its options alone; each answer
// ("a", a part no., "no", "pata nahi") is for that part, then the next.
function oneText(rec, t) {
  const n = rec.cursor || 1;
  const it = rec.items[n - 1];
  if (!it) return null;
  // THE CHOOSE CARD (founder, 30 Nov: "which part has multiple similar part (only available) ask one by one each part
  // question to choose ... very easy to understand"): what they asked, then each part in stock with its MRP, discount,
  // final rate and stock.
  if (rec.cards) {
    const rs = (v) => '₹' + Number(v || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const opts = (it.options || []).map((o, k) => {
      const priced = Number(o.rate) > 0;
      const price = o.mrp ? `MRP ${rs(o.mrp)}${priced ? ` · ${o.pct > 0 ? Math.round(o.pct * 100) / 100 + '% off' : 'no discount'} · Final rate ${rs(o.rate)}/pc` : ''}` : '';
      const stock = o.available == null ? '' : o.available >= it.qty ? `✅ ${o.available} available` : `🟡 ${it.qty} ${t('asked', 'mein se')} ${o.available} available`;
      return [`*${LETTERS[k]})* *${o.partNo}*`, o.name ? `   ${clean(o.name).slice(0, 80)}` : null, price ? `   ${price}` : null, stock ? `   ${stock}` : null].filter(Boolean).join('\n');
    });
    const many = (it.options || []).length > 1;
    return t(
      `❓ *Part ${n} of ${rec.items.length} — please choose*\nYou wrote *${it.item}* × ${it.qty} — ${it.notOnPortal ? 'that exact number was not found.' : 'several parts fit.'}\n${many ? 'In stock and close to it:' : 'In stock and close to it:'}\n\n${opts.join('\n\n')}\n\nReply: *${many ? 'a / b' : 'a'}* — or *no* (not needed)`,
      `❓ *Part ${n} of ${rec.items.length} — ye chuniye*\nAapne *${it.item}* × ${it.qty} likha tha — ${it.notOnPortal ? 'exact number nahi mila.' : 'kai part milte hain.'}\nMilta-julta jo stock mein hai:\n\n${opts.join('\n\n')}\n\nJawab: *${many ? 'a / b' : 'a'}* — ya *nahi* (ye part nahi chahiye)`,
    );
  }
  const opts = (it.options || []).map((o, k) => `   ${LETTERS[k]}) ${o.partNo}${o.name ? ' — ' + clean(o.name) : ''}`).join('\n');
  const left = rec.items.filter((x) => rec.answers[x.item] === undefined).length;
  return t(
    `❓ *Part ${n} of ${rec.items.length}*${rec.customer && rec.customer.name ? ' — ' + rec.customer.name : ''}:\n\n"${it.item}"${it.qty > 1 ? ' ×' + it.qty : ''}\n${opts || '   (nothing close found — type the part no.)'}\n\nReply ${opts ? 'with the letter (a, b…) or ' : 'with '}the part no. — *no* = not needed, *pata nahi* = I ask Prateek Sir. (${left} left)`,
    `❓ *Part ${n} / ${rec.items.length}*${rec.customer && rec.customer.name ? ' — ' + rec.customer.name : ''}:\n\n"${it.item}"${it.qty > 1 ? ' ×' + it.qty : ''}\n${opts || '   (kuch close nahi mila — part no. likhiye)'}\n\n${opts ? 'Letter (a, b…) ya part no. bhejiye' : 'Part no. bhejiye'} — *no* = nahi chahiye, *pata nahi* = Prateek Sir se poochun. (${left} baaki)`,
  );
}
// Switch the open question to one at a time. -> the first question, or null.
function oneByOne(chatId) {
  const rec = get(chatId);
  if (!rec) return null;
  rec.oneByOne = true;
  rec.cursor = rec.items.findIndex((it) => rec.answers[it.item] === undefined) + 1 || 1;
  picks.set(chatId, rec);
  store.log('agent-pick', `${chatId}: ${rec.id} asked one part at a time (from ${rec.cursor})`);
  return oneText(rec, require('./lang').for(chatId));
}

// Their reply. -> null (not an answer) | { done: false, left, next? } | { done: true, rec, picked, notNeeded, toPrateek }
function answer(chatId, body) {
  const rec = get(chatId);
  if (!rec) return null;
  let got = null;
  if (rec.oneByOne) {
    // The part asked now: its letter or number alone; "3b" style still works.
    const cur = rec.items[(rec.cursor || 1) - 1];
    const one = cur ? read({ ...rec, items: [cur] }, body) : null;
    got = one && one[1] ? { [rec.cursor || 1]: one[1] } : read(rec, body);
  } else got = read(rec, body);
  if (!got) return null;
  for (const [n, a] of Object.entries(got)) rec.answers[rec.items[Number(n) - 1].item] = a;
  const left = rec.items.map((it, i) => (rec.answers[it.item] === undefined ? i + 1 : null)).filter(Boolean);
  if (left.length) {
    if (rec.oneByOne) rec.cursor = left[0];
    picks.set(chatId, rec);
    return { done: false, left, rec, next: rec.oneByOne ? oneText(rec, require('./lang').for(chatId)) : null };
  }
  picks.delete(chatId);
  const picked = [];
  const notNeeded = [];
  const toPrateek = [];
  for (const it of rec.items) {
    const a = rec.answers[it.item];
    if (a === 'no') notNeeded.push(it);
    else if (a === 'prateek') toPrateek.push(it);
    else picked.push({ ...it, partNo: a });
  }
  return { done: true, rec, picked, notNeeded, toPrateek };
}

// What the agent picked is learned, so those words never need asking again.
function learn(picked, who) {
  for (const p of picked) {
    try {
      require('./knowledge').learnAlias(p.item, p.partNo, 'agent');
      require('./parts').rememberPhrase({ phrase: p.item, partNo: p.partNo, partName: null, source: 'agent' }).catch(() => {});
      store.log('agent-pick', `learned from ${who || 'the agent'}: "${p.item}" -> ${p.partNo}`);
    } catch (e) {
      store.log('agent-pick', `could not learn "${p.item}": ` + String((e && e.message) || e).slice(0, 80));
    }
  }
}

module.exports = { isAgentChat, ask, answer, read, learn, text, oneByOne, oneText, get, _picks: picks };
