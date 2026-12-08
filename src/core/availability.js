'use strict';
// Availability resolution. Replaces the old local-stock module: this process
// holds NO stock. Every answer comes from the Dealer Portal `analyze` call.
//
// Before asking the portal, each requested line passes through the learned
// alias map (core/knowledge.js) so a loose customer phrase — "clutch plate
// swift dzire petrol" — becomes the real part number a human taught us once.
const portal = require('../integrations/dealerPortal');
const knowledge = require('./knowledge');
const lang = require('./lang');
const config = require('../config');
const store = require('../store');

// Part numbers compare on letters+digits only (ProcureHub and the Dealer
// Portal both normalise this way): "DM-BP/1001" === "DMBP1001".
function normPart(v) {
  return String(v == null ? '' : v).toUpperCase().replace(/[^A-Z0-9]+/g, '');
}

// Loose name comparison for cart operations ("remove oil filter").
function sameItem(a, b) {
  const x = String(a == null ? '' : a).toLowerCase().trim();
  const y = String(b == null ? '' : b).toLowerCase().trim();
  if (!x || !y) return false;
  if (x === y) return true;
  if (normPart(x) && normPart(x) === normPart(y)) return true;
  return x.includes(y) || y.includes(x);
}

// A token that looks like a part number rather than a product name.
// Is the whole phrase a part number? The rule lives in core/partish: one
// token carrying BOTH letters and digits, never a car, never a question.
// This used to say yes to "2025 Swift" and "wiper blade 18 inch", and both
// went to the portal as part numbers.
function looksLikePartNumber(text) {
  return require('./partish').isPartNumber(text);
}

// Customers write the description AND the number together: "wiper bottel pipe
// 38402M72R00", "radiator cap 17920M75F00", "hendal 82802M81A60-5pk". The
// number is right there, but sending the whole phrase to the portal as a part
// number finds nothing — 60 of 74 escalations in one replay were this, every
// one of them answerable without troubling a person.
//
// A part number is the token holding BOTH a letter and a digit; a bare year
// ("2025") or a bare word never qualifies.
const EMBEDDED_PART_RE = /\b(?=[A-Za-z0-9-]*[A-Za-z])(?=[A-Za-z0-9-]*[0-9])[A-Za-z0-9][A-Za-z0-9-]{4,}\b/g;

// The part number inside a line that also carries words, or null. A Maruti
// number printed with spaces ("33400 M 68K31") is joined back together
// first - only "68K31" used to come out of those.
function extractPartNo(text) {
  const p = require('./partish');
  if (p.isPartNumber(text)) return null; // it IS the number; nothing to extract
  return p.partNumber(text);
}

// Names we can offer the message parser for matching. Sourced from what we
// have actually learned, not from a local stock table (there isn't one).
function catalogNames() {
  return knowledge.aliasNames();
}

// Ask the Dealer Portal about a batch of requested lines.
// lines: [{ item, qty }]  ->  resolved lines (see dealerPortal.normaliseLine)
// A part number the pricing call does not know, that the portal's own
// catalogue search finds perfectly well. Measured on the Kalra Motor replay
// (12 Sep), all of these went to a person for want of this one lookup:
//   "510M52M01"   -> 82510M52M01     (vision lost the first two characters)
//   "2322M50S00"  -> 72322M50S00
//   "23856-79M00" -> 23856M79M00     (the label prints a hyphen, the portal an M)
// Only an UNAMBIGUOUS match is taken - one row, and our number must sit at the
// end of it - because quoting the wrong part is worse than asking a person.
// "26300-02752", "90915-YZZD2", "43430-0K021": groups joined by a hyphen or a
// space, the way Hyundai, Kia and Toyota print them. The portal stores most
// of these WITHOUT the hyphen - 13 Sep, live: "26300-02752" is Invalid Part
// No, "2630002752" is FILTER ASSY-ENGINE OIL | HYUNDAI. All digits is fine
// here: the groups are what make it a part number and not a phone number.
const GROUPED_PART = /^[A-Za-z0-9]{3,}(?:[- ][A-Za-z0-9]{2,}){1,3}$/;
function groupedPart(text) {
  const t = String(text || '').trim();
  return GROUPED_PART.test(t) && /\d/.test(t) && t.replace(/[^A-Za-z0-9]/g, '').length >= 8 ? t : null;
}

async function repairUnknown(prepared, resolved, ctx) {
  const partish = require('./partish');
  const stuck = [];
  const askedAs = new Map();
  for (let i = 0; i < resolved.length; i++) {
    // Only a real part-number shape is worth a catalogue search. Without
    // this, "2025 Swift" would be searched and could match a Swift part.
    if (!resolved[i] || resolved[i].source !== 'unidentified') continue;
    const candidate =
      prepared[i].partNo && (partish.isPartNumber(prepared[i].partNo) || groupedPart(prepared[i].partNo))
        ? prepared[i].partNo
        : groupedPart(prepared[i].item) || (require('./partHunt').codeSizeOf(prepared[i].item) ? String(prepared[i].item).trim() : null);
    if (candidate) {
      stuck.push(i);
      askedAs.set(i, candidate);
    }
  }
  if (!stuck.length) return resolved;

  const norm = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const fixes = new Map();
  // A handwritten list of 22 parts had 13 stuck; six repairs left seven of
  // them to a person (13 Sep, live).
  const lookalike = require('./parts/lookalike');
  for (const i of stuck.slice(0, 30)) {
    const asked = askedAs.get(i);
    // A TRADE CODE AND A SIZE ("CTWB 18" -> CTWBSI26P-18INCH): one row that
    // starts with the code and carries the size (core/parts/codeSize).
    if (require('./partHunt').codeSizeOf(asked)) {
      const partsIndex = require('./parts');
      const cs = await require('./parts/codeSize')
        .resolve(asked, async (code) => {
          const own = partsIndex.enabled() ? (await partsIndex.containing(code, 400).catch(() => null)) || [] : [];
          return own.length ? own : ((await portal.searchByName(code, 50).catch(() => null)) || {}).top || [];
        })
        .catch(() => null);
      if (cs && cs.status === 'found') {
        fixes.set(i, cs.candidates[0].partNo);
        store.log('avail', `"${asked}" read as code ${cs.reading.code} size ${cs.reading.size}: ${cs.candidates[0].partNo}`);
        continue;
      }
    }
    const variants = [asked];
    // A look-alike letter for a digit ("16510M66LIO"): the number up to it,
    // so the literal search still reaches its neighbours (compared folded below).
    const bare = norm(asked);
    const odd = bare.search(/[ODQILSBZG]/);
    if (odd >= 5 && odd < bare.length) variants.push(bare.slice(0, odd));
    // The same groups with nothing between them (Hyundai, Kia, Toyota) ...
    if (/[- ]/.test(asked)) variants.push(asked.replace(/[- ]+/g, ''));
    // ... or an M where the label printed a hyphen (Maruti).
    if (asked.indexOf('-') >= 0) variants.push(asked.split('-').join('M'));
    for (const v of variants) {
      let rows = [];
      try {
        rows = ((await portal.searchByName(v)) || {}).top || [];
      } catch (e) {
        store.log('avail', 'catalogue search for ' + v + ' failed: ' + String((e && e.message) || e).slice(0, 90));
      }
      const want = norm(v);
      let hit = rows.filter((r) => {
        const got = norm(r.partNo);
        return got === want || got.endsWith(want);
      });
      // THE SAME PART IN A PACK (15 Oct, live, Ronak: "77220M82P00 =
      // 77220M82P005PK … PART KO AISE SERCH KIYA KRO") — the portal keeps
      // some parts only as their pack, "<number>5PK", "<number>10PK". For
      // our agents (ctx.packVariants); a customer is offered it instead.
      if (!hit.length && ctx && ctx.packVariants) hit = rows.filter((r) => {
        const got = norm(r.partNo);
        return got.startsWith(want) && /^\d{1,3}PK$/.test(got.slice(want.length));
      });
      // Not the literal number: the one that reads the same with look-alike
      // characters ("LIO" / "L10") — only when exactly one does.
      if (!hit.length) hit = rows.filter((r) => lookalike.same(r.partNo, asked));
      if (hit.length === 1) {
        fixes.set(i, hit[0].partNo);
        store.log('avail', 'part ' + asked + ' not in the pricing call; catalogue says ' + hit[0].partNo);
        break;
      }
    }
  }
  if (!fixes.size) return resolved;

  const retry = [...fixes.keys()].map((i) => ({ ...prepared[i], item: fixes.get(i), partNo: fixes.get(i) }));
  let again = [];
  try {
    // The same call the first attempt made: a known customer gets their rate,
    // MRP and GST on the repaired line too, not a bare availability answer.
    again = (ctx && (ctx.accountId || ctx.buyerId) ? await portal.commercialAnalyze(retry, ctx) : null) || (await portal.analyze(retry, ctx));
  } catch (e) {
    store.log('avail', 'retry after catalogue repair failed: ' + String((e && e.message) || e).slice(0, 110));
    return resolved;
  }
  const out = resolved.slice();
  [...fixes.keys()].forEach((i, n) => {
    if (again[n]) out[i] = { ...again[n], _repairedFrom: askedAs.get(i) };
  });
  return out;
}

const BATCH = Math.max(5, Number(process.env.ANALYZE_BATCH) || 15);

async function resolve(lines, ctx) {
  // A PART NUMBER WITH A SPACE IN IT ("CT001 GREEN", 8 Oct, live, Bhupendra):
  // the number reader cut it to "CT001", which is 35 other parts. A line that
  // IS a catalogue number, written with or without its space, is used whole.
  // And the other way round (founder, 28 Oct, Surender's pvc tape.csv:
  // "PVA30480GREEN" is the portal's "PV A30 480 GREEN" — searched as typed,
  // the portal found nothing): every line with a digit in it is looked up.
  const whole = await require('./parts')
    .exactNumbers((lines || []).map((l) => l && l.item).filter((x) => /\d/.test(String(x || ''))))
    .catch(() => null);
  // Last guard before the portal. A blank part number is rejected with a 422
  // that takes the whole batch down with it, so a single bad line from any
  // parser path would lose every good line beside it.
  const prepared = (lines || [])
    .filter((l) => l && String(l.item || '').trim())
    .map((l) => {
    // "71751M67P00 - SPK": the 5-pack, by its portal number (partish.packNumber).
    const pack = require('./partish').packNumber(l.item);
    if (pack) l = { ...l, item: pack, desc: l.desc || String(l.item) };
    const exact = whole && whole.get(String(l.item || '').toUpperCase().replace(/[^A-Z0-9]/g, ''));
    if (exact) l = { ...l, item: exact };
    const alias = knowledge.lookupAlias(l.item);
    return {
      item: l.item,
      // alias wins; then a part number embedded in the customer's words; then
      // the phrase itself if it already IS a part number.
      partNo:
        exact ||
        alias ||
        extractPartNo(l.item) ||
        (looksLikePartNumber(l.item) ? require('./partish').joined(l.item) : null),
      qty: Number(l.qty) || 1,
      ref: l.ref || null, // the customer's own order number, if their file had one
      key: l.key || null, // identifies THIS row, so identical rows stay apart
      desc: l.desc || '', // the customer's own description, echoed back untouched
      // The customer never said how many. Carried through so the bot can ask
      // instead of quietly ordering one.
      qtyMissing: Boolean(l.qtyMissing),
      _aliased: Boolean(alias),
    };
  });

  // The commercial answer first: stock AND this customer's rate, MRP,
  // discount, tax and TAT in one call. It needs the customer's account, so a
  // number the portal does not know still goes down the old road - which
  // answers availability perfectly well, just without any money on it.
  let answered = null;
  // Was this priced for the person ASKING, or merely priced? The difference
  // decides whether the rate may be repeated to them (see describe/priceOf).
  // config.dealerPortal.listPriceAccountId is the fallback used to read MRP
  // for a number the portal does not know — its discount is not theirs.
  const ownAccount = Boolean(
    ctx &&
      (ctx.accountId || ctx.buyerId) &&
      String(ctx.accountId || ctx.buyerId) !== String(config.dealerPortal.listPriceAccountId || ''),
  );
  // A number the portal does not know still gets an MRP, by pricing against
  // the fallback account. Only the MRP is then repeatable (ownAccount is
  // false above), so the customer hears "MRP Rs.799" and never that account's
  // negotiated Rs.187. Without this, an unregistered customer got no money
  // information at all and every "Price" went to a person.
  const priceCtx =
    ctx && (ctx.accountId || ctx.buyerId)
      ? ctx
      : config.dealerPortal.listPriceAccountId
        ? { ...(ctx || {}), accountId: config.dealerPortal.listPriceAccountId }
        : null;

  // A LONG LIST IN BATCHES (19 Oct, live, Shubham Singh Rajput: 79 lines in
  // one call — the portal took over 20 s, every call timed out, and the cart
  // got lines with no price, no MRP and no discount). 15 lines a call, two at
  // a time; a batch that fails falls back on its own.
  const one = async (batch) => {
    let got = null;
    let priceMissed = false;
    if (priceCtx) {
      try {
        got = await portal.commercialAnalyze(batch, priceCtx);
      } catch (e) {
        // ONE PART ON THE PORTAL TWICE (HTTP 409 "Duplicate active ERP products exist for part …"; founder, 28 Nov,
        // live 51000M82P10): the rest of the batch is priced without it; that part goes to analyze, which sets it aside.
        const dup = String((e && e.message) || e).match(/Duplicate active ERP products exist for part ([A-Za-z0-9][A-Za-z0-9\-\/.]*)/i);
        const key = (x) => String(x || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
        const isDup = (l) => dup && key(l.partNo || l.item) === key(dup[1].replace(/[.]+$/, ''));
        if (dup && batch.some(isDup) && batch.length > 1) {
          store.log('avail', `${dup[1]} is on the portal twice — the other ${batch.filter((l) => !isDup(l)).length} part(s) priced without it`);
          const rest = batch.filter((l) => !isDup(l));
          const [restGot, dupGot] = await Promise.all([one(rest), portal.analyze(batch.filter(isDup), ctx)]);
          let r = 0;
          let d = 0;
          return batch.map((l) => (isDup(l) ? dupGot[d++] : restGot[r++]));
        }
        // NO ANSWER IN 45 s: ONE MORE TRY, AND THE CHAT IS TOLD TO WAIT (founder, 30 Nov: "after 45 sec still not get
        // response bot retry for another 45 sec and tell agent/customer we are checking. please wait a minute"; live,
        // Nirmal's "abro masking tape": the options went out with no name, MRP or rate). Only when the turn still has
        // room for it; a long list in the background just tries again.
        const slow = /timeout|timed out|aborted/i.test(String((e && e.message) || e)) && !(e && e.paused);
        const td = require('./turnDeadline');
        if (slow && td.left() > 50 * 1000) {
          store.log('avail', `commercial-analyze: no answer — trying once more (${batch.length} line(s))`);
          await td.pleaseWait();
          try {
            got = await portal.commercialAnalyze(batch, priceCtx);
          } catch (e2) {
            store.log('avail', 'commercial-analyze failed again, falling back: ' + String((e2 && e2.message) || e2).slice(0, 120));
          }
          if (got) return got;
        } else if (!(e && e.paused)) store.log('avail', 'commercial-analyze failed, falling back: ' + String((e && e.message) || e).slice(0, 120));
        priceMissed = true;
      }
    }
    if (got) return got;
    // Priced for nobody (the price check did not answer): marked, so the card says the rate is still to come, not
    // "on choosing the customer" when the customer is chosen (core/partCard).
    const plain = await portal.analyze(batch, ctx);
    return priceMissed && Array.isArray(plain) ? plain.map((l) => (l ? { ...l, priceMissed: true } : l)) : plain;
  };
  const size = require('./patience').batch(BATCH);
  if (prepared.length <= size) answered = await one(prepared);
  else {
    const parts = [];
    for (let i = 0; i < prepared.length; i += size) parts.push(prepared.slice(i, i + size));
    const outs = new Array(parts.length);
    let next = 0;
    await Promise.all(
      [0, 1].map(async () => {
        while (next < parts.length) {
          const j = next++;
          outs[j] = await one(parts[j]);
        }
      }),
    );
    answered = outs.flat();
    store.log('avail', `${prepared.length} lines priced in ${parts.length} batches of up to ${size}`);
  }
  const resolved = await repairUnknown(prepared, answered, ctx);

  // Keep the customer's own wording in replies — they recognise what they
  // typed, not our internal part name.
  return resolved.map((r, i) => {
    // A part a human has already confirmed is a REAL part we simply do not
    // stock must never go back to that human. They said "this number is
    // correct" once; asking again is the repetition this whole flow exists to
    // remove. The customer hears "on order, about a week" instead.
    const out =
      r.source === 'unidentified' && prepared[i].partNo && knowledge.isOnOrder(prepared[i].partNo)
        ? { ...r, source: 'unavailable', eta: `on order — ETA = ${config.onOrderEtaDays} days` }
        : r;
    return {
    ...out,
    // Only true when the portal priced against this customer's own account.
    pricedForCustomer: ownAccount,
    requested: prepared[i].item,
    item: out.item || prepared[i].item,
    // Dropping this here collapsed four of the customer's orders back into
    // one flat list the moment availability was resolved.
      ref: prepared[i].ref,
      key: prepared[i].key,
      desc: prepared[i].desc,
      qtyMissing: prepared[i].qtyMissing,
    };
  });
}

// Catalogue lookup by NAME, for customers who write "Brake pad - 5" instead of
// a part number. `analyze` only speaks part numbers, so without this the line
// was unresolvable and the customer got nothing back at all.
// A question is not a part to look up, and neither is a car. One rule for
// all of it lives in core/partish.
//
// 12 Sep, live: "GST kitna lagega" went into the catalogue search, which
// drops words until something matches - and "GST" matched a row. The
// customer was answered with a part number they never mentioned, and it was
// recorded as a lost sale.
function notSearchable(query) {
  const p = require('./partish');
  return p.isQuestion(query) || p.isVehicle(query);
}

async function byName(query) {
  // A wide sample, because the FOLLOW-UP QUESTION is chosen from it: five rows
  // would show five cars and ask "which of these?" when the catalogue actually
  // holds 270. Only a few are ever shown to the customer.
  if (notSearchable(query)) {
    store.log('avail', 'not searched as a part (' + require('./partish').classify(query) + '): ' + String(query).slice(0, 40));
    return { total: 0, top: [] };
  }
  // ASKED ONCE A COUPLE OF MINUTES (QA review, 7 Oct): one hunt sends the same
  // words to the portal from three places, and the portal's own cache only
  // answers when it is down.
  // (Not for the test portal, whose stock the tests change under it.)
  const ck = portal.isMock ? null : String(query).toLowerCase().replace(/\s+/g, ' ').trim();
  const hit = ck && nameCache.get(ck);
  if (hit && Date.now() - hit.at < NAME_CACHE_MS) return hit.r;
  const r = await portal.searchByName(query, 60);
  const out = r && r.top ? r : { total: 0, top: [] };
  if (out.error) nameErrors++;
  if (ck && !out.error) nameCache.set(ck, { at: Date.now(), r: out });
  if (nameCache.size > 500) nameCache.delete(nameCache.keys().next().value);
  return out;
}
const NAME_CACHE_MS = 2 * 60 * 1000;
// When the portal's name search last FAILED (not "found nothing"): a search
// that found nothing while the portal was failing is unverified, not a no.
// Counted, not timed: two searches in the same millisecond are still told apart.
let nameErrors = 0;
const nameSearchErrors = () => nameErrors;
const nameCache = new Map();

// Is this something we should look up by name? Not a part number, not a
// question, not a car, and not a phrase a human has already taught us.
function isNameQuery(item) {
  const p = require('./partish');
  return p.isNameQuery(item) && !knowledge.lookupAlias(item);
}

// Convenience for a single line.
async function resolveOne(item, qty, ctx) {
  const [line] = await resolve([{ item, qty: qty || 1 }], ctx);
  return line;
}

// What to call this line back to the customer.
//
// When the customer typed the part number itself, echo the PORTAL's spelling,
// not theirs: they type "13780m68p01" and the catalogue says "13780M68P01".
// Quoting it back in their lowercase looks like a different part, and a dealer
// reading the reply cannot match it against a printed invoice. When they typed
// a name ("brake pad") that is not the part number at all, keep their words.
function displayName(line) {
  const asked = line.requested || line.item;
  if (line.partNo && sameItem(asked, line.partNo)) return line.partNo;
  return asked;
}

// Availability line for a quote. Kept to the length a person at a parts
// counter would actually type — the customer asked one thing, not for a
// paragraph. `eta` used to be appended to an already-"available" line, which
// read as "available (Rs.450) — available".
// What may be said about money for this line, as a short suffix.
//
// `pricedForCustomer` is set by resolve() only when the portal priced against
// the asking customer's own account. Without it the rate on the line is
// somebody else's, and only the MRP is repeatable.
// ONE MATCH IS NOT THE SAME AS THE RIGHT MATCH.
//
// 23 Sep: a customer asked for "Cartend wiper blade 17 number". The catalogue
// search drops words it cannot use, so the portal was asked for "wiper blade
// 17 number", returned exactly one row — WIPER BLADE 17 | FORTUNER / ENDEAVOUR
// / GLOSTER / XUV700 — and the bot quoted it. Right size, wrong brand, and
// "only one match" was doing all the work. Cartrends' own CTWBSI26P-16 Inch
// was sitting in the same catalogue.
//
// So a single hit is trusted only when it does not CONTRADICT the question:
// every distinctive word the customer used has to appear somewhere in the
// part's name or number. Words that describe nothing on their own are
// ignored, and so are the sizes, which the search already matched on.
//
// The Hindi half of that list earns its keep twice over now that a remembered
// PHRASE is matched against a new question (core/parts/aliases): both sides are
// somebody's own sentence, so the words they wrap a part in decide nothing and
// must not be read as a contradiction. "clutch plate chahiye swift KE LIYE"
// against "swift ka clutch plate chahiye" was refused on the word "liye" — the
// same part, the same car, sent back to a person over a postposition.
//
// How many, and in what packaging — "5 set", "1 pair", "2 box" — name nothing
// either. "Cartend ka Horan 5 SET" against a remembered "cartend horn" was
// refused on the word "set", which is a unit of counting, not a part.
const MATCH_FILLER =
  /^(number|no|nos|pcs|pc|piece|pieces|qty|quantity|set|sets|pair|pairs|pack|packet|box|dozen|ka|ki|ke|ko|hai|liye|lie|mujhe|hume|humein|bhai|chahiye|chaiye|chahiyega|wala|wali|lena|leni|jaldi|urgent|batao|bata|new|old|latest|original|genuine|orignal|model|type|size|sizes|inch|inches|for|the|and|with|please|plz|sir|kitne|kitna|kitni|kya|kaun|kaunsi|milega|milegi|price|rate|mrp|cost|stock|available|avl|dena|bhejo|bhej|bhejna|bhejiye)$/i;

// Words that name the SAME thing. A customer writes "Maruti Suzuki"; the
// catalogue writes "MARUTI". Treating the missing half as a contradiction
// would send every Maruti question to a list.
const SYNONYMS = [['maruti', 'suzuki', 'msil']];

// The trade's names for the same thing — dikki / back door, shocker /
// absorber, silencer / muffler … — live in core/partWords (QA review, 7 Oct).
function synonymsOf(word) {
  for (const group of SYNONYMS) if (group.includes(word)) return group;
  return require('./partWords').synonymsOf(word);
}
// "68p" names the model code inside a Maruti number (17700M68P00).
function codeMatches(word, partNo) {
  const code = require('./partWords').modelCodeIn(word);
  return Boolean(code) && String(partNo || '').toUpperCase().replace(/[^A-Z0-9]/g, '').includes(code);
}

// The words in a message that actually name something. Exported because the
// phrase memory (core/parts/aliases) compares one customer's sentence against
// another's and needs the same idea of which words carry meaning.
function distinctiveWords(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .filter((w) => w && w.length >= 3 && !MATCH_FILLER.test(w) && !/^\d+$/.test(w));
}

function matchTrustworthy(asked, row) {
  const words = (s) =>
    String(s || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim()
      .split(' ')
      .filter(Boolean);

  const theirs = distinctiveWords(asked);
  if (!theirs.length) return true; // nothing distinctive was said; the size matched

  const have = new Set(words(String(row.name || '') + ' ' + String(row.partNo || '')));
  for (const w of theirs) {
    let found = codeMatches(w, row.partNo);
    for (const alias of synonymsOf(w)) {
      for (const h of have) {
        // "cartend" against "cartrends", "bottel" against "bottle": dealers
        // spell by ear, and the first four letters carry it.
        if (h === alias || (h.length >= 4 && alias.length >= 4 && h.slice(0, 4) === alias.slice(0, 4))) {
          found = true;
          break;
        }
      }
      if (found) break;
    }
    if (!found) return false;
  }
  return true;
}

function priceOf(line) {
  const money = (n) => 'Rs.' + Math.round(Number(n));
  const rate = Number(line.rate);
  const mrp = Number(line.mrp);
  // MORE THAN ONE PIECE: the rate is per piece, and the line's total is said
  // (8 Oct, live, Alam: "544569100110C7 x10 — Rs.1202" read as ten for 1202).
  const qty = Math.max(1, Math.floor(Number(line.qty) || 1));
  const each = (n) => (qty > 1 ? `${money(n)}/pc` : money(n));
  const total = (n) => (qty > 1 ? ` · ${qty} pcs = Rs.${Math.round(Number(n) * qty).toLocaleString('en-IN')}` : '');
  if (line.pricedForCustomer && Number.isFinite(rate) && rate > 0) {
    // Their approved discount, shown as what it is: MRP, the % off, and the
    // price after it. (That GST is inside MRP is said by the agent from the
    // tool's discount.gstIncluded; "incl. 18% GST" in this line is the staff
    // analysis's own wording, and an availability answer must not read as one.)
    const pct = Number(line.discountPercent);
    if (Number.isFinite(mrp) && mrp > rate) {
      return (pct > 0 ? ` — ${each(rate)} (MRP ${money(mrp)} - ${pct}% discount)` : ` — ${each(rate)} (MRP ${money(mrp)})`) + total(rate);
    }
    return ` — ${each(rate)}` + total(rate);
  }
  if (Number.isFinite(mrp) && mrp > 0) return ` — MRP ${each(mrp)}` + total(mrp);
  return '';
}

// " · Veedol Take Off 4T 20W40 900ml" — the catalogue's name, when it says
// more than the number already shown; '' otherwise.
function partName(line, shown) {
  const n = String(line.name || line.description || '').replace(/\s+/g, ' ').trim();
  if (!n) return '';
  const norm = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (norm(n) === norm(shown) || norm(n) === norm(line.partNo)) return '';
  return ' · ' + n.slice(0, 70);
}

function describe(line, chatId) {
  const t = lang.for(chatId);
  const name = displayName(line);
  if (line.source === 'unknown') return `${name} - ` + t('checking, will confirm shortly', 'check karke batata hoon');
  if (line.source === 'unidentified')
    return `${name} - ` + t('confirming the exact part, will get back to you', 'exact part confirm karke batata hoon');
  // Founder's rule for a not-in-stock item: never say no, say when.
  if (line.source === 'unavailable') return `${name} - on order, ETA = ${config.onOrderEtaDays} days` + partName(line, name);
  // THE PRICE, WITHOUT BEING ASKED — but only a price that is theirs.
  //
  // The portal prices against an ACCOUNT. When it knows this customer it
  // prices for them, and that number is correct for them by definition. When
  // it does not (an unregistered number), the rate that comes back belongs to
  // whichever account the bot is logged in as — on 23 Sep that was 186.97
  // against an MRP of 799, a 76.6% discount belonging to account 3822 and to
  // nobody who was asking. MRP is public and is theirs to see; that account's
  // discount is not.
  const price = priceOf(line);
  // THE NUMBERS, for our own staff — this text is the desk's, and customers
  // are answered by the agent with its own rule (founder, 6 Oct: "It should
  // tell me how many pieces Cartrends has in stock immediately ... I have
  // this much Qty and This much I will procure in coming days").
  const have = Math.max(0, Math.floor(Number(line.available) || 0));
  const want = Math.max(1, Math.floor(Number(line.qty) || 1));
  // The part's NAME with its number (founder, 6 Oct: "also add part number
  // with part name") — at the end, so the number and quantity that lead the
  // line are what a swipe-reply onto it reads.
  const what = partName(line, name);
  if (line.partial) {
    const now = Math.min(have, want);
    return (
      `${name} x${want} - ` +
      t(
        `partially available — ${now} of ${want} in stock now${price}, ${want - now} to procure — ETA ${config.onOrderEtaDays} days`,
        `partially available — ${want} mein se ${now} stock mein abhi${price}, baaki ${want - now} mangwane padenge — ETA ${config.onOrderEtaDays} din`,
      ) +
      what
    );
  }
  // The asked quantity leads, as on the short line: a swipe-reply onto this
  // list reads each part's quantity from it.
  const asked = line.qty ? ` x${want}` : '';
  return `${name}${asked} - ` + t(`available${price}${have ? ` (stock: ${have})` : ''}`, `hai${price}${have ? ` (stock: ${have})` : ''}`) + what;
}

// THE ONE FORMAT FOR A LIST OF PARTS (founder, 8 Oct: "reply msg of bot
// always in format" — the grouped list he picked). Grouped by what can be
// done with each part, numbered straight through, one part per block:
//
//   📋 *9 parts checked*
//
//   ✅ *Available*
//   1. *22400M73M90* — Clutch Plate
//      Qty 1 · MRP ₹2,400 · 12% off → *₹2,112* · stock 4
//
//   ⏳ *On order — ETA 7 days*
//   2. *548304V000* — Qty 6
//
//   ❌ *Not on the portal*
//   3. 79MA1-Gear
//
// `notFound`: [{ asked, near: [part numbers] }]. -> { text, next } (`next`
// = the number the following group should start from).
const rupees = (n) => '₹' + Math.round(Number(n)).toLocaleString('en-IN');
// One piece's price with paise when it has them (founder, 8 Dec: ₹6.83 was shown as ₹7); totals stay whole.
const piece = (n) => {
  const v = Math.round(Number(n) * 100) / 100;
  return '₹' + (Number.isInteger(v) ? v.toLocaleString('en-IN') : v.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
};
function moneyLine(line, t) {
  const rate = Number(line.rate);
  const mrp = Number(line.mrp);
  const pct = Number(line.discountPercent);
  const bits = [];
  // More than one piece: per piece, and the line's total (8 Oct, live, Alam).
  const qty = Math.max(1, Math.floor(Number(line.qty) || 1));
  const pc = qty > 1 ? '/pc' : '';
  const total = (n) => (qty > 1 ? [`total *${rupees(Number(n) * qty)}*`] : []);
  if (line.pricedForCustomer && Number.isFinite(rate) && rate > 0) {
    if (Number.isFinite(mrp) && mrp > rate) bits.push(`MRP ${rupees(mrp)}${pc}`, ...(pct > 0 ? [`${pct}% off → *${piece(rate)}*${pc}`] : [`*${piece(rate)}*${pc}`]));
    else bits.push(`*${piece(rate)}*${pc}`);
    bits.push(...total(rate));
  } else if (Number.isFinite(mrp) && mrp > 0) bits.push(`MRP ${rupees(mrp)}${pc}`, ...total(mrp));
  return bits;
}
// `choose`: [{ asked, qty, top: [{ partNo, name }] }] — lines with several
// possible parts, every one shown with its options (8 Oct, live: only the
// first was asked, and four lines of a 23-line photo vanished).
// -> also `blocks`: [{ kind, text }], one per group, for one message each
// (founder, 8 Oct: "in stock product with part name, other msg show eta part
// with name, other msg show not in stock with part no and name").
function groupedList(lines, chatId, { notFound = [], choose = [], start = 1, header = true } = {}) {
  const t = lang.for(chatId);
  let n = start;
  const nameOf = (l) => {
    const name = String(l.partName || l.name || l.description || '').replace(/\s+/g, ' ').trim();
    const no = l.partNo || displayName(l);
    const norm = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    return name && norm(name) !== norm(no) ? ` — ${name.slice(0, 60)}` : '';
  };
  const head = (l) => `${n++}. *${l.partNo || displayName(l)}*${nameOf(l)}`;
  const ok = lines.filter((l) => l && !['unavailable', 'unknown', 'unidentified'].includes(l.source));
  const later = lines.filter((l) => l && l.source === 'unavailable');
  const checking = lines.filter((l) => l && (l.source === 'unknown' || l.source === 'unidentified'));
  const blocks = [];
  const kinds = [];
  const push = blocks.push.bind(blocks);
  blocks.push = (text) => (kinds.push(kindNow), push(text));
  let kindNow = 'available';
  // In stock first, then part of it, then the rest (founder, 4 Nov).
  const whole = ok.filter((l) => !l.partial);
  const part = ok.filter((l) => l.partial);
  for (const [title, list] of [[t('✅ *Available*', '✅ *Available*'), whole], [t('🟡 *Partially available*', '🟡 *Thoda stock hai*'), part]]) {
    if (!list.length) continue;
    blocks.push(
      [title]
        .concat(
          list.map((l) => {
            const have = Math.max(0, Math.floor(Number(l.available) || 0));
            const want = Math.max(1, Math.floor(Number(l.qty) || 1));
            const bits = [`Qty ${want}`, ...moneyLine(l, t)];
            if (l.partial) bits.push(t(`partially available — ${Math.min(have, want)} of ${want} in stock, rest ETA ${config.onOrderEtaDays} days`, `partially available — ${want} mein se ${Math.min(have, want)} stock mein, baaki ETA ${config.onOrderEtaDays} din`));
            else if (have) bits.push(`stock ${have}`);
            return `${head(l)}\n   ${bits.join(' · ')}`;
          }),
        )
        .join('\n\n'),
    );
  }
  kindNow = 'onOrder';
  if (later.length) {
    blocks.push(
      [t(`⏳ *On order — ETA ${config.onOrderEtaDays} days*`, `⏳ *On order — ETA ${config.onOrderEtaDays} din*`)]
        .concat(later.map((l) => `${head(l)}\n   ${[`Qty ${Math.max(1, Math.floor(Number(l.qty) || 1))}`, ...moneyLine(l, t)].join(' · ')}`))
        .join('\n\n'),
    );
  }
  kindNow = 'checking';
  if (checking.length) {
    blocks.push([t('🔎 *Checking — will confirm shortly*', '🔎 *Check kar raha hoon — thodi der mein batata hoon*')].concat(checking.map((l) => `${n++}. ${displayName(l)}`)).join('\n'));
  }
  kindNow = 'choose';
  if (choose.length) {
    blocks.push(
      [t('❓ *Several parts match — send the right part number and qty*', '❓ *Inme kai part milte hain — sahi part number aur qty bhejiye*')]
        .concat(
          choose.map(
            (c) =>
              `${n++}. ${c.asked}${c.qty ? ` x${c.qty}` : ''}\n` +
              (c.top || []).slice(0, 5).map((o) => `   • *${o.partNo}*${o.name ? ' — ' + String(o.name).replace(/\s*\|\s*\|?\s*/g, ' | ').replace(/\s*#\S+\s*$/, '').slice(0, 60) : ''}`).join('\n'),
          ),
        )
        .join('\n'),
    );
  }
  kindNow = 'notFound';
  if (notFound.length) {
    blocks.push(
      [t('❌ *Not on the portal*', '❌ *Portal pe nahi mila*')]
        .concat(notFound.map((x) => `${n++}. ${x.asked}${x.name ? ' — ' + x.name : ''}${x.near && x.near.length ? t(` — closest: ${x.near.join(', ')}`, ` — milta-julta: ${x.near.join(', ')}`) : ''}`))
        .join('\n'),
    );
  }
  const total = n - start;
  const top = header && total > 1 ? t(`📋 *${total} parts checked*`, `📋 *${total} parts check kiye*`) : '';
  // `numbered`: the lines in the order they were numbered, so "9 no. hata do"
  // finds the ninth one shown.
  return { text: (top ? top + '\n\n' : '') + blocks.join('\n\n'), next: n, header: top, blocks: blocks.map((text, i) => ({ kind: kinds[i], text })), numbered: [...ok, ...later, ...checking] };
}

module.exports = {
  groupedList,
  groupedPart,
  priceOf,
  matchTrustworthy,
  distinctiveWords,
  synonymsOf,
  resolve,
  resolveOne,
  describe,
  displayName,
  byName,
  nameSearchErrors,
  isNameQuery,
  sameItem,
  normPart,
  looksLikePartNumber,
  extractPartNo,
  catalogNames,
};
