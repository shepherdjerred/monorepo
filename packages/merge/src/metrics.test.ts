import { describe, expect, test, vi } from "vitest";
import {
  MERGE_BATCH_METRIC_STATES,
  MERGE_TRAIN_ACTIVE_METRIC_STATES,
  readMergeMetricsSnapshot,
  renderMergeMetrics,
  type MergeMetricsQuery,
} from "./infrastructure/metrics.ts";

function fakeSql(responses: readonly (readonly unknown[])[]): {
  sql: MergeMetricsQuery;
  queries: string[];
} {
  const queries: string[] = [];
  let index = 0;
  const sql: MergeMetricsQuery = (strings) => {
    queries.push(strings.join("?"));
    const next = responses[index] ?? [];
    index += 1;
    return Promise.resolve([...next]);
  };
  return { sql, queries };
}

describe("merge Prometheus metrics", () => {
  test("reads queue batch counts, active trains, progress timestamp, and monotonic event counters", async () => {
    const { sql, queries } = fakeSql([
      [
        { kind: "batch", state: "queued", count: 3 },
        { kind: "batch", state: "needs-action", count: 1 },
        { kind: "batch", state: "merged", count: 42 },
        { kind: "train", state: "verifying", count: 1 },
        { kind: "train", state: "assembling", count: 2 },
      ],
      [
        {
          oldest_queued_age_seconds: 485.7,
          last_progress_timestamp_seconds: 1_798_000_123.9,
          config_errors_total: 4,
          flake_retries_total: 2,
          train_holding_red_main: false,
        },
      ],
    ]);

    const snapshot = await readMergeMetricsSnapshot(sql, () =>
      Promise.resolve(false),
    );
    expect(queries).toHaveLength(2);
    // Time blocked on its author before a retry is not queue wait.
    expect(queries[1]).toContain(
      "event.attempt = (batch.snapshot->>'attempt')::int",
    );
    expect(queries[1]).not.toContain("createdAt");
    expect(snapshot.batchesByState.queued).toBe(3);
    expect(snapshot.batchesByState["needs-action"]).toBe(1);
    expect(snapshot.batchesByState.merged).toBe(42);
    expect(snapshot.batchesByState.checking).toBe(0);
    expect(snapshot.batchesByState.unknown).toBe(0);
    expect(snapshot.activeTrainsByState.verifying).toBe(1);
    expect(snapshot.activeTrainsByState.assembling).toBe(2);
    expect(snapshot.activeTrainsByState.ready).toBe(0);
    expect(snapshot.oldestQueuedAgeSeconds).toBe(485);
    expect(snapshot.lastProgressTimestampSeconds).toBe(1_798_000_123);
    expect(snapshot.configErrorsTotal).toBe(4);
    expect(snapshot.flakeRetriesTotal).toBe(2);
    expect(snapshot.mainCiRed).toBe(false);

    const rendered = renderMergeMetrics(snapshot);
    expect(rendered).toContain("# TYPE merge_queue_batches gauge");
    for (const state of MERGE_BATCH_METRIC_STATES) {
      expect(rendered).toContain(`merge_queue_batches{state="${state}"}`);
    }
    expect(rendered).toContain('merge_queue_batches{state="queued"} 3');
    expect(rendered).toContain("merge_queue_oldest_queued_age_seconds 485");
    expect(rendered).toContain("# TYPE merge_train_active_count gauge");
    for (const state of MERGE_TRAIN_ACTIVE_METRIC_STATES) {
      expect(rendered).toContain(`merge_train_active_count{state="${state}"}`);
    }
    expect(rendered).toContain('merge_train_active_count{state="verifying"} 1');
    expect(rendered).toContain(
      "merge_train_last_progress_timestamp_seconds 1798000123",
    );
    expect(rendered).toContain(
      "# TYPE merge_train_config_errors_total counter",
    );
    expect(rendered).toContain("merge_train_config_errors_total 4");
    expect(rendered).toContain(
      "# TYPE merge_train_flake_retries_total counter",
    );
    expect(rendered).toContain("merge_train_flake_retries_total 2");
    expect(rendered).toContain("merge_main_ci_red 0");
  });

  test("zeros gauges cleanly on an empty database and reflects mainCiRed from either callback or train hold", async () => {
    const empty = fakeSql([[], []]);
    const idle = await readMergeMetricsSnapshot(empty.sql, () =>
      Promise.resolve(true),
    );
    expect(idle.oldestQueuedAgeSeconds).toBe(0);
    expect(idle.lastProgressTimestampSeconds).toBe(0);
    expect(idle.configErrorsTotal).toBe(0);
    expect(idle.flakeRetriesTotal).toBe(0);
    expect(idle.mainCiRed).toBe(true);
    expect(renderMergeMetrics(idle)).toContain("merge_main_ci_red 1");

    const failingCallback = vi.fn(() => Promise.reject(new Error("db hiccup")));
    const heldOnMain = fakeSql([
      [],
      [
        {
          oldest_queued_age_seconds: 0,
          last_progress_timestamp_seconds: 0,
          config_errors_total: 0,
          flake_retries_total: 0,
          train_holding_red_main: true,
        },
      ],
    ]);
    const held = await readMergeMetricsSnapshot(
      heldOnMain.sql,
      failingCallback,
    );
    expect(failingCallback).toHaveBeenCalledTimes(1);
    expect(held.mainCiRed).toBe(true);
  });
});
