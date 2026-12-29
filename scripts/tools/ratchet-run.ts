/**
 * The command-line driver shared by value ratchets: resolve what the run
 * judges, measure, then check against or update the baseline. The comparison
 * and update rules live in `value-ratchet.ts`.
 */

import {
  changedFiles,
  type Environment,
  resolveChangeBase,
  textAt,
} from "./change-scope.ts";
import {
  compareTargets,
  compareToBaseline,
  describeIncrease,
  findIncreases,
  judgedGroups,
  mergeJudged,
  parseBaseline,
  parseRatchetFlags,
  readBaseline,
  refusedIncreases,
  restrictValues,
  serializeBaseline,
  type Baseline,
  type ChangeScope,
  type RatchetFlags,
  type RatchetSpec,
  type RatchetValues,
} from "./value-ratchet.ts";

export type RatchetRun = {
  spec: RatchetSpec;
  baselinePath: string;
  argv: readonly string[];
  measure: () => Promise<RatchetValues>;
  /**
   * What the change touches. Called only without `--all`; it must throw when
   * the base cannot be resolved, never return an empty scope instead.
   */
  changeScope: () => Promise<ChangeScope>;
  log: (line: string) => void;
};

export function summarize(spec: RatchetSpec, current: RatchetValues): string {
  const counts = spec.rules.map(
    (rule) => `${rule} ${String(current.get(rule)?.size ?? 0)}`,
  );
  const total = spec.rules.reduce(
    (sum, rule) => sum + (current.get(rule)?.size ?? 0),
    0,
  );
  return `${spec.name}: ${String(total)} entries (${counts.join(", ")})`;
}

/** What one run compares: the whole tree, or the judged groups of each side. */
type Judgement = {
  /** Undefined when every group is judged. */
  groups: ReadonlySet<string> | undefined;
  baseline: Baseline;
  current: RatchetValues;
};

function judge(
  spec: RatchetSpec,
  baseline: Baseline,
  current: RatchetValues,
  groups: ReadonlySet<string> | undefined,
): Judgement {
  if (groups === undefined) {
    return { groups, baseline, current };
  }
  return {
    groups,
    baseline: {
      targets: baseline.targets,
      values: restrictValues(spec, baseline.values, groups),
    },
    current: restrictValues(spec, current, groups),
  };
}

function describeScope(
  spec: RatchetSpec,
  scope: ChangeScope | undefined,
  groups: ReadonlySet<string> | undefined,
): string {
  if (scope === undefined) {
    return `${spec.name}: judging every file (--all)`;
  }
  if (groups === undefined) {
    return `${spec.name}: the targets changed since ${scope.base}; judging every file`;
  }
  return `${spec.name}: judging ${String(groups.size)} file(s) changed since ${scope.base}; \`--all\` judges every file`;
}

async function applyUpdate(
  run: RatchetRun,
  baseline: Baseline,
  flags: RatchetFlags,
  judgement: Judgement,
): Promise<number> {
  const { groups } = judgement;
  const targetFailures =
    groups === undefined ? [] : compareTargets(run.spec, baseline);
  if (targetFailures.length > 0) {
    for (const failure of targetFailures) {
      run.log(failure);
    }
    return 1;
  }
  const refused = refusedIncreases(
    run.spec,
    judgement.baseline,
    judgement.current,
    flags,
  );
  if (refused.length > 0) {
    for (const increase of refused) {
      run.log(`REFUSED ${describeIncrease(increase)}`);
    }
    run.log(
      `\n${run.spec.name} --update refused to write: the offenders above got worse. Fix them, or for a deliberate, reviewed increase add --allow-increase.`,
    );
    return 1;
  }
  const next =
    groups === undefined
      ? judgement.current
      : mergeJudged(run.spec, baseline.values, judgement.current, groups);
  await Bun.write(run.baselinePath, serializeBaseline(run.spec, next));
  run.log(`${run.baselinePath} updated`);
  return 0;
}

/** Run a ratchet check or update; returns the process exit code. */
export async function runRatchet(run: RatchetRun): Promise<number> {
  const flags = parseRatchetFlags(run.spec, run.argv);
  // Resolve the change before measuring, so a missing base fails fast.
  const scope = flags.all ? undefined : await run.changeScope();
  const current = await run.measure();
  const baseline = await readBaseline(run.baselinePath);
  const groups =
    scope === undefined ? undefined : judgedGroups(run.spec, scope, baseline);
  const judgement = judge(run.spec, baseline, current, groups);
  run.log(summarize(run.spec, current));
  run.log(describeScope(run.spec, scope, groups));
  if (flags.update) {
    return applyUpdate(run, baseline, flags, judgement);
  }
  const failures = compareToBaseline(
    run.spec,
    judgement.baseline,
    judgement.current,
  );
  if (failures.length === 0) {
    run.log(`${run.spec.name} passed`);
    return 0;
  }
  for (const failure of failures) {
    run.log(failure);
  }
  const worse = findIncreases(run.spec, judgement.baseline, judgement.current);
  run.log(
    worse.length === 0
      ? `\nNothing got worse. Record the change with \`bun run ${run.spec.name} --update\`.`
      : `\n${String(worse.length)} offender group(s) got worse. Bring them back under the baseline, or for a deliberate, reviewed increase run \`bun run ${run.spec.name} --update --allow-increase\`.`,
  );
  return 1;
}

/** The baseline committed at `base`, or undefined when `base` predates it. */
async function baselineAt(
  repoRoot: string,
  base: string,
  baselineFile: string,
): Promise<Baseline | undefined> {
  const text = await textAt(repoRoot, base, baselineFile);
  return text === undefined ? undefined : parseBaseline(JSON.parse(text));
}

type ChangeScopeOptions = {
  /** Ratchet name, for error messages. */
  name: string;
  repoRoot: string;
  env: Environment;
  /** Baseline path relative to `repoRoot`. */
  baselineFile: string;
};

/** What the working tree changes relative to its merge base. */
export async function resolveChangeScope(
  options: ChangeScopeOptions,
): Promise<ChangeScope> {
  const base = await resolveChangeBase(
    options.name,
    options.repoRoot,
    options.env,
  );
  return {
    base,
    groups: await changedFiles(options.repoRoot, base),
    baseBaseline: await baselineAt(
      options.repoRoot,
      base,
      options.baselineFile,
    ),
  };
}
