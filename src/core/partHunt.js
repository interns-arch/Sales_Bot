'use strict';
// FIND THE PART YOURSELF BEFORE ASKING ANYONE.
//
// Founder, 3 Oct: "the asked to expert should work like it should search the
// part by itself (max 3 turns it should enable the web search if the bot is
// not able to understand ... (if the bot is not confident in first search it
// can skip the further searches)) it should ask the expert in the end of
// process if the bot is not able to find the part/product (bot should use the
// escalation as the last process if the user is not satisfy with the result)".
//
// THE HUNT — three rounds at most, each only if the one before earned it:
//
//   1. OUR OWN KNOWLEDGE: what a person taught us (exact words, then the same
//      question in other words), the catalogue index, the live portal by
//      name. A part found here is ours — the hunt stops.
//   2. THE WEB, because round 1 could not understand it. The numbers it gives
//      are checked on the portal; one the portal confirms ends the hunt. A web
//      round that gives NOTHING at all ends it too: a search with no signal
//      is not going to get one from rephrasing, and the third round is skipped.
//   3. THE WEB AGAIN, in other words, after a backoff wait — only when round 2
//      gave leads the portal did not know (weak signal, worth one more look).
//
// THE EXPERT IS THE LAST STEP (mayEscalate): a part question reaches a person
// only when the hunt found nothing, or found something the customer has
// since said is not theirs. Everything else the customer is shown first.
const store = require('../store');
const chatState = require('./chatState');

const MAX_ROUNDS = 3;
// Wait before each round: none for our own sources, then doubling for the
// web — a busy search API gets room, and a dead end is not hammered.
const BACKOFF_MS = [0, 1000, 2000];
// A hunt stays valid for the escalation gate this long.
const FRESH_MS = 30 * 60 * 1000;

const hunts = chatState.slot('partHunt'); // chatId -> { at, phrase, status, candidates, rounds, webCandidates }
// EVERY HUNT OF THE CHAT BY WHAT WAS ASKED, not only the last one (30 Oct,
// live: Dinesh and Shubham Maurya both sent "48800m74L00 | 48800m69R00"; the
// same hunt found the same close numbers, but only Shubham's confirm list
// carried them — the model left them out of Dinesh's ask_a_person call).
const byPhrase = chatState.slot('partHuntByPhrase'); // chatId -> { PHRASE: { at, status, candidates } }
// ONE ANSWER FOR EVERYONE (founder, 30 Oct: "make it consistent for everyone
// parts check"). A part searched in one chat gives every other chat the same
// result for a while — the web answers differently from one call to the next,
// so two people asking the same thing could be shown different parts. Keyed
// by what was asked and the car; a lesson from our team since then wins.
const shared = chatState.slot('partHuntShared'); // PHRASE|CAR -> { at, status, candidates, rounds, webCandidates }
const SHARED_MS = 6 * 60 * 60 * 1000;
// EVERY RELATED PART IS SHOWN (founder, 31 Oct: "bot show all the related
// part it found on dealer portal") — up to ten, a WhatsApp list's limit; it
// was five.
const OPTIONS_MAX = 10;

// ---------------------------------------------------------------- round 1

// A PART NUMBER, NOT A DESCRIPTION. "13780M68P0", "26300-02752".
const normNo = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
// -> true only when the portal answered and has no part by this number. A slow or failed portal: false.
async function taughtGone(partNo) {
  try {
    const portal = require('../integrations/dealerPortal');
    if (!portal.enabled() || portal.isMock) return false;
    const r = await portal.searchByName(partNo, 5);
    if (!r || r.error) return false;
    return !(r.top || []).some((x) => normNo(x.partNo) === normNo(partNo));
  } catch (_) {
    return false;
  }
}
function isNumberQuery(phrase) {
  const t = String(phrase || '').trim();
  const partish = require('./partish');
  if (partish.isPartNumber(t)) return true;
  if (partish.isVehicle(t) || partish.isQuestion(t)) return false;
  // A trade code and a size ("CTWB 18", "CTWB-18"): a number, asked of our
  // catalogue first — the web does not know an in-house code.
  if (codeSizeOf(t)) return true;
  // Groups the way Hyundai, Kia and Toyota print them: each one carries a
  // digit, so "Brezza 2019 cabin filter" is words, not a number.
  if (!/^[A-Za-z0-9]{3,}(?:[- ][A-Za-z0-9]{2,}){1,3}$/.test(t) || normNo(t).length < 8) return false;
  return t.split(/[- ]/).every((g) => /\d/.test(g));
}

// "CTWB 18" -> its readings, only when the code is not a vehicle ("Swift 18").
function codeSizeOf(text) {
  const readings = require('./parts/codeSize').parse(text);
  if (!readings.length) return null;
  const partish = require('./partish');
  const ok = readings.filter((r) => !partish.isVehicle(r.code.toLowerCase()));
  return ok.length ? ok : null;
}

// Catalogue rows whose number contains `code`: the index when it is on, the
// portal's literal search otherwise (or as well, when the index has none).
async function rowsContaining(code) {
  const partsIndex = require('./parts');
  const rows = partsIndex.enabled() ? (await partsIndex.containing(code, 400).catch(() => null)) || [] : [];
  if (rows.length) return rows;
  const r = await require('./availability').byName(code).catch(() => null);
  return (r && r.top) || [];
}

// How many characters apart two part numbers are (insert, delete, change).
function distance(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  }
  return d[a.length][b.length];
}
// How far a "close" number may be. An all-digit number of ten or more (Tata's
// 546488606301) is one edit: two digits off is another part, not a typo (8 Oct,
// live: a rear bumper skin was offered 544588506301, a different part).
const closeEdits = (want) => (/^\d{10,}$/.test(normNo(want)) ? 1 : 2);

// A PART NUMBER THAT IS NOT OURS EXACTLY GOES TO THE WEB (founder, 6 Oct:
// "agent search web search if part no. exactly not match"). Round 1 used to
// answer a part number with the catalogue's nearest MEANINGS — rows that only
// look alike as text — and the hunt stopped there as "options", so the web was
// never asked. For a number, only an exact hit (or one the portal stores with
// a prefix in front of it) is ours; anything else is the web's question. The
// portal's numbers one or two characters away are kept, and shown only if the
// web finds nothing either.
async function numberSources(phrase) {
  const knowledge = require('./knowledge');
  const availability = require('./availability');
  const partsIndex = require('./parts');
  const lookalike = require('./parts/lookalike');
  const want = normNo(phrase);
  const one = (partNo, name, how) => ({ confidence: 'high', candidates: [{ partNo, name: name || null, how }] });
  const alias = knowledge.lookupAlias(phrase);
  if (alias) return one(alias, null, 'taught to us before');
  const refused = knowledge.notCarried(phrase);
  if (refused) return { confidence: 'not_carried', candidates: [], since: refused.at };
  // A TRADE CODE AND A SIZE ("CTWB 18", "CTWBI8"): the catalogue rows that
  // start with the code and carry the size (core/parts/codeSize).
  if (codeSizeOf(phrase)) {
    const cs = await require('./parts/codeSize').resolve(phrase, rowsContaining);
    if (cs.status === 'found') return { confidence: 'high', candidates: cs.candidates };
    if (cs.status === 'options') return { confidence: 'medium', candidates: cs.candidates };
  }
  // The exact number, and numbers a character or two away ANYWHERE in it
  // (trigram, core/parts nearNumbers) — the portal's prefix search below only
  // ever caught a typo near the end.
  const near = [];
  if (partsIndex.enabled()) {
    const [hit, fuzzy] = await Promise.all([partsIndex.find(phrase).catch(() => null), partsIndex.nearNumbers(phrase).catch(() => null)]);
    if (hit && hit.partNo && hit.exact) return one(hit.partNo, hit.name, 'catalogue index, exact number');
    for (const r of fuzzy || []) {
      if (lookalike.same(r.partNo, want)) near.push({ partNo: r.partNo, name: r.name || null, how: `the same number with look-alike characters read differently (${lookalike.swaps(want, r.partNo)})`, lookalike: true });
      else if (distance(normNo(r.partNo), want) <= closeEdits(want)) near.push({ partNo: r.partNo, name: r.name || null, how: 'a close part number in our catalogue' });
    }
  }
  const rows = [];
  // The portal matches text literally: the number as typed, the bare number,
  // and its first six characters (the part's family — a typo further in
  // still finds its neighbours, which are then filtered by distance).
  // ...and, for a look-alike letter typed or read for a digit ("16510M66LIO"),
  // the number up to its first look-alike letter, so the literal search
  // still reaches its neighbours.
  const firstOdd = want.search(/[ODQILSBZG]/);
  const clean = firstOdd >= 5 ? want.slice(0, firstOdd) : null;
  for (const q of [...new Set([phrase, want, want.slice(0, 6), clean].filter(Boolean))]) {
    const r = await availability.byName(q).catch(() => null);
    for (const row of (r && r.top) || []) if (!rows.some((x) => normNo(x.partNo) === normNo(row.partNo))) rows.push(row);
  }
  const exact = rows.filter((r) => {
    const got = normNo(r.partNo);
    return got === want || (want.length >= 6 && got.endsWith(want));
  });
  if (exact.length === 1) return one(exact[0].partNo, exact[0].name, 'portal catalogue, exact number');
  // THE SAME NUMBER, LOOK-ALIKES READ THE OTHER WAY: every catalogue number
  // that folds to the same thing ("CTWBI8" / "CTWB18", "LIO" / "L10"). One
  // is the part; several are for them to choose.
  const alike = [];
  for (const r of rows) if (r.partNo && lookalike.same(r.partNo, want) && !alike.some((a) => normNo(a.partNo) === normNo(r.partNo))) alike.push({ partNo: r.partNo, name: r.name || null, how: `the same number with look-alike characters read differently (${lookalike.swaps(want, r.partNo)})` });
  for (const n of near) if (n.lookalike && !alike.some((a) => normNo(a.partNo) === normNo(n.partNo))) alike.push({ partNo: n.partNo, name: n.name, how: n.how });
  if (alike.length === 1) return { confidence: 'high', candidates: alike };
  if (alike.length > 1) return { confidence: 'medium', candidates: alike.slice(0, OPTIONS_MAX) };
  // A SHORT NUMBER WITH A LOOK-ALIKE READ WRONG (founder, 7 Dec; live, NOIDA BODY PARTS: a photo list read "71712MS5T",
  // "71721MS5T", "71711MS5R" — the S is a 5 and the last two characters were not written; all three were "not found").
  // Each look-alike reading is a stem: the catalogue numbers starting with it are for them to choose, never auto-picked.
  if (partsIndex.enabled() && want.length >= 8 && /[ODQILSBZG]/.test(want.slice(5))) {
    const pre = [];
    for (const r of lookalike.readings(want).slice(1)) {
      const hits = (await partsIndex.family(r).catch(() => null)) || [];
      for (const h of hits) {
        if (h.partNo && normNo(h.partNo).startsWith(r) && !pre.some((p) => normNo(p.partNo) === normNo(h.partNo))) pre.push({ partNo: h.partNo, name: h.name || null, how: `the number starting ${r} (${lookalike.swaps(want, r)} read differently)` });
      }
    }
    if (pre.length && pre.length <= OPTIONS_MAX) return { confidence: 'medium', candidates: pre };
  }
  const close = rows
    .filter((r) => r.partNo && Math.abs(normNo(r.partNo).length - want.length) <= 2 && distance(normNo(r.partNo), want) <= closeEdits(want))
    .map((r) => ({ partNo: r.partNo, name: r.name || null, how: 'a close part number on the portal' }));
  for (const n of near) if (!n.lookalike && !close.some((c) => normNo(c.partNo) === normNo(n.partNo))) close.push(n);
  close.sort((a, b) => distance(normNo(a.partNo), want) - distance(normNo(b.partNo), want));
  return { confidence: 'none', candidates: [], close: close.slice(0, OPTIONS_MAX) };
}

// -> { confidence: 'high'|'medium'|'none'|'not_carried', candidates: [{ partNo, name, how }] }
async function ourSources(phrase, vehicle) {
  if (isNumberQuery(phrase)) return numberSources(phrase);
  const knowledge = require('./knowledge');
  const availability = require('./availability');
  const partsIndex = require('./parts');
  const one = (partNo, name, how) => ({ confidence: 'high', candidates: [{ partNo, name: name || null, how }] });
  const many = (rows, how) => ({ confidence: 'medium', candidates: rows.slice(0, OPTIONS_MAX).map((r) => ({ partNo: r.partNo || r.part_no, name: r.name || null, how })) });

  // SEVERAL PRODUCTS BY THE SAME NAME ARE ALL SHOWN (10 Oct, live, Shubham:
  // "Ec star 0w20" was answered with one oil, out of stock — the catalogue
  // also holds SERVO ECSTAR 0W20 and SERVO ECSTAR 0W20_1824). What was found
  // first leads; every other row that carries ALL the words asked comes with
  // it, as options to choose from.
  const sameKind = async (first, rowsIn) => {
    const rows = rowsIn || ((await availability.byName(phrase).catch(() => null)) || {}).top || [];
    const others = rows.filter((r) => r.partNo && normNo(r.partNo) !== normNo(first.partNo) && carriesEveryWord(phrase, r));
    if (!others.length) return { confidence: 'high', candidates: [first] };
    return { confidence: 'medium', candidates: [first, ...others.map((r) => ({ partNo: r.partNo, name: r.name || null, how: 'the same product name in our catalogue' }))].slice(0, OPTIONS_MAX) };
  };

  const alias = knowledge.lookupAlias(phrase);
  if (alias) return sameKind({ partNo: alias, name: null, how: 'taught to us before' });
  const fam = knowledge.familyFor(phrase);
  if (fam && fam.variant) return one(fam.variant.partNo, fam.family.subject, 'a size of a range we stock');
  if (fam) return many(fam.family.variants.map((v) => ({ partNo: v.partNo, name: fam.family.subject + ' ' + v.label })), 'a range we stock');
  const refused = knowledge.notCarried(phrase);
  if (refused) return { confidence: 'not_carried', candidates: [], since: refused.at };
  // NOTHING SAYS WHAT THE PRODUCT IS ("part number", "car part", "M k car" —
  // 10 Oct, live: "Search for part number" was offered five random parts):
  // there is nothing to search; they are asked instead. A size or grade
  // alone ("0w20") is something.
  if (!productWords(phrase).length && !/\d/.test(phrase)) return { confidence: 'none', candidates: [], close: [] };

  // EVERY SOURCE THAT COSTS A ROUND TRIP, AT ONCE (QA review, 7 Oct): the
  // phrase memory, the model-code query, the catalogue index and the portal
  // used to be asked one after another. The answers are still TAKEN in that
  // order — only the waiting is shared.
  // The portal matches every extra word literally: the car's name, not its
  // year or fuel ("swift 2018 petrol" would narrow to nothing).
  const carWords = String(vehicle || '')
    .replace(/\(.*?\)|\b(19|20)\d{2}\b|\b(petrol|diesel|cng|hybrid|electric|ev|model)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const asked = carWords ? `${carWords} ${phrase}` : phrase;
  const indexOn = partsIndex.enabled();
  const [recalled, coded, indexHit, byName] = await Promise.all([
    partsIndex.recall(phrase).catch(() => null),
    indexOn ? partsIndex.byModelCode(phrase).catch(() => null) : null,
    indexOn ? partsIndex.find(phrase).catch(() => null) : null,
    availability.byName(asked).catch(() => null),
  ]);
  if (recalled && recalled.partNo && !knowledge.isDemoted(phrase, recalled.partNo)) return sameKind({ partNo: recalled.partNo, name: recalled.name || null, how: 'answered before in other words' }, (byName && byName.top) || null);
  // "68p ka radiator": the model code and the part's name (core/parts byModelCode).
  // Found by MEANING, not by its words: shown to choose from, never picked.
  if (coded && coded.length && coded.some((c) => c.byMeaning)) return many(coded, 'model code, and the nearest part in meaning — to confirm');
  if (coded && coded.length === 1) return one(coded[0].partNo, coded[0].name, 'model code and part name, our catalogue');
  if (coded && coded.length > 1) return many(coded, 'model code and part name, our catalogue');

  // NEAR IS NOT THE SAME AS RIGHT (founder, 6 Oct: "when i search eco 20w40
  // 900ml bot not web search and show diffrent part no"). The index's closest
  // rows for "Take off 4T eco 20w40 900ml" were a car-care kit and Veedol
  // oils, and the hunt stopped there as "options". Rows count as options only
  // when their names fit what was asked; otherwise the web is asked, and they
  // are kept to show only if the web finds nothing.
  const close = [];
  if (indexOn) {
    const hit = indexHit;
    if (hit && hit.partNo) return sameKind({ partNo: hit.partNo, name: hit.name || null, how: 'catalogue index' }, (byName && byName.top) || null);
    if (hit && (hit.candidates || []).length) {
      const fitting = hit.candidates.filter((r) => fits(phrase, r));
      // THE SIZE THEY NAMED, FROM THE PORTAL WHEN THE INDEX HAS NONE OF IT (founder, 7 Dec; live, Amit
      // Kumar: "Throttle body 500ml cartrend" got the index's 150 ml and 400 ml cans, the portal's two
      // 500 ml cans were never looked at, and he was told 500 ml is not made). Those come first.
      const sized = ofSizeAsked(phrase, ((byName && byName.top) || []).filter((r) => r.partNo && fits(phrase, r)));
      if (sized.length && !ofSizeAsked(phrase, fitting).length) return many([...sized, ...fitting], 'portal catalogue, the size asked');
      if (fitting.length) return many(fitting, 'catalogue index');
      close.push(...hit.candidates.slice(0, OPTIONS_MAX).map((r) => ({ partNo: r.partNo || r.part_no, name: r.name || null, how: 'catalogue index, a near match' })));
    }
  }

  const rows = (byName && byName.top) || [];
  if (rows.length === 1 && availability.matchTrustworthy(asked, rows[0])) return one(rows[0].partNo, rows[0].name, 'portal catalogue');
  // Several rows that each carry every word asked: all of them, to choose from.
  const everyWord = rows.filter((r) => carriesEveryWord(phrase, r));
  // One row carries every word, size included ("cartrends wiper 18"): that
  // is the part, not every blade that merely fits most of the words.
  if (everyWord.length === 1) return one(everyWord[0].partNo, everyWord[0].name, 'portal catalogue, every word asked');
  if (everyWord.length > 1) return many(everyWord, 'portal catalogue, every word asked');
  // ONE WORD THE PORTAL TAKES THE WRONG WAY HIDES THE PART (founder, 4 Nov; live, Bhupendra:
  // "8000 perfomax motul 5w30 3.5L" found only the 0W20, while "8000 motul 5w30 3.5L" finds the
  // exact oil). Asked again without each word in turn; a row must still carry EVERY word they
  // said. Shown to choose from, never taken as the part: an old code can carry them too.
  const shorter = await everyWordWithOneLeftOut(phrase);
  if (shorter.length) return many(shorter, 'portal catalogue, every word asked (shorter search)');
  const fittingRows = rows.filter((r) => fits(phrase, r));
  if (fittingRows.length) return many(fittingRows, 'portal catalogue');
  // IN THE CATALOGUE'S WORDS (core/partWords): "dikki ka shocker" is "back
  // door ka absorber" on the portal. Asked once more, only when it differs.
  const theirs = require('./partWords').inCatalogueWords(phrase);
  if (theirs !== String(phrase).toLowerCase().replace(/\s+/g, ' ').trim()) {
    const again = await availability.byName(carWords ? `${carWords} ${theirs}` : theirs).catch(() => null);
    const rows2 = (again && again.top) || [];
    if (rows2.length === 1 && availability.matchTrustworthy(theirs, rows2[0])) return one(rows2[0].partNo, rows2[0].name, 'portal catalogue, in its own words');
    const fit2 = rows2.filter((r) => fits(phrase, r) || fits(theirs, r));
    if (fit2.length) return many(fit2, 'portal catalogue, in its own words');
  }
  for (const r of rows.slice(0, OPTIONS_MAX)) if (!close.some((c) => c.partNo === r.partNo)) close.push({ partNo: r.partNo, name: r.name || null, how: 'portal catalogue, a near match' });
  // A MODEL CODE THEY GAVE IS NOT OPTIONAL (8 Oct, live: "Disc plate 66r"
  // was offered Toyota and VW plates). A near match must carry it.
  const code = require('./partWords').modelCodeIn(phrase);
  const near = code ? close.filter((c) => normNo(c.partNo).includes(code)) : close;
  // A NEAR MATCH NAMES THE PRODUCT ASKED (search repair, 9 Oct, live: "car
  // part", "M k car" and "Moto sepd" were each offered five unrelated parts;
  // "REVERCE LAMP WITH REFLECTOR RH" got rows that were no lamp). Nothing
  // said what the product is -> no near matches; they are asked instead.
  // A FULL NUMBER WRITTEN BESIDE THE NAME ("546488606301 REAR BUMPER SKIN"):
  // a near match is near THAT number too, not just another bumper skin.
  const typedNo = typedNumberIn(phrase);
  const nearNo = (c) => !typedNo || distance(normNo(c.partNo), normNo(typedNo)) <= closeEdits(typedNo);
  return { confidence: 'none', candidates: [], close: near.filter((c) => namesTheProduct(phrase, c) && nearNo(c)).slice(0, OPTIONS_MAX) };
}

async function everyWordWithOneLeftOut(phrase) {
  const availability = require('./availability');
  const words = String(phrase || '').trim().split(/\s+/).filter(Boolean);
  if (words.length < 3 || words.length > 7) return [];
  const answers = await Promise.all(words.map((_, i) => availability.byName(words.filter((__, k) => k !== i).join(' ')).catch(() => null)));
  const rows = new Map();
  for (const a of answers) for (const r of (a && a.top) || []) if (r.partNo && carriesEveryWord(phrase, r) && !rows.has(r.partNo)) rows.set(r.partNo, r);
  return [...rows.values()];
}

// Does the row carry EVERY word that names something — sizes and grades
// included ("0w20", "18")? Spelt by ear: four letters, or inside a joined word
// ("star" in "ECSTAR"). Stricter than fits(): it decides what is the SAME
// product, not what is near.
function carriesEveryWord(asked, row) {
  const availability = require('./availability');
  const mine = [
    ...new Set([
      ...availability.distinctiveWords(asked),
      ...String(asked || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').split(' ').filter((w) => /^\d{2,}$/.test(w)),
    ]),
  ].filter((w) => !NOT_A_PRODUCT.test(w));
  if (!mine.length) return false;
  const have = String([row.name, row.partNo || row.part_no, row.brand].filter(Boolean).join(' ')).toLowerCase().replace(/[^a-z0-9]+/g, ' ').split(' ').filter(Boolean);
  const joined = have.join('');
  const words = require('./partWords');
  const rowGrades = gradesIn([row.name, row.partNo || row.part_no].filter(Boolean).join(' '));
  return mine.every((w) => GRADE.test(w)
    ? rowGrades.has(w)
    : /^\d+$/.test(w)
    ? have.some((h) => h === w || new RegExp('^' + w + '(inch|in|mm|cm|l|ltr|ml)?$').test(h))
    : words.synonymsOf(w).some((x) => have.some((h) => h === x || (h.length >= 4 && x.length >= 4 && h.slice(0, 4) === x.slice(0, 4))) || (x.length >= 4 && joined.includes(x.replace(/\s+/g, '')))));
}

// A whole part number written in the request, beside words or alone.
function typedNumberIn(phrase) {
  return require('./partish').partNumber(phrase) || (String(phrase).match(/(?:^|[^A-Za-z0-9])(\d{8,14})(?![A-Za-z0-9])/) || [])[1] || null;
}

// THE WORDS THAT SAY WHAT THE PRODUCT IS: not the car, its maker, a position,
// or "part" / "gaadi" / "assy". "SPLASH SHIELD ASSY - FRONT" -> splash, shield.
const NOT_A_PRODUCT = /^(car|cars|gaadi|gadi|gari|part|parts|spare|spares|saman|samaan|item|items|assy|assembly|asy|comp|complete|front|rear|back|left|right|lh|rh|upper|lower|inner|outer|side|wala|wali|vala|vali|naya|purana|pura|this|that|wahi|same|last|time|bhi|aur|wo|woh|ye|yeh)$/i;
function productWords(asked) {
  const availability = require('./availability');
  const makerOf = require('../agent/tools/web')._internals.makerOf;
  return [...new Set(availability.distinctiveWords(asked))].filter((w) => !NOT_A_PRODUCT.test(w) && !makerOf(w) && !require('./partWords').modelCodeIn(w) && !/\d/.test(w));
}
// Does the row carry those words — in the catalogue's own
// words too, by the first four letters ("reverce" / "reverse")? No product
// word at all: nothing can be shown as a near match.
function namesTheProduct(asked, row) {
  const mine = productWords(asked);
  if (!mine.length) return false;
  const words = require('./partWords');
  const have = String([row.name, row.partNo || row.part_no, row.brand].filter(Boolean).join(' ')).toLowerCase().replace(/[^a-z0-9]+/g, ' ').split(' ').filter(Boolean);
  // At least half of them: "TAIL LAMP" is not "reverse lamp with reflector".
  const hits = mine.filter((w) =>
    [w, ...words.synonymsOf(w), ...words.synonymsOf(words.inCatalogueWords(w))].some((s) =>
      have.some((h) => h === s || (h.length >= 4 && s.length >= 4 && (h.slice(0, 4) === s.slice(0, 4) || distance(h, s) <= 1))),
    ),
  );
  return hits.length >= Math.ceil(mine.length / 2);
}

// THE CAR'S MAKER, and a row that names ANOTHER one (search repair, 9 Oct,
// live: "SPLASH SHIELD ASSY - FRONT" for a Mahindra Scorpio-N was offered
// Hyundai and Toyota shields). A row naming no maker is not a conflict.
function otherMaker(wanted, row) {
  if (!wanted) return false;
  const makerOf = require('../agent/tools/web')._internals.makerOf;
  const theirs = makerOf(String(row.name || '').replace(/\bcity\b/gi, ' '));
  return Boolean(theirs && theirs !== wanted);
}

// Does this catalogue row's name fit what was asked? At least 60% of the
// words that name something ("takeoff", "eco", "20w40", "900ml" — not "ka",
// "chahiye", "pcs") appear in its name, number or brand; dealers spell by ear,
// so the first four letters are enough ("cartend" / "cartrends").
// AN OIL GRADE IS A WHOLE GRADE (founder, 7 Dec; live, Amit Kumar: "5w40" was found inside "15W40", and a
// 4000 Protec 15W40 5 L was offered for 8000 Perfomax 5W40 3.5 L). "5W-40" and "5w40" are the same grade.
const GRADE = /^\d{1,2}w\d{2}$/;
function gradesIn(text) {
  const found = String(text || '').toLowerCase().match(/(?<![0-9])\d{1,2}\s*-?\s*w\s*-?\s*\d{2}(?![0-9])/g) || [];
  return new Set(found.map((g) => g.replace(/[^0-9w]/g, '')));
}

// The rows of the pack size named in `asked` ("500ml", "23 inch") — read as core/packSize reads it.
// [] when no size is named, or none has it.
function ofSizeAsked(asked, rows) {
  const packSize = require('./packSize');
  const litres = packSize.litresOf(asked);
  const size = litres || packSize.inchesOf(asked);
  if (!size) return [];
  const read = litres ? packSize.litresOf : packSize.inchesOf;
  return (rows || []).filter((r) => {
    const s = read([r.name, r.partNo || r.part_no].filter(Boolean).join(' '));
    return s && Math.abs(s - size) < 0.001;
  });
}

function fits(asked, row) {
  const availability = require('./availability');
  const theirs = [...new Set(availability.distinctiveWords(asked))];
  if (!theirs.length) return true;
  const have = String([row.name, row.partNo || row.part_no, row.brand, row.fitment].filter(Boolean).join(' '))
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .split(' ')
    .filter(Boolean);
  const joined = have.join('');
  const words = require('./partWords');
  const no = String(row.partNo || row.part_no || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  // Another oil grade is another oil, however many other words fit.
  const rowGrades = gradesIn([row.name, row.partNo || row.part_no].filter(Boolean).join(' '));
  if (theirs.some((w) => GRADE.test(w) && rowGrades.size && !rowGrades.has(w))) return false;
  // A model code ("68p") is in the number (17700M68P00); a trade name
  // ("shocker") may be written the catalogue's way ("absorber").
  const hit = theirs.filter((w) => {
    if (GRADE.test(w)) return rowGrades.has(w);
    const code = words.modelCodeIn(w);
    if (code && no.includes(code)) return true;
    return words.synonymsOf(w).some((s) => have.some((h) => h === s || (h.length >= 4 && s.length >= 4 && h.slice(0, 4) === s.slice(0, 4))) || (s.length >= 4 && joined.includes(s.replace(/\s+/g, ''))));
  });
  return hit.length / theirs.length >= 0.6;
}

// RELATED PARTS ON THE PORTAL, THE LAST STEP BEFORE "NOTHING" (founder, 31
// Oct: "never show not found on dealer portal or nothing related match
// found"). The words that name the product, without the car, the brand or
// the size — and once more in the catalogue's own words — and every row that
// names that product is shown to choose from. Nothing that names a product
// ("car part"): still nothing, and a person is asked.
// THE CAR FIRST, and never another maker's part (31 Oct, live: "dzire side
// mirror bracket" — the portal has mirror brackets only for Hyundai cars, and
// ten of them filled the list before the Dzire's own mirrors were looked at).
async function relatedOnPortal(phrase, vehicle) {
  const mine = productWords(phrase);
  if (!mine.length) return [];
  const availability = require('./availability');
  const words = require('./partWords');
  const makerOf = require('../agent/tools/web')._internals.makerOf;
  const wanted = makerOf(phrase) || makerOf(vehicle || '');
  // The car's model as they wrote it ("dzire"), else its maker.
  const carWords = String(phrase + ' ' + (vehicle || '')).toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2 && makerOf(w));
  const car = carWords.find((w) => !/^(maruti|suzuki|hyundai|tata|mahindra|kia|toyota|honda|renault|ford|volkswagen|skoda|nissan|chevrolet|chevy)$/.test(w)) || carWords[0] || '';
  const plain = [mine.join(' '), words.inCatalogueWords(mine.join(' ')), ...(mine.length > 1 ? [mine.slice(0, 2).join(' ')] : [])];
  const withCar = car ? [car + ' ' + mine.join(' '), ...mine.map((w) => car + ' ' + w)] : [];
  const asks = [...new Set([...withCar, ...plain].map((q) => String(q || '').trim()).filter(Boolean))];
  const out = [];
  for (const q of asks) {
    const r = await availability.byName(q).catch(() => null);
    for (const row of (r && r.top) || []) {
      if (!row.partNo || out.some((x) => normNo(x.partNo) === normNo(row.partNo))) continue;
      if (otherMaker(wanted, row)) continue;
      if (namesTheProduct(phrase, row)) out.push({ partNo: row.partNo, name: row.name || null, how: 'a related part on the portal' });
    }
    if (out.length >= OPTIONS_MAX) break;
  }
  return out.slice(0, OPTIONS_MAX);
}

// ---------------------------------------------------------------- the web

// The model with Google behind it (agent/tools/web askGoogle), when there is
// a key. Tests hand in their own.
function defaultWebSearch() {
  const config = require('../config');
  if (!config.gemini || !config.gemini.apiKey) return null;
  return async (query) => (await require('../agent/tools/web')._internals.askGoogleScored(query)).text;
}

// -> { confidence: 'high'|'low'|'none', confirmed: [...], leads: [...] }
// The web answers one line per number with how sure it is (agent/tools/web
// scoredNumbers). Only a number at or above config.parts.webMinConfidence
// (90) is taken to the portal; the rest are leads for a person, never shown
// to the customer as their part.
const flat = (x) => String(x || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
const namesOurBrand = (asked) => ['cartrend', 'cartend'].some((b) => flat(asked).includes(b));
const isOurBrand = (c) => {
  const said = flat(c.brand);
  if (said) return said.startsWith('cartrend');
  return flat(c.name).includes('cartrend') || /^CT/i.test(String(c.partNo || ''));
};

async function webRound(query, webSearch, customer, asked = null) {
  const { stripFigures, scoredNumbers } = require('../agent/tools/web')._internals;
  const min = require('../config').parts.webMinConfidence;
  let text = '';
  try {
    text = (await webSearch(query)) || '';
  } catch (e) {
    store.log('hunt', 'web round failed: ' + String((e && e.message) || e).slice(0, 80));
    // FAILED is not "found nothing" (8 Oct, live: a timeout ended the hunt and
    // the customer was shown unrelated rows): the next round is still tried.
    return { confidence: 'error', confirmed: [], leads: [] };
  }
  const scored = scoredNumbers(stripFigures(text));
  const leads = scored.map((s) => s.partNo);
  if (!leads.length) return { confidence: 'none', confirmed: [], leads: [] };
  const sure = scored.filter((s) => s.confidence >= min);
  store.log('hunt', `web: ${scored.map((s) => `${s.partNo} ${s.confidence}%`).join(', ')} — ${sure.length} at ${min}%+ go to the portal`);
  if (!sure.length) return { confidence: 'low', confirmed: [], leads };
  // A web number is a LEAD until the portal knows it.
  let lines = [];
  try {
    lines = await require('./availability').resolve(sure.map((s) => ({ item: s.partNo, qty: 1 })), customer || null);
  } catch (_) {
    lines = [];
  }
  const portalName = (l) => l.partName || l.name || (l._raw && (l._raw.part_name || l._raw.name)) || l.desc || null;
  const portalBrand = (l) => l.brand || (l._raw && l._raw.brand) || null;
  const confirmed = lines
    .map((l, i) =>
      l && l.source !== 'unidentified' && l.source !== 'unknown'
        ? { partNo: l.partNo || sure[i].partNo, name: portalName(l) || sure[i].name || null, how: `web (${sure[i].confidence}% sure${sure[i].source ? ', ' + sure[i].source : ''}), confirmed on the portal`, confidence: sure[i].confidence }
        : null,
    )
    .filter(Boolean)
    // OUR OWN BRAND, WHEN THEY NAMED IT (founder, 5 Nov; live, Ronak: "Cartrend green coolant 1 ltr"
    // became GoMechanic's GMUNZZCL010, while CTCOOLANTGREEN1L is on the portal). A number of
    // another brand stays a lead, and the catalogue is asked next.
    .filter((c, i) => {
      if (!asked || !namesOurBrand(asked)) return true;
      const line = lines.find((l) => l && (l.partNo || '') === c.partNo) || lines[i] || {};
      const ours = isOurBrand({ ...c, brand: portalBrand(line) });
      if (!ours) store.log('hunt', `web ${c.partNo}: not a Cartrends part, and "${String(asked).slice(0, 40)}" names Cartrends — kept as a lead`);
      return ours;
    })
    // THE SAME PART BY NAME (founder, 8 Oct: "if it find the same part with
    // name match and score 90+ then show"): for a part asked by name, the
    // portal's name for the web's number has to be that part — in the
    // catalogue's words ("disc plate" is its "Clutch Plate"), a model code in
    // the number. A number whose portal name is something else stays a lead.
    .filter((c) => {
      if (!asked || isNumberQuery(asked)) return true;
      const words = require('./partWords');
      // A LIST in one description ("alloys for Fronx, Baleno and Scorpio,
      // steering and parcel tray" — 8 Oct, live test): the part has to match
      // ONE of its items, not every word of the whole list.
      const items = String(asked).split(/,|;|\n|&|\band\b|\baur\b|\btatha\b/i).map((x) => x.trim()).filter((x) => x.length > 2);
      const pieces = items.length > 1 ? [asked, ...items] : [asked];
      const ok = c.name ? pieces.some((p) => fits(words.inCatalogueWords(p), c) || fits(p, c)) : false;
      if (!ok) store.log('hunt', `web ${c.partNo}: on the portal as "${String(c.name || '?').slice(0, 50)}" — not the part asked ("${String(asked).slice(0, 40)}"), kept as a lead`);
      return ok;
    });
  return { confidence: confirmed.length ? 'high' : 'low', confirmed, leads };
}

// ------------------------------------------------- an incomplete number

// "C7000 ARM", "B4000 arm", "2857 clutch set": a PIECE of a part number with
// the part's name (8 Oct, live, Mukesh: a handwritten list — 54500-C7000 is
// a Hyundai arm, written the way the trade says it). -> { fragment, words }
// or null. A whole part number, a model code ("68p"), a size ("12v") or a
// year is not a piece.
function fragmentIn(text) {
  const words = require('./partWords');
  const partish = require('./partish');
  const toks = String(text || '').trim().split(/\s+/).filter(Boolean);
  for (const tok of toks) {
    const n = normNo(tok);
    if (n.length < 4 || n.length > 8 || !/\d/.test(n)) continue;
    if (/^(19|20)\d\d$/.test(n) || words.isSpecToken(tok) || (n.length <= 5 && words.modelCodeIn(tok) && /^M?\d{2}[A-Z]$/.test(n))) continue;
    if (/^\d{4}$/.test(n) && toks.length === 1) continue;
    if (partish.isPartNumber(tok) && n.length >= 9) continue;
    const rest = toks.filter((t) => t !== tok).join(' ').trim();
    return { fragment: n, words: rest };
  }
  return null;
}

// THE WHOLE NUMBER FOR A PIECE OF ONE (founder, 8 Oct: "if user give
// incomplete part no. then bot also web search and find actual part no.").
// Our catalogue first — numbers containing the piece whose name is the part
// they wrote — then the web, asked for the full number; every answer is a
// number that CONTAINS the piece and that the portal knows.
// -> { status: 'found'|'options'|'nothing', candidates, rounds, webCandidates }
async function completeNumber({ text, vehicle, customer, webSearch = undefined, webOnlyIfKnownPiece = false } = {}) {
  const f = fragmentIn(text);
  if (!f) return null;
  const rounds = [];
  const has = (c) => normNo(c.partNo).includes(f.fragment);
  const named = (row) => !f.words || fits(require('./partWords').inCatalogueWords(f.words), row) || fits(f.words, row);
  const onPortal = async (cands) => {
    let lines = [];
    try {
      lines = await require('./availability').resolve(cands.map((c) => ({ item: c.partNo, qty: 1 })), customer || null);
    } catch (_) {
      return [];
    }
    return cands
      .map((c, i) => (lines[i] && lines[i].source !== 'unidentified' && lines[i].source !== 'unknown' ? { ...c, name: lines[i].partName || c.name || null } : null))
      .filter(Boolean);
  };
  // 1. Our catalogue.
  const t0 = Date.now();
  const rows = (await require('./parts').containing(f.fragment).catch(() => null)) || [];
  const fit = rows.filter(named);
  rounds.push({ round: 1, source: 'our catalogue (numbers containing ' + f.fragment + ')', confidence: fit.length ? 'high' : 'none', found: fit.length, ms: Date.now() - t0 });
  if (fit.length && fit.length <= 6) {
    const ok = await onPortal(fit.map((r) => ({ partNo: r.partNo, name: r.name, how: `the catalogue's number containing ${f.fragment}` })));
    if (ok.length) {
      store.log('hunt', `"${String(text).slice(0, 40)}": piece ${f.fragment} -> ${ok.map((c) => c.partNo).join(', ')} (catalogue)`);
      return { status: ok.length === 1 ? 'found' : 'options', candidates: ok, rounds, webCandidates: [] };
    }
  }
  // 2. The web, for the full number. (find_part's hunt skips this for a
  // piece no number of ours contains — "qa113" — its own web search follows.)
  const search = webOnlyIfKnownPiece && !rows.length ? null : webSearch === undefined ? defaultWebSearch() : webSearch;
  const leads = [];
  if (search) {
    const what = [f.words, vehicle].filter(Boolean).join(' ') || 'car part';
    const queries = [
      `Full genuine OEM part number that contains "${f.fragment}" for: ${what}. The customer wrote only part of the number ("${String(text).trim()}"). Give the complete part number(s).`,
      `"${f.fragment}" ${what} part number`,
    ];
    for (const [i, q] of queries.entries()) {
      const t = Date.now();
      const r = await webRound(q, search, customer, f.words || null);
      const conf = r.confirmed.filter(has);
      leads.push(...r.leads.filter((l) => normNo(l).includes(f.fragment)));
      rounds.push({ round: 2 + i, source: 'web', query: q, confidence: conf.length ? 'high' : r.confidence === 'error' ? 'error' : 'none', found: conf.length, ms: Date.now() - t });
      if (conf.length) {
        store.log('hunt', `"${String(text).slice(0, 40)}": piece ${f.fragment} -> ${conf.map((c) => c.partNo).join(', ')} (web, on the portal)`);
        return { status: conf.length === 1 ? 'found' : 'options', candidates: conf, rounds, webCandidates: [...new Set(leads)].slice(0, 6) };
      }
      if (r.confidence !== 'error' && !r.leads.length) break;
    }
  }
  // 3. Several in our catalogue with that name: they choose.
  if (fit.length > 6) {
    const ok = await onPortal(fit.slice(0, OPTIONS_MAX).map((r) => ({ partNo: r.partNo, name: r.name, how: `a catalogue number containing ${f.fragment}` })));
    if (ok.length) return { status: 'options', candidates: ok, rounds, webCandidates: [...new Set(leads)].slice(0, 6) };
  }
  store.log('hunt', `"${String(text).slice(0, 40)}": piece ${f.fragment} — no full number found`);
  return { status: 'nothing', candidates: [], rounds, webCandidates: [...new Set(leads)].slice(0, 6) };
}

// ---------------------------------------------------------------- the hunt

// -> { status: 'found'|'options'|'not_carried'|'nothing'|'unverified', candidates, rounds, webCandidates }
// THE SAME SEARCH AT THE SAME TIME IS DONE ONCE (founder, 31 Oct: "someone
// else try to search about the same part bot not search for two time of same
// part it search for one time and give answer to everyone"). A second chat
// asking what is being searched right now waits for that search, then takes
// its answer from the shared memory above, in a moment. The price and the
// stock are never part of this: each chat's lines still go to the portal for
// its own account (availability.resolve).
const huntsRunning = new Map(); // PHRASE|CAR -> the search on its way
async function hunt(opts = {}) {
  // Only the real sources are shared — a test's own stubs are its own.
  if (opts.ours || opts.webSearch !== undefined) return huntOnce(opts);
  const asked = require('./partish').packNumber(opts.phrase) || String(opts.phrase || '').trim();
  let vehicle = opts.vehicle;
  if (!vehicle && opts.chatId) {
    const car = require('./vehicle').get(opts.chatId);
    if (car) vehicle = [require('../integrations/vahan').searchWords(car) || [car.maker, car.model].filter(Boolean).join(' '), car.year, car.fuel].filter(Boolean).join(' ');
  }
  const key = normNo(asked) + '|' + normNo(vehicle || '');
  if (!normNo(asked)) return huntOnce(opts);
  const running = huntsRunning.get(key);
  if (running) {
    store.log('hunt', `${opts.chatId || '-'} "${asked.slice(0, 50)}": already being searched for another chat — waiting for that answer`);
    await running.catch(() => null);
    return huntOnce(opts);
  }
  const p = huntOnce(opts).finally(() => huntsRunning.delete(key));
  huntsRunning.set(key, p);
  return p;
}

async function huntOnce({ chatId, phrase, vehicle, customer, ours = ourSources, webSearch = undefined, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  // "71751M67P00 - SPK" is a part number with its 5-pack, not words (partish.packNumber).
  const asked = require('./partish').packNumber(phrase) || String(phrase || '').trim();
  // THE CAR THIS CHAT IS ABOUT, when the search was not told one: from the
  // registration number or the make / model / year they gave (core/vehicle).
  if (!vehicle && chatId) {
    const car = require('./vehicle').get(chatId);
    if (car) vehicle = [require('../integrations/vahan').searchWords(car) || [car.maker, car.model].filter(Boolean).join(' '), car.year, car.fuel].filter(Boolean).join(' ');
  }
  const rounds = [];
  const leads = [];
  // A MAKER'S MODEL CODE they wrote ("74L Rear Drum") is not optional: a part
  // offered must carry it in its number (8 Oct, live: two non-Maruti
  // "J9668…" numbers were offered for "74L-Rear Drum").
  const code = require('./partWords').modelCodeIn(asked);
  const errorsBefore = require('./availability').nameSearchErrors();
  const makerOf = require('../agent/tools/web')._internals.makerOf;
  const wantedMaker = makerOf(asked) || makerOf(vehicle || '');
  const sharedKey = normNo(asked) + '|' + normNo(vehicle || '');
  let fromShared = false;
  const finish = (status, candidates = []) => {
    // OPTIONS FOR ANOTHER MAKER'S CAR ARE NOT OPTIONS (a number they typed
    // themselves is theirs, whatever its name says — only options are cut).
    if (wantedMaker && status === 'options' && candidates.length) {
      const kept = candidates.filter((c) => !otherMaker(wantedMaker, c));
      if (kept.length !== candidates.length) store.log('hunt', `"${asked.slice(0, 40)}": ${candidates.length - kept.length} option(s) for a car other than ${wantedMaker} dropped`);
      candidates = kept;
      if (!kept.length) status = 'nothing';
    }
    // A NUMBER THEY WROTE beside the name ("546488606301 REAR BUMPER SKIN"):
    // an option far from it is another part of the same kind, not theirs.
    const typed = typedNumberIn(asked);
    if (typed && status === 'options' && candidates.length) {
      const kept = candidates.filter((c) => /taught|answered before/.test(String(c.how || '')) || distance(normNo(c.partNo), normNo(typed)) <= closeEdits(typed) || normNo(c.partNo).includes(normNo(typed)));
      if (kept.length !== candidates.length) store.log('hunt', `"${asked.slice(0, 40)}": ${candidates.length - kept.length} option(s) far from the number written (${typed}) dropped`);
      candidates = kept;
      if (!kept.length) status = 'nothing';
    }
    if (code && candidates.length && (status === 'found' || status === 'options')) {
      const kept = candidates.filter((c) => normNo(c.partNo).includes(code));
      if (kept.length !== candidates.length) store.log('hunt', `"${asked.slice(0, 40)}": ${candidates.length - kept.length} without model code ${code} dropped`);
      candidates = kept;
      if (!kept.length) status = 'nothing';
      else if (status === 'found' && kept.length > 1 && !/taught/.test(String(kept[0].how || ''))) status = 'options';
    }
    // THE PACK SIZE THEY NAMED (founder, 6 Nov; live, Krishna Kumar: "Cartrends 5w30 3.5l" got ten oils from 1 L
    // to 210 L): that size only, or, with none of it, the nearest smaller and bigger (core/packSize).
    if ((status === 'options' || status === 'found') && candidates.length > 1) {
      const sized = require('./packSize').bySize(asked, candidates);
      if (sized.items.length !== candidates.length) {
        store.log('hunt', `"${asked.slice(0, 40)}": ${candidates.length - sized.items.length} option(s) of another pack size dropped (${sized.exact ? 'that size kept' : 'nearest sizes kept'})`);
        candidates = sized.items;
        if (candidates.length === 1 && sized.exact) status = 'found';
      }
    }
    // ANOTHER CAR, OR THE OTHER SIDE (Module 5, `parts` in CONVERSATION_LIVE). Off, it is only logged, to
    // be read before it goes live. A number they wrote, or a taught answer, is theirs.
    if ((status === 'options' || status === 'found') && candidates.length && !isNumberQuery(asked) && !typedNumberIn(asked)) {
      const partSearch = require('./convo/partSearch');
      const wrong = candidates.filter((c) => !/taught|answered before/.test(String(c.how || '')) && partSearch.conflictsWithAsk(`${asked} ${vehicle || ''}`, c));
      if (wrong.length) {
        const on = require('./convo/live').isLive('parts');
        store.log('hunt', `"${asked.slice(0, 40)}": ${wrong.length} of ${candidates.length} for another car or side ${on ? 'dropped' : 'would be dropped'}: ${wrong.slice(0, 3).map((c) => c.partNo).join(', ')}`);
        if (on) {
          candidates = candidates.filter((c) => !wrong.includes(c));
          if (!candidates.length) status = 'nothing';
        }
      }
    }
    // NOTHING FOUND WHILE THE PORTAL WAS FAILING is not "we don't have it":
    // the search could not be checked (search repair, 9 Oct).
    if (status === 'nothing' && require('./availability').nameSearchErrors() > errorsBefore) status = 'unverified';
    const result = { status, candidates, rounds, webCandidates: [...new Set(leads)].slice(0, 6) };
    // Kept for everyone — not a search the portal or the web could not finish.
    const failed = rounds.some((r) => r.confidence === 'error');
    if (!fromShared && ours === ourSources && webSearch === undefined && normNo(asked) && !failed && status !== 'unverified') shared.set(sharedKey, { at: Date.now(), status, candidates, rounds, webCandidates: result.webCandidates });
    if (chatId) {
      hunts.set(chatId, { at: Date.now(), phrase: asked, ...result });
      const fresh = Object.entries(byPhrase.get(chatId) || {}).filter(([, v]) => Date.now() - (v.at || 0) < FRESH_MS);
      byPhrase.set(chatId, Object.fromEntries([...fresh, [normNo(asked), { at: Date.now(), status, candidates: candidates.map((c) => ({ partNo: c.partNo, name: c.name || null })) }]].slice(-20)));
    }
    store.log('hunt', `${chatId || '-'} "${asked.slice(0, 50)}": ${rounds.map((r) => `R${r.round} ${r.source} ${r.confidence}`).join(' → ')} => ${status}${candidates.length ? ' ' + candidates.map((c) => c.partNo).join(', ') : ''}`);
    return result;
  };
  if (!asked) return finish('nothing');
  const relatedOrNothing = async () => {
    // A part number they typed is not "related" to another product's rows.
    if (isNumberQuery(asked)) return finish('nothing');
    const t = Date.now();
    const rel = await relatedOnPortal(asked, vehicle).catch(() => []);
    rounds.push({ round: rounds.length + 1, source: 'related parts on the portal', confidence: rel.length ? 'medium' : 'none', found: rel.length, ms: Date.now() - t });
    return rel.length ? finish('options', rel) : finish('nothing');
  };
  // Options that the car's maker, the model code or the number written all
  // ruled out (31 Oct, live: "dzire side mirror bracket" had one option, for
  // another maker, and ended as "nothing"): the related parts are tried.
  const optionsOr = async (cands) => {
    const r = finish('options', cands);
    return r.status === 'nothing' ? relatedOrNothing() : r;
  };

  // The same search done in the last hours, in any chat: the same answer.
  const before = ours === ourSources && webSearch === undefined ? shared.get(sharedKey) : null;
  if (before && Date.now() - (before.at || 0) < SHARED_MS) {
    const knowledge = require('./knowledge');
    if (!knowledge.lookupAlias(asked) && !knowledge.notCarried(asked)) {
      fromShared = true;
      rounds.push(...(before.rounds || []));
      leads.push(...(before.webCandidates || []));
      store.log('hunt', `"${asked.slice(0, 50)}": searched before ${Math.round((Date.now() - before.at) / 60000)} min ago — the same answer`);
      return finish(before.status, before.candidates || []);
    }
  }

  const search = webSearch === undefined ? defaultWebSearch() : webSearch;
  // A PIECE OF A NUMBER WITH THE PART'S NAME ("C7000 ARM"): the whole number
  // first — our catalogue, then the web (completeNumber).
  if (fragmentIn(asked) && !codeSizeOf(asked) && !require('./knowledge').lookupAlias(asked)) {
    const done = await completeNumber({ text: asked, vehicle, customer, webSearch: search, webOnlyIfKnownPiece: true });
    if (done) {
      rounds.push(...done.rounds);
      leads.push(...done.webCandidates);
      if (done.status !== 'nothing') return finish(done.status, done.candidates);
    }
  }
  const queries = require('../agent/tools/web')._internals.queriesFor(asked, vehicle);
  const own = normNo(asked);
  // The web rounds: each failed one is retried with the next query; a round
  // with not a single lead ends them (rephrasing will not find one).
  const webRounds = async (first, last) => {
    for (let round = first; round <= last; round++) {
      const qi = round - first;
      if (!queries[qi]) break;
      if (qi && BACKOFF_MS[Math.min(qi, BACKOFF_MS.length - 1)]) await sleep(BACKOFF_MS[Math.min(qi, BACKOFF_MS.length - 1)]);
      const t = Date.now();
      const r = await webRound(queries[qi], search, customer, asked);
      r.leads = r.leads.filter((l) => normNo(l) !== own);
      r.confirmed = r.confirmed.filter((c) => normNo(c.partNo) !== own);
      if (r.confidence === 'high' && !r.confirmed.length) r.confidence = r.leads.length ? 'low' : 'none';
      if (r.confidence === 'low' && !r.leads.length) r.confidence = 'none';
      rounds.push({ round, source: 'web', query: queries[qi], confidence: r.confidence, found: r.leads.length, ms: Date.now() - t });
      if (r.confidence === 'error') continue;
      leads.push(...r.leads);
      if (r.confidence === 'high') return r.confirmed;
      // BOODMO IS ALWAYS ASKED (founder, 31 Oct: "bot websearch the part and
      // also use website of boodmo"): an open-web round with no leads ends
      // the search only once the Boodmo round has been tried.
      if (r.confidence === 'none' && !/boodmo/i.test(queries[qi + 1] || '')) break;
    }
    return null;
  };

  // A PART ASKED BY NAME: THE WEB FIRST (founder, 8 Oct: "first search on web
  // when part name come as like Disc plate 66r original, and find the part
  // no. and then search that part in dealer portal if it find the same part
  // with name match and score 90+ then show"). Only what a person on our team
  // already taught for these words comes before it — their own answer,
  // instant. A typed part number still goes to the portal first.
  // What our team taught for these words, with or without a web search behind it.
  const taughtFirst = !isNumberQuery(asked) ? require('./knowledge').lookupAlias(asked) : null;
  if (!isNumberQuery(asked) && (search || taughtFirst)) {
    const knowledge = require('./knowledge');
    const taught = taughtFirst;
    if (taught) {
      // What was taught leads, and every product by the same name comes with
      // it (ourSources sameKind) — a lesson adds to the results, never hides
      // the rest (10 Oct, live, Shubham: "ye bhi part show hona chahiye").
      const t0 = Date.now();
      const r = await ours(asked, vehicle);
      // WHAT HE TAUGHT WINS (founder, 13 Oct, "Cartrend wiper blade 24 inch":
      // Prateek Sir taught CTWBSI26P-24INCH and the portal's name search also
      // returns CTWIPER24INCH, so the bot kept asking which). It is FOUND, and
      // first; the others stay behind it as alternatives — shown, not asked —
      // and one in stock stands in when his has none (customerBot).
      const others = (r.candidates || []).filter((c) => normNo(c.partNo) !== normNo(taught));
      const mine = (r.candidates || []).find((c) => normNo(c.partNo) === normNo(taught));
      // A TAUGHT CODE THE PORTAL NO LONGER KNOWS never leads (founder, 14 Nov: "check shubham singh rajput
      // msg log why bot not search part and then say it alredy in cart why?"; live, Customer Testing:
      // "Cartrends wiper blade 22inch" was taught on 23 Sep as CTWBSI26P-22INCH, the portal now has it as
      // CTWIPER22INCH, and the dead code went into the cart with no name, MRP or stock). Asked once: the
      // portal's own match stands in, or the search goes on as for words nobody taught. A portal that
      // does not answer keeps the lesson.
      if (!mine && (await taughtGone(taught))) {
        store.log('hunt', `"${asked.slice(0, 50)}": taught ${taught} is not on the portal — ${others.length ? 'its own match is used' : 'searched as untaught'}`);
        rounds.push({ round: 1, source: 'taught by our team', confidence: 'not_on_portal', found: 0, ms: Date.now() - t0 });
        if (others.length) return finish(others.length === 1 ? 'found' : 'options', others);
      } else {
        const cands = [{ ...(mine || { partNo: taught, name: null }), how: 'taught to us before' }, ...others];
        rounds.push({ round: 1, source: 'taught by our team', confidence: 'high', found: cands.length, ms: Date.now() - t0 });
        return finish('found', cands);
      }
    }
    const refused = knowledge.notCarried(asked);
    if (refused) {
      rounds.push({ round: 1, source: 'taught by our team', confidence: 'not_carried', found: 0, ms: 0 });
      return finish('not_carried');
    }
    const fromWeb = await webRounds(1, 2);
    if (fromWeb && fromWeb.length) return finish(fromWeb.length === 1 ? 'found' : 'options', fromWeb);
    // Nothing the web named passed the portal and the name check: our own
    // catalogue, as before.
    const t1 = Date.now();
    const r1b = await ours(asked, vehicle);
    rounds.push({ round: rounds.length + 1, source: 'our catalogue', confidence: r1b.confidence, found: r1b.candidates.length, ms: Date.now() - t1 });
    if (r1b.confidence === 'not_carried') return finish('not_carried');
    if (r1b.confidence === 'high') return finish('found', r1b.candidates);
    if (r1b.confidence === 'medium') return optionsOr(r1b.candidates);
    if ((r1b.close || []).length) return optionsOr(r1b.close);
    return relatedOrNothing();
  }

  // Round 1 — ours.
  const t0 = Date.now();
  const r1 = await ours(asked, vehicle);
  rounds.push({ round: 1, source: 'our catalogue', confidence: r1.confidence, found: r1.candidates.length, ms: Date.now() - t0 });
  if (r1.confidence === 'not_carried') return finish('not_carried');
  if (r1.confidence === 'high') return finish('found', r1.candidates);
  if (r1.confidence === 'medium') return finish('options', r1.candidates);

  // A part number that was not ours exactly: the portal's near numbers are
  // the fallback when the web has nothing better.
  const close = r1.close || [];
  const fallback = () => (close.length ? optionsOr(close) : relatedOrNothing());

  // We could not understand it ourselves: the web is enabled.
  if (!search) {
    rounds.push({ round: 2, source: 'web', confidence: 'unavailable', found: 0, ms: 0 });
    return fallback();
  }
  const fromWeb = await webRounds(2, MAX_ROUNDS);
  if (fromWeb && fromWeb.length) return finish(fromWeb.length === 1 ? 'found' : 'options', fromWeb);
  return fallback();
}

// A hunt done elsewhere — identify_part_from_photo searches with the photo
// itself, and its outcome counts the same for the escalation gate.
function note(chatId, { phrase, status, candidates = [], webCandidates = [], how = 'photo' }) {
  if (!chatId) return;
  hunts.set(chatId, { at: Date.now(), phrase: String(phrase || ''), status, candidates, rounds: [{ round: 1, source: how, confidence: status }], webCandidates });
}

// The options this chat's hunt found for these words -> [{ partNo, name }].
function optionsFor(chatId, phrase) {
  const h = chatId && phrase ? (byPhrase.get(chatId) || {})[normNo(phrase)] : null;
  if (!h || Date.now() - (h.at || 0) >= FRESH_MS || (h.status !== 'options' && h.status !== 'found')) return [];
  return h.candidates || [];
}

function last(chatId) {
  const h = chatId ? hunts.get(chatId) : null;
  return h && Date.now() - (h.at || 0) < FRESH_MS ? h : null;
}

// "Nahi, ye wala nahi", "galat hai", "not this one", "koi aur dikhao".
const REJECTED = /\b(nahi|nhi|nai|nahin|no|not|galat|glt|wrong|alag|different|dusra|doosra|dusri|other|koi\s+aur|aur\s+(koi|dikhao|batao)|match\s+(nahi|nhi)|same\s+(nahi|nhi)|wo\s+nahi|vo\s+nahi|ye\s+nahi|yeh\s+nahi)\b/i;

// MAY THIS PART QUESTION GO TO THE EXPERT? -> { ok, why, hunt }
//   - not hunted (or long ago): no — search first;
//   - hunted, nothing found: yes;
//   - hunted, something found: only once the customer has said, AFTER the
//     hunt, that it is not theirs.
function mayEscalate(chatId) {
  const h = last(chatId);
  if (!h) {
    return { ok: false, why: 'Search first: call find_part with their words (identify_part_from_photo for a photo). The expert is the last step, only after the bot has searched itself — our catalogue, then the web.' };
  }
  if (h.status === 'nothing' || h.status === 'unverified') return { ok: true, hunt: h };
  let rejected = false;
  try {
    rejected = require('./conversation')
      .turns(chatId)
      .some((t) => t.role === 'customer' && (t.at || 0) > h.at && REJECTED.test(String(t.text || '')));
  } catch (_) {
    rejected = false;
  }
  if (rejected) {
    // A TAUGHT ANSWER THEY SAID WAS WRONG counts against those words
    // (core/knowledge noteMiss) — once per hunt (QA review, 7 Oct).
    if (!h.missNoted) {
      const learned = (h.candidates || []).filter((c) => /taught to us before|answered before in other words/.test(String(c.how || '')));
      for (const c of learned) require('./knowledge').noteMiss(h.phrase, c.partNo);
      if (learned.length && chatId) hunts.set(chatId, { ...h, missNoted: true });
    }
    return { ok: true, hunt: h };
  }
  const shown = (h.candidates || []).map((c) => c.partNo).join(', ');
  return {
    ok: false,
    hunt: h,
    why:
      h.status === 'not_carried'
        ? 'We were told before that we do not carry this — tell them so; no person needs asking.'
        : `The search found ${shown}. Show it first: check_stock_and_price and ask if it is the part they mean. Only if they say it is not, ask_a_person.`,
  };
}

module.exports = { _fits: fits, _carriesEveryWord: carriesEveryWord, _taughtGone: taughtGone, _webRound: webRound, OPTIONS_MAX, _relatedOnPortal: relatedOnPortal, hunt, completeNumber, fragmentIn, note, last, optionsFor, mayEscalate, isNumberQuery, codeSizeOf, MAX_ROUNDS, BACKOFF_MS, _ourSources: ourSources, _REJECTED: REJECTED, _namesTheProduct: namesTheProduct, _carriesEveryWord: carriesEveryWord, _otherMaker: otherMaker };
