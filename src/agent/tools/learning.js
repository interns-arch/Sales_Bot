'use strict';
// THE AGENTS LEARN (core/learning; founder, 10 Oct: "made changes that bot
// learn from there mistake and never do again ... if bot not understand the
// slang ask shubham maurya to tech the bot").
//
// Both agents: ask_teacher (a word they do not understand) and note_mistake
// (a mistake they were told about). The staff agent, when Shubham Maurya is
// writing: teach_bot, answer_learning_question, decide_lesson.
const { tool } = require('langchain');
const { z } = require('zod');
const learning = require('../../core/learning');

const cfgOf = (config) => (config && config.configurable) || {};
async function nameOf(phone) {
  try {
    const who = await require('../../core/staffDirectory').whoIs(phone);
    return (who && who.name) || null;
  } catch (_) {
    return null;
  }
}

const askTeacher = tool(
  async ({ term, stillAsk }, config) => {
    const c = cfgOf(config);
    const m = c.message || {};
    const r = await learning.askTeacher(c.bot, {
      term,
      stillAsk: Boolean(stillAsk),
      message: m.body || term,
      phone: c.phone,
      chatId: c.chatId,
      name: (await nameOf(c.phone)) || m.profileName || null,
    });
    if (r.known) return JSON.stringify({ known: true, meaning: r.known, note: 'already taught — use this meaning and answer now' });
    if (r.possiblySame)
      return JSON.stringify({
        possiblySame: r.possiblySame,
        note: 'words already taught that are close to it in meaning or spelling. If one is the same word, use its meaning and answer now. If none is, call ask_teacher again with stillAsk:true.',
      });
    return JSON.stringify({
      ...r,
      note: 'asked Shubham Maurya. Tell them in one short line you are checking this and will come back; do not guess the meaning. When he answers, they are told and their message is read again.',
    });
  },
  {
    name: 'ask_teacher',
    description:
      'A word, short form, slang or local-language phrase in their message that you do not understand and that is not in the learned words — ask Shubham Maurya what it means instead of guessing. Only for a word whose meaning you really cannot tell; never for a part number or a name.',
    schema: z.object({
      term: z.string().describe('the exact word or phrase as they wrote it'),
      stillAsk: z.boolean().optional().describe('true only after possiblySame came back and none of them is this word'),
    }),
  },
);

const noteMistake = tool(
  async ({ whatWentWrong, lesson }, config) => {
    const c = cfgOf(config);
    const r = await learning.proposeLesson(c.bot, { lesson, what: whatWentWrong, phone: c.phone, name: await nameOf(c.phone) });
    return JSON.stringify({ ...r, note: 'the lesson went to Shubham Maurya for approval. Now fix the mistake for them.' });
  },
  {
    name: 'note_mistake',
    description:
      'You got something wrong — they told you ("galat", "ye nahi kaha tha", "wrong customer"), or you can see your earlier reply was wrong. Record what went wrong and ONE general lesson that would have prevented it ("When an approver asks for pending approvals, list them with pending_approvals; never search it as a customer name"). It goes to Shubham Maurya; once he approves, it is followed on every message. Then fix the mistake.',
    schema: z.object({
      whatWentWrong: z.string().describe('what happened, in one line, with their words'),
      lesson: z.string().describe('one general rule for next time — not about this one customer'),
    }),
  },
);

const onlyTeacher = (c) => (learning.isTeacher(c.phone) ? null : JSON.stringify({ error: 'only Shubham Maurya teaches the bot' }));

const teachBot = tool(
  async ({ term, meaning, lesson, forget, partNumbers, notAPart }, config) => {
    const c = cfgOf(config);
    const no = onlyTeacher(c);
    if (no) return no;
    const out = {};
    if (forget) out.forgotten = learning.forget(forget);
    // A PART TAUGHT BY ITS WORDS goes where the part search looks (founder,
    // 13 Oct: "if shubham maurya teach bot then why it not learn" — "abro oil
    // treatment = OT511300ML32, OT511B50ML72TIN" was kept only as a word,
    // so the search never found it): the phrase memory, by words and by
    // meaning, the first part leading.
    const nums = (partNumbers || []).map((p) => String(p).trim().toUpperCase()).filter(Boolean);
    if (term && nums.length) {
      const knowledge = require('../../core/knowledge');
      knowledge.learnAlias(term, nums[0], 'taught');
      for (const p of nums) require('../../core/parts').rememberPhrase({ phrase: term, partNo: p, partName: null, source: 'taught' }).catch(() => {});
      out.part = { term, partNumbers: nums, note: `the part search now finds ${nums.join(", ")} for "${term}"` };
    }
    // "NOT A PART / WE DO NOT HAVE IT" — the search stops, nobody is asked again.
    if (term && notAPart) {
      require('../../core/knowledge').markNotCarried(term, 'taught');
      out.notCarried = { term, note: `"${term}" is marked as not a part we carry — no search, no question to Prateek Sir` };
    }
    if (term && meaning && !nums.length && !notAPart) {
      const open = learning.openAsks().find((a) => a.term.toLowerCase() === String(term).toLowerCase());
      out.word = open ? await learning.answerAsk(c.bot, open.id, meaning, learning.teacher().name) : { term, meaning: learning.teachSlang(term, meaning, learning.teacher().name).meaning };
    }
    if (lesson) out.lesson = learning.addLesson({ lesson, what: 'taught directly', by: learning.teacher().name, status: 'approved' });
    return JSON.stringify(out);
  },
  {
    name: 'teach_bot',
    description:
      'Shubham Maurya teaching the bot: what words MEAN as PART NUMBERS (term + partNumbers: "abro oil treatment" = OT511300ML32, OT511B50ML72TIN — the part search finds them from then on), that something is NOT A PART we carry (term + notAPart: "CTWBSI26P-23inch ye part nahi hota"), a slang word and its meaning (term + meaning: "pakka bill matlab GST invoice"), a rule to always follow (lesson), or a word to forget. Never store his instruction itself ("bot ko learn karwa do") as a word. Kept for good and used for everyone.',
    schema: z.object({
      term: z.string().optional(),
      meaning: z.string().optional(),
      lesson: z.string().optional(),
      forget: z.string().optional().describe('a learned word to remove'),
      partNumbers: z.array(z.string()).optional().describe('the part number(s) these words mean, the main one first'),
      notAPart: z.boolean().optional().describe('true when he says it is not a part / we do not have it'),
    }),
  },
);

const answerQuestion = tool(
  async ({ questionId, meaning }, config) => {
    const c = cfgOf(config);
    const no = onlyTeacher(c);
    if (no) return no;
    const r = await learning.answerAsk(c.bot, questionId, meaning, learning.teacher().name);
    return JSON.stringify(r);
  },
  {
    name: 'answer_learning_question',
    description:
      "Shubham Maurya's answer to a word the bot asked him about (LRN-…): which question (its LRN id, or the word itself) and the meaning he gave. The people who used it are told and their message is answered again.",
    schema: z.object({ questionId: z.string().describe('LRN-… or the word'), meaning: z.string() }),
  },
);

const decideLesson = tool(
  async ({ lessonId, approve, editedLesson }, config) => {
    const c = cfgOf(config);
    const no = onlyTeacher(c);
    if (no) return no;
    return JSON.stringify(learning.decideLesson(lessonId, approve, learning.teacher().name, editedLesson || null));
  },
  {
    name: 'decide_lesson',
    description: 'Shubham Maurya approving or rejecting a lesson the bot proposed after a mistake (LSN-…). He may reword it: editedLesson.',
    schema: z.object({ lessonId: z.string(), approve: z.boolean(), editedLesson: z.string().optional() }),
  },
);

const LEARN_TOOLS = [askTeacher, noteMistake];
const TEACHER_TOOLS = [teachBot, answerQuestion, decideLesson];

const LEARNING_PROMPT = `

LEARNING — YOU NEVER GUESS AND YOU NEVER REPEAT A MISTAKE.
- A message may start with [Learned: …]: words the bot has been taught and lessons from past mistakes. Use those meanings and always follow those lessons.
- A word, short form, slang or local-language phrase you cannot understand: ask_teacher with it, and tell them in one line you are checking and will come back. Never guess what it means.
- They tell you that you got it wrong, or you see your earlier reply was wrong: say sorry in a few words, note_mistake with what went wrong and one general lesson, then put it right.`;

module.exports = { LEARN_TOOLS, TEACHER_TOOLS, LEARNING_PROMPT, askTeacher, noteMistake, teachBot, answerQuestion, decideLesson };
