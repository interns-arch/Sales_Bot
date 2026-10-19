'use strict';
// NOTHING OF THE BACKEND REACHES A PERSON (founder, 15 Oct: "dont send anyone
// with code it is revelling backend code" — Prateek Sir got the portal's raw
// 502 error page, "<!DOCTYPE html> <!--[if lt IE 7]>…", after OK WA-MV8D51SN).
// Every message the bot sends passes through clean(): an error page, a
// request line ("Dealer Portal POST /users/customer/create -> HTTP 502"), a
// JSON blob or a stack trace becomes plain words. The plain reason inside a
// JSON answer ("detail": "Customer … has no Odoo state") is kept — that is
// what a person can act on.

const DOWN = 'Dealer Portal abhi jawab nahi de raha';

// '{"detail":"Order not created. …"}' -> 'Order not created. …'
function jsonWords(blob) {
  try {
    const o = JSON.parse(blob);
    const pick = (v) => (typeof v === 'string' ? v : Array.isArray(v) ? v.map((x) => (x && (x.msg || x.message)) || '').filter(Boolean).join('; ') : '');
    return pick(o && (o.detail || o.message || o.error || o.msg)) || '';
  } catch (_) {
    return null;
  }
}

function clean(text) {
  if (typeof text !== 'string' || !text) return text;
  let s = text;
  // "Dealer Portal POST /x/y -> HTTP 502 …": the method, path and code go.
  s = s.replace(/Dealer Portal (?:GET|POST|PUT|PATCH|DELETE) \S+ -> HTTP (\d{3})\s*/g, (_, code) => (Number(code) >= 500 ? DOWN + '. ' : 'Dealer Portal ne mana kiya — '));
  // A login that failed: who and the code go (16 Oct, live: "Dealer Portal login
  // failed (staff:jagdish_sales): HTTP 401" reached Arun Sir).
  s = s.replace(/Dealer Portal login failed\s*\([^)]*\)\s*:?\s*(?:HTTP\s*\d{3})?/gi, 'Dealer Portal login nahi ho paya');
  s = s.replace(/\s*\((?:staff|sales|admin|approver):[\w.-]+\)/g, '');
  // An HTML page: its markup goes, up to the first line of plain words after it.
  if (/<!DOCTYPE|<html[\s>]|<head[\s>]|<body[\s>]|<!--\[if/i.test(s)) {
    const out = [];
    let inPage = false;
    for (const line of s.split('\n')) {
      const at = line.search(/<!DOCTYPE|<html[\s>]|<head[\s>]|<body[\s>]|<!--\[if/i);
      if (!inPage && at >= 0) {
        inPage = true;
        const before = line.slice(0, at).trimEnd();
        out.push(before.includes(DOWN) ? before : (before ? before + ' ' : '') + DOWN + '.');
        continue;
      }
      if (inPage && /<[^>]*>|<!--|-->|^\s*$/.test(line)) continue;
      inPage = false;
      out.push(line);
    }
    s = out.join('\n');
  }
  // A JSON answer: its plain reason, or nothing.
  s = s.replace(/\{"[^{}]*?(?:\{[^{}]*\}[^{}]*?)*\}/g, (blob) => {
    const w = jsonWords(blob);
    return w === null ? blob : w;
  });
  // A JSON ANSWER CUT SHORT (19 Oct, live: a reason sliced at 200 characters
  // left '{"detail":{"message":"Customer credit control blocked…' half-open,
  // which the rule above cannot parse): its "message" / "detail" words, or
  // nothing — the rest of the line goes.
  s = s.replace(/\{\s*"[^\n]*/g, (blob) => {
    const m = blob.match(/"(?:message|detail|msg|error)"\s*:\s*"([^"]{3,200})"/);
    return m ? m[1] : '';
  });
  // ANYTHING ELSE OF THE BACKEND (founder, 17 Oct: "make sure our customer or
  // agents dont able to see the backend code" — the AI-down alert carried
  // 'HTTP 402 "prepayment credits are depleted"' and a link). Status codes,
  // error class names, network error codes, setting names and our own
  // servers' addresses go; the sentence around them stays.
  s = s
    .replace(/\s*\(?\bHTTP\s*\d{3}\b(?:\s*"[^"\n]{0,120}")?\)?/g, '')
    .replace(/["“]?prepayment credits are depleted["”]?/gi, '')
    .replace(/\b(?:TypeError|ReferenceError|SyntaxError|RangeError|UnhandledPromiseRejection\w*)\b:?[^\n]*/g, 'technical dikkat')
    .replace(/\b(?:ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EPIPE)\b|socket hang up|fetch failed/gi, 'connection nahi ho paya')
    .replace(/\b(?:CloudAPI|OAuthException)\b:?\s*/g, '')
    .replace(/\s*\(?\b(?:DEALER_PORTAL|DISCOUNT|ACCOUNT|ESCALATION|GEMINI|ODOO|CLOUD|PROCUREHUB|ADVANCE|ETA|SALES|ADMIN|DATA|SHARED|DASHBOARD|STAFF|FALLBACK|ON_ORDER|PURCHASE|PAYMENT|CREDIT)_[A-Z0-9_]+\b\)?/g, '')
    .replace(/https?:\/\/(?:localhost|127\.0\.0\.1|\d{1,3}(?:\.\d{1,3}){3})(?::\d+)?[^\s)]*/g, '')
    .replace(/\s*\b\d{1,3}(?:\.\d{1,3}){3}:\d{2,5}\b/g, '')
    .replace(/(connection nahi ho paya)(?:\s+connection nahi ho paya)+/g, '$1')
    .replace(/(technical dikkat)(?:\s+technical dikkat)+/g, '$1');
  // Stack traces and file paths.
  s = s
    .split('\n')
    .filter((l) => !/^\s+at\s.+\(?[\w./\\-]+:\d+:\d+\)?\s*$/.test(l))
    .join('\n')
    .replace(/(?:\/app|\/home\/\w+|[A-Z]:\\)[\w./\\-]+\.(?:js|ts|json)(?::\d+)*/g, '');
  return s.replace(/ — \s*$/m, '').replace(/[ \t]{2,}/g, ' ');
}

module.exports = { clean, DOWN };
