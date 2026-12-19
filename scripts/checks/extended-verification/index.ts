#!/usr/bin/env bun

/**
 * check-extended-verification: a pull request that affects extended-tier
 * tests carries a receipt that they passed on its code.
 *
 * Pull requests never run the extended tier (`tier: "extended"` steps in
 * ci-tests.json); the committer runs `bun run verify:extended` locally, which
 * prints an `Extended-Verified:` trailer on success. This check computes the
 * extended tasks the branch affects with the same selection `verify:extended`
 * uses for `--filter='...[<merge base>...HEAD]'` and requires commit trailers
 * that cover them for the tree at HEAD (see evaluate.ts for how a later
 * unrelated commit keeps a receipt valid). `Extended-Waived: <reason>` passes
 * and is printed so the reviewer sees it.
 *
 * It runs on pull-request pipelines and locally. A main push or other CI
 * event skips it (the nightly ci-extended-verify run covers main), and so do
 * pull requests opened by hosted automation, which cannot run suites locally.
 * Until ENFORCEMENT_DATE a missing receipt is reported without failing, so
 * pull requests already in flight are not failed by a rule they predate;
 * `--enforce` applies the failing behaviour early.
 *
 * It records that a run was claimed for a tree, not that it happened: the
 * failure mode it guards against is omission, not forgery.
 */

import path from "node:path";
import { runAllowExit, run } from "../../lib/run.ts";
import {
  resolveChangeBase,
  type Environment,
} from "../../tools/change-scope.ts";
import {
  createDefaultGitRangeReader,
  resolveExtendedForwardedArgs,
} from "../../verify-extended.ts";
import {
  evaluate,
  outcomeOf,
  type BranchCommit,
  type Verdict,
} from "./evaluate.ts";
import { RECEIPT_KEY, WAIVER_KEY } from "./receipt.ts";
import { dryRunExtended, extendedTasks } from "./selection.ts";

export const CHECK_NAME = "check-extended-verification";

/** First UTC day on which a missing receipt fails the pull request. */
export const ENFORCEMENT_DATE = "2026-12-23";

const PULL_REQUEST_EVENTS = new Set(["pull_request", "pull_request_metadata"]);

/**
 * Forge accounts whose pull requests are produced by hosted automation, as
 * Woodpecker reports them in CI_COMMIT_AUTHOR (the account that opened the
 * pull request). Their changes cannot be run locally first; the nightly
 * extended run on main covers them. Mirrors the automation identities in
 * packages/woodpecker-config-extension/src/authorization.ts.
 */
export const AUTOMATION_AUTHORS: ReadonlySet<string> = new Set([
  "renovate[bot]",
  "long-summer-intern[bot]",
]);

export type CheckDependencies = {
  readonly repoRoot: string;
  readonly env: Environment;
  readonly now: () => Date;
  /** Extended tasks a git range (`<from>...<to>`) affects. */
  readonly selectAffected: (range: string) => Promise<readonly string[]>;
  readonly log: (line: string) => void;
};

const REPOSITORY_ROOT = path.resolve(import.meta.dirname, "..", "..", "..");

/** The `verify:extended` selection for a range, narrowed to touched inputs. */
export async function selectAffectedExtendedTasks(
  repoRoot: string,
  range: string,
): Promise<string[]> {
  const reader = createDefaultGitRangeReader(repoRoot);
  const resolved = await resolveExtendedForwardedArgs(
    [`--filter=...[${range}]`],
    reader,
  );
  if (resolved.skip) return [];
  const changedFiles = await reader.readChangedFiles(range);
  if (changedFiles === undefined) {
    throw new Error(`${CHECK_NAME}: cannot list the files changed in ${range}`);
  }
  return extendedTasks(
    await dryRunExtended(repoRoot, resolved.args),
    changedFiles,
  );
}

const defaultDependencies: CheckDependencies = {
  repoRoot: REPOSITORY_ROOT,
  env: Bun.env,
  now: () => new Date(),
  selectAffected: (range) =>
    selectAffectedExtendedTasks(REPOSITORY_ROOT, range),
  log: (line) => {
    console.log(line);
  },
};

/** Why the check does not apply to this pipeline, if it does not. */
export function skipReason(env: Environment): string | undefined {
  const event = env["CI_PIPELINE_EVENT"]?.trim() ?? "";
  if (event !== "" && !PULL_REQUEST_EVENTS.has(event)) {
    return `not a pull-request pipeline (CI_PIPELINE_EVENT=${event}); the nightly ci-extended-verify run covers main`;
  }
  const author = env["CI_COMMIT_AUTHOR"]?.trim() ?? "";
  if (AUTOMATION_AUTHORS.has(author)) {
    return `pull request opened by hosted automation (${author}); the nightly ci-extended-verify run covers it`;
  }
  return undefined;
}

export function isEnforced(now: Date, forced: boolean): boolean {
  return forced || now.getTime() >= Date.parse(`${ENFORCEMENT_DATE}T00:00:00Z`);
}

/** Commits in `base..HEAD`, newest first. */
export async function branchCommits(
  repoRoot: string,
  base: string,
): Promise<BranchCommit[]> {
  const result = await run(
    ["git", "log", "--format=%H%x1f%T%x1f%B%x1e", `${base}..HEAD`],
    { cwd: repoRoot, capture: true, echoCapturedStdout: false },
  );
  return result.stdout
    .split("\u{1E}")
    .map((record) => record.replace(/^\n/u, ""))
    .filter((record) => record !== "")
    .map((record) => {
      const [sha = "", tree = "", message = ""] = record.split("\u{1F}");
      return { sha, tree, message };
    });
}

async function headTree(repoRoot: string): Promise<string> {
  const result = await runAllowExit(["git", "rev-parse", "HEAD^{tree}"], {
    cwd: repoRoot,
    capture: true,
    echoCapturedStdout: false,
  });
  if (result.exitCode !== 0) {
    throw new Error(`${CHECK_NAME}: cannot read the tree at HEAD`);
  }
  return result.stdout.trim();
}

const short = (sha: string): string => sha.slice(0, 12);

function describeFindings(verdict: Verdict): string[] {
  const lines: string[] = [];
  for (const finding of verdict.findings) {
    const where = `receipt in ${short(finding.commit)} (tree ${short(finding.receipt.tree)})`;
    if (finding.testedCommit === undefined) {
      lines.push(
        `  ${where}: no commit in this branch has that tree (it tested uncommitted changes, or the branch was rebased since); it covers nothing`,
      );
    } else if (finding.invalidated.length > 0) {
      lines.push(
        `  ${where}: later commits changed ${finding.invalidated.join(", ")}`,
      );
    } else {
      lines.push(`  ${where}: covers ${finding.covered.join(", ")}`);
    }
  }
  for (const { commit, line } of verdict.malformed) {
    lines.push(`  unreadable line in ${short(commit)}: ${line}`);
  }
  return lines;
}

function waiverLines(verdict: Verdict): string[] {
  return verdict.waivers.map(
    ({ commit, reason }) => `  ${WAIVER_KEY} (${short(commit)}): ${reason}`,
  );
}

function missingLines(verdict: Verdict): string[] {
  return [
    `${CHECK_NAME}: no ${RECEIPT_KEY} receipt covers the extended tasks this branch affects at HEAD.`,
    `  affected: ${verdict.required.join(", ")}`,
    `  not covered: ${verdict.uncovered.join(", ")}`,
    ...describeFindings(verdict),
    "  Fix: commit, run `bun run verify:extended -- --filter='...[origin/main...HEAD]'`,",
    "  then add the trailer it prints: `git commit --amend --no-edit --trailer '<line>'`.",
    `  Or state why it cannot run: \`${WAIVER_KEY}: <reason>\` in a commit message (shown to the reviewer).`,
  ];
}

export async function main(
  argv: readonly string[] = process.argv.slice(2),
  deps: CheckDependencies = defaultDependencies,
): Promise<number> {
  const skip = skipReason(deps.env);
  if (skip !== undefined) {
    deps.log(`${CHECK_NAME}: skipped: ${skip}`);
    return 0;
  }
  const base = await resolveChangeBase(CHECK_NAME, deps.repoRoot, deps.env);
  const required = await deps.selectAffected(`${base}...HEAD`);
  const verdict = await evaluate({
    required,
    commits: await branchCommits(deps.repoRoot, base),
    headTree: await headTree(deps.repoRoot),
    selectSince: (sha) => deps.selectAffected(`${sha}...HEAD`),
  });
  switch (outcomeOf(verdict)) {
    case "not-affected": {
      deps.log(
        `${CHECK_NAME}: no extended-tier tasks affected since ${short(base)}`,
      );
      return 0;
    }
    case "verified": {
      deps.log(`${CHECK_NAME}: extended tier verified for HEAD:`);
      for (const line of [
        ...describeFindings(verdict),
        ...waiverLines(verdict),
      ])
        deps.log(line);
      return 0;
    }
    case "waived": {
      deps.log(
        `${CHECK_NAME}: WAIVED: extended tasks not run for HEAD (${verdict.uncovered.join(", ")}); the reviewer must accept:`,
      );
      for (const line of [
        ...waiverLines(verdict),
        ...describeFindings(verdict),
      ])
        deps.log(line);
      return 0;
    }
    case "missing": {
      for (const line of missingLines(verdict)) deps.log(line);
      if (isEnforced(deps.now(), argv.includes("--enforce"))) return 1;
      deps.log(
        `${CHECK_NAME}: REPORT ONLY until ${ENFORCEMENT_DATE}; from then this fails the pull request.`,
      );
      return 0;
    }
  }
}

if (import.meta.main) process.exitCode = await main();
