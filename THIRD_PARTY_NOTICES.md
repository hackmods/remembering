# Third-party notices

Remembering is under the [MIT License](LICENSE). These files in the repository come from other projects and keep their own licences:

| What | Where | Licence |
|---|---|---|
| [Fraunces](https://github.com/undercasetype/Fraunces), packaged by Fontsource | `public/fonts/fraunces-*` | SIL Open Font License 1.1 ([text](public/fonts/LICENSE-fraunces.txt)) |
| [Atkinson Hyperlegible](https://www.brailleinstitute.org/freefont/), packaged by Fontsource | `public/fonts/atkinson-hyperlegible-*` | SIL Open Font License 1.1 ([text](public/fonts/LICENSE-atkinson-hyperlegible.txt)) |
| [Paged.js](https://pagedjs.org/) | `public/vendor/paged.polyfill.js` | MIT ([text](public/vendor/LICENSE-pagedjs.md)) |

`npm install` downloads the packages the server uses, each with its own licence: `sharp` (Apache-2.0; its prebuilt libvips is LGPL-3.0-or-later), `qrcode` (MIT) and `yazl` (MIT).

The Docker image also installs FFmpeg and libheif from Debian. They run as separate programs, under their own licences. If you pass the built image on to others, those licences apply to it.

The pictures in the example memories and the example portrait are drawn by `lib/examples.js` and are covered by this project's licence.
