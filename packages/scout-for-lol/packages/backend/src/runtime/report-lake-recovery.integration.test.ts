import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { ListObjectsV2Command, S3Client } from "@aws-sdk/client-s3";
import type * as TemporalActivity from "@temporalio/activity";
import { mockClient } from "aws-sdk-client-mock";
import { $ } from "bun";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import { commitCrawlSegment } from "#src/testing/report-lake/committed-crawl-segment.ts";
import { crawlSegment } from "#src/testing/report-lake/crawl-segments.ts";
import {
  createTestDatabase,
  testDatabaseModule,
} from "#src/testing/test-database.ts";

/**
 * Production on an empty lake volume, end to end: the real boot steps for each
 * role, the real HTTP server, and the Activity the report-lake-fold Schedule
 * runs. Only the object store, Temporal itself and unrelated boot steps are
 * stand-ins.
 */

const { prisma } = createTestDatabase("report-lake-recovery-test");
vi.mock("#src/database/index.ts", async () => await testDatabaseModule(prisma));
vi.mock("@temporalio/activity", async (original) => ({
  ...(await original<typeof TemporalActivity>()),
  Context: {
    current: () => ({
      cancellationSignal: new AbortController().signal,
      heartbeat: vi.fn(),
      cancelled: Promise.withResolvers<never>().promise,
      info: {
        startToCloseTimeoutMs: 2 * 60 * 60 * 1000,
        heartbeatTimeoutMs: 30_000,
      },
    }),
  },
}));

const s3 = mockClient(S3Client);
const lakeDir = await mkdtemp(path.join(tmpdir(), "report-lake-recovery-"));

function freePort(): number {
  const probe = Bun.serve({ port: 0, fetch: () => new Response() });
  const { port } = probe;
  void probe.stop(true);
  if (port === undefined) throw new Error("no free port");
  return port;
}
const port = freePort();

Object.assign(Bun.env, {
  ENVIRONMENT: "prod",
  TEMPORAL_NAMESPACE: "prod",
  SCOUT_RUNTIME_ROLE: "application",
  REPORT_LAKE_DIR: lakeDir,
  PORT: port.toString(),
});
const { resetConfigurationForTests } = await import("#src/configuration.ts");
resetConfigurationForTests();
const { startScoutRuntime } = await import("#src/runtime/boot.ts");
const { scoutRuntimeSubsystems } = await import("#src/runtime/subsystems.ts");
const { createScoutTemporalActivityGroups } =
  await import("#src/temporal/activities.ts");
const { readCurrentBuildDir } = await import("#src/report-lake/paths.ts");
const { withLakeQueryRetry } = await import("#src/reports/duckdb/lake.ts");
const { scoutRuntimeCapabilities } =
  await import("#src/configuration/runtime-role.ts");

async function skipped(): Promise<void> {
  await Promise.resolve();
}

async function startApplication() {
  const subsystems = scoutRuntimeSubsystems("application");
  return await startScoutRuntime("application", {
    ...subsystems,
    prepareDiscord: skipped,
    boot: {
      ...subsystems.boot,
      "champion-assets": skipped,
      "temporal-core": skipped,
      "database-seeding": skipped,
    },
    // The database and analytics clients are shared with this test process.
    shutdown: {
      ...subsystems.shutdown,
      "dynamic-config": skipped,
      "product-analytics": skipped,
      database: skipped,
    },
  });
}

/** Only the lake step of this role's startup. */
async function startLake(
  role: "application" | "gateway" | "activity-worker",
): Promise<void> {
  await scoutRuntimeSubsystems(role).boot["report-lake"]();
}

/** What a role other than the application exports for the lake gauge. */
async function gatewayLakeMetric(): Promise<string | undefined> {
  const child = Bun.spawn(
    [
      process.execPath,
      "-e",
      'await import("#src/runtime/subsystems.ts"); const { getMetrics } = await import("#src/metrics/index.ts"); await Bun.write(Bun.stdout, await getMetrics()); process.exit(0);',
    ],
    {
      cwd: path.resolve(import.meta.dirname, "../.."),
      env: { ...Bun.env, SCOUT_RUNTIME_ROLE: "gateway" },
      stdout: "pipe",
      stderr: "inherit",
      windowsHide: true,
    },
  );
  const text = await new Response(child.stdout).text();
  return lakeMetric(text);
}

function lakeMetric(metrics: string): string | undefined {
  return metrics
    .split("\n")
    .find((line) => line.startsWith("report_lake_published"));
}

async function get(route: string): Promise<{ status: number; body: string }> {
  const response = await fetch(`http://127.0.0.1:${port.toString()}${route}`);
  return { status: response.status, body: await response.text() };
}

beforeAll(async () => {
  s3.on(ListObjectsV2Command).resolves({ Contents: [] });
  const day = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  const segment = await crawlSegment(day, ["NA1_9400000000"]);
  await commitCrawlSegment(prisma, s3, segment);
});

afterAll(async () => {
  await rm(lakeDir, { recursive: true, force: true });
  await prisma.$disconnect();
});

describe("production with an empty lake volume", () => {
  test("the application alone builds the lake, then the other roles start", async () => {
    // The fold Activity runs on a queue the application serves by itself.
    expect(scoutRuntimeCapabilities("application", "prod")).toMatchObject({
      temporalWorkers: expect.arrayContaining(["workflow", "lake"]),
    });

    const application = await startApplication();
    try {
      // Healthy without having read the object store: no rebuild ran at boot.
      expect(await get("/ping")).toMatchObject({ status: 200 });
      expect(s3.calls()).toHaveLength(0);
      const before = await get("/metrics");
      expect(lakeMetric(before.body)).toMatch(/role="application".* 0$/u);
      expect(await get("/api/meta/v1/manifest")).toMatchObject({
        status: 503,
        body: expect.stringContaining("report_lake_rebuilding"),
      });
      await expect(
        withLakeQueryRetry(lakeDir, async () => await Promise.resolve([])),
      ).rejects.toThrow("report data is being rebuilt");
      await expect(startLake("gateway")).rejects.toThrow("no published build");
      await expect(startLake("activity-worker")).rejects.toThrow(
        "no published build",
      );

      await createScoutTemporalActivityGroups().lake.runReportLakeJob({
        stage: "prod",
        kind: "fold",
      });

      await startLake("gateway");
      await startLake("activity-worker");
      const files = await withLakeQueryRetry(
        lakeDir,
        async (lake) => await Promise.resolve(lake),
      );
      expect(files.crawl.matches).toHaveLength(1);
      // A healthy gateway never sets the gauge, so the alert must not read it.
      expect(await gatewayLakeMetric()).toMatch(/role="gateway".* 0$/u);
    } finally {
      await application.shutdown();
    }
    // The first import of the whole HTTP server is slow on a busy machine.
  }, 120_000);

  test("both README fixes for a missing CURRENT file work", async () => {
    const published = await readCurrentBuildDir(lakeDir);
    if (published === undefined) throw new Error("no published build");
    const buildId = path.basename(published);
    const missing = `no CURRENT file, but build ${buildId} is finished`;

    await $`rm CURRENT`.cwd(lakeDir);
    await expect(startLake("application")).rejects.toThrow(missing);
    await $`echo ${buildId} > CURRENT`.cwd(lakeDir);
    await startLake("application");
    await startLake("gateway");

    // The start above folded, so the newest build is a new one.
    await $`rm CURRENT`.cwd(lakeDir);
    await expect(startLake("application")).rejects.toThrow("no CURRENT file");
    await $`mv builds builds.old`.cwd(lakeDir);
    await startLake("application");
    await expect(startLake("gateway")).rejects.toThrow("no published build");
    await createScoutTemporalActivityGroups().lake.runReportLakeJob({
      stage: "prod",
      kind: "fold",
    });
    await $`rm -rf builds.old`.cwd(lakeDir);
    await startLake("gateway");
    const files = await withLakeQueryRetry(
      lakeDir,
      async (lake) => await Promise.resolve(lake),
    );
    expect(files.crawl.matches).toHaveLength(1);
  }, 120_000);
});
