import * as dashboard from "@grafana/grafana-foundation-sdk/dashboard";
import * as prometheus from "@grafana/grafana-foundation-sdk/prometheus";
import * as timeseries from "@grafana/grafana-foundation-sdk/timeseries";
import {
  SCOUT_DASHBOARD_FILTER as filter,
  type PrometheusDatasource,
} from "./scout-dashboard-filter.ts";

const panels = [
  {
    title: "Matches stored today and daily cap",
    description:
      "Durable match count for the current UTC day and the configured ceiling.",
    unit: "short",
    targets: [
      [
        `max by (environment) (scout_crawl_matches_today{${filter}})`,
        "{{environment}} stored",
      ],
      [
        `max by (environment) (scout_crawl_daily_match_budget{${filter}})`,
        "{{environment}} cap",
      ],
    ],
  },
  {
    title: "Matches per minute and tick allowance",
    description:
      "Recent stored matches per minute alongside the latest paced allowance per tick.",
    unit: "short",
    targets: [
      [
        `sum by (environment) (rate(scout_crawl_matches_crawled_total{${filter}}[15m])) * 60`,
        "{{environment}} stored per minute",
      ],
      [
        `max by (environment) (scout_crawl_tick_match_allowance{${filter}})`,
        "{{environment}} tick allowance",
      ],
    ],
  },
  {
    title: "Crawl tick stops",
    description:
      "One observation per successful activity attempt. A rate of one tick per minute is normal while enabled.",
    unit: "short",
    targets: [
      [
        `sum by (environment, reason) (rate(scout_crawl_tick_stops_total{${filter}}[15m])) * 60`,
        "{{environment}} {{reason}}",
      ],
    ],
  },
  {
    title: "Tick duration and admission waits",
    description:
      "P95 tick duration and requested Riot admission wait. A wait marked stop ended work; retries can be counted repeatedly.",
    unit: "s",
    targets: [
      [
        `histogram_quantile(0.95, sum by (environment, le) (rate(scout_crawl_tick_duration_seconds_bucket{${filter}}[15m])))`,
        "{{environment}} tick",
      ],
      [
        `histogram_quantile(0.95, sum by (environment, decision, le) (rate(scout_crawl_admission_wait_seconds_bucket{${filter}}[15m])))`,
        "{{environment}} wait {{decision}}",
      ],
    ],
  },
  {
    title: "Eligible frontier by depth",
    description:
      "Rows past their next eligible time. Depth zero comes directly from tracked matches.",
    unit: "short",
    targets: [
      [
        `max by (environment, depth) (scout_crawl_frontier_eligible{${filter}})`,
        "{{environment}} depth {{depth}}",
      ],
    ],
  },
  {
    title: "Oldest eligible frontier row",
    description:
      "Waiting time at each depth. Zero means no eligible frontier row.",
    unit: "s",
    targets: [
      [
        `max by (environment, depth) (scout_crawl_frontier_oldest_eligible_age_seconds{${filter}})`,
        "{{environment}} depth {{depth}}",
      ],
    ],
  },
  {
    title: "Riot 429s by request priority",
    description:
      "Upstream responses, grouped separately from Scout's own admission decisions.",
    unit: "short",
    targets: [
      [
        `sum by (environment, priority) (rate(riot_api_429_total{${filter}}[15m])) * 60`,
        "{{environment}} {{priority}}",
      ],
    ],
  },
  {
    title: "Post-match poll and lake publication age",
    description:
      "Compare the crawl against normal tracking health. Lake publication age is measured from the last published fold.",
    unit: "s",
    targets: [
      [
        `max by (environment) (scout_durable_postmatch_poll_age_seconds{${filter}})`,
        "{{environment}} post-match poll",
      ],
      [
        `time() - max by (environment) (report_lake_last_publish_timestamp_seconds{${filter},tier="fold"} > 0)`,
        "{{environment}} lake fold",
      ],
    ],
  },
  {
    title: "Notification and match processing backlog",
    description:
      "Age of the oldest match processing or notification delivery work waiting in the durable pipeline.",
    unit: "s",
    targets: [
      [
        `max by (environment, family) (scout_durable_backlog_oldest_age_seconds{${filter},family=~"stalled-match-processing|ready-notification-intents"})`,
        "{{environment}} {{family}}",
      ],
    ],
  },
  {
    title: "Committed raw segment storage",
    description:
      "Compressed bytes recorded in the crawl segment ledger. Storage can decrease after pruning or erasure.",
    unit: "bytes",
    targets: [
      [
        `max by (environment) (scout_crawl_committed_raw_bytes{${filter}})`,
        "{{environment}} raw segments",
      ],
    ],
  },
] as const;

export function addScoutCrawlRow(
  builder: dashboard.DashboardBuilder,
  datasource: PrometheusDatasource,
): void {
  const rowY = 223;
  builder.withRow(
    new dashboard.RowBuilder("Participant crawl").gridPos({
      x: 0,
      y: rowY,
      w: 24,
      h: 1,
    }),
  );
  for (const [
    index,
    { title, description, unit, targets },
  ] of panels.entries()) {
    const panel = new timeseries.PanelBuilder()
      .title(title)
      .description(description)
      .unit(unit)
      .datasource(datasource)
      .gridPos({
        x: (index % 2) * 12,
        y: rowY + 1 + Math.floor(index / 2) * 8,
        w: 12,
        h: 8,
      });
    for (const [expr, legend] of targets) {
      panel.withTarget(
        new prometheus.DataqueryBuilder().expr(expr).legendFormat(legend),
      );
    }
    builder.withPanel(panel);
  }
}
