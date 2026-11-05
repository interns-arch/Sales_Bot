'use strict';
// TASKS, MODULE 3 (founder, 3 Nov): each enquiry, quotation, order or payment in a conversation is
// a task of its own, so "Projector wala" goes with the Honda City headlight and a Swift bumper does
// not. In shadow: it writes down which task each message belongs to, and nothing acts on that.
//
// One message, one of three answers, by rule:
//   attach - it belongs to this task, and the rule that says so is kept;
//   new    - it starts one;
//   ask    - it could be more than one, and which is not known: "ye wala book kar do" with two open
//            is never guessed. The tasks it could be are kept, for the question.
// Or none, when it is no task's business. What a person said stays attributed: each fact keeps its
// message, sender and time. A stage here is what WE SAID, from our own messages. Whether an order is
// really on the portal is for Module 7, and stays a question until then.
// A task is not closed by time (keep open work). Only what was said moves it.
const FACTS_MAX = 30;
const RECENT_MS = 12 * 60 * 60 * 1000;
const ALBUM_MS = 3 * 60 * 1000;
const OUR_REF = /\b(PAY|CHQ|DSC|DSB|CNR|MRP|REQ|WA)-[A-Z0-9-]+\b/i;
const NOT_PART = /^(PAY|CHQ|DSC|DSB|ORD|INQ|ENQ|REQ|CNR|MRP|WA)-/i;
// A quantity with no space is no part number (4 Nov, live: "12PCS", "LTR-2" were searched).
const QUANTITY = /^(\d+-?(pcs?|pise|nos?|sets?|ltrs?|peti)|(pcs?|nos?|sets?|ltrs?)-?\d+)$/i;
const notAPart = (w) => NOT_PART.test(w) || QUANTITY.test(w);
const POINTS_BACK = /\b(ye|yeh|yahi|wahi|woh|wo|iska|iski|iske|isko|isi|uska|uski|uske|usko|same|this|that)\b(\s+(wala|wali|one|part|hi))?/i;
const ORDER_WORDS = /\b(book|punch|order|bill|bhej|de\s*do|lga|laga|kar\s*do|dgye)\b/i;

const NOUNS = ['head lamp', 'tail lamp', 'fog lamp', 'lamp', 'bumper', 'bonnet', 'hood', 'fender', 'mirror', 'glass', 'absorber', 'muffler', 'back door', 'door', 'horn', 'radiator', 'bulb', 'clutch plate', 'pressure plate', 'clutch set', 'clutch cable', 'clutch', 'pad', 'brake', 'shoe', 'disc', 'belt', 'seal', 'coolant', 'alloy wheel', 'wheel', 'cabin filter', 'air filter', 'oil filter', 'filter', 'engine oil', 'gear oil', 'oil', 'grease', 'wiper', 'mounting', 'bracket', 'hose', 'pipe', 'pump', 'fuel pump', 'bearing', 'link', 'tie rod', 'rack', 'steering', 'axle', 'starter', 'alternator', 'battery', 'sensor', 'coil', 'spark plug', 'plug', 'garnish', 'grill', 'grille', 'lining', 'cable', 'motor', 'shocker', 'parcel shelf', 'spring', 'bush', 'gasket', 'piston', 'compressor', 'condenser'];

function hints() {
  const partish = require('../partish');
  const partWords = require('../partWords');
  return { partish, partWords };
}

// The part numbers in their words. Our own reference numbers are not parts.
function partsIn(text) {
  const { partish } = hints();
  const out = String(text || '')
    .split(/[\s,;:()]+/)
    .map((w) => w.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, ''))
    .filter((w) => /[A-Za-z]/.test(w) && /\d/.test(w) && !notAPart(w) && partish.isPartNumber(w))
    .map((w) => w.toUpperCase());
  return [...new Set(out)];
}

// The thing named, in the catalogue's words: "headlight" and "head lamp" are one.
function nounIn(text) {
  const { partWords } = hints();
  const said = ' ' + partWords.inCatalogueWords(String(text || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ')) + ' ';
  return NOUNS.slice().sort((a, b) => b.length - a.length).find((n) => said.includes(' ' + n + ' ') || said.includes(' ' + n + 's ')) || null;
}
function carIn(text) {
  const { partish } = hints();
  const found = String(text || '').toLowerCase().replace(/[^a-z0-9\s.-]/g, ' ').split(/\s+/).filter((w) => w && partish.isCarWord(w) && !partish.isMaker(w));
  return found.length ? found.join(' ') : null;
}
const NOISE = /\b(chahiye|chaiye|required|need|please|plz|pls|ka|ki|ke|hai|bhi|aur|bhejo|dena|sir|ji)\b/gi;
const subjectOf = (text) => String(text || '').replace(NOISE, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);

const sameStem = (a, b) => {
  const { stemOf } = require('../partFamily');
  const x = stemOf(a);
  return Boolean(x) && x === stemOf(b);
};
const holdsPart = (task, part) => task.parts.some((p) => p === part || sameStem(p, part));

// ------------------------------------------------------------- which task

function kindFor(parts, insight) {
  if (parts.length > 1) return 'multi_part';
  return insight.intent === 'quotation' ? 'quotation' : 'part_enquiry';
}

// -> { decision: attach | new | ask | none, task?, candidates?, how, create? }
function place(row, insight, { open, quotedTask, pendingTask, own }) {
  const none = (how) => ({ decision: 'none', how });
  const attach = (task, how) => ({ decision: 'attach', task, how });
  const create = (fields, how) => ({ decision: 'new', how, create: fields });
  const said = String(row.text || '').trim();
  const recent = open.filter((t) => t.status === 'open' && row.at - t.last_at < RECENT_MS && (!row.customer_id || !t.customer_id || row.customer_id === t.customer_id));

  // 1. A quote says which. An enquiry to a person is still on that task.
  if (quotedTask) return attach(quotedTask, 'swiped on a message of this task');

  // 2. A decision on one of our numbers is its own task, one per number.
  const ref = (said.match(OUR_REF) || [])[0];
  if (ref) {
    const up = ref.toUpperCase();
    const hit = open.find((t) => t.ref === up);
    return hit ? attach(hit, 'the same reference number') : create({ kind: 'approval', ref: up, subject: up }, 'a reference number of ours');
  }
  if (own) return none('our own group: no customer enquiry here');

  // 3. A confirmation goes to the task our question was about.
  if (insight.answers_pending && pendingTask) return attach(pendingTask, 'answers our question on this task');
  if (['reaction', 'deleted'].includes(row.kind)) return none('a reaction or a deletion');
  if (insight.intent === 'confirmation') return recent.length === 1 ? attach(recent[0], 'one task open') : none('a yes or no with no question on a task');

  // A payment first: a bank reference looks like a part number (Sea Hawk: CMS3072646780381).
  if (insight.intent === 'payment') {
    const hit = recent.find((t) => t.kind === 'payment');
    return hit ? attach(hit, 'the open payment') : create({ kind: 'payment', subject: subjectOf(said) }, 'a payment');
  }

  // 4. Part numbers: the task that holds them, else a new one. Never added to another part's task.
  const parts = row.is_caption && !partsIn(said).length ? [] : partsIn(said);
  if (parts.length) {
    const hits = [...new Set(parts.map((p) => recent.find((t) => holdsPart(t, p))).filter(Boolean))];
    if (hits.length === 1 && parts.every((p) => holdsPart(hits[0], p))) return attach(hits[0], 'holds this part number');
    return create({ kind: kindFor(parts, insight), parts, subject: subjectOf(said) }, 'a part number on no open task');
  }

  // 5. A part in words: the same thing on the same car is this task. Another is another.
  const noun = nounIn(said);
  if (noun && !row.is_caption) {
    const car = carIn(said);
    const same = recent.filter((t) => t.noun === noun && (!car || !t.vehicle || t.vehicle === car));
    if (same.length === 1) return attach(same[0], 'the same part, same car');
    if (same.length > 1) return { decision: 'ask', how: 'names a part on more than one task', candidates: same };
    return create({ kind: kindFor([], insight), noun, vehicle: car, subject: subjectOf(said) }, 'a part on no open task');
  }

  // 6. A photo is an enquiry we cannot read here. An album is one.
  if (row.kind === 'image' && insight.sender_role === 'customer') {
    const album = recent.find((t) => t.kind === 'photo' && row.at - t.last_at < ALBUM_MS && t.owner_phone === row.sender_phone);
    return album ? attach(album, 'the same album') : create({ kind: 'photo', subject: said ? `photo: ${said}` : 'photo' }, 'a photo from a customer');
  }
  if (row.kind !== 'text') return none('an attachment with nothing to go on');

  // 7. A complaint is a task of its own, one open at a time.
  if (insight.intent === 'complaint') {
    const hit = recent.find((t) => t.kind === 'complaint');
    return hit ? attach(hit, 'the open complaint') : create({ kind: 'complaint', subject: subjectOf(said) }, 'a complaint');
  }

  if (insight.needs_response === 'no' && insight.sender_role === 'customer' && !recent.length) return none('not for us, nothing open');
  const short = said.split(/\s+/).length <= 6;
  const pointing = POINTS_BACK.test(said) || (insight.intent === 'order' && ORDER_WORDS.test(said)) || insight.intent === 'order_status' || insight.intent === 'cancellation' || insight.intent === 'availability' || insight.intent === 'quotation';

  // 8. Pointing back or a short word about something: only if it can be only one.
  if (pointing || short) {
    if (['general'].includes(insight.intent) && !pointing && insight.continuation === 'new') return none('nothing to attach it to');
    if (!recent.length) return none('nothing open');
    if (recent.length === 1) return attach(recent[0], 'one task open');
    // "Honda City projector wala": the car they name, when only one task is on it.
    const car = carIn(said);
    const onCar = car ? recent.filter((t) => t.vehicle === car) : [];
    if (onCar.length === 1) return attach(onCar[0], 'the one task on this car');
    // "Projector wala" straight after a question on one task answers that task.
    if (!pointing && recent[0].asked && recent[0].asked.at >= recent.slice(1).reduce((m, t) => Math.max(m, t.last_at), 0)) return attach(recent[0], 'answers the question just asked on this task');
    if (pointing) return { decision: 'ask', how: 'could be any of the open tasks', candidates: recent };
    return none('a short word with several tasks open: left alone');
  }
  return none('no task named');
}

// ------------------------------------------------------------- what a task holds

// Only what we said. Nothing here says it happened: Module 7 reads the portal.
const STAGE_WORDS = [
  [/draft so|naya draft/i, 'draft_said'],
  [/order punch aur confirm|\border \d+\s*[·-]\s*so\b/i, 'punched_said'],
  [/advance mein book|advance order ho gaya/i, 'advance_said'],
  [/final check|approval ke liye bhej|sent for loss/i, 'approval_said'],
  [/\bbaaki\b|pay kijiye|balance pending|pay karna/i, 'payment_asked'],
  [/\bbill\b.*\border\b|aapka bill/i, 'billed_said'],
  [/\bcart\b/i, 'cart_said'],
];
const orderRefIn = (text) => (String(text || '').match(/\bOrder\s+(\d{3,})\b/i) || [])[1] || null;
const asksSomething = (text) => /\?\s*(\(.*\))?\s*$|\((haan|yes)\s*\/\s*(nahi|no)\)\s*$/i.test(String(text || ''));

function update(task, row) {
  const out = { ...task, last_at: Math.max(task.last_at, row.at), message_count: task.message_count + 1 };
  const by = row.sender_name || (row.dir === 'out' ? (row.sender_kind === 'admin' ? 'Admin' : 'Bot') : row.sender_phone) || 'Someone';
  out.facts = [...task.facts, { text: row.text.slice(0, 200) || `[${row.kind}]`, msgId: row.msg_id || row.msg_key, by, at: row.at }].slice(-FACTS_MAX);
  // A bank reference on a payment looks like a part number (Module 10; live: Sea Hawk).
  if (row.dir === 'in' && !['payment', 'approval', 'complaint'].includes(task.kind)) {
    const fresh = partsIn(row.text).filter((p) => !task.parts.includes(p));
    if (fresh.length) out.parts = [...task.parts, ...fresh];
  }
  if (row.dir === 'out' || row.sender_kind === 'staff' || row.sender_kind === 'admin') {
    if (row.delivery !== 'failed') out.asked = asksSomething(row.text) ? { msgId: row.msg_id || row.msg_key, at: row.at, text: row.text.slice(0, 200) } : null;
  } else {
    out.asked = null;
  }
  if (row.dir === 'out' && row.delivery !== 'failed') {
    const hit = STAGE_WORDS.find(([re]) => re.test(row.text));
    if (hit) out.stage = hit[1];
    const ref = orderRefIn(row.text);
    if (ref) out.order_ref = ref;
  }
  return out;
}

async function record(r, row, placed, thread) {
  let task = placed.task || null;
  if (placed.decision === 'new') {
    task = await r.createTask({
      chat_key: row.chat_key,
      thread_id: thread.id,
      customer_id: row.customer_id,
      owner_phone: row.dir === 'in' ? row.sender_phone : null,
      kind: placed.create.kind,
      subject: placed.create.subject || null,
      vehicle: placed.create.vehicle || null,
      noun: placed.create.noun || null,
      parts: placed.create.parts || [],
      ref: placed.create.ref || null,
      created_at: row.at,
    });
  }
  if (task) await r.saveTask(update(task, row));
  await r.insertTaskLink({ msg_key: row.msg_key, task_id: task ? task.id : null, chat_key: row.chat_key, at: row.at, decision: placed.decision, how: placed.how, candidates: (placed.candidates || []).map((t) => t.id) });
  return task;
}

// An incoming message.
async function assign(r, row, insight, thread, own) {
  const open = await r.openTasks(row.chat_key, 30);
  const quotedTask = row.quoted_id ? await r.taskOfMessage(row.chat_key, row.quoted_id) : null;
  const pendingTask = insight.answers_msg_id ? await r.taskOfMessage(row.chat_key, insight.answers_msg_id) : null;
  return record(r, row, place(row, insight, { open, quotedTask, pendingTask, own }), thread);
}

// One of ours: to the task it quotes, or the one whose parts it names, or the only one open in its
// conversation. Otherwise to none: a notice is not a part of an enquiry.
async function link(r, row, thread) {
  const quotedTask = row.quoted_id ? await r.taskOfMessage(row.chat_key, row.quoted_id) : null;
  const open = (await r.openTasks(row.chat_key, 30)).filter((t) => t.status === 'open' && row.at - t.last_at < RECENT_MS);
  if (quotedTask) return record(r, row, { decision: 'attach', task: quotedTask, how: 'quotes a message of this task' }, thread);
  const parts = partsIn(row.text);
  const named = parts.length ? open.filter((t) => parts.some((p) => holdsPart(t, p))) : [];
  if (named.length === 1) return record(r, row, { decision: 'attach', task: named[0], how: 'names a part of this task' }, thread);
  // An answer follows what they said. A notice later, after our own last word, is on no task.
  const here = open.filter((t) => t.thread_id === thread.id);
  const lastWasTheirs = (t) => {
    const last = t.facts[t.facts.length - 1];
    return Boolean(last) && last.by !== 'Bot' && last.by !== 'Admin';
  };
  if (!parts.length && here.length === 1 && lastWasTheirs(here[0])) return record(r, row, { decision: 'attach', task: here[0], how: 'the one task in this conversation, answering them' }, thread);
  return record(r, row, { decision: 'none', how: named.length > 1 ? 'names parts of several tasks' : 'no one task' }, thread);
}

module.exports = { notAPart, assign, link, place, update, partsIn, nounIn, carIn, OUR_REF, STAGE_WORDS };
