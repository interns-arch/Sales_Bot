'use strict';
// An SO PDF Odoo printed without its layout (no logo, no header, plain fonts) is fetched again before it is sent
// (founder, 5 Dec; live, SO 238998 / 239000 / 239001). Made-up PDFs; nothing goes to the portal.
for (const k of ['WHAPI_TOKEN', 'GEMINI_API_KEY', 'DATABASE_URL']) process.env[k] = '';
const portal = require('../src/integrations/dealerPortal');
let fail = 0;
const ok = (c, m, x) => { console.log((c ? '  PASS ' : '  FAIL ') + m + (c || x === undefined ? '' : ' ' + x)); if (!c) fail++; };
const pdf = (fonts, extra = '') => Buffer.from('%PDF-1.4\n' + fonts.map((f) => `<< /Type /Font /BaseFont /${f} >>`).join('\n') + '\nOrder # 238998 ' + extra + '\n%%EOF', 'latin1');
const styled = pdf(['DejaVuSans', 'Lato-Regular', 'Lato-Bold']);
const plain = pdf(['DejaVuSans', 'NimbusSans-Regular', 'NimbusSans-Italic']);
ok(!portal._unstyledPdf(styled), 'the usual print (Lato): fine');
ok(!portal._unstyledPdf(pdf(['ABCDEF+Lato-Regular'])), 'subset Lato: fine');
ok(portal._unstyledPdf(plain), 'the 5 Dec print (NimbusSans, no Lato): without its layout');
ok(!portal._unstyledPdf(Buffer.from('%PDF-1.4 nothing')), 'no fonts named: taken as fine');
ok(!portal._unstyledPdf(null), 'no PDF: not called plain');
console.log(fail ? `❌ ${fail} FAILED` : 'all passed');
process.exit(fail ? 1 : 0);
