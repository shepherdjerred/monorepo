import { expect, test } from "vitest";
import { replacementReady } from "./replacement.ts";
import { compileQualityGuide } from "#domain/quality-guide/compile.ts";
import guide from "#domain/quality-guide/guide-fixture.json";
import { prepareResolvedEvidence } from "#migration/runtime-evidence.ts";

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
