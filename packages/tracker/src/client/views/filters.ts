import type { z } from "zod";
import {
  EffortSchema,
  ImpactSchema,
  IssueKindSchema,
  UrgencySchema,
} from "#shared/schema.ts";
import { listSearch, type ListSearch } from "#client/routes/search.ts";
import type { BootstrapData } from "#client/data/api.ts";
import {
  effortLabels,
  impactLabels,
  kindLabels,
  urgencyLabels,
} from "#client/data/sizing-changes.ts";
import { priorities } from "#client/data/priority-display.ts";
import type { IssuePrefill } from "#client/issues/issue-form.tsx";
import { localToday } from "#client/due/dates.ts";
import { dueFilterName } from "#client/due/due-filter.ts";

/**
 * The list filters and the URL parameters they have always used, so links
 * written before the filter popover keep working; routes/search.ts validates
 * them.
 */
export type FilterField =
  | "state"
  | "priority"
  | "kind"
  | "urgency"
  | "impact"
  | "effort"
  | "assignee"
  | "creator"
  | "label"
  | "project"
  | "due"
  | "archived";

type Catalog = Pick<BootstrapData, "actors" | "projects">;

export type FilterFieldInfo = {
  field: FilterField;
  /** The name a chip and the popover use. */
  name: string;
  /** Several values at once, or one replacing the other. */
  multiple: boolean;
};

export const filterFields: readonly FilterFieldInfo[] = [
  { field: "state", name: "Status", multiple: true },
  { field: "priority", name: "Priority", multiple: false },
  { field: "kind", name: "Kind", multiple: true },
  { field: "urgency", name: "Urgency", multiple: true },
  { field: "impact", name: "Impact", multiple: true },
  { field: "effort", name: "Effort", multiple: true },
  { field: "assignee", name: "Assignee", multiple: false },
  { field: "creator", name: "Creator", multiple: false },
  { field: "label", name: "Label", multiple: true },
  { field: "project", name: "Project", multiple: false },
  { field: "due", name: "Due date", multiple: false },
  { field: "archived", name: "Archived", multiple: false },
];

/** `assignee=me` is written as the older `mine=true`. */
export const meValue = "me";

const singleValue = (value: string | undefined) =>
  value === undefined ? [] : [value];
const arrayValue = (values: readonly string[] | undefined) => [
  ...(values ?? []),
];

const filterValueReaders: Record<
  FilterField,
  (search: ListSearch) => string[]
> = {
  state: (search) => arrayValue(search.state),
  label: (search) => arrayValue(search.label),
  kind: (search) => arrayValue(search.kind),
  urgency: (search) => arrayValue(search.urgency),
  impact: (search) => arrayValue(search.impact),
  effort: (search) => arrayValue(search.effort),
  assignee: (search) =>
    search.mine === "true" ? [meValue] : singleValue(search.assignee),
  archived: (search) => (search.archived === "true" ? ["true"] : []),
  due: (search) => singleValue(search.due),
  priority: (search) => singleValue(search.priority),
  creator: (search) => singleValue(search.creator),
  project: (search) => singleValue(search.project),
};

/** The values a filter holds in the search, as the chips and pickers list them. */
export function filterValues(search: ListSearch, field: FilterField): string[] {
  return filterValueReaders[field](search);
}

/** The search with one filter set to `values`; an empty list removes it. */
export function setFilter(
  search: ListSearch,
  field: FilterField,
  values: readonly string[],
): ListSearch {
  const next: Record<string, unknown> = { ...search, peek: undefined };
  if (field === "assignee") {
    const [value] = values;
    next["mine"] = value === meValue ? "true" : undefined;
    next["assignee"] = value === meValue ? undefined : value;
  } else {
    const multiple =
      filterFields.find((info) => info.field === field)?.multiple === true;
    const kept = multiple ? values : values.slice(0, 1);
    next[field] = kept.length === 0 ? undefined : [...kept];
  }
  // Validated again, so a value the field does not take is left out.
  return listSearch(next);
}

/** Add or remove one value; a single-valued filter swaps to the new value. */
export function toggleFilterValue(
  search: ListSearch,
  field: FilterField,
  value: string,
): ListSearch {
  const current = filterValues(search, field);
  if (current.includes(value)) {
    return setFilter(
      search,
      field,
      current.filter((item) => item !== value),
    );
  }
  const multiple =
    filterFields.find((info) => info.field === field)?.multiple === true;
  return setFilter(search, field, multiple ? [...current, value] : [value]);
}

const sizingFilterNames: Record<
  "kind" | "urgency" | "impact" | "effort",
  Record<string, string>
> = {
  kind: { ...kindLabels, none: "No kind" },
  urgency: { ...urgencyLabels, none: "No urgency" },
  impact: { ...impactLabels, none: "No impact" },
  effort: { ...effortLabels, none: "No effort" },
};

const actorName = (value: string, catalog: Catalog) =>
  value === meValue
    ? "me"
    : (catalog.actors.find(({ key }) => key === value)?.name ?? value);

const valueNameReaders: Record<
  FilterField,
  (value: string, catalog: Catalog) => string
> = {
  kind: (value) => sizingFilterNames.kind[value] ?? value,
  urgency: (value) => sizingFilterNames.urgency[value] ?? value,
  impact: (value) => sizingFilterNames.impact[value] ?? value,
  effort: (value) => sizingFilterNames.effort[value] ?? value,
  priority: (value) => priorities[Number(value)] ?? value,
  assignee: actorName,
  creator: actorName,
  project: (value, catalog) =>
    catalog.projects.find(({ slug }) => slug === value)?.name ?? value,
  archived: () => "included",
  due: (value) => dueFilterName(value, localToday()),
  state: (value) => value,
  label: (value) => value,
};

export function valueName(
  field: FilterField,
  value: string,
  catalog: Catalog,
): string {
  return valueNameReaders[field](value, catalog);
}

export type FilterChip = {
  field: FilterField;
  subject: string;
  verb: string;
  values: string;
  /** Read in full by a screen reader on the chip's remove button. */
  text: string;
};

const verbs: Record<FilterField, (count: number) => string> = {
  state: () => "is",
  priority: () => "is",
  kind: () => "is",
  urgency: () => "is",
  impact: () => "is",
  effort: () => "is",
  assignee: () => "is",
  creator: () => "is",
  project: () => "is",
  label: (count) => (count > 1 ? "have" : "has"),
  archived: () => "",
  due: () => "",
};

/** The filters in effect, as the chips under the view header show them. */
export function filterChips(
  search: ListSearch,
  catalog: Catalog,
): FilterChip[] {
  return filterFields.flatMap(({ field, name }) => {
    const values = filterValues(search, field);
    if (values.length === 0) {
      return [];
    }
    // A due filter reads as one phrase: "Overdue", "Due by Nov 20".
    if (field === "due") {
      const phrase = valueName(field, values[0] ?? "", catalog);
      const chip: FilterChip = {
        field,
        subject: phrase,
        verb: "",
        values: "",
        text: phrase,
      };
      return [chip];
    }
    const subject =
      field === "label" && values.length > 1
        ? "Labels"
        : field === "archived"
          ? "Archived issues"
          : name;
    const verb = verbs[field](values.length);
    const joined = values
      .map((value) => valueName(field, value, catalog))
      .join(field === "label" ? " and " : ", ");
    return [
      {
        field,
        subject,
        verb,
        values: joined,
        text: [subject, verb, joined].filter((part) => part !== "").join(" "),
      },
    ];
  });
}

function singleEnum<T>(
  values: readonly string[],
  schema: z.ZodType<T>,
): T | undefined {
  if (values.length !== 1) return;
  const parsed = schema.safeParse(values[0]);
  return parsed.success ? parsed.data : undefined;
}

/**
 * What an issue created from this view starts with, so it lands in the view:
 * its team and project, a single filtered status, priority or sizing value,
 * and the filtered labels and assignee.
 */
export function viewPrefill(
  search: ListSearch,
  scope: { teamKey: string; projectSlug: string | undefined; me: string },
): IssuePrefill {
  const states = filterValues(search, "state");
  const [priority] = filterValues(search, "priority");
  const kind = singleEnum(filterValues(search, "kind"), IssueKindSchema);
  const urgency = singleEnum(filterValues(search, "urgency"), UrgencySchema);
  const impact = singleEnum(filterValues(search, "impact"), ImpactSchema);
  const effort = singleEnum(filterValues(search, "effort"), EffortSchema);
  const [assignee] = filterValues(search, "assignee");
  const project = scope.projectSlug ?? filterValues(search, "project")[0];
  const labels = filterValues(search, "label");
  return {
    teamKey: scope.teamKey,
    ...(states.length === 1 && states[0] !== undefined
      ? { stateName: states[0] }
      : {}),
    ...(priority === undefined ? {} : { priority: Number(priority) }),
    ...(kind === undefined ? {} : { kind }),
    ...(urgency === undefined ? {} : { urgency }),
    ...(impact === undefined ? {} : { impact }),
    ...(effort === undefined ? {} : { effort }),
    ...(project === undefined ? {} : { projectSlug: project }),
    ...(labels.length === 0 ? {} : { labels }),
    ...(assignee === undefined
      ? {}
      : { assigneeKey: assignee === meValue ? scope.me : assignee }),
  };
}

/** The search with every chip's filter removed. */
export function withoutFilters(
  search: ListSearch,
  chips: readonly FilterChip[],
): ListSearch {
  let next = search;
  for (const chip of chips) {
    next = setFilter(next, chip.field, []);
  }
  return next;
}

/**
 * The search after "Clear filters": every chip's filter and the text search
 * go. On a project page the project is the page itself (its path), so a
 * `project` key, which no chip shows there, goes too rather than staying
 * hidden and reappearing as a filter on the list.
 */
export function clearedFilters(
  search: ListSearch,
  chips: readonly FilterChip[],
  projectRoute: boolean,
): ListSearch {
  return {
    ...withoutFilters(search, chips),
    q: undefined,
    ...(projectRoute ? { project: undefined } : {}),
  };
}
