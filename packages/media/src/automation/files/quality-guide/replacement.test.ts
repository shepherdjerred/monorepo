import { expect, test } from "vitest";
import { replacementReady } from "./replacement.ts";
import { compileQualityGuide } from "#domain/quality-guide/compile.ts";
import guide from "#domain/quality-guide/guide-fixture.json";
import { prepareResolvedEvidence } from "#automation/resolved-evidence/runtime-evidence.ts";

const profile = compileQualityGuide("movie", {
  revision: guide.revision,
  committedAt: guide.committedAt,
  ...guide.sources.movie,
}).rules.resolved;
if (profile === undefined) throw new Error("Missing fixture guide");
const title = "Movie.2025.1080p.WEB-DL.H264-GROUP";
const measured = {
  title,
  id: "source",
  providerId: "tracker",
  quality: "WEB-1080p",
  codec: "H264",
  mediaIds: ["movie"],
  sizeBytes: 1_000_000_000,
  identityConfidence: "exact" as const,
  scoreTags: [],
  audioLanguages: ["ja"],
  resolvedEvidence: prepareResolvedEvidence(profile, {
    title,
    id: "source",
    identityConfirmed: true,
    sizeBytes: 1_000_000_000,
    runtimeMinutes: 120,
    originalLanguage: "ja",
    audioLanguages: ["ja"],
    specialEpisode: false,
  }),
};
const english = {
  language: "en" as const,
  forced: false,
  hearingImpaired: false,
  streamIndex: 1,
  checksum: "a".repeat(64),
  subtitleId: crypto.randomUUID(),
};

test("a proposed replacement must retain a usable dialogue path and all active requests", () => {
  const requests = [
    { subtitleLanguages: ["en"] },
    { subtitleLanguages: ["zh-Hans"] },
  ];
  const chinese = { ...english, language: "zh-Hans" as const, streamIndex: 2 };
  expect(replacementReady({ measured, streams: [] }, [])).toBe(false);
  expect(
    replacementReady({ measured, streams: [{ ...english, forced: true }] }, []),
  ).toBe(false);
  expect(replacementReady({ measured, streams: [english] }, [])).toBe(true);
  expect(replacementReady({ measured, streams: [english] }, requests)).toBe(
    false,
  );
  expect(
    replacementReady({ measured, streams: [english, chinese] }, requests),
  ).toBe(true);
  const dub = { ...measured, audioLanguages: ["eng"] };
  expect(replacementReady({ measured: dub, streams: [] }, [])).toBe(true);
  expect(replacementReady({ measured: dub, streams: [] }, requests)).toBe(
    false,
  );
});

test("non-forced embedded PGS/VobSub bitmap subtitles satisfy UHD Blu-ray upgrade track checks (AI-2017)", () => {
  const requests = [{ subtitleLanguages: ["en"] }];
  const pgsEng = {
    streamIndex: 3,
    codec: "hdmv_pgs_subtitle" as const,
    language: "en" as const,
    forced: false,
    hearingImpaired: false,
  };
  const pgsForced = { ...pgsEng, forced: true };
  // Forced PGS alone does not satisfy full English subtitle requirements
  expect(
    replacementReady(
      { measured, streams: [], bitmapStreams: [pgsForced] },
      requests,
    ),
  ).toBe(false);
  // Full non-forced PGS satisfies both original-language dialogue path and requested English subs
  expect(
    replacementReady(
      { measured, streams: [], bitmapStreams: [pgsEng] },
      requests,
    ),
  ).toBe(true);
  // English-audio UHD Blu-ray REMUX with PGS English subs satisfies English subtitle request
  const engMovie = { ...measured, audioLanguages: ["eng"] };
  expect(
    replacementReady(
      { measured: engMovie, streams: [], bitmapStreams: [pgsEng] },
      requests,
    ),
  ).toBe(true);
});
