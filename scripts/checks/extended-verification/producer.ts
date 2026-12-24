/**
 * The receipt side of `bun run verify:extended`: what a run records about
 * itself and the trailer it prints after passing (see receipt.ts).
 */

import path from "node:path";
import { extendedFingerprints } from "./fingerprint.ts";
import { formatReceipt, workingTreeHash, type Receipt } from "./receipt.ts";
import { dryRunExtended, extendedTasks } from "./selection.ts";

const REPOSITORY_ROOT = path.resolve(import.meta.dirname, "..", "..", "..");

/** The side effects of a run, replaceable in tests. */
export type ExtendedRuntime = {
  /** The tree `git add --all && git commit` would record now. */
  readonly treeHash: () => Promise<string>;
  /** The extended Turbo tasks these arguments select. */
  readonly selectTasks: (args: readonly string[]) => Promise<string[]>;
  /** The fingerprint of every extended task in a tree. */
  readonly fingerprints: (tree: string) => Promise<ReadonlyMap<string, string>>;
  readonly runTurbo: (
    command: string[],
    environment: Record<string, string | undefined>,
  ) => Promise<number>;
};

export const defaultExtendedRuntime: ExtendedRuntime = {
  treeHash: () => workingTreeHash(REPOSITORY_ROOT),
  selectTasks: async (args) =>
    extendedTasks(await dryRunExtended(REPOSITORY_ROOT, args)),
  fingerprints: (tree) => extendedFingerprints(REPOSITORY_ROOT, tree),
  runTurbo: (command, environment) =>
    Bun.spawn(command, {
      stdin: "inherit",
      stdout: "inherit",
      stderr: "inherit",
      env: environment,
      windowsHide: true,
    }).exited,
};

/** The receipt for the tasks a run selected, from its tree's fingerprints. */
export function receiptFor(
  steps: readonly string[],
  fingerprints: ReadonlyMap<string, string>,
): Receipt {
  return new Map(
    steps.map((step) => {
      const fingerprint = fingerprints.get(step);
      if (fingerprint === undefined) {
        throw new Error(`verify:extended: no fingerprint for ${step}`);
      }
      return [step, fingerprint];
    }),
  );
}

/** The receipt a passing run prints, with how to record it. */
export function receiptInstructions(receipt: Receipt): string[] {
  return [
    "",
    "[verify:extended] Passed. Add this trailer to a commit in the branch",
    "(git commit --amend --no-edit --trailer '<line>'). It stays valid until an",
    "input of a listed task changes; a rebase onto unrelated changes keeps it.",
    "",
    formatReceipt(receipt),
    "",
  ];
}
