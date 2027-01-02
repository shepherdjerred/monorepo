# Review remote backup storage

Run the inventory from the repository root on a trusted operator host.
Use the production Kubernetes context, the `b2-velero` and
`b2-seaweedfs-backups` AWS profiles and the existing Toolkit credentials.
The commands below read the live recovery catalog and write new private
files. They do not change retention, hide objects or delete versions.

```sh
umask 077
evidence="$(mktemp -d)"
bun packages/homelab/scripts/seaweedfs/site-recovery-preflight.ts \
  --manifest "$evidence/sites.json"
toolkit run --env B2_VELERO_ACCESS_KEY_ID,B2_VELERO_SECRET_ACCESS_KEY -- \
  bun packages/homelab/scripts/velero/backup-inventory.ts \
  "$evidence/sites.json" "$evidence/review.json"
```

## Read the report

The report covers Velero and the two Delivery site prefixes. Use the
External Accounts and Storage dashboard for the whole B2 and R2 budget.
The report keeps versions and delete markers separate. Each record carries
the bucket, key, version ID, byte count, time, ETag and a reason. The
`reviewSha256` digest binds the proposed rows and the complete version and
marker history of those keys. Keep the report on the tailnet.

- `review-rebuildable-site` matches a current archive to a recorded source
  revision. Verify both [source recovery and rollback](../seaweedfs/README.md)
  and the running writer's exclusion before considering removal.
- `review-unreferenced` has no path from the observed Backup, backup
  catalog or ZFSBackup roots. This is an estimate from chain manifests.
  It cannot prove expiry. Confirm actual encrypted stream headers, TTL or
  an explicit retirement, and restore evidence before any decision.
- `required-ancestor` stays with its descendants across schedules.
  `hold-*` and `retain-*` are outside the proposal. Investigate missing
  manifests, unknown volumes and ambiguous current versions separately.
- `await-lifecycle` is already historical. Never add these bytes to the
  proposed savings. Removing a current version can expose a previous
  version. Preserve markers, object locks and existing lifecycle rules.

Run the coverage check against the same inventory and current PVC labels.

```sh
bun packages/homelab/scripts/velero/backup-coverage.ts "$evidence/review.json"
```

It checks both catalog files for each completed scheduled run. It counts
protected claims only after creation and applies the monthly exception
only to runs that referenced the volume policy. Missing catalogs, missing
streams and holds on protected families cause a nonzero exit. The separate
`disabledHistory` list includes copies created before a policy change.
Inspect the newest runs for unexpected inclusions. Neither file presence
nor successful lineage checks demonstrate an application restore.

## Revalidate before acting

Have the operator review the exact private version list. Repeat both
commands with fresh output paths, appending the reviewed digest as the
third argument to `backup-inventory.ts`. A changed proposal or an active
Velero operation fails the comparison. Check the fresh report even when
the digest matches. Perform the final live checks under the writer's
exclusion or the [Velero expiry lock](../../images/velero-plugin/README.md).
A report cannot lock the bucket or authorize a purge. The automated retry
path only handles new, authenticated expiry records.

## Change a claim's recovery boundary

Each protected PVC has a recovery profile and a reason in
`src/cdk8s/src/backup-policy/pvc-backup-policy.json`. Keep mixed claims
intact until durable data has an independent recovery path. For each Scout
stage, review the [isolated rebuild](../restore-verification/scout-recovery.md)
and its input provenance. Only then change that lake's `backup` to
`disabled`, set `recoveryReceipt.namespace` and record the SHA-256 digest of
the private final receipt in `recoveryReceipt.sha256`. Keep PostgreSQL and
raw inputs protected. Verify the rendered admission policy, live labels
and next backup's actual contents. Re-enable the claim and remove the
receipt reference if recovery regresses.
