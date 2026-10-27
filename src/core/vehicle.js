'use strict';
// WHICH CAR we are talking about, per chat.
//
// core/focus remembers the PARTS just discussed, so "iska rate" resolves.
// This is the other half: the car those parts are for, so "is gaadi ka
// bumper" and "mujhe apni car ke liye ye chahiye" mean something.
//
// It comes from a number plate the customer sent (integrations/vahan), and
// it is the difference between searching the catalogue for "bumper" — which
// matches every bumper we sell — and searching for "bumper invicto".
//
// Kept longer than focus (a whole day, not half an hour): the part being
// discussed changes every few messages, but a customer does not change car
// mid-conversation. Cleared when they send a different plate.
//
// ONLY the fitment fields are ever stored here. vahan.js drops the owner's
// name and address before this module sees the record, so state.json never
// holds somebody's personal details because they asked about a bumper.
const chatState = require('./chatState');

const MAX_AGE_MS = 24 * 60 * 60 * 1000;
const last = chatState.slot('vehicle'); // chatId -> { at, car }

function sweep() {
  const now = Date.now();
  for (const [chatId, v] of last) if (now - (v.at || 0) > MAX_AGE_MS) last.delete(chatId);
}

function remember(chatId, car) {
  if (!chatId || !car || (!car.maker && !car.model)) return null;
  try {
    require('./behavior').record('vehicle', { phone: chatId, chatId, maker: car.maker || null, model: car.model || null, year: car.year || null, fuel: car.fuel || null });
  } catch (_) {
    /* a record, never a gate */
  }
  sweep();
  const keep = {
    plate: car.plate || null,
    maker: car.maker || null,
    model: car.model || null,
    variant: car.variant || null,
    fuel: car.fuel || null,
    year: car.year || null,
  };
  last.set(chatId, { at: Date.now(), car: keep });
  return keep;
}

function get(chatId) {
  sweep();
  const v = chatId ? last.get(chatId) : null;
  return (v && v.car) || null;
}

function clear(chatId) {
  last.delete(chatId);
}

// The catalogue search, narrowed to this customer's car. "bumper" ->
// "bumper invicto". The portal's own search already filters on the extra
// words, so this needs nothing new on the portal side.
function narrow(chatId, phrase) {
  const car = get(chatId);
  const base = String(phrase || '').trim();
  if (!car || !base) return base;
  const words = require('../integrations/vahan').searchWords(car);
  if (!words) return base;
  // Already named the car themselves ("invicto ka bumper") — adding it again
  // would search for it twice and narrow to nothing.
  const have = base.toLowerCase();
  const add = words
    .split(/\s+/)
    .filter((w) => w.length > 2 && !have.includes(w.toLowerCase()))
    .join(' ');
  return add ? `${base} ${add}` : base;
}

// WHICH CAR, BEFORE WHICH PART (founder, 6 Oct): "ai agent should firstly ask
// for the vehical registration number if user dont have registration number
// ask for the make and model year of the car to get the complete context".
//
// Parts that fit any car are not held up by it (agreed 6 Oct): a horn, a
// wiper blade by its size, a bulb, car care, a charger. A part number is not
// either — it already says which part.
// Oils by brand or grade too (27 Oct, live, 918901195657: "Castrol gtx 5w30
// 3.5l" was asked which car before it was searched).
const UNIVERSAL = /\b(horn|horan|wiper|bulb|led|perfume|freshener|polish|shampoo|wax|cleaner|cleaning|microfib(?:er|re)|duster|inflator|charger|holder|mount|fuse|dash\s*cam|dashcam|car\s*care|engine\s*oil|gear\s*oil|coolant|tissue|sun\s*shade|neck\s*rest|cushion|cartrends?|cartends?|castrol|gulf|servo|mobil|motul|veedol|valvoline|maximile|liqui\s*moly|\d{1,2}\s*w\s*-?\s*\d{2})\b/i;
function partFitsAnyCar(phrase) {
  return UNIVERSAL.test(String(phrase || ''));
}
// The car is in their own words already ("swift ka brake pad").
function namesACar(phrase) {
  const partish = require('./partish');
  // "68p ka radiator": a maker's model code names the car the way the trade
  // does (core/partWords; QA review, 7 Oct).
  if (require('./partWords').modelCodeIn(phrase)) return true;
  return String(phrase || '')
    .split(/[^A-Za-z0-9]+/)
    .some((w) => w && partish.isCarWord(w));
}
// "Swift 2018 petrol", "Hyundai Creta 2020 diesel" -> a car record.
function fromWords(text) {
  const t = String(text || '').trim();
  if (!t) return null;
  const year = (t.match(/\b(19[89]\d|20[0-4]\d)\b/) || [])[1] || null;
  const fuel = (t.match(/\b(petrol|diesel|cng|hybrid|electric|ev)\b/i) || [])[1] || null;
  const model = t
    .replace(/\b(19[89]\d|20[0-4]\d)\b|\b(petrol|diesel|cng|hybrid|electric|ev|model|ka|ki|ke|car|gaadi|gadi)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return model ? { model, year: year ? Number(year) : null, fuel: fuel ? fuel.toUpperCase() : null } : null;
}

module.exports = { remember, get, clear, narrow, partFitsAnyCar, namesACar, fromWords, MAX_AGE_MS };
