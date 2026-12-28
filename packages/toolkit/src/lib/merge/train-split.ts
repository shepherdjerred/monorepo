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
  return batches.flatMap((batch) => {
    const member = batch.members.find(
      (candidate) => candidate.files?.some((file) => matches(file)) === true,
    );
    return member === undefined
      ? []
      : [{ batchId: batch.batchId, pr: member.pr }];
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

/** A report about an unused export can also mean a consumer was removed.
 * Use the paths for split order only. Require one complete, known section. */
export function unusedKnipPaths(lines: readonly string[]): string[] {
  const headers = lines.filter((line) => /^\S.* \(\d+\)$/u.test(line));
  const [header] = headers;
  if (header === undefined || headers.length !== 1) return [];
  const match = /^Unused (files|exported types) \(([1-9]\d*)\)$/u.exec(header);
  if (match === null) return [];
  const pattern =
    match[1] === "files"
      ? /^(\S+\.[cm]?[jt]sx?)$/u
      : /^\S+\s+(?:type|interface)\s+(\S+\.[cm]?[jt]sx?):\d+:\d+$/u;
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

function ranRootScripts(lines: readonly string[]): boolean {
  const runs = lines.filter((line) =>
    line.startsWith("Checking migrated scripts in "),
  );
  return (
    runs.length === 1 &&
    runs[0]?.trim() === "Checking migrated scripts in scripts"
  );
}

// The coverage runner invokes Vitest from scripts/. Only use one complete
// exception report. Several tests can share that exception and its trace.
export function scriptTestReport(
  lines: readonly string[],
): string[] | undefined {
  if (!ranRootScripts(lines)) return;
  const headings = lines.filter((line) => /^\s*⎯+ Failed /u.test(line));
  const [heading] = headings;
  if (heading === undefined || headings.length !== 1) return;
  const count = /^\s*⎯+ Failed Tests ([1-9]\d*) ⎯+\s*$/u.exec(heading)?.[1];
  if (count === undefined) return;
  const tail = lines.slice(lines.indexOf(heading) + 1);
  const end = tail.findIndex((line) => /^\s*⎯+\[1\/1\]⎯+\s*$/u.test(line));
  if (end === -1) return;
  const report = tail.slice(0, end + 1);
  const names = report.filter((line) => /^\s*FAIL\s/u.test(line));
  if (
    names.length !== Number(count) ||
    names.some(
      (line) => !/^\s*FAIL\s+[\w./-]+\.test\.[cm]?[jt]sx?\s+>/u.test(line),
    )
  )
    return;
  return report;
}

export function rootCoverageFailed(lines: readonly string[]): boolean {
  return (
    ranRootScripts(lines) &&
    lines.some((line) =>
      /^ERROR: Coverage for (?:functions|lines|statements|branches) \([\d.]+%\) does not meet global threshold/u.test(
        line,
      ),
    )
  );
}

export function rootCoverageSplit(
  batches: readonly TrainFailureBatch[],
): TrainFailureVerdict | undefined {
  const owners = batchesTouching(batches, (file) =>
    /^(?:ci\/)?scripts\/.*\.[cm]?[jt]sx?$/u.test(file),
  );
  const [owner] = owners;
  if (owner === undefined || owners.length !== 1) return;
  return {
    kind: "split",
    batchId: owner.batchId,
    evidence: `only ${owner.batchId} changed scripts source under the failing global threshold`,
  };
}
