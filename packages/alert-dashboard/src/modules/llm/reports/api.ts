/**
 * Reads of the gateway's reports. A range is part of the query key by name and
 * becomes an instant only when fetched, so a refresh always ends "now".
 */
import {
  infiniteQueryOptions,
  queryOptions,
  skipToken,
} from "@tanstack/react-query";
import { z } from "zod";

import {
  fetchLlmJson,
  fetchLlmPage,
  llmQueryKeys,
  REPORT,
} from "#modules/llm/api.ts";
import { LlmApiError } from "./api-error.ts";
import {
  CatalogReportSchema,
  FacetsSchema,
  FinanceDaySchema,
  FinanceSummarySchema,
  FleetHostSchema,
  GroupedDailySpendRowSchema,
  GroupedSpendRowSchema,
  SessionRowSchema,
  SessionTurnSchema,
  TotalSpendRowSchema,
  type SpendGroupBy,
} from "#modules/llm/reports/schema.ts";
import {
  TraceArchiveRowSchema,
  type TraceArchiveRow,
} from "#modules/llm/schema.ts";
import {
  rangeDays,
  rangeSince,
  type Filters,
  type Range,
} from "#modules/llm/workbench/search.ts";

const LIVE_TAIL_MS = 5000;
export const SESSIONS_LIMIT = 500;
export const TURNS_LIMIT = 2000;
const PAGE_ROWS = 100;

type Value = string | number;
type Params = Readonly<Record<string, Value | readonly Value[] | undefined>>;

/** The gateway reads a repeated name as several values. */
function toQuery(params: Params): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    for (const entry of value === undefined ? [] : [value].flat()) {
      search.append(key, String(entry));
    }
  }
  return search.toString();
}

/** The one place that knows how the gateway names Hub's filters. */
function filterParams(filters: Filters): Params {
  return {
    provider: filters.provider,
    billing_mode: filters.billingMode,
    host: filters.host,
    caller: filters.caller,
    model: filters.model,
    cost_basis: filters.costBasis,
    status_class: filters.status,
    unpriced_only: filters.unpriced === undefined ? undefined : "true",
  };
}

function reportKey(name: string, ...parts: readonly unknown[]) {
  return [...llmQueryKeys.all, "report", name, ...parts] as const;
}

/**
 * A gateway from before grouped spend ignores `group_by` and answers with its
 * older rows. Those are not this report, so they count as not available.
 */
function assertGrouped(rows: unknown): void {
  const first = z.array(z.record(z.string(), z.unknown())).parse(rows)[0];
  if (first !== undefined && !("group_value" in first)) {
    throw new LlmApiError(
      501,
      "The running LLM Gateway does not offer this yet",
    );
  }
}

function groupedQuery<T extends z.ZodType>(
  path: "/spend" | "/spend/daily",
  schema: T,
  request: {
    readonly filters: Filters;
    readonly groupBy: SpendGroupBy | "total";
  },
) {
  const { filters, groupBy } = request;
  return queryOptions({
    queryKey: reportKey(path, groupBy, filters),
    queryFn: async ({ signal }): Promise<z.infer<T>[]> => {
      const query = toQuery({
        ...filterParams(filters),
        group_by: groupBy,
        since: rangeSince(filters.range).toString(),
      });
      const rows = await fetchLlmJson(`${path}?${query}`, z.unknown(), signal);
      assertGrouped(rows);
      return z.array(schema).parse(rows);
    },
    ...REPORT,
  });
}

export function groupedSpendQuery(filters: Filters, groupBy: SpendGroupBy) {
  return groupedQuery("/spend", GroupedSpendRowSchema, { filters, groupBy });
}

export function groupedDailySpendQuery(
  filters: Filters,
  groupBy: SpendGroupBy,
) {
  return groupedQuery("/spend/daily", GroupedDailySpendRowSchema, {
    filters,
    groupBy,
  });
}

/** One row for the whole slice: only it has percentiles across both modes. */
export function totalSpendQuery(filters: Filters) {
  return groupedQuery("/spend", TotalSpendRowSchema, {
    filters,
    groupBy: "total",
  });
}

export function facetsQuery(filters: Filters) {
  return queryOptions({
    queryKey: reportKey("facets", filters),
    queryFn: ({ signal }) =>
      fetchLlmJson(
        `/facets?${toQuery({
          ...filterParams(filters),
          since: rangeSince(filters.range).toString(),
        })}`,
        FacetsSchema,
        signal,
      ),
    ...REPORT,
  });
}

export function financeSummaryQuery(range: Range) {
  return queryOptions({
    queryKey: reportKey("finance", range),
    queryFn: ({ signal }) =>
      fetchLlmJson(
        `/finance/summary?${toQuery(rangeDays(range))}`,
        FinanceSummarySchema,
        signal,
      ),
    ...REPORT,
  });
}

export function financeDailyQuery(range: Range) {
  return queryOptions({
    queryKey: reportKey("finance-daily", range),
    queryFn: ({ signal }) =>
      fetchLlmJson(
        `/finance/daily?${toQuery(rangeDays(range))}`,
        z.array(FinanceDaySchema),
        signal,
      ),
    ...REPORT,
  });
}

export function catalogQuery() {
  return queryOptions({
    queryKey: reportKey("catalog"),
    queryFn: ({ signal }) =>
      fetchLlmJson("/catalog", CatalogReportSchema, signal),
    ...REPORT,
  });
}

export function fleetQuery() {
  return queryOptions({
    queryKey: reportKey("fleet"),
    queryFn: ({ signal }) =>
      fetchLlmJson("/fleet/parity", z.array(FleetHostSchema), signal),
    ...REPORT,
  });
}

function sessionsPath(filters: Filters, limit: number, cursor?: string) {
  return `/sessions?${toQuery({
    ...filterParams(filters),
    since: rangeSince(filters.range).toString(),
    limit,
    cursor,
  })}`;
}

/** The newest sessions in one request, to rank them by size. */
export function sessionsQuery(filters: Filters) {
  return queryOptions({
    queryKey: reportKey("sessions", filters),
    queryFn: ({ signal }) =>
      fetchLlmJson(
        sessionsPath(filters, SESSIONS_LIMIT),
        z.array(SessionRowSchema),
        signal,
      ),
    ...REPORT,
  });
}

export function sessionPagesQuery(filters: Filters, live: boolean) {
  return infiniteQueryOptions({
    queryKey: reportKey("session-pages", filters),
    queryFn: ({ signal, pageParam }) =>
      fetchLlmPage(
        sessionsPath(
          filters,
          PAGE_ROWS,
          pageParam === "" ? undefined : pageParam,
        ),
        SessionRowSchema,
        signal,
      ),
    initialPageParam: "",
    getNextPageParam: (page) => page.nextCursor,
    ...REPORT,
    refetchInterval: live && LIVE_TAIL_MS,
  });
}

export function sessionTurnsQuery(sessionKey: string) {
  return queryOptions({
    queryKey: reportKey("turns", sessionKey),
    queryFn: ({ signal }) =>
      fetchLlmJson(
        `/sessions/${encodeURIComponent(sessionKey)}/turns?limit=${String(TURNS_LIMIT)}`,
        z.array(SessionTurnSchema),
        signal,
      ),
    ...REPORT,
  });
}

/** Archive rows around one turn, which name the stored object of each request. */
export function turnArchiveQuery(
  turn:
    | {
        readonly trace_id: string | null;
        readonly session_id: string | null;
        readonly launch_id: string | null;
        readonly since: string;
      }
    | undefined,
) {
  const scope =
    turn?.session_id == null
      ? turn?.launch_id == null
        ? undefined
        : { launch_id: turn.launch_id }
      : { session_id: turn.session_id };
  return queryOptions({
    queryKey: reportKey("turn-archive", scope, turn?.since),
    queryFn:
      scope === undefined
        ? skipToken
        : ({ signal }) =>
            fetchLlmJson(
              `/traces?${toQuery({ ...scope, since: turn?.since, limit: 1000 })}`,
              z.array(TraceArchiveRowSchema),
              signal,
            ),
    ...REPORT,
  });
}

export function tracePagesQuery(filters: Filters, live: boolean) {
  return infiniteQueryOptions({
    queryKey: reportKey("traces", filters),
    queryFn: ({
      signal,
      pageParam,
    }): Promise<{
      rows: TraceArchiveRow[];
      nextCursor: string | null;
    }> =>
      fetchLlmPage(
        `/traces?${toQuery({
          ...filterParams(filters),
          since: rangeSince(filters.range).toString(),
          limit: PAGE_ROWS,
          cursor: pageParam === "" ? undefined : pageParam,
        })}`,
        TraceArchiveRowSchema,
        signal,
      ),
    initialPageParam: "",
    getNextPageParam: (page) => page.nextCursor,
    ...REPORT,
    refetchInterval: live && LIVE_TAIL_MS,
  });
}
