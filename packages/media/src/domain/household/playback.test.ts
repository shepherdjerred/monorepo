import { describe, expect, it } from "vitest";
import {
  PLAYBACK_COLLECTION_FRESH_MS,
  PLAYBACK_INTERRUPTION_HOLD_MS,
  parsePlaybackHoldStartedAt,
  playbackAdvance,
  playbackCollectionGap,
  playbackCollectionInterrupted,
  playbackCompleted,
  playbackContinuesViewing,
  playbackHoldDurationSeconds,
  playbackHoldResetReason,
  playbackHoldUntil,
  playbackIdentityUse,
  playbackNextHoldStartedAt,
  playbackPriorCompletedViewing,
} from "./playback.ts";

const previousAt = new Date("2026-11-14T00:00:00Z");
const sample = {
  previousAt,
  observedAt: new Date("2026-11-14T00:01:00Z"),
  previousProgressMs: 100_000,
  progressMs: 160_000,
  previousState: "playing",
  state: "playing",
};
describe("observed playback accounting", () => {
  it("counts elapsed forward playback once", () => {
    expect(playbackAdvance(sample)).toBe(60_000);
  });
  it.each(["paused", "buffering", "stopped"])(
    "does not count a %s sample",
    (state) => {
      expect(playbackAdvance({ ...sample, state })).toBe(0);
      expect(playbackAdvance({ ...sample, previousState: state })).toBe(0);
    },
  );
  it("does not count seeks, stale gaps, reverse progress or repeated observations", () => {
    expect(playbackAdvance({ ...sample, progressMs: 1_000_000 })).toBe(0);
    expect(playbackAdvance({ ...sample, progressMs: 90_000 })).toBe(0);
    expect(playbackAdvance({ ...sample, observedAt: previousAt })).toBe(0);
    expect(
      playbackAdvance({
        ...sample,
        observedAt: new Date("2026-11-14T00:05:00Z"),
      }),
    ).toBe(0);
  });
  it("keeps reporting completion separate from elapsed watching", () => {
    expect(playbackCompleted(850, 1000)).toBe(true);
    expect(playbackCompleted(849, 1000)).toBe(false);
    expect(playbackCompleted(1, 0)).toBe(false);
  });
});

describe("reused playback identities", () => {
  const play = {
    serverAccountId: "a",
    playerId: "p",
    ratingKey: "1",
    state: "playing",
  };
  const ended = { ...play, state: "stopped" };
  it.each([
    [play, play, "same"],
    [play, { ...play, ratingKey: "2" }, "new"],
    [play, { ...play, serverAccountId: "b" }, "changed"],
    [play, { ...play, playerId: "q" }, "changed"],
    [ended, ended, "ended"],
    [ended, play, "new"],
    [ended, { ...play, serverAccountId: "b" }, "new"],
  ])("classifies %o then %o as %s", (previous, session, expected) => {
    expect(playbackIdentityUse(previous, session)).toBe(expected);
  });
});

describe("playback collection evidence", () => {
  const now = new Date("2026-11-14T01:00:00Z");
  const ago = (ms: number) => new Date(now.getTime() - ms);
  const limit = PLAYBACK_COLLECTION_FRESH_MS;
  const hold = PLAYBACK_INTERRUPTION_HOLD_MS;
  const clean = { observedAt: now, rejectedAt: null, resumedAt: null };
  it.each([
    [{ ...clean, observedAt: ago(limit) }, null, null],
    [{ ...clean, observedAt: ago(limit + 1) }, "stale", null],
    [{ ...clean, observedAt: null }, "stale", null],
    [{ ...clean, rejectedAt: ago(limit) }, "rejected", now],
    [{ ...clean, rejectedAt: ago(limit + 1) }, null, null],
    [{ ...clean, resumedAt: ago(hold) }, "resumed", now],
    [{ ...clean, resumedAt: ago(hold + 1) }, null, null],
    [
      { ...clean, rejectedAt: now, resumedAt: now },
      "rejected",
      new Date(now.getTime() + hold),
    ],
  ])("reads the gap in %o as %s until %s", (collector, gap, until) => {
    expect(playbackCollectionGap(collector, now)).toBe(gap);
    expect(playbackHoldUntil(collector, now)).toEqual(until);
  });

  const previous = {
    collectionStartedAt: ago(hold),
    observedAt: ago(limit),
    rejectedAt: null,
  };
  it.each([
    ["a normal run", previous, true, false],
    ["an outage", { ...previous, observedAt: ago(limit + 1) }, false, true],
    [
      "a collector that never ran",
      { ...previous, observedAt: null },
      false,
      true,
    ],
    [
      "a first run on time",
      { ...previous, observedAt: null, collectionStartedAt: ago(limit) },
      false,
      false,
    ],
    [
      "repeated rejections",
      { ...previous, rejectedAt: ago(limit) },
      true,
      true,
    ],
    [
      "a clean run after one",
      { ...previous, rejectedAt: ago(limit) },
      false,
      false,
    ],
    [
      "separate rejections",
      { ...previous, rejectedAt: ago(limit + 1) },
      true,
      false,
    ],
  ])("judges %s", (_name, checkpoint, rejected, interrupted) => {
    expect(playbackCollectionInterrupted(checkpoint, rejected, now)).toBe(
      interrupted,
    );
  });

  it("classifies hold reset reasons and tracks continuous hold duration past 14 days", () => {
    expect(
      playbackHoldResetReason(
        { ...previous, observedAt: ago(limit + 1) },
        ["unparseable"],
        now,
      ),
    ).toBe("outage");
    expect(
      playbackHoldResetReason(
        { ...previous, rejectedAt: ago(limit) },
        ["unparseable"],
        now,
      ),
    ).toBe("unparseable");
    expect(playbackHoldResetReason(previous, ["unparseable"], now)).toBeNull();

    const day = 86_400_000;
    const t0 = new Date("2026-11-01T00:00:00Z");
    const t5 = new Date(t0.getTime() + 5 * day);
    const t10 = new Date(t0.getTime() + 10 * day);
    const t15 = new Date(t0.getTime() + 15 * day);
    const t18 = new Date(t0.getTime() + 18 * day);

    const start0 = playbackNextHoldStartedAt(
      {
        collectionStartedAt: new Date(t0.getTime() - day),
        observedAt: new Date(t0.getTime() - 20 * 60_000),
        rejectedAt: null,
        resumedAt: null,
      },
      null,
      t0,
    );
    expect(start0).toEqual(new Date(t0.getTime() - 20 * 60_000));

    const start5 = playbackNextHoldStartedAt(
      {
        collectionStartedAt: new Date(t0.getTime() - day),
        observedAt: new Date(t5.getTime() - 20 * 60_000),
        rejectedAt: null,
        resumedAt: t0,
      },
      start0,
      t5,
    );
    expect(start5).toEqual(start0);

    const start10 = playbackNextHoldStartedAt(
      {
        collectionStartedAt: new Date(t0.getTime() - day),
        observedAt: new Date(t10.getTime() - 60_000),
        rejectedAt: new Date(t10.getTime() - 60_000),
        resumedAt: t5,
      },
      start5,
      t10,
    );
    expect(start10).toEqual(start0);

    expect(
      parsePlaybackHoldStartedAt(
        {
          resumedAt: t10.toISOString(),
          holdStartedAt: start10.toISOString(),
        },
        t10,
      ),
    ).toEqual(start0);
    expect(
      parsePlaybackHoldStartedAt(
        { resumedAt: t5.toISOString(), holdStartedAt: start0.toISOString() },
        t10,
      ),
    ).toBeNull();

    const activeAt15 = {
      collectionStartedAt: new Date(t0.getTime() - day),
      observedAt: t15,
      rejectedAt: null,
      resumedAt: t10,
    };
    expect(playbackHoldDurationSeconds(activeAt15, start10, t15)).toBe(
      15 * 86_400 + 20 * 60,
    );
    // A fresh rejection during an existing 15-day hold must not reset the gauge.
    expect(
      playbackHoldDurationSeconds(
        { ...activeAt15, rejectedAt: new Date(t15.getTime() - 60_000) },
        start10,
        t15,
      ),
    ).toBe(15 * 86_400 + 20 * 60);
    // Once 7 clean days elapse past t10, the hold clears to 0.
    expect(
      playbackHoldDurationSeconds(
        { ...activeAt15, observedAt: t18 },
        start10,
        t18,
      ),
    ).toBe(0);
    // Inactive collector reports 0.
    expect(
      playbackHoldDurationSeconds(
        { ...activeAt15, collectionStartedAt: null },
        start10,
        t15,
      ),
    ).toBe(0);
  });
});

describe("resumed viewing continuity", () => {
  const stoppedAt = new Date("2026-11-14T01:00:00Z");
  const prior = {
    serverAccountId: "123",
    ratingKey: "42",
    userId: "user-1",
    startedAt: new Date("2026-11-14T00:00:00Z"),
    stoppedAt,
    lastSeenAt: stoppedAt,
    lastProgressMs: 5_160_000,
    maxProgressMs: 5_160_000,
    watchedMs: 3_000_000,
    reportingCompleted: true,
  };
  const next = {
    serverAccountId: "123",
    ratingKey: "42",
    userId: "user-1",
    startedAt: new Date(stoppedAt.getTime() + 2 * 60_000),
    startProgressMs: 5_220_000,
  };

  it("recognizes continuing progress within the resume window and rejects restarts or long gaps", () => {
    expect(playbackContinuesViewing(prior, next)).toBe(true);
    // Slight rewind (<= 2 minutes) still counts as the same viewing.
    expect(
      playbackContinuesViewing(prior, { ...next, startProgressMs: 5_040_000 }),
    ).toBe(true);
    // Genuine rewatch from the beginning does not coalesce.
    expect(
      playbackContinuesViewing(prior, { ...next, startProgressMs: 0 }),
    ).toBe(false);
    // Zero-progress sessions never coalesce.
    expect(
      playbackContinuesViewing(
        { ...prior, lastProgressMs: 0, maxProgressMs: 0 },
        { ...next, startProgressMs: 0 },
      ),
    ).toBe(false);
    // Gap past 15 minutes starts a new viewing.
    expect(
      playbackContinuesViewing(prior, {
        ...next,
        startedAt: new Date(stoppedAt.getTime() + 15 * 60_000 + 1),
      }),
    ).toBe(false);
    // Different resolved user does not coalesce.
    expect(playbackContinuesViewing(prior, { ...next, userId: "user-2" })).toBe(
      false,
    );
  });

  it("chains backwards across multiple player-switched segments to detect prior completion", () => {
    const hop1 = {
      ...prior,
      startedAt: new Date(stoppedAt.getTime() + 60_000),
      stoppedAt: new Date(stoppedAt.getTime() + 120_000),
      lastSeenAt: new Date(stoppedAt.getTime() + 120_000),
      lastProgressMs: 5_280_000,
      maxProgressMs: 5_280_000,
      watchedMs: 60_000,
      reportingCompleted: false,
    };
    expect(
      playbackPriorCompletedViewing([hop1, prior], {
        ...next,
        startedAt: new Date(stoppedAt.getTime() + 180_000),
        startProgressMs: 5_340_000,
      }),
    ).toBe(true);
    // Genuine rewatch from 0% watching 52 minutes does not link back to prior completion.
    expect(
      playbackPriorCompletedViewing([prior], {
        ...next,
        startedAt: new Date(stoppedAt.getTime() + 2 * 60_000),
        startProgressMs: 0,
      }),
    ).toBe(false);
  });
});
