'use strict';
// THE OPEN WEB — for finding a part NUMBER, and nothing else.
//
// When a customer describes a part we cannot place — "Brezza 2019 ka cabin
// filter", a photo of a box with a worn label — the number often exists on
// Maruti's own site, on a parts catalogue, in a forum. Finding it there turns
// a question for Prateek sir into a portal lookup.
//
// THE WEB IS A LEAD, NEVER AN ANSWER.
//
// A price on a website is somebody else's price, in somebody else's city,
// possibly for a different market or a superseded part. Stock on a website is
// meaningless to us. So this tool returns part NUMBERS and source names, and
// the money is stripped out of what it returns before the model ever sees it
// — the rule is enforced here, in code, not asked for in the prompt. Whatever
// comes back still has to survive check_stock_and_price.
//
// Search grounding runs through Gemini with the key the bot already has, so
// there is no second vendor and no second bill.
const { tool } = require('langchain');
const { z } = require('zod');

const config = require('../../config');
const store = require('../../store');
const partish = require('../../core/partish');

// Three attempts, each asking differently, because the first phrasing is
// often the customer's own and the web does not speak it. The tool does all
// three by itself so the model cannot turn a miss into six slow retries.
const MAX_ATTEMPTS = 3;

// Boodmo lists most Indian-market OEM parts with the maker's own number
// (founder, 28 Sep: "check the product on boodmo"), so it is asked second -
// after the maker's own wording, before the open web.
function queriesFor(phrase, vehicle) {
  const what = String(phrase || '').trim();
  const car = String(vehicle || '').trim();
  const base = car ? car + ' ' + what : what;
  // A PART NUMBER we do not have exactly (core/partHunt): asked as a number,
  // of any maker — what the part is, the same number on Boodmo, and the
  // number that replaced it (a superseded number is the commonest reason a
  // genuine number is not on the portal).
  if (require('../../core/partHunt').isNumberQuery(what)) {
    return [
      `"${what}" auto part number${car ? ' ' + car : ''} — which part is it, and its current OEM part number`,
      `site:boodmo.com ${what} — the part on Boodmo, its name and OEM part number`,
      `${what} superseded by new part number replacement OEM India`,
    ];
  }
  // THE MAKER OF THEIR CAR, not always Maruti (QA review, 7 Oct): "creta
  // brake pad" was searched as a Maruti Suzuki part.
  // A MODEL CODE ("66r") is Maruti's, and the web is told what it is and what
  // the part is called (8 Oct, live: "genuine OEM part number for Disc plate
  // 66r original" — no maker, no meaning, and nothing came back).
  const words = require('../../core/partWords');
  const code = words.modelCodeIn(base);
  if (code) {
    const named = words.inCatalogueWords(base).replace(new RegExp('\\bm?' + code.slice(1) + '\\b', 'i'), '').replace(/\b(original|genuine|new)\b/gi, '').replace(/\s+/g, ' ').trim();
    return [
      `Maruti Suzuki genuine part number for ${named}, model code ${code} (the part number looks like XXXXX${code}XX)`,
      `site:boodmo.com Maruti ${named} ${code} — the part on Boodmo and its OEM part number`,
      `Maruti Suzuki ${named} ${code} OEM part number India`,
    ];
  }
  const maker = makerOf(base);
  return [
    (maker ? maker + ' genuine part number for ' : 'genuine OEM part number for ') + base,
    'site:boodmo.com ' + base + ' — the part on Boodmo and its OEM part number',
    base + ' OEM part number India',
  ];
}
const MAKER_OF = [
  [/\b(maruti|suzuki|swift|dzire|baleno|wagon\s?-?r|alto|celerio|ertiga|brezza|ciaz|eeco|ignis|s-?presso|fronx|xl6|ritz|zen|esteem|omni|gypsy|k10|jimny|grand\s*vitara)\b/i, 'Maruti Suzuki'],
  [/\b(hyundai|creta|i10|i20|verna|venue|santro|aura|xcent|eon|alcazar|exter|tucson|elantra)\b/i, 'Hyundai'],
  [/\b(tata|nexon|punch|altroz|tiago|tigor|harrier|safari|indica|indigo|zest|bolt)\b/i, 'Tata'],
  [/\b(mahindra|scorpio|bolero|xuv\d*|thar|marazzo|kuv|tuv)\b/i, 'Mahindra'],
  [/\b(kia|seltos|sonet|carens)\b/i, 'Kia'],
  [/\b(toyota|innova|fortuner|etios|glanza|camry|hyryder)\b/i, 'Toyota'],
  [/\b(honda|city|amaze|jazz|wr-?v|brio|civic)\b/i, 'Honda'],
  [/\b(renault|kwid|duster|triber|kiger)\b/i, 'Renault'],
  [/\b(ford|figo|ecosport|endeavour|aspire|freestyle)\b/i, 'Ford'],
  [/\b(volkswagen|vw|polo|vento|ameo|taigun|virtus)\b/i, 'Volkswagen'],
  [/\b(skoda|rapid|octavia|superb|kushaq|slavia)\b/i, 'Skoda'],
  [/\b(nissan|magnite|micra|sunny|terrano|kicks)\b/i, 'Nissan'],
  // Live, 3 Dec, INDO AUTOMOBILE: Chevrolet Cruze / Aveo / Optra parts went out for a Ford ask — no maker was seen.
  [/\b(chevrolet|chevy|general\s+motors|cruze|aveo|optra|tavera|captiva)\b/i, 'Chevrolet'],
];
function makerOf(text) {
  for (const [re, maker] of MAKER_OF) if (re.test(String(text || ''))) return maker;
  return null;
}

// A number AS OUR PORTAL STORES IT: capitals, no dashes or spaces.
// "16510-M68K00" on a website is 16510M68K00 on the portal.
function asStored(partNo) {
  return String(partNo || '').toUpperCase().replace(/[\s\-./]/g, '');
}

// MONEY GOES. PART NUMBERS AND SIZES STAY.
//
// The first version of this stripped anything that looked like a figure and
// ate part numbers doing it: "Rs.450 for part 13780M68P01" came out as
// "[price removed]M68P01", destroying the one thing the tool exists to find.
//
// So part numbers are masked out of the way FIRST, then money is removed,
// then they are put back. Sizes and years survive on purpose — "16 inch" and
// "2018 model" are how a customer identifies a part, and a bot that cannot
// repeat them cannot ask "the 16 inch one?".
const MONEY = [
  // a currency marker with a number after it
  /(?:₹|Rs\.?|INR|USD|\$)\s*[\d,]+(?:\.\d+)?/gi,
  // a number with a currency word after it
  /\b[\d,]+(?:\.\d+)?\s*(?:rupees|rs\.?|inr|dollars)\b/gi,
];

// "price is 450", "MRP: 799", "costs around 1,299" — the WORD is kept so the
// sentence still reads; only the figure goes.
// The gap is generous — "the price of this filter is 350" puts eighteen
// characters between the word and the figure — and it is safe to be generous
// because part numbers are already masked and cannot be swallowed by it.
const PRICED_WORD = /\b(price|cost|costs|mrp|rate|priced)\b([^.\n]{0,25}?)\b[\d,]+(?:\.\d+)?\b/gi;

// A part number, for masking: a token carrying BOTH a letter and a digit.
const PART_LIKE = /\b(?=[A-Za-z0-9\-/]*[A-Za-z])(?=[A-Za-z0-9\-/]*[0-9])[A-Za-z0-9][A-Za-z0-9\-/]{3,}\b/g;

// The placeholder has to be something no web page and none of the rules above
// can match, so it is wrapped in a control character rather than anything
// printable — a "[[0]]" style marker would itself be chewed up by the money
// rules.
//
// And it carries NO DIGITS. The obvious placeholder, MARK + the index, put a
// number back into the text: "Price is Rs.450 for part 13780M68P01" masked
// the part number to "\x01 0 \x01", and the priced-word rule then reached
// past "for part" and removed the mask itself, part number and all. So the
// index is written in letters, where no rule that hunts figures can find it.
const MARK = String.fromCharCode(1);
const UNMASK = new RegExp(MARK + '([a-j]+)' + MARK, 'g');
const inLetters = (n) => String(n).replace(/\d/g, (d) => String.fromCharCode(97 + Number(d)));
const fromLetters = (s) => Number(s.replace(/[a-j]/g, (c) => String(c.charCodeAt(0) - 97)));

function stripFigures(text) {
  const held = [];
  let masked = String(text || '').replace(PART_LIKE, (m) => {
    held.push(m);
    return MARK + inLetters(held.length - 1) + MARK;
  });

  for (const re of MONEY) masked = masked.replace(re, '[price removed]');
  masked = masked.replace(PRICED_WORD, (_m, word, gap) => word + gap + '[removed]');

  return masked.replace(UNMASK, (_m, i) => held[fromLetters(i)]);
}

// Part numbers out of free text. partish.isPartNumber is the same rule the
// rest of the bot uses to decide whether a token IS a part number, so a
// number this returns is one the portal can actually be asked about.
function partNumbersIn(text) {
  const out = [];
  const seen = new Set();
  for (const tok of String(text || '').match(/\b[A-Za-z0-9][A-Za-z0-9\-/]{4,}\b/g) || []) {
    const clean = tok.replace(/[.,;:]+$/, '');
    if (!partish.isPartNumber(clean)) continue;
    const k = clean.toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(asStored(clean));
    if (out.length >= 6) break;
  }
  return out;
}

// `image` ({ base64, mime }) goes with the question, so the model searches
// for what it SEES - the photo of a part with no number on it.
async function askGoogle(query, image, opts = {}) {
  const url =
    'https://generativelanguage.googleapis.com/v1beta/models/' +
    encodeURIComponent(config.agent.webSearchModel) +
    ':generateContent?key=' +
    encodeURIComponent(config.gemini.apiKey);

  const parts = [];
  if (image && image.base64) parts.push({ inline_data: { mime_type: image.mime || 'image/jpeg', data: image.base64 } });
  parts.push({
    text: opts.raw
      ? query
      : query +
        '\n\nAnswer with the manufacturer part number or numbers only, and say which variant each belongs to if they differ. ' +
        'Do not give any price. If you cannot find a part number, say exactly: NOT FOUND.',
  });

  const usage = require('../../core/llmUsage');
  const t0 = Date.now();
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts }],
        tools: [{ google_search: {} }],
        generationConfig: { temperature: 0 },
      }),
      signal: AbortSignal.timeout(config.agent.webSearchTimeoutMs),
    });
  } catch (e) {
    usage.record({ feature: 'web search', model: config.agent.webSearchModel, ms: Date.now() - t0, ok: false });
    throw e;
  }
  if (!res.ok) {
    usage.record({ feature: 'web search', model: config.agent.webSearchModel, ms: Date.now() - t0, ok: false });
    throw new Error('HTTP ' + res.status);
  }

  const j = await res.json();
  usage.record({ feature: image && image.base64 ? 'web search (photo)' : 'web search', model: config.agent.webSearchModel, ...usage.fromGemini(j), ms: Date.now() - t0 });
  const cand = (j.candidates || [])[0];
  if (!cand) return { text: '', sources: [] };
  const text = (cand.content && cand.content.parts ? cand.content.parts : []).map((p) => p.text || '').join('');
  const chunks = ((cand.groundingMetadata || {}).groundingChunks || []).slice(0, 4);
  const sources = chunks.map((c) => (c.web && (c.web.title || c.web.uri)) || '').filter(Boolean);
  return { text, sources };
}

// EVERY WEB NUMBER WITH A CONFIDENCE (founder, 6 Oct: "get the confident
// meter threshold above 90 then search it in dealer portal"). The model is
// asked for one line per number — what it is, how sure it is (0-100) and
// where it read it — and only a number at or above the threshold
// (config.parts.webMinConfidence, 90) is taken to the portal (core/partHunt).
const SCORED_FORMAT =
  '\n\nFor EACH part number you find, write one line exactly like this:\n' +
  'PART: <part number> | <what part, for which car and variant> | <confidence 0-100>% | <website you read it on>\n' +
  'Confidence is how sure you are that this exact number is the correct, current part for what was asked ' +
  '(the car, the year and the part all match, read on a reliable parts site or the maker\'s catalogue = 90 or more; ' +
  'a guess, a different variant or year, or a forum post = below 90). Do not give any price. ' +
  'If you cannot find a part number, write exactly: NOT FOUND.';

// "PART: 13780-M68P01 | Air filter, Swift 2018 petrol | 95% | boodmo.com"
// -> [{ partNo, name, confidence, source }]. A number written any other way
// carries confidence 0: it is a lead for a person, never an answer.
function scoredNumbers(text) {
  const out = [];
  const seen = new Set();
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = line.match(/PART\s*:\s*([^|]+?)\s*\|\s*([^|]*?)\s*\|\s*(\d{1,3})\s*%?\s*(?:\|\s*(.*))?$/i);
    if (!m) continue;
    const [no] = partNumbersIn(m[1]);
    if (!no || seen.has(no)) continue;
    seen.add(no);
    out.push({ partNo: no, name: m[2] || null, confidence: Math.min(100, Number(m[3])), source: (m[4] || '').trim() || null });
  }
  for (const no of partNumbersIn(String(text || '').replace(/^.*PART\s*:.*$/gim, ''))) {
    if (!seen.has(no)) {
      seen.add(no);
      out.push({ partNo: no, name: null, confidence: 0, source: null });
    }
  }
  return out;
}

async function askGoogleScored(query) {
  return askGoogle(query + SCORED_FORMAT, null, { raw: true });
}

const searchTheWeb = tool(
  async ({ description, vehicle }, cfg) => {
    const what = String(description || '').trim();
    // Counts as the bot's own search for the expert gate (core/partHunt):
    // web numbers are leads, not findings, until the portal knows them.
    const chatId = require('../context').contextFrom(cfg).chatId;
    const noteHunt = (leads) => require('../../core/partHunt').note(chatId, { phrase: what, status: 'nothing', webCandidates: leads || [], how: 'web' });
    if (!what) return JSON.stringify({ found: false, why: 'nothing to search for' });
    if (!config.gemini || !config.gemini.apiKey) {
      return JSON.stringify({ found: false, why: 'web search is not configured', askAPerson: true });
    }

    const tried = [];
    for (const query of queriesFor(what, vehicle).slice(0, MAX_ATTEMPTS)) {
      tried.push(query);
      let got = null;
      try {
        got = await askGoogle(query);
      } catch (e) {
        store.log('agent', 'web search failed: ' + String((e && e.message) || e).slice(0, 80));
        continue;
      }
      const safe = stripFigures(got.text);
      const candidates = partNumbersIn(safe);
      // NOT ONE LEAD: rephrasing will not conjure one (founder, 3 Oct: "if the
      // bot is not confident in first search it can skip the further
      // searches"). A failed CALL above is retried; an empty ANSWER is not.
      if (!candidates.length) break;

      noteHunt(candidates);
      store.log('agent', `web search "${what.slice(0, 40)}" -> ${candidates.join(', ')} (attempt ${tried.length})`);
      return JSON.stringify({
        found: true,
        // LEADS. Not answers. Each one still has to be confirmed by the
        // portal before a single word of it reaches the customer.
        candidatePartNumbers: candidates,
        // Money is already stripped, so there is no price in here to repeat.
        whatTheWebSaid: safe.slice(0, 400),
        sources: got.sources,
        attempts: tried.length,
        nextStep:
          'These are UNCONFIRMED leads from websites, not our stock. Call check_stock_and_price on them. ' +
          'Only a part the portal confirms may be mentioned to the customer, and only the portal price. ' +
          'If the portal does not recognise any of them, call ask_a_person.',
      });
    }

    noteHunt([]);
    store.log('agent', `web search "${what.slice(0, 40)}" found nothing in ${tried.length} attempt(s)`);
    return JSON.stringify({
      found: false,
      attempts: tried.length,
      why: 'nothing on the web gave a usable part number',
      askAPerson: true,
    });
  },
  {
    name: 'search_the_web',
    description:
      'Search the open web for a part NUMBER when our own sources have all failed. Use it after lookup_known_part, search_catalogue_index and search_portal_catalogue have each returned "none" — and before ask_a_person, so a colleague is only disturbed when the web cannot help either. ' +
      'Good for a part the customer can only describe ("Brezza 2019 ka cabin filter") or one read off a photo. It tries up to three different phrasings by itself, so call it ONCE and do not retry it. ' +
      'It returns candidate part numbers ONLY. It never returns a price, and there is never a price to repeat: whatever it finds is an unconfirmed lead from a website, possibly for another market or a superseded part. ' +
      'Always put the candidates through check_stock_and_price, and tell the customer only what the portal confirms.',
    schema: z.object({
      description: z.string().describe('what the customer is after, in their words or as read off their photo'),
      vehicle: z.string().optional().describe('the car and year if they mentioned one, e.g. "Swift 2018 petrol"'),
    }),
  },
);

// THE PHOTO OF A PART THE PORTAL DOES NOT KNOW (founder, 28 Sep: "when
// customer send photo of any product which bot not able to search on portal
// then it web search the product and try to find part no like we store / or
// check the product on boodmo").
//
// The photo itself goes to the search, not a description of it: a model
// looking at a wiper blade or a filter it cannot read a number off still
// knows what it is and, with the web, what it is sold as. Same rules as
// search_the_web - part numbers only, money stripped here, every one still to
// be confirmed by the portal.
function photoQueries(hint, vehicle) {
  const extra = [String(vehicle || '').trim(), String(hint || '').trim()].filter(Boolean).join(', ');
  const about = extra ? ' The customer says: ' + extra + '.' : '';
  return [
    'This is a photo of a car spare part sent by a customer in India.' + about +
      ' Identify the part (what it is, which car it fits, brand if visible) and find its OEM part number, looking on boodmo.com first.',
    'Find this car part on boodmo.com or the car maker\'s parts catalogue and give its OEM part number.' + about,
  ];
}

const identifyPartFromPhoto = tool(
  async ({ hint, vehicle }, cfg) => {
    const ctx = require('../context').contextFrom(cfg);
    const photo = ctx.chatId ? require('../incoming').heldPhoto(ctx.chatId) : null;
    if (!photo) return JSON.stringify({ found: false, why: 'there is no recent photo in this chat' });
    // THE SHOP PHOTO IS NOT A PART (1 Oct, live: Gupta Motor Parts' shop
    // fronts were searched for here and sent to the specialist as parts).
    const waiting = ctx.chatId ? require('../../core/customerCreate').waitingFor(ctx.chatId) : null;
    if (waiting && waiting.type === 'photo') {
      store.log('agent', `${ctx.chatId}: identify_part_from_photo refused — the account form is waiting for the shop photo`);
      return JSON.stringify({
        found: false,
        notAPart: true,
        why: 'The account form is waiting for a photo of the SHOP FRONT; this photo is that, not a part. Call account_form with action "answer" for it. Do not ask a person about it.',
      });
    }
    // OUR OWN WEBSITE FIRST (founder, 3 Oct: "fetch the Products Photograph
    // from website, so that Products are recognized Properly"). cartrends.in
    // has a photo of tens of thousands of our parts, each under OUR part
    // number - a far better first look than the open web, whose numbers may
    // be for another market. The photo is compared with those
    // (core/photoMatch); what comes back is a candidate the customer confirms
    // by seeing our photo of it, never an order.
    const ours = await require('../../core/photoMatch')
      .identify({ base64: photo.base64, mime: photo.mime, chatId: ctx.chatId, caption: hint, vehicle })
      .catch(() => null);
    if (ours && (ours.match || ours.candidates.length)) {
      const list = (ours.match ? [ours.match, ...ours.candidates.filter((c) => c.partNo !== ours.match.partNo)] : ours.candidates).slice(0, 6);
      // Counts as the bot's own search for the expert gate (core/partHunt).
      require('../../core/partHunt').note(ctx.chatId, { phrase: hint || 'photo', status: ours.match ? 'found' : 'options', candidates: list.map((c) => ({ partNo: c.partNo, name: c.name, how: 'our website photos' })) });
      store.log('agent', `${ctx.chatId}: photo matched on our website -> ${ours.match ? ours.match.partNo + ' (' + ours.sure + ')' : list.length + ' candidate(s)'}`);
      return JSON.stringify({
        found: true,
        source: 'our own website catalogue (cartrends.in) — the photo was compared with our product photos',
        whatThePartIs: ours.what || null,
        likely: ours.match ? { partNumber: ours.match.partNo, name: ours.match.name, fits: ours.match.vehicle, sure: ours.sure } : null,
        candidatePartNumbers: list.map((c) => c.partNo),
        candidates: list.map((c) => ({ partNumber: c.partNo, name: c.name, fits: c.vehicle })),
        nextStep: ours.match
          ? `It most likely is ${ours.match.partNo}, but that is NOT confirmed. Tell them ${ours.match.partNo} and its name and ask if it is the same part (send shopify_image only if they ask to see it). Only after they say yes, check_stock_and_price and go on as usual. If they say no, show the next candidate or ask_a_person (pass these as webCandidates).`
          : 'One of these may be it; none is confirmed. Do not ask them to choose: call ask_a_person with reason "ambiguous" and the two or three most likely as options — Prateek Sir picks (founder, 12 Oct); check_stock_and_price on his pick.',
      });
    }
    if (!config.gemini || !config.gemini.apiKey) {
      require('../../core/partHunt').note(ctx.chatId, { phrase: hint || 'photo', status: 'nothing' });
      return JSON.stringify({ found: false, why: 'web search is not configured', askAPerson: true });
    }
    let tries = 0;
    for (const query of photoQueries(hint, vehicle)) {
      tries++;
      let got = null;
      try {
        got = await askGoogle(query, photo);
      } catch (e) {
        store.log('agent', 'photo web search failed: ' + String((e && e.message) || e).slice(0, 80));
        continue;
      }
      const safe = stripFigures(got.text);
      const candidates = partNumbersIn(safe);
      if (!candidates.length) continue;
      // Web leads are not findings until the portal knows them: for the
      // expert gate this search found nothing of ours yet.
      require('../../core/partHunt').note(ctx.chatId, { phrase: hint || 'photo', status: 'nothing', webCandidates: candidates });
      store.log('agent', `photo web search -> ${candidates.join(', ')} (attempt ${tries}${got.sources.length ? ', ' + got.sources.slice(0, 2).join(' / ') : ''})`);
      return JSON.stringify({
        found: true,
        // In the portal's own form (no dashes, capitals).
        candidatePartNumbers: candidates,
        whatThePartIs: safe.slice(0, 300),
        sources: got.sources,
        nextStep:
          'UNCONFIRMED leads from the web for the part in the photo. Call check_stock_and_price on them. ' +
          'Only a part the portal confirms may be mentioned, at the portal price. If none is confirmed, call ask_a_person (the photo goes with it) and pass these as webCandidates.',
      });
    }
    store.log('agent', `photo web search found no part number in ${tries} attempt(s)`);
    require('../../core/partHunt').note(ctx.chatId, { phrase: hint || 'photo', status: 'nothing' });
    return JSON.stringify({ found: false, attempts: tries, why: 'the web did not give a part number for this photo', askAPerson: true });
  },
  {
    name: 'identify_part_from_photo',
    description:
      'Find the part number of the part in the customer\'s PHOTO by searching the web with the photo itself (Boodmo first, then the maker\'s catalogue). ' +
      'Use it when a photo shows a part but no part number can be read off it, or the numbers read off it are not on the portal - after our own lookups found nothing and before ask_a_person. Call it ONCE. ' +
      'It returns candidate part numbers in the portal\'s form and never a price; put them through check_stock_and_price and say only what the portal confirms.',
    schema: z.object({
      hint: z.string().optional().describe('anything the customer said about the photo, e.g. "iska rate" or "front wiper"'),
      vehicle: z.string().optional().describe('the car and year if known, e.g. "Swift 2018 petrol"'),
    }),
  },
);

// THE PRODUCT'S PHOTO, FROM OUR SHOPIFY STORE (founder, 3 Oct: "when we are
// displaying the product by the bot it should search the shopify for the
// image of that product (create a tool shopify_image) when we are showing
// product to the user it should give the image using this tool").
//
// Live from the store, a fresh token minted for every call
// (integrations/shopify). When the store has no photo of a part, or cannot be
// reached, our website copy (integrations/siteCatalog) is tried. A part whose
// photo already went to this chat in the last two hours is not sent again:
// a customer asking the price twice does not need the same picture twice.
const SHOWN_MS = 2 * 60 * 60 * 1000;

// ONLY WHEN ASKED (founder, 5 Oct: "i want bot send image only when it
// agent/customer ask for"). The portal lookups (check_stock_and_price,
// search_portal_catalogue, the sales desk) used to send each part's photo by
// themselves; now a photo goes only when the customer or agent asks to see it
// ("image", "photo bhejo", "pic dikhao") — shopify_image on the customer side,
// the desk's "image" on the staff side. AUTO_PRODUCT_PHOTOS=true brings the
// automatic photos back.
const autoPhotos = () => String(process.env.AUTO_PRODUCT_PHOTOS || '').trim().toLowerCase() === 'true';
const shownIn = new Map(); // chatId -> Map(partKey -> at)

// The photos of up to 3 parts, into this chat. Shared by the shopify_image
// tool and — NESTED, so it happens whether or not the model remembers — by the
// portal lookups themselves (check_stock_and_price, search_portal_catalogue):
// founder, 3 Oct, "when bot is searching for the product in dealer portal it
// should call the nested image checking tool and give the image along with
// product". Never throws. -> { shown, noImage, alreadyShown }
// `force`: asked for in so many words ("image do") — sent even if it went
// to this chat a minute ago.
async function sendProductImages(cfg, partNumbers, { force = false } = {}) {
  const ctx = require('../context').contextFrom(cfg);
  const bot = cfg && cfg.configurable && cfg.configurable.bot;
  if (!ctx.chatId || !bot || !bot.transport || !bot.transport.sendImage) {
    return { shown: [], noImage: [], alreadyShown: [], why: 'photos cannot be sent in this chat' };
  }
  const shopify = require('../../integrations/shopify');
  const siteCatalog = require('../../integrations/siteCatalog');
  const seen = shownIn.get(ctx.chatId) || new Map();
  shownIn.set(ctx.chatId, seen);
  const asked = [...new Set((partNumbers || []).map((p) => String(p || '').trim().toUpperCase()).filter(Boolean))].slice(0, 3);
  const alreadyShown = force ? [] : asked.filter((p) => Date.now() - (seen.get(shopify.key(p)) || 0) < SHOWN_MS);
  const want = asked.filter((p) => !alreadyShown.includes(p));

  let live = [];
  if (want.length && shopify.ready()) {
    try {
      live = await shopify.images(want);
    } catch (e) {
      store.log('agent', `${ctx.chatId}: Shopify image lookup failed: ${String((e && e.message) || e).slice(0, 100)}`);
    }
  }
  const shown = [];
  const noImage = [];
  const photoCount = {};
  for (const p of want) {
    // EVERY photo the store has of it (founder, 3 Oct: "it should give all
    // image in the shopify image tool"), featured first, up to ten. The first
    // carries the part number and title; the rest are numbered "2/4"…
    const hit = live.find((r) => r.found && shopify.key(r.partNo) === shopify.key(p));
    let photos = hit ? hit.photos : [];
    let title = hit ? `${p} — ${hit.title || ''}`.trim() : null;
    if (!photos.length) {
      // Not on the store: every photo our website copy has of it.
      const c = siteCatalog.byPart(p);
      const phs = c ? await siteCatalog.photos(c.partNo) : [];
      if (phs.length) {
        photos = phs;
        title = `${c.partNo} — ${c.name || ''}${c.vehicle ? ' (' + c.vehicle + ')' : ''}`.trim();
      }
    }
    if (!photos.length) {
      noImage.push(p);
      continue;
    }
    let sent = 0;
    for (let i = 0; i < photos.length; i++) {
      const n = photos.length;
      const caption = i === 0 ? (n > 1 ? `${title} (1/${n})` : title) : `${p} (${i + 1}/${n})`;
      try {
        await bot.transport.sendImage(ctx.chatId, photos[i].buffer, photos[i].mime, caption);
        sent++;
      } catch (e) {
        store.log('agent', `${ctx.chatId}: photo ${i + 1} of ${p} could not be sent: ${String((e && e.message) || e).slice(0, 80)}`);
      }
    }
    if (sent) {
      seen.set(shopify.key(p), Date.now());
      shown.push(p);
      photoCount[p] = sent;
    } else noImage.push(p);
  }
  store.log('agent', `${ctx.chatId}: product photos -> shown ${shown.map((p) => p + ' x' + photoCount[p]).join(', ') || '-'}${noImage.length ? '; no image for ' + noImage.join(', ') : ''}${alreadyShown.length ? '; already shown ' + alreadyShown.join(', ') : ''}`);
  return { shown, noImage, alreadyShown, photoCount };
}

const shopifyImage = tool(
  async ({ partNumbers }, cfg) => {
    // Asked for in so many words: sent even if it went here a minute ago.
    const { shown, noImage, alreadyShown, why } = await sendProductImages(cfg, partNumbers, { force: true });
    if (why) return JSON.stringify({ shown: [], why });
    return JSON.stringify({
      shown,
      noImage,
      alreadyShown,
      nextStep: shown.length
        ? 'The photo(s) are in the chat now, each captioned with its part number — do not describe the picture or say "photo bhej di"; just carry on with your reply. When the photo is to confirm a part recognised from their photo, ask in one short line if it is the same part, and add nothing to the cart until they say yes.'
        : 'No photo was sent. Carry on without one — never say a photo is coming.',
    });
  },
  {
    name: 'shopify_image',
    description:
      "Send the product photo of up to 3 of our part numbers into the chat, from our Shopify store (cartrends.in), each captioned with its part number. " +
      'Call this ONLY when the customer asks to see the part ("image", "photo bhejo", "pic dikhao", "kaisa dikhta hai") — never on your own with a price or a list. ' +
      'A part with no photo on the store is simply skipped, and one already shown in this chat recently is not sent again. Photos only — never a price.',
    schema: z.object({
      partNumbers: z.array(z.string()).min(1).max(3).describe('our part numbers, the ones you are showing, most relevant first'),
    }),
  },
);

module.exports = { searchTheWeb, identifyPartFromPhoto, shopifyImage, sendProductImages, autoPhotos, _internals: { stripFigures, partNumbersIn, queriesFor, photoQueries, asStored, askGoogle, askGoogleScored, scoredNumbers, makerOf } };
