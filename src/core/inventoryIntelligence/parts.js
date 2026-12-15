'use strict';
// M1 — one key per part (docs/inventory-intelligence/IMPLEMENTATION_PLAN.md §3).
//
// The key is the part number in upper case with everything but letters and
// digits removed: "ct-wb 0012" and "CTWB0012" are one part. It is the same key
// core/inquiries and core/monthTrend already use, so demand recorded before
// this module existed lines up with it.
//
// An alias (inv_part_aliases) says another part number IS this part — a
// superseded number, a supplier's number. Only a person or a portal field
// creates one; look-alike numbers are never merged here (55810MS0500 and
// 55810M55T00 stay two parts). Customer phrases stay in bot_part_aliases.
//
// Pure functions first (no I/O, tested without a database), then a small
// repository that takes a query function, so tests pass a fake one.

const MIN_LEN = 3;

// -> 'CTWB0012', or null when there is no usable part number.
function partKey(raw) {
  if (raw == null) return null;
  const k = String(raw).toUpperCase().replace(/[^A-Z0-9]+/g, '');
  if (k.length < MIN_LEN) return null;
  // No digit rule: the catalogue has real codes without one (MBULB, FLB HONDA,
  // JBAROMAT — 19 in the 7 Dec stock file). Callers pass part numbers the
  // portal or catalogue gave, never a customer's free text.
  return k;
}

// What to show: the number as written, trimmed, upper case, single spaces.
function displayNo(raw) {
  return String(raw == null ? '' : raw).trim().toUpperCase().replace(/\s+/g, ' ');
}

// Follow alias → part (a superseded number may itself have been superseded).
// aliases: Map alias_key → part_key. A loop or a chain longer than 10 stops
// at the last key reached before the loop, and says so.
function resolve(raw, aliases) {
  const start = partKey(raw);
  if (!start) return { key: null, via: [] };
  const map = aliases instanceof Map ? aliases : new Map(Object.entries(aliases || {}));
  const via = [];
  let key = start;
  const seen = new Set([key]);
  while (map.has(key) && via.length < 10) {
    const next = map.get(key);
    if (!next || seen.has(next)) return { key, via, loop: true };
    via.push(key);
    seen.add(next);
    key = next;
  }
  return { key, via };
}

const clean = (v) => {
  const s = v == null ? '' : String(v).trim().replace(/\s+/g, ' ');
  return s || null;
};

// Merge a new sighting into a part row. A missing name or brand never wipes a
// known one; first_seen only moves earlier, last_seen only later.
function mergePart(existing, seen) {
  const key = partKey(seen && seen.partNo);
  if (!key) return existing || null;
  const at = seen.at ? new Date(seen.at) : new Date();
  if (!existing) {
    return {
      part_key: key,
      part_no: displayNo(seen.partNo),
      name: clean(seen.name),
      brand: clean(seen.brand) && clean(seen.brand).toUpperCase(),
      first_seen_at: at,
      last_seen_at: at,
    };
  }
  if (existing.part_key !== key) throw new Error('mergePart: different part');
  const first = new Date(existing.first_seen_at);
  const last = new Date(existing.last_seen_at);
  const newer = at >= last;
  return {
    part_key: key,
    part_no: newer ? displayNo(seen.partNo) : existing.part_no,
    name: (newer && clean(seen.name)) || existing.name || clean(seen.name),
    brand: (newer && clean(seen.brand) && clean(seen.brand).toUpperCase()) || existing.brand || (clean(seen.brand) && clean(seen.brand).toUpperCase()),
    first_seen_at: at < first ? at : first,
    last_seen_at: newer ? at : last,
  };
}

// Check an alias before it is saved. -> { ok, alias_key, part_key, reason }
function checkAlias(aliasNo, partNo, aliases) {
  const a = partKey(aliasNo);
  const p = partKey(partNo);
  if (!a || !p) return { ok: false, reason: 'not a part number' };
  if (a === p) return { ok: false, reason: 'same part' };
  // Saving a → p must not make p lead back to a.
  const target = resolve(p, aliases);
  if (target.key === a || target.via.includes(a)) return { ok: false, reason: 'would make a loop' };
  return { ok: true, alias_key: a, part_key: target.key };
}

// ---- repository (I/O). query(text, params) → { rows } ----

function createRepo(query) {
  if (typeof query !== 'function') throw new Error('createRepo needs a query function');
  return {
    async loadAliases() {
      const res = await query('SELECT alias_key, part_key FROM inv_part_aliases', []);
      return new Map(((res && res.rows) || []).map((r) => [r.alias_key, r.part_key]));
    },
    // Record that a part was seen. Same rules as mergePart, done in one statement.
    async notePart({ partNo, name, brand, at }) {
      const key = partKey(partNo);
      if (!key) return null;
      const when = at ? new Date(at) : new Date();
      await query(
        `INSERT INTO inv_parts (part_key, part_no, name, brand, first_seen_at, last_seen_at)
         VALUES ($1, $2, $3, $4, $5, $5)
         ON CONFLICT (part_key) DO UPDATE SET
           part_no = CASE WHEN EXCLUDED.last_seen_at >= inv_parts.last_seen_at THEN EXCLUDED.part_no ELSE inv_parts.part_no END,
           name = COALESCE(CASE WHEN EXCLUDED.last_seen_at >= inv_parts.last_seen_at THEN EXCLUDED.name END, inv_parts.name, EXCLUDED.name),
           brand = COALESCE(CASE WHEN EXCLUDED.last_seen_at >= inv_parts.last_seen_at THEN EXCLUDED.brand END, inv_parts.brand, EXCLUDED.brand),
           first_seen_at = LEAST(inv_parts.first_seen_at, EXCLUDED.first_seen_at),
           last_seen_at = GREATEST(inv_parts.last_seen_at, EXCLUDED.last_seen_at),
           updated_at = now()`,
        [key, displayNo(partNo), clean(name), clean(brand) && clean(brand).toUpperCase(), when],
      );
      return key;
    },
    async addAlias({ aliasNo, partNo, source, note, by }) {
      if (!source) throw new Error('addAlias needs a source');
      const check = checkAlias(aliasNo, partNo, await this.loadAliases());
      if (!check.ok) return check;
      // The target must exist (FK); an existing row is left exactly as it is.
      await query('INSERT INTO inv_parts (part_key, part_no) VALUES ($1, $1) ON CONFLICT (part_key) DO NOTHING', [check.part_key]);
      await query(
        `INSERT INTO inv_part_aliases (alias_key, part_key, source, note, created_by)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (alias_key) DO NOTHING`,
        [check.alias_key, check.part_key, source, clean(note), clean(by)],
      );
      return check;
    },
  };
}

module.exports = { partKey, displayNo, resolve, mergePart, checkAlias, createRepo, MIN_LEN };
