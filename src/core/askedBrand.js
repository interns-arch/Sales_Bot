'use strict';
// THE BRAND THEY NAMED IS THE BRAND THEY WANT (founder, 12 Nov: "if i ask for cartrend brand then why bot show other
// brand info"; live, Shubham Maurya: "Cartrend throttle body Cleaner" got two CARTRENDS cleaners with an ABRO, a
// WESAF and a MOTUL one). When the options carry their brand and some are of a brand written in the question, only
// those are shown. A car maker's name ("Toyota wiper") names the car, not a brand of part, so it cuts nothing. Nothing
// of that brand among them: the list is left as it is.
//
//   keep(asked, items, brandOf) -> { items, brand }   brand: the brand kept, or null when nothing was cut

const flat = (x) => String(x || '').toLowerCase().replace(/[^a-z0-9]+/g, '');

// "cartrend", "car trend", "cartend", "CarTrends" all name CARTRENDS.
function named(asked, brand) {
  const a = flat(asked);
  const b = flat(brand);
  if (!a || b.length < 3) return false;
  if (b.startsWith('cartrend') && /cartrend|cartend|cartrnd/.test(a)) return true;
  if (a.includes(b)) return true;
  return b.length >= 6 && a.includes(b.slice(0, -1));
}

function isCarMaker(brand) {
  try {
    return Boolean(require('../agent/tools/web')._internals.makerOf(String(brand || '')));
  } catch (_) {
    return false;
  }
}

function keep(asked, items, brandOf = (x) => x && x.brand) {
  const list = items || [];
  if (list.length < 2) return { items: list, brand: null };
  const wanted = [...new Set(list.map((x) => String(brandOf(x) || '').trim().toUpperCase()).filter(Boolean))].filter((b) => named(asked, b) && !isCarMaker(b));
  if (!wanted.length) return { items: list, brand: null };
  const kept = list.filter((x) => wanted.includes(String(brandOf(x) || '').trim().toUpperCase()));
  if (!kept.length || kept.length === list.length) return { items: list, brand: null };
  return { items: kept, brand: wanted.join(' / ') };
}

module.exports = { keep, named };
