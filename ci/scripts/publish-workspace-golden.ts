import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import {
  GOLDEN_MARKER,
  GOLDEN_ROOT,
  GoldenMarkerSchema,
  replaceTree,
  WORKSPACE_ROOT,
} from "../../packages/woodpecker-config-extension/src/checkout/golden.ts";
import { git } from "../../packages/woodpecker-config-extension/src/checkout/git.ts";
import { publishCompactGolden } from "../../packages/woodpecker-config-extension/src/checkout/compact-golden.ts";
import { packTrainHistory } from "../../packages/woodpecker-config-extension/src/checkout/train-pack.ts";
import { cloneTree } from "../../packages/woodpecker-config-extension/src/checkout/clone-tree.ts";

// Copies this freshly installed main checkout into the golden claim at the
// same path a workflow workspace uses, so a claim cloned from its snapshot is
// a ready workspace. Temporal snapshots the claim after this step succeeds.
const workspace = process.cwd();
const relative = path.relative(WORKSPACE_ROOT, workspace);
if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative))
  throw new Error(`Workspace ${workspace} is not under ${WORKSPACE_ROOT}`);
const commit = await git(workspace, ["rev-parse", "HEAD"]);
// Only installed dependencies and their generated files may differ from the
// commit; a modified tracked file would ship to every workspace.
if (
  (await git(workspace, ["status", "--porcelain", "--untracked-files=no"])) !==
  ""
)
  throw new Error("Golden workspace source has modified tracked files");
const trainPack = await packTrainHistory(workspace, commit);
const marker = GoldenMarkerSchema.parse({
  version: 1,
  commit,
  compact: true,
  trainPack,
});
const target = path.join(GOLDEN_ROOT, relative);
// The new tree is built beside the target and swapped in complete, so a
// snapshot taken during publication never holds a partial checkout.
const staging = `${target}.staging`;
await rm(staging, { recursive: true, force: true });
await mkdir(path.dirname(target), { recursive: true });
await cloneTree(workspace, staging);
await publishCompactGolden(workspace, staging, commit);
// The install ran as root and the copy keeps owners, but checkout and the
// prepared-seed clear run as UID 1000 and must rewrite or delete anything in
// a clone. Hand the whole tree to that user once here, not in every workflow.
const chown = Bun.spawn(["chown", "-R", "1000:1000", staging], {
  stdout: "ignore",
  stderr: "pipe",
  windowsHide: true,
});
if ((await chown.exited) !== 0)
  throw new Error(
    `chown of the golden workspace failed: ${await new Response(chown.stderr).text()}`,
  );
await Bun.write(path.join(staging, GOLDEN_MARKER), JSON.stringify(marker));
await replaceTree(staging, target);
console.log(`CI_WORKSPACE_GOLDEN ${JSON.stringify(marker)}`);
console.log(`CI_MAINTENANCE_RESULT ${JSON.stringify({ status: "completed" })}`);
