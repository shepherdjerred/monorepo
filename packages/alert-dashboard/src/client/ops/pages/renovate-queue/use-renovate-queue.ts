import type { RenovateFacet } from "@shepherdjerred/ops-model/facets.ts";
import type { RenovateRankedQueue } from "@shepherdjerred/ops-model/renovate-ranking.ts";
import { useMemo, useState } from "react";

import { systemClock } from "#shared/time";

import {
  ecosystemOf,
  rowSearchText,
  sortGroups,
  type GroupSort,
} from "./renovate-group-facts.ts";
import { inTab, type QueueTab } from "./renovate-group-state.ts";
import {
  groupUpdates,
  visibleGroups,
  type UpdateGroup,
} from "./renovate-groups.ts";
import {
  buildRankedRows,
  type RankedRow,
} from "#client/ops/pages/renovate-ranking-rows.ts";
import { isScanStale } from "#client/ops/pages/renovate-scan.tsx";

const MINUTE_MS = 60_000;
export const ALL = "all";

type Filters = {
  readonly search: string;
  readonly ecosystem: string;
  readonly urgency: string;
  readonly effort: string;
  readonly status: string;
  readonly evidence: string;
};
const NO_FILTERS: Filters = {
  search: "",
  ecosystem: ALL,
  urgency: ALL,
  effort: ALL,
  status: ALL,
  evidence: ALL,
};

function allows(filter: string, value: string): boolean {
  return filter === ALL || filter === value;
}

function passesFilters(
  row: RankedRow,
  group: UpdateGroup,
  filters: Filters,
): boolean {
  return (
    allows(filters.ecosystem, ecosystemOf(row)) &&
    allows(filters.urgency, row.candidate.urgency) &&
    allows(filters.effort, row.candidate.effort) &&
    allows(filters.status, row.status) &&
    allows(filters.evidence, row.evidence) &&
    rowSearchText(row, group).includes(filters.search.trim().toLowerCase())
  );
}

type QueueModel = {
  readonly ranking: RenovateRankedQueue;
  readonly now: number;
  readonly stale: boolean;
  readonly rows: readonly RankedRow[];
  readonly groups: readonly UpdateGroup[];
};

function buildQueue(
  renovate: RenovateFacet | null | undefined,
  now: number,
): QueueModel | undefined {
  const ranking = renovate?.ranking;
  if (ranking === undefined) return undefined;
  const stale = isScanStale(ranking.snapshot, now);
  const rows = buildRankedRows(
    ranking,
    renovate?.enrichmentByCandidate,
    stale,
    now,
  );
  return { ranking, now, stale, rows, groups: groupUpdates(rows) };
}

/** The scan, grouped, with what the tab, filters and sort leave of it. */
function useQueueModel(
  renovate: RenovateFacet | null | undefined,
  view: {
    readonly tab: QueueTab;
    readonly filters: Filters;
    readonly sort: GroupSort;
  },
) {
  const { tab, filters, sort } = view;
  // Days are the finest figure shown, so one reading a minute is enough.
  const now =
    Math.floor(systemClock.now().epochMilliseconds / MINUTE_MS) * MINUTE_MS;
  const model = useMemo(() => buildQueue(renovate, now), [renovate, now]);
  const shown = useMemo(
    () =>
      sortGroups(
        visibleGroups(
          model?.groups ?? [],
          (row, group) => inTab(row, tab) && passesFilters(row, group, filters),
        ),
        sort,
        now,
      ),
    [model, tab, filters, sort, now],
  );
  return { model, shown };
}

/** Ids of the queue rows a `?expand=` list names, by row or by candidate. */
function linkedRows(
  rows: readonly RankedRow[],
  expandedIds: readonly string[],
): ReadonlySet<string> {
  return new Set(
    rows
      .filter(({ group }) =>
        expandedIds.some(
          (id) =>
            id === group.id ||
            group.alternatives.some(({ candidate }) => candidate.id === id),
        ),
      )
      .map(({ group }) => group.id),
  );
}

/**
 * Updates whose group was left open by hand, and the link in the URL then.
 * A group's id changes when its first update lands, so updates are kept.
 */
type Toggled = {
  readonly link: string;
  readonly updates: ReadonlySet<string>;
};

/** Following a new `?expand=` link opens its updates beside those left open. */
function openedUpdates(
  toggled: Toggled | undefined,
  link: string,
  linkedIds: ReadonlySet<string>,
): ReadonlySet<string> {
  if (toggled === undefined) return linkedIds;
  return toggled.link === link
    ? toggled.updates
    : toggled.updates.union(linkedIds);
}

/**
 * The queue's state, held by the page because its tabs and "Expand all" sit
 * in the header bar, which stays mounted while the data loads.
 */
export function useRenovateQueue(
  renovate: RenovateFacet | null | undefined,
  expandedIds: readonly string[],
) {
  const [tab, setTab] = useState<QueueTab>(ALL);
  const [filters, setFilters] = useState(NO_FILTERS);
  const [sort, setSort] = useState<GroupSort>("priority");
  const [toggled, setToggled] = useState<Toggled>();
  const { model, shown } = useQueueModel(renovate, { tab, filters, sort });
  const linkedIds = useMemo(
    () => linkedRows(model?.rows ?? [], expandedIds),
    [model, expandedIds],
  );
  const link = expandedIds.join(",");
  const openUpdates = openedUpdates(toggled, link, linkedIds);
  const setOpen = (updates: ReadonlySet<string>): void => {
    setToggled({ link, updates });
  };
  const openIds = new Set(
    (model?.groups ?? [])
      .filter(({ rows }) => rows.some((row) => openUpdates.has(row.group.id)))
      .map(({ id }) => id),
  );
  const allOpen = shown.length > 0 && shown.every(({ id }) => openIds.has(id));
  const updatesOf = (ids: ReadonlySet<string>): ReadonlySet<string> =>
    new Set(
      (model?.groups ?? [])
        .filter(({ id }) => ids.has(id))
        .flatMap(({ rows }) => rows.map(({ group }) => group.id)),
    );
  const toggleAll = (): void => {
    const updates = updatesOf(new Set(shown.map(({ id }) => id)));
    setOpen(
      allOpen ? openUpdates.difference(updates) : openUpdates.union(updates),
    );
  };
  return {
    model,
    shown,
    tab,
    setTab,
    filters,
    setFilters,
    clearFilters: (): void => {
      setFilters(NO_FILTERS);
    },
    sort,
    setSort,
    link,
    linkedIds,
    openIds,
    toggleOne: (id: string): void => {
      const updates = updatesOf(new Set([id]));
      setOpen(
        openIds.has(id)
          ? openUpdates.difference(updates)
          : openUpdates.union(updates),
      );
    },
    allOpen,
    toggleAll,
  };
}

export type RenovateQueue = ReturnType<typeof useRenovateQueue>;
