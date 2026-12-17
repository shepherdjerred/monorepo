/**
 * Run one repo-wide git-index check against one path shard (see repo-shards.ts).
 *
 * The git-index-based checks (line-endings, large-files) accept git pathspecs
 * verbatim and short-circuit when no files in the shard changed relative to
 * `CI_CHANGED_BASE`.
 */

import path from "node:path";
import { run } from "../lib/run.ts";
import { assertRootCheckInputs } from "./root-check-inputs.ts";
import {
  matchShard,
  parseShardName,
  shardPathspecs,
  type ShardName,
} from "./repo-shards.ts";

// Anchor every subprocess at the repository root: the root package.json
// scripts invoke this from there, but the scripts test suite runs with
// cwd=scripts/, and git pathspecs like "." are cwd-relative.
const REPO_ROOT = path.join(import.meta.dir, "..", "..");

export const CHECK_NAMES = ["line-endings", "large-files"] as const;
export type CheckName = (typeof CHECK_NAMES)[number];

export function parseCheckName(value: string): CheckName {
  const check = CHECK_NAMES.find((name) => name === value);
  if (check === undefined) {
    throw new Error(
      `unknown check "${value}" (expected one of: ${CHECK_NAMES.join(", ")})`,
    );
  }
  return check;
}

const CHECK_GLOBAL_INPUTS: Record<CheckName, readonly string[]> = {
  "line-endings": [
    ".gitattributes",
    "scripts/checks/check-line-endings.ts",
    "scripts/lib/run.ts",
    "scripts/ci/repo-shards.ts",
    "scripts/ci/run-shard-check.ts",
  ],
  "large-files": [
    ".largeignore",
    "scripts/checks/check-large-files.ts",
    "scripts/lib/run.ts",
    "scripts/ci/repo-shards.ts",
    "scripts/ci/run-shard-check.ts",
  ],
};

function forcesCompleteShard(
  check: CheckName,
  changed: readonly string[],
): boolean {
  return (
    changed.some((file) => CHECK_GLOBAL_INPUTS[check].includes(file)) ||
    (check === "line-endings" &&
      changed.some(
        (file) => file === ".gitattributes" || file.endsWith("/.gitattributes"),
      ))
  );
}

export function changedFilesForShard(
  check: CheckName,
  shard: ShardName,
  environment: Readonly<Record<string, string | undefined>> = Bun.env,
  repository = REPO_ROOT,
): string[] | null {
  const base = environment["CI_CHANGED_BASE"]?.trim();
  if (base === undefined || base === "") return null;
  for (const command of [
    ["git", "cat-file", "-e", `${base}^{commit}`],
    ["git", "merge-base", "--is-ancestor", base, "HEAD"],
  ]) {
    const validation = Bun.spawnSync(command, {
      cwd: repository,
      windowsHide: true,
    });
    if (validation.exitCode !== 0) {
      console.error(
        `WARN: ${check}[${shard}] could not validate ${base}; checking the complete shard`,
      );
      return null;
    }
  }
  const diff = Bun.spawnSync(
    ["git", "diff", "--no-renames", "--name-only", "-z", base, "HEAD"],
    { cwd: repository, windowsHide: true },
  );
  if (diff.exitCode !== 0) return null;
  const changed = diff.stdout
    .toString()
    .split("\0")
    .filter((file) => file !== "");
  return forcesCompleteShard(check, changed)
    ? null
    : changed.filter((file) => matchShard(file) === shard);
}

export type ShardCheckDependencies = {
  runner?: typeof run;
  changedFileResolver?: (
    check: CheckName,
    shard: ShardName,
  ) => Promise<string[] | null> | string[] | null;
};

export async function runShardCheck(
  check: CheckName,
  shard: ShardName,
  dependencies: ShardCheckDependencies = {},
): Promise<void> {
  const runner = dependencies.runner ?? run;
  const changed = await (
    dependencies.changedFileResolver ?? changedFilesForShard
  )(check, shard);
  if (changed?.length === 0) {
    console.log(`${check}[${shard}]: no changed files to check`);
    return;
  }
  await runner(
    [
      "bun",
      "--no-install",
      `scripts/checks/check-${check}.ts`,
      ...(changed ?? shardPathspecs(shard)),
    ],
    { cwd: REPO_ROOT },
  );
}

if (import.meta.main) {
  const [checkArg, shardArg, ...rest] = Bun.argv.slice(2);
  if (checkArg === undefined || shardArg === undefined || rest.length > 0) {
    throw new Error("usage: run-shard-check.ts <check> <shard>");
  }
  const shard = parseShardName(shardArg);
  const check = parseCheckName(checkArg);
  const assertInputs = async () => {
    if (shard === "root") await assertRootCheckInputs();
  };
  await assertInputs();
  await runShardCheck(check, shard);
  await assertInputs();
}
