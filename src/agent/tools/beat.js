'use strict';
// "AAJ KA BEAT" (founder, 19 Oct; core/beatRoute): a field agent asks for the
// customers they visit today (or another day) and gets the same list as the
// 9 am message — with each customer's due read live.
const { tool } = require('langchain');
const { z } = require('zod');

const cfgOf = (config) => (config && config.configurable) || {};
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const todaysBeat = tool(
  async (input, config) => {
    const c = cfgOf(config);
    const beat = require('../../core/beatRoute');
    if (!beat.beatOf(c.phone)) return JSON.stringify({ sent: false, why: 'this number has no beat route set up — only Jaibir, Rajeev, Ashok and Bhupendra have one for now' });
    // Their "beat" opened the window and the kept list has just gone (core/beatRoute).
    if (!(input && (input.day || input.tomorrow)) && beat.sentJustNow(c.phone)) return JSON.stringify({ sent: true, note: 'Today\'s beat list was sent in this chat just now. Do not send it again; say nothing or one short line.' });
    const now = beat.today();
    const want = input && input.day ? DAYS.indexOf(String(input.day).toLowerCase().slice(0, 3)) : -1;
    const day = want >= 0 ? want : input && input.tomorrow ? (now.day + 1) % 7 : now.day;
    const label = day === now.day ? now.label : NAMES[day];
    const chunks = await beat.message(c.phone, { day, label });
    if (!chunks.length) return JSON.stringify({ sent: false, why: `no customers on the beat for ${NAMES[day]}` });
    for (const ch of chunks) {
      const id = await c.bot.transport.sendToChat(c.chatId, ch);
      if (c.bot.recordOutgoing) c.bot.recordOutgoing(c.chatId, id, ch);
    }
    return JSON.stringify({ sent: true, day: NAMES[day], messages: chunks.length, note: 'The beat list is already sent in this chat. Reply with one short line at most (or nothing) — never repeat the list.' });
  },
  {
    name: 'todays_beat',
    description: 'A field agent asks for their beat route — "aaj ka beat", "aaj kahan jana hai", "kal ka beat", "monday ka beat": the customers they visit that day, each with the due on the portal. Sends the list into this chat itself.',
    schema: z.object({
      day: z.string().optional().describe('A weekday (mon … sun) when they name one; leave out for today.'),
      tomorrow: z.boolean().optional().describe('true for "kal ka beat" (tomorrow).'),
    }),
  },
);

module.exports = { todaysBeat, TOOLS: [todaysBeat] };
