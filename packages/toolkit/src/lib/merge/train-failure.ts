import nodePath from "node:path";
import { stripVTControlCharacters } from "node:util";
import {
  batchesTouching,
  frozenInstallSplit,
  rootCoverageFailed,
  rootCoverageSplit,
  scriptTestReport,
  unusedKnipPaths,
} from "./train-split.ts";

import type {
  TrainFailedStep,
  TrainFailureBatch,
  TrainFailureVerdict,
} from "./train-failure-types.ts";

type FailedTask = {
  readonly id: string;
  readonly pkg: string;
  readonly task: string;
  /** Repo-relative directory Turbo ran the task in; empty for root tasks. */
  readonly dir: string;
  readonly lines: readonly string[];
};

type Blame = {
  readonly batchId: string;
  readonly pr: number;
  readonly evidence: string;
};

type Resolution =
  | Blame
  | { readonly why: string; readonly workspaceBatchId?: string };

const TRANSIENT_SIGNATURES =
  /HookTimeoutError:|TestTimeoutError:|Test timeout of \d+ms exceeded|Read timed out|ECONNRESET|ConnectionReset/u;
const NEVER_TRANSIENT =
  /error TS\d+|AssertionError:|ERROR: Coverage for |(?:^|\s)FAIL [a-z-]+ /u;

/** What `timeout` exits with when it stops a command. */
const TIME_LIMIT_EXIT = 124;
/** Anything that shows a test or compile step failed before the limit. */
const REPORTED_FAILURE =
  /^ *Failed:|(?:^|: ) *\d+ failed *$|Tests +\d+ failed|(?:^|: ) *FAIL |error TS\d|AssertionError:/mu;

/** A change to one of these can break a package that another batch owns. */
const SHARED_INPUT =
  /^(?:turbo\.json|bun\.lock|package\.json|tsconfig[^/]*\.json)$|^(?:packages\/architecture|packages\/oxlint-config|scripts)\//u;

const WORKSPACE_ROOT = /^\/woodpecker\/src\/github\.com\/[^/]+\/[^/]+(?:\/|$)/u;

/** Lines that name the file at fault, as opposed to any line naming a file. */
const DIAGNOSTIC_PATHS: readonly RegExp[] = [
  /^\s*FAIL\s+(?:\|[^|]+\|\s+)?([^\s>[\]]+\.[cm]?[jt]sx?)(?=\s|$)/u,
  /^\s*❯ (?:[^ ():]+ )*([^ ():]+\.[cm]?[jt]sx?):\d+:\d+\s*$/u,
  /^([^\s(]+\.[cm]?[jt]sx?)\(\d+,\d+\): error TS/u,
  /^([^\s:]+\.[cm]?[jt]sx?):\d+:\d+ - error TS/u,
  /(?:╭─|,-)\[([^\]:]+):\d+:\d+\]/u,
  /^\s*error [\w-]+: ([^\s:]+\.[cm]?[jt]sx?)(?=[\s:]|$)/u,
  /^\s*--> ([^\s:]+):\d+:\d+/u,
];

type FailedStepTasks = FailedTask[] | { readonly why: string };

function parseStep(log: string): FailedStepTasks {
  const lines = stripVTControlCharacters(log).split(/\r?\n/u);
  const ids = lines.flatMap((line) => {
    const list = /^\s*Failed:\s+([^\s#]+#.*)$/u.exec(line)?.[1];
    return list === undefined ? [] : list.split(",").map((id) => id.trim());
  });
  if (ids.length === 0) return { why: "a failed step names no failed task" };

  const tasks: FailedTask[] = [];
  for (const id of new Set(ids)) {
    const [pkg = "", task = ""] = id.split("#");
    const prefix = `${pkg}:${task}: `;
    const header = `${id}:`;
    const command = lines
      .filter((line) => line.startsWith(header))
      .map((line) => /ERROR\s+command \(([^)]*)\)/u.exec(line)?.[1])
      .find((dir) => dir !== undefined);
    if (command === undefined) return { why: `no command line for ${id}` };
    const own = lines
      .filter((line) => line.startsWith(prefix))
      .map((line) => line.slice(prefix.length));
    if (own.length === 0) return { why: `no log lines for ${id}` };
    const dir = command.replace(WORKSPACE_ROOT, "").replace(/\/$/u, "");
    tasks.push({ id, pkg, task, dir, lines: own });
  }
  return tasks;
}

/**
 * Vitest ends a run with one block per failure: its FAIL lines, the error, then
 * a `⎯[1/1]⎯` rule. Output of passing tests comes before and is noise.
 */
function failureBlocks(lines: readonly string[]): string[][] {
  const blocks: string[][] = [];
  let block: string[] | null = null;
  for (const line of lines) {
    if (/^\s*FAIL\s/u.test(line)) block ??= [];
    block?.push(line);
    if (block !== null && /⎯\[\d+\/\d+\]⎯/u.test(line)) {
      blocks.push(block);
      block = null;
    }
  }
  if (block !== null) blocks.push(block);
  return blocks;
}

function isTransient(task: FailedTask): boolean {
  const blocks = failureBlocks(task.lines);
  return (blocks.length === 0 ? [task.lines] : blocks).every((lines) => {
    // Passing tests can print both a mock FAIL and a network reset. A
    // shared Vitest exception follows the last test named in its block.
    const lastName = lines.findLastIndex((line) => /^\s*FAIL\s/u.test(line));
    return (
      lines.some(
        (line, index) =>
          index > lastName &&
          !line.includes("retrying") &&
          TRANSIENT_SIGNATURES.test(line),
      ) && !lines.some((line) => NEVER_TRANSIENT.test(line))
    );
  });
}

function repoPath(raw: string, dir: string): string {
  if (WORKSPACE_ROOT.test(raw)) return raw.replace(WORKSPACE_ROOT, "");
  if (dir === "" || raw.startsWith("packages/"))
    return nodePath.posix.normalize(raw);
  return nodePath.posix.join(dir, raw);
}

function diagnosticPaths(task: FailedTask): string[] {
  const blocks = failureBlocks(task.lines);
  // Without a failure report every line can be a compiler or linter diagnostic.
  const lines = blocks.length === 0 ? task.lines : blocks.flat();
  const paths = lines.flatMap((line) =>
    DIAGNOSTIC_PATHS.flatMap((pattern) => {
      const raw = pattern.exec(line)?.[1];
      return raw === undefined || raw.includes("node_modules")
        ? []
        : [repoPath(raw, task.dir)];
    }),
  );
  return [...new Set(paths)];
}

function only(
  touching: readonly { batchId: string; pr: number }[],
  what: string,
  evidence: string,
): Resolution {
  const [first, second] = touching;
  if (first === undefined) return { why: `no batch changed ${what}` };
  if (second !== undefined) return { why: `several batches changed ${what}` };
  return { ...first, evidence };
}

function changedFile(
  batches: readonly TrainFailureBatch[],
  paths: readonly string[],
  id: string,
): Resolution {
  const named = new Set(paths);
  const touching = batchesTouching(batches, (file) => named.has(file));
  return only(touching, `the files ${id} names`, `${id}: ${paths.join(", ")}`);
}

function changedDirectory(
  batches: readonly TrainFailureBatch[],
  dir: string,
  evidence: string,
): Resolution {
  const touching = batchesTouching(batches, (file) =>
    file.startsWith(`${dir}/`),
  );
  const blame = only(touching, `${dir}/`, evidence);
  if ("why" in blame) return blame;
  const others = batches.filter((batch) => batch.batchId !== blame.batchId);
  return batchesTouching(others, (file) => SHARED_INPUT.test(file)).length > 0
    ? {
        why: `another batch changed an input shared with ${dir}/`,
        workspaceBatchId: blame.batchId,
      }
    : blame;
}

/** All evidence has to point at one batch. */
function agree(resolutions: readonly Resolution[]): Resolution {
  let found: Blame | null = null;
  const evidence: string[] = [];
  for (const resolution of resolutions) {
    if ("why" in resolution) return resolution;
    if (found !== null && found.batchId !== resolution.batchId) {
      return { why: "the failures point at different batches" };
    }
    found = resolution;
    evidence.push(resolution.evidence);
  }
  if (found === null) return { why: "nothing to attribute" };
  return { ...found, evidence: [...new Set(evidence)].join("; ") };
}

function captures(lines: readonly string[], pattern: RegExp): string[] {
  return lines.flatMap((line) => {
    const value = pattern.exec(line)?.[1];
    return value === undefined ? [] : [value];
  });
}

/**
 * The only root checks whose output names what grew. Others, such as
 * check-flag-usage, name a generated file and would blame its last author.
 */
const ROOT_EXTRACTORS: Readonly<
  Record<
    string,
    (
      task: FailedTask,
      batches: readonly TrainFailureBatch[],
    ) => readonly Resolution[]
  >
> = {
  "cap-ratchet": (task, batches) =>
    captures(task.lines, /^FAIL max-lines (\S+) grew/u).map((path) =>
      changedFile(batches, [path], task.id),
    ),
  "lint-ratchet": (task, batches) =>
    captures(task.lines, /^FAIL \S+ new offender (\S+?):/u).map((path) =>
      changedFile(batches, [path], task.id),
    ),
  "check-system-budgets": (task, batches) =>
    captures(task.lines, /^(packages\/[^\s:]+) \([^)]*\): .* ceiling /u).map(
      (dir) =>
        changedDirectory(batches, dir, `${task.id}: ${dir} over its ceiling`),
    ),
  "check-test-standardization": (task, batches) =>
    captures(task.lines, /^(packages\/\S+\/ci-tests\.json)\b/u).map((path) => {
      const byFile = changedFile(batches, [path], task.id);
      return "why" in byFile
        ? changedDirectory(
            batches,
            nodePath.posix.dirname(path),
            `${task.id}: ${path} is missing a step`,
          )
        : byFile;
    }),
};

function attribute(
  task: FailedTask,
  batches: readonly TrainFailureBatch[],
): Resolution {
  if (task.pkg === "//") {
    // A ratchet judging every file reports what another batch's rule change
    // made visible, so the named file's author is not the one at fault.
    if (task.lines.some((line) => line.includes("touches the rules"))) {
      return { why: `${task.id} judged every file after a rule change` };
    }
    const extract = ROOT_EXTRACTORS[task.task];
    return extract === undefined
      ? { why: `${task.id} is not an attributable root task` }
      : agree(extract(task, batches));
  }
  const paths = diagnosticPaths(task);
  const named = new Set(paths);
  if (batchesTouching(batches, (file) => named.has(file)).length > 0) {
    return changedFile(batches, paths, task.id);
  }
  // Lint names the file at fault, so an untouched one was already broken.
  if (/^lint(?::|$)/u.test(task.task)) {
    return { why: `${task.id} names no file that a batch changed` };
  }
  return changedDirectory(
    batches,
    task.dir,
    `${task.id}: only batch touching ${task.dir}/`,
  );
}

/**
 * A browser step stopped by its time limit with nothing reported as failing.
 * Finished tasks are cached, so running it again is much cheaper than bisecting.
 */
function ranOutOfTime(step: TrainFailedStep): boolean {
  return (
    step.name.startsWith("playwright-") &&
    step.exitCode === TIME_LIMIT_EXIT &&
    !REPORTED_FAILURE.test(stripVTControlCharacters(step.log))
  );
}

// Import changes elsewhere can affect both Knip and aggregate coverage.
// This is a test order suggestion, never a reason to evict a member.
function advisorySplit(
  tasks: readonly FailedTask[],
  batches: readonly TrainFailureBatch[],
): TrainFailureVerdict | undefined {
  const [task] = tasks;
  if (task === undefined || tasks.length !== 1 || batches.length < 3) return;
  if (task.id === "//#knip") {
    const paths = unusedKnipPaths(task.lines);
    const hit = agree(
      paths.map((path) => changedFile(batches, [path], task.id)),
    );
    if ("why" in hit) return;
    return {
      kind: "split",
      batchId: hit.batchId,
      evidence: `Knip named files changed only by ${hit.batchId}`,
    };
  }
  if (task.id !== "//#script-coverage") return;
  if (rootCoverageFailed(task.lines)) return rootCoverageSplit(batches);
  const report = scriptTestReport(task.lines);
  if (report === undefined) return;
  const paths = diagnosticPaths({ ...task, lines: report });
  if (paths.some((path) => path.startsWith("../") || path.startsWith("/")))
    return;
  const hit = changedFile(
    batches,
    paths.map((path) => `scripts/${path}`),
    task.id,
  );
  if ("why" in hit) return;
  return {
    kind: "split",
    batchId: hit.batchId,
    evidence: `only ${hit.batchId} changed a file in the scripts test failure trace`,
  };
}

function failedWorkspaceTest(task: FailedTask, exitCode: number): boolean {
  // Vitest can include stack frames from a harness outside the checkout.
  // Keep every repository path, including paths into sibling workspaces.
  const paths = diagnosticPaths(task).filter((path) => !path.startsWith("../"));
  if (paths.some((path) => !path.startsWith(`${task.dir}/`))) return false;
  const vitest =
    exitCode === 1 && paths.length > 0 && failureBlocks(task.lines).length > 0;
  const cargo =
    exitCode === 101 &&
    task.lines.some((line) =>
      /^test result: FAILED\. \d+ passed; [1-9]\d* failed;/u.test(line),
    );
  return vitest || cargo;
}

// A shared input prevents attribution. If a single test task failed and
// only one batch touched its workspace, try that whole batch separately.
function workspaceTestSplit(
  steps: readonly TrainFailedStep[],
  tasks: readonly FailedTask[],
  batches: readonly TrainFailureBatch[],
  batchId: string | undefined,
): TrainFailureVerdict | undefined {
  const [step] = steps;
  const [task] = tasks;
  if (
    batchId === undefined ||
    batches.length < 3 ||
    batches.some(({ members }) => members.length === 0) ||
    steps.length !== 1 ||
    step?.name !== "verify" ||
    tasks.length !== 1 ||
    task?.task !== "test:ci" ||
    task.pkg === "//" ||
    !task.dir.startsWith("packages/")
  )
    return;
  if (!failedWorkspaceTest(task, step.exitCode)) return;
  return {
    kind: "split",
    batchId,
    evidence: `${task.id} failed. Only ${batchId} touched ${task.dir}/. Another batch changed a shared input`,
  };
}

/** Decide what a failed Merge Train pipeline should do before bisecting. */
export function classifyTrainFailure(input: {
  readonly steps: readonly TrainFailedStep[];
  readonly batches: readonly TrainFailureBatch[];
}): TrainFailureVerdict {
  if (input.steps.length === 0) {
    return { kind: "bisect", why: "no failed step" };
  }
  const install = frozenInstallSplit(input.steps, input.batches);
  if (install !== undefined) return install;
  const timedOut = new Set(input.steps.filter((step) => ranOutOfTime(step)));
  const tasks: FailedTask[] = [];
  for (const step of input.steps) {
    if (timedOut.has(step)) continue;
    const parsed = parseStep(step.log);
    if (!Array.isArray(parsed)) return { kind: "bisect", why: parsed.why };
    tasks.push(...parsed);
  }
  if (tasks.every((task) => isTransient(task))) return { kind: "retry" };

  if (input.batches.length < 2) {
    return { kind: "bisect", why: "nothing to attribute in a single batch" };
  }
  const unreadable = input.batches.some((batch) =>
    batch.members.some((member) => member.files === null),
  );
  if (unreadable) {
    return { kind: "bisect", why: "a batch's changed files are unknown" };
  }
  const split = advisorySplit(tasks, input.batches);
  if (split !== undefined) return split;
  const blame = agree(tasks.map((task) => attribute(task, input.batches)));
  if (!("why" in blame)) return { kind: "culprit", ...blame };
  return (
    workspaceTestSplit(
      input.steps,
      tasks,
      input.batches,
      blame.workspaceBatchId,
    ) ?? { kind: "bisect", why: blame.why }
  );
}
