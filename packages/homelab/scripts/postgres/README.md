# PostgreSQL WAL-G recovery drill

Run a disposable PostgreSQL 18 instance, write a WAL-G Zstandard full and
continuous archive, and restore between two committed transactions.

From the repository root, use the same Spilo image as the cluster if it is
available locally. The drill runs as the container's `postgres` user with
network access disabled. Its database, recovery key and archived files live
in a temporary filesystem that disappears with the container.

```bash
docker run --rm --network none --read-only \
  --tmpfs /tmp:rw,mode=1777,size=1g --user postgres \
  --mount "type=bind,source=$PWD/packages/homelab/scripts/postgres/wal-g-pitr-drill.sh,target=/wal-g-pitr-drill.sh,readonly" \
  --entrypoint /bin/bash ghcr.io/zalando/spilo-18:4.1-p2 \
  /wal-g-pitr-drill.sh
```

If Spilo is unavailable from your registry, use the PostgreSQL 18.3 Bookworm
image and the matching Linux build of [WAL-G 3.0.8](https://github.com/wal-g/wal-g/releases/tag/v3.0.8).
Verify the release asset's SHA-256 before mounting the binary. Use the same
Docker command with the following changes.

- Add `--mount "type=bind,source=/absolute/path/to/wal-g,target=/usr/local/bin/wal-g,readonly"`.
- Use `postgres:18.3-bookworm@sha256:80630f83606d8db77d30b3851b16a9f78be2d0d4dda6f7b82a1fdca5ebe3acba`.

A passing run confirms WAL continuity, clean page checksums, matching base
data and presence of the first commit. Reads without the key must fail,
and the second commit must be absent.

## Run the integration trial before changing backup coverage

1. Restore a recent Velero copy of each candidate into an isolated namespace.
   Give the copies separate PostgreSQL and WAL-G storage identities. Keep
   production clients and credentials out of the namespace.
2. Scope its Backblaze key to the trial's cluster and generation prefix. Set
   Zstandard compression and a dedicated WAL-G libsodium key for both
   `backup-push` and `wal-push`. Make the recovery key available separately
   from the trial database and storage credentials.
3. With the current Spilo image, mount WAL-G configuration for `envdir` and
   set Patroni's `archive_command` to call `wal-g wal-push` through it.
   Setting `WALG_S3_PREFIX` in Spilo's startup environment enables Spilo's
   cron, whose backup wrapper also prunes archives. Check the effective
   `archive_command`, archive settings and generated cron after the pod starts.
4. Have Temporal issue the full backups weekly using `wal-g backup-push`
   directly. Use a separate maintenance credential for expiration. Preserve
   a verified full and continuous WAL for the oldest promised recovery time.
   Keep the previous full whenever deleting it would shorten coverage below
   seven days. Bucket lifecycle cleanup must preserve referenced WAL.
5. Repeat the two-commit check against Backblaze using an empty PostgreSQL
   data directory and independent recovery credentials. Test the oldest
   promised point after a backup rotation. Record replay time, latest
   restorable transaction, checksum status and application checks before
   considering a coverage change.
