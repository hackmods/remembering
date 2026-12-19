# Working on this repo

Sites made with this are for real people whose friends and family are grieving. Keep it warm, plain-spoken and
reliable; never add a step, checkbox or warning that makes sharing harder without a real reason.

- Node 24, CommonJS, `node:http`, `node:sqlite`. No framework, no build step. Pages are escaped tagged templates
  (`lib/html.js`): interpolate with `html\`\``, use `raw()` only for markup you built.
- **Who sees what lives in `lib/entries.js` only** (`scopeWhere`, `mediaWhere`). Never write a query that shows
  memories or media anywhere else without going through it. Moderators may narrow consent, never widen it.
- **No page names a person or assumes a pronoun.** Use `settings.words()`, or `{first}` / `{them}` / `{their}` in default
  text. Read prompts and relationships through `settings`. Examples and tests use Nell Hartwood, who is made up.
- Dates and numbers use `LOCALE` from `lib/locale.js`.
- Original uploads keep their GPS: they are served only to moderators, backup tokens, and the owner's originals
  export. Everything else uses the processed copies (metadata stripped).
- `tx()` must not be given an async function (one shared connection).
- A script that runs beside a live server must not call `createApp()`: it puts running jobs back in the queue.
- Every non-GET JSON API needs the `X-Memorial: 1` header (CSRF); HTML form posts check `sameSite()`.
- Tests: `npm test`. Syntax: `npm run check`. Dev server: `npm run dev` (+ `node scripts/seed-dev.js`).
  Accessibility: `npm run a11y`, with the dev server running.
- Look: quiet and plain, like a memorial card. No emoji as decoration, no glow, no movement for its own sake.
- Don't scrape or download anything from social networks; tributes come in through "Add a memory" with the author's OK.
