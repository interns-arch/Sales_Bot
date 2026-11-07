'use strict';
// PIECES IN ONE BOX (founder, 7 Nov: "if customer say 1 box/case/peti bot know how much pcs it has inside the pack ...
// it also say in 1 box/case/petti how much quantity it contain if any part has no pack size then not show pack size").
// packs.json is the founder's Pack_Size sheet: part number, name and pieces in a box, for the parts that come more
// than one to a box. MRP and stock are NOT kept from it — those come live from the portal. A part not in it, or one
// sold singly, has no pack size and none is shown.
//
//   pcsOf(partNo)            -> pieces in one box, or null
//   boxLine(line, t)         -> "📦 1 box = 12 pcs = ₹1,200", or null
//   toPieces(boxes, partNo)  -> { qty, pcs } or null when the box size is not known
const PACKS = require('./packs.json');

const key = (v) => String(v == null ? '' : v).toUpperCase().replace(/[^A-Z0-9]+/g, '');

function pcsOf(partNo) {
  const p = PACKS[key(partNo)];
  return p && p.pcs > 1 ? p.pcs : null;
}

const rupees = (n) => '₹' + Math.round(n).toLocaleString('en-IN');

// The price of a whole box is the per-piece price the card already shows, times the pieces.
function boxLine(line, t, each) {
  const pcs = pcsOf(line && (line.partNo || line.item));
  if (!pcs) return null;
  const price = Number(each) > 0 ? ` = ${rupees(each * pcs)}` : '';
  return t(`📦 1 box = ${pcs} pcs${price}`, `📦 1 box/peti = ${pcs} pcs${price}`);
}

function toPieces(boxes, partNo) {
  const pcs = pcsOf(partNo);
  const n = Math.max(1, Math.floor(Number(boxes) || 1));
  return pcs ? { qty: n * pcs, pcs, boxes: n } : null;
}

module.exports = { pcsOf, boxLine, toPieces, _key: key };
