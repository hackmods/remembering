# Contributing

Thank you for helping. The people who use these sites are grieving, and many of them aren't comfortable with computers. That decides most questions here.

## Before you start

For anything bigger than a fix, please open an issue first, so we can agree it fits. Good fits make sharing easier, make memories safer or make the site clearer. Extra steps, accounts, social features, trackers and outside scripts don't fit.

## Working on it

```bash
npm install
npm run dev                  # http://localhost:3000
node scripts/seed-dev.js     # an example person and memories
npm test
npm run check
npm run a11y                 # with the dev server running; needs Edge or Chrome
```

[How the code fits together](docs/architecture.md) is a good first read, and [AGENTS.md](AGENTS.md) has the short list of rules, for people and for coding assistants.

## Pull requests

- Keep each one to a single change, and say what it's like before and after. Add a screenshot if a page looks different.
- Add a test for anything that could break quietly, above all who can see what.
- Write for someone reading on a phone on a bad day: short, plain and kind.
- Never use a real person's memories, photos or names in code, tests or screenshots. Use Nell Hartwood, or make someone up.

Please be kind and patient with each other. Maintainers will remove comments that aren't, and block people who keep at it.

By contributing, you agree that your work is under the [MIT License](LICENSE).
