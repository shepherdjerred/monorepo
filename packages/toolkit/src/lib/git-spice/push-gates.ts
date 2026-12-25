/**
 * The repository's cheap gates, run on each branch tip a submit is about to
 * push. A repository without a `gates` script has none.
 */

import path from "node:path";
import { z } from "zod";
import type { createBaseIo } from "./merge.ts";

export type GatesRunner = (root: string, branch: string) => Promise<number>;

const ManifestSchema = z.looseObject({
  scripts: z.record(z.string(), z.string()).optional(),
});

const runRepositoryGates: GatesRunner = async (root, branch) =>
  Bun.spawn(["bun", "run", "gates", "--", "--ref", branch], {
    cwd: root,
    stdin: "ignore",
    stdout: "inherit",
    stderr: "inherit",
    windowsHide: true,
  }).exited;

async function isAncestor(
  io: ReturnType<typeof createBaseIo>,
  cwd: string,
  branch: string,
  other: string,
): Promise<boolean> {
  const args = ["merge-base", "--is-ancestor", branch, other];
  const result = await io.runGit(args, cwd);
  return result.exitCode === 0;
}

/**
 * The targets no other target contains: their gates cover the rest. Of several
 * branches on one commit, the first stands for all.
 */
async function tips(
  io: ReturnType<typeof createBaseIo>,
  cwd: string,
  targets: readonly string[],
): Promise<string[]> {
  const contained: boolean[] = [];
  for (const [index, branch] of targets.entries()) {
    let covered = false;
    for (const [otherIndex, other] of targets.entries()) {
      if (covered || otherIndex === index) continue;
      if (!(await isAncestor(io, cwd, branch, other))) continue;
      covered =
        otherIndex < index || !(await isAncestor(io, cwd, other, branch));
    }
    contained.push(covered);
  }
  return targets.filter((_, index) => contained[index] === false);
}

/** 0 when the push may go ahead. */
export async function runPushGates(
  io: ReturnType<typeof createBaseIo>,
  cwd: string,
  targets: readonly string[],
  run: GatesRunner = runRepositoryGates,
): Promise<number> {
  const top = await io.runGit(["rev-parse", "--show-toplevel"], cwd);
  if (top.exitCode !== 0) return 0;
  const root = top.stdout.trim();
  const manifest = Bun.file(path.join(root, "package.json"));
  if (!(await manifest.exists())) return 0;
  const { scripts } = ManifestSchema.parse(await manifest.json());
  if (scripts?.["gates"] === undefined) return 0;
  for (const branch of await tips(io, cwd, targets)) {
    const code = await run(root, branch);
    if (code !== 0) {
      io.writeStderr(
        `ERROR toolkit: gates failed on ${branch}; nothing was pushed. Fix the failures above, commit, and submit again.`,
      );
      return code;
    }
  }
  return 0;
}
