/**
 * The receipt side of `bun run verify:extended`: what a run records about
 * itself and the trailer it prints after passing (see receipt.ts).
 */

import path from "node:path";
import { formatReceipt, workingTreeHash } from "./receipt.ts";
import { dryRunExtended, extendedTasks } from "./selection.ts";

const REPOSITORY_ROOT = path.resolve(import.meta.dirname, "..", "..", "..");

/** The side effects of a run, replaceable in tests. */
export type ExtendedRuntime = {
  /** The tree `git add --all && git commit` would record now. */
  readonly treeHash: () => Promise<string>;
  /** The extended Turbo tasks these arguments select. */
  readonly selectTasks: (args: readonly string[]) => Promise<string[]>;
  readonly runTurbo: (
    command: string[],
    environment: Record<string, string | undefined>,
  ) => Promise<number>;
};

export const defaultExtendedRuntime: ExtendedRuntime = {
  treeHash: () => workingTreeHash(REPOSITORY_ROOT),
  selectTasks: async (args) =>
    extendedTasks(await dryRunExtended(REPOSITORY_ROOT, args)),
  runTurbo: (command, environment) =>
    Bun.spawn(command, {
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
      env: environment,
      windowsHide: true,
    }).exited,
};

/** The receipt a passing run prints, with how to record it. */
export function receiptInstructions(
  tree: string,
  steps: readonly string[],
): string[] {
  const trailer = formatReceipt({ tree, steps });
  return [
    "",
    "[verify:extended] Passed. Add this trailer to the commit with this tree",
    "(for a committed tree: git commit --amend --no-edit --trailer '<line>'):",
    "",
    trailer,
    "",
  ];
}
