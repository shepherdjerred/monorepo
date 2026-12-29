#!/usr/bin/env bun
/**
 * Runs the cheap gates on a Merge Train and names the pull request that
 * breaks one, so Hub can take that one out instead of splitting the train.
 *
 *   bun scripts/ci/train-gates/index.ts                  # the checked-out train
 *   bun scripts/ci/train-gates/index.ts --train <sha>    # replay another train
 *
 * Each search step checks out main plus some of the members in a scratch
 * worktree and runs only the gate that failed. The last line is the verdict
 * Hub's worker reads (`parseTrainGatesVerdict`).
 */

import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  formatTrainGatesVerdict,
  MERGE_TRAIN_BRANCH_PREFIX,
} from "@shepherdjerred/ops-model/merge-train.ts";
import { RootPackageSchema } from "../../checks/staged-package-quality.ts";
import {
  CONTRACT_TESTS,
  contractFix,
  contractTestsFor,
} from "../../lib/gates/contract-tests.ts";
import { TRAIN_GATES } from "../../lib/gates/definitions.ts";
import { prepareScratch } from "../../lib/gates/scratch.ts";
import {
  fileLinter,
  fileLintFix,
  fileLintFailures,
  fileLintTasks,
} from "../../lib/gates/file-lint.ts";
import {
  failedContractTests,
  install,
  needsReaderCheck,
  READER_CHECK,
  readerCheckFailed,
  runTurbo,
} from "../../lib/gates/turbo.ts";
import {
  commitTree,
  git,
  rebuildTrain,
  tryMergeOnto,
  type TrainMember,
} from "../../lib/merge-train/rebuild.ts";
import { findCulprits, type GateResult } from "../../lib/merge-train/search.ts";
import { run } from "../../lib/run.ts";

/** No new probe starts after this; the CI step itself stops at 15 minutes. */
const SEARCH_LIMIT_MS = 10 * 60 * 1000;
const MAX_ERROR_CHARS = 400;
/** Most gates keep one core busy, and each probe needs its own checkout. */
const PROBES_AT_ONCE = 3;

/** Turbo and Bun framing, and lines that report a pass. */
const NOISE =
  /^(?:cache (?:hit|miss)|\$ |error: script "|jscpd \S+: \d+ clones)|: ok$/u;
const TELLING =
  /\b(?:FAIL|ERROR|ceiling|floor|stale|violation)\b|PR #\d|^- (?:(?:tracked|retained) shell script|duplicate manifest source)\b/u;

/** Keep file names ahead of Bun's code frame and the contents of shell diffs. */
function shellFormatFiles(lines: readonly string[]): string[] {
  const files = lines
    .filter((line) => line.startsWith("+++ "))
    .map((line) => line.slice(4));
  // fish_indent prints one path per line, including scripts without a suffix.
  const fish = lines.findIndex((line) => /^fish exited \d+$/u.test(line));
  if (fish !== -1) {
    for (const line of lines.slice(fish + 1)) {
      if (/^(?:at |Bun v)/u.test(line)) break;
      files.push(line);
    }
  }
  return files;
}

/** The few lines of a gate's own output that say what is wrong. */
export function gateError(gate: string, output: string): string {
  if (gate === READER_CHECK)
    return "Missing or invalid Turbo reader declarations";
  if (CONTRACT_TESTS.has(gate)) return `Vitest failed in ${gate}`;
  const prefix = `//:${gate}: `;
  const lines = Bun.stripANSI(output)
    .split("\n")
    .filter((line) => line.startsWith(prefix))
    .map((line) => line.slice(prefix.length).trim())
    .filter((line) => line !== "" && !NOISE.test(line));
  const files = gate === "shfmt" ? shellFormatFiles(lines) : [];
  const telling =
    files.length > 0 ? files : lines.filter((line) => TELLING.test(line));
  return (telling.length > 0 ? telling : lines)
    .join(" | ")
    .slice(0, MAX_ERROR_CHARS);
}

type Checkout = {
  readonly base: string;
  readonly gates: readonly string[];
  /** The branch the gates believe they run on. */
  readonly branch: string;
};

export type TrainGatesOptions = {
  readonly root: string;
  readonly train: string;
  readonly log: (line: string) => void;
  readonly now: () => number;
  /** Runs gates on `commit` and returns those that failed. */
  readonly runGates: (
    commit: string,
    checkout: Checkout,
  ) => Promise<{ failed: readonly string[]; output: string }>;
};

/** The train's message naming only `members`, so gates judge just those. */
function messageFor(message: string, members: readonly TrainMember[]): string {
  const kept = new Set(members.map(({ pr }) => pr));
  return message
    .split("\n")
    .filter((line) => {
      const pr = /^Member-PR: #(?<pr>\d+)@/u.exec(line)?.groups?.["pr"];
      return pr === undefined || kept.has(pr);
    })
    .join("\n");
}

/** 0 when every gate passes, 1 when one fails. */
export async function judgeTrain(options: TrainGatesOptions): Promise<number> {
  const { root, log } = options;
  const train = await git(root, "rev-parse", `${options.train}^{commit}`);
  const base = await git(root, "rev-parse", `${train}^`);
  const branch = `${MERGE_TRAIN_BRANCH_PREFIX}MT-1-a1`;
  // Select once on the exact train. Even main and prefixes with no matching
  // paths must run the same failing file for the comparison to be meaningful.
  const { stdout } = await run(
    ["git", "diff", "--name-only", "-z", "--no-renames", base, train, "--"],
    { cwd: root, capture: true, echoCapturedStdout: false },
  );
  const files = stdout.split("\0");
  // Both checks must use the exact train's workspace list, even off HEAD.
  // Read it at most once and only for inputs that require membership.
  let directories: readonly string[] | undefined;
  const workspaces = async () => {
    if (directories === undefined) {
      const manifest = await git(root, "show", `${train}:package.json`);
      directories = RootPackageSchema.parse(JSON.parse(manifest)).workspaces;
    }
    return directories;
  };
  const roots =
    !files.includes("package.json") &&
    files.some((file) => file.endsWith("/package.json"))
      ? new Set(await workspaces())
      : undefined;
  const gates = [...TRAIN_GATES.keys(), ...contractTestsFor(files, roots)];
  gates.push(...fileLintTasks(files));
  if (
    await needsReaderCheck(files, workspaces, { tree: root, base, head: train })
  )
    gates.push(READER_CHECK);
  const whole = await options.runGates(train, { base, gates, branch });
  if (whole.failed.length === 0) {
    log(`train-gates: ${String(gates.length)} passed`);
    return 0;
  }
  log(`train-gates: failed: ${whole.failed.join(", ")}; looking for the cause`);
  const { stages } = await rebuildTrain(root, train);
  const message = await git(root, "show", "--no-patch", "--format=%B", train);
  const started = options.now();
  const probe = async (
    gate: string,
    commit: string,
    members: readonly TrainMember[],
  ): Promise<GateResult> => {
    // Shaped like the train Hub would build from these members alone.
    const subject =
      members.length === 0
        ? base
        : await commitTree(root, {
            tree: `${commit}^{tree}`,
            parents: [base],
            message: messageFor(message, members),
          });
    const result = await options.runGates(subject, {
      base,
      gates: [gate],
      branch: members.length === 0 ? "main" : branch,
    });
    const passed = result.failed.length === 0;
    const names = members.map(({ pr }) => `#${pr}`).join(" ");
    log(
      `train-gates: ${gate} ${passed ? "passes" : "fails"} on main${names === "" ? "" : ` with ${names}`}`,
    );
    return { passed, output: result.output };
  };
  const found = await findCulprits({
    main: base,
    members: stages.map(({ member }) => member),
    failures: new Map(whole.failed.map((gate) => [gate, whole.output])),
    width: PROBES_AT_ONCE,
    merge: (staged, member) => tryMergeOnto(root, staged, member),
    probe,
    mayContinue: () => options.now() - started < SEARCH_LIMIT_MS,
  });
  for (const gate of found.failingOnMain) {
    log(`train-gates: ${gate} also fails on main alone; no member is blamed`);
  }
  if (!found.settled) log("train-gates: stopped before every gate passed");
  const culprits = found.culprits.map(({ member, gate, output }) => ({
    pr: Number(member.pr),
    gate: fileLinter(gate) ?? gate,
    error: gateError(gate, output),
    fix:
      gate === READER_CHECK
        ? "bun run check-undeclared-readers --check-test-inputs, then hash missing test inputs, remove stale entries from scripts/checks/turbo/known-undeclared-reads.json or declare missing dependencies"
        : (fileLintFix(gate) ??
          contractFix(gate) ??
          TRAIN_GATES.get(gate) ??
          `bun run ${gate}`),
  }));
  for (const { pr, gate, error, fix } of culprits) {
    log(
      `train-gates: PR #${String(pr)} breaks ${gate}: ${error}\n  fix: ${fix}`,
    );
  }
  log(formatTrainGatesVerdict({ version: 1, trainSha: train, culprits }));
  return 1;
}

/** CI installs share a cache volume, so they take its lock through this script. */
async function installInCi(tree: string): Promise<void> {
  await run(["ci/scripts/bun-install.sh", "--frozen-lockfile"], { cwd: tree });
}

/** Runs `prepare` once `previous` has settled, whichever way it did. */
async function takeTurn(
  previous: Promise<string>,
  prepare: () => Promise<string>,
): Promise<string> {
  await Promise.allSettled([previous]);
  return prepare();
}

async function checkGates(tree: string, { base, gates, branch }: Checkout) {
  const roots = gates.filter(
    (gate) =>
      gate !== READER_CHECK &&
      !CONTRACT_TESTS.has(gate) &&
      fileLinter(gate) === undefined,
  );
  const failed: string[] = [];
  let output = "";
  if (roots.length > 0) {
    const result = await runTurbo(tree, {
      base,
      tasks: roots.map((gate) => `//#${gate}`),
      env: { CI_COMMIT_BRANCH: branch, CI_REPO_DEFAULT_BRANCH: "main" },
      capture: true,
    });
    failed.push(
      ...roots.filter((gate) => result.failed.includes(`//#${gate}`)),
    );
    output = result.output;
  }
  failed.push(...(await failedContractTests(tree, base, gates)));
  for (const [gate, message] of await fileLintFailures(tree, gates)) {
    failed.push(gate);
    output += `\n//:${gate}: ${message}`;
  }
  if (gates.includes(READER_CHECK) && (await readerCheckFailed(tree, base)))
    failed.push(READER_CHECK);
  return { failed, output };
}

export async function runTrainGates(
  root: string,
  args: readonly string[],
): Promise<number> {
  const [flag, value, ...rest] = args;
  if (
    rest.length > 0 ||
    (flag !== undefined && (flag !== "--train" || value === undefined))
  ) {
    console.error("usage: bun scripts/ci/train-gates/index.ts [--train <sha>]");
    return 2;
  }
  const scratch = await mkdtemp(path.join(tmpdir(), "train-gates-"));
  const free = Array.from({ length: PROBES_AT_ONCE }, (_, slot) =>
    path.join(scratch, String(slot)),
  );
  // Checkouts share one repository's worktree list, so they take turns.
  let last: Promise<string> = Promise.resolve("");
  const checkOut = (cacheRoot: string, commit: string): Promise<string> => {
    last = takeTurn(last, () => prepareScratch(root, cacheRoot, commit));
    return last;
  };
  const head = await git(root, "rev-parse", "HEAD");
  const setUp =
    Bun.env["BUN_INSTALL_LOCK_MODE"] === undefined ? install : installInCi;
  try {
    return await judgeTrain({
      root,
      train: value ?? "HEAD",
      log: (line) => {
        console.log(line);
      },
      now: Date.now,
      runGates: async (commit, checkout) => {
        // The CI step has already installed the train it checked out.
        if (commit === head) return checkGates(root, checkout);
        const slot = free.pop();
        if (slot === undefined)
          throw new Error("train-gates: no free checkout");
        try {
          const tree = await checkOut(slot, commit);
          if (!checkout.gates.every((gate) => fileLinter(gate) !== undefined))
            await setUp(tree);
          return await checkGates(tree, checkout);
        } finally {
          free.push(slot);
        }
      },
    });
  } finally {
    // A CI workspace is discarded whole, so deleting the checkouts only costs time.
    if (Bun.env["CI"] === undefined) {
      await rm(scratch, { recursive: true, force: true });
      await git(root, "worktree", "prune");
    }
  }
}

if (import.meta.main) {
  process.exitCode = await runTrainGates(
    path.resolve(import.meta.dir, "../../.."),
    process.argv.slice(2),
  );
}
