import { trpcErrorCode } from "@shepherdjerred/console-client";
import type { DigestKind } from "@shepherdjerred/ops-model/digest.ts";
import { keepPreviousData, queryOptions } from "@tanstack/react-query";
import { z } from "zod";

import { trpcClient } from "#client/trpc.ts";
import type { ReportsFeedQueryInput } from "#shared/reports-schema";

const ApiErrorBodySchema = z.object({
  error: z.string(),
});

export class ReportsApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "ReportsApiError";
  }
}

export function isReportsNotFound(error: unknown): boolean {
  if (error instanceof ReportsApiError && error.status === 404) {
    return true;
  }
  return trpcErrorCode(error) === "NOT_FOUND";
}

export async function fetchReportsJson<T extends z.ZodType>(
  path: string,
  schema: T,
  signal?: AbortSignal,
): Promise<z.infer<T>> {
  const response = await globalThis.fetch(path, {
    headers: { accept: "application/json" },
    ...(signal === undefined ? {} : { signal }),
  });
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const parsed = ApiErrorBodySchema.safeParse(body);
    throw new ReportsApiError(
      response.status,
      parsed.success
        ? parsed.data.error
        : `Request failed with HTTP ${String(response.status)}`,
    );
  }
  return schema.parse(body);
}

const REFRESH_MS = 60_000;

export function buildFeedSearchString(query: ReportsFeedQueryInput): string {
  const params = new URLSearchParams();
  if (query.tab !== undefined && query.tab !== "all") {
    params.set("tab", query.tab);
  }
  if (query.scheduleId !== undefined && query.scheduleId.length > 0) {
    params.set("scheduleId", query.scheduleId);
  }
  if (query.mailbox !== undefined && query.mailbox.length > 0) {
    params.set("mailbox", query.mailbox);
  }
  if (query.verdict !== undefined) {
    params.set("verdict", query.verdict);
  }
  if (query.delivery !== undefined) {
    params.set("delivery", query.delivery);
  }
  if (query.hasPr === "1") {
    params.set("hasPr", "1");
  }
  if (query.q !== undefined && query.q.trim().length > 0) {
    params.set("q", query.q.trim());
  }
  if (typeof query.limit === "number") {
    params.set("limit", String(query.limit));
  }
  const serialized = params.toString();
  return serialized.length === 0 ? "" : `?${serialized}`;
}

export const reportsKeys = {
  all: ["reports"] as const,
  overview: () => [...reportsKeys.all, "overview"] as const,
  feeds: () => [...reportsKeys.all, "feed"] as const,
  feed: (query: ReportsFeedQueryInput) =>
    [...reportsKeys.feeds(), buildFeedSearchString(query)] as const,
  run: (id: string) => [...reportsKeys.all, "run", id] as const,
  digest: (kind: DigestKind, periodKey: string) =>
    [...reportsKeys.all, "digest", kind, periodKey] as const,
  incident: (id: string) => [...reportsKeys.all, "incident", id] as const,
};

export function reportsOverviewQuery() {
  return queryOptions({
    queryKey: reportsKeys.overview(),
    queryFn: ({ signal }) =>
      trpcClient.reports.overview.query(undefined, { signal }),
    refetchInterval: REFRESH_MS,
  });
}

export function reportsFeedQuery(query: ReportsFeedQueryInput) {
  const normalized = Object.fromEntries(
    Object.entries(query).flatMap(([key, value]) => {
      if (value === undefined) return [];
      if (typeof value === "string") {
        const trimmed = value.trim();
        return trimmed.length === 0 ? [] : [[key, trimmed]];
      }
      return [[key, value]];
    }),
  );
  return queryOptions({
    queryKey: reportsKeys.feed(query),
    queryFn: ({ signal }) =>
      trpcClient.reports.feed.query(normalized, { signal }),
    placeholderData: keepPreviousData,
    refetchInterval: REFRESH_MS,
  });
}

export function reportRunDetailQuery(id: string) {
  return queryOptions({
    queryKey: reportsKeys.run(id),
    queryFn: ({ signal }) =>
      trpcClient.reports.runById.query({ id }, { signal }),
    refetchInterval: REFRESH_MS,
  });
}

export function digestRunDetailQuery(kind: DigestKind, periodKey: string) {
  return queryOptions({
    queryKey: reportsKeys.digest(kind, periodKey),
    queryFn: ({ signal }) =>
      trpcClient.reports.digestByPeriod.query({ kind, periodKey }, { signal }),
    refetchInterval: REFRESH_MS,
  });
}

export function incidentMailDetailQuery(id: string) {
  return queryOptions({
    queryKey: reportsKeys.incident(id),
    queryFn: ({ signal }) =>
      trpcClient.reports.incidentById.query({ id }, { signal }),
    refetchInterval: REFRESH_MS,
  });
}
