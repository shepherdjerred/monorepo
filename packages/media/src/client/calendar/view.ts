import {
  firstDay,
  lastDay,
  monthOf,
  monthWeeks,
  parseDate,
  parseMonth,
  weekEnds,
  type CivilDate,
  type CivilMonth,
} from "./dates.ts";

/**
 * The address names the view, its month or week, and its filters.
 * A view can be linked, bookmarked and reloaded, and Back undoes a step.
 *
 * The address is something a person can type, so a value this page does not
 * know reads as that setting's default instead of failing the page.
 */

export const RELEASE_KINDS = [
  "all",
  "movie",
  "series",
  "episode",
  "theatrical",
  "digital",
  "physical",
] as const;
export const MEDIA_KIND_FILTERS = ["all", "movie", "series"] as const;
export const READINESS = ["all", "available", "missing"] as const;
export const LAYOUTS = ["agenda", "week", "month", "tba"] as const;

export type CalendarLayout = (typeof LAYOUTS)[number];
export type CalendarMediaFilter = (typeof MEDIA_KIND_FILTERS)[number];

export type CalendarView = {
  month: CivilMonth;
  /** The Sunday of the selected week, present in the week layout. */
  week?: CivilDate;
  kind: (typeof RELEASE_KINDS)[number];
  status: (typeof READINESS)[number];
  includeOwned: boolean;
  /** Null when the address does not say: the screen's width decides. */
  layout: CalendarLayout | null;
};

/** The id of a day's heading or square, which a link's fragment names. */
export function dayAnchor(date: CivilDate): string {
  return `day-${date}`;
}

/** The day a link's fragment names, or null. */
export function anchoredDay(hash: string): CivilDate | null {
  return hash.startsWith("#day-") ? parseDate(hash.slice(5)) : null;
}

function oneOf<Value extends string>(
  allowed: readonly Value[],
  value: string | null,
): Value | null {
  return allowed.find((candidate) => candidate === value) ?? null;
}

function parseOwned(value: string | null): boolean {
  return value === "1" || value === "true";
}

export function readCalendarView(
  params: URLSearchParams,
  today: CivilDate,
): CalendarView {
  const layout = oneOf(LAYOUTS, params.get("view"));
  const month = parseMonth(params.get("month")) ?? monthOf(today);
  const date =
    parseDate(params.get("week")) ??
    (month === monthOf(today) ? today : firstDay(month));
  const week = layout === "week" ? weekEnds(date).start : undefined;
  return {
    month: week === undefined ? month : monthOf(week),
    kind: oneOf(RELEASE_KINDS, params.get("kind")) ?? "all",
    status: oneOf(READINESS, params.get("status")) ?? "all",
    includeOwned: parseOwned(params.get("owned") ?? params.get("includeOwned")),
    layout,
    ...(week === undefined ? {} : { week }),
  };
}

/** Keep the layout and filters while opening the period containing a day. */
export function calendarViewOnDay(
  view: CalendarView,
  day: CivilDate,
): CalendarView {
  if (view.layout !== "week") return { ...view, month: monthOf(day) };
  const week = weekEnds(day).start;
  return { ...view, month: monthOf(week), week };
}

/** Map fine-grained kinds onto the All / Movies / TV filter tabs. */
export function activeMediaFilter(
  kind: CalendarView["kind"],
): CalendarMediaFilter {
  if (
    kind === "movie" ||
    kind === "theatrical" ||
    kind === "digital" ||
    kind === "physical"
  ) {
    return "movie";
  }
  if (kind === "series" || kind === "episode") return "series";
  return "all";
}

/**
 * Leave out the current month or week so links to the current period advance
 * with the viewer's calendar.
 */
export function calendarSearch(view: CalendarView, today: CivilDate): string {
  const params = new URLSearchParams();
  if (
    view.layout !== "week" &&
    view.layout !== "tba" &&
    view.month !== monthOf(today)
  ) {
    params.set("month", view.month);
  }
  if (view.kind !== "all") params.set("kind", view.kind);
  if (view.status !== "all") params.set("status", view.status);
  if (view.includeOwned) params.set("owned", "1");
  if (view.layout !== null) params.set("view", view.layout);
  if (
    view.layout === "week" &&
    view.week !== undefined &&
    view.week !== weekEnds(today).start
  ) {
    params.set("week", view.week);
  }
  const search = params.toString();
  return search === "" ? "" : `?${search}`;
}

export function isFiltered(view: CalendarView): boolean {
  return view.kind !== "all" || view.status !== "all" || view.includeOwned;
}

/**
 * The agenda shows its month, Week shows seven days, and the month grid
 * includes the neighbouring dates in its first and last rows.
 */
export function visibleRange(
  month: CivilMonth,
  layout: Exclude<CalendarLayout, "tba">,
  week?: CivilDate,
): { from: CivilDate; to: CivilDate } {
  if (layout === "agenda") return { from: firstDay(month), to: lastDay(month) };
  if (layout === "week") {
    const { start, end } = weekEnds(week ?? firstDay(month));
    return { from: start, to: end };
  }
  const weeks = monthWeeks(month);
  const from = weeks[0]?.[0];
  const to = weeks.at(-1)?.[6];
  if (from === undefined || to === undefined) {
    throw new Error(`The month ${month} has no weeks`);
  }
  return { from, to };
}

/** The most releases the API returns in one answer. */
const PAGE_SIZE = 100;

export type CalendarReadFilters = {
  kind: CalendarView["kind"];
  status: CalendarView["status"];
  includeOwned?: boolean;
  view?: "upcoming" | "month" | "tba";
};

/** The `GET /api/v1/calendar` read for one page of a range or TBA list. */
export function calendarReadPath(
  filters: CalendarReadFilters,
  range: { from: CivilDate; to: CivilDate } | null,
  cursor: string | null,
): string {
  const params = new URLSearchParams();
  if (filters.view === "tba") {
    params.set("view", "tba");
  } else if (range !== null) {
    if (filters.view === "month") params.set("view", "month");
    params.set("from", range.from);
    params.set("to", range.to);
  }
  params.set("kind", filters.kind);
  params.set("status", filters.status);
  if (filters.includeOwned === true) params.set("includeOwned", "true");
  params.set("limit", String(PAGE_SIZE));
  if (cursor !== null) params.set("cursor", cursor);
  return `/calendar?${params.toString()}`;
}
