---
title: Restore Iris from a backup
description: Fetch the newest encrypted copy of the Iris home, decrypt it, check it, and put it back.
---

Use this when the Iris host is lost, or when `~/.iris` is damaged. The
`iris-backup-daily` Temporal Schedule stores one encrypted archive a day in the
`iris-backups` SeaweedFS bucket and keeps 30. SeaweedFS is mirrored to Backblaze.

An archive holds chats, the search index, private skills, and the memory and
prompt files. It does not hold `~/.iris/secrets`, the app build, or caches. Each
chat's scratch folder is copied up to 50 MB; `backup-manifest.json` lists what
was left out.

You need a checkout of this repository, the `aws` CLI with the SeaweedFS
credentials, and access to the `iris-backup-decryption-key` document in the
`Homelab` 1Password vault. That key is kept out of the vault that the cluster
reads, so nothing that stores a backup can also open it.

:::caution
A restored folder is every private chat in plain text. Work in a private
directory on an encrypted disk, and delete it when you finish.
:::

## 1. Fetch the newest archive

Names sort by time, such as `iris/2026-12-31T123005Z.tar.zst.age`:

```bash
umask 077
cd "$(mktemp -d)"
S3="aws --endpoint-url https://seaweedfs-s3.tailnet-1a49.ts.net s3"
NAME="$($S3 ls s3://iris-backups/iris/ | awk '{print $4}' | sort | tail -1)"
$S3 cp "s3://iris-backups/iris/$NAME" backup.age
```

## 2. Decrypt and check it

```bash
op document get iris-backup-decryption-key --vault Homelab --out-file identity.txt
bun run --cwd <checkout>/packages/iris-daemon backup:restore \
  "$PWD/backup.age" "$PWD/identity.txt" "$PWD/restored"
rm identity.txt
```

The command refuses a folder that already has files. It fails if the archive is
damaged, if the key is wrong, or if any file in the manifest is missing or short.

## 3. Put it back

Stop the daemon on the Iris host, move the old folder aside, and copy the
restored one into place:

```bash
ssh jobs 'launchctl bootout gui/$(id -u)/com.jerred.iris; mv ~/.iris ~/.iris.old'
rsync -a restored/ jobs:.iris/
```

On a new host, also recreate `~/.iris/secrets/env` from 1Password. Then run
`bun run --cwd packages/iris-daemon deploy:jobs`, which installs the app and
starts the daemon. Open Iris and check a recent chat before you delete
`~/.iris.old`.
