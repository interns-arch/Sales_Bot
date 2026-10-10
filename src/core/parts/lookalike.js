'use strict';
// LETTERS AND DIGITS THAT LOOK ALIKE, for every path — typed, read off a
// photo, heard in a voice note (search repair, 9 Oct). "CTWBI8" is CTWB18,
// "16510M66LIO" is 16510M66L10. This used to live only in the tesseract path
// (core/ocr variantsOf) and in the portal's analyze retry (O->0, I->1, as a
// blanket replace); the primary pricing path and typed text had none.
//
// NEVER A BLIND REPLACE: a number is compared with what the catalogue holds,
// both folded the same way. "Which of OUR numbers reads like this?" — every
// interpretation at once, and only a catalogue number can be the answer.

// Each look-alike class folds to one character.
const FOLD = { O: '0', D: '0', Q: '0', I: '1', L: '1', S: '5', B: '8', Z: '2', G: '6' };
const norm = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

// "CTWBI8" and "CTWB18" fold the same; "CTWB18" and "CTWB19" do not.
function fold(v) {
  return norm(v)
    .split('')
    .map((c) => FOLD[c] || c)
    .join('');
}

// Do two numbers differ ONLY by look-alike characters (and separators)?
function same(a, b) {
  const x = norm(a);
  const y = norm(b);
  return x.length > 0 && x.length === y.length && fold(x) === fold(y);
}

// Which characters were read differently: "CTWBI8" vs "CTWB18" -> "I→1".
function swaps(asked, found) {
  const x = norm(asked);
  const y = norm(found);
  const out = [];
  for (let i = 0; i < Math.min(x.length, y.length); i++) if (x[i] !== y[i]) out.push(`${x[i]}→${y[i]}`);
  return out.join(', ');
}

// Every reading of a number, one look-alike position at a time and then all of
// them together — bounded, for asking a literal search. The number as written
// comes first.
const ALT = { 0: ['O', 'D'], O: ['0'], D: ['0'], Q: ['0'], 1: ['I', 'L'], I: ['1', 'L'], L: ['1', 'I'], 5: ['S'], S: ['5'], 8: ['B'], B: ['8'], 2: ['Z'], Z: ['2'], 6: ['G'], G: ['6'] };
function readings(v, max = 12) {
  const s = norm(v);
  const out = [s];
  const add = (x) => {
    if (x && !out.includes(x) && out.length < max) out.push(x);
  };
  for (let i = 0; i < s.length; i++) for (const r of ALT[s[i]] || []) add(s.slice(0, i) + r + s.slice(i + 1));
  add(fold(s));
  return out;
}

module.exports = { fold, same, swaps, readings, norm };
