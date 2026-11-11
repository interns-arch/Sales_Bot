'use strict';
// A LONG LIST, READ BY CODE (founder, 13 Oct: "make a plan how agent handle
// part search efficiently even if he get list of 100+ part list" — phase 1).
//
// The agent no longer copies the list into a tool call line by line — at 100+
// lines a model drops, merges or garbles some. The list is read here from the
// message itself, with the parser the order desk already uses
// (ai.parseLinesBlock), plus what a long list needs on top:
//   * a HEADING with sizes under it — "Cartend ka Wiper blade" then "14 number
//     2 pcs", "16 number 2 pcs" — becomes one item per size;
//   * the same part twice is one line, its quantities added;
//   * EVERY LINE IS ACCOUNTED FOR: what could not be read is returned as
//     unreadable, by its own words, never silently dropped.
const ai = require('./ai');

// "14 number 2 pcs", "16 no 2", "18 inch - 2", "20\" 2 pcs" — a size under a heading.
const SIZE_LINE = /^(\d{1,3})\s*(?:number|num|no\.?|inch(?:es)?|"|”|in)\b\s*[-:x×]?\s*(\d{1,5})?\s*(?:pcs?|pc|pieces?|nos?|sets?|sit)?\.?\s*$/i;
const hasQty = (l) => /\b\d{1,5}\s*(?:pcs?|pc|pieces?|nos?|sets?|sit|box|pkt|qty)\b\.?\s*$|[x×]\s*\d{1,5}\s*$/i.test(l);

const keyOf = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

// A line that is only a car maker, with lines under it, names the group and is no part (founder, 5 Nov; live,
// Roshan's Himalaya list: "Maruti -" over 30 part numbers was searched, asked about, and held the list open).
const makerHeading = (l) => {
  const words = String(l).replace(/[:\-–—.,]+\s*$/, '').trim().split(' ').filter(Boolean);
  return words.length >= 1 && words.length <= 2 && words.every((w) => require('./partish').isMaker(w));
};

// -> { items: [{ text, qty, qtyMissing }], received, unreadable: [line] }
function parseList(raw) {
  const text = ai.normalizeOrderText(String(raw || ''));
  const lines = text.split(/\r?\n/).map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
  // Headings: a line that is neither a quantity nor a size line, with size
  // lines right under it. Each size line is rewritten as "<heading> <n> inch <qty> pcs".
  const expanded = [];
  let heading = null;
  let makerHeadings = 0;
  for (const [i, l] of lines.entries()) {
    const size = l.match(SIZE_LINE);
    if (size && heading) {
      expanded.push({ line: `${heading} ${size[1]} inch ${size[2] || 1} pcs`, from: l });
      continue;
    }
    if (size && !heading) {
      expanded.push({ line: l, from: l });
      continue;
    }
    // A heading has no quantity and no part number, and its next line is a size.
    heading = null;
    if (!hasQty(l) && !ai.partNumberIn(l) && l.split(' ').length <= 8) {
      const idx = lines.indexOf(l);
      if (idx >= 0 && SIZE_LINE.test(lines[idx + 1] || '')) {
        heading = l.replace(/[:\-–]+$/, '').trim();
        continue;
      }
    }
    if (i < lines.length - 1 && makerHeading(l)) {
      makerHeadings++;
      continue;
    }
    expanded.push({ line: l, from: l });
  }
  // Read line by line, so each one is accounted for.
  const items = [];
  const unreadable = [];
  // A FIRST OR LAST LINE WITH NO LATIN LETTER AND NO DIGIT is a greeting or sign-off around the list, not a line of it
  // (founder, 11 Nov; live, Car Shoppe: "ॐ साईं राम जी 🌹" came back as "Could not read these lines — please send them again").
  let around = 0;
  const edge = (e) => (e.from === lines[0] || e.from === lines[lines.length - 1]) && !/[A-Za-z0-9]/.test(e.line);
  for (const e of expanded) {
    if (edge(e)) {
      around++;
      continue;
    }
    // A line that is only a quantity ("2pc") belongs to the part above it.
    const only = ai.bareQty(e.line);
    if (only !== null && only !== undefined) {
      const prev = items[items.length - 1];
      if (prev && prev.qtyMissing) {
        prev.qty = Math.max(1, Number(only) || 1);
        prev.qtyMissing = false;
      } else unreadable.push(e.from);
      continue;
    }
    const got = ai.parseLinesBlock(e.line) || [];
    const ok = got.filter((g) => g && g.item && String(g.item).trim().length >= 2);
    if (!ok.length) {
      // Not in the order desk's formats ("Cartend ka Horan 2 sit"): kept as a
      // named item, a number at its end read as the quantity — the search
      // decides what it is. Only a line with no words at all is unreadable.
      const m = e.line.match(/^(.*?[A-Za-z].*?)\s+(\d{1,5})\s*[A-Za-z]{0,6}\.?$/);
      if (m) items.push({ text: m[1].trim(), qty: Math.max(1, Number(m[2])), qtyMissing: false });
      else if (/[A-Za-z]{2,}/.test(e.line)) items.push({ text: e.line, qty: 1, qtyMissing: true });
      else unreadable.push(e.from);
      continue;
    }
    for (const g of ok) items.push({ text: String(g.item).trim(), qty: Math.max(1, Number(g.qty) || 1), qtyMissing: Boolean(g.qtyMissing) });
  }
  // The same part twice: one line, quantities added.
  const merged = [];
  const at = new Map();
  for (const it of items) {
    const k = keyOf(it.text);
    if (at.has(k)) {
      const m = merged[at.get(k)];
      m.qty += it.qty;
      m.qtyMissing = m.qtyMissing && it.qtyMissing;
      m.merged = (m.merged || 1) + 1;
    } else {
      at.set(k, merged.length);
      merged.push({ ...it });
    }
  }
  return { items: merged, received: lines.length - makerHeadings - around, unreadable };
}

module.exports = { parseList, _SIZE_LINE: SIZE_LINE };
