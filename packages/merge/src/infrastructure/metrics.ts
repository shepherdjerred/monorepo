import {
  MergeStateSchema,
  type MergeState,
} from "@shepherdjerred/ops-model/merge.ts";
import { z } from "zod";

export type MergeMetricsQuery = (
  strings: TemplateStringsArray,
  ...values: readonly unknown[]
) => Promise<unknown[]>;

export const MERGE_BATCH_METRIC_STATES = MergeStateSchema.options;

export const MERGE_TRAIN_ACTIVE_METRIC_STATES = [
  "coalescing",
  "assembling",
  "verifying",
  "ready",
  "landing",
  "reconciling",
  "unknown",
] as const;

const ActiveMergeTrainMetricStateSchema = z.enum(
  MERGE_TRAIN_ACTIVE_METRIC_STATES,
);

export type ActiveMergeTrainMetricState = z.infer<
  typeof ActiveMergeTrainMetricStateSchema
>;

export type MergeMetricsSnapshot = {
  readonly batchesByState: Readonly<Record<MergeState, number>>;
  readonly oldestQueuedAgeSeconds: number;
  readonly activeTrainsByState: Readonly<
    Record<ActiveMergeTrainMetricState, number>
  >;
  readonly lastProgressTimestampSeconds: number;
  readonly configErrorsTotal: number;
  readonly flakeRetriesTotal: number;
  readonly mainCiRed: boolean;
};

const CountRowSchema = z.object({
  kind: z.enum(["batch", "train"]),
  state: z.string(),
  count: z.coerce.number().int().nonnegative(),
});

const AggregateRowSchema = z.object({
  oldest_queued_age_seconds: z.coerce.number().nonnegative(),
  last_progress_timestamp_seconds: z.coerce.number().nonnegative(),
  config_errors_total: z.coerce.number().int().nonnegative(),
  flake_retries_total: z.coerce.number().int().nonnegative(),
  train_holding_red_main: z.coerce.boolean(),
});

/** Read-only Merge Queue & Merge Train Prometheus metrics snapshot. */
export async function readMergeMetricsSnapshot(
  sql: MergeMetricsQuery,
  readMainCiRed: () => Promise<boolean> = () => Promise.resolve(false),
): Promise<MergeMetricsSnapshot> {
  const [countRows, aggregateRows, mainIncidentRed] = await Promise.all([
    sql`
      SELECT 'batch' AS kind, state, COUNT(*)::int AS count
      FROM merge_batches
      GROUP BY state
      UNION ALL
      SELECT 'train' AS kind, state, COUNT(*)::int AS count
      FROM merge_trains
      WHERE state IN ('coalescing', 'assembling', 'verifying', 'ready', 'landing', 'reconciling', 'unknown')
      GROUP BY state`,
    sql`
      SELECT
        COALESCE(
          (
            SELECT GREATEST(
              0,
              EXTRACT(EPOCH FROM (clock_timestamp() - MIN(attempt_start.queued_at)))
            )
            FROM merge_batches AS batch
            CROSS JOIN LATERAL (
              SELECT MIN(event.recorded_at) AS queued_at
              FROM merge_events AS event
              WHERE event.batch_id = batch.id
                AND event.attempt = (batch.snapshot->>'attempt')::int
            ) AS attempt_start
            WHERE batch.state IN ('queued', 'checking', 'ready')
          ),
          0
        )::double precision AS oldest_queued_age_seconds,
        GREATEST(
          COALESCE(
            (
              SELECT EXTRACT(EPOCH FROM MAX(recorded_at))
              FROM merge_train_events
              WHERE event NOT IN (
                'pending',
                'unknown',
                'claim-assemble',
                'claim-assemble-refill',
                'claim-verify',
                'claim-land',
                'claim-reconcile',
                'claim-cleanup',
                'covered-by-later-main'
              )
            ),
            0
          ),
          COALESCE(
            (
              SELECT EXTRACT(EPOCH FROM MAX(recorded_at))
              FROM merge_events
              WHERE event NOT IN (
                'pending',
                'unknown',
                'train-progress',
                'claim-prepare',
                'claim-dispatch',
                'claim-reconcile',
                'covered-by-later-main'
              )
            ),
            0
          )
        )::double precision AS last_progress_timestamp_seconds,
        COALESCE(
          (
            SELECT COUNT(*) FILTER (
              WHERE event = 'config-error'
                 OR (
                   event IN ('stale-base', 'ci-failed')
                   AND (
                     snapshot->>'reason' LIKE '%transient status error before any workflow failed%'
                     OR snapshot->>'reason' LIKE '%failed (status error)%'
                   )
                 )
            )::int
            FROM merge_train_events
          ),
          0
        )::int AS config_errors_total,
        COALESCE(
          (
            SELECT COUNT(*) FILTER (WHERE event = 'flake-retry')::int
            FROM merge_train_events
          ),
          0
        )::int AS flake_retries_total,
        EXISTS (
          SELECT 1
          FROM merge_trains
          WHERE state IN ('coalescing', 'assembling', 'verifying', 'ready', 'landing', 'reconciling', 'unknown')
            AND snapshot->>'reason' LIKE 'Main is red%'
        ) AS train_holding_red_main`,
    readMainCiRed().catch((error: unknown) => {
      console.warn(
        JSON.stringify({
          message: "merge_metrics_main_ci_red_failed",
          error: error instanceof Error ? error.message : String(error),
        }),
      );
      return false;
    }),
  ]);

  const batchesByState: Record<MergeState, number> = {
    queued: 0,
    checking: 0,
    ready: 0,
    dispatching: 0,
    reconciling: 0,
    "needs-action": 0,
    unknown: 0,
    landed: 0,
    merged: 0,
    cancelled: 0,
  };
  const activeTrainsByState: Record<ActiveMergeTrainMetricState, number> = {
    coalescing: 0,
    assembling: 0,
    verifying: 0,
    ready: 0,
    landing: 0,
    reconciling: 0,
    unknown: 0,
  };

  for (const raw of countRows) {
    const row = CountRowSchema.parse(raw);
    if (row.kind === "batch") {
      const parsed = MergeStateSchema.safeParse(row.state);
      if (parsed.success) batchesByState[parsed.data] = row.count;
    } else {
      const parsed = ActiveMergeTrainMetricStateSchema.safeParse(row.state);
      if (parsed.success) activeTrainsByState[parsed.data] = row.count;
    }
  }

  const aggregate = AggregateRowSchema.parse(
    aggregateRows[0] ?? {
      oldest_queued_age_seconds: 0,
      last_progress_timestamp_seconds: 0,
      config_errors_total: 0,
      flake_retries_total: 0,
      train_holding_red_main: false,
    },
  );

  return {
    batchesByState,
    oldestQueuedAgeSeconds: Math.floor(aggregate.oldest_queued_age_seconds),
    activeTrainsByState,
    lastProgressTimestampSeconds: Math.floor(
      aggregate.last_progress_timestamp_seconds,
    ),
    configErrorsTotal: aggregate.config_errors_total,
    flakeRetriesTotal: aggregate.flake_retries_total,
    mainCiRed: mainIncidentRed || aggregate.train_holding_red_main,
  };
}

export function renderMergeMetrics(snapshot: MergeMetricsSnapshot): string {
  const lines: string[] = [
    "# HELP merge_queue_batches Number of Merge Queue batches by state",
    "# TYPE merge_queue_batches gauge",
    ...MERGE_BATCH_METRIC_STATES.map(
      (state) =>
        `merge_queue_batches{state=${JSON.stringify(state)}} ${String(snapshot.batchesByState[state])}`,
    ),
    "# HELP merge_queue_oldest_queued_age_seconds Seconds since the oldest waiting Merge Queue batch was submitted or last retried (0 when none queued)",
    "# TYPE merge_queue_oldest_queued_age_seconds gauge",
    `merge_queue_oldest_queued_age_seconds ${String(snapshot.oldestQueuedAgeSeconds)}`,
    "# HELP merge_train_active_count Number of active Merge Trains by state",
    "# TYPE merge_train_active_count gauge",
    ...MERGE_TRAIN_ACTIVE_METRIC_STATES.map(
      (state) =>
        `merge_train_active_count{state=${JSON.stringify(state)}} ${String(snapshot.activeTrainsByState[state])}`,
    ),
    "# HELP merge_train_last_progress_timestamp_seconds Unix epoch seconds of the latest non-idle Merge Train or batch transition",
    "# TYPE merge_train_last_progress_timestamp_seconds gauge",
    `merge_train_last_progress_timestamp_seconds ${String(snapshot.lastProgressTimestampSeconds)}`,
    "# HELP merge_train_config_errors_total Total workflow-less Woodpecker config-extension status errors on Merge Trains",
    "# TYPE merge_train_config_errors_total counter",
    `merge_train_config_errors_total ${String(snapshot.configErrorsTotal)}`,
    "# HELP merge_train_flake_retries_total Total disjoint-lane 1x flake retries executed on Merge Trains",
    "# TYPE merge_train_flake_retries_total counter",
    `merge_train_flake_retries_total ${String(snapshot.flakeRetriesTotal)}`,
    "# HELP merge_main_ci_red Whether main CI is currently red (1) or green/unknown (0) for Merge stall alert gating",
    "# TYPE merge_main_ci_red gauge",
    `merge_main_ci_red ${snapshot.mainCiRed ? "1" : "0"}`,
  ];
  return `${lines.join("\n")}\n`;
}
