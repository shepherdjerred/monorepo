---
title: Restore etcd from a snapshot
description: Fetch, decrypt and check an offsite etcd snapshot, rehearse the restore in a disposable etcd, and recover torvalds from it.
---

torvalds runs the cluster's only etcd member, so losing its data means
restoring the newest snapshot from Backblaze. The `etcd-snapshot` Temporal
Schedule writes one to the `sjerred-etcd-snapshots` bucket every six hours.
Work through steps 1 to 4 as a rehearsal at any time; none of them touches the
cluster. Step 5 replaces the cluster's state.

You need:

- [`age`](https://github.com/FiloSottile/age) 1.3 or later. Older versions
  cannot read the post-quantum key.
- `rclone`, `zstd`, `talosctl`, and `etcd`, `etcdctl` and `etcdutl` from the
  release line the cluster runs.
- The age identity: the `etcd-snapshot-decryption-key` document in the homelab
  1Password vault.
- A Backblaze key that can read files. The worker's own key cannot.

:::caution
A decrypted snapshot is all of the cluster's state. Kubernetes encrypts the
Secrets in it with a key from the Talos machine configuration; everything else
is readable. Work in a private directory on an encrypted disk, and delete it
when you finish.
:::

## 1. Fetch the newest snapshot

In the Backblaze console, create an application key with read-only access to
`sjerred-etcd-snapshots`. Give it a short lifetime. Put its ID and key in the
environment, not on a command line:

```bash
cd "$(mktemp -d)"
export RCLONE_CONFIG_B2_TYPE=b2
read -r RCLONE_CONFIG_B2_ACCOUNT
read -rs RCLONE_CONFIG_B2_KEY
export RCLONE_CONFIG_B2_ACCOUNT RCLONE_CONFIG_B2_KEY
rclone lsf b2:sjerred-etcd-snapshots/torvalds/
```

Names sort by time and hold the UTC capture time and the etcd revision, such as
`2026-12-24T064005Z-r4242.db.zst.age`. Copy the last one:

```bash
rclone copyto b2:sjerred-etcd-snapshots/torvalds/NAME snapshot.age
```

If a snapshot you need was deleted within the last day, add `--b2-versions` to
list it.

## 2. Decrypt it

```bash
umask 077
op document get etcd-snapshot-decryption-key \
  --vault v64ocnykdqju4ui6j6pua56xw4 --out-file identity.txt
age --decrypt -i identity.txt snapshot.age | zstd -d -o etcd.snapshot
rm identity.txt
```

age authenticates every chunk. A damaged file or the wrong identity fails here;
if either command fails, discard `etcd.snapshot`.

## 3. Check it

```bash
etcdutl snapshot status etcd.snapshot -w table
```

The revision must match the `r` number in the name.

## 4. Rehearse the restore

`etcdutl snapshot restore` checks the SHA-256 digest that etcd appended to the
snapshot, then writes a new data directory:

```bash
etcdutl snapshot restore etcd.snapshot --data-dir restored
etcd --data-dir restored \
  --listen-client-urls http://127.0.0.1:23790 \
  --advertise-client-urls http://127.0.0.1:23790 \
  --listen-peer-urls http://127.0.0.1:23800
```

In another terminal, count the keys and look for objects you expect. Print keys
only, never values:

```bash
export ETCDCTL_ENDPOINTS=http://127.0.0.1:23790
etcdctl get /registry --prefix --count-only --write-out=fields
etcdctl get /registry/deployments/temporal --prefix --keys-only
```

For a rehearsal, stop etcd, delete the directory and the Backblaze key, and
finish here.

## 5. Recover torvalds

Recovery rolls every Kubernetes object back to the snapshot. First make sure
etcd really is lost:

```bash
export TALOS_NODE=torvalds.tailnet-1a49.ts.net
talosctl --nodes "$TALOS_NODE" service etcd
talosctl --nodes "$TALOS_NODE" etcd status
```

1. If the node is up and the data directory is still readable, copy it. It is
   newer than any snapshot:

   ```bash
   talosctl --nodes "$TALOS_NODE" cp /var/lib/etcd/member/snap/db .
   ```

2. If the machine was replaced, install Talos with the **same** machine
   configuration, including its cluster secrets. A newly generated one has a
   different cluster CA and `secretboxEncryptionSecret`, so it cannot read the
   Secrets in the snapshot. The snapshot does not contain this configuration;
   a copy is the `talos-machine-config-torvalds` document in the homelab
   1Password vault. Update that document whenever the live configuration changes.

3. If the node is up but etcd cannot start, clear its data directory. This
   wipes the whole `EPHEMERAL` partition, everything under `/var` that is not a
   separate mount. It does not touch the ZFS pools:

   ```bash
   talosctl --nodes "$TALOS_NODE" reset --graceful=false --reboot \
     --system-labels-to-wipe=EPHEMERAL
   ```

4. Wait until `talosctl --nodes "$TALOS_NODE" service etcd` reports
   `Preparing`, then bootstrap from the snapshot:

   ```bash
   talosctl --nodes "$TALOS_NODE" bootstrap --recover-from=./etcd.snapshot
   ```

   For the file copied in step 1, use its name and add
   `--recover-skip-hash-check`: a copied file has no digest.

5. Check that etcd is healthy, both nodes are `Ready`, and ArgoCD is
   reconciling:

   ```bash
   talosctl --nodes "$TALOS_NODE" etcd status
   kubectl get nodes
   kubectl -n argocd get applications
   ```

Changes made after the snapshot are gone. ArgoCD reapplies what is in Git.
Volumes created since have no PersistentVolume object, though their ZFS dataset
still exists; reconcile those by hand before deleting anything.

## Renew the snapshot credentials

The worker reads two hand-made values from the homelab vault item
`etcd-snapshot-worker`. The pod restarts when the item changes.

`TALOSCONFIG_YAML` holds a client certificate that expires after a year. When it
does, snapshots stop and `EtcdSnapshotStale` fires. Replace it from an admin
Talos context:

```bash
umask 077
talosctl --nodes "$TALOS_NODE" config new etcd-backup.yaml \
  --roles os:etcd:backup --crt-ttl 8760h
```

Copy the file's contents into the field, then delete the file.

`AGE_RECIPIENT` is the public half of the identity. To replace the pair, run
`age-keygen -pq -o identity.txt`, store the file as a new document in the homelab
vault, and put the public key it prints in the field. Keep the old identity for 14 days:
snapshots already stored can be read only with it.

## Related

- [Talos disaster recovery](https://docs.siderolabs.com/talos/v1.14/build-and-extend-talos/cluster-operations-and-maintenance/disaster-recovery)
- [Snapshot activity](https://github.com/shepherdjerred/monorepo/tree/main/packages/temporal/src/activities/infra/etcd-snapshot)
- [Where state lives](/explanation/homelab/overview/#where-state-lives)
- [Restore SeaweedFS objects from Backblaze](/how-to/restore-seaweedfs-objects-from-backblaze/)
