/**
 * Shared core for value ratchets: a committed baseline of
 * `rule -> key -> measured value` that may only shrink.
 *
 * A check run fails on any difference from the baseline: a new key, a larger
 * value, a smaller value, or a key that is no longer reported. The last two
 * are not regressions, but they leave slack that later code could grow into,
 * so they fail until `--update` writes the tighter numbers.
 *
 * A run judges one change: only the groups (files) it touches, plus any
 * whose baseline entries it edits, are compared, so another change's drift in
 * an untouched file can never fail it. `--all` judges every group, for the
 * whole-tree audit and for regenerating the baseline. Without `--all`,
 * `--update` rewrites only the judged groups' entries and keeps the rest.
 *
 * `--update` rewrites the baseline only when nothing got worse. "Worse" is
 * judged per group (normally the file) and rule on the descending list of
 * values with key names ignored, so renaming a function, or moving work
 * between functions of one file without a new or larger offender, passes.
 * Growth needs `--allow-increase` (every rule) or `--allow-increase=<rule>`,
 * which is the deliberate path that shows up as a baseline diff in review.
 *
 * Every collection is a `Map`: keys are function names, and a function named
 * `constructor` would read `Object.prototype` from a plain object.
 */

import { readFile } from "node:fs/promises";
import { z } from "zod";

/** One rule's measurements: key -> value. */
export type RuleValues = Map<string, number>;
/** Every rule's measurements: rule -> key -> value. */
export type RatchetValues = Map<string, RuleValues>;

export type RatchetSpec = {
  /** Root `package.json` script name, used in instructions. */
  name: string;
  /** Rules in the baseline, in output order. */
  rules: readonly string[];
  /**
   * Per-rule targets recorded in the baseline. A change to them is the one
   * PR that regenerates the baseline, so a mismatch fails the check.
   */
  targets?: ReadonlyMap<string, number>;
  /** Maps a key to the unit "worse" is judged on, usually its file. */
  groupOf: (key: string) => string;
};

export type Baseline = {
  targets: Map<string, number> | undefined;
  values: RatchetValues;
};

/** A (group, rule) whose values got worse, names ignored. */
export type Increase = {
  rule: string;
  group: string;
  current: number[];
  allowed: number[];
};

const TARGETS_SECTION = "targets";
const ValueMapSchema = z.record(z.string(), z.number().int().positive());
const BaselineFileSchema = z.record(z.string(), ValueMapSchema);

/** UTF-16 code-unit order, independent of locale. */
export function compareKeys(left: string, right: string): number {
  if (left < right) {
    return -1;
  }
  return left > right ? 1 : 0;
}

function sortedUnion(...keySets: Iterable<string>[]): string[] {
  const keys = new Set<string>();
  for (const keySet of keySets) {
    for (const key of keySet) {
      keys.add(key);
    }
  }
  return [...keys].sort(compareKeys);
}

function toMap(record: Record<string, number>): Map<string, number> {
  return new Map(Object.entries(record));
}

/** Parse a baseline file's JSON into `Map`s. */
export function parseBaseline(json: unknown): Baseline {
  const file = BaselineFileSchema.parse(json);
  const values: RatchetValues = new Map();
  let targets: Map<string, number> | undefined;
  for (const [section, record] of Object.entries(file)) {
    if (section === TARGETS_SECTION) {
      targets = toMap(record);
    } else {
      values.set(section, toMap(record));
    }
  }
  return { targets, values };
}

/** Read a baseline file; a missing file is an empty baseline. */
export async function readBaseline(filePath: string): Promise<Baseline> {
  if (!(await Bun.file(filePath).exists())) {
    return { targets: undefined, values: new Map() };
  }
  const parsed: unknown = JSON.parse(await readFile(filePath, "utf8"));
  return parseBaseline(parsed);
}

/** Baseline text: one value per line, keys in code-unit order. */
export function serializeBaseline(
  spec: RatchetSpec,
  current: RatchetValues,
): string {
  const sections: [string, Record<string, number>][] = [];
  if (spec.targets !== undefined) {
    sections.push([
      TARGETS_SECTION,
      Object.fromEntries(
        spec.rules.map((rule) => [rule, requireTarget(spec, rule)]),
      ),
    ]);
  }
  for (const rule of spec.rules) {
    const ruleValues = current.get(rule) ?? new Map<string, number>();
    const keys = [...ruleValues.keys()].sort(compareKeys);
    sections.push([
      rule,
      Object.fromEntries(keys.map((key) => [key, ruleValues.get(key) ?? 0])),
    ]);
  }
  return `${JSON.stringify(Object.fromEntries(sections), null, 2)}\n`;
}

function requireTarget(spec: RatchetSpec, rule: string): number {
  const target = spec.targets?.get(rule);
  if (target === undefined) {
    throw new Error(`${spec.name}: no target configured for ${rule}`);
  }
  return target;
}

export function compareTargets(
  spec: RatchetSpec,
  baseline: Baseline,
): string[] {
  if (spec.targets === undefined) {
    return [];
  }
  const failures: string[] = [];
  for (const rule of spec.rules) {
    const recorded = baseline.targets?.get(rule);
    const target = requireTarget(spec, rule);
    if (recorded !== target) {
      failures.push(
        `FAIL ${rule} target is ${String(target)} but the baseline was recorded at ${String(recorded)}; regenerate it with \`bun run ${spec.name} --update --allow-increase\``,
      );
    }
  }
  return failures;
}

function describeNew(
  spec: RatchetSpec,
  rule: string,
  key: string,
  value: number,
): string {
  const target = spec.targets?.get(rule);
  const limit = target === undefined ? "" : ` > target ${String(target)}`;
  return `FAIL ${rule} new offender ${key}: ${String(value)}${limit}`;
}

function compareRule(
  spec: RatchetSpec,
  rule: string,
  allowed: RuleValues,
  current: RuleValues,
): string[] {
  const update = `run \`bun run ${spec.name} --update\``;
  const failures: string[] = [];
  for (const key of sortedUnion(allowed.keys(), current.keys())) {
    const was = allowed.get(key);
    const now = current.get(key);
    if (now === undefined) {
      failures.push(
        `FAIL ${rule} ${key} is no longer reported (baseline ${String(was)}); ${update}`,
      );
    } else if (was === undefined) {
      failures.push(describeNew(spec, rule, key, now));
    } else if (now > was) {
      failures.push(
        `FAIL ${rule} ${key} grew: ${String(now)} > ${String(was)} allowed`,
      );
    } else if (now < was) {
      failures.push(
        `FAIL ${rule} ${key} improved to ${String(now)} (baseline ${String(was)}); ${update}`,
      );
    }
  }
  return failures;
}

/** Every difference between the measurement and the baseline. */
export function compareToBaseline(
  spec: RatchetSpec,
  baseline: Baseline,
  current: RatchetValues,
): string[] {
  const failures = compareTargets(spec, baseline);
  for (const rule of sortedUnion(spec.rules, baseline.values.keys())) {
    if (!spec.rules.includes(rule)) {
      failures.push(
        `FAIL ${rule} is not a rule of ${spec.name}; run \`bun run ${spec.name} --update\``,
      );
      continue;
    }
    failures.push(
      ...compareRule(
        spec,
        rule,
        baseline.values.get(rule) ?? new Map<string, number>(),
        current.get(rule) ?? new Map<string, number>(),
      ),
    );
  }
  return failures;
}

function groupValues(
  spec: RatchetSpec,
  values: RuleValues,
): Map<string, number[]> {
  const groups = new Map<string, number[]>();
  for (const [key, value] of values) {
    const group = spec.groupOf(key);
    const list = groups.get(group) ?? [];
    list.push(value);
    groups.set(group, list);
  }
  for (const list of groups.values()) {
    list.sort((left, right) => right - left);
  }
  return groups;
}

function isWithin(current: number[], allowed: number[]): boolean {
  return (
    current.length <= allowed.length &&
    current.every((value, index) => value <= (allowed[index] ?? 0))
  );
}

/**
 * The (group, rule) pairs that got worse: more offenders than before, or a
 * larger value at any rank of the descending list. Names are ignored.
 */
export function findIncreases(
  spec: RatchetSpec,
  baseline: Baseline,
  current: RatchetValues,
): Increase[] {
  const increases: Increase[] = [];
  for (const rule of spec.rules) {
    const allowedGroups = groupValues(
      spec,
      baseline.values.get(rule) ?? new Map<string, number>(),
    );
    const currentGroups = groupValues(
      spec,
      current.get(rule) ?? new Map<string, number>(),
    );
    for (const group of sortedUnion(currentGroups.keys())) {
      const now = currentGroups.get(group) ?? [];
      const allowed = allowedGroups.get(group) ?? [];
      if (!isWithin(now, allowed)) {
        increases.push({ rule, group, current: now, allowed });
      }
    }
  }
  return increases;
}

export function describeIncrease(increase: Increase): string {
  const allowed =
    increase.allowed.length === 0 ? "none" : increase.allowed.join(", ");
  return `${increase.rule} ${increase.group}: [${increase.current.join(", ")}] exceeds allowed [${allowed}]`;
}

export type RatchetFlags = {
  update: boolean;
  /** Judge every group instead of only those the change touches. */
  all: boolean;
  /** Whether `--update` may record an increase for this rule. */
  allowIncrease: (rule: string) => boolean;
};

/** Parse `--update`, `--all`, `--allow-increase` and `--allow-increase=<rule>`. */
export function parseRatchetFlags(
  spec: RatchetSpec,
  argv: readonly string[],
): RatchetFlags {
  let update = false;
  let all = false;
  let allowAll = false;
  const allowedRules = new Set<string>();
  for (const argument of argv) {
    const ruleMatch = /^--allow-increase=(?<rule>.+)$/u.exec(argument);
    const rule = ruleMatch?.groups?.["rule"];
    if (argument === "--update") {
      update = true;
    } else if (argument === "--all") {
      all = true;
    } else if (argument === "--allow-increase") {
      allowAll = true;
    } else if (rule !== undefined && spec.rules.includes(rule)) {
      allowedRules.add(rule);
    } else {
      throw new Error(`${spec.name}: unknown argument ${argument}`);
    }
  }
  if (!update && (allowAll || allowedRules.size > 0)) {
    throw new Error(`${spec.name}: --allow-increase requires --update`);
  }
  return {
    update,
    all,
    allowIncrease: (rule) => allowAll || allowedRules.has(rule),
  };
}

/** The increases `--update` must refuse under these flags. */
export function refusedIncreases(
  spec: RatchetSpec,
  baseline: Baseline,
  current: RatchetValues,
  flags: RatchetFlags,
): Increase[] {
  return findIncreases(spec, baseline, current).filter(
    (increase) => !flags.allowIncrease(increase.rule),
  );
}

/** The change a default (diff-scoped) run judges. */
export type ChangeScope = {
  /** The revision the change is measured from, for the log. */
  base: string;
  /** Groups whose source the change touches (for a file ratchet, paths). */
  groups: ReadonlySet<string>;
  /**
   * The baseline as committed at `base`, or undefined when `base` predates
   * the baseline file. Groups whose entries the change edits are judged too,
   * so a hand-loosened entry cannot slip through for an untouched file.
   */
  baseBaseline: Baseline | undefined;
};

function sameTargets(left: Baseline, right: Baseline): boolean {
  const leftTargets = left.targets ?? new Map<string, number>();
  const rightTargets = right.targets ?? new Map<string, number>();
  return (
    leftTargets.size === rightTargets.size &&
    [...leftTargets].every(([rule, value]) => rightTargets.get(rule) === value)
  );
}

/** Groups with an entry that differs between two baselines. */
export function changedBaselineGroups(
  spec: RatchetSpec,
  before: Baseline,
  after: Baseline,
): Set<string> {
  const groups = new Set<string>();
  for (const rule of sortedUnion(before.values.keys(), after.values.keys())) {
    const was = before.values.get(rule) ?? new Map<string, number>();
    const now = after.values.get(rule) ?? new Map<string, number>();
    for (const key of sortedUnion(was.keys(), now.keys())) {
      if (was.get(key) !== now.get(key)) {
        groups.add(spec.groupOf(key));
      }
    }
  }
  return groups;
}

/**
 * The groups a diff-scoped run judges, or undefined for every group: a
 * change to the targets regenerates the whole baseline, so it is judged
 * whole.
 */
export function judgedGroups(
  spec: RatchetSpec,
  scope: ChangeScope,
  baseline: Baseline,
): ReadonlySet<string> | undefined {
  if (scope.baseBaseline === undefined) {
    return scope.groups;
  }
  if (!sameTargets(scope.baseBaseline, baseline)) {
    return undefined;
  }
  return new Set([
    ...scope.groups,
    ...changedBaselineGroups(spec, scope.baseBaseline, baseline),
  ]);
}

/** Only the entries whose group is judged; every rule section is kept. */
export function restrictValues(
  spec: RatchetSpec,
  values: RatchetValues,
  groups: ReadonlySet<string>,
): RatchetValues {
  return new Map(
    [...values].map(([rule, ruleValues]) => [
      rule,
      new Map([...ruleValues].filter(([key]) => groups.has(spec.groupOf(key)))),
    ]),
  );
}

/** The baseline with the judged groups replaced by their measurement. */
export function mergeJudged(
  spec: RatchetSpec,
  baseline: RatchetValues,
  current: RatchetValues,
  groups: ReadonlySet<string>,
): RatchetValues {
  const merged: RatchetValues = new Map();
  for (const rule of spec.rules) {
    const kept = [...(baseline.get(rule) ?? new Map<string, number>())].filter(
      ([key]) => !groups.has(spec.groupOf(key)),
    );
    const measured = [
      ...(current.get(rule) ?? new Map<string, number>()),
    ].filter(([key]) => groups.has(spec.groupOf(key)));
    merged.set(rule, new Map([...kept, ...measured]));
  }
  return merged;
}
