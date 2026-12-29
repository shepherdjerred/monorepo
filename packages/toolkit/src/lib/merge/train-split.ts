import nodePath from "node:path";
import { stripVTControlCharacters } from "node:util";
import { TRAIN_GATES_STEP } from "@shepherdjerred/ops-model/merge-train.ts";
import type {
  TrainFailedStep,
  TrainFailureBatch,
  TrainFailureVerdict,
} from "./train-failure-types.ts";

/** Every batch with a PR whose changed files match, with its first such PR. */
export function batchesTouching(
  batches: readonly TrainFailureBatch[],
  matches: (file: string) => boolean,
): { batchId: string; pr: number }[] {
  return batches.flatMap(({ batchId, members }) => {
    const hit = members.find(
      ({ files }) => files?.some((f) => matches(f)) === true,
    );
    return hit === undefined ? [] : [{ batchId, pr: hit.pr }];
  });
}

const LOCK_INPUT =
  /^(?:bun\.lockb?|(?:.+\/)?(?:package\.json|bunfig\.toml)|patches\/.+|ci\/scripts\/bun-install\.sh)$/u;
const FROZEN_ERROR = "error: lockfile had changes, but lockfile is frozen";
// Match the terminal diagnostic emitted by ci/scripts/bun-install.sh.
const FAILED_INSTALL =
  /^CI_INSTALL_DIAGNOSTIC \{"schemaVersion":1,"elapsedSeconds":\d+,"exitCode":1\}$/u;
// run-with-diagnostics.ts may publish the verify report on the way out.
const VERIFY_REPORT =
  /^CI task diagnostics: ci-handoff\/[1-9]\d*\/diagnostics-verify\.json$/u;

function failedFrozenInstall(step: TrainFailedStep): boolean {
  if (step.exitCode !== 1) return false;
  const lines = stripVTControlCharacters(step.log).trimEnd().split(/\r?\n/u);
  if (step.name === "verify" && VERIFY_REPORT.test(lines.at(-1) ?? ""))
    lines.pop();
  const errors = lines.filter((line) => line.startsWith("error:"));
  return (
    errors.length === 1 &&
    errors[0] === FROZEN_ERROR &&
    FAILED_INSTALL.test(lines.at(-1) ?? "")
  );
}

// Match Hub's splitForBisect midpoint over included batches. Each stack counts once.
function halvingKeepsTogether(
  batches: readonly TrainFailureBatch[],
  first: string,
  second: string,
): boolean {
  const ids = batches.map((batch) => batch.batchId);
  const prs = batches.flatMap(({ members }) => members.map(({ pr }) => pr));
  if (new Set(ids).size !== ids.length || new Set(prs).size !== prs.length)
    return false;
  const left = new Set(ids.slice(0, Math.floor(ids.length / 2)));
  return left.has(first) === left.has(second);
}

// The shared install can fail before train-gates runs its attribution code.
// Input changes can suggest a test order, never prove fault.
export function frozenInstallSplit(
  steps: readonly TrainFailedStep[],
  batches: readonly TrainFailureBatch[],
): TrainFailureVerdict | undefined {
  if (
    batches.length < 3 ||
    !steps.some((step) => step.name === TRAIN_GATES_STEP) ||
    !steps.every((step) => failedFrozenInstall(step)) ||
    batches.some(
      ({ members }) =>
        members.length === 0 || members.some(({ files }) => files === null),
    )
  )
    return;
  const owners = batchesTouching(batches, (file) => LOCK_INPUT.test(file));
  const [owner, later] = owners;
  if (owner === undefined || owners.length > 2) return;
  if (later !== undefined) {
    if (!halvingKeepsTogether(batches, owner.batchId, later.batchId)) return;
    return {
      kind: "split",
      batchId: later.batchId,
      evidence: `frozen install failed and halving would keep both batches that changed Bun inputs together (${owner.batchId}, ${later.batchId})`,
    };
  }
  const { batchId } = owner;
  return {
    kind: "split",
    batchId,
    evidence: `frozen install failed and only ${batchId} changed Bun inputs`,
  };
}

const KNIP_PATHS = new Map([
  ["files", /^(\S+\.[cm]?[jt]sx?)$/u],
  [
    "exports",
    /^[$A-Z_a-z][$\w]*\s+(?:[$A-Z_a-z][$\w]*\s+)?(?:class|enum|function|variable)\s+(\S+\.[cm]?[jt]sx?):[1-9]\d*:[1-9]\d*$/u,
  ],
  [
    "exported types",
    /^\S+\s+(?:type|interface)\s+(\S+\.[cm]?[jt]sx?):\d+:\d+$/u,
  ],
  ["subpaths", /^#\S+\s+(\S+\/package\.json):\d+:\d+$/u],
]);

/** A report about an unused export can also mean a consumer was removed.
 * Use the paths for split order only. Require one complete, known section. */
function unusedKnipPaths(lines: readonly string[]): string[] {
  const headers = lines.filter((line) => /^\S.* \(\d+\)$/u.test(line));
  const [header] = headers;
  if (header === undefined || headers.length !== 1) return [];
  const match = /^Unused ([a-z ]+) \(([1-9]\d*)\)$/u.exec(header);
  if (match === null) return [];
  const pattern = KNIP_PATHS.get(match[1] ?? "");
  if (pattern === undefined) return [];
  const start = lines.indexOf(header) + 1;
  const paths: string[] = [];
  for (const line of lines.slice(start)) {
    // The command wrapper prints a numbered source excerpt after Knip exits.
    if (/^\s*\d+ \|/u.test(line)) break;
    if (line.trim() === "") continue;
    const path = pattern.exec(line)?.[1];
    if (path === undefined) return [];
    paths.push(path);
  }
  return paths.length === Number(match[2]) ? [...new Set(paths)] : [];
}

function failedTestsHeading(lines: readonly string[]) {
  const headings = lines.filter((line) => /^\s*⎯+ Failed /u.test(line));
  const [heading] = headings;
  if (heading === undefined || headings.length !== 1) return;
  const count = /^\s*⎯+ Failed Tests ([1-9]\d*) ⎯+\s*$/u.exec(heading)?.[1];
  if (count === undefined) return;
  return { count, index: lines.indexOf(heading) };
}

// The coverage runner invokes Vitest from scripts/. Only use one complete
// exception report. Several tests can share that exception and its trace.
function scriptTestReport(lines: readonly string[]): string[] | undefined {
  const header = failedTestsHeading(lines);
  if (header === undefined) return;
  const tail = lines.slice(header.index + 1);
  const end = tail.findIndex((line) => /^\s*⎯+\[1\/1\]⎯+\s*$/u.test(line));
  if (end === -1) return;
  const report = tail.slice(0, end + 1);
  const names = report.filter((line) => /^\s*FAIL\s/u.test(line));
  if (
    names.length !== Number(header.count) ||
    names.some(
      (line) => !/^\s*FAIL\s+[\w./-]+\.test\.[cm]?[jt]sx?\s+>/u.test(line),
    )
  )
    return;
  return report;
}

const COVERAGE_FAILURE =
  /^ERROR: Coverage for (?:functions|lines|statements|branches) \([\d.]+%\) does not meet global threshold/u;

function singleOwner(
  batches: readonly TrainFailureBatch[],
  matches: (file: string) => boolean,
): string | undefined {
  const [owner, second] = batchesTouching(batches, matches);
  return second === undefined ? owner?.batchId : undefined;
}

// Aggregate checks suggest a test order. They never prove who broke the build.
export function advisorySplit(
  task: TestTask | undefined,
  batches: readonly TrainFailureBatch[],
  diagnosticPaths: (task: TestTask) => string[],
): TrainFailureVerdict | undefined {
  if (task === undefined) return;
  const { id, lines } = task;
  if (id === "//#knip") {
    // Every named file must identify the same single owner.
    const owners = new Set(
      unusedKnipPaths(lines).map((path) =>
        singleOwner(batches, (file) => file === path),
      ),
    );
    const [batchId] = owners;
    if (batchId === undefined || owners.size !== 1) return;
    return {
      kind: "split",
      batchId,
      evidence: `Knip named files changed only by ${batchId}`,
    };
  }
  if (id !== "//#script-coverage") return;
  const prefix = "Checking migrated scripts in ";
  const runs = lines.filter((line) => line.startsWith(prefix));
  if (runs.length !== 1 || runs[0]?.trim() !== `${prefix}scripts`) return;
  const coverage = lines.some((line) => COVERAGE_FAILURE.test(line));
  let batchId: string | undefined;
  if (coverage) {
    batchId = singleOwner(batches, (file) =>
      /^(?:ci\/)?scripts\/.*\.[cm]?[jt]sx?$/u.test(file),
    );
  } else {
    const report = scriptTestReport(lines);
    if (report === undefined) return;
    const paths = diagnosticPaths({ ...task, lines: report });
    if (paths.some((path) => path.startsWith("../") || path.startsWith("/")))
      return;
    const files = new Set(paths.map((path) => `scripts/${path}`));
    batchId = singleOwner(batches, (file) => files.has(file));
  }
  if (batchId === undefined) return;
  return {
    kind: "split",
    batchId,
    evidence: coverage
      ? `only ${batchId} changed scripts source under the failing global threshold`
      : `only ${batchId} changed a file in the scripts test failure trace`,
  };
}

export const VITEST_FRAME =
  /^\s*❯ (?:[^ ():]+ )*([^ ():]+\.[cm]?[jt]sx?):\d+:\d+\s*$/u;

/**
 * Vitest ends a run with one block per failure: its FAIL lines, the error, then
 * a `⎯[1/1]⎯` rule. Output of passing tests comes before and is noise.
 */
export function failureBlocks(lines: readonly string[]): string[][] {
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

type TestTask = {
  readonly id: string;
  readonly dir: string;
  readonly lines: readonly string[];
};

// Only accept relative Vitest paths. A repository-qualified path must not
// be mistaken for a subdirectory of the current workspace.
function reportPath(dir: string, raw = ""): string | undefined {
  if (!/^[\w.-][\w./-]*$/u.test(raw) || raw.includes("node_modules")) return;
  return raw.startsWith("packages/")
    ? nodePath.posix.normalize(raw)
    : nodePath.posix.join(dir, raw);
}

function localFailure(
  block: readonly string[],
  dir: string,
  marker: string,
  frames: Set<string>,
): boolean {
  const test =
    /^\s*FAIL\s+([\w./-]+\.(?:test|spec)\.[cm]?[jt]sx?)\s+>\s+\S/u.exec(
      block[0] ?? "",
    )?.[1];
  const end = /^\s*⎯+\[(\d+\/\d+)\]⎯+\s*$/u.exec(block.at(-1) ?? "")?.[1];
  if (end !== marker || reportPath(dir, test)?.startsWith(`${dir}/`) !== true)
    return false;
  return block.slice(1).every((line) => {
    if (/^\s*FAIL\s/u.test(line)) return false;
    if (!/^\s*❯/u.test(line)) return true;
    const frame = reportPath(dir, VITEST_FRAME.exec(line)?.[1]);
    if (frame === undefined) return false;
    frames.add(frame);
    return true;
  });
}

// Require one complete report and one workspace test per numbered failure.
function groupedTestReport(task: TestTask, frames: Set<string>): boolean {
  const header = failedTestsHeading(task.lines);
  if (header === undefined) return false;
  const { count, index } = header;
  const blocks = failureBlocks(task.lines);
  if (count !== String(blocks.length)) return false;
  const markers = task.lines.filter((line) => /^\s*⎯+\[/u.test(line));
  if (blocks.length !== markers.length) return false;
  const first = task.lines.findIndex((line) => /^\s*FAIL\s/u.test(line));
  if (first < index) return false;
  return blocks.every((block, i) =>
    localFailure(block, task.dir, `${String(i + 1)}/${count}`, frames),
  );
}

// Called only for an advisory split after the workspace owner and a change
// to shared inputs have already been established.
export function groupedWorkspaceTest(
  task: TestTask,
  batches: readonly TrainFailureBatch[],
  batchId: string,
  paths: readonly string[],
): boolean {
  const root = /^(packages\/[\w-]+)(?:\/[\w-]+)*$/u.exec(task.dir)?.[1];
  const members = batches.flatMap((batch) => batch.members);
  if (
    root === undefined ||
    !/^[^#\s]+#test:ci:[a-z][a-z0-9-]*$/u.test(task.id) ||
    members.some(({ files }) => files?.length === 0) ||
    new Set(members.map((member) => member.pr)).size !== members.length ||
    new Set(batches.map((batch) => batch.batchId)).size !== batches.length
  )
    return false;
  const frames = new Set<string>();
  if (!groupedTestReport(task, frames)) return false;
  // A nested workspace can exercise scripts in its enclosing package.
  // Only allow that wider trace when no other batch touched that package.
  const outside = paths.filter((path) => !path.startsWith(`${task.dir}/`));
  if (outside.length === 0) return true;
  for (const path of outside) {
    if (!frames.has(path) || !path.startsWith(`${root}/scripts/`)) return false;
  }
  const others = batches.filter((batch) => batch.batchId !== batchId);
  return (
    batchesTouching(others, (file) => file.startsWith(`${root}/`)).length === 0
  );
}
