import { describe, expect, test } from "vitest";
import { compareProviderCandidates } from "./provider-selection.ts";
import {
  defaultProviderPriority,
  providerDisplayName,
  providerTier,
  providerTierBonus,
  sortProvidersByPriority,
} from "./provider-tier.ts";
import { evaluateRelease } from "./quality.ts";
import type { QualityProfile, ReleaseAttributes } from "#shared/contract.ts";

describe("providerTier and defaultProviderPriority", () => {
  test("classifies AvistaZ family trackers as preferred with priority 10", () => {
    for (const provider of [
      "privatehd",
      "avistaz",
      "animez",
      "cinemaz",
      "exoticaz",
      "PrivateHD",
    ]) {
      expect(providerTier(provider)).toBe("preferred");
      expect(defaultProviderPriority(provider)).toBe(10);
    }
    expect(providerTierBonus("preferred")).toBeGreaterThan(
      providerTierBonus("standard"),
    );
  });

  test("classifies other private trackers as standard with priority 20", () => {
    for (const provider of ["hdbits", "ptp", "btn", "beyond-hd"]) {
      expect(providerTier(provider)).toBe("standard");
      expect(defaultProviderPriority(provider)).toBe(20);
    }
  });

  test("classifies public trackers as fallback with priority 30", () => {
    for (const provider of [
      "1337x",
      "nyaa",
      "yts",
      "eztv",
      "torrentgalaxy",
      "knaben",
      "thepiratebay",
      "magnetdownload",
    ]) {
      expect(providerTier(provider)).toBe("fallback");
      expect(defaultProviderPriority(provider)).toBe(30);
    }
    expect(providerTierBonus("fallback")).toBe(0);
  });

  test("orders providers with AvistaZ family first by default and respects explicit selection priority", () => {
    const ordered = sortProvidersByPriority([
      { id: "knaben", configuration: {} },
      { id: "thepiratebay", configuration: {} },
      { id: "privatehd", configuration: {} },
      { id: "avistaz", configuration: {} },
      { id: "animez", configuration: {} },
    ]);
    expect(ordered.map((provider) => provider.id)).toEqual([
      "animez",
      "avistaz",
      "privatehd",
      "knaben",
      "thepiratebay",
    ]);

    const overridden = sortProvidersByPriority([
      { id: "privatehd", configuration: {} },
      { id: "knaben", configuration: { selection: { priority: 5 } } },
    ]);
    expect(overridden.map((provider) => provider.id)).toEqual([
      "knaben",
      "privatehd",
    ]);
    expect(providerDisplayName("privatehd")).toBe("PrivateHD");
  });
});

describe("compareProviderCandidates with AvistaZ tier bonus", () => {
  test("AvistaZ family wins over public fallbacks at equal or close TRaSH score", () => {
    const candidates = [
      {
        id: "public-knaben",
        providerId: "knaben",
        rank: 3,
        score: 1000,
        priority: defaultProviderPriority("knaben"),
        seeders: 200,
      },
      {
        id: "avistaz-privatehd",
        providerId: "privatehd",
        rank: 3,
        score: 1000,
        priority: defaultProviderPriority("privatehd"),
        seeders: 12,
      },
      {
        id: "avistaz-animez",
        providerId: "animez",
        rank: 3,
        score: 1000,
        priority: defaultProviderPriority("animez"),
        seeders: 5,
      },
      {
        id: "public-slightly-higher-noise",
        providerId: "thepiratebay",
        rank: 3,
        score: 1010,
        priority: defaultProviderPriority("thepiratebay"),
        seeders: 400,
      },
    ];
    const sorted = candidates
      .sort(compareProviderCandidates)
      .map((item) => item.id);
    expect(sorted.slice(0, 2)).toEqual(["avistaz-privatehd", "avistaz-animez"]);
    expect(sorted[2]).toBe("public-slightly-higher-noise");
    expect(sorted[3]).toBe("public-knaben");
  });

  test("preserves higher TRaSH Custom Format score and higher quality rank transparently", () => {
    const candidates = [
      {
        id: "avistaz-1080p",
        providerId: "privatehd",
        rank: 2,
        score: 1500,
        priority: 10,
        seeders: 40,
      },
      {
        id: "public-2160p",
        providerId: "knaben",
        rank: 3,
        score: 500,
        priority: 30,
        seeders: 15,
      },
      {
        id: "public-2160p-atmos",
        providerId: "knaben",
        rank: 3,
        score: 1500,
        priority: 30,
        seeders: 15,
      },
      {
        id: "avistaz-2160p-base",
        providerId: "avistaz",
        rank: 3,
        score: 1000,
        priority: 10,
        seeders: 20,
      },
    ];
    expect(
      candidates.sort(compareProviderCandidates).map((item) => item.id),
    ).toEqual([
      "public-2160p-atmos",
      "avistaz-2160p-base",
      "public-2160p",
      "avistaz-1080p",
    ]);
  });
});

describe("TRaSH matchedFormats breakdown in evaluateRelease", () => {
  const profile: QualityProfile = {
    id: "profile-1",
    version: 1,
    qualities: ["WEB-1080p", "Remux-2160p"],
    rejectedCodecs: ["XVID"],
    requiredAudioLanguages: ["en"],
    minimumBytes: 100_000_000,
    maximumBytes: 100_000_000_000,
    minimumScore: 0,
    tagScores: {
      "TrueHD ATMOS": 1500,
      HDR10: 500,
      "BR-DISK": -10_000,
    },
    cutoffQuality: "Remux-2160p",
    cutoffScore: 1500,
  };

  test("exposes positive and negative matchedFormats and rejection reasons", () => {
    const good: ReleaseAttributes = {
      id: "rel-good",
      providerId: "privatehd",
      title: "Dune.2021.2160p.Remux.TrueHD.Atmos.HDR10-FraMeSToR",
      mediaIds: ["m-1"],
      identityConfidence: "exact",
      quality: "Remux-2160p",
      codec: "HEVC",
      audioLanguages: ["en"],
      sizeBytes: 50_000_000_000,
      scoreTags: ["TrueHD ATMOS", "HDR10"],
    };
    const goodEval = evaluateRelease(good, profile, ["m-1"], "listing");
    expect(goodEval.accepted).toBe(true);
    expect(goodEval.score).toBe(2000);
    expect(goodEval.matchedFormats).toEqual([
      { name: "TrueHD ATMOS", score: 1500 },
      { name: "HDR10", score: 500 },
    ]);

    const bad: ReleaseAttributes = {
      ...good,
      id: "rel-bad",
      scoreTags: ["BR-DISK"],
    };
    const badEval = evaluateRelease(bad, profile, ["m-1"], "listing");
    expect(badEval.accepted).toBe(false);
    expect(badEval.score).toBe(-10_000);
    expect(badEval.reasons).toContain("score_below_minimum");
    expect(badEval.matchedFormats).toEqual([
      { name: "BR-DISK", score: -10_000 },
    ]);
  });
});
