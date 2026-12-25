import type { DashboardTile } from "#shared/dashboards.ts";
import type { AnalyticsRepository } from "./repository.ts";

/** Below this, one slow view decides the p95. */
const SMALL_SAMPLE = 20;

function roundMs(value: number | null): number | null {
  return value === null ? null : Math.round(value);
}

function noteFor(sample: number, capped: number): string {
  return [
    ...(sample < SMALL_SAMPLE ? ["small sample"] : []),
    ...(capped > 0 ? [`${String(capped)} longer than 1 h`] : []),
  ].join(", ");
}

function cutOff(shown: number, total: number): string {
  return shown < total
    ? ` Showing the slowest ${String(shown)} of ${String(total)} rows.`
    : "";
}

export async function buildConsoleLatencyTiles(
  repo: AnalyticsRepository,
  days: number,
  now: Date,
): Promise<DashboardTile[]> {
  const { routes, slowCalls } = await repo.getConsoleLatency(days, now);
  const nothingReported = routes.totalEvents + slowCalls.totalEvents === 0;
  return [
    {
      id: "console_routes",
      title: "Pages by route",
      description: `Time until a page was usable: every query it waits for had settled. The percentiles cover usable views only, so read them next to failed and abandoned. Slowest first.${cutOff(routes.rows.length, routes.totalGroups)}`,
      kind: "table",
      emptyMessage: nothingReported
        ? "No console has reported anything in this window."
        : "Consoles reported slow calls in this window, but no page views.",
      columns: [
        "route",
        "console",
        "view",
        "device",
        "usable",
        "p50_ms",
        "p95_ms",
        "failed",
        "abandoned",
        "abandoned_p50_ms",
        "slowest_ms",
        "note",
      ],
      rows: routes.rows.map((row) => ({
        route: row.route,
        console: row.console,
        view: row.view === "load" ? "first load" : "navigation",
        device: row.device,
        usable: row.usable,
        p50_ms: roundMs(row.p50Ms),
        p95_ms: roundMs(row.p95Ms),
        failed: row.failed,
        abandoned: row.abandoned,
        abandoned_p50_ms: roundMs(row.abandonedP50Ms),
        slowest_ms: row.slowestMs,
        note: noteFor(row.usable, row.capped),
      })),
    },
    {
      id: "console_slow_calls",
      title: "Slow API calls",
      description: `Calls that took 500 ms or more, as the browser saw them. Pages do not wait for optional calls. Slowest first.${cutOff(slowCalls.rows.length, slowCalls.totalGroups)}`,
      kind: "table",
      emptyMessage: nothingReported
        ? "No console has reported anything in this window."
        : `No API call took 500 ms or more, across ${String(routes.totalEvents)} page views.`,
      columns: [
        "procedure",
        "console",
        "route",
        "slow_calls",
        "p50_ms",
        "p95_ms",
        "failed",
        "aborted",
        "slowest_ms",
        "optional",
        "note",
      ],
      rows: slowCalls.rows.map((row) => ({
        procedure: row.procedure,
        console: row.console,
        route: row.route,
        slow_calls: row.calls,
        p50_ms: roundMs(row.p50Ms),
        p95_ms: roundMs(row.p95Ms),
        failed: row.failed,
        aborted: row.aborted,
        slowest_ms: row.slowestMs,
        optional: row.optional,
        note: noteFor(row.calls, row.capped),
      })),
    },
  ];
}
