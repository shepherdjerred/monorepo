import { expect, test } from "vitest";
import {
  compareProviderCandidates,
  evaluateProviderSelection,
} from "./provider-selection.ts";

const base = {
  policy: {
    priority: 1,
    minimumSeeders: 1,
    delaySeconds: 900,
    bypassAtHighestQuality: true,
  },
  seeders: 1,
  firstSeenAt: 0,
  now: 1000,
  qualityRank: 1,
  highestQualityRank: 2,
  rejected: false,
};
test("release delay waits 15 minutes with a highest allowed quality bypass", () => {
  expect(evaluateProviderSelection(base)).toEqual({
    accepted: false,
    reason: "release_delay_pending",
    eligibleAt: 900_000,
  });
  expect(evaluateProviderSelection({ ...base, now: 900_000 }).accepted).toBe(
    true,
  );
  expect(evaluateProviderSelection({ ...base, qualityRank: 2 }).accepted).toBe(
    true,
  );
});
test("unknown/zero seeders and a previously rejected source cannot use the quality bypass", () => {
  for (const seeders of [null, 0])
    expect(
      evaluateProviderSelection({ ...base, qualityRank: 2, seeders }).reason,
    ).toBe("minimum_seeders_not_met");
  expect(
    evaluateProviderSelection({ ...base, qualityRank: 2, rejected: true })
      .reason,
  ).toBe("release_previously_rejected");
});
test("private priority breaks equal quality and score ties without overriding quality", () => {
  const candidates = [
    { id: "public", rank: 2, score: 30, priority: 25, seeders: 100 },
    { id: "private", rank: 2, score: 30, priority: 1, seeders: 1 },
    { id: "lower", rank: 1, score: 300, priority: 1, seeders: 300 },
  ];
  expect(
    candidates.sort(compareProviderCandidates).map((item) => item.id),
  ).toEqual(["private", "public", "lower"]);
});

const candidate = (
  id: string,
  pictureRank: number,
  seeders: number | null,
  audioRank = 2,
) => ({
  id,
  rank: pictureRank,
  score: 0,
  seeders,
  priority: 1,
  progressive: { pictureRank, audioRank },
});

test("managed sources consider healthy availability before quality and deterministic guide ties", () => {
  const ordered = [
    candidate("cam", 0, 1000),
    candidate("unknown", 2160, null),
    candidate("healthy 1080p", 1080, 500),
    candidate("healthy 2160p dub", 2160, 350, 1),
    candidate("marginal UHD", 2160, 1),
    candidate("healthy 2160p", 2160, 3),
    candidate("healthy 720p", 720, 900),
  ];
  expect(ordered.sort(compareProviderCandidates).map(({ id }) => id)).toEqual([
    "healthy 2160p",
    "healthy 2160p dub",
    "healthy 1080p",
    "healthy 720p",
    "marginal UHD",
    "unknown",
    "cam",
  ]);
});
