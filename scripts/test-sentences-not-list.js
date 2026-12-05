// Several lines of talk are not a parts list (5 Dec, live, Nirmal: his answer about 288 pcs a box was asked back as
// four "parts"). Real lists — with quantities or part numbers — still are.
process.env.DATA_DIR = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'snl-'));
const L = require('../src/core/listJob');
let fails = 0;
const check = (name, ok, got) => { console.log((ok ? 'ok   ' : 'FAIL ') + name + (ok ? '' : ' -> ' + JSON.stringify(got))); if (!ok) fails++; };
const no = {
  "Nirmal's qty answer": 'Ha sir peti me 288 pcs h\nIshka do peti ka so bnega\nYani\n288×2=576 pcs total',
  'three sentences': 'Sir ye order aaj jana hai\nCustomer wait kar raha hai\nJaldi kar do please',
};
const yes = {
  'part numbers with qty': '71711M73S105PK – 1 pcs\n71770M68R105PK – 2\n35750M68P01 – 1',
  'part numbers alone': '17930M83K00\n22400M68P01\n41601M69R21',
  'names with qty': 'Abro masking tape 20mtr 5 peti\nwiper blade 16 inch 10 pcs\nhorn 4 pcs',
  'list with a heading line': 'Panwar Motor ka order\n16510M65L10 x 5\n22400M68P01 x 2\n41601M69R21 x 1',
};
for (const [k, v] of Object.entries(no)) check('not a list: ' + k, L.readsAsList(v) === false);
for (const [k, v] of Object.entries(yes)) check('a list: ' + k, L.readsAsList(v) === true);
console.log(fails ? `${fails} FAILED` : 'all passed');
process.exit(fails ? 1 : 0);
