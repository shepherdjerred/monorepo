/** Reads the uncovered list, the tests it can name and the change base. */

import path from "node:path";
import { minimatch } from "minimatch";

import vitestConfig from "../../../vitest.config.ts";
import { run } from "../../lib/run.ts";
import { resolveChangeBase } from "../../tools/change-scope.ts";
import {
  parseUncoveredTests,
  UNCOVERED_FILE,
  type UncoveredTest,
  uncoveredGrowthErrors,
  uncoveredListErrors,
} from "./lists.ts";

async function git(root: string, args: readonly string[]): Promise<string> {
  const { stdout } = await run(["git", ...args], {
    cwd: root,
    capture: true,
    echoCapturedStdout: false,
  });
  return stdout;
}

const matches = (file: string, patterns: readonly string[]): boolean =>
  patterns.some((pattern) => minimatch(file, pattern, { dot: true }));

/**
 * Every present test file, tracked or new, that the Vitest config selects when
 * it runs in `scripts/`: that directory, `ci/scripts/` and the `ops-model`
 * tests the config names one by one.
 */
export async function selectableTests(root: string): Promise<string[]> {
  const { include, exclude } = vitestConfig.createVitestConfig({
    repositoryRoot: root,
    workspaceRoot: path.join(root, "scripts"),
  }).test;
  if (include === undefined)
    throw new Error("vitest.config.ts names no tests for scripts/");
  const listed = await git(root, [
    "ls-files",
    "-z",
    "--cached",
    "--others",
    "--exclude-standard",
  ]);
  const selected = [...new Set(listed.split("\0"))].filter((file) => {
    const fromScripts = path.posix.relative("scripts", file);
    return (
      file !== "" &&
      matches(fromScripts, include) &&
      !matches(fromScripts, exclude)
    );
  });
  const present = await Promise.all(
    selected.map((file) => Bun.file(path.join(root, file)).exists()),
  );
  return selected.filter((_, index) => present[index] === true);
}

export async function readUncoveredTests(
  root: string,
): Promise<UncoveredTest[]> {
  return parseUncoveredTests(
    await Bun.file(path.join(root, UNCOVERED_FILE)).text(),
  );
}

/** Growth of the uncovered list since `CI_CHANGED_BASE` or `origin/main`. */
async function growthErrors(
  root: string,
  uncovered: readonly UncoveredTest[],
  env: Readonly<Record<string, string | undefined>>,
): Promise<string[]> {
  const base = await resolveChangeBase("script-coverage list", root, env);
  const atBase = await git(root, [
    "ls-tree",
    "--name-only",
    base,
    "--",
    UNCOVERED_FILE,
  ]);
  // The change that introduces the list has nothing to compare it with.
  if (atBase.trim() === "") return [];
  const uncoveredAtBase = parseUncoveredTests(
    await git(root, ["show", `${base}:${UNCOVERED_FILE}`]),
  );
  const fields = await git(root, [
    "diff",
    "--name-status",
    "--find-renames",
    "--diff-filter=R",
    "-z",
    base,
    "--",
  ]);
  const renames = new Map<string, string>();
  const parts = fields.split("\0");
  for (let index = 0; index + 2 < parts.length; index += 3)
    renames.set(parts[index + 2] ?? "", parts[index + 1] ?? "");
  return uncoveredGrowthErrors(uncovered, uncoveredAtBase, renames);
}

export async function collectUncoveredListErrors(
  root: string,
  env: Readonly<Record<string, string | undefined>> = Bun.env,
): Promise<string[]> {
  const uncovered = await readUncoveredTests(root);
  return [
    ...uncoveredListErrors(uncovered, await selectableTests(root)),
    ...(await growthErrors(root, uncovered, env)),
  ];
}
