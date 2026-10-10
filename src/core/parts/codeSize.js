'use strict';
// A TRADE CODE AND A SIZE: "CTWB 18", "CTWB-18", "CTWB18", "CTWBI8" — the
// Cartrends wiper blade, 18 inch, which the catalogue holds as
// "CTWBSI26P-18INCH" (search repair, 9 Oct). Nothing expanded these: the
// literal portal search finds no row containing "CTWB18", the near-number
// search is ~9 edits away, the web does not know an in-house code, and the
// order parser read "CTWB 18" as CTWB x18.
//
// Every way the text can split into LETTERS + SIZE is kept ("CTWBI8" is
// CTWB 18, or CTWBI 8), each one is looked for in the catalogue, and only a
// row whose number starts with the letters AND carries the size answers it.
const lookalike = require('./lookalike');

const UNIT = String.raw`(?:\s*(?:inch|inches|in|"|''|mm|cm))?`;

// -> [{ code, size }] every plausible split, the most literal first; [] when
// the text is not a code and a size.
function parse(text) {
  const raw = String(text || '').trim();
  const m = raw.match(new RegExp(String.raw`^([A-Za-z][A-Za-z0-9]{1,7}?)\s*[-\s]?\s*([0-9A-Za-z]{1,3})` + UNIT + String.raw`\s*$`, 'i'));
  if (!m) return [];
  const s = lookalike.norm(raw.replace(new RegExp(UNIT + String.raw`\s*$`, 'i'), ''));
  if (s.length < 4 || s.length > 10) return [];
  const out = [];
  for (let k = 3; k <= Math.min(7, s.length - 1); k++) {
    const code = s.slice(0, k);
    const tail = s.slice(k);
    // The size has a real digit in it: "CTWB" alone is not CTW + 8.
    if (!/^[A-Z]+$/.test(code) || tail.length > 3 || !/\d/.test(tail)) continue;
    const size = /^\d+$/.test(tail) ? tail : lookalike.fold(tail);
    if (!/^\d{1,3}$/.test(size) || Number(size) === 0 || (size !== tail && size.length > 2)) continue;
    if (!out.some((o) => o.code === code && o.size === size)) out.push({ code, size, literal: size === tail });
  }
  // The literal reading first, then the one with the longest code.
  return out.sort((a, b) => Number(b.literal) - Number(a.literal) || b.code.length - a.code.length).map(({ code, size }) => ({ code, size }));
}

// Does this catalogue row carry that size? Strong: the size where a size is
// written ("-18INCH", "18 Inch", "18MM", or at the end of the number); weak:
// the size anywhere as a whole number. "26" in "SI26P" is weak, not a size.
function sizeHit(row, size) {
  const no = lookalike.norm(row.partNo || row.part_no);
  const text = `${row.partNo || row.part_no || ''} ${row.name || ''}`.toUpperCase();
  const strong =
    new RegExp(String.raw`(^|[^0-9])${size}\s*(INCH|INCHES|IN\b|"|MM|CM)`).test(text) ||
    new RegExp(String.raw`[^0-9]${size}$`).test(no);
  if (strong) return 2;
  return new RegExp(String.raw`(^|[^0-9])${size}([^0-9]|$)`).test(text) ? 1 : 0;
}

// -> { status: 'found'|'options'|'nothing', candidates: [{ partNo, name, how }], reading }
// rowsFor(code) -> catalogue rows whose number contains the code (the index's
// containing(), or the portal's literal search).
async function resolve(text, rowsFor) {
  const readings = parse(text);
  if (!readings.length) return { status: 'nothing', candidates: [] };
  for (const r of readings) {
    let rows = [];
    try {
      rows = (await rowsFor(r.code)) || [];
    } catch (_) {
      rows = [];
    }
    const mine = rows.filter((x) => lookalike.norm(x.partNo || x.part_no).startsWith(r.code));
    const scored = mine.map((x) => ({ x, s: sizeHit(x, r.size) })).filter((y) => y.s > 0);
    if (!scored.length) continue;
    const best = Math.max(...scored.map((y) => y.s));
    const keep = scored.filter((y) => y.s === best).map((y) => y.x);
    const seen = new Set();
    const candidates = [];
    for (const x of keep) {
      const no = x.partNo || x.part_no;
      if (seen.has(lookalike.norm(no))) continue;
      seen.add(lookalike.norm(no));
      candidates.push({ partNo: no, name: x.name || null, how: `code ${r.code} and size ${r.size}` });
    }
    return { status: candidates.length === 1 && best === 2 ? 'found' : 'options', candidates: candidates.slice(0, 6), reading: r };
  }
  return { status: 'nothing', candidates: [] };
}

module.exports = { parse, resolve, sizeHit };
