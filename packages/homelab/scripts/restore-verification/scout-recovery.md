# Verify a Scout lake rebuild in isolation

Run once for `beta` and separately for `prod`. Use a private rehearsal
directory per stage. This verifier reads local evidence. It never restores
volumes, connects to a cluster or changes backup policy.

## Establish the recovery point

1. Select a completed Velero backup and the exact point at which it
   snapshotted the stage's PostgreSQL volume. Save the original Backup
   resource as `backup.json`. Record the UTC timestamp and an independently
   inventoried list of canonical object keys, Backblaze file version IDs
   and plaintext SHA-256 digests at that point. A current bucket listing
   alone cannot supply this evidence.
2. Restore PostgreSQL into an isolated namespace. Save the completed Velero
   Restore as `restore.json`, and the resulting database PVC as
   `postgres-pvc.json`. Preserve Velero's restore and backup labels. Mount
   a new, empty `scout-storage-claim` from that namespace at `claim/` and
   save its PVC as `claim.json`. Use the unmodified Kubernetes JSON
   resources. Keep this mount in place through verification.
3. Recover and decrypt the inventoried B2 versions into `objects/`, retaining
   the original paths under `games/`, `prematch/`, `leaderboards/` and
   `crawl/v1/`. Record each **actual downloaded** key and version in
   `downloads.json` as a JSON array of `{key, versionId}`. Keep the immutable
   download separate from the writable test bucket used by the application.
   Rebuilds can rewrite crawl objects during player erasure.
4. Run the read-only SQL exports from this directory. Use the existing
   authenticated PostgreSQL connection for each operation. Point the first
   command at the restored database before the worker starts. Point the
   second at the current database for the same stage to include erasures
   since the backup. Keep both files private.

```sh
psql -XqAt -v ON_ERROR_STOP=1 -f scout-postgres.sql > "$run/postgres.json"
PGOPTIONS="-c scout.namespace=scout-$stage" \
  psql -XqAt -v ON_ERROR_STOP=1 -f scout-erasures.sql > "$run/erased.json"
```

## Record the reference and rebuild

Mount an independently verified, quiescent lake from the matched input
point at `reference-lake/`. Use the same release, crawl retention window,
and DuckDB version for both scans. Use this mount only for comparison.

```sh
bun scout-recovery.ts "$stage" "$run" reference > "$run/reference.json"
```

Assemble `b2.json` from the trusted source inventory before starting the
rebuild. Bind it to the exact exports with SHA-256 over each file's bytes.
The top-level JSON fields are `namespace` (`scout-beta` or `scout-prod`),
`backupName`, `asOf` (UTC snapshot timestamp), `postgresSha256`,
`referenceSha256`, and `objects`. Each item in `objects` has `key` (logical
path relative to the stage bucket), `versionId` and `sha256` (lowercase
hex digest of the decrypted object). Keep the source manifest digest with
the independent inventory.

Run `start` immediately before launching Scout's normal rebuild job in the
isolated environment. Give it only the restored database, a private working
copy of the recovered inputs and the empty claim mounted at `/data`. Block
production endpoints, credentials, external writes and notifications.
Observe the first `report-lake/CURRENT` publication and run `first` before
any catch-up pass replaces it. The first build must contain tracked rows
and accounts and publish inside the rebuild's 75-minute limit.

```sh
bun scout-recovery.ts "$stage" "$run" start > "$run/start.json"
# Launch the isolated rebuild, then observe its first CURRENT.
bun scout-recovery.ts "$stage" "$run" first > "$run/first.json"
```

Let the worker finish all catch-up passes. Quiesce the rehearsal, refresh
`erased.json` from the current stage, and run the final check.

```sh
bun scout-recovery.ts "$stage" "$run" verify
```

## Interpret the receipt

Success reports the stage namespace, PostgreSQL backup name, source
manifest digest, verification time and aggregate results. The verifier
checks exact version receipts, every recovered file digest, PostgreSQL
account count, and every committed crawl segment within the 42 UTC days
ending on the rebuild start date. Days without committed segments are
not counted as completed days. A missing day or duplicate segment fails.
The scan compares schema fingerprints, table counts and order-independent
row hash sums across tracked and crawl reports. It checks the three crawl
tables containing player identifiers against the erasure hashes and rejects
legacy SQLite filenames on the claim. A failed check exits nonzero.

The receipt depends on trusted acquisition of the inventories, version IDs,
Kubernetes resources, SQL exports and reference. Confirm their provenance,
the actual database and bucket connections, isolation, publish order and
representative Scout report behavior independently. Aggregate row hashes
are a parity check. They cannot prove every query, notification or external
player-data deletion. A successful local fixture does not qualify a stage
for removing backups.
