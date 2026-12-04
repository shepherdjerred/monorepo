/**
 * Every search parameter a Hub page reads, as the Zod shapes its route
 * validates with console-client's `zodSearch`. A page reads its route's search
 * through the same validator (`useRouteSearch`), so the URL is parsed once and
 * typed. A value that does not parse is dropped and the page falls back to its
 * default. Filters that report a malformed bookmark themselves ("Invalid
 * history filters.") take the raw text here and validate it on the page.
 *
 * This module is in the entry chunk with the route tree, so it imports schemas
 * only, never a page.
 */
import { searchText, zodSearch } from "@shepherdjerred/console-client";
import { DigestKindSchema } from "@shepherdjerred/ops-model/digest.ts";
import { ReportVerdictSchema } from "@shepherdjerred/ops-model/reports/report-envelope.ts";
import {
  TraceRangeSchema,
  TraceSourceSchema,
  TraceStatusFilterSchema,
} from "@shepherdjerred/llm-observability/llm-traces";
import { z } from "zod";

import { SeriesRangeSchema } from "#shared/ops-schema";
import {
  ReportFeedDeliveryStatusSchema,
  ReportsFeedTabSchema,
} from "#shared/reports-schema";

/** `?range=`: the chart range of an ops page. */
export const RANGE_SEARCH = { range: searchText.pipe(SeriesRangeSchema) };
export const rangeSearch = zodSearch(RANGE_SEARCH);

export const AttentionFilterSchema = z.enum(["all", "waiting"]);
export type AttentionFilter = z.infer<typeof AttentionFilterSchema>;

/** Home: `?show=waiting` narrows the attention panel. */
export const HOME_SEARCH = { show: searchText.pipe(AttentionFilterSchema) };
export const homeSearch = zodSearch(HOME_SEARCH);

export const ExplorerTabSchema = z.enum([
  "nodes",
  "workloads",
  "databases",
  "storage",
]);
export type ExplorerTab = z.infer<typeof ExplorerTabSchema>;

/** Cluster: the explorer tab and whether retained workloads are listed. */
export const clusterSearch = zodSearch({
  ...RANGE_SEARCH,
  tab: searchText.pipe(ExplorerTabSchema),
  retained: searchText.pipe(z.literal("1")),
});

export const OBS_TABS = [
  "prometheus",
  "loki",
  "tempo",
  "grafana",
  "alloy",
] as const;
export const ObsTabSchema = z.enum(OBS_TABS);
export type ObsTab = z.infer<typeof ObsTabSchema>;

/** A service page: its range, and the observability service's tab. */
export const serviceSearch = zodSearch({
  ...RANGE_SEARCH,
  tab: searchText.pipe(ObsTabSchema),
});

/** Renovate: expanded rows (comma-separated ids) and the merges tab. */
export const renovateSearch = zodSearch({
  ...RANGE_SEARCH,
  expand: searchText,
  tab: searchText.pipe(z.literal("merged")),
});

/** Review: the digest kind. */
export const reviewSearch = zodSearch({
  kind: searchText.pipe(DigestKindSchema),
});

/** Reports: the feed tab and its filters. */
export const reportsSearch = zodSearch({
  tab: searchText.pipe(ReportsFeedTabSchema),
  scheduleId: searchText,
  mailbox: searchText,
  verdict: searchText.pipe(ReportVerdictSchema),
  delivery: searchText.pipe(ReportFeedDeliveryStatusSchema),
  hasPr: searchText.pipe(z.literal("1")),
  q: searchText,
});
export type ReportsSearch = ReturnType<typeof reportsSearch>;

export const DetailViewModeSchema = z.enum(["inspector", "email"]);
export type DetailViewMode = z.infer<typeof DetailViewModeSchema>;

/** A report run, digest or incident email: inspector or rendered email. */
export const reportDetailSearch = zodSearch({
  view: searchText.pipe(DetailViewModeSchema),
});

/**
 * Active alerts and House. The page validates the filters itself so a
 * malformed bookmark says "Invalid … filters" instead of showing everything.
 */
export const alertsSearch = zodSearch({
  q: searchText,
  severity: searchText,
  suppression: searchText,
  state: searchText,
  watchdog: searchText,
});
export type AlertsSearch = ReturnType<typeof alertsSearch>;

/** History: the scope and its filters, validated on the page like alerts. */
export const historySearch = zodSearch({
  scope: searchText,
  type: searchText,
  severity: searchText,
  from: searchText,
  to: searchText,
  alertname: searchText,
  namespace: searchText,
});
export type HistorySearch = ReturnType<typeof historySearch>;

/** Promotion: `?source=` opens that source's history. */
export const promotionSearch = zodSearch({ source: searchText });

/** The traces list: source, range and filters. */
export const tracesSearch = zodSearch({
  source: searchText.pipe(TraceSourceSchema),
  range: searchText.pipe(TraceRangeSchema),
  status: searchText.pipe(TraceStatusFilterSchema),
  service: searchText,
  workload: searchText,
  provider: searchText,
  model: searchText,
  subjectId: searchText,
  q: searchText,
});
export type TracesSearch = ReturnType<typeof tracesSearch>;

export const TRACE_DETAIL_TABS = [
  "trajectory",
  "waterfall",
  "archive",
] as const;
export type TraceDetailTab = (typeof TRACE_DETAIL_TABS)[number];

/** A trace: the inspector tab. */
export const traceDetailSearch = zodSearch({
  tab: searchText.pipe(z.enum(TRACE_DETAIL_TABS)),
});
