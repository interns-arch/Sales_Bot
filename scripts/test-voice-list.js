'use strict';
// A long part list by voice (founder, 20 Nov; live, RAJ MOTORS: 11 and 15 parts in two voice notes — most never
// answered; one thought cut across two notes answered "samajh nahi aaya"). No Gemini call: the transcriber is stubbed.
process.env.DATA_DIR = require('path').join(require('os').tmpdir(), 'ct-voice-list-' + process.pid);
require('fs').rmSync(process.env.DATA_DIR, { recursive: true, force: true });
for (const k of ['GEMINI_API_KEY', 'DEALER_PORTAL_BASE_URL', 'WHAPI_TOKEN']) process.env[k] = '';
const speech = require('../src/integrations/speech');
const media = require('../src/pipeline/media');
const incoming = require('../src/agent/incoming');
const listJob = require('../src/core/listJob');
let pass = 0, fail = 0;
const check = (n, ok, extra) => { if (ok) { pass++; console.log('  ok   ' + n); } else { fail++; console.log('  FAIL ' + n, extra === undefined ? '' : JSON.stringify(extra).slice(0, 400)); } };
(async () => {
  check('the transcriber is told to put each part on its own line', /each part on its own line/.test(speech.PROMPT));
  const said = ['bhaiya', 'suspension arm 55RK right - 5 pcs', '11710 special mounting - 1 pcs', 'brake shoe 68P - 1 set', 'radiator switch 67P - 1 pcs', 'pressure plate 83KG - 4 pcs'].join('\n');
  check('a voice list written one part a line reads as a list (take_list)', listJob.readsAsList(said, 3));
  const texts = [said, '22472R 3 piece plus set 66R ka 2 set aur', '0 set 0 set b ka 2 set'];
  let i = 0;
  speech.transcribe = async () => texts[i++];
  const bot = { key: 'customer' };
  const m = (id) => ({ chatId: '919000000991@cloud', from: '919000000991', mediaType: 'ptt', mediaBase64: 'AAAA', mediaMime: 'audio/ogg', id });
  const r1 = await media.readForAgent(bot, m('a'));
  check('the whole transcript reaches the agent, lines kept', r1.text === said, r1.text);
  check('...the first note has no note before it', !r1.attachment.previous);
  await media.readForAgent(bot, m('b'));
  const r3 = await media.readForAgent(bot, m('c'));
  check('a note right after another carries the one before', r3.attachment.previous && /66R ka 2 set aur/.test(r3.attachment.previous.transcript), r3.attachment);
  const d = incoming.describeAttachment(r3.attachment);
  check('...and the agent is told to read the two together', /cut in two/.test(d) && /66R ka 2 set aur/.test(d), d);
  require('fs').rmSync(process.env.DATA_DIR, { recursive: true, force: true });
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.log('FAIL crashed', e); process.exit(1); });
