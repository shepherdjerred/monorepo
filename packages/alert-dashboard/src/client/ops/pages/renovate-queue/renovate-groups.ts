import type { RenovateTarget } from "@shepherdjerred/ops-model/renovate-ranking.ts";
import {
  fixedAdvisories,
  isAdvisory,
  rowTarget,
  updateState,
  type UpdateState,
} from "./renovate-group-state.ts";
import type { RankedRow } from "#client/ops/pages/renovate-ranking-rows.ts";

export const TEXT_ORDER = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base",
});
const TYPE_ORDER = ["major", "minor", "patch", "pin", "digest", "pinDigest"];

/** `owner/repo` for GitHub, where one repository publishes many packages. */
function githubRepository(target: RenovateTarget): string | undefined {
  if (target.sourceUrl === undefined) return undefined;
  const url = new URL(target.sourceUrl);
  if (url.hostname !== "github.com") return undefined;
  const [owner, repo] = url.pathname.split("/").filter(Boolean);
  return owner === undefined || repo === undefined
    ? undefined
    : `${owner}/${repo.replace(/\.git$/u, "")}`;
}

/** Where a target's releases come from: a repository, else its source page. */
function sourceOf(target: RenovateTarget): string | undefined {
  const repository = githubRepository(target);
  return repository === undefined
    ? target.sourceUrl?.replace(/(?:\.git)?\/?$/u, "")
    : `github:${repository.toLowerCase()}`;
}

/**
 * Publishes the types of thousands of unrelated packages under one scope, so
 * neither the scope nor an equal version says that two of them belong together.
 */
const DEFINITELY_TYPED = "github:definitelytyped/definitelytyped";

/** How many different charts each source has in the scan. */
function chartCounts(rows: readonly RankedRow[]): ReadonlyMap<string, number> {
  const charts = new Map<string, Set<string>>();
  for (const { target } of rows.flatMap(({ group }) => group.alternatives)) {
    const source = sourceOf(target);
    if (source === undefined || target.datasource !== "helm") continue;
    const names = charts.get(source) ?? new Set();
    charts.set(source, names.add(target.packageName));
  }
  return new Map([...charts].map(([source, { size }]) => [source, size]));
}

/** An npm scope, or one numbered release, of a repository. */
function releaseKeys(target: RenovateTarget, source: string): string[] {
  if (source === DEFINITELY_TYPED) return [];
  const scope = /^@[^/]+\//u.exec(target.packageName)?.[0];
  // Tags such as `latest` or `1` say nothing about which release they are.
  const release = /^v?(\d+(?:\.\d+)+)/u.exec(
    target.targetVersion ?? target.targetValue,
  )?.[1];
  return [
    ...(scope === undefined ? [] : [`scope:${source}:${scope}`]),
    ...(release === undefined ? [] : [`release:${source}@${release}`]),
  ];
}

/**
 * Keys that two updates share when they are upgraded together: the same
 * package, one npm scope or one release of a repository, or a chart and the
 * image of its name. A shared repository alone is not enough.
 */
function familyKeys(
  target: RenovateTarget,
  advisory: boolean,
  charts: ReadonlyMap<string, number>,
): string[] {
  const { packageName } = target;
  const kind = target.datasource ?? target.manager;
  // Each bulletin has its own thread URL, so the feed's package joins them.
  if (advisory) return [`feed:${kind}:${packageName}`];
  const source = sourceOf(target);
  const own = `package:${kind}:${packageName}:${source ?? ""}`;
  if (source === undefined) return [own];
  // The scan can't tell which image a chart deploys, so the names must match,
  // or the versions where the repository has no other chart waiting.
  const chart = `chart:${source}:${packageName.split("/").at(-1) ?? ""}`;
  // Charts in a shared repository are released, and versioned, one by one.
  if (kind === "helm" && (charts.get(source) ?? 0) > 1) return [own, chart];
  return [
    own,
    ...(kind === "docker" || kind === "helm" ? [chart] : []),
    ...releaseKeys(target, source),
  ];
}

export type UpdateGroup = {
  readonly id: string;
  readonly name: string;
  /** The one GitHub repository every update comes from, if there is one. */
  readonly repository: string | undefined;
  readonly rows: readonly RankedRow[];
};

function only<T>(values: readonly T[]): T | undefined {
  return new Set(values).size === 1 ? values[0] : undefined;
}

function groupName(
  rows: readonly RankedRow[],
  repository: string | undefined,
): string {
  const names = [...new Set(rows.map(({ group }) => group.name))].toSorted(
    (left, right) =>
      left.length - right.length || TEXT_ORDER.compare(left, right),
  );
  const [shortest = ""] = names;
  if (rows.every((row) => isAdvisory(row))) {
    return only(rows.map(({ candidate }) => candidate.name)) ?? shortest;
  }
  if (names.length === 1) return shortest;
  const scope = only(names.map((name) => /^@[^/]+\//u.exec(name)?.[0] ?? ""));
  if (scope !== undefined && scope !== "") return `${scope}*`;
  return repository ?? `${shortest} + ${String(names.length - 1)} related`;
}

function fixRank(row: RankedRow): number {
  return fixedAdvisories(row) === undefined ? 1 : 0;
}

function stepRank(row: RankedRow): number {
  const index = TYPE_ORDER.indexOf(rowTarget(row)?.updateType ?? "");
  return index === -1 ? TYPE_ORDER.length : index;
}

/**
 * Security fixes first, then by state, then the biggest version step. The id
 * breaks ties, so the scan's order never decides which update leads.
 */
function compareRows(left: RankedRow, right: RankedRow): number {
  return (
    fixRank(left) - fixRank(right) ||
    updateState(left).rank - updateState(right).rank ||
    stepRank(left) - stepRank(right) ||
    (left.group.id < right.group.id ? -1 : 1)
  );
}

/** Adds the repository, else a file, to names that more than one group has. */
function nameApart(groups: readonly UpdateGroup[]): UpdateGroup[] {
  const byName = Map.groupBy(groups, ({ name }) => name);
  return groups.map((group) => {
    const twins = byName.get(group.name) ?? [];
    if (twins.length < 2) return group;
    const { repository } = group;
    const unique =
      repository !== undefined &&
      twins.filter((twin) => twin.repository === repository).length === 1;
    const [first] = group.rows;
    const hint = unique
      ? repository
      : first === undefined
        ? undefined
        : rowTarget(first)?.filePath;
    return hint === undefined
      ? group
      : { ...group, name: `${group.name} (${hint})` };
  });
}

/**
 * Joins updates that upgrade together: those Renovate itself bundles into one
 * candidate (one pull request), and those `familyKeys` ties to one release.
 * Both are facts in the scan, so no package list decides what is "related".
 */
export function groupUpdates(rows: readonly RankedRow[]): UpdateGroup[] {
  const parents = new Map<string, string>();
  const root = (key: string): string => {
    let current = key;
    let parent = parents.get(current);
    while (parent !== undefined) {
      current = parent;
      parent = parents.get(current);
    }
    return current;
  };
  const join = (left: string, right: string): void => {
    const [a, b] = [root(left), root(right)];
    if (a !== b) parents.set(a, b);
  };
  const charts = chartCounts(rows);
  const keyed = rows.map((row) => {
    const key = `row:${row.group.id}`;
    for (const { target, candidate } of row.group.alternatives) {
      join(key, `candidate:${candidate.id}`);
      for (const family of familyKeys(target, isAdvisory(row), charts)) {
        join(key, family);
      }
    }
    return { row, key };
  });
  const grouped = Map.groupBy(keyed, ({ key }) => root(key));
  return nameApart(
    [...grouped.values()].map((entries) => {
      const members = entries.map(({ row }) => row);
      const repository = only(
        members.map(({ group }) => {
          const target = group.alternatives[0]?.target;
          return target === undefined ? undefined : githubRepository(target);
        }),
      );
      return {
        id: members.map(({ group }) => group.id).toSorted()[0] ?? "",
        name: groupName(members, repository),
        repository,
        rows: members.toSorted(compareRows),
      };
    }),
  );
}

/** The updates of a group that pass the filters, with the group's figures. */
export type VisibleGroup = UpdateGroup & {
  readonly total: number;
  readonly state: UpdateState;
  /** The fix its first update has; updates with a fix come first. */
  readonly fix: ReturnType<typeof fixedAdvisories>;
  /** How many of `rows` are in `state`; the rest differ. */
  readonly stateCount: number;
};

const URGENCY_ORDER = ["high", "medium", "low"] as const;

function compareGroups(left: VisibleGroup, right: VisibleGroup): number {
  return (
    Number(left.fix === undefined) - Number(right.fix === undefined) ||
    left.state.rank - right.state.rank ||
    groupUrgency(left).rank - groupUrgency(right).rank ||
    right.rows.length - left.rows.length ||
    TEXT_ORDER.compare(left.name, right.name) ||
    TEXT_ORDER.compare(left.id, right.id)
  );
}

/** Groups with at least one passing update, in the queue's default order. */
export function visibleGroups(
  groups: readonly UpdateGroup[],
  passes: (row: RankedRow, group: UpdateGroup) => boolean,
): VisibleGroup[] {
  return groups
    .flatMap((group): VisibleGroup[] => {
      const rows = group.rows.filter((row) => passes(row, group));
      const [lead] = rows;
      if (lead === undefined) return [];
      const state = updateState(lead);
      return [
        {
          ...group,
          rows,
          total: group.rows.length,
          state,
          fix: fixedAdvisories(lead),
          stateCount: rows.filter(
            (row) => updateState(row).label === state.label,
          ).length,
        },
      ];
    })
    .toSorted(compareGroups);
}

/** The highest urgency in the group. */
export function groupUrgency({ rows }: Pick<UpdateGroup, "rows">): {
  readonly value: (typeof URGENCY_ORDER)[number];
  readonly rank: number;
} {
  const rank = Math.min(
    ...rows.map(({ candidate }) => URGENCY_ORDER.indexOf(candidate.urgency)),
  );
  return { value: URGENCY_ORDER[rank] ?? "low", rank };
}
