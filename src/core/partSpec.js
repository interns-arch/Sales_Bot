'use strict';
// WHAT THEY ASKED FOR, IN DETAIL, BEFORE ANY PART IS NAMED (founder, 15 Dec: "bot should first normalize all part in
// detail, can use gemini to normalize the part and then search on dealer portal and after that result match with that
// normalize part … bot must check product variant, brand, qty, mrp (if they mention)"; live 15 Dec, Ronak: "Cartrend
// engine oil 5w30. 3.5 ltr. 1 Cs" was put in the cart as an IDEMITSU oil — a lesson taught the day before).
//
//   read(text)          -> the ask as fields, by Gemini: item, brand, grade ("5w30"), variant, size, qty, unit, mrp,
//                          and the words to search the portal with. Cached per text. null when it cannot be read.
//   check(spec, part)   -> { ok, wrong: [{ what, asked, found }] } — the part's brand, grade, size and MRP against the
//                          ask. Plain comparison, no model: what is not known on either side decides nothing.
//   search(spec)        -> the portal's rows for the ask that pass check, best first.
//   keepMatching(spec, candidates) -> { kept, dropped } — another search's answers, held to the same check.
//
//   PART_SPEC=off        none of this; the search is as it was.
const config = require('../config');
const store = require('../store');

const cache = new Map(); // normalised text -> { at, spec }
const CACHE_MS = 24 * 60 * 60 * 1000;
const on = () => !/^(off|false|0|no)$/i.test(String(process.env.PART_SPEC || '').trim());

let model = null; // tests swap in a stand-in: async (system, user) -> text
async function defaultModel(system, user) {
  const { ChatGoogleGenerativeAI } = require('@langchain/google-genai');
  const name = config.agent.summaryModel;
  const llm = new ChatGoogleGenerativeAI({ model: name, apiKey: config.gemini.apiKey, temperature: 0, callbacks: [require('./llmUsage').langchainCallback('part spec', name)] });
  let timer = null;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('part spec timed out')), 8000);
  });
  try {
    const out = await Promise.race([llm.invoke([{ role: 'system', content: system }, { role: 'user', content: user }]), timeout]);
    const c = out && out.content;
    return typeof c === 'string' ? c : Array.isArray(c) ? c.map((p) => (typeof p === 'string' ? p : (p && p.text) || '')).join('') : '';
  } finally {
    clearTimeout(timer);
  }
}

const SYSTEM = [
  'You read ONE auto-parts item a dealer or our sales agent wrote (Hinglish, shorthand, typos) and return it as JSON fields.',
  'Return ONLY JSON: {"item": string, "brand": string|null, "grade": string[], "variant": string[], "size": string|null, "qty": number|null, "unit": string|null, "mrp": number|null, "car": string|null, "model": string|null, "query": string}.',
  '- item: the product in plain English ("engine oil", "wiper blade", "horn", "brake pad").',
  '- brand: only a brand they WROTE ("Cartrend" / "CT" -> "Cartrends", "Castrol", "Motul", "Idemitsu", "Bosch"). A car maker is NOT a brand of the part unless they say genuine/OEM. A product line names its maker: Perfomax / Ecomile -> Motul, Magnatec / GTX / Edge -> Castrol, Ecstar -> Servo, Synthglide -> Veedol, Helix -> Shell. Never guess one otherwise.',
  '- grade: codes that pick one product of the item: viscosity ("5w30", "10w40", "0w20"), bulb codes ("H4", "H7"), battery size ("DIN74"). Lowercase, no spaces.',
  '- variant: other words they wrote that pick the product: a product line ("perfomax", "ecomile", "magnatec", "ecstar", "gtx", "suv") or a kind ("semi synthetic", "fully synthetic", "diesel", "front", "rear", "LH", "RH"). Their spelling, lowercase. Only ones they wrote.',
  '- size: the pack or physical size they wrote, normalised: "3.5 ltr" -> "3500 ml", "1 L" -> "1000 ml", "50 ltr drum" -> "50000 ml", "16 number" / "16 inch" (wipers) -> "16 inch". null if none.',
  '- qty and unit: how many and of what ("1 Cs" -> 1, "case"; "2 drum" -> 2, "drum"; "5 pcs" -> 5, "pc"; "1 box" / "1 peti" -> 1, "box"). A size is not a quantity.',
  '- mrp: only a figure they call MRP ("mrp 2810 wala" -> 2810, "2810 MRP" -> 2810). A rate they want ("@13000", "rate 900") is NOT an MRP: null.',
  '- car: the car model if they named one, else null.',
  // MODEL CODES ARE CARS, NOT SIZES (live 16 Dec, Bohara Motors: "74L BONAT AVAILABLE HAI KYA" was read as a 74-litre
  // pack and WagonR (67L) hinges were offered; 74L is the Swift 2nd Gen code, the bonnet 57300M74L00).
  '- model: a Maruti model code they wrote, as "M" + the code: "74L" -> "M74L", "67L" -> "M67L", "72R" -> "M72R", "M68K" -> "M68K" (digits then a letter, or M + that). It is the CAR, never a size or a quantity; also name the car in car (74L = Swift 2nd Gen / Dzire 2nd Gen / Ertiga 1st Gen; 67L = WagonR 2nd Gen / A-Star / Zen Estilo; 69R = WagonR 3rd Gen / Celerio 2nd Gen; 72R = Ciaz / Ertiga 2nd Gen / XL6; 68K = A-Star / Celerio / Ritz / WagonR K-series). null if none.',
  '- size is for packs and liquids (oil, coolant, grease, spray, paint) and wipers only: a body or mechanical part (bonnet, hinge, bumper, door, pad, arm, mounting) has no size.',
  '- query: 2-5 words to search a parts catalogue whose names read like "Car Engine Oil | Cartrends | 5w30 Semi Synthetic | 3500ml" or "Bonnet | Swift / Dzire": the item and the grade, plus the brand ("engine oil 5w30 cartrends"), plus the first car name for a model code ("bonnet swift"). No quantity, no price, no model code.',
  'Never invent anything they did not write. Words you do not understand stay out.',
].join('\n');

const norm = (s) => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim();
const compact = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

function parseJson(raw) {
  const s = String(raw || '').replace(/`{3}(?:json)?/gi, '').trim();
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try {
    return JSON.parse(s.slice(a, b + 1));
  } catch (_) {
    return null;
  }
}

function clean(j) {
  if (!j || typeof j !== 'object') return null;
  const str = (v, n = 60) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : null);
  const list = (v) => (Array.isArray(v) ? v : []).map((x) => str(x, 30)).filter(Boolean).slice(0, 6);
  const num = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : null);
  const spec = {
    item: str(j.item),
    brand: str(j.brand, 40),
    grade: list(j.grade).map(compact).filter(Boolean),
    variant: list(j.variant).map(norm),
    size: str(j.size, 30),
    qty: num(j.qty),
    unit: str(j.unit, 20),
    mrp: num(j.mrp),
    car: str(j.car, 80),
    model: (() => { const m = compact(j.model).toUpperCase().match(/^M?(\d{2,3}[A-Z])$/); return m ? 'M' + m[1] : null; })(),
    query: str(j.query, 80),
  };
  // A size that is only the model code over again ("74L" -> "74000 ml" beside model M74L) is dropped.
  if (spec.model && spec.size) {
    const v = sizeOf(spec.size);
    const code = spec.model.slice(1).match(/^(\d+)L$/);
    if (v && v.kind === 'ml' && code && v.value === Number(code[1]) * 1000) spec.size = null;
  }
  return spec.item || spec.query ? spec : null;
}

async function read(text) {
  const t = norm(text);
  if (!on() || t.length < 3) return null;
  const hit = cache.get(t);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.spec;
  let spec = null;
  try {
    spec = clean(parseJson(await (model || defaultModel)(SYSTEM, String(text).slice(0, 300))));
  } catch (e) {
    store.log('part-spec', `"${t.slice(0, 50)}": not read — ${String((e && e.message) || e).slice(0, 80)}`);
    return null;
  }
  cache.set(t, { at: Date.now(), spec });
  if (cache.size > 2000) cache.delete(cache.keys().next().value);
  if (spec) store.log('part-spec', `"${t.slice(0, 50)}" -> ${describe(spec)}`);
  return spec;
}

// A short line of what was read: "Cartrends engine oil 5w30, 3500 ml, 1 case".
function describe(spec) {
  if (!spec) return '';
  return [[spec.brand, spec.item, ...(spec.grade || []), ...(spec.variant || [])].filter(Boolean).join(' '), spec.size, spec.qty ? `${spec.qty} ${spec.unit || 'pc'}` : null, spec.mrp ? `MRP ₹${spec.mrp}` : null].filter(Boolean).join(', ');
}

// Anything to hold a part to?
const checkable = (spec) => Boolean(spec && (spec.brand || (spec.grade || []).length || sizeOf(spec.size || '') || spec.mrp || spec.model));

// A size in a text, as { kind, value }: volume in ml, or inches. null when none.
function sizeOf(text) {
  const s = String(text || '').toLowerCase();
  const vol = s.match(/(?<![a-z0-9.,])(\d+(?:[.,]\d+)?)\s*(ml|l|lt|ltr|ltrs|litre|litres|liter|liters)\b/);
  if (vol) {
    const n = Number(vol[1].replace(',', '.'));
    return { kind: 'ml', value: Math.round(vol[2] === 'ml' ? n : n * 1000) };
  }
  const inch = s.match(/(?<![a-z0-9.,])(\d+(?:\.\d+)?)\s*(?:inch|inches|in\b|"|number|no\b)/);
  if (inch) return { kind: 'inch', value: Number(inch[1]) };
  return null;
}

function ours(w) {
  const c = compact(w);
  return c === 'ct' || c.startsWith('cartren') || c.startsWith('cartend');
}
// The same brand, written as dealers write it: "Cartrend" / "Cartrends" / "CT", "Idemitsu" / "IDEMITSU".
function sameBrand(asked, text) {
  const a = compact(asked);
  if (!a) return true;
  const words = String(text || '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  if (ours(a)) return words.some(ours);
  return words.some((w) => w === a || (w.length >= 4 && a.length >= 4 && w.slice(0, 4) === a.slice(0, 4) && Math.abs(w.length - a.length) <= 2));
}

// part: { partNo, name, brand?, mrp? } -> { ok, wrong }
function check(spec, part) {
  const wrong = [];
  if (!spec || !part) return { ok: true, wrong };
  const name = String(part.name || '');
  const all = [part.brand, name, part.partNo].filter(Boolean).join(' ');
  if (spec.brand) {
    // Its brand known (catalogue, withBrands): that decides. Not known: the brand in its name, else nothing is decided.
    // Brand not known: the name or part number has to show the brand asked (live dry run, 15 Dec: a Motul 50 L drum
    // with no catalogue brand passed for a Cartrends ask).
    const fits = part.brand ? sameBrand(spec.brand, part.brand) || sameBrand(spec.brand, name) : sameBrand(spec.brand, all) || (ours(spec.brand) && /^CT/i.test(String(part.partNo || '')));
    if (!fits) wrong.push({ what: 'brand', asked: spec.brand, found: part.brand || 'not shown' });
  }
  for (const g of spec.grade || []) if (!compact(all).includes(g)) wrong.push({ what: 'grade', asked: g, found: name.slice(0, 60) });
  // Product line / kind: every word of it in the name, as dealers spell ("perfomax" / "performax", "ecstar" / "ec star").
  const nameWords = String(all).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const near = (n, w) => n === w || (n.length >= 4 && w.length >= 4 && n.slice(0, 4) === w.slice(0, 4) && Math.abs(n.length - w.length) <= 2);
  for (const v of spec.variant || []) {
    const vw = String(v).toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
    if (!(compact(all).includes(compact(v)) || vw.every((w) => nameWords.some((n) => near(n, w))))) wrong.push({ what: 'variant', asked: v, found: name.slice(0, 60) });
  }
  // The Maruti model code: a Maruti-style part number (5 digits + M + code) must carry it (M74L asked, M67L found = wrong car).
  if (spec.model) {
    const pn = compact(part.partNo).toUpperCase().match(/^\d{5}(M\d{2,3}[A-Z])/);
    if (pn && pn[1] !== spec.model) wrong.push({ what: 'car', asked: spec.model, found: pn[1] });
  }
  const a = sizeOf(spec.size);
  const b = sizeOf(name) || sizeOf(part.partNo);
  if (a && b && a.kind === b.kind && a.value !== b.value) wrong.push({ what: 'size', asked: spec.size, found: `${b.value} ${b.kind}` });
  // The real MRP only (the search's price is the dealer price before tax — ₹1,525 for an MRP ₹2,720 oil).
  const mrp = Number(part.mrp || 0);
  if (spec.mrp && mrp && Math.abs(mrp - spec.mrp) / spec.mrp > 0.02) wrong.push({ what: 'mrp', asked: spec.mrp, found: mrp });
  return { ok: !wrong.length, wrong };
}
// The brand of each part from the catalogue, where its name does not say it.
async function withBrands(rows) {
  const need = rows.filter((r) => r && r.partNo && !r.brand).map((r) => r.partNo);
  if (!need.length) return rows;
  const brands = await require('./parts').brandsOf(need).catch(() => new Map());
  const key = (p) => require('./parts/parse').normPartNo(p);
  const get = (p) => (brands && brands.get(key(p))) || null;
  return rows.map((r) => (r.brand ? r : { ...r, brand: get(r.partNo) }));
}

// Their MRP from the portal (core/rates), only when the ask names an MRP.
async function withMrp(spec, rows) {
  if (!spec || !spec.mrp || !rows.length) return rows;
  const rates = require('./rates');
  const got = await rates.prices(rows.map((r) => r.partNo).slice(0, 30)).catch(() => new Map());
  return rows.map((r) => {
    const p = got && got.get(rates.norm(r.partNo));
    return p && p.mrp ? { ...r, mrp: Number(p.mrp) } : r;
  });
}

// The portal searched with the ask's own words, then held to it.
async function search(spec, limit = 15) {
  if (!spec) return [];
  const portal = require('../integrations/dealerPortal');
  const tries = [...new Set([spec.query, [spec.item, ...(spec.grade || [])].filter(Boolean).join(' '), (spec.grade || [])[0]].filter((q) => q && q.trim().length >= 3))];
  const seen = new Map();
  for (const q of tries) {
    const rows = ((await portal.searchByName(q, limit).catch(() => null)) || {}).top || [];
    for (const r of rows) if (r && r.partNo && !seen.has(r.partNo)) seen.set(r.partNo, r);
    if (seen.size >= limit) break;
  }
  const rows = await withMrp(spec, await withBrands([...seen.values()]));
  const good = rows.filter((r) => check(spec, r).ok);
  // In stock first.
  return good.sort((x, y) => (Number(y.available) > 0) - (Number(x.available) > 0));
}

// Answers another search found, held to the ask. Each candidate: { partNo, name, ... }.
async function keepMatching(spec, candidates) {
  if (!spec || !checkable(spec) || !(candidates || []).length) return { kept: candidates || [], dropped: [] };
  const rows = await withMrp(spec, await withBrands(candidates));
  const kept = [];
  const dropped = [];
  for (const r of rows) {
    const c = check(spec, r);
    (c.ok ? kept : dropped).push(c.ok ? r : { ...r, wrong: c.wrong });
  }
  return { kept, dropped };
}

// ONE PART ALREADY NAMED (a learned answer, a recalled phrase) held to what this text asks. -> null when it fits or
// nothing can be told; else { spec, wrong }. The part's name and brand are read from the portal / catalogue when not given.
async function verifyPart(text, partNo, name = null) {
  const spec = await read(text).catch(() => null);
  if (!checkable(spec) || !partNo) return null;
  let row = { partNo, name };
  if (!name) {
    const k = (p) => String(p || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const rows = ((await require('../integrations/dealerPortal').searchByName(partNo, 5).catch(() => null)) || {}).top || [];
    row = rows.find((r) => k(r.partNo) === k(partNo)) || row;
  }
  const [withB] = await withMrp(spec, await withBrands([row]));
  const c = check(spec, withB);
  return c.ok ? null : { spec, wrong: c.wrong, part: withB };
}

// "brand Cartrends asked, IDEMITSU found" — said to the agent, never to a customer as data.
const whyNot = (wrong) => (wrong || []).map((w) => `${w.what}: asked ${w.asked}, this is ${w.found}`).join('; ');

module.exports = { verifyPart, read, describe, checkable, check, search, keepMatching, sizeOf, sameBrand, whyNot, on, _setModel: (fn) => (model = fn), _cache: cache };
