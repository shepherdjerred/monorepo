import { Temporal } from "@js-temporal/polyfill";

import {
  inTab,
  isAdvisory,
  rowTarget,
  updateState,
} from "./renovate-group-state.ts";
import {
  TEXT_ORDER,
  groupUrgency,
  type UpdateGroup,
  type VisibleGroup,
} from "./renovate-groups.ts";
import {
  versionRange,
  type RankedRow,
} from "#client/ops/pages/renovate-ranking-rows.ts";

function epochMs(instant: string): number {
  return Temporal.Instant.from(instant).epochMilliseconds;
}
const DAY_MS = 24 * 60 * 60 * 1000;
const EFFORT_ORDER = ["xs", "s", "m", "l", "xl", "unknown"] as const;

/** The largest effort in the group; an unknown one outranks every size. */
export function groupEffort(group: UpdateGroup): {
  readonly value: (typeof EFFORT_ORDER)[number];
  readonly rank: number;
} {
  const rank = Math.max(
    ...group.rows.map(({ candidate }) =>
      EFFORT_ORDER.indexOf(candidate.effort),
    ),
  );
  return { value: EFFORT_ORDER[rank] ?? "unknown", rank };
}

/** An advisory names a bulletin, not a version to move to. */
export function rowVersion(row: RankedRow): string {
  const target = rowTarget(row);
  if (target === undefined) return "No verified upgrade";
  return isAdvisory(row)
    ? `Installed ${target.currentVersion ?? "version unknown"}`
    : versionRange(target);
}

/**
 * The version change that matters most, which the group's first update has,
 * and how many different changes the others make.
 */
export function groupVersion(group: UpdateGroup): {
  readonly text: string;
  readonly others: number;
  /** The step of the shown change, if Renovate names it. */
  readonly type: string | undefined;
} {
  const [lead] = group.rows;
  const [text = "", ...others] = new Set(
    group.rows.map((row) => rowVersion(row)),
  );
  const type =
    lead === undefined
      ? undefined
      : isAdvisory(lead)
        ? "advisory"
        : rowTarget(lead)?.updateType;
  return { text, others: others.length, type };
}

export function ecosystemOf(row: RankedRow): string {
  return isAdvisory(row) ? "security" : row.group.ecosystem;
}

export type PullRequest = {
  readonly url: string;
  readonly number: string;
  /** Undefined when the scan links the request without saying how it ended. */
  readonly state: "open" | "merged" | "closed" | undefined;
};

const PULL_STATE: Partial<Record<RankedRow["status"], PullRequest["state"]>> = {
  published: "open",
  merged: "merged",
  closed: "closed",
};

/** The group's pull requests, open ones first. */
export function groupPullRequests(
  group: Pick<UpdateGroup, "rows">,
): PullRequest[] {
  const pulls = group.rows.flatMap(({ disposition }): PullRequest[] => {
    const url = disposition?.prUrl;
    return disposition === undefined || url === undefined
      ? []
      : [
          {
            url,
            number: new URL(url).pathname.split("/").at(-1) ?? "",
            state: PULL_STATE[disposition.status],
          },
        ];
  });
  const closedLast = pulls.toSorted(
    (left, right) =>
      Number(right.state === "open") - Number(left.state === "open"),
  );
  return [...Map.groupBy(closedLast, ({ url }) => url).values()].flatMap(
    ([first]) => (first === undefined ? [] : [first]),
  );
}

/**
 * What the row shows of them: the one that gives the group its state, else
 * the first, and how many others there are in each state.
 */
export function leadPullRequest(
  group: Pick<UpdateGroup, "rows">,
): { readonly pull: PullRequest; readonly others: string } | undefined {
  const pulls = groupPullRequests(group);
  const leadUrl = group.rows[0]?.disposition?.prUrl;
  const pull = pulls.find(({ url }) => url === leadUrl) ?? pulls[0];
  if (pull === undefined) return undefined;
  const byState = Map.groupBy(
    pulls.filter((other) => other !== pull),
    ({ state }) => state ?? "more",
  );
  const others = [...byState]
    .map(([state, { length }]) => `${String(length)} ${state}`)
    .join(", ");
  return { pull, others };
}

export type GroupBake =
  | {
      readonly kind: "baking";
      readonly daysLeft: readonly [soonest: number, latest: number];
      /** Days waited and needed by the update that is ready soonest. */
      readonly elapsed: number;
      readonly required: number;
    }
  | { readonly kind: "baked"; readonly days: number }
  | { readonly kind: "manual" }
  | { readonly kind: "unverified" };

/** The release-age wait of the updates that give the group its state. */
export function groupBake(group: VisibleGroup, now: number): GroupBake {
  if (group.rows.every((row) => isAdvisory(row))) return { kind: "manual" };
  const bakes: { readonly eligible: number; readonly released: number }[] = [];
  for (const row of group.rows) {
    if (updateState(row).label !== group.state.label) continue;
    const { eligibleAt, latestReleaseAt } = row.candidate.bake;
    // One unknown date makes any figure for the group a guess.
    if (eligibleAt === null || latestReleaseAt === undefined) {
      return { kind: "unverified" };
    }
    bakes.push({
      eligible: epochMs(eligibleAt),
      released: epochMs(latestReleaseAt),
    });
  }
  bakes.sort((left, right) => left.eligible - right.eligible);
  const soonest = bakes[0];
  const latest = bakes.at(-1);
  if (soonest === undefined || latest === undefined) {
    return { kind: "unverified" };
  }
  if (latest.eligible > now) {
    const left = (time: number): number =>
      Math.max(0, Math.ceil((time - now) / DAY_MS));
    return {
      kind: "baking",
      daysLeft: [left(soonest.eligible), left(latest.eligible)],
      elapsed: Math.max(0, now - soonest.released) / DAY_MS,
      required: (soonest.eligible - soonest.released) / DAY_MS,
    };
  }
  // The youngest release decides how long the whole group has waited.
  const youngest = Math.max(...bakes.map(({ released }) => released));
  return { kind: "baked", days: Math.floor((now - youngest) / DAY_MS) };
}

/** Days until the group is ready, negative once it is; undefined sorts last. */
function bakeSortValue(bake: GroupBake): number | undefined {
  if (bake.kind === "baking") return bake.daysLeft[0];
  return bake.kind === "baked" ? -bake.days : undefined;
}

/** Everything the filter box matches: names, files, bulletins and PRs. */
export function rowSearchText(row: RankedRow, group: UpdateGroup): string {
  const targets = row.group.alternatives.flatMap(({ target }) => [
    target.packageName,
    target.filePath,
    target.targetValue,
  ]);
  return [
    group.name,
    row.candidate.name,
    ecosystemOf(row),
    updateState(row).label,
    rowVersion(row),
    ...new Set(targets),
    ...groupPullRequests({ rows: [row] }).map(({ number }) => `#${number}`),
  ]
    .join(" ")
    .toLowerCase();
}

/**
 * One quoted word in PowerShell, fish and POSIX shells alike. They escape a
 * quote differently, and PowerShell also ends a word at a curly quote, so
 * quotes, backslashes and backticks in upstream names become spaces.
 */
function shellQuote(text: string): string {
  const clean = text
    .replaceAll(/["'`\\\u{2018}-\u{201F}\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ")
    .replaceAll(/ {2,}/gu, " ")
    .trim();
  return `'${clean}'`;
}

/** Whether a person can do something about this update today. */
function isActionable(row: RankedRow): boolean {
  return inTab(row, "action") || row.status === "ready";
}

function issueTitle(group: VisibleGroup, rows: readonly RankedRow[]): string {
  const [first] = rows;
  if (rows.every((row) => isAdvisory(row))) {
    return `Review ${group.name} (${String(rows.length)})`;
  }
  return first !== undefined && rows.length === 1
    ? `Update ${group.rows.length === 1 ? group.name : first.group.name} ${rowVersion(first)}`
    : `Update ${group.name} (${String(rows.length)} updates)`;
}

/**
 * Commands worth copying for a group: a health report for each open pull
 * request, and an issue for the other updates a person can act on now.
 */
export function groupCommands(group: VisibleGroup): string[] {
  const health = groupPullRequests(group)
    .filter(({ number, state }) => state === "open" && /^\d+$/u.test(number))
    .map(({ number }) => `toolkit pr health ${number}`);
  const todo = group.rows.filter((row) => isActionable(row));
  if (todo.length === 0) return health;
  const title = shellQuote(issueTitle(group, todo));
  return [...health, `toolkit tracker issue create --team SJ --title ${title}`];
}

export const GROUP_SORTS = [
  { value: "priority", label: "Priority" },
  { value: "urgency", label: "Urgency" },
  { value: "name", label: "Name" },
  { value: "bake", label: "Bake age" },
  { value: "effort", label: "Effort" },
] as const;
export type GroupSort = (typeof GROUP_SORTS)[number]["value"];

/** Reorders groups that are in the default order, which breaks every tie. */
export function sortGroups(
  groups: readonly VisibleGroup[],
  sort: GroupSort,
  now: number,
): readonly VisibleGroup[] {
  switch (sort) {
    case "priority":
      return groups;
    case "urgency":
      return groups.toSorted(
        (left, right) => groupUrgency(left).rank - groupUrgency(right).rank,
      );
    case "name":
      return groups.toSorted((left, right) =>
        TEXT_ORDER.compare(left.name, right.name),
      );
    case "effort":
      return groups.toSorted(
        (left, right) => groupEffort(left).rank - groupEffort(right).rank,
      );
    case "bake": {
      // Infinity minus itself is not a number, so an unknown age is a day count.
      const days = (group: VisibleGroup): number =>
        bakeSortValue(groupBake(group, now)) ?? Number.MAX_SAFE_INTEGER;
      return groups.toSorted((left, right) => days(left) - days(right));
    }
  }
}
