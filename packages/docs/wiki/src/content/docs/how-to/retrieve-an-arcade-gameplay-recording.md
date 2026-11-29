---
title: How to retrieve an Arcade gameplay recording
description: Use an Arcade session ID to retrieve and inspect a private recording for stream troubleshooting.
---

Find the session and encoder run in Arcade's logs, then copy its recording from
the controller pod using existing cluster operator access.

1. Note the time of the incident and the Arcade session ID. Search the
   controller logs for that ID and the `Arcade recording saved` or
   `Arcade recording incomplete` event. After a restart, also check for
   `Arcade recording recovered`. Copy the exact value of its `file`
   field. Each encoder restart starts a new file.
2. Set `<pod>` to the current Arcade controller pod and `<file>` to the reported filename. Copy the file into a private local directory.

   ```sh
   kubectl -n arcade cp <pod>:/data/recordings/<file> ./<file>
   ```

3. Open the file in an FFmpeg-compatible player. A `.partial.nut` file may end
   before the session ends. Compare the time of any repeated, skipped, or
   corrupted image with the incident on the viewer feed. The file contains game
   video and game audio captured before Discord transport.

Retrieve evidence within 72 hours. Arcade deletes expired files even when no
sessions are active. It evicts the oldest closed files when the 4 GiB limit
requires room. The recording volume is excluded from backups. See the
[recording limits](https://github.com/shepherdjerred/monorepo/blob/ab6305784db190e0dbc6631d5bf5a9d92185fa0b/packages/arcade/packages/backend/src/media/recordings.ts#L10-L14)
and the
[backup policy](https://github.com/shepherdjerred/monorepo/blob/ab6305784db190e0dbc6631d5bf5a9d92185fa0b/packages/homelab/src/cdk8s/src/backup-policy/pvc-backup-policy.json#L68-L73).

## Related

- [Check flag inventory](/how-to/check-flag-inventory/)
