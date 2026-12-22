import { afterAll, beforeAll, expect, test } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { startMediaTestPostgres } from "#testing/postgres.ts";
import { createCapacityFileProducer } from "./files.ts";
import { readCapacityView } from "#infrastructure/capacity/read.ts";
import { renderMediaMetrics } from "#infrastructure/metrics.ts";
import type { CapacityExecution } from "./execution.ts";

let cluster: Awaited<ReturnType<typeof startMediaTestPostgres>>;
let tempDir: string;

beforeAll(async () => {
  cluster = await startMediaTestPostgres();
  tempDir = await mkdtemp(path.join(tmpdir(), "media-capacity-producer-"));
}, 60_000);

afterAll(async () => {
  await cluster?.close();
  if (tempDir !== undefined)
    await rm(tempDir, { recursive: true, force: true });
});

function execution(): CapacityExecution {
  const controller = new AbortController();
  return {
    signal: controller.signal,
    checkpoint: () => Promise.resolve(),
  };
}

test("file producer samples disk capacity directly and exposes metrics without mutating runtime state", async () => {
  const db = cluster.database;
  const producer = createCapacityFileProducer({
    db,
    enabled: () => Promise.resolve(true),
    roots: { movies: tempDir, tv: tempDir },
    io: {
      sample: (role) =>
        Promise.resolve({
          status: "observed",
          observedAt: new Date().toISOString(),
          identity: { device: "1", inode: role === "movies" ? "2" : "3" },
          totalBytes: 1_000_000_000n,
          availableBytes: role === "movies" ? 400_000_000n : 600_000_000n,
        }),
    },
  });
  expect(await producer(execution())).toEqual({
    status: "completed",
    sampled: 2,
    unavailable: 0,
  });
  const view = await readCapacityView(db, { samplingEnabled: true });
  expect(view.roles).toMatchObject([
    {
      role: "movies",
      state: "current",
      totalBytes: "1000000000",
      availableBytes: "400000000",
    },
    {
      role: "tv",
      state: "current",
      totalBytes: "1000000000",
      availableBytes: "600000000",
    },
  ]);
  const metrics = await renderMediaMetrics(db, true);
  expect(metrics).toContain(
    'media_storage_capacity_total_bytes{role="movies"} 1000000000',
  );
  expect(metrics).toContain(
    'media_storage_capacity_available_bytes{role="tv"} 600000000',
  );
  const runtime = await db.mediaRuntimeState.findUniqueOrThrow({
    where: { id: "singleton" },
  });
  expect(runtime).toMatchObject({ mode: "paused", recoveryEpoch: 0 });
});

test("disabled flag skips capacity sampling", async () => {
  const producer = createCapacityFileProducer({
    db: cluster.database,
    enabled: () => Promise.resolve(false),
    roots: { movies: tempDir, tv: tempDir },
  });
  expect(await producer(execution())).toEqual({
    status: "disabled",
    sampled: 0,
    unavailable: 0,
  });
});
