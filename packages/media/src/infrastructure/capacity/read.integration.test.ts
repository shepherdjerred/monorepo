import { afterAll, beforeAll, expect, test } from "vitest";
import { startMediaTestPostgres } from "#testing/postgres.ts";
import { readCapacityView } from "./read.ts";
import { renderCapacityMetrics } from "./metrics.ts";
import { CAPACITY_SAMPLE_MAX_AGE_MS } from "#shared/capacity/contract.ts";

let cluster: Awaited<ReturnType<typeof startMediaTestPostgres>>;
beforeAll(async () => {
  cluster = await startMediaTestPostgres();
}, 60_000);
afterAll(async () => {
  await cluster?.close();
});

test("readCapacityView projects missing, current, stale, future, and unavailable states cleanly", async () => {
  const db = cluster.database;
  const now = new Date("2026-10-17T15:00:00.000Z");

  const initial = await readCapacityView(db, { samplingEnabled: false, now });
  expect(initial.roles).toMatchObject([
    { role: "movies", state: "missing", reason: "sample_missing" },
    { role: "tv", state: "missing", reason: "sample_missing" },
    { role: "downloads", state: "missing", reason: "sample_missing" },
  ]);

  await db.mediaCapacityObservation.upsert({
    where: { role: "movies" },
    create: {
      role: "movies",
      outcome: "observed",
      reason: null,
      observedAt: new Date(now.getTime() - 10_000),
      completedAt: new Date(now.getTime() - 5000),
      totalBytes: 5_000_000n,
      availableBytes: 2_000_000n,
    },
    update: {},
  });
  await db.mediaCapacityObservation.upsert({
    where: { role: "tv" },
    create: {
      role: "tv",
      outcome: "unavailable",
      reason: "statfs_failed",
      observedAt: null,
      completedAt: new Date(now.getTime() - 5000),
      totalBytes: null,
      availableBytes: null,
    },
    update: {},
  });
  await db.mediaCapacityObservation.upsert({
    where: { role: "downloads" },
    create: {
      role: "downloads",
      outcome: "observed",
      reason: null,
      observedAt: new Date(now.getTime() - 10_000),
      completedAt: new Date(now.getTime() - 5000),
      totalBytes: 8_000_000n,
      availableBytes: 3_000_000n,
    },
    update: {},
  });

  const current = await readCapacityView(db, { samplingEnabled: true, now });
  expect(current.roles).toMatchObject([
    {
      role: "movies",
      state: "current",
      totalBytes: "5000000",
      availableBytes: "2000000",
    },
    {
      role: "tv",
      state: "unavailable",
      reason: "statfs_failed",
      totalBytes: null,
      availableBytes: null,
    },
    {
      role: "downloads",
      state: "current",
      totalBytes: "8000000",
      availableBytes: "3000000",
    },
  ]);
  const metrics = renderCapacityMetrics(current);
  expect(metrics).toContain(
    'media_storage_capacity_state{role="movies",state="current"} 1',
  );
  expect(metrics).toContain(
    'media_storage_capacity_state{role="tv",state="unavailable"} 1',
  );
  expect(metrics).toContain(
    'media_storage_capacity_state{role="downloads",state="current"} 1',
  );
  expect(metrics).toContain(
    'media_storage_capacity_available_bytes{role="downloads"} 3000000',
  );

  const stale = await readCapacityView(db, {
    samplingEnabled: true,
    now: new Date(now.getTime() + CAPACITY_SAMPLE_MAX_AGE_MS + 1000),
  });
  expect(stale.roles[0]).toMatchObject({
    role: "movies",
    state: "stale",
    reason: "sample_stale",
    totalBytes: null,
  });
  expect(stale.roles[2]).toMatchObject({
    role: "downloads",
    state: "stale",
    reason: "sample_stale",
    totalBytes: null,
  });
});
