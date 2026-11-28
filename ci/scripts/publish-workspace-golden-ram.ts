import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import {
  GOLDEN_MARKER,
  GOLDEN_RAM_ROOT,
  GOLDEN_ROOT,
  goldenMarker,
  replaceTree,
  WORKSPACE_ROOT,
} from "../../packages/woodpecker-config-extension/src/checkout/golden.ts";
import { cloneTree } from "../../packages/woodpecker-config-extension/src/checkout/snapshot.ts";

// Copies the published NVMe golden checkout into the RAM pool's golden claim
// at the same path, so a RAM claim cloned from its snapshot starts as the same
// ready workspace an NVMe claim does. ZFS clones only within a pool, so the
// RAM pool needs its own copy. Temporal snapshots the claim after this step.
const workspace = process.cwd();
const relative = path.relative(WORKSPACE_ROOT, workspace);
if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative))
  throw new Error(`Workspace ${workspace} is not under ${WORKSPACE_ROOT}`);
const source = path.join(GOLDEN_ROOT, relative);
// Only a complete publication carries the marker: the NVMe publisher swaps a
// marked tree in whole. Without it there is nothing to seed from.
const marker = await goldenMarker(source);
if (marker === undefined)
  throw new Error(
    `No published golden workspace at ${source}: ${GOLDEN_MARKER} is missing`,
  );
const target = path.join(GOLDEN_RAM_ROOT, relative);
// Built beside the target and swapped in complete, like the NVMe golden, so
// the claim never holds a partial checkout.
const staging = `${target}.staging`;
await rm(staging, { recursive: true, force: true });
await mkdir(path.dirname(target), { recursive: true });
await cloneTree(source, staging);
// The NVMe publisher already handed its tree to UID 1000, which checkout and
// the prepared-seed clear run as; the copy must stay theirs to rewrite.
const chown = Bun.spawn(["chown", "-R", "1000:1000", staging], {
  stdout: "ignore",
  stderr: "pipe",
});
if ((await chown.exited) !== 0)
  throw new Error(
    `chown of the RAM golden workspace failed: ${await new Response(chown.stderr).text()}`,
  );
await Bun.write(path.join(staging, GOLDEN_MARKER), JSON.stringify(marker));
await replaceTree(staging, target);
console.log(`CI_WORKSPACE_GOLDEN_RAM ${JSON.stringify(marker)}`);
console.log(`CI_MAINTENANCE_RESULT ${JSON.stringify({ status: "completed" })}`);
