'use strict';
// Policies staff enter (inv_policies): versioned rows, the highest version of
// a (scope, key) is the one in force. Nothing here has a built-in number — a
// policy nobody entered is absent, and the caller says so.
//
// scope: 'part:<KEY>', 'supplier:<NAME>', 'brand:<BRAND>', 'class:<A|B|C|AX…>', 'global'
// Most specific wins: part → supplier → brand → class → global.

const up = (s) => String(s == null ? '' : s).trim().toUpperCase();

// rows: [{ scope, key, version, value }] → Map 'scope|key' → { value, version, scope }
function latest(rows) {
  const m = new Map();
  for (const r of rows || []) {
    if (!r || !r.scope || !r.key) continue;
    const k = up(r.scope) + '|' + r.key;
    const had = m.get(k);
    if (!had || Number(r.version) > had.version) m.set(k, { value: r.value, version: Number(r.version), scope: up(r.scope) });
  }
  return m;
}

// -> { value, scope, version } or null
function resolve(map, key, { part, supplier, brand, cls } = {}) {
  const order = [];
  if (part) order.push('PART:' + up(part));
  if (supplier) order.push('SUPPLIER:' + up(supplier));
  if (brand) order.push('BRAND:' + up(brand));
  if (cls) {
    order.push('CLASS:' + up(cls));
    if (up(cls).length > 1) order.push('CLASS:' + up(cls)[0]); // 'AX' falls back to 'A'
  }
  order.push('GLOBAL');
  for (const s of order) {
    const hit = map && map.get(s + '|' + key);
    if (hit) return hit;
  }
  return null;
}

async function load(query) {
  const res = await query('SELECT scope, key, version, value FROM inv_policies', []);
  return latest((res && res.rows) || []);
}

module.exports = { latest, resolve, load };
