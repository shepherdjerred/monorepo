/**
 * The budget rules. The headroom table lives here and not in the data file, so
 * a change cannot grant itself slack without editing the check.
 */

import {
  BUDGET_NUMBERS,
  BUDGETS_FILE,
  type BudgetMode,
  type BudgetNumber,
  type BudgetNumbers,
  type BudgetRow,
  type BudgetRows,
} from "./schema.ts";

/** A workspace with more source lines than this needs a row. */
export const ROW_THRESHOLD = 3000;

const COMMAND = "bun run check-system-budgets -- --write";

/** The larger of a share of the baseline and a fixed amount. */
type Headroom = { readonly rate: number; readonly atLeast: number };

const share = (rate: number, atLeast = 0): Headroom => ({ rate, atLeast });
const fixed = (atLeast: number): Headroom => ({ rate: 0, atLeast });

const HEADROOM: Readonly<
  Record<BudgetMode, Readonly<Record<BudgetNumber, Headroom>>>
> = {
  growing: {
    sourceLines: share(0.1, 1000),
    modules: share(0.1, 10),
    transitivePairs: share(0.1, 100),
    edgesPerModule: fixed(0.1),
    exports: share(0.05, 10),
    entryPoints: fixed(1),
    versionedIds: fixed(2),
    workspaceDeps: fixed(1),
  },
  frozen: {
    sourceLines: share(0.01),
    modules: share(0.01),
    transitivePairs: share(0.01),
    edgesPerModule: fixed(0.02),
    exports: share(0.01),
    entryPoints: fixed(0),
    versionedIds: fixed(0),
    workspaceDeps: fixed(0),
  },
};

export function headroomOf(
  mode: BudgetMode,
  number: BudgetNumber,
  baseline: number,
): number {
  const { rate, atLeast } = HEADROOM[mode][number];
  return Math.max(Math.floor(baseline * rate), atLeast);
}

/** Two decimals: what `edgesPerModule` is stored with, exact for counts. */
export const round = (value: number): number => Math.round(value * 100) / 100;

type Breach = {
  readonly number: BudgetNumber;
  readonly side: "above" | "below";
  readonly measured: number;
  readonly limit: number;
  readonly baseline: number;
  readonly headroom: number;
};

/** The numbers outside baseline plus or minus headroom. */
export function breaches(row: BudgetRow, measured: BudgetNumbers): Breach[] {
  return BUDGET_NUMBERS.flatMap((number): Breach[] => {
    const baseline = row.baseline[number];
    const headroom = headroomOf(row.mode, number, baseline);
    const value = measured[number];
    const ceiling = round(baseline + headroom);
    const floor = round(baseline - headroom);
    const common = { number, measured: value, baseline, headroom };
    if (value > ceiling) return [{ ...common, side: "above", limit: ceiling }];
    if (value < floor) return [{ ...common, side: "below", limit: floor }];
    return [];
  });
}

/** Every measurable workspace's numbers, and why the others have none. */
export type Measurements = {
  readonly numbers: ReadonlyMap<string, BudgetNumbers>;
  readonly unmeasured: ReadonlyMap<string, string>;
};

/** What the rows are compared with, when the file existed at the merge base. */
export type BudgetComparison = {
  readonly rows: BudgetRows;
  /** Whether a changed baseline must equal the measured numbers. */
  readonly exact: boolean;
};

/**
 * Whether this run judges one change on its own.
 *
 * A baseline a change writes has to equal what that change measures. A Merge
 * Train, a push to main and a pull request stacked on another branch compare
 * several changes with one base: a row the first change wrote exactly may have
 * drifted, within headroom, through the second. Nothing in the tree tells that
 * from padding, so there only the headroom applies, which still bounds the row
 * on both sides.
 *
 * A ready pull request normally gets its full checks only in a train, so the
 * exact rule is enforced by the pre-commit hook and by local runs, which carry
 * no pipeline event. A pull request into main that does run the full checks on
 * its own is held to it too.
 */
export function judgesOneChange(
  env: Readonly<Record<string, string | undefined>>,
): boolean {
  const event = env["CI_PIPELINE_EVENT"]?.trim() ?? "";
  if (event === "") return true;
  return (
    (event === "pull_request" || event === "pull_request_metadata") &&
    env["CI_COMMIT_TARGET_BRANCH"] === env["CI_REPO_DEFAULT_BRANCH"]
  );
}

function breachMessage(workspace: string, row: BudgetRow, b: Breach): string {
  const subject = `${workspace} (${row.mode}): ${b.number} is ${String(b.measured)}`;
  return b.side === "above"
    ? `${subject}, ceiling ${String(b.limit)} (baseline ${String(b.baseline)} + ${String(b.headroom)}).
  Reduce it, or record the growth in this PR:
    ${COMMAND} ${workspace}
  then set "reason" on that row in ${BUDGETS_FILE}. The automated reviewer reads that diff.`
    : `${subject}, below the floor ${String(b.limit)} (baseline ${String(b.baseline)} - ${String(b.headroom)}).
  The baseline is stale. Run:
    ${COMMAND} ${workspace}`;
}

const differs = (left: BudgetNumbers, right: BudgetNumbers): BudgetNumber[] =>
  BUDGET_NUMBERS.filter((number) => left[number] !== right[number]);

/** A new row, a thawed row or a raised number needs a reason of its own. */
function reasonViolations(
  workspace: string,
  row: BudgetRow,
  before: BudgetRow | undefined,
): string[] {
  if (row.reason !== null && row.reason !== before?.reason) return [];
  const why: string[] = [];
  if (before === undefined) {
    why.push("new row");
  } else {
    if (before.mode === "frozen" && row.mode === "growing")
      why.push("mode frozen -> growing");
    const raised = BUDGET_NUMBERS.filter(
      (number) => row.baseline[number] > before.baseline[number],
    ).map(
      (number) =>
        `${number} ${String(before.baseline[number])} -> ${String(row.baseline[number])}`,
    );
    if (raised.length > 0) why.push(`baseline raised: ${raised.join(", ")}`);
  }
  return why.length === 0
    ? []
    : [
        `${workspace} (${row.mode}): needs a new "reason" (${why.join("; ")}).
  Write why this growth is needed. The reason must differ from the one at the merge base.`,
      ];
}

/** A baseline this change wrote is exactly what it measures: no padding. */
function paddingViolations(
  workspace: string,
  row: BudgetRow,
  before: BudgetRow | undefined,
  measured: BudgetNumbers,
): string[] {
  if (
    before !== undefined &&
    differs(row.baseline, before.baseline).length === 0
  )
    return [];
  const wrong = differs(row.baseline, measured);
  if (wrong.length === 0) return [];
  const detail = wrong
    .map(
      (number) =>
        `${number}: file ${String(row.baseline[number])}, measured ${String(measured[number])}`,
    )
    .join("; ");
  return [
    `${workspace}: this change wrote the row, but its baseline is not the measured values (${detail}).
  Do not hand-edit numbers. Run:
    ${COMMAND} ${workspace}`,
  ];
}

function rowViolations(
  workspace: string,
  row: BudgetRow,
  measured: Measurements,
  base: BudgetComparison | undefined,
): string[] {
  const numbers = measured.numbers.get(workspace);
  if (numbers === undefined) {
    const why = measured.unmeasured.get(workspace);
    return [
      why === undefined
        ? `${BUDGETS_FILE} has a row for "${workspace}", which is not a workspace in package.json. Delete the row.`
        : `${BUDGETS_FILE} has a row for "${workspace}", which cannot be measured: ${why}.`,
    ];
  }
  const outside = breaches(row, numbers).map((breach) =>
    breachMessage(workspace, row, breach),
  );
  if (base === undefined) return outside;
  const before = base.rows[workspace];
  return [
    ...outside,
    ...reasonViolations(workspace, row, before),
    ...(base.exact ? paddingViolations(workspace, row, before, numbers) : []),
  ];
}

/** Every broken rule. `base` is undefined when the file is new. */
export function evaluate(
  rows: BudgetRows,
  measured: Measurements,
  base: BudgetComparison | undefined,
): string[] {
  const missing = [...measured.numbers]
    .filter(
      ([workspace, { sourceLines }]) =>
        sourceLines > ROW_THRESHOLD && rows[workspace] === undefined,
    )
    .map(
      ([workspace, { sourceLines }]) =>
        `${workspace}: ${String(sourceLines)} source lines and no row (a workspace without a row may hold at most ${String(ROW_THRESHOLD)}).
  ${COMMAND} ${workspace}
  then set "reason" on the new row.`,
    );
  return [
    ...missing,
    ...Object.entries(rows).flatMap(([workspace, row]) =>
      rowViolations(workspace, row, measured, base),
    ),
  ];
}

/**
 * The rows after `--write`: named workspaces take their measured numbers. With
 * no names, only what fails is written: missing rows, rows outside headroom
 * and rows of workspaces that are gone. Rows within headroom keep their
 * baseline, so an unrelated change does not rewrite them.
 */
export function writeRows(
  rows: BudgetRows,
  measured: Measurements,
  named: readonly string[],
): BudgetRows {
  const written = new Map(Object.entries(rows));
  const write = (workspace: string, baseline: BudgetNumbers): void => {
    const row = rows[workspace];
    written.set(workspace, {
      mode: row?.mode ?? "growing",
      baseline,
      reason: row?.reason ?? null,
    });
  };
  for (const workspace of named) {
    const numbers = measured.numbers.get(workspace);
    if (numbers === undefined)
      throw new Error(
        `${workspace}: ${measured.unmeasured.get(workspace) ?? "not a workspace in package.json"}`,
      );
    if (rows[workspace] === undefined && numbers.sourceLines <= ROW_THRESHOLD)
      throw new Error(
        `${workspace}: ${String(numbers.sourceLines)} source lines need no row`,
      );
    write(workspace, numbers);
  }
  if (named.length > 0) return Object.fromEntries(written);

  for (const [workspace, numbers] of measured.numbers) {
    const row = rows[workspace];
    const stale =
      row === undefined
        ? numbers.sourceLines > ROW_THRESHOLD
        : breaches(row, numbers).length > 0;
    if (stale) write(workspace, numbers);
  }
  for (const workspace of Object.keys(rows)) {
    if (!measured.numbers.has(workspace)) written.delete(workspace);
  }
  return Object.fromEntries(written);
}
