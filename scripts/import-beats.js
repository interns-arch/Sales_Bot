'use strict';
// BEAT ROUTES FROM THE AGENTS' EXCEL FILES (founder, 19 Oct) -> src/core/beats.json
//
//   node scripts/import-beats.js "<agent phone>=<file.xlsx>" ...
//
// Each file: one row per customer — its name, phone(s), the day the agent
// visits it (Mon / Monday / FRI …), and its address (a short one when the
// file has it). Rows marked "On Call" or with no day are kept out of the daily
// visits. Running it again replaces that agent's beat.
const path = require('path');
const fs = require('fs');
const X = require('xlsx');

const OUT = path.join(__dirname, '..', 'src', 'core', 'beats.json');
const DAYS = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };

const pick = (r, ...names) => {
  for (const k of Object.keys(r)) if (names.some((n) => k.trim().toLowerCase() === n)) return String(r[k] == null ? '' : r[k]).trim();
  return '';
};

function read(file) {
  const wb = X.readFile(file);
  const rows = X.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { defval: '' });
  const out = [];
  let skipped = 0;
  for (const r of rows) {
    const name = pick(r, 'customer name', 'name');
    const dayRaw = pick(r, 'days', 'day').toLowerCase().slice(0, 3);
    if (!name) continue;
    if (!(dayRaw in DAYS)) {
      skipped++;
      continue;
    }
    const phones = pick(r, 'phone number', 'mobile', 'phone')
      .split(/[\/,;]+/)
      .map((p) => p.replace(/\D/g, '').slice(-10))
      .filter((p) => p.length === 10);
    const address = pick(r, 'full address', 'address').replace(/â€“/g, '–').replace(/\s+/g, ' ');
    out.push({ name: name.replace(/\s+/g, ' '), phones, day: DAYS[dayRaw], area: pick(r, 'short address') || null, address });
  }
  return { customers: out, skipped };
}

const beats = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : {};
for (const arg of process.argv.slice(2)) {
  const [phone, file] = arg.split('=');
  const { customers, skipped } = read(file);
  beats[phone.replace(/\D/g, '')] = { source: path.basename(file), importedAt: new Date().toISOString().slice(0, 10), customers };
  console.log(`${phone}: ${customers.length} customers from ${path.basename(file)}${skipped ? `, ${skipped} with no visit day left out` : ''}`);
}
fs.writeFileSync(OUT, JSON.stringify(beats, null, 1) + '\n');
console.log('written', OUT);
