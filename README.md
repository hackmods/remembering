# Remembering

A memorial site that friends and family can run themselves. People share memories, photos, videos and voice memos of someone they loved. You read each one before it goes up, and everything is kept as a site, a printed book and an archive that will still open in thirty years.

![The home page of an example memorial, with a portrait, a name and dates, and a button to share a memory](docs/images/home.jpg)

*Nell Hartwood is a made-up person. She and her memories come with the project, so you can see how a full site looks.*

## What it does

- **Sharing is easy.** No account and no app. Someone can write a few words, add iPhone photos and videos, or press a button and talk. Big uploads pick up where they left off.
- **Nothing goes up until a moderator has read it.** Invite a few people to help. They sign in with an emailed code.
- **People choose who sees theirs:** everyone, or only the family, in a room behind a passcode. They get a private link to change or remove it later.
- **It makes a book.** Memories become a typeset 6×9 book with chapters, a contents page, an index of people and a cover, ready for Amazon KDP, Lulu or a home printer. There's an ebook too.
- **It's built to last.** Nightly backups, optional copies to a storage bucket, and an archive you can open from a USB stick with no internet.
- **It's private.** No ads, no trackers, no outside scripts. Location data is removed from every photo and video that's shown.

| The wall | Sharing, on a phone | Moderating |
|---|---|---|
| ![Memories laid out as cards, with filters by chapter](docs/images/wall.jpg) | <img src="docs/images/share-phone.jpg" width="220" alt="The share form on a phone, with a box to write in"> | ![A list of memories waiting to be approved](docs/images/moderate.jpg) |

![Two facing pages of the printed book, with memories under chapter titles and a picture of two beehives](docs/images/book.jpg)

## Try it on your computer

You need [Node.js](https://nodejs.org) 24.

```bash
git clone https://github.com/hackmods/remembering.git
cd remembering
npm install
node scripts/seed-dev.js   # adds Nell and her example memories; skip it to see a new, empty site
npm run dev                # http://localhost:3000
```

To sign in as the moderator, run this in a second terminal and open the link it prints:

```bash
node scripts/sign-in-link.js
```

Video and voice memos need [FFmpeg](https://ffmpeg.org), and iPhone HEIC photos need `heif-dec` from libheif. Both are already in the Docker image.

## Put it online

You need a small server with [Docker](https://docs.docker.com/engine/install/), and a domain name pointing at it.

```bash
git clone https://github.com/hackmods/remembering.git
cd remembering
cp .env.example .env       # then fill in PUBLIC_URL and ADMIN_EMAILS
docker compose up -d --build
docker compose exec memorial node scripts/sign-in-link.js
```

Open the link it prints, type the person's name, and the site is ready. HTTPS is set up for you.

[Putting it online](docs/deploying.md) covers the rest: email, CapRover and other hosts, and a checklist to go through before you share the address.

## Guides

- [Putting it online](docs/deploying.md)
- [Looking after the site](docs/moderating.md): settings, moderators, the family room
- [Backups and restoring](docs/backups.md)
- [Making the book](docs/book.md)
- [How the code fits together](docs/architecture.md)

## Helping out

Bug reports, fixes and clearer wording are all welcome. See [CONTRIBUTING.md](CONTRIBUTING.md). Please report security problems [privately](SECURITY.md).

For now the interface is in English only.

## Licence

[MIT](LICENSE). The fonts and Paged.js have [their own licences](THIRD_PARTY_NOTICES.md).
