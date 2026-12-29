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

import { fetchLlmJson, fetchLlmPage, llmQueryKeys } from "#modules/llm/api.ts";
import { LlmApiError } from "./api-error.ts";
import {
  CatalogReportSchema,
  FacetsSchema,
  FinanceSummarySchema,
  FleetHostSchema,
  GroupedDailySpendRowSchema,
  GroupedSpendRowSchema,
  SessionRowSchema,
  SessionTurnSchema,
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
  type StatusFilter,
} from "#modules/llm/workbench/search.ts";

const REFRESH_MS = 30_000;
const LIVE_TAIL_MS = 5000;
export const SESSIONS_LIMIT = 500;
export const TURNS_LIMIT = 2000;
const TRACE_PAGE = 100;

type Params = Readonly<Record<string, string | number | undefined>>;

const STATUS_BOUNDS: Readonly<
  Record<StatusFilter, readonly [min: number, max: number]>
> = {
  "2xx": [200, 299],
  "3xx": [300, 399],
  "4xx": [400, 499],
  "5xx": [500, 599],
  error: [400, 599],
};

function toQuery(params: Params): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) search.set(key, String(value));
  }
  return search.toString();
}

function filterParams(filters: Filters): Params {
  const bounds =
    filters.status === undefined ? undefined : STATUS_BOUNDS[filters.status];
  return {
    provider: filters.provider,
    billing_mode: filters.billingMode,
    host: filters.host,
    caller: filters.caller,
    model: filters.model,
    cost_basis: filters.costBasis,
    status_min: bounds?.[0],
    status_max: bounds?.[1],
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
  request: { readonly filters: Filters; readonly groupBy: SpendGroupBy },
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
    retry: false,
    refetchInterval: REFRESH_MS,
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
    retry: false,
    refetchInterval: REFRESH_MS,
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
    retry: false,
    refetchInterval: REFRESH_MS,
  });
}

export function catalogQuery() {
  return queryOptions({
    queryKey: reportKey("catalog"),
    queryFn: ({ signal }) =>
      fetchLlmJson("/catalog", CatalogReportSchema, signal),
    retry: false,
    refetchInterval: 10 * REFRESH_MS,
  });
}

export function fleetQuery() {
  return queryOptions({
    queryKey: reportKey("fleet"),
    queryFn: ({ signal }) =>
      fetchLlmJson("/fleet/parity", z.array(FleetHostSchema), signal),
    retry: false,
    refetchInterval: 2 * REFRESH_MS,
  });
}

export function sessionsQuery(filters: Filters, live = false) {
  return queryOptions({
    queryKey: reportKey("sessions", filters),
    queryFn: ({ signal }) =>
      fetchLlmJson(
        `/sessions?${toQuery({
          ...filterParams(filters),
          since: rangeSince(filters.range).toString(),
          limit: SESSIONS_LIMIT,
        })}`,
        z.array(SessionRowSchema),
        signal,
      ),
    retry: false,
    refetchInterval: live ? LIVE_TAIL_MS : REFRESH_MS,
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
    retry: false,
    refetchInterval: REFRESH_MS,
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
    retry: false,
    refetchInterval: REFRESH_MS,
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
          limit: TRACE_PAGE,
          cursor: pageParam === "" ? undefined : pageParam,
        })}`,
        TraceArchiveRowSchema,
        signal,
      ),
    initialPageParam: "",
    getNextPageParam: (page) => page.nextCursor,
    retry: false,
    refetchInterval: live ? LIVE_TAIL_MS : REFRESH_MS,
  });
}
