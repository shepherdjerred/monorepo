import { describe, expect, test } from "vitest";
import type { QualityProfile, ReleaseAttributes } from "#shared/contract.ts";
import { compareProviderCandidates } from "./provider-selection.ts";
import { chooseUpgrade, evaluateRelease } from "./quality.ts";
import { parseResolvedScene } from "./resolved-parser.ts";
import { parseReleaseName } from "./release-parser.ts";
import { compileQualityGuide } from "./quality-guide/compile.ts";
import guideFixture from "./quality-guide/guide-fixture.json";

const bluRay = {
  id: 7,
  name: "Bluray-1080p",
  source: "bluray",
  resolution: 1080,
};
const remux = {
  id: 31,
  name: "Remux-2160p",
  source: "bluray",
  resolution: 2160,
  modifier: "remux",
};
const profile = {
  id: "living-room",
  version: 1,
  qualities: [bluRay.name],
  rejectedCodecs: [],
  requiredAudioLanguages: [],
  minimumBytes: 0,
  maximumBytes: Number.MAX_SAFE_INTEGER,
  minimumScore: 0,
  cutoffQuality: bluRay.name,
  cutoffScore: 10_000,
  tagScores: {},
  managedGuide: {
    schemaVersion: 1,
    preset: "living-room-v1",
    kind: "movie",
    variant: "standard-1080p",
    revision: "a".repeat(40),
    contentHash: "a".repeat(64),
    scoreOverrides: {},
  },
  resolved: {
    schemaVersion: 1,
    source: "radarr",
    sourceVersion: "6.4.4.10685",
    sourceCommit: "a96bf7c3ecb23cb76993770727285dc17a613fbc",
    capturedAt: "2026-11-27T00:00:00Z",
    snapshotHash: "a".repeat(64),
    properPreference: "preferAndUpgrade",
    profile: {
      id: 1,
      name: "Fixture",
      upgradeAllowed: true,
      cutoff: 7,
      minFormatScore: 0,
      cutoffFormatScore: 10_000,
      minUpgradeFormatScore: 1,
      items: [{ quality: bluRay, allowed: true, items: [] }],
      formatItems: [],
    },
    customFormats: [],
    qualityDefinitions: [
      {
        quality: bluRay,
        title: bluRay.name,
        weight: 19,
        minSize: 50.8,
        maxSize: 80,
      },
      {
        quality: remux,
        title: remux.name,
        weight: 24,
        minSize: 187.4,
        maxSize: 1100,
      },
    ],
    householdPolicy: {
      schemaVersion: 1,
      audio: "original",
      englishCaptionsForForeignAudio: true,
      provisionalUnknownListingAudio: true,
      rejectedFormatIds: [],
    },
  },
} satisfies QualityProfile;

function release(
  id: string,
  qualityId: number,
  sizeBytes: number,
  audioLanguages = ["en"],
): ReleaseAttributes {
  return {
    id,
    providerId: "fixture",
    title: "Avengers: Age of Ultron",
    mediaIds: ["ultron"],
    identityConfidence: "exact",
    quality: qualityId === 7 ? bluRay.name : remux.name,
    codec: "HEVC",
    audioLanguages,
    sizeBytes,
    scoreTags: [],
    videoCompatibility: "compatible",
    resolvedEvidence: {
      schemaVersion: 1,
      source: "radarr",
      sourceVersion: "6.4.4.10685",
      parserVersion: "scene-movie-v4",
      protectedReasons: [],
      regex: {
        engine: "dotnet-ignorecase",
        culture: "en-US",
        observations: [],
      },
      release: {
        id,
        qualityId,
        identityConfirmed: true,
        releaseTitle: "Avengers: Age of Ultron",
        filename: null,
        releaseGroup: null,
        sizeBytes,
        runtimeMinutes: 141,
        audioLanguages,
        originalLanguage: "en",
        revision: { version: 1, real: 0 },
        specialEpisode: false,
      },
    },
  };
}

const tvRemux = {
  id: 30,
  name: "Bluray-1080p Remux",
  source: "blurayRaw",
  resolution: 1080,
};
const tvWeb = { id: 3, name: "WEBDL-1080p", source: "web", resolution: 1080 };
const tvWeb720 = { id: 5, name: "WEBDL-720p", source: "web", resolution: 720 };
const tvProfile: QualityProfile = {
  ...profile,
  managedGuide: { ...profile.managedGuide, kind: "series" },
  resolved: {
    ...profile.resolved,
    source: "sonarr",
    sourceVersion: "4.0.20.3014",
    sourceCommit: "cab419ade8ac7fcab5bf80394ee492abd35d5f5a",
    profile: {
      ...profile.resolved.profile,
      cutoff: tvWeb.id,
      items: [{ quality: tvWeb, allowed: true, items: [] }],
    },
    qualityDefinitions: [tvRemux, tvWeb, tvWeb720].map((quality) => ({
      quality,
      title: quality.name,
      weight: 10,
      minSize: 0,
      maxSize: 80,
    })),
  },
};

function tvRelease(
  id: string,
  qualityId: number,
  sizeBytes: number,
  mediaIds: string[],
) {
  const base = release(id, qualityId, sizeBytes);
  const { resolvedEvidence } = base;
  if (resolvedEvidence === undefined)
    throw new Error("Fixture evidence missing");
  return {
    ...base,
    mediaIds,
    resolvedEvidence: {
      ...resolvedEvidence,
      source: "sonarr" as const,
      sourceVersion: "4.0.20.3014",
      parserVersion: "scene-series-pack-v1" as const,
      release: {
        ...resolvedEvidence.release,
        runtimeMinutes: 50 * mediaIds.length,
      },
    },
  };
}

const rankedCandidate = (id: string, qualityId: number, seeders: number) => {
  const attributes = release(id, qualityId, 10_000_000_000);
  const evaluation = evaluateRelease(
    attributes,
    profile,
    ["ultron"],
    "listing",
  );
  expect(evaluation.accepted).toBe(true);
  return {
    id,
    rank: evaluation.qualityRank,
    score: evaluation.score,
    priority: 25,
    seeders,
    progressive: evaluation.progressive,
    fallbackDistanceBytes: evaluation.fallbackDistanceBytes,
  };
};

const foreign = (id: string, audio: string[]) => {
  const copy = release(id, 7, 10_000_000_000, audio);
  if (copy.resolvedEvidence === undefined)
    throw new Error("Missing fixture evidence");
  copy.resolvedEvidence.release.originalLanguage = "ja";
  return copy;
};

describe("progressive quality", () => {
  test("the managed ladder ranks healthy HD ahead of a marginal UHD and keeps camera footage last", () => {
    const options = [
      rankedCandidate("CAM", 25, 1024),
      rankedCandidate("SD", 8, 1),
      rankedCandidate("2160p", 31, 1),
      rankedCandidate("1080p", 7, 6),
    ];
    expect(options.sort(compareProviderCandidates).map((it) => it.id)).toEqual([
      "1080p",
      "2160p",
      "SD",
      "CAM",
    ]);
  });

  test("verified camera footage is provisional, source-bound and upgraded even by SD", () => {
    const camera = {
      ...release("camera", 25, 1_000_000_000),
      quality: "CAM-1080p",
    };
    const input = {
      profile,
      current: null,
      mediaIds: ["ultron"],
      candidate: camera,
    };
    expect(chooseUpgrade(input)).toMatchObject({
      upgrade: true,
      reason: "initial_fallback",
    });
    for (const change of [
      { codec: "unknown" },
      { quality: "WEB-1080p" },
      { videoCompatibility: "unknown" as const },
    ])
      expect(
        chooseUpgrade({ ...input, candidate: { ...camera, ...change } })
          .upgrade,
      ).toBe(false);
    const sd = { ...release("sd", 8, 1_000_000_000), quality: "WEB-480p" };
    expect(
      chooseUpgrade({ ...input, current: camera, candidate: sd }).upgrade,
    ).toBe(true);
    expect(chooseUpgrade({ ...input, current: sd }).upgrade).toBe(false);
  });

  test("camera and SD labels are read, and a camera recording stays one", () => {
    for (const [label, id] of [
      ["1080p.HDCAM", 25],
      ["CAM", 25],
      ["HDTS", 26],
      ["480p.WEB-DL", 8],
    ] as const) {
      const title = `Example.2025.${label}.H264-GROUP`;
      expect(parseResolvedScene(profile.resolved, title)).toMatchObject({
        qualityId: id,
        reasons: [],
      });
      expect(parseReleaseName(title)).toMatchObject({
        title: "example",
        year: 2025,
      });
    }
    expect(
      parseResolvedScene(
        profile.resolved,
        "Example.2025.1080p.CAM.WEB-DL.H264-GROUP",
      ).qualityId,
    ).toBe(25);
    expect(parseReleaseName("Cam.2018.1080p.WEB-DL.H264-GROUP").quality).toBe(
      "WEB-1080p",
    );
  });

  test("foreign originals or a dub qualify with old saved guide settings, preserving preferred tracks", () => {
    const { variant: _old, ...managedGuide } = profile.managedGuide;
    const dub = foreign("dub", ["eng"]);
    const native = foreign("native", ["ja", "eng"]);
    const input = {
      profile: { ...profile, managedGuide },
      candidate: dub,
      current: null,
      mediaIds: ["ultron"],
    };
    expect(chooseUpgrade(input).upgrade).toBe(true);
    expect(chooseUpgrade({ ...input, phase: "listing" }).upgrade).toBe(true);
    expect(chooseUpgrade({ ...input, current: native })).toMatchObject({
      upgrade: false,
      reason: "audio_downgrade",
    });
    expect(
      chooseUpgrade({ ...input, current: dub, candidate: native }).upgrade,
    ).toBe(true);
    expect(
      chooseUpgrade({ ...input, candidate: foreign("wrong", ["rus"]) }).upgrade,
    ).toBe(false);
  });

  test("HD fallbacks reject worse fallback distance while SD fallbacks still upgrade to HD", () => {
    const low = release("low", 7, 3_479_977_980);
    const uhd = release("2160p", 31, 53_160_957_706);
    const sd = { ...release("sd", 8, 1_000_000_000), quality: "WEB-480p" };
    expect(
      chooseUpgrade({
        candidate: uhd,
        current: low,
        profile,
        mediaIds: ["ultron"],
      }),
    ).toMatchObject({ upgrade: false, reason: "no_fallback_improvement" });
    expect(
      chooseUpgrade({
        candidate: low,
        current: sd,
        profile,
        mediaIds: ["ultron"],
      }),
    ).toMatchObject({ upgrade: true, reason: "fallback_upgrade" });
  });
});
describe("progressive upgrade guards", () => {
  test("accepts under-target and off-profile copies as fallbacks, and still rejects hard failures", () => {
    const compact = release("1080p", 7, 3_479_977_980);
    const uhd = release("2160p", 31, 53_160_957_706);
    expect(evaluateRelease(compact, profile, ["ultron"])).toMatchObject({
      accepted: true,
      fallbackDistanceBytes: 4_030_762_221,
    });
    expect(
      chooseUpgrade({
        candidate: uhd,
        current: null,
        profile,
        mediaIds: ["ultron"],
      }),
    ).toMatchObject({
      upgrade: true,
      reason: "initial_fallback",
    });
    expect(
      evaluateRelease(
        release("wrong-audio", 31, 53_160_957_706, ["fr"]),
        profile,
        ["ultron"],
      ),
    ).toMatchObject({
      accepted: false,
      reasons: expect.arrayContaining(["resolved_original_audio_missing"]),
    });
    expect(
      evaluateRelease(release("oversized", 31, 200_000_000_000), profile, [
        "ultron",
      ]),
    ).toMatchObject({
      accepted: false,
      reasons: expect.arrayContaining(["resolved_size_hard_ceiling_exceeded"]),
    });
    expect(evaluateRelease(uhd, profile, ["wrong-title"])).toMatchObject({
      accepted: false,
    });
  });

  test("keeps a sharper fallback and allows a same-quality copy that fits", () => {
    const fit = release("fit", 7, 10_000_000_000);
    const uhd = release("2160p", 31, 53_160_957_706);
    expect(
      chooseUpgrade({
        candidate: fit,
        current: uhd,
        profile,
        mediaIds: ["ultron"],
      }),
    ).toMatchObject({
      upgrade: false,
      reason: "quality_downgrade",
    });
    expect(
      chooseUpgrade({
        candidate: fit,
        current: release("low", 7, 3_479_977_980),
        profile,
        mediaIds: ["ultron"],
      }),
    ).toMatchObject({
      upgrade: true,
      reason: "fallback_upgrade",
    });
  });

  test("orders fits first and fallbacks by distance before resolution or seeders", () => {
    const close = {
      rank: 1,
      score: 0,
      priority: 25,
      id: "close",
      fallbackDistanceBytes: 1,
      seeders: 1,
    };
    const far = {
      rank: 2,
      score: 100,
      priority: 10,
      id: "far",
      fallbackDistanceBytes: 2,
      seeders: 5,
    };
    const fit = { rank: 0, score: 0, priority: 25, id: "fit", seeders: 1 };
    expect(
      [far, close, fit].sort(compareProviderCandidates).map(({ id }) => id),
    ).toEqual(["fit", "close", "far"]);
  });

  test("uses a legacy file's measured picture floor without inventing guide evidence", () => {
    const candidate = release("fit", bluRay.id, 10_000_000_000);
    const current = {
      ...release("legacy", bluRay.id, 3_479_977_980),
      resolvedEvidence: undefined,
    };
    const input = { candidate, current, profile, mediaIds: ["ultron"] };
    expect(chooseUpgrade(input)).toMatchObject({
      upgrade: true,
      reason: "fallback_upgrade",
    });
    expect(
      chooseUpgrade({
        ...input,
        current: { ...current, quality: "Remux-2160p" },
      }),
    ).toMatchObject({ upgrade: false, reason: "quality_downgrade" });
    expect(
      chooseUpgrade({
        ...input,
        current: { ...current, videoCompatibility: undefined },
      }),
    ).toMatchObject({ upgrade: false, reason: "current_evidence_unknown" });
  });

  test("uses mapped coverage for a pack listing and the physical file ceiling at inspection", () => {
    const episodes = ["e1", "e2", "e3", "e4", "e5", "e6"];
    const pack = tvRelease("pack", tvWeb.id, 48_000_000_000, episodes);
    expect(evaluateRelease(pack, tvProfile, ["e1"], "listing").accepted).toBe(
      true,
    );
    expect(
      evaluateRelease(pack, tvProfile, episodes, "measured"),
    ).toMatchObject({
      accepted: false,
      reasons: expect.arrayContaining(["resolved_size_hard_ceiling_exceeded"]),
    });
  });

  test("a historical handoff's measured picture floor allows a strictly sharper fit", () => {
    const mediaIds = ["e1"];
    const prior = tvRelease("handoff:e1", tvWeb720.id, 4814, mediaIds);
    const current: ReleaseAttributes = {
      ...prior,
      providerId: "migration",
      quality: tvWeb720.name,
      videoCompatibility: undefined,
      resolvedEvidence: {
        ...prior.resolvedEvidence,
        parserVersion: "handoff-v1",
      },
    };
    const candidate = tvRelease("fit", tvWeb.id, 4_000_000_000, mediaIds);
    const input = { candidate, current, profile: tvProfile, mediaIds };
    expect(chooseUpgrade(input)).toMatchObject({
      upgrade: true,
      reason: "quality_upgrade",
    });
    expect(
      chooseUpgrade({
        ...input,
        current: {
          ...current,
          resolvedEvidence: {
            ...prior.resolvedEvidence,
            parserVersion: "handoff-v1",
            release: { ...prior.resolvedEvidence.release, qualityId: tvWeb.id },
          },
        },
      }),
    ).toMatchObject({ upgrade: false, reason: "current_evidence_unknown" });
    expect(
      chooseUpgrade({
        ...input,
        candidate: { ...candidate, videoCompatibility: "unknown" },
      }),
    ).toMatchObject({
      upgrade: false,
      reason: "candidate_protected_or_rejected",
    });
  });

  test("keeps a Sonarr remux when the matching WEB copy fits", () => {
    expect(
      chooseUpgrade({
        candidate: tvRelease("web", tvWeb.id, 4_000_000_000, ["e1"]),
        current: tvRelease("remux", tvRemux.id, 12_000_000_000, ["e1"]),
        profile: tvProfile,
        mediaIds: ["e1"],
      }),
    ).toMatchObject({ upgrade: false, reason: "quality_downgrade" });
  });
});

function releaseWithObservations(
  observations: {
    pattern: string;
    value: string;
    result: "match" | "no_match" | "unknown";
  }[],
): ReleaseAttributes {
  const base = release("dv-timeout", bluRay.id, 10_000_000_000);
  if (base.resolvedEvidence === undefined)
    throw new Error("Missing fixture evidence");
  return {
    ...base,
    resolvedEvidence: {
      ...base.resolvedEvidence,
      release: { ...base.resolvedEvidence.release, filename: "" },
      regex: {
        engine: "dotnet-ignorecase",
        culture: "en-US",
        observations,
      },
    },
  };
}

describe("rejected custom format timeouts (AI-2209)", () => {
  test("living-room-v1 never accepts a candidate whose hard-reject custom format timed out as unknown", () => {
    const dvFormatId = 99;
    const bonusFormatId = 100;
    const guardedProfile: QualityProfile = {
      ...profile,
      resolved: {
        ...profile.resolved,
        profile: {
          ...profile.resolved.profile,
          formatItems: [
            {
              format: dvFormatId,
              name: "DV (w/o HDR fallback)",
              score: -10_000,
            },
            { format: bonusFormatId, name: "DD+", score: 50 },
          ],
        },
        customFormats: [
          {
            id: dvFormatId,
            name: "DV (w/o HDR fallback)",
            includeCustomFormatWhenRenaming: false,
            specifications: [
              {
                name: "Dolby Vision",
                implementation: "ReleaseTitleSpecification",
                negate: false,
                required: true,
                fields: [{ name: "value", value: "DV_REGEX" }],
              },
            ],
          },
          {
            id: bonusFormatId,
            name: "DD+",
            includeCustomFormatWhenRenaming: false,
            specifications: [
              {
                name: "DD+",
                implementation: "ReleaseTitleSpecification",
                negate: false,
                required: true,
                fields: [{ name: "value", value: "DDP_REGEX" }],
              },
            ],
          },
        ],
        householdPolicy: {
          ...profile.resolved.householdPolicy,
          rejectedFormatIds: [dvFormatId],
        },
      },
    };

    const title = "Avengers: Age of Ultron";
    const timedOutReject = releaseWithObservations([
      { pattern: "DV_REGEX", value: title, result: "unknown" },
      { pattern: "DV_REGEX", value: "", result: "no_match" },
      { pattern: "DDP_REGEX", value: title, result: "match" },
      { pattern: "DDP_REGEX", value: "", result: "no_match" },
    ]);
    expect(
      evaluateRelease(timedOutReject, guardedProfile, ["ultron"], "listing"),
    ).toMatchObject({
      accepted: false,
      reasons: expect.arrayContaining([
        "resolved_rejected_format_unknown",
        "resolved_custom_format_unknown",
      ]),
    });
    expect(
      chooseUpgrade({
        candidate: timedOutReject,
        current: null,
        profile: guardedProfile,
        mediaIds: ["ultron"],
        phase: "listing",
      }),
    ).toMatchObject({
      upgrade: false,
      reason: "candidate_protected_or_rejected",
    });

    // When the hard-reject format proves no_match, an ordinary unknown bonus format remains a soft fallback.
    const timedOutOrdinary = releaseWithObservations([
      { pattern: "DV_REGEX", value: title, result: "no_match" },
      { pattern: "DV_REGEX", value: "", result: "no_match" },
      { pattern: "DDP_REGEX", value: title, result: "unknown" },
      { pattern: "DDP_REGEX", value: "", result: "no_match" },
    ]);
    expect(
      evaluateRelease(timedOutOrdinary, guardedProfile, ["ultron"], "listing"),
    ).toMatchObject({
      accepted: true,
      fallbackDistanceBytes: 0,
    });
  });

  test("compiled living-room-v1 movie guide rejects a DV release when DV regex times out, while allowing ordinary unknown formats", () => {
    const compiled = compileQualityGuide("movie", {
      revision: guideFixture.revision,
      committedAt: guideFixture.committedAt,
      ...guideFixture.sources.movie,
    });
    const compiledProfile: QualityProfile = {
      id: "compiled-living-room",
      version: 1,
      ...compiled.rules,
    };
    const resolved = compiledProfile.resolved;
    if (resolved === undefined) throw new Error("Missing compiled profile");
    const releaseTitle = "Example.2025.2160p.WEB-DL.DDP5.1.DV.H.265-GROUP";
    const dvFormatId = resolved.householdPolicy?.rejectedFormatIds[0];
    const dvFormat = resolved.customFormats.find(
      (format) => format.id === dvFormatId,
    );
    const dvPattern = dvFormat?.specifications.find(
      (spec) => spec.implementation === "ReleaseTitleSpecification",
    )?.fields[0]?.value;
    if (typeof dvPattern !== "string")
      throw new TypeError("Missing compiled DV pattern");

    const patterns = new Set<string>();
    for (const format of resolved.customFormats) {
      for (const spec of format.specifications) {
        const value = spec.fields[0]?.value;
        if (typeof value === "string") patterns.add(value);
      }
    }
    const buildCandidate = (
      override: (pattern: string) => "match" | "no_match" | "unknown",
    ): ReleaseAttributes => ({
      id: "compiled-dv",
      providerId: "fixture",
      title: releaseTitle,
      mediaIds: ["movie-1"],
      identityConfidence: "exact",
      quality: "WEB-2160p",
      codec: "HEVC",
      audioLanguages: ["en"],
      sizeBytes: 15_000_000_000,
      scoreTags: [],
      videoCompatibility: "compatible",
      resolvedEvidence: {
        schemaVersion: 1,
        source: resolved.source,
        sourceVersion: resolved.sourceVersion,
        parserVersion: "scene-movie-v4",
        protectedReasons: [],
        regex: {
          engine: "dotnet-ignorecase",
          culture: "en-US",
          observations: [...patterns].flatMap((pattern) => [
            { pattern, value: releaseTitle, result: override(pattern) },
            { pattern, value: "GROUP", result: override(pattern) },
            { pattern, value: "", result: "no_match" as const },
          ]),
        },
        release: {
          id: "compiled-dv",
          qualityId: 18,
          identityConfirmed: true,
          releaseTitle,
          filename: "",
          releaseGroup: "GROUP",
          sizeBytes: 15_000_000_000,
          runtimeMinutes: 120,
          audioLanguages: ["en"],
          originalLanguage: "en",
          revision: { version: 1, real: 0 },
          specialEpisode: false,
        },
      },
    });

    const dvTimedOut = buildCandidate((pattern) =>
      pattern === dvPattern ? "unknown" : "no_match",
    );
    expect(
      evaluateRelease(dvTimedOut, compiledProfile, ["movie-1"], "listing"),
    ).toMatchObject({
      accepted: false,
      reasons: expect.arrayContaining(["resolved_rejected_format_unknown"]),
    });

    const nonRejectTimedOut = buildCandidate((pattern) =>
      pattern === dvPattern ? "no_match" : "unknown",
    );
    expect(
      evaluateRelease(
        nonRejectTimedOut,
        compiledProfile,
        ["movie-1"],
        "listing",
      ),
    ).toMatchObject({
      accepted: true,
    });
  });
});
