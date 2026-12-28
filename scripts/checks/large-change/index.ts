#!/usr/bin/env bun

/**
 * A change that adds more than 3,000 source lines, or creates more than one
 * workspace, declares in `config/large-changes/` why it cannot be split and
 * which local checks ran.
 *
 *   bun run check-large-change            # judge the committed changes
 *   bun run check-large-change -- --json  # print what they add
 *
 * It reads commits, not the working tree. See the wiki page "Why module
 * boundaries are a lint gate".
 */

import path from "node:path";
import type { Environment } from "../../tools/change-scope.ts";
import { CHECK_NAME, selectChanges, type Change } from "./changes.ts";
import { describe, evaluate } from "./evaluate.ts";
import { measureChange } from "./measure.ts";

export async function main(
  repoRoot: string,
  env: Environment,
  options: { json: boolean; log: (line: string) => void },
): Promise<number> {
  const selection = await selectChanges(repoRoot, env);
  if ("skipped" in selection) {
    options.log(`${CHECK_NAME}: skipped: ${selection.skipped}`);
    return 0;
  }
  return judgeChanges(repoRoot, selection.changes, options);
}

export async function judgeChanges(
  repoRoot: string,
  changes: readonly Change[],
  { json, log }: { json: boolean; log: (line: string) => void },
): Promise<number> {
  let failed = 0;
  for (const change of changes) {
    const measured = await measureChange(repoRoot, change);
    if (json) {
      const { files, addedSourceLines, createdWorkspaces } = measured;
      const { label } = change;
      const summary = { label, addedSourceLines, createdWorkspaces, files };
      log(JSON.stringify(summary, null, 2));
      continue;
    }
    const violations = evaluate(measured);
    if (violations.length === 0) {
      log(`${CHECK_NAME}: ${change.label}: ${describe(measured)}: ok`);
      continue;
    }
    failed += 1;
    for (const violation of violations)
      log(`${CHECK_NAME}: ${change.label}: ${violation}\n`);
  }
  return failed === 0 ? 0 : 1;
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const unknown = args.find((argument) => argument !== "--json");
  if (unknown !== undefined)
    throw new Error(`unknown argument ${unknown}; use --json`);
  process.exitCode = await main(
    path.resolve(import.meta.dir, "../../.."),
    Bun.env,
    {
      json: args.includes("--json"),
      log: (line) => {
        console.log(line);
      },
    },
  );
}
