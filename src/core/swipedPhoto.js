'use strict';
// A SHORT MESSAGE SWIPED ONTO A PHOTO IS THAT PHOTO WITH THOSE WORDS (founder, 5 Dec, Anil Trading Impex: "he share
// image and then reply on image with pics but bot unable to read and understand"). Our person posted 16 part photos on
// 3 Dec and asked "kitni kitni qty"; two days later the customer swiped "5pc", "4pc", "10pc" … onto six of them. The
// bot saw six bare numbers, said "note kar liya" and then "sales team baat karegi".
//
// attach(w, m): a group text with a swipe target that is a photo (anyone's but our bot's own) becomes that photo with
// the text as its caption, so it goes the way a photo sent with "5pc" goes — the part read off the photo, the
// quantity from the words, answered part by part. Long text is left as it is (it says more than a caption).
// SWIPED_PHOTO=off turns it off.

const MAX_WORDS = 60;
const on = () => !/^(off|false|0|no)$/i.test(String(process.env.SWIPED_PHOTO || 'on').trim());

async function attach(w, m, whapi = require('../integrations/whapi')) {
  if (!on() || !w || !m || w.kind || w.reaction || w.collection || !w.quotedId || !w.sender) return false;
  const text = String(w.text || '').trim();
  if (!text || text.length > MAX_WORDS) return false;
  const photo = await whapi.swipedPhoto(w.quotedId).catch(() => null);
  if (!photo) return false;
  w.kind = 'image';
  w.media = photo;
  Object.assign(m, { hasMedia: true, mediaType: 'image', swipedPhoto: String(w.quotedId) });
  require('../store').log('whapi', `group ${w.group}: "${text.slice(0, 40)}" swiped onto a photo — read with that photo`);
  return true;
}

module.exports = { attach, MAX_WORDS };
