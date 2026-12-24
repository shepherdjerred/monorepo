/**
 * The extended-tier receipt: a commit-message trailer that records which
 * `test:extended` Turbo tasks passed, each with the fingerprint of the content
 * it depends on (see fingerprint.ts).
 *
 * `bun run verify:extended` prints the receipt after a successful run;
 * `check-extended-verification` reads it back from the pull request's commits.
 * A commit message is used because CI reads it without GitHub API access and
 * only a push can change it. It records that the run happened for that content;
 * it does not prove it (anyone can type the line), so it guards against
 * omission, not forgery.
 *
 *   Extended-Verified: tasks=<task id>@<fingerprint>,... result=passed
 *   Extended-Waived: <reason>
 */

import { mkdtemp, copyFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { run } from "../../lib/run.ts";

export const RECEIPT_KEY = "Extended-Verified";
export const WAIVER_KEY = "Extended-Waived";

/** The fingerprint each passed task ran with, by task id. */
export type Receipt = ReadonlyMap<string, string>;

export type ParsedMessage = {
  readonly receipts: readonly Receipt[];
  readonly waivers: readonly string[];
  /** Receipt or waiver lines that could not be read, verbatim. */
  readonly malformed: readonly string[];
};

const FINGERPRINT_PATTERN = /^[0-9a-f]{20}$/u;

/** The trailer line `verify:extended` prints after a successful run. */
export function formatReceipt(receipt: Receipt): string {
  const tasks = [...receipt]
    .map(([task, fingerprint]) => `${task}@${fingerprint}`)
    .toSorted()
    .join(",");
  return `${RECEIPT_KEY}: tasks=${tasks} result=passed`;
}

/**
 * A receipt is read whole or not at all: a truncated line, an entry without a
 * fingerprint and the earlier `tree=... steps=...` format are all unreadable.
 */
function parseReceiptValue(value: string): Receipt | undefined {
  const fields = new Map<string, string>();
  for (const part of value.trim().split(/\s+/u)) {
    const separator = part.indexOf("=");
    if (separator <= 0) return undefined;
    fields.set(part.slice(0, separator), part.slice(separator + 1));
  }
  const tasks = fields.get("tasks");
  if (
    tasks === undefined ||
    fields.size !== 2 ||
    fields.get("result") !== "passed"
  ) {
    return undefined;
  }
  const receipt = new Map<string, string>();
  for (const entry of tasks.split(",")) {
    // A task id may itself start with `@`.
    const separator = entry.lastIndexOf("@");
    const fingerprint = entry.slice(separator + 1);
    if (separator <= 0 || !FINGERPRINT_PATTERN.test(fingerprint)) {
      return undefined;
    }
    receipt.set(entry.slice(0, separator), fingerprint);
  }
  return receipt;
}

/**
 * Receipts and waivers anywhere in a commit message. Lines are matched
 * wherever they appear, not only in git's final trailer block, so a receipt
 * pasted above `Co-Authored-By` still counts.
 */
export function parseCommitMessage(message: string): ParsedMessage {
  const receipts: Receipt[] = [];
  const waivers: string[] = [];
  const malformed: string[] = [];
  for (const rawLine of message.split("\n")) {
    const line = rawLine.trim();
    if (line.startsWith(`${RECEIPT_KEY}:`)) {
      const receipt = parseReceiptValue(line.slice(RECEIPT_KEY.length + 1));
      if (receipt === undefined) malformed.push(line);
      else receipts.push(receipt);
    } else if (line.startsWith(`${WAIVER_KEY}:`)) {
      const reason = line.slice(WAIVER_KEY.length + 1).trim();
      if (reason === "") malformed.push(line);
      else waivers.push(reason);
    }
  }
  return { receipts, waivers, malformed };
}

async function git(
  repoRoot: string,
  args: string[],
  env?: Record<string, string>,
): Promise<string> {
  const result = await run(["git", ...args], {
    cwd: repoRoot,
    capture: true,
    echoCapturedStdout: false,
    ...(env === undefined ? {} : { env }),
  });
  return result.stdout.trim();
}

/**
 * The tree `git add --all && git commit` would record right now: tracked edits
 * and untracked, non-ignored files included. A throwaway copy of the index is
 * used so the caller's staging area is untouched, and copying it (rather than
 * reading HEAD into an empty index) keeps git's stat cache, so unchanged files
 * are not re-hashed.
 */
export async function workingTreeHash(repoRoot: string): Promise<string> {
  const indexPath = path.resolve(
    repoRoot,
    await git(repoRoot, ["rev-parse", "--git-path", "index"]),
  );
  const scratch = await mkdtemp(path.join(tmpdir(), "extended-receipt-"));
  try {
    const temporaryIndex = path.join(scratch, "index");
    await copyFile(indexPath, temporaryIndex);
    const env = { GIT_INDEX_FILE: temporaryIndex };
    await git(repoRoot, ["add", "--all", "--", "."], env);
    return await git(repoRoot, ["write-tree"], env);
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}
