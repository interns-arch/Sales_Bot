'use strict';
// A PHOTO OF THE PART ITSELF, RECOGNISED AGAINST OUR WEBSITE'S PHOTOS.
//
// Founder, 3 Oct: "It should fetch the Products Photograph from website, so
// that Products are recognized Properly".
//
// A customer photographs a shock absorber, a garnish, a fog-lamp cover — the
// bare part, no box, no label, no number. The order reader (core/ai) is told
// never to guess a number that is not written, so until now that photo ended
// in "no part number could be read" and went to a person.
//
// Now, for exactly that photo:
//   1. the model says what the component IS ("rear shock absorber") and the
//      car only if the photo shows it — a description, never a part number;
//   2. our website catalogue (integrations/siteCatalog) is searched for that
//      kind of part on that car — the car they already told us counts first;
//   3. the model looks at the customer's photo beside those website photos
//      and says which one is the same part, or none.
//
// What comes out is a CANDIDATE, never an order. The customer is shown our
// website photo of it and asked "yeh wala?" (agent tool shopify_image); it
// goes in the cart only after they say yes. A wrong guess costs one "nahi";
// a confident wrong answer would cost a wrong part delivered.
const config = require('../config');
const store = require('../store');
const ai = require('./ai');
const siteCatalog = require('../integrations/siteCatalog');

const site = () => config.site || {};
const image = (base64, mime) => ({ type: 'image', source: { type: 'base64', media_type: mime || 'image/jpeg', data: base64 } });

const DESCRIBE_PROMPT =
  'You look at a photo an auto-parts customer sent on WhatsApp. It shows a car part itself, with no part number readable. ' +
  'Say WHAT the component is, in the plain words a parts catalogue uses: "rear shock absorber", "front bumper garnish", ' +
  '"fog lamp cover left", "door handle cover", "oil filter". Add the side or position only if it can be seen. ' +
  'Say the CAR only if the photo itself shows it (a badge, a logo moulded on the part, a car in the picture) or the ' +
  "customer's words below name it; otherwise leave it empty. NEVER give a part number, a price or a brand you cannot see. " +
  'Reply ONLY with JSON: {"what":str,"car":str,"words":[str]} — "words": up to 5 more catalogue words for it ' +
  '(e.g. "shocker","strut"). If the photo is not a car part, {"what":""}.';

const COMPARE_PROMPT =
  "You compare a customer's photo of a car part with reference photos from our own catalogue. The FIRST image is the " +
  "customer's. Each later image is labelled REFERENCE n with the catalogue part it shows. Decide which reference shows " +
  'THE SAME PART — the same shape, mounting points, holes, connectors and outline; ignore colour, lighting, angle, dirt ' +
  'and background. Parts for different cars often look alike: when two references could both be it, say so with a ' +
  'lower "sure". If none is the same part, match 0. ' +
  'Reply ONLY with JSON: {"match":int,"sure":"high"|"medium"|"low","why":str} — "why" in under 15 words.';

// What the customer wrote and the car we already know of, as one hint.
// A car named for this photo comes first; the one the chat told us before
// (a number plate, "Swift 2018") after it.
function hintFor(chatId, caption, vehicle) {
  let car = String(vehicle || '').trim() || null;
  if (!car) {
    try {
      const v = require('./vehicle').get(chatId);
      if (v) car = [v.maker, v.model].filter(Boolean).join(' ') || null;
    } catch (_) {
      /* no car known */
    }
  }
  return { text: String(caption || '').trim(), car };
}

async function describe(base64, mime, hint) {
  const words = [hint.text && `The customer wrote: "${hint.text.slice(0, 200)}"`, hint.car && `Their car, from earlier in the chat: ${hint.car}`]
    .filter(Boolean)
    .join('\n');
  const r = await ai._model(DESCRIBE_PROMPT, [image(base64, mime), { type: 'text', text: words || 'No words came with the photo.' }]);
  return {
    what: String((r && r.what) || '').trim().slice(0, 80) || null,
    car: String((r && r.car) || '').trim().slice(0, 60) || null,
    words: Array.isArray(r && r.words) ? r.words.map((w) => String(w).slice(0, 30)).slice(0, 5) : [],
  };
}

async function compare(base64, mime, candidates, fetchImpl) {
  const refs = [];
  await Promise.all(
    candidates.map(async (c, i) => {
      const ph = await siteCatalog.photo(c.partNo, fetchImpl ? { fetchImpl } : {});
      if (ph) refs[i] = { c, ph };
    }),
  );
  const usable = refs.filter(Boolean);
  if (!usable.length) return { match: null, sure: null, why: 'no website photo could be fetched', compared: 0 };
  const parts = [{ type: 'text', text: "CUSTOMER'S PHOTO:" }, image(base64, mime)];
  usable.forEach((r, i) => {
    parts.push({ type: 'text', text: `REFERENCE ${i + 1}: ${r.c.partNo} — ${r.c.name || ''}${r.c.vehicle ? ' (' + r.c.vehicle + ')' : ''}` });
    parts.push(image(r.ph.buffer.toString('base64'), r.ph.mime));
  });
  const a = await ai._model(COMPARE_PROMPT, parts);
  const n = parseInt(a && a.match, 10);
  const sure = ['high', 'medium', 'low'].includes(String(a && a.sure)) ? String(a.sure) : 'low';
  const hit = n >= 1 && n <= usable.length ? usable[n - 1].c : null;
  return { match: hit, sure: hit ? sure : null, why: String((a && a.why) || '').slice(0, 120) || null, compared: usable.length };
}

// -> { what, car, match, sure, why, candidates } or null when there is
// nothing to go on (no catalogue, nothing recognisable). Never throws: a
// photo that cannot be matched simply goes on as it did before.
async function identify({ base64, mime, chatId, caption, vehicle, fetchImpl } = {}) {
  if (!site().enabled || !base64) return null;
  if (!siteCatalog.stats().photographed) return null; // no website copy yet
  const hint = hintFor(chatId, caption, vehicle);
  const useAi = site().photoMatchAi && (ai.modelAvailable() || ai._stubbed());
  const work = (async () => {
    let desc = { what: null, car: null, words: [] };
    if (useAi) desc = await describe(base64, mime, hint);
    const words = [desc.what, ...desc.words, useAi ? '' : hint.text].filter(Boolean).join(' ');
    const car = desc.car || hint.car || null;
    if (!words && !car) return { what: null, car: null, match: null, sure: null, why: null, candidates: [] };
    const candidates = siteCatalog.search({ words, vehicle: car, limit: Math.max(1, site().compareMax || 6) });
    let cmp = { match: null, sure: null, why: null };
    if (useAi && candidates.length) cmp = await compare(base64, mime, candidates, fetchImpl);
    // Only a match the model is at least fairly sure of is offered as THE one;
    // a low one leaves the shortlist for the customer to pick from.
    const match = cmp.match && cmp.sure !== 'low' ? cmp.match : null;
    store.log('photo', `bare-part photo${chatId ? ' from ' + chatId : ''}: "${desc.what || words || '-'}"${car ? ' / ' + car : ''} -> ${candidates.length} website candidate(s)${match ? `, matched ${match.partNo} (${cmp.sure})` : ''}`);
    return { what: desc.what, car, match, sure: match ? cmp.sure : null, why: cmp.why, candidates };
  })();
  const capped = new Promise((r) => setTimeout(() => r('timeout'), 40000));
  try {
    const res = await Promise.race([work, capped]);
    if (res === 'timeout') {
      store.log('photo', 'matching a bare-part photo took over 40s — left to a person');
      return null;
    }
    return res;
  } catch (e) {
    store.log('photo', 'matching a bare-part photo failed: ' + String((e && e.message) || e).slice(0, 120));
    return null;
  }
}

module.exports = { identify, hintFor, DESCRIBE_PROMPT, COMPARE_PROMPT };
