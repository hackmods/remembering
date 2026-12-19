'use strict';
/* ==========================================================================
   A made-up person and fourteen made-up memories, for showing people how the
   site works: on a local copy (scripts/seed-dev.js) and on a demo site.

   Nell Hartwood, Alder Bay and everyone here are fictional. Every memory's
   name ends in "(example)". 14 in all: 11 approved (2 featured, 1 family-only)
   and 3 waiting for a moderator, a few with illustration "photos" made here.

   A running server adds them only when EXAMPLES=1 and NOINDEX=1 are both set.
   Raising VERSION swaps the old set for the new one, once.
   ========================================================================== */

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { longId, hashToken, token } = require('./content');

const VERSION = 1;
const WHERE = "name LIKE '%(example)'";   // how an example is recognized

const PERSON = {
  display_name: 'Nell Hartwood', full_name: 'Eleanor Hartwood', short_name: 'Nell', pronouns: 'she',
  born: '1948-03-14', died: '2024-10-02', hometown: 'Alder Bay',
  tagline: 'Music teacher, beekeeper, and the reason half of Alder Bay can sing harmony.',
  about_md: `Nell Hartwood taught music at Alder Bay School for thirty-four years. She started the Thursday choir with six people and a borrowed piano, and it is still going.

When she retired she took up beekeeping, read every book the library had on it, and gave away more honey than she ever sold.

*Nell is a made-up person, here to show what this site looks like with someone's life in it.*`,
  timeline: [
    { year: '1948', text: 'Born in Alder Bay, the second of four.' },
    { year: '1972', text: 'Starts teaching music at Alder Bay School.' },
    { year: '1981', text: 'The Thursday choir meets for the first time. Six people come.' },
    { year: '2006', text: 'Retires, and buys two beehives the same week.' },
    { year: '2024', text: 'Dies at home on October 2, with her family around her.' }
  ],
  places: ['Alder Bay School', 'St. Brendan’s hall', 'The allotments', 'Alder Bay library']
};

const EXAMPLES = [
  { name: 'Marcus T. (example)', rel: 'student', prompt: 'first', year: 1988, place: 'Alder Bay School', featured: true, photo: 'piano',
    caption: 'The music room, as we left it.', alt: 'An upright piano under a window, with an empty stool in front of it.',
    body: "I was eleven and I'd been sent to her room for talking. She didn't ask what I'd done. She asked if I could hold a note, and then she played one and waited.\n\nI held it. She said, \"Well, that's the choir's problem solved,\" and that was the next seven years of my life." },
  { name: 'Priya S. (example)', rel: 'work', prompt: 'advice', year: 1999, place: 'Alder Bay School', featured: true,
    body: "My first week teaching, I told her I was terrified of getting it wrong. She said the children would forgive a wrong note long before they'd forgive a bored teacher.\n\nI have said that to every new teacher since." },
  { name: 'Kevin D. (example)', rel: 'neighbor', prompt: 'habit', year: 2012, place: 'The allotments',
    body: "She talked to the bees. Not in a sweet way. She briefed them. Weather, visitors, who was getting married. If you walked past at the right time you could catch up on the whole town." },
  { name: 'Lena R. (example)', rel: 'friend', prompt: 'free', year: 2009, photo: 'hives', place: 'The allotments',
    caption: 'The two hives, the first summer.', alt: 'Two white beehives on a green hillside under a pale sky.',
    body: "She rang me at seven in the morning to say the bees had swarmed into the postbox. By the time I got there she had a cardboard box, a bedsheet and an audience, and she was conducting all three." },
  { name: 'Ron B. (example)', rel: 'family', prompt: 'early', year: 1957,
    body: "I'm her little brother. Our mother kept a tin of buttons and Nell sorted them by the sound they made when you dropped them. She'd have been nine. I still can't hear a button fall without knowing which row it belongs in." },
  { name: 'Alicia W. (example)', rel: 'student', prompt: 'kind', year: 1994,
    body: "We couldn't afford the choir trip. She told my mother there was a fund for it. Years later I was on the school council and went looking for that fund, to give something back. There never was one." },
  { name: 'Tom H. (example)', rel: 'community', prompt: 'photo', year: 2016, photo: 'piano', place: 'St. Brendan’s hall',
    caption: 'Thursday, ten minutes before everyone arrived.', alt: 'An upright piano under a window, waiting for someone to play it.',
    body: "I took this while I was putting the chairs out. She always came early to warm the piano up. She said it was shy." },
  { name: 'Jordan P. (example)', rel: 'student', prompt: 'now', year: 2024,
    body: "Nell, I finally sang the solo. My voice cracked on the high part and I kept going, like you said to. Nobody minded. You were right about that too." },
  { name: 'Sam K. (example)', rel: 'community', prompt: 'kind', year: 2003, place: 'St. Brendan’s hall',
    body: "I was the caretaker at the hall. She learned my name the first night, and my children's names the second, and she never once left a chair for me to put away." },
  { name: 'Nadia F. (example)', rel: 'work', prompt: 'advice', year: 2001, photo: 'note',
    caption: 'The note she left on my desk.', alt: 'A handwritten note on a lined index card.',
    body: "After my worst lesson she left a card on my desk. It said: \"Tomorrow they get a new you, and you get a new them.\" I have it framed." },
  { name: 'Gail M. (example)', rel: 'friend', prompt: 'now', year: 2024, visibility: 'family',
    body: "For the family: thank you for sharing her with all of us. She talked about you every Thursday, and every story she told about home was a love letter, even the ones that sounded like complaints." },
  // Waiting in the moderators' queue.
  { name: 'Chris L. (example)', rel: 'neighbor', prompt: 'first', year: 2007, pending: true,
    body: "The day we moved in she came over with a jar of honey and a list of which neighbors were worth knowing. She'd put herself third." },
  { name: 'Dev R. (example)', rel: 'community', prompt: 'habit', year: 2018, pending: true,
    body: "She hummed the bass line of whatever was on the radio in the shop, never the tune. I asked her about it once. She said the tune had plenty of help." },
  { name: 'Morgan E. (example)', rel: 'student', prompt: 'kind', year: 1991, pending: true,
    body: "I didn't have anywhere quiet to practice, so she gave me a key to the music room. She told me it was a spare. It was hers. She'd been coming in by the window." }
];

// Illustrations that stand in for photos (shapes only, so no fonts are needed to draw them).
const PICTURES = {
  portrait: [1200, 1500, `<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#8d887f"/><stop offset="1" stop-color="#3b3833"/></linearGradient></defs>
    <rect width="1200" height="1500" fill="url(#g)"/><circle cx="600" cy="640" r="470" fill="#fff" opacity=".08"/>
    <path d="M150 1500c20-330 210-450 450-450s430 120 450 450z" fill="#23211e"/><path d="M470 1075l130 170 130-170-50-120H520z" fill="#b9b2a6"/>
    <path d="M330 640c-30-260 110-400 270-400s300 140 270 400c-10 130-50 210-90 270H420c-40-60-80-140-90-270z" fill="#e4dfd6"/>
    <ellipse cx="600" cy="680" rx="205" ry="265" fill="#c9c2b6"/><path d="M395 640c20-170 120-230 215-225 100 5 190 70 200 225-70-30-130-90-160-150-60 80-160 130-255 150z" fill="#eeeae2"/>`],
  piano: [1600, 1200, `<defs><linearGradient id="w" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#e9e3d6"/><stop offset="1" stop-color="#cfc7b7"/></linearGradient></defs>
    <rect width="1600" height="1200" fill="url(#w)"/><rect y="960" width="1600" height="240" fill="#8b755f"/>
    <rect x="560" y="90" width="480" height="330" fill="#f8f6ef" stroke="#a89c88" stroke-width="18"/><path d="M800 90v330M560 255h480" stroke="#a89c88" stroke-width="12"/>
    <rect x="330" y="480" width="940" height="520" rx="10" fill="#4a3527"/><rect x="300" y="460" width="1000" height="36" rx="8" fill="#35251a"/>
    <rect x="290" y="740" width="1020" height="66" fill="#35251a"/><rect x="340" y="728" width="920" height="34" fill="#f6f2e8"/>
    ${Array.from({ length: 35 }, (_, i) => `<rect x="${340 + i * 26.3}" y="728" width="2" height="34" fill="#998f7f"/>`).join('')}
    <rect x="620" y="540" width="360" height="150" fill="#5d4433"/><rect x="690" y="550" width="110" height="140" fill="#fbf8f1"/><rect x="806" y="550" width="110" height="140" fill="#fbf8f1"/>
    <rect x="660" y="900" width="280" height="40" rx="14" fill="#2b1e15"/><path d="M690 940v130M910 940v130" stroke="#2b1e15" stroke-width="20"/>`],
  hives: [1600, 1100, `<rect width="1600" height="1100" fill="#dfe6e4"/><circle cx="1260" cy="230" r="90" fill="#f7efd6"/><path d="M0 640c300-140 560-90 820-20s520 40 780-60v540H0z" fill="#8fa27a"/>
    <path d="M0 820c360-120 760-60 1600-30v310H0z" fill="#6f845c"/>
    ${[480, 900].map(x => `<g transform="translate(${x} 520)"><path d="M-20 0h260l-24-44H4z" fill="#b9b2a6"/><rect width="220" height="110" fill="#fbf8f1"/><rect y="114" width="220" height="110" fill="#f1ece0"/><rect y="228" width="220" height="90" fill="#fbf8f1"/><rect x="70" y="292" width="80" height="14" fill="#4a3d36"/><path d="M20 318v60M200 318v60" stroke="#7a6652" stroke-width="16"/></g>`).join('')}
    ${[[440, 470], [760, 430], [830, 600], [1180, 520], [700, 700], [1010, 420]].map(([x, y]) => `<ellipse cx="${x}" cy="${y}" rx="9" ry="6" fill="#4a3d36"/>`).join('')}`],
  note: [1200, 1500, `<rect width="1200" height="1500" fill="#cfc7ba"/><g transform="rotate(-3 600 750)"><rect x="170" y="260" width="860" height="980" fill="#fbf8f1"/>
    <rect x="170" y="330" width="860" height="5" fill="#c9776f" opacity=".6"/>${Array.from({ length: 12 }, (_, i) => `<rect x="170" y="${410 + i * 70}" width="860" height="3" fill="#9db3c8" opacity=".5"/>`).join('')}
    <path d="M250 395c40-30 70 20 110-5s60-25 95 5 70-20 110 0" stroke="#222" stroke-width="9" fill="none" stroke-linecap="round"/>
    <path d="M250 535c50-25 90 15 140-5s80-15 120 10" stroke="#222" stroke-width="9" fill="none" stroke-linecap="round"/>
    <path d="M250 675c35-30 75 10 115-10s55 5 90 0" stroke="#222" stroke-width="9" fill="none" stroke-linecap="round"/></g>`]
};

function picture(kind) {
  const sharp = require('sharp');
  const [w, h, body] = PICTURES[kind];
  return sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">${body}</svg>`)).jpeg({ quality: 82 }).toBuffer();
}

function has(db) { return db.prepare(`SELECT COUNT(*) AS n FROM entries WHERE ${WHERE}`).get().n > 0; }

// Takes every example (this set or an older one) off the site, files included.
function clear({ db, media }) {
  const ids = db.prepare(`SELECT id FROM entries WHERE ${WHERE}`).all().map(r => r.id);
  for (const id of ids) {
    for (const m of db.prepare('SELECT * FROM media WHERE entry_id = ?').all(id)) media.removeFiles(m);
    db.prepare('DELETE FROM media WHERE entry_id = ?').run(id);
    db.prepare('DELETE FROM revisions WHERE entry_id = ?').run(id);
    db.prepare('DELETE FROM entries WHERE id = ?').run(id);
  }
  return ids.length;
}

// Gives the site its made-up person, unless someone has already set it up.
function persona({ settings }) {
  if (settings.get('setup_done')) return false;
  for (const [k, v] of Object.entries(PERSON)) settings.set(k, v);
  settings.set('setup_done', true);
  return true;
}

// A drawn portrait for the made-up person, through the normal photo pipeline. Only when there isn't one.
async function portrait({ db, media, settings, jobs, dataDir }, opts) {
  if (settings.get('portrait_media') || settings.get('display_name') !== PERSON.display_name) return null;
  const buf = await picture('portrait');
  const draftId = longId(), id = longId();
  db.prepare("INSERT INTO drafts (id, token_hash, by_moderator, purpose, created_at) VALUES (?, ?, 'examples', 'portrait', ?)").run(draftId, hashToken(token()), Date.now());
  const md = adoptPicture({ media, dataDir }, buf, id, 'portrait', { draft_id: draftId, purpose: 'portrait' });
  settings.set('portrait_media', id);
  if (opts && opts.processNow) await media.process(id);
  else jobs.add(media.laneFor(md), 'media', { id });
  return id;
}

function adoptPicture({ media, dataDir }, buf, id, name, owner) {
  const tmp = path.join(dataDir, 'tmp', `example-${id}.jpg`);
  fs.mkdirSync(path.dirname(tmp), { recursive: true });
  fs.writeFileSync(tmp, buf);
  return media.adopt({ id, file: tmp, sniffed: { family: 'image', kind: 'photo', ext: 'jpg', mime: 'image/jpeg' },
    upload: { name: `example-${name}.jpg`, size: buf.length, source: 'upload' },
    sha256: crypto.createHash('sha256').update(buf).digest('hex'), owner });
}

// Adds the examples. opts.processNow: make the photo sizes before returning (the dev script, which
// exits afterwards); otherwise they're queued for the running server's jobs.
async function seed({ db, media, entries, jobs, dataDir }, opts) {
  opts = opts || {};
  const by = opts.by || 'examples';
  for (const x of EXAMPLES) {
    const draftId = longId();
    db.prepare('INSERT INTO drafts (id, token_hash, created_at) VALUES (?, ?, ?)').run(draftId, hashToken(token()), Date.now());
    let mediaId = null;
    if (x.photo) {
      const buf = await picture(x.photo);
      mediaId = longId();
      const md = adoptPicture({ media, dataDir }, buf, mediaId, x.photo, { draft_id: draftId, purpose: 'entry' });
      if (opts.processNow) await media.process(mediaId);
      else jobs.add(media.laneFor(md), 'media', { id: mediaId });
    }
    const out = entries.create({
      name: x.name, relationship: x.rel, prompt: x.prompt, body: x.body, year: x.year || '', place: x.place || '',
      visibility: x.visibility || 'public', book: true, rights: true
    }, { draft: db.prepare('SELECT * FROM drafts WHERE id = ?').get(draftId) });
    if (mediaId) db.prepare('UPDATE media SET caption = ?, alt = ? WHERE id = ?').run(x.caption || null, x.alt || null, mediaId);
    if (!x.pending) entries.moderate(out.entry.id, 'approve', by);
    if (x.featured) entries.moderate(out.entry.id, 'feature', by);
  }
  return EXAMPLES.length;
}

module.exports = { persona, portrait, seed, clear, has, WHERE, VERSION, COUNT: EXAMPLES.length };
