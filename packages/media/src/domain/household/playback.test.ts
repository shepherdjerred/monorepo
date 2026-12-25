import { describe, expect, it } from "vitest";
import {
  PLAYBACK_COLLECTION_FRESH_MS,
  PLAYBACK_INTERRUPTION_HOLD_MS,
  playbackAdvance,
  playbackCollectionGap,
  playbackCollectionInterrupted,
  playbackCompleted,
  playbackHoldUntil,
  playbackIdentityUse,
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
    [play, { ...play, serverAccountId: "b" }, "rejected"],
    [play, { ...play, playerId: "q" }, "rejected"],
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
});
