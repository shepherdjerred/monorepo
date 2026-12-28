# Stage legacy Velero catalogs with client-side encryption

Run this one-time operator tool for unexpired weekly or monthly backups in
the legacy Backblaze location. It writes only to
`torvalds/catalog-migration-v1/backups/`, outside both production
BackupStorageLocations. Use the normal `b2-velero` AWS profile.

From the repository root, pass the exact names reviewed against
`kubectl -n velero get backups.velero.io`:

```bash
VELERO_BACKUP_AGE_PASSPHRASE=op://v64ocnykdqju4ui6j6pua56xw4/mgqhxdrty3k5yrqk75oyfddbea/passphrase \
  scripts/onepassword/with-service-account.sh op run -- env -u OP_SERVICE_ACCOUNT_TOKEN \
  go -C packages/homelab/scripts/velero/stage-legacy-catalog run . -stage BACKUP_NAME
```

The tool encrypts in memory using the same age format and scrypt work
factor as Velero. It downloads, decrypts, and compares every staged file
against the source, including the backup manifest and snapshot metadata.
The source ETag is required when fetching a file. Re-running verifies and
reuses staged objects that already exist. Run one staging process at a time.
A run without `-stage` verifies existing copies only.

## Prove recovery before retiring the original

1. In an isolated recovery cluster, install the same Velero and maintained
   OpenEBS plugin images and configure an age storage location pointing
   to `torvalds/catalog-migration-v1/`. Use a separately scoped B2 key
   that can list and read catalog and snapshot objects but cannot delete
   anything from the production bucket. Set Velero to restore-only mode,
   with the staging storage location marked read-only.
2. Install the legacy snapshot location named by the backup's metadata.
   Keep its `zfspv-incr` prefix and configure the receiver for isolated
   ZFS storage. The dataset history remains in its original location.
3. Wait for the original backup name to synchronize from the staged
   location. Confirm the Backup CR refers to the new catalog storage
   location, the original snapshot location, and the original expiration.
   Restore selected resources and at least one volume from each retained
   backup, including a volume with incremental ancestry when available.
   Keep live workloads and credentials from being used by restored apps.
   With a read-only key, Velero's restore-log upload is denied and the
   Restore CR can be PartiallyFailed. Read the isolated controller logs
   and verify the restored objects and data. Distinguish the expected
   log-upload error from any restore error.
4. Record restore status and application or checksum evidence. Only then
   review the cutover and exact plaintext B2 versions for separate approval.
   Velero deduplicates Backup CRs by name. Copying files to another
   location will not switch an existing CR. Do not use `velero backup
   delete` to swap the catalog. That command can delete the underlying
   snapshot chain.
5. Keep the original expiration, snapshot dependencies, and an encrypted
   catalog reader until the backup expires. Scope any retirement to the
   reviewed object versions. The staging tool does not delete anything or
   register a location in the production cluster.
