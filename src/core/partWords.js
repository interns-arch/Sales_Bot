'use strict';
// THE WORDS PEOPLE USE FOR PARTS (QA review Phase 2, 7 Oct) — one place for
// what a dealer types that the catalogue writes differently.
//
//   * MAKER MODEL CODES. "68p ka radiator", "M68P air filter", "79g shocker":
//     the code in the middle of a Maruti number (17700 M68P 00) is how the
//     trade names a car — M68P = K12 Swift / Baleno / Dzire / Ignis. It names
//     the car, so it is never met with "which car?", and with a part word it
//     is one query on the catalogue index (core/parts byModelCode).
//   * SPEC WORDS. "20w40", "900ml", "12v", "60/55w" carry a letter and a digit
//     and were taken for part numbers; they are sizes and grades.
//   * HINGLISH / TRADE NAMES. "dikki", "shocker", "silencer", "sheesha"… — the
//     same thing the catalogue calls "back door", "absorber", "muffler",
//     "glass".

// "68p", "68P", "m68p", "M68P", "m824" — a Maruti model code. Two digits and a
// letter, or three digits, with or without its leading M. Not a size ("12v",
// "55w") and not a quantity on its own ("10pc"); a real code is confirmed on
// the catalogue before it is used.
const CODE_RE = /^m?(\d{2}[a-z]|\d{3})$/i;
const NOT_CODE = /^\d{2}[vw]$/i; // volts, watts
function modelCodeIn(text) {
  for (const w of String(text || '').split(/[^A-Za-z0-9]+/)) {
    if (!w || !CODE_RE.test(w) || NOT_CODE.test(w)) continue;
    // Three bare digits are a quantity or a size ("100", "900") — only with
    // the M in front are they a code (M824).
    if (/^\d{3}$/.test(w)) continue;
    const core = w.replace(/^m/i, '').toUpperCase();
    return 'M' + core;
  }
  return null;
}

// "20w40", "900ml", "1.5l", "12v", "55w", "60/55w", "12v55w", "40ah": a size
// or a grade, never a part number.
const SPEC_TOKEN = /^(\d+w-?\d+|\d+(?:\.\d+)?(?:ml|l|lt|ltr|ltrs|litre|litres|liter|liters|kg|g|gm|gms|mm|cm|inch|inches|in|v|w|watt|watts|volt|volts|a|amp|amps|ah|cc|hp)|\d+v\d+w?|\d+\/\d+w?)$/i;
function isSpecToken(tok) {
  return SPEC_TOKEN.test(String(tok || '').trim());
}

// Words that name the SAME thing. The first word of a group is how the
// catalogue usually writes it; a search in their words that finds nothing is
// tried again in the catalogue's.
const GROUPS = [
  ['maruti', 'suzuki', 'msil'],
  ['absorber', 'shocker', 'shockers', 'shock', 'strut'],
  ['back door', 'dikki', 'diggi', 'dicky', 'dickey', 'diki', 'boot', 'trunk', 'tailgate'],
  ['muffler', 'silencer', 'saylencer'],
  ['hood', 'bonnet', 'bonut', 'bonat'],
  ['fender', 'mudguard', 'mud guard', 'fendar'],
  ['glass', 'sheesha', 'shisha', 'sheesa', 'sheesh'],
  ['mirror', 'orvm', 'side mirror', 'shisha mirror'],
  ['lamp', 'light', 'batti', 'lite'],
  ['head lamp', 'headlight', 'headlamp', 'head light'],
  ['tail lamp', 'taillight', 'taillamp', 'tail light', 'back light'],
  ['fog lamp', 'foglight', 'foglamp', 'fog light'],
  ['bush', 'bushing', 'bushh'],
  ['shoe', 'liner', 'brake liner', 'brake shoe'],
  ['spring', 'kamani'],
  ['horn', 'horan', 'haran', 'horen'],
  ['radiator', 'redieter', 'radietor', 'radiater'],
  ['bumper', 'bumpar', 'bampar'],
  ['bulb', 'globe'],
  ['wagon r', 'wagonr', 'wagnor', 'wagnar', 'wagnore'],
  ['dzire', 'desire', 'dezire', 'dzeir'],
  // The first name is the catalogue's (8 Oct, live: "Disc plate 66r" —
  // 22400M66R00 is "Clutch Plate", and "disc" + "plate" matched nothing).
  ['clutch plate', 'disc plate', 'disk plate', 'clutch disc', 'clutch disk', 'disc clutch', 'clutch plat'],
  ['pressure plate', 'clutch cover', 'pressure plat', 'cover assy'],
  ['pad', 'pads', 'brake pad', 'disc pad', 'dispad', 'disped', 'dis pad', 'disk pad', 'dispaid'],
  // From the team's Order Reading Rules (founder, 5 Dec; live: Ronak's Gautam Moters photo, 8 lines not found).
  ['suspension arm', 'chimta', 'chimte', 'lower arm', 'control arm'],
  ['mounting', 'monting', 'mountings', 'mouting'],
  ['steering', 'staring', 'stering'],
  ['assembly', 'assy', 'asb', 'assbly', 'asembly'],
  ['clutch', 'cluch', 'klutch'],
  ['series', 'siriz', 'siries', 'sirij'],
  ['brezza', 'brizza', 'breza', 'brezaa'],
  ['ertiga', 'eritga', 'eritqa', 'artiga', 'ertica'],
  // From the team's "Order Reading Guide — Parts & Lubricants" (founder, 5 Dec).
  ['heater hose', 'heater pipe', 'heater pip'],
  ['stabilizer bush', 'jumping rod bush', 'jumping rod bushing', 'stabiliser bush'],
  ['fire stopper', 'fire cylinder'],
  ['ecstar', 'ec star', 'eco star'],
  ['belt', 'patta', 'patti'],
  ['seal', 'oil seal'],
  ['coolant', 'radiator water', 'antifreeze'],
  ['parcel shelf', 'parcel tray', 'parcel tre', 'parcel trey', 'dicky board', 'dikki board'],
  ['alloy wheel', 'alloy', 'alloys', 'alloy wheels', 'alloy rim', 'mag wheel'],
  ['cabin filter', 'ac jaali', 'ac jali', 'ac filter', 'ac ki jaali', 'pollen filter'],
  // Where on the car.
  ['left', 'lh', 'lhs'],
  ['right', 'rh', 'rhs'],
  ['front', 'fr', 'frt', 'agla', 'aage'],
  ['rear', 'rr', 'back', 'peeche', 'pichla', 'piche'],
];
const OF = new Map();
for (const g of GROUPS) for (const w of g) OF.set(w, g);

// Every word that names the same thing as `word` (itself first).
function synonymsOf(word) {
  const w = String(word || '').toLowerCase().trim();
  const g = OF.get(w);
  return g ? [w, ...g.filter((x) => x !== w)] : [w];
}

// The phrase in the catalogue's words: "dikki ka shocker" -> "back door ka
// absorber". Multi-word names first, so "brake liner" becomes "shoe" whole.
// One pass, longest names first, so a replaced word is never replaced again
// ("dikki" -> "back door" must not then become "rear door").
let CATALOGUE_RE = null;
const CANON = new Map();
function inCatalogueWords(phrase) {
  if (!CATALOGUE_RE) {
    for (const g of GROUPS) for (const w of g.slice(1)) if (!CANON.has(w)) CANON.set(w, g[0]);
    const alts = [...CANON.keys()].sort((a, b) => b.length - a.length).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '\\s+'));
    CATALOGUE_RE = new RegExp('(?<=^|\\s)(' + alts.join('|') + ')(?=\\s|$)', 'g');
  }
  return String(phrase || '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
    .replace(CATALOGUE_RE, (m) => CANON.get(m.replace(/\s+/g, ' ')) || m);
}

module.exports = { modelCodeIn, isSpecToken, synonymsOf, inCatalogueWords, GROUPS };
