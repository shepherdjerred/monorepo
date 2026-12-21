import { zodSearch } from "@shepherdjerred/console-client";
import { z } from "zod";
import {
  FilterEffortSchema,
  FilterImpactSchema,
  FilterIssueKindSchema,
  FilterUrgencySchema,
} from "#shared/schema.ts";
import { ForumKindSchema, ForumSortSchema } from "#shared/forum.ts";
import { isDueFilter } from "#client/due/due-filter.ts";
import {
  BoardSortSchema,
  GroupBySchema,
  RowPropertySchema,
  SortDirSchema,
} from "#client/views/display-options.ts";

/**
 * Tracker's addresses repeat a key for each value (`?state=Todo&state=Done`)
 * and hold every value as typed text, so the router reads and writes them as
 * `URLSearchParams` does: a key's values are strings, an array when the key
 * repeats, and nothing is JSON-parsed or turned into numbers.
 */
export function parseSearch(searchStr: string): Record<string, unknown> {
  const search: Record<string, string | string[]> = {};
  for (const [key, value] of new URLSearchParams(searchStr)) {
    const known = search[key];
    search[key] =
      known === undefined
        ? value
        : [...(typeof known === "string" ? [known] : known), value];
  }
  return search;
}

const SearchValueSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.array(z.union([z.string(), z.number(), z.boolean()])),
]);

/** The query string for a search object, `?` included; empty when it has no keys. */
export function stringifySearch(search: Record<string, unknown>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(search)) {
    if (value === undefined) continue;
    const parsed = SearchValueSchema.parse(value);
    for (const item of Array.isArray(parsed) ? parsed : [parsed]) {
      params.append(key, String(item));
    }
  }
  const query = params.toString();
  return query === "" ? "" : `?${query}`;
}

/** `pathname` with the search object's query string. */
export function hrefWith(pathname: string, search: Record<string, unknown>) {
  return `${pathname}${stringifySearch(search)}`;
}

const values = z
  .union([z.string(), z.array(z.string())])
  .transform((value) => (typeof value === "string" ? [value] : value));

/** A key's first value, as `URLSearchParams.get` reads it; invalid is absent. */
function single<T>(schema: z.ZodType<T>) {
  return values.transform((items, context): T => {
    const parsed = schema.safeParse(items[0]);
    if (parsed.success) return parsed.data;
    context.addIssue({ code: "custom", message: "Invalid search value" });
    return z.NEVER;
  });
}

/** Every value of a repeated key that parses; the others are left out. */
function many<T>(schema: z.ZodType<T>) {
  return values.transform((items) =>
    items.flatMap((item) => {
      const parsed = schema.safeParse(item);
      return parsed.success ? [parsed.data] : [];
    }),
  );
}

const text = single(z.string());
const flag = single(z.literal("true"));
const PriorityValueSchema = z.enum(["0", "1", "2", "3", "4"]);

/** How a list or board is laid out (display-options.ts). */
const displayShape = {
  group: single(GroupBySchema),
  collapsed: many(z.string()),
  hide: many(RowPropertySchema),
  sort: single(BoardSortSchema),
  dir: single(SortDirSchema),
  /** `subissues=hide` lists only top-level issues. */
  subissues: single(z.enum(["hide", "show"])),
};

/** The team in view, on every page (shell/team.ts). */
export const rootSearch = zodSearch({ team: text });

/**
 * The issue list, board and project pages: the filters (filters.ts) under
 * the names links have always used, the layout, the saved view a list was
 * opened from and the peeked issue.
 */
export const listSearch = zodSearch({
  team: text,
  q: text,
  state: many(z.string()),
  priority: single(PriorityValueSchema),
  kind: many(FilterIssueKindSchema),
  urgency: many(FilterUrgencySchema),
  impact: many(FilterImpactSchema),
  effort: many(FilterEffortSchema),
  /** `mine=true` is "assigned to me", written before `assignee=me`. */
  mine: flag,
  assignee: text,
  creator: text,
  label: many(z.string()),
  project: text,
  due: single(z.string().refine((value) => isDueFilter(value))),
  archived: flag,
  ...displayShape,
  /** The saved view the list was opened from. */
  saved: text,
  /** The issue open in the peek panel. */
  peek: text,
});
export type ListSearch = ReturnType<typeof listSearch>;

/** The forum's filters and its composer's prefill. */
export const forumSearch = zodSearch({
  q: text,
  kind: single(ForumKindSchema),
  /** Validated against `ForumListSchema` where it is read. */
  state: text,
  project: text,
  scope: text,
  sort: single(ForumSortSchema),
  inbox: single(z.literal("1")),
  unread: single(z.literal("1")),
  /** `compose=1` opens New post, prefilled with `kind`, `issue`, `project`. */
  compose: single(z.literal("1")),
  issue: text,
  /** `?post=FM-1` from before threads had their own pages. */
  post: text,
});
export type ForumSearch = ReturnType<typeof forumSearch>;

export const ProjectSortSchema = z.enum(["name-asc", "name-desc", "slug"]);
export const projectsSearch = zodSearch({
  q: text,
  sort: single(ProjectSortSchema),
});

export const ActivitySortSchema = z.enum(["newest", "oldest"]);
export const activitySearch = zodSearch({ sort: single(ActivitySortSchema) });

export const ActorDirectorySortSchema = z.enum([
  "last-seen",
  "mutations",
  "first-seen",
  "name",
  "kind",
]);
/** The directory's search and sort, and an actor's created-issues order. */
export const actorsSearch = zodSearch({
  q: text,
  actorSort: single(ActorDirectorySortSchema),
  sort: displayShape.sort,
  dir: displayShape.dir,
});
