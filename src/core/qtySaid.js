'use strict';
// DID THEY SAY HOW MANY? (founder, 8 Dec: "when customer enquiry about part bot not use default one it ask part qty
// if they not give already"; live, Ronak, J9008562: 1 piece was put in for a bare part number.)
// The model fills a quantity of 1 by itself; this reads their own message. True only when every part number is in
// the message and nothing else in it is a quantity — a message that is not about these parts ("haan", "2", a photo)
// is never judged here.

const key = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const WORDS = /\b(ek|teen|chaa?r|paa?nch|chh?e|saat|aath|nau|das|one|two|three|four|five|six|seven|eight|nine|ten|dozen|pcs?|pieces?|nos?|qty|peti|box(es)?|cases?|cartons?|set|sets|pair|jodi)\b/i;

function noQuantity(body, partNumbers) {
  const text = String(body || '');
  const parts = (partNumbers || []).map((p) => String(p || '').trim()).filter(Boolean);
  if (!text.trim() || !parts.length) return false;
  if (!parts.every((p) => key(p).length >= 4 && key(text).includes(key(p)))) return false;
  let rest = text;
  for (const p of parts) {
    const loose = p
      .split('')
      .filter((ch) => /[a-z0-9]/i.test(ch))
      .join('[^A-Za-z0-9]*');
    if (loose) rest = rest.replace(new RegExp(loose, 'gi'), ' ');
  }
  return !/\d/.test(rest) && !WORDS.test(rest);
}

module.exports = { noQuantity };
