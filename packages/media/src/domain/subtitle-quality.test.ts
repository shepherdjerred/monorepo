import { expect, test } from "vitest";
import type { z } from "zod";
import { subtitleAccepted } from "./subtitle-quality.ts";
import { subtitlePolicySatisfaction } from "./subtitle-policy.ts";
import { SubtitlePolicySchema } from "#shared/subtitle-policy.ts";

const asset = {
  id: "video",
  checksum: "a".repeat(64),
  version: 2,
  owned: true,
  state: "published",
};
const subtitle = {
  assetId: "video",
  language: "en",
  state: "installed",
  qualityStatus: "accepted",
  storageKind: "sidecar",
  videoChecksum: asset.checksum,
  videoVersion: 2,
  checksum: "b".repeat(64),
  forced: false,
  hearingImpaired: true,
  streamIndex: null,
  codec: null,
};

function policy(
  targets: z.input<typeof SubtitlePolicySchema>["targets"],
  protectedReasons: string[] = [],
) {
  return SubtitlePolicySchema.parse({
    schemaVersion: 1,
    targets,
    protectedReasons,
  });
}

test("owned installed legacy files cannot satisfy quality and stale video bindings fail", () => {
  expect(subtitleAccepted({ subtitle, asset })).toBe(true);
  for (const change of [
    { qualityStatus: "unverified" },
    { videoVersion: 1 },
    { videoChecksum: "c".repeat(64) },
    { storageKind: "unknown" },
  ])
    expect(
      subtitleAccepted({
        subtitle: { ...subtitle, ...change },
        asset,
      }),
    ).toBe(false);
  expect(
    subtitleAccepted({
      subtitle: { ...subtitle, storageKind: "embedded", checksum: null },
      asset,
    }),
  ).toBe(false);
});

test("normal HI=any accepts HI while forced target is independently missing", () => {
  const rules = policy([
    {
      sourceItemId: 1,
      language: "en",
      audioLanguage: "en",
      forced: false,
      hearingImpaired: "any",
      audio: "any",
    },
    {
      sourceItemId: 2,
      language: "en",
      audioLanguage: "en",
      forced: true,
      hearingImpaired: "excluded",
      audio: "any",
    },
  ]);
  const input = {
    rules,
    asset,
    audioLanguages: ["en"],
    subtitles: [subtitle],
  };
  expect(
    subtitlePolicySatisfaction(input).missing.map((target) => target.forced),
  ).toEqual([true]);
  expect(
    subtitlePolicySatisfaction({
      ...input,
      subtitles: [
        subtitle,
        { ...subtitle, forced: true, hearingImpaired: false },
      ],
    }).satisfied,
  ).toBe(true);
});

test("audio exclusions require audio evidence and skip when matching audio is present", () => {
  const rules = policy([
    {
      sourceItemId: 1,
      language: "en",
      audioLanguage: "en",
      forced: false,
      hearingImpaired: "any",
      audio: "exclude_matching",
    },
  ]);
  expect(
    subtitlePolicySatisfaction({
      rules,
      asset,
      subtitles: [],
      audioLanguages: null,
    }).protectedReasons,
  ).toContain("subtitle_audio_evidence_unknown");
  expect(
    subtitlePolicySatisfaction({
      rules,
      asset,
      subtitles: [],
      audioLanguages: ["en"],
    }).satisfied,
  ).toBe(true);
});

test.each([
  { hearingImpaired: "required", installedHi: true, satisfied: true },
  { hearingImpaired: "required", installedHi: false, satisfied: false },
  { hearingImpaired: "excluded", installedHi: true, satisfied: false },
  { hearingImpaired: "excluded", installedHi: false, satisfied: true },
] as const)(
  "hearingImpaired=$hearingImpaired with installed HI=$installedHi satisfies=$satisfied",
  ({ hearingImpaired, installedHi, satisfied }) => {
    const rules = policy([
      {
        sourceItemId: 1,
        language: "en",
        audioLanguage: "en",
        forced: false,
        hearingImpaired,
        audio: "any",
      },
    ]);
    const result = subtitlePolicySatisfaction({
      rules,
      asset,
      subtitles: [{ ...subtitle, hearingImpaired: installedHi }],
      audioLanguages: ["en"],
    });
    expect(result.satisfied).toBe(satisfied);
    expect(result.protectedReasons).toEqual([]);
    expect(result.missing).toHaveLength(satisfied ? 0 : 1);
  },
);

test.each([
  { audio: ["en"], satisfied: false, missing: 1, protectedReasons: [] },
  { audio: ["ja"], satisfied: true, missing: 0, protectedReasons: [] },
  { audio: ["en", "ja"], satisfied: false, missing: 1, protectedReasons: [] },
  { audio: [], satisfied: true, missing: 0, protectedReasons: [] },
  {
    audio: null,
    satisfied: false,
    missing: 1,
    protectedReasons: ["subtitle_audio_evidence_unknown"],
  },
])(
  "only_matching audio policy with audio=$audio retains exact missing requirements",
  ({ audio, satisfied, missing, protectedReasons }) => {
    const rules = policy([
      {
        sourceItemId: 1,
        language: "en",
        audioLanguage: "en",
        forced: false,
        hearingImpaired: "any",
        audio: "only_matching",
      },
    ]);
    const result = subtitlePolicySatisfaction({
      rules,
      asset,
      subtitles: [],
      audioLanguages: audio,
    });
    expect(result.satisfied).toBe(satisfied);
    expect(result.missing).toHaveLength(missing);
    expect(result.protectedReasons).toEqual(protectedReasons);
  },
);

test("protected policy reasons keep satisfaction false even with installed subtitles", () => {
  const rules = policy([], ["subtitle_audio_policy_conflict"]);
  for (const audioLanguages of [["en"], ["ja"]]) {
    expect(
      subtitlePolicySatisfaction({
        rules,
        asset,
        subtitles: [subtitle],
        audioLanguages,
      }),
    ).toEqual({
      satisfied: false,
      missing: [],
      protectedReasons: ["subtitle_audio_policy_conflict"],
    });
  }
});
