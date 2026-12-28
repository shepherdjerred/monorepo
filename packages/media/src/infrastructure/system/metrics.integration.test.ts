import { expect, test } from "vitest";
import { automationTestHarness } from "#testing/automation.ts";
import { renderMediaMetrics } from "#infrastructure/metrics.ts";
import { PrismaPlaybackCollector } from "#infrastructure/playback/collector.ts";
import { activatePlaybackCollector } from "#infrastructure/watch-history/live-sync.ts";

const h = automationTestHarness();
const HOUR = 3_600_000;
const DAY = 86_400_000;

async function metric(name: string, now?: Date): Promise<number> {
  const text = await renderMediaMetrics(h.database(), false, now);
  const line = text.split("\n").find((row) => row.startsWith(`${name} `));
  return Number(line?.slice(name.length + 1));
}

async function command(written: number, due: number): Promise<void> {
  await h.database().operation.create({
    data: {
      kind: "cleanup_upgrade",
      payload: {},
      outbox: {
        create: {
          kind: "cleanup_upgrade",
          payload: {},
          createdAt: new Date(Date.now() + written),
          availableAt: new Date(Date.now() + due),
        },
      },
    },
  });
}

const count = () => metric("media_operations_reconciling");

test("a command written now for next week is not a stalled command", async () => {
  await command(-24 * HOUR, 24 * HOUR);
  expect(await metric("media_outbox_oldest_age_seconds")).toBe(0);
  expect(await metric("media_outbox_pending")).toBe(1);

  await command(-3 * HOUR, -HOUR);
  const age = await metric("media_outbox_oldest_age_seconds");
  expect(age).toBeGreaterThanOrEqual(3600);
  expect(age).toBeLessThan(3700);
});

test("only the newest job that a person must settle is counted", async () => {
  const db = h.database();
  const media = await db.mediaItem.create({
    data: {
      kind: "movie",
      tmdbId: Math.floor(Math.random() * 1_000_000) + 10_000,
      title: "Review Target",
      year: 2026,
      intents: { create: { edition: "default" } },
    },
  });
  const publishedAsset = await db.libraryAsset.create({
    data: {
      path: `/library/review-${crypto.randomUUID()}.mkv`,
      sizeBytes: 100n,
      checksum: "a".repeat(64),
      properties: {},
      owned: true,
      state: "published",
      coverage: { create: { mediaId: media.id, current: true } },
    },
  });
  const supersededAsset = await db.libraryAsset.create({
    data: {
      path: `/library/superseded-${crypto.randomUUID()}.mkv`,
      sizeBytes: 100n,
      checksum: "b".repeat(64),
      properties: {},
      owned: true,
      state: "superseded",
      coverage: { create: { mediaId: media.id, current: false } },
    },
  });
  let written = 0;
  const job = async (
    kind: string,
    targetId: string,
    status: "reconciling" | "completed" | "failed",
    reason: string,
  ) => {
    written += 1000;
    await db.operation.create({
      data: {
        kind,
        targetId,
        status,
        payload: {},
        result: { reason },
        createdAt: new Date(Date.now() - HOUR + written),
      },
    });
  };
  await job("reconcile_media", "a", "reconciling", "acquisition_failed");
  await job("reconcile_movie_edition_v4", "b", "failed", "torrent_missing");
  await job(
    "acquire_movie_subtitles_v4",
    publishedAsset.id,
    "failed",
    "provider_error",
  );
  await job("retain_movie_edition_v4", "c", "failed", "torrent_missing");
  await job("restore_movie_edition_v4", "d", "failed", "torrent_missing");
  await job("observe_movie_plex_hint_v4", "e", "failed", "torrent_missing");
  await job(
    "acquire_subtitles",
    supersededAsset.id,
    "failed",
    "provider_error",
  );
  await job(
    "install_subtitle",
    supersededAsset.id,
    "reconciling",
    "subtitle_path_requires_owner_review",
  );
  // Waiting on its own, retired v4 kinds, and subtitle ops for non-current assets.
  expect(await count()).toBe(0);

  await job("reconcile_media", "a", "reconciling", "torrent_missing");
  await job("reconcile_media", "a", "reconciling", "torrent_missing");
  await job("acquire_subtitles", publishedAsset.id, "failed", "provider_error");
  // Two attempts at one job are one job; another kind on a current published asset is its own.
  expect(await count()).toBe(2);

  await job("reconcile_media", "a", "completed", "available");
  expect(await count()).toBe(1);

  await db.libraryAsset.update({
    where: { id: publishedAsset.id },
    data: { state: "removed" },
  });
  expect(await count()).toBe(0);
});

test("playback lost-interest hold metrics track continuous hold duration past 14 days and reset counters by reason", async () => {
  const db = h.database();
  const base = new Date("2026-12-01T00:00:00Z");
  expect(await metric("media_playback_lost_interest_hold_seconds", base)).toBe(
    0,
  );
  expect(
    await metric('media_playback_hold_resets_total{reason="outage"}', base),
  ).toBe(0);
  expect(
    await metric(
      'media_playback_hold_resets_total{reason="unparseable"}',
      base,
    ),
  ).toBe(0);

  const server = crypto.randomUUID();
  await activatePlaybackCollector(db, server, new Date(base.getTime() - DAY));
  let clock = new Date(base.getTime() - HOUR);
  let rejectedSessions = 0;
  const collector = new PrismaPlaybackCollector(
    db,
    {
      sessions: () => Promise.resolve({ sessions: [], rejectedSessions }),
    },
    server,
    () => clock,
  );

  // Day 0: collector resumes after a 23h gap since activation -> first outage hold.
  clock = base;
  await collector.reconcile();
  expect(
    await metric('media_playback_hold_resets_total{reason="outage"}', base),
  ).toBe(1);

  // Day 5: another outage extends resumedAt while keeping holdStartedAt at Day -1.
  clock = new Date(base.getTime() + 5 * DAY);
  await collector.reconcile();
  expect(
    await metric('media_playback_hold_resets_total{reason="outage"}', clock),
  ).toBe(2);

  // Day 10: healthy runs, then two consecutive unparseable polls trigger an unparseable hold reset.
  clock = new Date(base.getTime() + 10 * DAY);
  await db.playbackCollector.update({
    where: { serverMachineId: server },
    data: { observedAt: new Date(clock.getTime() - 60_000) },
  });
  rejectedSessions = 1;
  await collector.reconcile();
  clock = new Date(clock.getTime() + 60_000);
  await collector.reconcile();
  expect(
    await metric(
      'media_playback_hold_resets_total{reason="unparseable"}',
      clock,
    ),
  ).toBe(1);

  // Day 15: collector is fresh, hold is still active (5 days past Day 10 reset),
  // and total continuous hold duration exceeds 14 days.
  rejectedSessions = 0;
  clock = new Date(base.getTime() + 15 * DAY);
  await db.playbackCollector.update({
    where: { serverMachineId: server },
    data: { observedAt: new Date(clock.getTime() - 60_000) },
  });
  await collector.reconcile();
  const stuckSeconds = await metric(
    "media_playback_lost_interest_hold_seconds",
    clock,
  );
  expect(stuckSeconds).toBeGreaterThan(14 * 86_400);

  // Day 18 (8 days past Day 10 reset): hold clears cleanly back to 0 while counters persist.
  clock = new Date(base.getTime() + 18 * DAY);
  await db.playbackCollector.update({
    where: { serverMachineId: server },
    data: { observedAt: new Date(clock.getTime() - 60_000) },
  });
  await collector.reconcile();
  expect(await metric("media_playback_lost_interest_hold_seconds", clock)).toBe(
    0,
  );
  expect(
    await metric('media_playback_hold_resets_total{reason="outage"}', clock),
  ).toBe(2);
  expect(
    await metric(
      'media_playback_hold_resets_total{reason="unparseable"}',
      clock,
    ),
  ).toBe(1);
});
