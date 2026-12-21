import { z } from "zod";
import type { Issue } from "#client/data/api.ts";

/**
 * How a list or board is laid out. Everything lives in the address so a view
 * can be shared: `group`, `collapsed` (repeated group keys), `hide` (repeated
 * row properties), `sort`, `dir` and `subissues` (routes/search.ts). Defaults
 * are left out of the URL.
 */
export const GroupBySchema = z.enum([
  "status",
  "priority",
  "kind",
  "urgency",
  "impact",
  "effort",
  "project",
  "assignee",
  "due",
  "none",
]);
export type GroupBy = z.infer<typeof GroupBySchema>;

export const SortSchema = z.enum([
  "updated",
  "created",
  "priority",
  "kind",
  "urgency",
  "impact",
  "effort",
  "votes",
  "due",
  "number",
  "title",
]);
export type Sort = z.infer<typeof SortSchema>;

export const BoardSortSchema = z.enum(["board", ...SortSchema.options]);
export type BoardSort = z.infer<typeof BoardSortSchema>;

export const SortDirSchema = z.enum(["asc", "desc"]);
export type SortDir = z.infer<typeof SortDirSchema>;

export const RowPropertySchema = z.enum([
  "labels",
  "kind",
  "effort",
  "project",
  "date",
  "due",
  "assignee",
]);
export type RowProperty = z.infer<typeof RowPropertySchema>;
export const rowProperties = RowPropertySchema.options;

/** The layout keys of a list's search, as routes/search.ts validates them. */
export type DisplaySearch = {
  q?: string | undefined;
  group?: GroupBy | undefined;
  collapsed?: string[] | undefined;
  hide?: RowProperty[] | undefined;
  sort?: BoardSort | undefined;
  dir?: SortDir | undefined;
  subissues?: "hide" | "show" | undefined;
};

export const defaultGroupBy: GroupBy = "status";
export const defaultSort: Sort = "updated";

export function defaultSortDirection(sort: BoardSort): SortDir {
  switch (sort) {
    case "updated":
    case "created":
    case "votes":
    case "number": {
      return "desc";
    }
    case "board":
    case "priority":
    case "kind":
    case "urgency":
    case "impact":
    case "effort":
    case "due":
    case "title": {
      return "asc";
    }
  }
}

export function oppositeSortDirection(dir: SortDir): SortDir {
  return dir === "asc" ? "desc" : "asc";
}

export type DisplayOptions = {
  groupBy: GroupBy;
  collapsed: ReadonlySet<string>;
  hidden: ReadonlySet<RowProperty>;
  sort: Sort;
  boardSort: BoardSort;
  sortDir: SortDir;
  boardSortDir: SortDir;
  hasExplicitSort: boolean;
  showSubIssues: boolean;
};

export type DisplayChanges = Partial<{
  groupBy: GroupBy;
  collapsed: ReadonlySet<string>;
  hidden: ReadonlySet<RowProperty>;
  sort: Sort;
  boardSort: BoardSort;
  sortDir: SortDir;
  clearSort: boolean;
  showSubIssues: boolean;
}>;

export function hasSearchQuery(search: { readonly q?: string | undefined }) {
  return (search.q?.trim() ?? "") !== "";
}

/** Values the route did not validate (routes/search.ts) read as the defaults. */
export function readDisplay(search: DisplaySearch): DisplayOptions {
  const listSort =
    search.sort === undefined || search.sort === "board"
      ? undefined
      : search.sort;
  const sort = listSort ?? defaultSort;
  const boardSort = search.sort ?? "board";
  return {
    groupBy: search.group ?? defaultGroupBy,
    collapsed: new Set(search.collapsed),
    hidden: new Set(search.hide),
    sort,
    boardSort,
    sortDir: search.dir ?? defaultSortDirection(sort),
    boardSortDir: search.dir ?? defaultSortDirection(boardSort),
    hasExplicitSort: listSort !== undefined || search.dir !== undefined,
    showSubIssues: search.subissues !== "hide",
  };
}

type SortKeys = Pick<DisplaySearch, "q" | "sort" | "dir">;

function applySortDirection(
  next: SortKeys,
  change: DisplayChanges,
  sortDir: SortDir,
  hasSearch: boolean,
) {
  const listSort = next.sort === "board" ? undefined : next.sort;
  if (
    listSort === undefined &&
    change.boardSort === undefined &&
    change.sort === undefined
  ) {
    next.sort = undefined;
  }
  const activeSort: BoardSort =
    change.boardSort ?? change.sort ?? listSort ?? defaultSort;
  if (
    hasSearch &&
    activeSort === defaultSort &&
    change.boardSort === undefined
  ) {
    next.sort = defaultSort;
  }
  next.dir =
    activeSort === "board" || sortDir === defaultSortDirection(activeSort)
      ? undefined
      : sortDir;
}

function applySortChanges(next: SortKeys, change: DisplayChanges) {
  if (change.clearSort === true) {
    next.sort = undefined;
    next.dir = undefined;
    return;
  }
  const hasSearch = hasSearchQuery(next);
  if (change.sort !== undefined) {
    next.sort =
      !hasSearch && change.sort === defaultSort ? undefined : change.sort;
    if (change.sortDir === undefined) next.dir = undefined;
  }
  if (change.boardSort !== undefined) {
    next.sort = change.boardSort === "board" ? undefined : change.boardSort;
    if (change.sortDir === undefined) next.dir = undefined;
  }
  if (change.sortDir !== undefined) {
    applySortDirection(next, change, change.sortDir, hasSearch);
  }
}

/**
 * The search with some display options changed; the rest are kept and
 * defaults are left out of the address.
 */
export function writeDisplay<T extends DisplaySearch>(
  search: T,
  change: DisplayChanges,
): T {
  const next: DisplaySearch = { ...search };
  if (change.groupBy !== undefined) {
    next.group = change.groupBy === defaultGroupBy ? undefined : change.groupBy;
    // Group keys mean something else under another grouping.
    next.collapsed = undefined;
  }
  if (change.collapsed !== undefined) {
    next.collapsed = [...change.collapsed].sort();
  }
  if (change.hidden !== undefined) {
    const { hidden } = change;
    next.hide = rowProperties.filter((property) => hidden.has(property));
  }
  if (change.showSubIssues !== undefined) {
    next.subissues = change.showSubIssues ? undefined : "hide";
  }
  applySortChanges(next, change);
  return { ...search, ...next };
}

/** Collapse an expanded group or expand a collapsed one. */
export function toggleCollapsed<T extends DisplaySearch>(
  search: T,
  key: string,
) {
  const collapsed = new Set(readDisplay(search).collapsed);
  if (collapsed.has(key)) {
    collapsed.delete(key);
  } else {
    collapsed.add(key);
  }
  return writeDisplay(search, { collapsed });
}

const kindRank: Record<
  "bug" | "feature" | "improvement" | "ops" | "research",
  number
> = {
  bug: 1,
  feature: 2,
  improvement: 3,
  ops: 4,
  research: 5,
};
const triRank: Record<"high" | "medium" | "low", number> = {
  high: 1,
  medium: 2,
  low: 3,
};
const effortRank: Record<"xs" | "s" | "m" | "l" | "xl", number> = {
  xs: 1,
  s: 2,
  m: 3,
  l: 4,
  xl: 5,
};

function compareRankedNullable(
  left: number | null,
  right: number | null,
  sign: number,
): number {
  if (left === right) return 0;
  if (left === null) return 1;
  return right === null ? -1 : (left - right) * sign;
}

function compareNullableText(
  left: string | null,
  right: string | null,
  sign: number,
): number {
  if (left === right) return 0;
  if (left === null) return 1;
  return right === null ? -1 : left.localeCompare(right) * sign;
}

const issueSortComparators: Record<
  BoardSort,
  (a: Issue, b: Issue, sign: number) => number
> = {
  board: (a, b, sign) => (a.boardOrder - b.boardOrder) * sign,
  updated: (a, b, sign) => a.updatedAt.localeCompare(b.updatedAt) * sign,
  created: (a, b, sign) => a.createdAt.localeCompare(b.createdAt) * sign,
  priority: (a, b, sign) =>
    compareRankedNullable(
      a.priority === 0 ? null : a.priority,
      b.priority === 0 ? null : b.priority,
      sign,
    ),
  kind: (a, b, sign) =>
    compareRankedNullable(
      a.kind === null ? null : kindRank[a.kind],
      b.kind === null ? null : kindRank[b.kind],
      sign,
    ),
  urgency: (a, b, sign) =>
    compareRankedNullable(
      a.urgency === null ? null : triRank[a.urgency],
      b.urgency === null ? null : triRank[b.urgency],
      sign,
    ),
  impact: (a, b, sign) =>
    compareRankedNullable(
      a.impact === null ? null : triRank[a.impact],
      b.impact === null ? null : triRank[b.impact],
      sign,
    ),
  effort: (a, b, sign) =>
    compareRankedNullable(
      a.effort === null ? null : effortRank[a.effort],
      b.effort === null ? null : effortRank[b.effort],
      sign,
    ),
  votes: (a, b, sign) => (a.voteCount - b.voteCount) * sign,
  due: (a, b, sign) => compareNullableText(a.dueDate, b.dueDate, sign),
  number: (a, b, sign) => (a.number - b.number) * sign,
  title: (a, b, sign) =>
    a.title.toLowerCase().localeCompare(b.title.toLowerCase()) * sign,
};

/** Client-side issue comparator matching `issue-list.ts` keyset ordering. */
export function compareIssuesBySort(
  a: Issue,
  b: Issue,
  sort: BoardSort,
  dir: SortDir,
): number {
  const sign = dir === "desc" ? -1 : 1;
  const diff = issueSortComparators[sort](a, b, sign);
  return diff === 0 ? a.id.localeCompare(b.id) : diff;
}
