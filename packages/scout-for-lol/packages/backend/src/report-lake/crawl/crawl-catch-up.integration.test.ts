import { cp, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  GetObjectCommand,
  ListObjectsV2Command,
  S3Client,
} from "@aws-sdk/client-s3";
import { mockClient } from "aws-sdk-client-mock";
import { afterAll, beforeEach, describe, expect, test } from "vitest";
import type { EncodedSegment } from "#src/league/crawl/crawl-segment.ts";
import { createLakeMetaReader } from "#src/meta/meta-reader.ts";
import { reportLakeCrawlDays } from "#src/metrics/reports/report-lake.ts";
import type { CrawlCatchUpLimits } from "#src/report-lake/compaction-types.ts";
import {
  runReportLakeFold,
  runReportLakeJob,
} from "#src/report-lake/compactor.ts";
import { writeCrawlInboxSegment } from "#src/report-lake/crawl/crawl-inbox.ts";
import {
  readCrawlManifest,
  writeCrawlManifest,
} from "#src/report-lake/crawl/crawl-manifest.ts";
import {
  ensureLakeScaffold,
  publishBuild,
  readCurrentBuildDir,
} from "#src/report-lake/paths.ts";
import { resolveCrawlLakeFiles } from "#src/reports/duckdb/lake/crawl-files.ts";
import { crawlSegment } from "#src/testing/report-lake/crawl-segments.ts";
import { createTestDatabase } from "#src/testing/test-database.ts";

/**
 * Full rebuilds that cannot read every crawl day at once, end to end against
 * PostgreSQL's segment list and a mocked object store.
 *
 * `ONE_DAY` gives every build a crawl budget that is already spent, so each
 * one adds exactly one day: the base rebuild first, then one per pass.
 */

const { prisma } = createTestDatabase("crawl-catch-up-test");
const s3 = mockClient(S3Client);
const MINUTE_MS = 60_000;
const ONE_DAY: CrawlCatchUpLimits = {
  passMs: 0,
  stopMs: 105 * MINUTE_MS,
  hardStopMs: 115 * MINUTE_MS,
};
/** As `ONE_DAY`, but the job's time is up once the base rebuild is done. */
const BASE_ONLY: CrawlCatchUpLimits = { ...ONE_DAY, stopMs: 0 };
const PLENTY: CrawlCatchUpLimits = { ...ONE_DAY, passMs: 15 * MINUTE_MS };

/** Completed ingest days, newest first. */
const DAYS = [1, 2, 3, 4].map((ago) =>
  new Date(Date.now() - ago * 86_400_000).toISOString().slice(0, 10),
);

let lakeDir: string;
let segments: EncodedSegment[];
const lakeDirs: string[] = [];

async function commit(segment: EncodedSegment): Promise<void> {
  await prisma.crawlSegment.create({
    data: {
      sha256: segment.sha256,
      objectKey: segment.objectKey,
      route: "na1",
      dt: segment.dt,
      matchCount: 1,
      bytes: segment.bytes.length,
    },
  });
  s3.on(GetObjectCommand, { Key: segment.objectKey }).callsFake(() => ({
    Body: { transformToByteArray: () => Promise.resolve(segment.bytes) },
    $metadata: {},
  }));
}

beforeEach(async () => {
  lakeDir = await mkdtemp(path.join(tmpdir(), "crawl-catch-up-"));
  lakeDirs.push(lakeDir);
  await prisma.crawlSegment.deleteMany();
  await prisma.erasedPuuid.deleteMany();
  s3.reset();
  s3.on(ListObjectsV2Command).resolves({ Contents: [] });
  segments = await Promise.all(
    DAYS.map(
      async (day, index) =>
        await crawlSegment(day, [`NA1_940000000${index.toString()}`]),
    ),
  );
  for (const segment of segments) await commit(segment);
});

afterAll(async () => {
  for (const dir of lakeDirs) await rm(dir, { recursive: true, force: true });
  await prisma.$disconnect();
});

async function current(): Promise<string> {
  const buildDir = await readCurrentBuildDir(lakeDir);
  if (buildDir === undefined) throw new Error("no published build");
  return buildDir;
}

async function publishedDays(): Promise<string[]> {
  const manifest = await readCrawlManifest(await current());
  return Object.keys(manifest?.days ?? {})
    .toSorted()
    .toReversed();
}

async function queryableDays(): Promise<string[]> {
  const files = await resolveCrawlLakeFiles(await current());
  return [...new Set(files.matches.map((file) => file.ingestDay))]
    .toSorted()
    .toReversed();
}

async function championPageDays(): Promise<number | undefined> {
  const manifest = await createLakeMetaReader(current).manifest();
  return manifest?.source.days;
}

/** Ingest days read from the object store since the last reset, in order. */
function daysRead(): string[] {
  const byKey = new Map(segments.map((entry) => [entry.objectKey, entry.dt]));
  return s3
    .commandCalls(GetObjectCommand)
    .map((call) => byKey.get(call.args[0].input.Key ?? "") ?? "unknown");
}

/** How many full rebuilds ran: each lists the prematch corpus once. */
function corpusReads(): number {
  return s3
    .commandCalls(ListObjectsV2Command)
    .filter((call) => call.args[0].input.Prefix === "prematch/").length;
}

async function missingDaysMetric(): Promise<number | undefined> {
  const metric = await reportLakeCrawlDays.get();
  return metric.values.find((value) => value.labels.status === "missing")
    ?.value;
}

async function builds(): Promise<string[]> {
  return await readdir(path.join(lakeDir, "builds"));
}

/** Runs a job and records what was live each time a catch-up pass began. */
async function runJob(
  kind: "fold" | "rebuild",
  crawlLimits: CrawlCatchUpLimits,
  onPass?: (pass: number) => void | Promise<void>,
  abortSignal?: AbortSignal,
) {
  let passes = 0;
  const observed: Promise<void>[] = [];
  const summary = await runReportLakeJob(kind, {
    prisma,
    lakeDir,
    crawlLimits,
    ...(abortSignal === undefined ? {} : { abortSignal }),
    onProgress: ({ phase }) => {
      if (phase !== "catching-up-crawl") return;
      passes += 1;
      observed.push(Promise.resolve(onPass?.(passes)));
    },
  });
  await Promise.all(observed);
  return { summary, passes };
}

describe("an empty volume", () => {
  test.each(["fold", "rebuild"] as const)(
    "a %s publishes the newest day first, then one more per pass, reading the corpus once",
    async (kind) => {
      const { summary, passes } = await runJob(kind, ONE_DAY);
      expect(passes).toBe(3);
      expect(summary.pendingCrawlDays).toEqual([]);
      expect(daysRead()).toEqual(DAYS);
      expect(corpusReads()).toBe(1);
      expect(await publishedDays()).toEqual(DAYS);
      expect(await queryableDays()).toEqual(DAYS);
      expect(await championPageDays()).toBe(4);
      expect(await missingDaysMetric()).toBe(0);
      const kept = await builds();
      expect(kept.length).toBeLessThanOrEqual(2);
    },
  );

  test("a boot fold returns after the first publish and leaves the rest to a later rebuild", async () => {
    const summary = await runReportLakeFold({
      prisma,
      lakeDir,
      crawlLimits: ONE_DAY,
    });
    expect(summary.pendingCrawlDays).toEqual(DAYS.slice(1));
    expect(await publishedDays()).toEqual([DAYS[0]]);
    // Nothing older is live, so the partial champion pages are served.
    expect(await championPageDays()).toBe(1);
    expect(await missingDaysMetric()).toBe(3);
  });

  test("a job out of time succeeds with days missing, and the next rebuild reads only those", async () => {
    const first = await runJob("rebuild", BASE_ONLY);
    expect(first.passes).toBe(0);
    expect(first.summary.pendingCrawlDays).toEqual(DAYS.slice(1));
    expect(await missingDaysMetric()).toBe(3);

    s3.resetHistory();
    const second = await runJob("rebuild", PLENTY);
    expect(second.passes).toBe(0);
    expect(daysRead()).toEqual(DAYS.slice(1));
    expect(await publishedDays()).toEqual(DAYS);
    expect(await missingDaysMetric()).toBe(0);
  });
});

describe("a restart", () => {
  test("in a pass keeps every published day, and the retry reads only the missing ones", async () => {
    const worker = new AbortController();
    await expect(
      runJob(
        "rebuild",
        ONE_DAY,
        (pass) => {
          if (pass === 2) worker.abort(new Error("worker shut down"));
        },
        worker.signal,
      ),
    ).rejects.toThrow("worker shut down");
    expect(await publishedDays()).toEqual(DAYS.slice(0, 2));
    expect(await builds()).toHaveLength(2);

    s3.resetHistory();
    await runJob("rebuild", ONE_DAY);
    expect(daysRead()).toEqual(DAYS.slice(2));
    expect(await publishedDays()).toEqual(DAYS);
  });

  test("a pass doesn't replace a build another process published meanwhile", async () => {
    let other: string | undefined;
    await expect(
      runJob("rebuild", ONE_DAY, async () => {
        // Copying the live build stands in for a fold run by hand.
        const live = await current();
        other = path.join(path.dirname(live), `${path.basename(live)}9`);
        await cp(live, other, { recursive: true });
        await publishBuild(lakeDir, path.basename(other));
      }),
    ).rejects.toThrow("Another process published");
    expect(await current()).toBe(other);
  });

  test("the hard stop fails the job but keeps what was published", async () => {
    await expect(
      runJob("rebuild", { ...ONE_DAY, hardStopMs: 0 }, async () => {
        await Bun.sleep(1);
      }),
    ).rejects.toThrow(/Crawl catch-up was still running/u);
    const days = await publishedDays();
    expect(days.at(0)).toBe(DAYS[0]);
  });
});

/** Stands in for a deployment whose crawl columns moved. */
async function changeCrawlSchema(): Promise<void> {
  const buildDir = await current();
  const manifest = await readCrawlManifest(buildDir);
  if (manifest === undefined) throw new Error("no crawl ledger");
  await writeCrawlManifest(buildDir, {
    ...manifest,
    crawlSchemaFingerprint: "0000000000000000",
  });
}

describe("a complete live lake", () => {
  test("a crawl schema change keeps the full champion pages live until every day is back", async () => {
    await runJob("rebuild", PLENTY);
    await changeCrawlSchema();
    // What this checkout can query is already empty before the rebuild.
    expect(await queryableDays()).toEqual([]);

    const pages: (number | undefined)[] = [];
    await runJob("rebuild", BASE_ONLY);
    pages.push(await championPageDays());
    expect(await queryableDays()).toEqual([DAYS[0]]);
    await runJob("rebuild", ONE_DAY);
    pages.push(await championPageDays());
    expect(pages).toEqual([4, 4]);
    expect(await queryableDays()).toEqual(DAYS);
    const manifest = await createLakeMetaReader(current).manifest();
    expect(manifest?.buildId).toBe(path.basename(await current()));
  });

  test("an erasure since the pages were made replaces them at once", async () => {
    await runJob("rebuild", PLENTY);
    await changeCrawlSchema();
    await prisma.erasedPuuid.create({
      data: { puuidHash: "e".repeat(64), rawSweptAt: new Date() },
    });
    await runJob("rebuild", BASE_ONLY);
    expect(await championPageDays()).toBe(1);
  });

  test("a fold that finishes an erasure replaces pages kept from missing days", async () => {
    await runJob("rebuild", PLENTY);
    await changeCrawlSchema();
    await runJob("rebuild", BASE_ONLY);
    expect(await championPageDays()).toBe(4);

    // The player's matches are only in days this build doesn't hold.
    const puuidHash = "e".repeat(64);
    await prisma.erasedPuuid.create({
      data: { puuidHash, rawSweptAt: new Date() },
    });
    await runReportLakeFold({ prisma, lakeDir });
    expect(await championPageDays()).toBe(1);
    const erasure = await prisma.erasedPuuid.findUnique({
      where: { puuidHash },
    });
    expect(erasure?.lakeErasedAt).not.toBeNull();
  });

  test("a rebuild with nothing missing reads no segment and runs no pass", async () => {
    await runJob("rebuild", PLENTY);
    s3.resetHistory();
    const { summary, passes } = await runJob("rebuild", PLENTY);
    expect(passes).toBe(0);
    expect(summary.pendingCrawlDays).toEqual([]);
    expect(daysRead()).toEqual([]);
    expect(await publishedDays()).toEqual(DAYS);
  });

  test("a normal night re-reads only today and runs no pass", async () => {
    await runJob("rebuild", PLENTY);
    const today = new Date().toISOString().slice(0, 10);
    const fresh = await crawlSegment(today, ["NA1_9400000010"]);
    segments.push(fresh);
    await commit(fresh);
    await ensureLakeScaffold(lakeDir);
    await writeCrawlInboxSegment(lakeDir, fresh);

    s3.resetHistory();
    const { passes } = await runJob("rebuild", PLENTY);
    expect(passes).toBe(0);
    expect(daysRead()).toEqual([today]);
    expect(corpusReads()).toBe(1);
    expect(await publishedDays()).toEqual([today, ...DAYS]);
  });
});
