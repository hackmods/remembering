# Backups and restoring

These memories can't be replaced. Keep copies in three places:

1. **On the server, every night:** `/data/backups/memorial-YYYY-MM-DD.db`. The last 14 are kept. This is only the database, and it's on the same disk as everything else, so it isn't enough by itself.
2. **In a bucket somewhere else:** the database and every original upload.
3. **On your own computer,** when you think of it.

Owners get an email if backups stop, copies fail or the disk runs low. Admin → Health shows the same.

## A bucket

Any S3-compatible storage works: Amazon S3, DigitalOcean Spaces, Backblaze B2 and others. Fill in the `BACKUP_S3_*` values in `.env`, then run once:

```bash
docker compose up -d
docker compose exec memorial node scripts/make-bucket.js
```

It creates the bucket and turns on versioning, so a mistaken overwrite or deletion can be undone. Don't add rules that expire files. Once a week the site checks that every file is still there and sends anything missing.

## On your computer

In Admin → People → Backup tokens, make a token. Then, on Windows:

```powershell
powershell -ExecutionPolicy Bypass -File scripts\backup-pull.ps1 -Site https://memorial.example.org
```

It downloads the newest database and any originals you don't have yet, and checks each one against its SHA-256. Run it as often as you like.

On any computer, an owner can also download the **archive** or the **originals** from Admin → Book & exports.

## Restoring the database

```bash
docker compose stop memorial
docker compose run --rm --user root --entrypoint sh memorial
```

Then, inside the container:

```bash
cd /data
cp memorial.db memorial.db.before-restore
rm -f memorial.db-wal memorial.db-shm
cp backups/memorial-YYYY-MM-DD.db memorial.db     # or one unzipped from the bucket
chown 1000:1000 memorial.db
exit
```

And start it again with `docker compose up -d`.

## Restoring photos, videos and recordings

1. Copy the originals from the bucket into `/data/media/<first two characters of the id>/<id>/original.<ext>`. In the bucket they are `media/<id>/original.<ext>`, under your prefix. Files from `backup-pull.ps1` are named `<id>.<ext>`.
2. Make the smaller copies the site shows:
   ```bash
   docker compose exec memorial node scripts/reprocess.js
   ```

Try a restore once, on a spare copy, before you need it.
