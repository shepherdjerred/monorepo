# Backblaze backup buckets

This operator-only stack creates the private backup buckets and a key scoped
to each one. The master application key is `B2_APPLICATION_KEY_ID` and
`B2_APPLICATION_KEY`. Create the Backblaze account in `us-west-004`. CI can
validate this stack. The wrapper rejects every live operation from CI.

Scoped keys are written into 1Password items in the homelab vault. The
1Password provider uses the desktop app for the account named by `OP_ACCOUNT`.
State and plans are encrypted with `TOFU_STATE_ENCRYPTION_PASSPHRASE`.

The Temporal inventory worker uses the `backblaze-inventory` item, scoped to
listing file versions in these backup buckets. It cannot download, upload, or
delete backup data. Apply this stack and confirm 1Password has synchronized
the item before releasing the worker that consumes it.

A plan can run without the master key or desktop authentication through the
read-only `tofu-reader` service account and `backblaze-plan.env`; see
[Read-only plans of operator-only stacks](../README.md#read-only-plans-of-operator-only-stacks).

Velero writes its backups and ZFS streams to `sjerred-velero` with the
`backblaze-velero` item. That item's `cloud` field is the AWS credentials file
Velero mounts. Backups taken before the move were not copied; the R2 `homelab`
bucket that held them is retired. New backups are age-encrypted in the cluster (`torvalds/age/backups/`, `zfspv-age/`) with the passphrase in
`velero-backup-encryption`; `torvalds/backups/` and `zfspv-incr/` hold only
older, plaintext backups until their TTL expires.

The `seaweedfs-backup` Deployment (`weed filer.backup`) copies SeaweedFS
objects to `seaweedfs-backups` with the `backblaze-seaweedfs-backups` item,
through an rclone `crypt` sidecar keyed by `seaweedfs-backup-encryption`.
Encrypted copies are `crypt/<bucket>/<key>.bin`; the zero-byte `crypt/`
directory marker lets the sidecar serve that prefix as a bucket, so keep it.
Nothing current is stored outside `crypt/`.
The `etcd-snapshot` Temporal Schedule writes age-encrypted etcd snapshots to
`sjerred-etcd-snapshots` with the `backblaze-etcd-snapshots` item. That key
cannot read files, and it cannot destroy a stored version for seven days because
File Lock holds it. See the wiki's
[restore guide](../../../../docs/wiki/src/content/docs/how-to/restore-etcd-from-a-snapshot.md).

`sjerred-postgres-wal` has no writer: WAL-G, which would have used it, was
retired.

The configuration is `main.tf.json`, synthesized from
`packages/homelab-cdktn/src/stacks/backblaze.ts`. A change to the keys or items
there needs an operator apply before a workload reads the changed item.

```sh
bun packages/homelab/scripts/tofu/tofu-stack.ts backblaze validate
```
