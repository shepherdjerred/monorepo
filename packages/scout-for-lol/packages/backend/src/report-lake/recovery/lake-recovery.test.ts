import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { reportLakePublished } from "#src/metrics/reports/report-lake.ts";
import {
  assertReportLakeNotRebuilding,
  collectReportLakePublished,
  findReportLakeRebuildingError,
  markReportLakeRebuilding,
  reportLakeIsEmpty,
  ReportLakeRebuildingError,
  resetReportLakeRebuildingForTests,
} from "#src/report-lake/recovery/lake-recovery.ts";
import {
  buildDirPath,
  ensureLakeScaffold,
  matchesStagingDir,
  publishBuild,
  readCurrentBuildDir,
} from "#src/report-lake/paths.ts";

let lakeDir: string;

beforeEach(async () => {
  lakeDir = await mkdtemp(path.join(tmpdir(), "lake-recovery-"));
});

afterEach(async () => {
  resetReportLakeRebuildingForTests();
  await rm(lakeDir, { recursive: true, force: true });
});

async function build(id: string, file: string): Promise<void> {
  await mkdir(buildDirPath(lakeDir, id), { recursive: true });
  await Bun.write(path.join(buildDirPath(lakeDir, id), file), "{}");
}

async function publishedMetric(): Promise<number | undefined> {
  const metric = await reportLakePublished.get();
  return metric.values[0]?.value;
}

describe("reportLakeIsEmpty", () => {
  test("a missing or new directory is empty", async () => {
    expect(await reportLakeIsEmpty(path.join(lakeDir, "missing"))).toBe(true);
    expect(await reportLakeIsEmpty(lakeDir)).toBe(true);
  });

  test("staged rows and an interrupted first rebuild are still empty", async () => {
    await ensureLakeScaffold(lakeDir);
    await Bun.write(path.join(matchesStagingDir(lakeDir), "a.ndjson"), "{}\n");
    await build("1-0001", "accounts.parquet");
    expect(await reportLakeIsEmpty(lakeDir)).toBe(true);
  });

  test("a finished build without CURRENT fails, naming the newest", async () => {
    await build("1-0001", "manifest.json");
    await build("2-0001", "manifest.json");
    await build("3-0001", "accounts.parquet");
    await expect(reportLakeIsEmpty(lakeDir)).rejects.toThrow(
      /build 2-0001 is finished.*without a CURRENT file/u,
    );
    // The documented fix: write the named id into CURRENT.
    await Bun.write(path.join(lakeDir, "CURRENT"), "2-0001\n");
    expect(await reportLakeIsEmpty(lakeDir)).toBe(false);
    expect(await readCurrentBuildDir(lakeDir)).toBe(
      buildDirPath(lakeDir, "2-0001"),
    );
  });

  test("a published or damaged lake is not empty", async () => {
    await build("1-0001", "manifest.json");
    await publishBuild(lakeDir, "1-0001");
    expect(await reportLakeIsEmpty(lakeDir)).toBe(false);
    await rm(path.join(lakeDir, "builds"), { recursive: true });
    expect(await reportLakeIsEmpty(lakeDir)).toBe(false);
    await Bun.write(path.join(lakeDir, "CURRENT"), "");
    expect(await reportLakeIsEmpty(lakeDir)).toBe(false);
  });

  test("a lake that cannot be read throws", async () => {
    const file = path.join(lakeDir, "not-a-directory");
    await Bun.write(file, "");
    await expect(reportLakeIsEmpty(file)).rejects.toThrow();
  });
});

describe("reads while the first build is made", () => {
  test("only the marked lake refuses, and only until it has a build", () => {
    assertReportLakeNotRebuilding(lakeDir, undefined);
    markReportLakeRebuilding(lakeDir);
    expect(() => {
      assertReportLakeNotRebuilding(lakeDir, undefined);
    }).toThrow(ReportLakeRebuildingError);
    assertReportLakeNotRebuilding(lakeDir, "builds/1");
    assertReportLakeNotRebuilding("elsewhere", undefined);
  });

  test("finds the error under a caller's wrapper", () => {
    const cause = new ReportLakeRebuildingError();
    expect(
      findReportLakeRebuildingError(new Error("preview failed", { cause })),
    ).toBe(cause);
    expect(findReportLakeRebuildingError(new Error("other"))).toBeUndefined();
  });
});

test("the gauge is 1 only for a readable build", async () => {
  await collectReportLakePublished(lakeDir);
  expect(await publishedMetric()).toBe(0);
  await build("1-0001", "manifest.json");
  await publishBuild(lakeDir, "1-0001");
  await collectReportLakePublished(lakeDir);
  expect(await publishedMetric()).toBe(1);
  await rm(path.join(lakeDir, "builds"), { recursive: true });
  await collectReportLakePublished(lakeDir);
  expect(await publishedMetric()).toBe(0);
});
