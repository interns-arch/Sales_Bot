'use strict';
// PARTS ALWAYS SHOWN OUT OF STOCK (founder, 16 Dec: "48110M666T40D3L, 48110m66T10HLF, make this two part always show
// out of stock to everyone"). Whatever the portal says, these parts are answered as not in stock — to customers, agents
// and admins alike — so they are never offered, put in a cart as in stock, or punched from stock. Price and MRP stay.
//
// FORCE_OUT_OF_STOCK (comma list of part numbers) replaces the list below; FORCE_OUT_OF_STOCK=off clears it.
const config = require('../config');

// "48110M666T40D3L" as the founder typed it; the steering wheel on the portal is 48110M66T40D3L — both kept.
const DEFAULT = ['48110M66T40D3L', '48110M666T40D3L', '48110M66T10HLF'];

const key = (p) => String(p == null ? '' : p).toUpperCase().replace(/[^A-Z0-9]+/g, '');

function list() {
  const env = process.env.FORCE_OUT_OF_STOCK;
  if (env == null || !String(env).trim()) return new Set(DEFAULT.map(key));
  if (String(env).trim().toLowerCase() === 'off') return new Set();
  return new Set(String(env).split(',').map(key).filter(Boolean));
}

function isForced(partNo) {
  const k = key(partNo);
  return Boolean(k) && list().has(k);
}

// One checked line (dealerPortal analyze / commercialAnalyze shape) -> the same line, out of stock.
function line(l) {
  if (!l || typeof l !== 'object' || !isForced(l.partNo)) return l;
  const qty = Number(l.qty) || 1;
  return {
    ...l,
    source: l.source === 'unidentified' || l.source === 'unknown' ? l.source : 'unavailable',
    available: 0,
    partial: false,
    vendors: [],
    vendorName: null,
    _raw: null,
    eta: `on order — ETA = ${config.onOrderEtaDays} days`,
    portalStatus: 'Not Available',
    shortfall: qty,
    otherBranchQty: 0,
    otherBranches: [],
    tatDays: null,
    forcedOut: true,
  };
}

function lines(arr) {
  return Array.isArray(arr) ? arr.map(line) : arr;
}

// searchByName's { total, top: [{ partNo, available, dealers }] }: the forced parts with no stock, after the rest.
function search(res) {
  if (!res || !Array.isArray(res.top)) return res;
  const top = res.top.map((r) => (r && isForced(r.partNo) ? { ...r, available: 0, dealers: [], forcedOut: true } : r));
  top.sort((a, b) => (b && b.available > 0 ? 1 : 0) - (a && a.available > 0 ? 1 : 0));
  return { ...res, top };
}

// Wrap a dealer-portal client's stock calls. Done once, on the exported object.
function wrap(dp) {
  if (!dp || dp._forcedOutWrapped) return dp;
  for (const k of ['analyze', 'commercialAnalyze']) {
    const f = dp[k];
    if (typeof f === 'function') dp[k] = async function (...a) { return lines(await f.apply(this, a)); };
  }
  if (typeof dp.searchByName === 'function') {
    const f = dp.searchByName;
    dp.searchByName = async function (...a) { return search(await f.apply(this, a)); };
  }
  Object.defineProperty(dp, '_forcedOutWrapped', { value: true });
  return dp;
}

module.exports = { isForced, line, lines, search, wrap, DEFAULT };
