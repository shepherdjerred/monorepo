import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import {
  GOLDEN_MARKER,
  GOLDEN_RAM_ROOT,
  GOLDEN_ROOT,
  goldenMarker,
  syncTree,
  WORKSPACE_ROOT,
} from "../../packages/woodpecker-config-extension/src/checkout/golden.ts";

// Copies the published NVMe golden checkout into the RAM pool's golden claim
// at the same path, so a RAM claim cloned from its snapshot starts as the same
// ready workspace an NVMe claim does. ZFS clones only within a pool, so the
// RAM pool needs its own copy. Temporal snapshots the claim after this step.
//
// The copy is synced in place rather than built beside the live tree and
// swapped in. The claim's 12Gi ZFS quota counts its snapshots, so it must hold
// the live tree G plus what the retained snapshots alone hold. In place, a
// snapshot holds only the blocks a reseed changed, about the delta D between
// refreshes: G + D steady, G + 2D during a reseed until the oldest retained
// snapshot is pruned. A staged copy shares no blocks with the snapshot of the
// tree it replaces, so it needed about 2G + D. By the spike's sizing model at
// zstd-1 and ashift 12 (G = 4.66 GiB, D = 1.40 GiB, the 1.3x snapshot
// turnover), that is 6.06 and 7.46 GiB in place against 10.72 GiB staged.
const workspace = process.cwd();
const relative = path.relative(WORKSPACE_ROOT, workspace);
if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative))
  throw new Error(`Workspace ${workspace} is not under ${WORKSPACE_ROOT}`);
const source = path.join(GOLDEN_ROOT, relative);
// Only a complete publication carries the marker: the NVMe publisher swaps a
// marked tree in whole. Without it there is nothing to seed from.
const sourceMarker = await goldenMarker(source);
if (sourceMarker === undefined)
  throw new Error(
    `No published golden workspace at ${source}: ${GOLDEN_MARKER} is missing`,
  );
const target = path.join(GOLDEN_RAM_ROOT, relative);
await mkdir(target, { recursive: true });
// Trees an earlier, staged seed may have left beside the target.
await rm(`${target}.staging`, { recursive: true, force: true });
await rm(`${target}.retired`, { recursive: true, force: true });
// Unmarked while it changes: only a complete sync is marked again.
await rm(path.join(target, GOLDEN_MARKER), { force: true });
// The NVMe publisher already handed its tree to UID 1000, which checkout and
// the prepared-seed clear run as; the copy must stay theirs to rewrite.
await syncTree(source, target, { owner: "1000:1000", omitCompact: true });
// Never advertise a pack deliberately omitted from this 12 GiB claim.
const marker = {
  version: sourceMarker.version,
  commit: sourceMarker.commit,
  trainPack: sourceMarker.trainPack,
};
await Bun.write(path.join(target, GOLDEN_MARKER), JSON.stringify(marker));
console.log(`CI_WORKSPACE_GOLDEN_RAM ${JSON.stringify(marker)}`);
console.log(`CI_MAINTENANCE_RESULT ${JSON.stringify({ status: "completed" })}`);
