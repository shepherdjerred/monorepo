---
title: Reclaim delivery-artifacts space
description: Read the delivery-artifacts retention report, then enable bounded deletes of archives Delivery no longer references, and stop them again.
---

Review what the retention pass would delete before letting it delete.

The `delivery-artifact-retention` Temporal schedule runs every day at 05:15 in `America/Los_Angeles`.
It lists the SeaweedFS `delivery-artifacts` bucket, asks Delivery which archives are still referenced, and reports the rest.
The schedule starts paused, and its mode defaults to `report`, so nothing is deleted until you do step 3.

Run these commands with the existing authenticated `toolkit temporal` and `toolkit flags` connections.

## 1. Start the daily report

The Workflow needs a Delivery API and Temporal workers that both include it.
Once `runDeliveryArtifactRetention` receives all Workflow traffic
([Roll out a Temporal Worker Deployment](/how-to/roll-out-a-temporal-worker-deployment/)), confirm the mode and resume the schedule:

```bash
toolkit flags get temporal/prod delivery-artifact-retention-mode --json   # expect report
toolkit temporal --namespace prod schedule toggle \
  --schedule-id delivery-artifact-retention --unpause \
  --reason 'Start report-only artifact retention'
```

## 2. Read a report

Start a run that cannot delete, whatever the mode flag says:

```bash
retention_id="delivery-artifact-retention-review-$(date -u +%Y%m%dT%H%M%SZ)"
toolkit temporal --namespace prod workflow start \
  --workflow-id "$retention_id" \
  --type runDeliveryArtifactRetention --task-queue monorepo-workflows \
  --input '{"dryRun":true}'
toolkit temporal --namespace prod --output json workflow result \
  --workflow-id "$retention_id" > retention-report.json
jq -r '.result.totals[] | [.prefix, .verdict, .objects, .bytes] | @tsv' retention-report.json
jq '.result | {candidates, selected, blocked}' retention-report.json
```

`candidates` is everything deletable.
`selected` is what one delete run would take after its caps, oldest first; the plan's worker log line names each key.
Each object counts under one verdict:

| Verdict                                            | Meaning                                                                                                |
| -------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `environment`                                      | In a set an environment desires, observes or accepts                                                   |
| `held-deployment`                                  | In the target or restore set of a deployment that is unfinished, needs recovery, or still holds a lock |
| `accepted`                                         | A rollback source: replaced within the rollback window, or the last one before the current set         |
| `live-set`, `open-build`                           | In the newest automatic set, or in a build that can still compose one                                  |
| `platform`, `worker`, `forum-baseline`             | Referenced by a platform deployment, worker version or forum baseline                                  |
| `recent`, `too-young`                              | Used by Delivery, or written to the bucket, within 14 days                                             |
| `candidate-unreferenced`, `candidate-unregistered` | Deletable: registered but referenced by nothing above, or never registered                             |

Sizes are logical bytes. SeaweedFS compresses text, so this bucket takes fewer physical bytes, and how many fewer depends on the site.

If `blocked` is not empty, the run fails and deletes nothing.
It names an unknown key shape, a registered URI or digest that contradicts its key, a referenced archive missing from the bucket, or a rollback window Flags did not return.
Fix that record or producer; do not work around it.

The rollback window is the `delivery/prod` flag `delivery-rollback-window-days`, 14 by default.
Delivery refuses a rollback or deploy of a set past it, even while the pass only reports.
Raise it before enabling deletes if you need longer; raising it later does not bring archives back, and blocks the pass while it expects them.

## 3. Enable deletes

Start with a small cap.
Write the flags with a reviewed batch bound to the deployment's current revision
([Operate feature flags and check the inventory](/how-to/check-flag-inventory/)):

```bash
cat > retention-stage.json <<'JSON'
{
  "deployment": "temporal/prod",
  "expectedRevision": 0,
  "flags": [
    { "key": "delivery-artifact-retention-max-deletes", "type": "variant", "value": "25" },
    { "key": "delivery-artifact-retention-mode", "type": "variant", "value": "delete" }
  ]
}
JSON
# Replace 0 with .revision from `toolkit flags get temporal/prod delivery-artifact-retention-mode --json`, then:
toolkit flags apply --file retention-stage.json
```

Start a run as in step 2 with `--input '{"dryRun":false}'`.
Expect `deleted` to equal `selected`, and no `stopReason` or `failure`.
Then raise `max-deletes` (default 500, at most 2000) and `max-delete-bytes` (default 50 GB) to drain the backlog over the daily runs.

Declare the final values in `packages/feature-flags/src/managed-flag-inventory.json` under the `temporal/prod` environment.

A run waits a minute, then deletes in batches of 25.
Before each batch it asks Delivery again and re-reads every object.
A new reference, a changed object or any read error deletes nothing in that batch and ends the run; the next run starts from a new listing.
Each delete also carries the listed ETag, so SeaweedFS keeps an archive that a build refreshed at the last moment.

Watch `delivery_artifact_retention_bytes{prefix,state,verdict}`, `delivery_artifact_retention_objects`,
`delivery_artifact_retention_deleted_bytes_total`, `delivery_artifact_retention_deleted_objects_total`,
`delivery_artifact_retention_failed` and `delivery_artifact_retention_last_run_timestamp_seconds{mode}`.
Disk space returns when SeaweedFS vacuums the affected volumes, not at the delete.

## 4. Stop deletes

Set `delivery-artifact-retention-mode` back to `report`.
A running pass re-reads it before every batch.

The Backblaze B2 copy keeps a deleted object as a hidden version for 30 days.
Restore one from there with [Restore SeaweedFS objects from Backblaze](/how-to/restore-seaweedfs-objects-from-backblaze/).

The source contracts are
`packages/delivery/src/infrastructure/artifact-retention/references.ts`,
`packages/delivery/src/domain/artifact-retention.ts`, and
`packages/temporal/src/workflows/maintenance/delivery-artifact-retention.ts`.

## Related

- [Enforce SeaweedFS lifecycle expiry](/how-to/enforce-seaweedfs-lifecycle-expiry/)
- [Pause or debug a schedule](/how-to/pause-or-debug-a-schedule/)
