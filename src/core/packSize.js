'use strict';
// A PACK SIZE THEY NAMED IS THE PART THEY WANT (founder, 6 Nov; live, Krishna Kumar, Baljeet Motors: "Cartrends
// 5w30 3.5l - 6 pcs" was answered with ten oils from 1 L to a 210 L drum, twice). That size only; if we have no
// pack of it, the nearest smaller and the nearest bigger (founder: "if 3.5l varient not there show like 3l varient
// and 4l varient").
//
//   litresOf(text)            -> litres, or null: "3.5l", "3.5 Ltrs", "3500ML", "CT5W30SS5L", "1 Ltr"
//   bySize(asked, items, of)  -> { items, size, exact } — items unchanged when no size was asked, or none has one

const UNIT = /(\d+(?:\.\d+)?)\s*(litres|liters|litre|liter|ltrs|ltr|lt|ml|l)(?![a-z])/gi;

function litresOf(text) {
  const s = String(text || '');
  UNIT.lastIndex = 0;
  let m;
  while ((m = UNIT.exec(s))) {
    const n = Number(m[1]);
    if (!(n > 0)) continue;
    const litres = /^ml$/i.test(m[2]) ? n / 1000 : n;
    return Math.round(litres * 1000) / 1000;
  }
  return null;
}

// A WIPER BY ITS SIZE IN INCHES (founder, 12 Nov; live, Ronak: "Cartrend wiper blade 23 inch" got all ten blade
// sizes from 12 to 24 inch): "23 inch", "24 Inches", "CTWBSI26P-24INCH", "16"" -> 23, 24, 24, 16.
const INCH = /(\d{1,2}(?:\.\d)?)\s*(inches|inch|inchs|"|”)(?![a-z])/gi;
function inchesOf(text) {
  const s = String(text || '');
  INCH.lastIndex = 0;
  const m = INCH.exec(s);
  const n = m ? Number(m[1]) : NaN;
  return n > 0 ? n : null;
}

const same = (a, b) => Math.abs(a - b) < 0.001;

// `of(item)` -> the text its size is read from (name, then part number).
function bySize(asked, items, of = (x) => [x && x.name, x && x.partNo].filter(Boolean).join(' ')) {
  const list = items || [];
  const inch = litresOf(asked) ? null : inchesOf(asked);
  const read = inch ? inchesOf : litresOf;
  const unit = inch ? 'inch' : 'l';
  const size = inch || litresOf(asked);
  if (!size || list.length < 2) return { items: list, size, unit, exact: null };
  const sized = list.map((x) => ({ x, l: read(of(x)) }));
  if (!sized.some((s) => s.l)) return { items: list, size, unit, exact: null };
  const exact = sized.filter((s) => s.l && same(s.l, size)).map((s) => s.x);
  if (exact.length) return { items: exact, size, unit, exact: true };
  const below = Math.max(...sized.filter((s) => s.l && s.l < size).map((s) => s.l), -Infinity);
  const above = Math.min(...sized.filter((s) => s.l && s.l > size).map((s) => s.l), Infinity);
  const near = sized.filter((s) => s.l && (same(s.l, below) || same(s.l, above))).map((s) => s.x);
  return { items: near.length ? near : list, size, unit, exact: false };
}

// "3.5 L", "500 ml"
const say = (l, unit = 'l') => (unit === 'inch' ? `${l} inch` : l < 1 ? `${Math.round(l * 1000)} ml` : `${l} L`);

module.exports = { litresOf, inchesOf, bySize, say };
