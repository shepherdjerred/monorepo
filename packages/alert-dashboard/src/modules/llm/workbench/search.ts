/** The URL state that every LLM Console lens shares, so any view can be linked. */
import type { Temporal } from "@js-temporal/polyfill";
import {
  searchText,
  useRouteSearch,
  useSearchUpdate,
  zodSearch,
  type SearchPatch,
} from "@shepherdjerred/console-client";
import { z } from "zod";

import { SpendGroupBySchema } from "#modules/llm/reports/schema.ts";
import {
  BillingModeSchema,
  RecordedProviderSchema,
  TraceCostBasisSchema,
} from "#modules/llm/schema.ts";
import { systemClock } from "#shared/time";

import { joinValues, valueListOf } from "./value-list.ts";

export const RANGES = ["1h", "24h", "7d", "30d", "mtd", "90d"] as const;
const RangeSchema = z.enum(RANGES);
export type Range = z.infer<typeof RangeSchema>;
/** A day answers at once; thirty days of all traffic takes seconds. */
export const DEFAULT_RANGE: Range = "24h";

const StatusClassSchema = z.enum(["1xx", "2xx", "3xx", "4xx", "5xx"]);
const NamedSchema = z.string().trim().min(1);

const TraceViewSchema = z.enum(["sessions", "flat"]);
export type TraceView = z.infer<typeof TraceViewSchema>;

const parseWorkbench = zodSearch({
  range: searchText.pipe(RangeSchema),
  provider: valueListOf(RecordedProviderSchema),
  host: valueListOf(NamedSchema),
  billingMode: valueListOf(BillingModeSchema),
  caller: valueListOf(NamedSchema),
  model: valueListOf(NamedSchema),
  status: valueListOf(StatusClassSchema),
  costBasis: valueListOf(TraceCostBasisSchema),
  /** Requests that used something but have no price, whatever the reason. */
  unpriced: valueListOf(z.literal("yes")),
  view: searchText.pipe(TraceViewSchema),
  /** How Spend rolls its rows up. */
  groupBy: searchText.pipe(SpendGroupBySchema),
  /**
   * What the inspector shows: `session:<key>`, `trace:<trace>:<span>`,
   * `credit:<provider>`, `model:<catalog id>`, `host:<name>`, `key:<id>` or
   * `alias:<name>`. An empty name after
   * `key:` or `alias:` starts a new one.
   */
  selected: searchText.pipe(z.string().min(1)),
  /** One-based turn of the selected session. */
  turn: searchText.transform(Number).pipe(z.number().int().positive()),
  /** Spend keeps what providers and tools report folded away. */
  reported: searchText.pipe(z.literal("open")),
  /** Inbound links from Agents and Tempo name only a trace. */
  traceId: searchText,
});
export type WorkbenchSearch = ReturnType<typeof parseWorkbench>;

export const FILTER_KEYS = [
  "billingMode",
  "provider",
  "host",
  "caller",
  "model",
  "status",
  "costBasis",
  "unpriced",
] as const;
export type FilterKey = (typeof FILTER_KEYS)[number];

export const FILTER_LABELS: Readonly<Record<FilterKey, string>> = {
  billingMode: "Billing",
  provider: "Provider",
  host: "Host",
  caller: "Workload",
  model: "Model",
  status: "Status",
  costBasis: "Cost basis",
  unpriced: "Without a price",
};

/** What counts as an error everywhere. */
export const FAILED: NonNullable<WorkbenchSearch["status"]> = ["4xx", "5xx"];

/** Every report of traffic takes every filter. */
export const TRAFFIC_FILTERS: ReadonlySet<FilterKey> = new Set(FILTER_KEYS);
/** For a lens that lists every record, whatever the slice. */
export const NO_FILTERS: ReadonlySet<FilterKey> = new Set();

export type Filters = Readonly<
  { range: Range } & Partial<Pick<WorkbenchSearch, FilterKey>>
>;

/** What a route keeps of its URL. Lists stay text, or the router writes JSON. */
export function llmWorkbenchSearch(search: Record<string, unknown>) {
  const parsed = parseWorkbench(search);
  const text = (key: FilterKey): string | undefined =>
    parsed[key] === undefined ? undefined : joinValues(parsed[key]);
  return {
    ...parsed,
    billingMode: text("billingMode"),
    provider: text("provider"),
    host: text("host"),
    caller: text("caller"),
    model: text("model"),
    status: text("status"),
    costBasis: text("costBasis"),
    unpriced: text("unpriced"),
  };
}

/** Whether anything but the range narrows the traffic. */
export function isNarrowed(filters: Filters): boolean {
  return FILTER_KEYS.some((key) => filters[key] !== undefined);
}

/** A link to a lens. Text such as a selection is kept as it is. */
export function lensHref(
  path: string,
  search: Partial<Filters> & {
    readonly view?: TraceView;
    readonly selected?: string;
  } = {},
): string {
  const { range, view, selected } = search;
  const params = new URLSearchParams();
  if (range !== undefined && range !== DEFAULT_RANGE)
    params.set("range", range);
  if (view !== undefined) params.set("view", view);
  if (selected !== undefined) params.set("selected", selected);
  for (const key of FILTER_KEYS) {
    const values = search[key];
    if (values !== undefined) params.set(key, joinValues(values));
  }
  const query = params.toString();
  return query === "" ? path : `${path}?${query}`;
}

export function clearedFilters(): SearchPatch {
  return Object.fromEntries(FILTER_KEYS.map((key) => [key, undefined]));
}

/** The filters in the URL, less those that this view cannot apply. */
export function applicableFilters(
  search: WorkbenchSearch,
  supported: ReadonlySet<FilterKey>,
): Filters {
  return {
    range: search.range ?? DEFAULT_RANGE,
    ...Object.fromEntries(
      FILTER_KEYS.filter(
        (key) => supported.has(key) && search[key] !== undefined,
      ).map((key) => [key, search[key]]),
    ),
  };
}

export function useWorkbench() {
  const search = useRouteSearch(parseWorkbench);
  return { search, update: useSearchUpdate() };
}

const RANGE_HOURS: Readonly<Record<Exclude<Range, "mtd">, number>> = {
  "1h": 1,
  "24h": 24,
  "7d": 7 * 24,
  "30d": 30 * 24,
  "90d": 90 * 24,
};

export const RANGE_LABELS: Readonly<Record<Range, string>> = {
  "1h": "1h",
  "24h": "24h",
  "7d": "7d",
  "30d": "30d",
  mtd: "MTD",
  "90d": "90d",
};

export const RANGE_TITLES: Readonly<Record<Range, string>> = {
  "1h": "Last hour",
  "24h": "Last 24 hours",
  "7d": "Last 7 days",
  "30d": "Last 30 days",
  mtd: "Month to date (UTC)",
  "90d": "Last 90 days",
};

export function rangeSince(
  range: Range,
  now: Temporal.Instant = systemClock.now(),
): Temporal.Instant {
  return range === "mtd"
    ? now.toZonedDateTimeISO("UTC").with({ day: 1 }).startOfDay().toInstant()
    : now.subtract({ hours: RANGE_HOURS[range] });
}

function utcDay(instant: Temporal.Instant): string {
  return instant.toZonedDateTimeISO("UTC").toPlainDate().toString();
}

/** Whole UTC days, inclusive: bills and credits exist only per day. */
export function rangeDays(
  range: Range,
  now: Temporal.Instant = systemClock.now(),
): { readonly since: string; readonly until: string } {
  return { since: utcDay(rangeSince(range, now)), until: utcDay(now) };
}

export type Selection =
  | { readonly kind: "credit"; readonly provider: string }
  | { readonly kind: "session"; readonly key: string }
  | { readonly kind: "model"; readonly id: string }
  | { readonly kind: "host"; readonly name: string }
  /** Null starts a new one. */
  | { readonly kind: "key"; readonly id: string | null }
  | { readonly kind: "alias"; readonly name: string | null }
  | {
      readonly kind: "trace";
      readonly traceId: string;
      readonly spanId: string | null;
    };

export function sessionSelection(key: string): string {
  return `session:${key}`;
}

export function creditSelection(provider: string): string {
  return `credit:${provider}`;
}

export function modelSelection(id: string): string {
  return `model:${id}`;
}

export function hostSelection(name: string): string {
  return `host:${name}`;
}

export function keySelection(id: string | null): string {
  return `key:${id ?? ""}`;
}

export function aliasSelection(name: string | null): string {
  return `alias:${name ?? ""}`;
}

export function traceSelection(traceId: string, spanId: string): string {
  return `trace:${traceId}:${spanId}`;
}

/** `kind:rest` as one selection, or null for an unknown or empty one. */
function parseSelected(selected: string): Selection | null {
  const separator = selected.indexOf(":");
  const kind = selected.slice(0, Math.max(0, separator));
  const rest = selected.slice(separator + 1);
  if (kind === "key") return { kind, id: rest === "" ? null : rest };
  if (kind === "alias") return { kind, name: rest === "" ? null : rest };
  if (rest === "") return null;
  switch (kind) {
    case "session":
      return { kind, key: rest };
    case "model":
      return { kind, id: rest };
    case "host":
      return { kind, name: rest };
    case "credit":
      return { kind, provider: rest };
    case "trace": {
      const [id = "", spanId] = rest.split(":");
      return id === "" ? null : { kind, traceId: id, spanId: spanId ?? null };
    }
    default:
      return null;
  }
}

export function parseSelection(search: {
  readonly selected?: string | undefined;
  readonly traceId?: string | undefined;
}): Selection | null {
  const { selected, traceId } = search;
  if (selected !== undefined) return parseSelected(selected);
  return traceId === undefined || traceId === ""
    ? null
    : { kind: "trace", traceId, spanId: null };
}
