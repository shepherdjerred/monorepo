import { beforeEach, describe, expect, it } from "vitest";
import { useTestDatabase } from "@shepherdjerred/test-engine/postgres-test-database.ts";
import {
  findDifferingDays,
  recountDay,
  summariseMissingRuns,
} from "./backfill.ts";
import { PrismaTestEngineRepository } from "@shepherdjerred/test-engine/store/repository-prisma.ts";
import { createApp } from "@shepherdjerred/test-engine/server.ts";
import type { IngestRunPayload } from "@shepherdjerred/test-engine/shared/ingest-schema.ts";

const NOW = new Date("2026-12-10T12:00:00.000Z");
const DAYS = ["2026-12-08", "2026-12-09", "2026-12-10"];
const STATUSES = ["passed", "failed", "flaky", "skipped"] as const;

const database = useTestDatabase();

function upload(
  pipelineNumber: number,
  startedAt: string,
  seed = 0,
): IngestRunPayload {
  return {
    pipelineNumber,
    workflow: "backfill",
    commitSha: "backfillsha",
    branch: "main",
    event: "push",
    status: "passed",
    durationMs: 1000,
    startedAt,
    testCases: Array.from({ length: 50 }, (_, index) => ({
      workspace: `@shepherdjerred/ws-${String(index % 2)}`,
      suiteName: "backfill.test.ts",
      caseName: `case-${String(index)}`,
      runner: "vitest" as const,
      status: STATUSES[(index + seed) % STATUSES.length] ?? "passed",
      durationMs: ((index + 1) * (seed + 3) * 97) % 5000,
      retries: 0,
    })),
  };
}

const at = (now: Date) => new PrismaTestEngineRepository(database(), () => now);

/** Leaves results without summaries, as releases before them did. */
async function forgetSummaries(): Promise<void> {
  const prisma = database();
  await prisma.testDayStat.deleteMany();
  await prisma.runWorkspaceStat.deleteMany();
  await prisma.testRun.updateMany({
    data: { summarisedIngestAt: null, summarisedDay: null },
  });
}

const summaries = async () => ({
  days: await database().testDayStat.findMany({
    orderBy: [{ testCaseId: "asc" }, { day: "asc" }],
  }),
  runs: await database().runWorkspaceStat.findMany({
    orderBy: [{ runId: "asc" }, { workspace: "asc" }],
  }),
});

beforeEach(async () => {
  const prisma = database();
  await prisma.testRun.deleteMany();
  await prisma.testDayStat.deleteMany();
  for (const [index, startedAt] of [
    "2026-12-08T23:59:59.999Z",
    "2026-12-09T00:00:00.000Z",
    "2026-12-10T08:00:00.000Z",
    "2026-12-10T09:00:00.000Z",
  ].entries()) {
    await at(NOW).ingestRun(upload(index, startedAt, index));
  }
});

describe("summary backfill", () => {
  it("rebuilds what uploads would have written, in small steps", async () => {
    const expected = await summaries();
    await forgetSummaries();
    expect(await findDifferingDays(database(), DAYS)).toEqual(DAYS);

    expect(await summariseMissingRuns(database(), 3)).toEqual({
      counted: 3,
      remaining: 1,
    });
    // Newest first, so only the oldest day is still incomplete.
    expect(await findDifferingDays(database(), DAYS)).toEqual(["2026-12-08"]);
    expect(await summariseMissingRuns(database(), 3)).toEqual({
      counted: 1,
      remaining: 0,
    });
    expect(await summariseMissingRuns(database(), 3)).toEqual({
      counted: 0,
      remaining: 0,
    });

    expect(await summaries()).toEqual(expected);
    expect(await findDifferingDays(database(), DAYS)).toEqual([]);
  });

  it("counts only the runs of one day when asked", async () => {
    await forgetSummaries();
    expect(await summariseMissingRuns(database(), 1, "2026-12-10")).toEqual({
      counted: 1,
      remaining: 1,
    });
    expect(await summariseMissingRuns(database(), 9, "2026-12-10")).toEqual({
      counted: 1,
      remaining: 0,
    });
    expect(await findDifferingDays(database(), DAYS)).toEqual([
      "2026-12-08",
      "2026-12-09",
    ]);
  });

  it("counts each run once while uploads replace the same runs", async () => {
    await forgetSummaries();
    await Promise.all([
      summariseMissingRuns(database(), 10),
      summariseMissingRuns(database(), 10),
      ...[0, 1, 2, 3].map((pipelineNumber) =>
        at(NOW).ingestRun(
          upload(pipelineNumber, "2026-12-10T10:00:00.000Z", 7),
        ),
      ),
      at(NOW).ingestRun(upload(9, "2026-12-09T10:00:00.000Z", 5)),
    ]);
    // A run that an upload held was skipped, and the upload counted it.
    expect(await summariseMissingRuns(database(), 10)).toMatchObject({
      remaining: 0,
    });
    expect(await findDifferingDays(database(), DAYS)).toEqual([]);
  });

  it("finds a day whose counts are wrong or left over", async () => {
    const prisma = database();
    const [first] = await prisma.testDayStat.findMany({ take: 1 });
    await prisma.testDayStat.updateMany({
      where: {
        testCaseId: first?.testCaseId ?? "",
        day: new Date(DAYS[1] ?? ""),
      },
      data: { failed: { increment: 1 } },
    });
    await prisma.testRun.deleteMany({ where: { pipelineNumber: 0 } });
    expect(await findDifferingDays(prisma, DAYS)).toEqual([
      "2026-12-08",
      "2026-12-09",
    ]);
    await recountDay(prisma, "2026-12-08");
    await recountDay(prisma, "2026-12-09");
    expect(await findDifferingDays(prisma, DAYS)).toEqual([]);
  });

  it("repairs a run that a release without summaries replaced", async () => {
    const prisma = database();
    const run = await prisma.testRun.findFirstOrThrow({
      where: { pipelineNumber: 3 },
    });
    await prisma.testExecution.updateMany({
      where: { runId: run.id, status: "passed" },
      data: { status: "failed" },
    });
    await prisma.testRun.update({
      where: { id: run.id },
      data: { ingestedAt: new Date(NOW.getTime() + 1000) },
    });
    expect(await findDifferingDays(prisma, DAYS)).toEqual(["2026-12-10"]);

    // Uploads of the same tests keep arriving while the day is recounted.
    await Promise.all([
      recountDay(prisma, "2026-12-10"),
      ...[20, 21, 22].map((pipelineNumber) =>
        at(NOW).ingestRun(
          upload(pipelineNumber, "2026-12-10T11:00:00.000Z", pipelineNumber),
        ),
      ),
    ]);
    expect(await findDifferingDays(prisma, DAYS)).toEqual([]);
    const stats = await prisma.runWorkspaceStat.findMany({
      where: { runId: run.id },
    });
    expect(stats.reduce((sum, stat) => sum + stat.passed, 0)).toBe(0);
  });

  it("repairs both days when a release without summaries moved a run", async () => {
    const prisma = database();
    const moved = new Date("2026-12-08T10:00:00.000Z");
    const run = await prisma.testRun.findFirstOrThrow({
      where: { pipelineNumber: 3 },
    });
    await prisma.testExecution.updateMany({
      where: { runId: run.id },
      data: { createdAt: moved },
    });
    await prisma.testRun.update({
      where: { id: run.id },
      data: { startedAt: moved, ingestedAt: new Date(NOW.getTime() + 1000) },
    });
    expect(await findDifferingDays(prisma, DAYS)).toEqual([
      "2026-12-08",
      "2026-12-10",
    ]);

    await recountDay(prisma, "2026-12-08");
    expect(await findDifferingDays(prisma, DAYS)).toEqual([]);
    // Counted normally again, so another replacement subtracts the right day.
    await at(new Date(NOW.getTime() + 2000)).ingestRun(
      upload(3, "2026-12-09T10:00:00.000Z", 8),
    );
    expect(await findDifferingDays(prisma, DAYS)).toEqual([]);
  });

  it("runs the same steps over HTTP, only with the upload token", async () => {
    const prisma = database();
    const app = createApp({
      repository: at(NOW),
      ready: () => Promise.resolve(true),
      ingestToken: "token",
      maintenanceDatabase: prisma,
    });
    const call = async (step: string, body: unknown, token = "token") => {
      const response = await app.request(`/api/maintenance/summaries/${step}`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
      });
      return { status: response.status, body: await response.text() };
    };
    await forgetSummaries();
    expect(await call("count-runs", { limit: 10 }, "wrong")).toMatchObject({
      status: 401,
    });
    expect(await call("count-runs", { limit: 0 })).toMatchObject({
      status: 400,
    });
    expect(await call("list-days", {})).toEqual({
      status: 200,
      body: JSON.stringify({ days: DAYS }),
    });
    const day = DAYS[2];
    expect(await call("compare-day", { day })).toMatchObject({
      body: '{"matches":false,"troubled":null}',
    });
    expect(await call("count-runs", { limit: 10 })).toMatchObject({
      body: '{"counted":4,"remaining":0,"troubled":null}',
    });
    expect(await call("recount-day", { day })).toMatchObject({ status: 200 });
    expect(await call("compare-day", { day })).toMatchObject({
      body: '{"matches":true,"troubled":null}',
    });
  });
});
