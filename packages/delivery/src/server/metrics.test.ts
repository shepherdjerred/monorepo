import { describe, expect, test } from "vitest";
import { z } from "zod";
import type { MetricsDatabase } from "./handlers/metrics-queries.ts";
import {
  createDeliveryMetricsScraper,
  createTransientDatabaseFailureCounters,
  deliveryMetrics,
} from "./metrics.ts";

function createInstrumentedMetricsDb(options?: {
  readonly delayMs?: number;
  readonly failNext?: () => boolean;
  readonly desiredLag?: readonly {
    readonly environment: string;
    readonly service: string;
    readonly value: number;
  }[];
}) {
  const delayMs = options?.delayMs ?? 5;
  let inFlight = 0;
  let maxInFlight = 0;
  let queryCount = 0;
  let rawCallIndex = 0;

  async function tracked<T>(value: T): Promise<T> {
    if (options?.failNext?.() === true) {
      throw new Error("timeout exceeded when trying to connect");
    }
    queryCount += 1;
    inFlight += 1;
    if (inFlight > maxInFlight) maxInFlight = inFlight;
    try {
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      return value;
    } finally {
      inFlight -= 1;
    }
  }

  const database = z.custom<MetricsDatabase>().parse({
    deployment: {
      groupBy: () => tracked([]),
    },
    build: {
      groupBy: () => tracked([]),
    },
    workerVersion: {
      groupBy: () => tracked([]),
    },
    environment: {
      findMany: () => tracked([]),
    },
    $queryRaw: () => {
      const idx = rawCallIndex % 8;
      rawCallIndex += 1;
      if (idx === 0) {
        return tracked([
          {
            outboxPending: 0,
            outboxAge: 0,
            locks: 0,
            lockAge: 0,
            recoveryRequired: 0,
            recoveriesPending: 0,
          },
        ]);
      }
      if (idx === 7 && options?.desiredLag !== undefined) {
        return tracked(options.desiredLag);
      }
      return tracked([]);
    },
  });

  return {
    database,
    stats: () => ({ maxInFlight, queryCount }),
  };
}

describe("deliveryMetrics concurrency and scrape caching", () => {
  test("bounds a single scrape to at most 3 concurrent DB queries", async () => {
    const instrumented = createInstrumentedMetricsDb({ delayMs: 8 });
    const output = await deliveryMetrics(instrumented.database);
    expect(output).toContain("# TYPE delivery_outbox_pending gauge");
    expect(output).toContain(
      "# TYPE delivery_transient_database_failures_total counter",
    );
    expect(instrumented.stats().queryCount).toBe(12);
    expect(instrumented.stats().maxInFlight).toBeLessThanOrEqual(3);
  });

  test("emits delivery_desired_version_lag_seconds labeled by environment and service_id", async () => {
    const instrumented = createInstrumentedMetricsDb({
      delayMs: 2,
      desiredLag: [
        { environment: "arcade/prod", service: "arcade", value: 7500 },
      ],
    });
    const output = await deliveryMetrics(instrumented.database);
    expect(output).toContain(
      "# TYPE delivery_desired_version_lag_seconds gauge",
    );
    expect(output).toContain(
      'delivery_desired_version_lag_seconds{environment="arcade/prod",service_id="arcade"} 7500\n',
    );
  });

  test("caches DB snapshot for TTL, coalesces concurrent scrapes, and keeps runtime counters fresh", async () => {
    let now = 1000;
    const instrumented = createInstrumentedMetricsDb({ delayMs: 10 });
    const scrape = createDeliveryMetricsScraper(instrumented.database, {
      cacheTtlMs: 5000,
      now: () => now,
    });
    const transient = createTransientDatabaseFailureCounters();

    // Concurrent scrapes coalesce onto one DB read batch.
    const [first, second] = await Promise.all([
      scrape({ transientDatabaseFailures: transient.snapshot() }),
      scrape({ transientDatabaseFailures: transient.snapshot() }),
    ]);
    expect(first).toContain(
      'delivery_transient_database_failures_total{reason="pool_timeout"} 0',
    );
    expect(second).toContain(
      'delivery_transient_database_failures_total{reason="pool_timeout"} 0',
    );
    expect(instrumented.stats().queryCount).toBe(12);
    expect(instrumented.stats().maxInFlight).toBeLessThanOrEqual(3);

    // Within TTL, runtime counters still update without hitting DB again.
    now = 3500;
    transient.record("pool_timeout");
    const cached = await scrape({
      transientDatabaseFailures: transient.snapshot(),
    });
    expect(cached).toContain(
      'delivery_transient_database_failures_total{reason="pool_timeout"} 1',
    );
    expect(instrumented.stats().queryCount).toBe(12);

    // After TTL expires, DB snapshot refreshes.
    now = 6500;
    await scrape({ transientDatabaseFailures: transient.snapshot() });
    expect(instrumented.stats().queryCount).toBe(24);
  });

  test("does not cache failed DB scrapes", async () => {
    let shouldFail = true;
    const instrumented = createInstrumentedMetricsDb({
      delayMs: 2,
      failNext: () => shouldFail,
    });
    const scrape = createDeliveryMetricsScraper(instrumented.database, {
      cacheTtlMs: 5000,
    });

    await expect(scrape()).rejects.toThrow(
      "timeout exceeded when trying to connect",
    );
    shouldFail = false;
    const recovered = await scrape();
    expect(recovered).toContain("delivery_outbox_pending 0");
  });
});
