# How the code fits together

Node 24, `node:http` and the built-in `node:sqlite`. No framework and no build step: pages are rendered on the server, with a little plain JavaScript in the browser. Everything the site keeps is in `DATA_DIR`.

| Where | What |
|---|---|
| `server.js` | Starts `createApp().handler` on `PORT` |
| `lib/app.js` | Routes, security headers, the redirect to the main address, media access checks |
| `lib/admin.js` | `/admin` pages and APIs, and the backup API |
| `lib/entries.js` | **Every rule about who sees what** (below) |
| `lib/settings.js`, `lib/words.js`, `lib/content.js` | Everything about the person, the words that follow from a name and pronouns, the prompts and relationships |
| `lib/uploads.js`, `public/js/uploader.js` | Uploads in pieces that can be resumed, each checked with SHA-256 |
| `lib/media.js`, `lib/jobs.js` | Recognizing files, processing photos, video and voice, and a job queue in SQLite |
| `lib/book.js`, `lib/cover.js`, `public/js/book.js` | The book and its cover, laid out with Paged.js |
| `lib/archive.js`, `lib/epub.js`, `lib/exports.js`, `lib/zipstream.js` | The archive, the ebook and other downloads |
| `lib/ops.js`, `lib/offsite.js` | Backups, copies to a bucket, integrity checks, emails to owners |
| `lib/examples.js` | Nell Hartwood, the made-up example |
| `public/js/recorder.js` | Recording a voice memo in the browser, saved as it goes |
| `views/*.js` | Pages, as escaped tagged templates (`lib/html.js`) |

## Who sees what

- **Public** pages, the sitemap, the public book and the public archive show a memory when it's approved and its visibility is public.
- **The family room** and family exports show every approved memory.
- **The book** also needs the author's yes.
- **Photos, video and voice** show once they're processed and not hidden.
- **Moderators** can narrow what an author agreed to, never widen it.
- **Original files** still have their location data. Only moderators, backup tokens and the owner's originals export ever get them. Every other copy has its metadata removed.

## Words about the person

No page names anyone. Text in the code says `{first}`, `{them}` or `{their}`, and `settings.words()` fills them in. Sentences about the person are in the past tense, so `{was}` is the only verb that changes with the pronoun.

## Settings from the environment

`.env.example` lists them all.
