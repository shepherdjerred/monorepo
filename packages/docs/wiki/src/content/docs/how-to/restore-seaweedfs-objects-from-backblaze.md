---
title: Restore SeaweedFS objects from Backblaze
description: Decrypt and copy objects from the encrypted seaweedfs-backups bucket back into SeaweedFS, or to local disk, and prove the copy matches.
---

`filer.backup` copies every backed-up SeaweedFS bucket to the Backblaze
`seaweedfs-backups` bucket through an rclone `crypt` sidecar. Each object is
stored as `crypt/<bucket>/<key>.bin`, encrypted with the password and salt in
the 1Password item `seaweedfs-backup-encryption`. Without that item the copies
cannot be read. Restoring is a `crypt` read: rclone decrypts on your machine,
and only ciphertext crosses the Backblaze link.

You need `rclone` 1.76 or later, `jq`, and the 1Password service-account
wrapper `scripts/onepassword/with-service-account.sh`, run from the repository
root.

## 1. Describe the remotes

Save this as a private env file, for example in a `mktemp -d` directory. It
holds only 1Password references. `b2` is the bucket, `crypt` decrypts it with
the same settings as the sidecar, and `sw` is SeaweedFS's S3 gateway, which
you reach through `kubectl port-forward` below.

```bash
RCLONE_CONFIG_B2_TYPE=s3
RCLONE_CONFIG_B2_PROVIDER=Other
RCLONE_CONFIG_B2_ENDPOINT=https://s3.us-west-004.backblazeb2.com
RCLONE_CONFIG_B2_REGION=us-west-004
RCLONE_CONFIG_B2_NO_CHECK_BUCKET=true
RCLONE_CONFIG_B2_ACCESS_KEY_ID=op://v64ocnykdqju4ui6j6pua56xw4/backblaze-seaweedfs-backups/B2_ACCESS_KEY_ID
RCLONE_CONFIG_B2_SECRET_ACCESS_KEY=op://v64ocnykdqju4ui6j6pua56xw4/backblaze-seaweedfs-backups/B2_SECRET_ACCESS_KEY
RCLONE_CONFIG_CRYPT_TYPE=crypt
RCLONE_CONFIG_CRYPT_REMOTE=b2:seaweedfs-backups
RCLONE_CONFIG_CRYPT_FILENAME_ENCRYPTION=off
RCLONE_CONFIG_CRYPT_DIRECTORY_NAME_ENCRYPTION=false
CRYPT_PASSWORD=op://v64ocnykdqju4ui6j6pua56xw4/seaweedfs-backup-encryption/password
CRYPT_SALT=op://v64ocnykdqju4ui6j6pua56xw4/seaweedfs-backup-encryption/salt
RCLONE_CONFIG_SW_TYPE=s3
RCLONE_CONFIG_SW_PROVIDER=SeaweedFS
RCLONE_CONFIG_SW_ENDPOINT=http://127.0.0.1:8333
RCLONE_CONFIG_SW_ACCESS_KEY_ID=op://v64ocnykdqju4ui6j6pua56xw4/seaweedfs-s3-credentials/SEAWEEDFS_ACCESS_KEY_ID
RCLONE_CONFIG_SW_SECRET_ACCESS_KEY=op://v64ocnykdqju4ui6j6pua56xw4/seaweedfs-s3-credentials/SEAWEEDFS_SECRET_ACCESS_KEY
```

rclone takes crypt secrets obscured. Save this wrapper beside the env file as
`rclone-crypt.sh`; it obscures them in memory and runs rclone:

```bash
#!/bin/sh
set -eu
RCLONE_CONFIG_CRYPT_PASSWORD="$(printf '%s' "$CRYPT_PASSWORD" | rclone obscure -)"
RCLONE_CONFIG_CRYPT_PASSWORD2="$(printf '%s' "$CRYPT_SALT" | rclone obscure -)"
export RCLONE_CONFIG_CRYPT_PASSWORD RCLONE_CONFIG_CRYPT_PASSWORD2
unset CRYPT_PASSWORD CRYPT_SALT
exec rclone "$@"
```

Run every rclone command below as:

```bash
scripts/onepassword/with-service-account.sh op run --env-file ENV_FILE -- \
  sh rclone-crypt.sh COMMAND...
```

## 2. Find what to restore

List the encrypted copies of a bucket. Keys appear as SeaweedFS has them;
`crypt` hides the `.bin` suffix.

```bash
sh rclone-crypt.sh lsl crypt:crypt/BUCKET/PREFIX/
```

Backblaze keeps a replaced or deleted object's previous version for 30 days.
To read the bucket as it was at a time within that window, add
`--s3-version-at 2026-12-01T00:00:00Z` to any read.

## 3. Copy and verify

To restore to local disk first, which leaves SeaweedFS untouched:

```bash
sh rclone-crypt.sh copy crypt:crypt/BUCKET/PREFIX/ ./restore/BUCKET/PREFIX/
```

To restore into SeaweedFS, forward its S3 gateway in another terminal and copy
into the bucket. `copy` never deletes; it skips objects already identical.

```bash
kubectl -n seaweedfs port-forward svc/seaweedfs-s3 8333:8333
sh rclone-crypt.sh copy crypt:crypt/BUCKET/PREFIX/ sw:BUCKET/PREFIX/
```

Every chunk is authenticated as it is decrypted, so a damaged or altered copy
fails the read instead of restoring wrong bytes. Prove the restored objects
match the backup by content; `--download` decrypts both sides and compares
their bytes:

```bash
sh rclone-crypt.sh check --download crypt:crypt/BUCKET/PREFIX/ sw:BUCKET/PREFIX/
```

:::note[Copies from before encryption]
Keys outside `crypt/` are the plaintext copies made before the sidecar. They
are deleted once the encrypted seed is verified, and Backblaze purges their
hidden versions 30 days later. Read them with `b2:` instead of `crypt:` while
they last.
:::
