'use strict';
// WHICH PART IS THE CUSTOMER TALKING ABOUT?
//
// Three tools, deliberately in the order the agent should reach for them:
// what we have already been taught, then the catalogue index, then the live
// portal search. The first costs nothing and is exact; the last is slow and
// is the one that quoted a Fortuner blade for a Cartrends question on 23 Sep.
//
// The guards live in here, not in the prompt. matchTrustworthy and the
// near-tie margin decide what comes back, so the model cannot talk its way
// past them — it never sees the rejected row.
const { tool } = require('langchain');
const { z } = require('zod');

const knowledge = require('../../core/knowledge');
const availability = require('../../core/availability');
const partsIndex = require('../../core/parts');
const store = require('../../store');

// What every parts tool returns, so the agent reads one shape.
//   found:    one part number it may rely on
//   options:  several — the agent must not pick, and the customer is not asked
//             either: they go to Prateek Sir (ask_a_person "ambiguous"),
//             founder 12 Oct
//   none:     nothing; try the next tool, or ask a person
const found = (partNo, name, how) => JSON.stringify({ result: 'found', partNo, name: name || null, how });
const options = (rows, why) =>
  JSON.stringify({
    result: 'options',
    why,
    options: rows.slice(0, require('../../core/partHunt').OPTIONS_MAX).map((r) => ({ partNo: r.partNo || r.part_no, name: (r.name || '').slice(0, 70) })),
    nextStep: rows.length >= 2 ? OPTIONS_STEP : ONE_STEP,
  });
// One part is not a choice: they are asked if it is theirs.
const ONE_STEP = 'Only one part came close. Call check_stock_and_price on it and ask them if it is the part they mean; if they say no, ask_a_person.';
// Several parts fit: the one asking chooses (founder, 15 Oct: back to the rule before 12 Oct).
const OPTIONS_STEP = 'Several parts fit. check_stock_and_price on them, show EVERY one of them (never only the first few) as a numbered list — "1.", "2." … each with its part number, name, price and stock — and end with ONLY: "Kaunsa chahiye? Serial number bhejiye." Never ask how many yet, and never pick one for them. Their serial number ("2", "2 wala") is the part: say it back in one line and then ask how many pieces; the rest goes on as usual. Only if they say none is theirs: ask_a_person.';
const none = (why) => JSON.stringify({ result: 'none', why });

const lookupKnownPart = tool(
  async ({ phrase }) => {
    const asked = String(phrase || '').trim();
    if (!asked) return none('nothing was asked for');

    // 1. a phrase somebody already taught us, or a size out of a learned range
    // A LEARNED ANSWER IS HELD TO WHAT THEY ASK (founder, 15 Dec; live: "Cartrend engine oil 5w30 3.5 ltr" answered with
    // the IDEMITSU oil an agent had picked the day before). Brand, grade, size or MRP not matching: not used, searched.
    const spec = require('../../core/partSpec');
    const alias = knowledge.lookupAlias(asked);
    if (alias) {
      const off = await spec.verifyPart(asked, alias).catch(() => null);
      if (!off) return found(alias, null, 'learned earlier');
      store.log('part-spec', `"${asked.slice(0, 50)}": learned ${alias} not used — ${spec.whyNot(off.wrong)}`);
      return none('what was learned for these words does not match what they asked (' + spec.whyNot(off.wrong) + ') — search with find_part');
    }

    // 2. a learned range that needs the size naming — "Cartend wiper blade"
    //    with no number. Shown, never guessed at.
    const fam = knowledge.familyFor(asked);
    if (fam && fam.variant) return found(fam.variant.partNo, fam.family.subject, 'learned range');
    if (fam) {
      return options(
        fam.family.variants.map((v) => ({ partNo: v.partNo, name: fam.family.subject + ' ' + v.label })),
        'we stock ' + fam.family.variants.length + ' of these — which one?',
      );
    }

    // 3. a part we already said is not carried. Answering from memory beats
    //    asking a person the same question a second time.
    const refused = knowledge.notCarried(asked);
    if (refused) return JSON.stringify({ result: 'not_carried', since: refused.at, why: 'we were told we do not carry this' });

    // 4. THE SAME QUESTION, IN DIFFERENT WORDS.
    //
    //    Everything above is a string key, and a string key only answers the
    //    wording it was taught. A sentence is never typed twice the same way,
    //    so a part the specialist had already named came back to him under a
    //    new phrasing. The phrases he answered are embedded (core/parts/
    //    aliases), and this finds them by meaning. It will not pick between
    //    two remembered parts, and will not answer across a brand the
    //    customer named.
    const recalled = await partsIndex.recall(asked).catch(() => null);
    if (recalled && recalled.partNo) {
      const off = await require('../../core/partSpec').verifyPart(asked, recalled.partNo, recalled.name).catch(() => null);
      if (off) {
        store.log('part-spec', `"${asked.slice(0, 50)}": recalled ${recalled.partNo} not used — ${require('../../core/partSpec').whyNot(off.wrong)}`);
        return none('the closest thing taught before does not match what they asked — search with find_part');
      }
      // Taught under this wording too, so the next one is the free exact hit
      // at step 1 rather than another embedding call.
      knowledge.learnAlias(asked, recalled.partNo, 'memory', { partName: recalled.name });
      return found(recalled.partNo, recalled.name, 'answered before as "' + String(recalled.phrase || '').slice(0, 40) + '"');
    }

    return none('not taught yet');
  },
  {
    name: 'lookup_known_part',
    description:
      'Resolve a part the bot has ALREADY been taught: an exact part number, a learned shortcut such as "CTWB 18", one size out of a learned range such as "Cartend wiper blade 16 number", or a question the specialist answered before in different words. ' +
      'Nearly free, and it is the only tool that knows what a person has already told us. ALWAYS TRY THIS FIRST for any message that names a part. ' +
      'Returns result "found" with a part number, "options" when the wording matches a range but not one size, "not_carried" when we were told we do not stock it, or "none" if it has not been taught.',
    schema: z.object({ phrase: z.string().describe('the customer\'s own words for the part, exactly as they wrote them') }),
  },
);

const searchCatalogueIndex = tool(
  async ({ phrase }) => {
    const asked = String(phrase || '').trim();
    if (!asked) return none('nothing was asked for');
    if (!partsIndex.enabled()) return none('the catalogue index is not configured');

    const hit = await partsIndex.find(asked);
    if (!hit) return none('nothing in the index came close');
    if (hit.partNo) return found(hit.partNo, hit.name, hit.exact ? 'exact part number' : 'catalogue index');

    // The index deliberately refuses to choose: a near-tie, or a match that
    // contradicts the brand the customer named. Both mean SHOW, never pick.
    const why = hit.contradicts
      ? 'the closest part is not the brand they asked for'
      : hit.tooClose
        ? 'two parts are too close to call'
        : 'nothing was close enough to be sure';
    return (hit.candidates || []).length ? options(hit.candidates, why) : none(why);
  },
  {
    name: 'search_catalogue_index',
    description:
      'Find a part by MEANING in the indexed catalogue. Use when lookup_known_part returned "none". ' +
      'Handles dealer wording and phonetic spelling such as "barek oil cap" or "wiper bottel". ' +
      'Returns "found" only when one part clearly wins; otherwise "options" for the customer to choose from. It will NOT guess between two close parts, and will not return a part of a different brand to the one asked for.',
    schema: z.object({ phrase: z.string().describe('the customer\'s own words for the part') }),
  },
);

const searchPortalCatalogue = tool(
  async ({ phrase }, cfg) => {
    const asked = String(phrase || '').trim();
    if (!asked) return none('nothing was asked for');
    let rows = [];
    try {
      rows = ((await availability.byName(asked)) || {}).top || [];
    } catch (e) {
      store.log('agent', 'portal catalogue search failed: ' + String((e && e.message) || e).slice(0, 80));
      return none('the dealer portal did not answer');
    }
    if (!rows.length) return none('the portal catalogue has nothing matching those words');

    // ONE ROW IS NOT THE SAME AS THE RIGHT ROW. The portal drops words it
    // cannot use, so "Cartend wiper blade 17 number" became "wiper blade 17"
    // and matched a Fortuner blade. A single hit that contradicts the question
    // is shown, not returned as the answer.
    if (rows.length === 1 && availability.matchTrustworthy(asked, rows[0])) {
      // Worth keeping: the next customer asking this way skips the search, and
      // the next one asking ANOTHER way skips it too — the words go to the
      // phrase memory, the part to the catalogue index.
      partsIndex.remember({ partNo: rows[0].partNo, name: rows[0].name }).catch(() => {});
      partsIndex
        .rememberPhrase({ phrase: asked, partNo: rows[0].partNo, partName: rows[0].name, source: 'portal' })
        .catch(() => {});
      return found(rows[0].partNo, rows[0].name, 'portal catalogue, single confident match');
    }
    // SEVERAL PARTS CARRY THAT NAME: Prateek Sir picks (founder, 12 Oct), so
    // no photos of them go to the customer — those asked him to pick by sight
    // (3 Oct). A single confident match gets its photo from
    // check_stock_and_price, which the agent calls next.
    require('../../core/partOptions').markChoice(contextFrom(cfg).chatId, asked, rows.slice(0, require('../../core/partHunt').OPTIONS_MAX).map((r) => r.partNo || r.part_no));
    return options(rows, rows.length === 1 ? 'the only match is not the brand they asked for' : rows.length + ' parts carry that name');
  },
  {
    name: 'search_portal_catalogue',
    description:
      'Search the LIVE dealer portal catalogue by name. Slower than the index. Use only when both lookup_known_part and search_catalogue_index returned "none". ' +
      'Returns "found" only when exactly one part matches AND it does not contradict what the customer said; otherwise "options". Never returns a part of a different brand as though it were the answer.',
    schema: z.object({ phrase: z.string().describe('the part name or description to search the catalogue for') }),
  },
);

// "alloys for Fronx, Grand Vitara and Scorpio Classic and maruti steering and
// parcel trays" -> ["alloys for Fronx, Grand Vitara, Scorpio Classic",
// "maruti steering", "parcel trays"]: the pieces that name a part, each with
// the cars listed after it. null when it names one part (a part for several
// cars is still one part here).
const CAR_WORDS_EXTRA = new Set(['grand', 'classic', 'new', 'old', 'plus', 'neo', 'sport', 'cross', 'nexa', 'model', 'lxi', 'vxi', 'zxi', 'ldi', 'vdi', 'zdi', 'diesel', 'petrol', 'cng']);
function partsInList(description) {
  const partish = require('../../core/partish');
  const pieces = String(description || '')
    .split(/,|;|\n|&|\band\b|\baur\b|\btatha\b/i)
    .map((x) => x.trim())
    .filter(Boolean);
  if (pieces.length < 2) return null;
  const namesPart = (s) =>
    s
      .split(/\s+/)
      .filter((w) => w.length > 2 && !partish.isCarWord(w) && !partish.isMaker(w) && !partish.isFiller(w) && !partish.isPositionWord(w) && !partish.isYear(w))
      .some((w) => !CAR_WORDS_EXTRA.has(w.toLowerCase()));
  // A piece with no part of its own belongs to its neighbour: cars after a
  // part ("alloys for Fronx, Baleno"), a side before one ("front and rear
  // bumper").
  const out = [];
  let lead = '';
  for (const p of pieces) {
    if (namesPart(p)) out.push(lead ? lead + ' and ' + p : p), (lead = '');
    else if (out.length) out[out.length - 1] += ', ' + p;
    else lead = lead ? lead + ' and ' + p : p;
  }
  return out.length > 1 ? out : null;
}

// THE BOT SEARCHES ITSELF BEFORE ANYONE IS ASKED (founder, 3 Oct). One call
// runs the whole hunt (core/partHunt): our own knowledge, then — when that
// cannot understand it — the web, three rounds at most, a round with no
// signal ending it early. The expert is only reachable afterwards.
// A CODE'S VARIANTS, BY THE WORDS WRITTEN BESIDE IT (founder, 11 Dec). Variants are the portal numbers that are the code
// itself or the code, a space / dash / #, then words ("CT002", "CT002 THROTTLE BODY 500ML") — never a longer number that
// only starts with it ("CT002128" is another part). A size written ("500 ml", "3.5 ltr", "16 inch") must be in the
// variant; a variant with a different size is out. The winner must fit their words better than the bare code does.
// -> the row, or null (the bare code, or nothing clear).
const SIZE_RE = /(\d+(?:\.\d+)?)\s*(ml|ltrs?|litres?|liters?|l|kg|kgs|gms?|g|mm|inch(?:es)?|in)\b/gi;
const UNIT = (u) => { u = u.toLowerCase(); if (/^(l|ltrs?|litres?|liters?)$/.test(u)) return 'L'; if (/^(gms?|g)$/.test(u)) return 'G'; if (/^kgs?$/.test(u)) return 'KG'; if (/^(inch(es)?|in)$/.test(u)) return 'IN'; return u.toUpperCase(); };
const sizesIn = (t) => [...String(t || '').matchAll(SIZE_RE)].map((m) => Number(m[1]) + UNIT(m[2]));
function bestVariant(code, description, rows) {
  const norm = (x) => String(x || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const c = norm(code);
  const fam = (rows || []).filter((r) => {
    const p = String(r.partNo || '').toUpperCase().trim();
    if (norm(p) === c) return true;
    const i = p.indexOf(String(code).toUpperCase().trim());
    return i === 0 && /^[\s\-#_/]/.test(p.slice(String(code).trim().length));
  });
  if (fam.length < 2) return null;
  const at = String(description || '').toUpperCase().indexOf(String(code).toUpperCase().trim());
  const rest = at < 0 ? String(description || '') : String(description).slice(0, at) + ' ' + String(description).slice(at + String(code).trim().length);
  const want = sizesIn(rest);
  const words = rest.replace(SIZE_RE, ' ').toUpperCase().split(/[^A-Z0-9]+/).filter((w) => w.length >= 3);
  const score = (r) => {
    const text = String(r.partNo || '') + ' ' + String(r.name || '');
    const has = sizesIn(text);
    if (want.length && has.length && !want.some((w) => has.includes(w))) return -1; // a different size
    const sizeHit = want.filter((w) => has.includes(w)).length;
    const hay = norm(text);
    return sizeHit * 10 + words.filter((w) => hay.includes(w)).length;
  };
  const ranked = fam.map((r) => ({ r, s: score(r) })).sort((a, b) => b.s - a.s);
  const bare = ranked.find((x) => norm(x.r.partNo) === c);
  const top = ranked[0];
  if (!top || top.s <= 0 || norm(top.r.partNo) === c) return null;
  if (ranked[1] && ranked[1].s === top.s) return null; // two fit as well: not clear
  if (bare && bare.s >= top.s) return null;
  return top.r;
}

const findPart = tool(
  async ({ description, vehicle, carUnknown }, cfg) => {
    const held = require('./staffOrders').customerFirst(cfg);
    if (held) return held;
    const { contextFrom } = require('../context');
    const ctx = contextFrom(cfg);
    // Searched in their words, not in a name the assistant guessed (core/ownWords).
    description = require('../../core/ownWords').forSearch(description, { chatId: ctx.chatId, body: (((cfg && cfg.configurable) || {}).message || {}).body });
    const cars = require('../../core/vehicle');
    const hunt = require('../../core/partHunt');
    // The car they named is this chat's car from now on (asked once a chat).
    if (vehicle && ctx.chatId) {
      const said = cars.fromWords(vehicle);
      if (said && !cars.get(ctx.chatId)) cars.remember(ctx.chatId, said);
    }
    // THE CAR FIRST (founder, 6 Oct): a part described in words, for a
    // particular car, is searched only once we know the car — registration
    // number first, else make, model and year. Not for a part number, a part
    // that fits any car, a car already in their words, or a customer who has
    // said they do not know it.
    const known = vehicle || (ctx.chatId && cars.get(ctx.chatId));
    // A part number ANYWHERE in it is enough too ("CTWBSI26P-16 Inch", 7 Oct, live:
    // Ronak was asked which car for our own wiper codes).
    const hasNumber = String(description || '').split(/[\s,;/()]+/).some((w) => require('../../core/partish').isPartNumber(w));
    // OUR CATALOGUE SAYS IT FITS EVERY CAR (10 Oct, live, Shubham: "Ec star
    // 0w20", an engine oil, was asked "kis gaadi ke liye?" twice): when the
    // rows carrying every word asked are "All Cars" products, no car is asked.
    const forAllCars = async () => {
      const rows = ((await require('../../core/availability').byName(description).catch(() => null)) || {}).top || [];
      const same = rows.filter((r) => hunt._carriesEveryWord(description, r));
      return same.length > 0 && same.every((r) => /\ball\s*(cars|vehicles|models)\b|\buniversal\b/i.test(String(r.name || '')));
    };
    if (!known && !carUnknown && !hasNumber && !hunt.isNumberQuery(description) && !cars.partFitsAnyCar(description) && !cars.namesACar(description) && !(await forAllCars())) {
      // Without the registry (no VAHAN key) a registration number tells us
      // nothing, so it is not asked for.
      const byPlate = require('../../integrations/vahan').enabled();
      return JSON.stringify({
        result: 'need_vehicle',
        nextStep:
          (byPlate
            ? 'Before searching, ask which car it is for: first ask for the car\'s REGISTRATION NUMBER (e.g. DL7CW1692) — we read the exact model, year and fuel from it (lookup_vehicle). If they do not have it, ask for the MAKE, MODEL and YEAR (e.g. "Maruti Swift 2018 petrol"). '
            : 'Before searching, ask which car it is for: the MAKE, MODEL and YEAR (e.g. "Maruti Swift 2018 petrol"). ') +
          'One short question. Then call find_part again with vehicle. If they say they do not know the car, call find_part with carUnknown: true.',
      });
    }
    // SEVERAL PARTS IN ONE DESCRIPTION (8 Oct, live test: "Maruti steering
    // wheel and parcel trays" went as one search and neither was found) —
    // sent back to be searched one part at a time.
    const several = partsInList(description);
    if (several) {
      return JSON.stringify({
        result: 'several_parts',
        parts: several,
        nextStep: 'This names several different parts. Call find_part once for EACH of these, together in this same turn (a part for several cars: one call per car). Then quote every one that was found, with its price.',
      });
    }
    // A NUMBER THEY WROTE THAT IS ON THE PORTAL IS THEIR PART, whatever word came with it (founder's
    // report, 3 Nov, Car Shoppe: "Bracket 71731M68P00" was set aside because the portal calls it a
    // bumper, and 71732M68P00 was offered). A word that does not fit is said, not decided.
    const words = String(description || '').trim().split(/[\s,;/()]+/).filter(Boolean);
    const written = words.filter((w) => require('../../core/partish').isPartNumber(w));
    const sameNo = (a, b) => String(a || '').toUpperCase().replace(/[^A-Z0-9]/g, '') === String(b || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const packed = require('../../core/partish').packNumberIn(description);
    // THE WHOLE TEXT IS THE PART NUMBER (founder, 11 Dec; live 10 Dec, Surender: "CT002 THROTTLE BODY 500ML" is the
    // portal's number for the 500 ml can, "CT002" alone the 150 ml one — the code in it won, three times).
    if (written.length >= 1 && words.length > 1) {
      const whole = String(description).trim();
      const rows = ((await require('../../integrations/dealerPortal').searchByName(whole, 3).catch(() => null)) || {}).top || [];
      const exact = rows.find((r) => sameNo(r.partNo, whole));
      if (exact) return JSON.stringify({ result: 'found', parts: [{ partNo: exact.partNo, name: exact.name, how: 'the number they wrote' }], nextStep: `This is the number they wrote, whole, and it is on the portal as "${String(exact.name || '').slice(0, 80)}". Call check_stock_and_price on "${exact.partNo}" exactly as written, spaces and all.` });
    }
    if ((written.length === 1 && words.length > 1) || (packed && words.length > 1)) {
      const asNumber = packed || written[0];
      const rows = ((await require('../../integrations/dealerPortal').searchByName(asNumber, 15).catch(() => null)) || {}).top || [];
      // THE VARIANT THEIR WORDS NAME (founder, 11 Dec: "don't make this fix only for this part — whenever anyone gives a
      // part name like this, bot know"). The portal keeps variants of one code as "<code> <words>" ("CT002" 150 ml,
      // "CT002 THROTTLE BODY 500ML" 500 ml). When the words written beside the code ("CT002 500 ml") fit one variant
      // better than the bare code — a size they wrote that the bare code does not have — that variant is their part.
      const variant = bestVariant(asNumber, description, rows);
      if (variant) return JSON.stringify({ result: 'found', parts: [{ partNo: variant.partNo, name: variant.name, how: 'the variant of the code their words name' }], nextStep: `They wrote ${asNumber} with "${String(description).slice(0, 60)}"; the portal's variant that fits those words is "${variant.partNo}" (${String(variant.name || '').slice(0, 80)}). Call check_stock_and_price on "${variant.partNo}" exactly as written, spaces and all.` });
      const exact = rows.find((r) => sameNo(r.partNo, asNumber));
      if (exact) return JSON.stringify({ result: 'found', parts: [{ partNo: exact.partNo, name: exact.name, how: 'the number they wrote' }], nextStep: `This is the number they wrote, and it is on the portal as "${String(exact.name || '').slice(0, 80)}". Call check_stock_and_price on it. If what they called it ("${String(description).slice(0, 60)}") does not fit that name, say so in one line and ask if it is their part.` });
    }
    // ONLY THE START OF A NUMBER: every number on the portal holding it, theirs to choose (Module 5, `parts`).
    if (written.length === 1 && words.length === 1 && require('../../core/convo/live').isLive('parts')) {
      const pieces = await require('../../core/convo/partSearch').piecesOf(written[0]).catch(() => null);
      if (pieces) {
        const list = pieces.options.map((p) => ({ partNo: p.partNo, name: p.name, how: 'a number on the portal holding what they wrote' }));
        require('../../core/partOptions').markChoice(ctx.chatId, description, list);
        if (list.length >= 2) require('../../core/partOptions').set(ctx.chatId, list.map((c) => c.partNo));
        return JSON.stringify({ result: 'options', parts: list.map((c, i) => ({ sno: i + 1, ...c })), searched: 'the portal', totalFound: pieces.matches + pieces.more, nextStep: list.length >= 2 ? OPTIONS_STEP : ONE_STEP });
      }
    }
    // THE ASK READ IN DETAIL FIRST (founder, 15 Dec: "normalize the part … search on dealer portal … match with that
    // normalize part … check product variant, brand, qty, mrp"). Gemini reads brand / grade / size / qty / MRP; the portal
    // is searched with it and only parts that match are kept. None match: the usual hunt, its answers held to the same
    // check — a part of another brand, grade, size or MRP is never offered as theirs.
    const partSpec = require('../../core/partSpec');
    const spec = await partSpec.read(description).catch(() => null);
    const specHeld = partSpec.checkable(spec);
    let res = null;
    let notMatching = [];
    if (specHeld) {
      const good = await partSpec.search(spec).catch(() => []);
      if (good.length) {
        res = { status: 'found', candidates: good.slice(0, 6).map((r) => ({ partNo: r.partNo, name: r.name, how: 'matches ' + partSpec.describe(spec) })), rounds: [{ round: 0, source: 'portal, read as ' + partSpec.describe(spec), confidence: 'high' }], webCandidates: [] };
        store.log('part-spec', `"${String(description).slice(0, 50)}": ${good.length} matching on the portal — ${good.slice(0, 3).map((r) => r.partNo).join(', ')}`);
      }
    }
    if (!res) {
      res = await hunt.hunt({ chatId: ctx.chatId, phrase: description, vehicle, customer: ctx.customer });
      if (specHeld && res.candidates.length) {
        const k = await partSpec.keepMatching(spec, res.candidates).catch(() => ({ kept: res.candidates, dropped: [] }));
        if (k.dropped.length) {
          notMatching = k.dropped.map((d) => ({ partNo: d.partNo, name: d.name, differs: partSpec.whyNot(d.wrong) }));
          store.log('part-spec', `"${String(description).slice(0, 50)}": dropped ${notMatching.map((d) => d.partNo + ' (' + d.differs + ')').join('; ').slice(0, 250)}`);
          res = { ...res, candidates: k.kept, status: k.kept.length ? res.status : 'nothing' };
        }
      }
    }
    if (written.length === 1 && res.candidates.length && !res.candidates.some((c) => sameNo(c.partNo, written[0]))) require('../../core/partOptions').noteInstead(ctx.chatId, res.candidates.map((c) => c.partNo), written[0]);
    const tried =res.rounds.map((r) => `round ${r.round}: ${r.source} — ${r.confidence}`).join('; ');
    const list = res.candidates.map((c) => ({ partNo: c.partNo, name: c.name, how: c.how }));
    // Several parts for one thing asked, or only a near one: theirs to choose (core/partOptions).
    if ((res.status === 'found' && list.length >= 2) || res.status === 'options') require('../../core/partOptions').markChoice(ctx.chatId, description, list);
    // SEVERAL PARTS: THE BOT SENDS THE LIST ITSELF, WITH STOCK AND MRP (core/optionCard, `optioncard`).
    // One close part (not the exact one) too: the same card, with stock and MRP (founder, 7 Nov).
    // A LIST's search sends no card of its own: the list's one question carries the options (core/listJob; founder,
    // 7 Nov: Ronak's list got a card, a confirm question and the list for the same three numbers).
    const noCards = Boolean(cfg && cfg.configurable && cfg.configurable.noCards);
    if (!noCards && (((res.status === 'found' || res.status === 'options') && list.length >= 2) || (res.status === 'options' && list.length === 1))) {
      const staffChat = require('../../core/groupCustomer').isStaffNumber(ctx.phone);
      const buyer = staffChat ? require('../../core/salesOrder').activeCustomer(ctx.chatId) : ctx.customer;
      const sent = await require('../../core/optionCard')
        .send({ bot: cfg && cfg.configurable && cfg.configurable.bot, chatId: ctx.chatId, parts: list, customer: buyer, staff: staffChat, asked: String(description || '').trim().slice(0, 60) })
        .catch((e) => {
          store.log('option-card', `${ctx.chatId}: not sent: ${String((e && e.message) || e).slice(0, 100)}`);
          return null;
        });
      // NONE FOR THE CAR THEY NAMED (live, 3 Dec, INDO AUTOMOBILE: a Ford ask got Chevrolet / Honda / Mahindra parts).
      if (sent && sent.none) {
        return JSON.stringify({ result: 'nothing', searched: tried, forCar: sent.maker, nextStep: `None of the parts found are for a ${sent.maker} car, and none was sent. Do not list any part and do not search again: ask_a_person now (what they asked, for a ${sent.maker} car), and tell them in one line that we are checking it for them.` });
      }
      if (sent && sent.parts.length === 1) {
        return JSON.stringify({ result: 'options', optionsAlreadySent: true, parts: sent.parts, searched: tried, nextStep: 'The closest part has ALREADY been sent to them by the bot, with its stock and MRP, asking if it is the one. Do not write it again: reply exactly (no reply). Do NOT search again and do NOT ask a person now. Their "haan" / "1" is that part: ask how many pieces. Only if they say it is not the part, ask_a_person.' });
      }
      if (sent) {
        return JSON.stringify({ result: 'options', optionsAlreadySent: true, parts: sent.parts, searched: tried, nextStep: 'The list has ALREADY been sent to them by the bot, numbered, with stock and MRP. Do not write it again and do not add to it: reply exactly (no reply). Their serial number ("2", "2 wala") is the part: say it back in one line and then ask how many pieces.' });
      }
    }
    if (res.status === 'found' && list.length >= 2) {
      require('../../core/partOptions').set(ctx.chatId, list.map((c) => c.partNo));
      return JSON.stringify({ result: 'options', parts: list.map((c, i) => ({ sno: i + 1, ...c })), searched: tried, nextStep: OPTIONS_STEP });
    }
    if (res.status === 'found') {
      return JSON.stringify({ result: 'found', parts: list, searched: tried, nextStep: 'Call check_stock_and_price on it and make sure it is the part they mean. If they say it is not, then ask_a_person.' });
    }
    if (res.status === 'options') {
      try {
        require('../../core/behavior').optionsOffered(ctx.chatId, ctx.phone, list.map((c) => c.partNo));
      } catch (_) {
        /* a record, never a gate */
      }
      // Kept, so their serial number is read as that part (core/partOptions).
      if (list.length >= 2) require('../../core/partOptions').set(ctx.chatId, list.map((c) => c.partNo));
      return JSON.stringify({ result: 'options', parts: list.map((c, i) => ({ sno: i + 1, ...c })), searched: tried, nextStep: list.length >= 2 ? OPTIONS_STEP : ONE_STEP });
    }
    if (res.status === 'unverified') {
      return JSON.stringify({
        result: 'unverified',
        searched: tried,
        webCandidates: res.webCandidates,
        nextStep: 'The dealer portal could not be reached while searching, so this is NOT a "we do not have it". Never say it is unavailable. Tell them in one line you are checking it and will confirm; ask_a_person with "searched" as whatYouTried.',
      });
    }
    if (res.status === 'not_carried') {
      return JSON.stringify({ result: 'not_carried', searched: tried, nextStep: 'We were told before that we do not carry this. Tell them so, politely; no person needs asking.' });
    }
    if (notMatching.length) {
      return JSON.stringify({
        result: 'nothing',
        askedFor: partSpec.describe(spec),
        searched: tried,
        closestButDifferent: notMatching,
        nextStep: 'Nothing on the portal matches what they asked (' + partSpec.describe(spec) + '). Do NOT add any part. Tell them in one line what we do have and how it differs (the brand, grade, size or MRP in closestButDifferent), and ask if they want that instead; if they do not, ask_a_person.',
      });
    }
    return JSON.stringify({
      result: 'nothing',
      searched: tried,
      webCandidates: res.webCandidates,
      nextStep: 'The bot has searched everywhere it can — the portal, the web and Boodmo — and nothing related is on the portal. NOW ask_a_person — pass "searched" as whatYouTried and webCandidates as they are. To the customer: "note kar liya hai ji — confirm karke batata hoon", naming the part. Never say it was not found, or where you looked.',
    });
  },
  {
    name: 'find_part',
    description:
      'Find a part the customer DESCRIBED or named, when you do not already have its exact part number. ONE PART PER CALL: a message asking for several parts ("alloys for Fronx, Baleno and Scorpio, steering and parcel tray") is several calls, one per part and car, made together in the same turn — never the whole list in one description. One call runs the whole search: what our team taught, the web (its part numbers checked on the portal, by number and by name), then our catalogue. ' +
      'Returns "need_vehicle" (ask which car first — registration number, else make, model, year), "found", "options" (several — they choose), "not_carried", "unverified" (the portal could not be checked — never say unavailable), or "nothing". ALWAYS call this before ask_a_person for any part question: the specialist is only reachable after it, and only when it found nothing or the customer has said what it found is not theirs.',
    schema: z.object({
      description: z.string().describe('what the customer is after, in their own words, e.g. "Brezza 2019 ka cabin filter". Never a name they did not write: "8000 perfomax 5w40" stays "8000 perfomax 5w40", never "8000 X-cess"'),
      vehicle: z.string().optional().describe('the car and year if they said, e.g. "Swift 2018 petrol"'),
      carUnknown: z.boolean().optional().describe('true only when they have said they do not know the car / cannot tell'),
    }),
  },
);

// A WHOLE LIST OF DESCRIBED ITEMS IN ONE CALL (founder, 13 Oct: "check
// shubham maurya msg log why bot not able to search part where it has many
// part" — a 56-line list: the agent spent its tool calls on one find_part per
// wiper size and never reached the 42 part numbers). Each item runs the same
// search find_part does, four at a time; one answer per item comes back.
const findParts = tool(
  async ({ items, vehicle }, cfg) => {
    const held = require('./staffOrders').customerFirst(cfg);
    if (held) return held;
    const list = (items || []).map((i) => ({ description: String((i && i.description) || '').trim(), qty: Number(i && i.qty) || null, anyCar: Boolean(i && i.anyCar) })).filter((i) => i.description);
    if (!list.length) return JSON.stringify({ error: 'no items given' });
    const out = new Array(list.length);
    let next = 0;
    const worker = async () => {
      while (next < list.length) {
        const k = next++;
        const it = list[k];
        try {
          // An item that fits any car (car care, an additive, a wiper by size) is searched without asking the car.
          const r = JSON.parse(await findPart.invoke({ description: it.description, ...(vehicle ? { vehicle } : {}), ...(it.anyCar && !vehicle ? { carUnknown: true } : {}) }, cfg));
          out[k] = { asked: it.description, qty: it.qty, result: r.result, parts: r.parts || (r.partNo ? [{ partNo: r.partNo, name: r.name }] : []), ...(r.nextStep ? { nextStep: r.nextStep } : {}), ...(r.why ? { why: r.why } : {}) };
        } catch (e) {
          out[k] = { asked: it.description, qty: it.qty, result: 'error', why: String((e && e.message) || e).slice(0, 80) };
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(6, list.length) }, worker));
    return JSON.stringify({
      items: out,
      note: 'One line per item. "found": put it in the cart with its qty (add_to_order, together with the list\'s part numbers, in ONE call). "options": two or more fit — follow its nextStep (Prateek Sir picks). "need_vehicle": ask the car once for all of them. "nothing": that item is noted — "note kar liya hai ji, confirm karke batata hoon" (never "not found", never where you looked) — and EVERY "nothing" item goes into ONE ask_a_person (item lists them all). Every item gets its line in your answer; none is left out. Never search these items again one by one.',
    });
  },
  {
    name: 'find_parts',
    description:
      'Search SEVERAL described items at once — every line of a list that names a part in words instead of a part number ("ABRO oil treatment", "Cartrend wiper blade 14 number", "16 number", …). One call for all of them; never one find_part per line. A list\'s part numbers do not go here: they go straight into add_to_order (staff) or resolve_order_list (customers), all in one call.',
    schema: z.object({
      items: z.array(z.object({ description: z.string().describe('the item in their words, with its brand and size, e.g. "Cartrend wiper blade 14 inch" — never a name they did not write ("perfomax" never becomes "X-cess")'), qty: z.number().optional(), anyCar: z.boolean().optional().describe('true when it fits any car — car care, additives, oils, cleaners, a wiper or bulb by size, a horn') })).describe('every described item of the list'),
      vehicle: z.string().optional().describe('the car, if the whole list is for one car'),
    }),
  },
);

module.exports = { lookupKnownPart, searchCatalogueIndex, searchPortalCatalogue, findPart, findParts, _partsInList: partsInList };
