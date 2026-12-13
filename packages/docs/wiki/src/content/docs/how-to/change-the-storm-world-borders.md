---
title: Change The Storm's world borders
description: Resize circular worlds, relocate saved players offline, pregenerate chunks, and update existing BlueMap renders.
---

Change borders through the owned image and run saved-state maintenance against the stopped world volume before activating it.

## 1. Prepare the image

Update [`world.yml`](packages/the-storm/server/owned/plugins/TheStorm/world.yml)
and the matching [`BlueMap masks`](packages/the-storm/server/owned/plugins/BlueMap/maps/).
World border sizes are **diameters**; BlueMap and Chunky use **radii**.
Keep every center at `(0, 0)`.
Players near a circle see a per-player vanilla border wall cornered on it, so the
native square at the same diameter only bounds chunks and entities.

For Creative, also update
[`creative.yml`](packages/the-storm/server/owned/plugins/TheStorm/creative.yml).
The full plot footprint must fit inside the circle for claims, homes, and markers.
Keep the recovered plot catalog and saved terrain outside the circle.

Remove retired worlds from travel, towns, mobs, and map configuration.
Keep historical quest IDs stable so existing progress survives.
Run the focused domain, Paper, maintenance, and gameplay checks before publication.
The image refuses existing data without completed world retirement before syncing configuration.

## 2. Separate map storage

LiveMap's cache lives on `minecraft-tsmc-livemap`, mounted at `/data/livemap`.
The world claim remains `datadir-minecraft-tsmc-0`.
The [server construct](packages/homelab/src/cdk8s/src/resources/argo-applications/games/minecraft-tsmc.ts)
and [backup policy](packages/homelab/src/cdk8s/src/backup-policy/pvc-backup-policy.json)
declare these separately.
The Minecraft child chart owns both render claims and the migration ConfigMap.
Delivery applies the chart with its matching server image through the
[homelab release path](/how-to/cut-a-homelab-release/). Its player-offline
and apply-safety checks precede the sync that stops the old Paper pod.
The init container reads the old render claim, `minecraft-tsmc-bluemap`,
through a read-only mount and verifies every file before Paper starts.

Check that the render PVC and world PVC have separate mounts. Record the
init container's `VERIFIED` receipt and inspect all existing maps in the
browser. Confirm that a scheduled Velero backup of the new render claim
completed before planning retirement of the old claim. Keep the original
claim and the world volume's original cache intact during the cutover.

## 3. Seal offline world maintenance

Keep deployment requests held and arrange an authorized offline mount of the existing world claim.
Confirm Paper is stopped and the scheduled Velero backup policy remains healthy before deleting worlds.
The scripts require native world save locks; they do not stop the server, change routes, or control Delivery.
Do not run file inventory or database preparation alongside Paper.

Capture distinct grave recovery sites near main spawn with the
[agent harness](/how-to/operate-the-storm-with-the-agent-harness/).
Each site needs two air blocks above solid ground.
The evidence file contains `region`, the complete MCBridge response, and `sites`, its chosen `{ world, x, y, z }` entries.

Compile `conversion/NativePlayerRetirement.java` from the
[server tools](packages/the-storm/server/)
against the candidate's Paper libraries. Retain the class in an independent operator directory.
The helper accepts native 26.2 save data and preserves its data version; it does not upgrade inventories.

From `packages/the-storm/server`, seal the offline source, candidate plugin, helper, borders, and grave sites:

```bash
python3 -m maintenance.control --data /data --output /scratch/world-plan.json \
  --candidate /plugins/TheStorm.jar --native /operator/NativePlayerRetirement.class \
  --evidence /operator/recovery-sites.json --image PUBLISHED_IMAGE_WITH_DIGEST
```

Keep that plan outside the data volume. Inspect its source manifest and grave destinations before applying it.
The plan binds the source filesystem identity, exact artifact hashes, and configured circles.

## 4. Retire the worlds and activate

Run the same sealed plan from the candidate image with its published plugin and Paper libraries:

```bash
python3 -m maintenance.retire --data /data --plan /scratch/world-plan.json \
  --operator /operator
```

The transaction stages replacements and records a resumable journal under `.storm-maintenance`.
It relocates saved players and destinations, preserves item bytes and claim tokens, and notifies grave owners.
Moved graves restart protection and expiration. Saved death handoffs and pending item drops must reconcile before retirement.
Only Wilds, Peaks, and their affected generation tasks are deleted.
Every unrelated world, identity, progression row, and older archive must retain its original fingerprint.
Resume an interrupted apply with the same plan and artifacts; changed inputs are refused.

Release the offline mount, then activate through Delivery's retained-volume restart.
Verify safe spawns, boundary movement and teleports, Creative inventory isolation, graves, and every retained world.
The retirement marker must be complete before the candidate syncs its owned configuration.

## 5. Generate and render

Run one Chunky task at a time through the harness with a reason:

```text
chunky start frontier circle 0 0 8000
chunky progress frontier
```

Use each world's configured radius, including Nether, End, Skylands, and Creative.
Require completion before starting the next task.
The [owned Chunky patch](packages/the-storm/server/patches/chunky-config.json)
enables `force-load-existing-chunks` to
[load existing chunks instead of skipping them](https://github.com/pop4959/Chunky/wiki/Configuration),
letting Paper upgrade their historical saved format. This preserves their terrain while making
the native saved format available to BlueMap; do not replace or trim old chunks
to repair a missing render.
The [image's JVM options](packages/the-storm/server/Dockerfile)
bound Chunky to four in-flight chunks and wait for their load
tickets to be removed, so a scan cannot accumulate unloaded work. Monitor
container memory and tick times while generating; pause the task if the server
cannot sustain the load.
Cancel completed task records through Chunky without trimming retained terrain.
Its [command reference](https://github.com/pop4959/Chunky/wiki/Commands)
distinguishes task cancellation from chunk deletion.

Preserve existing BlueMap storage and request incremental updates for generated chunks.
Changed [render masks](https://bluemap.bluecolored.de/wiki/customization/Masks.html)
update visibility and remove tiles outside the new masks.
Use `bluemap fix-edges MAP_ID` for changed boundaries.
Require an empty render queue and inspect the terrain and **World border** layer
for each changed world in LiveMap before reporting completion.

Measure world saves and render storage separately after generation.
Scheduled backups include the current render claim. Existing backups retain
their original contents until normal expiration.

## Related

- [Add a world to The Storm](/how-to/add-a-world-to-the-storm/)
- [Operate The Storm with the agent harness](/how-to/operate-the-storm-with-the-agent-harness/)
