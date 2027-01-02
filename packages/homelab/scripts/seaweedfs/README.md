# SeaweedFS backup checks

## Check Delivery site recovery

Before excluding `/buckets/delivery-artifacts/sites` from the offsite writer,
run this read-only check in a complete checkout with an up-to-date
`origin/main`. It uses the SeaweedFS AWS profile, Delivery's read-only
PostgreSQL session through Kubernetes, and the authenticated toolkit CLI.

```bash
evidence="$(mktemp -d)"
bun packages/homelab/scripts/seaweedfs/site-recovery-preflight.ts \
  --manifest "$evidence/sites.json"
```

The command checks the 14-day minimum rollback window, each accepted,
desired, observed and eligible rollback set's local site objects, and the
Git history and producer inputs behind each registered local archive.
It prints aggregate counts and logical bytes. The optional private manifest
must be a new file. It maps `covered[].key` to the original build revisions
and records which environments accepted them. Keep `unregistered` uploads
out of any cleanup. The manifest grants no deletion authority.

The input check alone cannot prove a build. Rehearse a small site and
Scout from their accepted source revisions in clean checkouts with empty
output directories. Run `bun install --frozen-lockfile` at each checkout
root and build without publication credentials.

- For Webring, call `prepareStaticSite(["webring"], false)` from
  `scripts/lib/sites/build.ts` and use the returned source directory.
- For Scout, follow the producer steps in
  `packages/woodpecker-config-extension/src/pipeline/lanes/scout.ts`.
  Build the LLM models, Open Graph images and Glitter context packages.
  Run `scripts/release/scout-site-release.ts prepare-state` with the
  recorded build number and backend digest. Stop before publication.
- Use `createStaticArchive` and `restoreStaticArchive` from
  `scripts/lib/static-site-archive.ts` to restore each rebuilt archive by
  its computed digest into an empty directory. Verify all recipe entrypoints
  and record whether each digest matched.

Local retention and normal rollbacks remain under Delivery. After losing
the local store, restore Delivery's database and use the recorded source
through ordinary CI publication, qualification and Delivery approval.
When the digest differs, select the newly qualified artifact. Never write
new bytes under the old key. The exclusion stops mirroring changes and
deletes, so existing B2 copies remain billable until separately reviewed.

## Preflight encrypted SeaweedFS object names

Run the read-only preflight from the repository root.

```bash
toolkit run --env SEAWEEDFS_S3_ACCESS_KEY_ID,SEAWEEDFS_S3_SECRET_ACCESS_KEY -- \
  bun packages/homelab/scripts/seaweedfs/crypt-v2-preflight.ts
```

This reads the active filer backup exclusions, then scans current S3 keys
one page at a time. It reports bucket totals and counts of path, object
size, and versioning blockers. It does not read object contents or print
keys. Standard rclone base32 name encryption is the default. The base64
count shows whether smaller encoded names would resolve length problems.
A nonzero exit requires review before seeding. Versioned source buckets
require a filer-side inventory of the retained versions before the S3 view
can stand in for their backup contents.

## Configure and prove a new destination

1. Define a second backup destination with a separate rclone crypt
   remote rooted at `b2:seaweedfs-backups/crypt-v2`. Set
   `filename_encryption=standard`, `directory_name_encryption=true`, and
   `filename_encoding=base32`. Use prefix-scoped Backblaze credentials
   and a separately recoverable 1Password passphrase and salt. Keep the
   existing v1 credentials and configuration intact.
2. Use logical S3 bucket `archive` and sink directory `/objects`. Seed
   the logical bucket with a synthetic object through the proposed
   sidecar and include a multipart upload. Confirm the raw B2 keys
   contain only the fixed prefix and opaque segments. Stored sizes,
   timestamps and directory depth remain visible. Verify creates,
   replacements, listings, reads, deletions, and an independently
   authenticated recovery of a previous version. Keep any local marker
   contents synthetic. A raw prefix marker, if needed, uses no source
   names.
3. Budget the temporary overlap before full seeding. The preflight's byte
   count covers one current copy before encryption, excluding multipart
   churn. Encrypted multipart staging leaves cannot be matched by the
   v1 B2 prefix rules. Benchmark interruption and cleanup in the canary,
   and require an independently reviewed staging-version cleanup plan if
   the hidden-byte amplification would exceed the budget. Keys that also
   hold final objects must be excluded from staging cleanup.

## Seed, reconcile, and keep historical recovery

1. Start the second writer with the current exclusions and
   `-initialSnapshot` after reviewing the canary and budget. This walks
   the live tree and starts replay at the walk's start timestamp. Keep the
   old writer active. SeaweedFS 4.55's checkpoint includes the endpoint,
   S3 bucket and directory. The older fallback includes the directory
   alone, so the new directory must differ from v1's `/`.
2. Once the walk completes and the new checkpoint catches up, remove
   `-initialSnapshot` through GitOps. Verify the next startup resumes from
   the same destination's checkpoint. Ensure restart or replay failures
   alert before making v2 the sole writer.
3. Compare included bucket counts and sizes against the decrypted v2
   listing. Track the replication watermark and repeat comparisons for
   concurrent changes. Verify targeted current and historical restores
   with streaming source and v2 content hashes. Use a small size-capped
   sample plus one representative multipart object. Keep buffers bounded,
   discard plaintext after hashing, and record only aggregate results.
   Verify both crypt remotes with rclone's `--s3-version-at` against B2.
   Pick a point after the selected version arrived and before it was replaced.
4. Keep the v1 decrypting reader and results of its historical recovery
   check available throughout the 30-day window. The old B2 lifecycle
   expires hidden versions, while v1's current objects will stay visible
   and billable. Review exact version candidates and get approval before
   hiding or deleting anything under `crypt/`. A duplication-free
   migration is not expected.
