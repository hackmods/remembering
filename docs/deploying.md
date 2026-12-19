# Putting it online

The site is one Node process. Everything it keeps (the database, the photos and recordings, the nightly backups) is in one folder, `/data` in the container. It must always run as a **single copy**: never scale it to two.

Allow at least 1 GB of memory, 2 GB if people will share videos, and as much disk as you expect in uploads. The site stops taking big uploads before the disk fills.

## With Docker Compose

1. Point your domain at the server, and make sure ports 80 and 443 are open.
2. Copy `.env.example` to `.env`. Fill in `PUBLIC_URL` (with `https://`) and `ADMIN_EMAILS` (your address). Set `TZ` and `LOCALE` while you're there.
3. Start it:
   ```bash
   docker compose up -d --build
   ```
4. Get a link to sign in, and open it. It works once, for 20 minutes:
   ```bash
   docker compose exec memorial node scripts/sign-in-link.js
   ```
5. Type the person's name and press **Open the site**. Until then, visitors see a page saying the memorial is being set up.

Caddy, the second container, gets the HTTPS certificate and renews it.

To update later:

```bash
git pull
docker compose up -d --build
```

## Email

The site works without email, but then moderators can only sign in with the script above, and people don't get their private link by email. Two services are supported, over HTTPS because many hosts block SMTP:

- **Mailgun:** set `MAILGUN_API_KEY` and `MAILGUN_DOMAIN`. Add `MAILGUN_API_REGION=eu` for an EU domain.
- **Amazon SES:** set `EMAIL_PROVIDER=ses`, `SES_REGION`, `SES_ACCESS_KEY_ID`, `SES_SECRET_ACCESS_KEY`, and a `MAIL_FROM` on a verified identity.

After changing `.env`, run `docker compose up -d`. The Health page in Admin shows whether email is set up.

## Other hosts

Anything that runs a Dockerfile and gives it a disk that lasts will do. The host needs to:

- keep a volume at `/data`. If it's a folder on the server, uid 1000 must be able to write to it.
- send web traffic to port 3000, with HTTPS in front.
- set the `X-Real-IP` header to the visitor's address, replacing anything the visitor sent. The limits on sign-in attempts and sharing depend on it. Don't expose port 3000 to the internet directly.
- allow request bodies of at least 10 MB. Uploads are sent in pieces of up to 8 MB.

Hosts with no lasting disk, such as most serverless platforms, won't work.

### CapRover

1. Create an app **with persistent data**, and add a persistent directory at `/data`.
2. Set the container port to 3000, then enable HTTPS and force it.
3. Add the variables from `.env.example` under App Configs.
4. Deploy with `./scripts/deploy-caprover.sh <machine> <app>`.

CapRover's proxy already sets `X-Real-IP` and lets the upload pieces through.

## Before you share the address

- Admin → **Health**: the tools (FFmpeg, HEIC, HDR) and email should all have a tick.
- Share a test memory from your phone with a photo and a voice memo, approve it, then take it down with the private link you were given.
- Invite at least one other moderator, under **People**.
- Set up copies somewhere else: [Backups](backups.md).

## Changing the address later

Add the new domain to your DNS, change `PUBLIC_URL`, and run `docker compose up -d`. If both domains reach the app, the old one redirects to the new. With the Compose setup above, Caddy answers only for `PUBLIC_URL`, so add the old domain to `Caddyfile` as well.

Once the address is final, set `CANONICAL_PERMANENT=1` and tick "This is the site's permanent address" in Settings. The QR codes in the book use that address.

## A demo site

`EXAMPLES=1` together with `NOINDEX=1` fills a new site with Nell Hartwood, a made-up person, and 14 example memories. Never set it on a real memorial.
