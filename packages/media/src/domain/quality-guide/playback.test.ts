import { expect, test } from "vitest";
import { requestPlayback } from "./playback.ts";
import { householdPlayback } from "./language.ts";
import { compileQualityGuide } from "./compile.ts";
import fixture from "./guide-fixture.json";
import type { SubtitleQuality } from "#domain/subtitle-quality.ts";

const profile = compileQualityGuide("movie", {
  revision: fixture.revision,
  committedAt: fixture.committedAt,
  ...fixture.sources.movie,
}).rules.resolved;
if (profile === undefined) throw new Error("Missing fixture guide");

const measured = {
  audioLanguages: ["jpn"],
  videoCompatibility: "compatible",
  resolvedEvidence: {
    source: profile.source,
    sourceVersion: profile.sourceVersion,
    protectedReasons: [],
    release: { qualityId: profile.profile.cutoff, identityConfirmed: true },
  },
};
const english: SubtitleQuality = {
  assetId: "file",
  language: "en",
  state: "installed",
  qualityStatus: "accepted",
  storageKind: "sidecar",
  ownershipEpoch: 3,
  videoChecksum: "video",
  videoVersion: 1,
  checksum: "captions",
  forced: false,
  hearingImpaired: false,
  streamIndex: null,
  codec: null,
};
const asset = {
  id: "file",
  checksum: "video",
  version: 1,
  owned: true,
  ownershipEpoch: 3,
  state: "published",
  plexPublishedAt: new Date(),
  properties: measured,
  subtitles: [english],
};
const request = {
  originalLanguage: "ja",
  asset,
  epoch: 3,
  subtitleLanguages: [],
  profile,
};

const playback = (
  originalLanguage: string,
  audioLanguages: string[],
  fullEnglishSubtitles: boolean,
) =>
  householdPlayback({
    originalLanguage,
    audioLanguages,
    fullEnglishSubtitles,
  });

test("language uses any usable dialogue track and never treats forced or absent captions as full", () => {
  expect(playback("en", ["rus"], true)).toBe("missing");
  expect(playback("en", ["ru", "eng"], false)).toBe("original");
  expect(playback("ja", ["jpn"], false)).toBe("needs_subtitles");
  expect(playback("ja", ["jpn", "eng"], true)).toBe("original");
  expect(playback("ja", ["jpn", "eng"], false)).toBe("dub");
  expect(playback("ja", ["eng"], false)).toBe("dub");
  expect(playback("ko", ["rus"], true)).toBe("missing");
  expect(playback("und", ["eng"], true)).toBe("unknown");
  expect(playback("en", ["mul", "und"], true)).toBe("unknown");
});

test("fulfillment distinguishes a verified guide target, a watchable fallback, missing tracks, and legacy uncertainty", () => {
  expect(requestPlayback(request)).toEqual({
    status: "target_met",
    ready: true,
    path: "original",
  });
  expect(requestPlayback({ ...request, asset: null })).toMatchObject({
    status: "absent",
    ready: false,
  });
  expect(
    requestPlayback({ ...request, asset: { ...asset, plexPublishedAt: null } }),
  ).toMatchObject({ status: "absent" });
  expect(
    requestPlayback({ ...request, asset: { ...asset, properties: {} } }),
  ).toMatchObject({ status: "unverified" });
  const dub = {
    ...asset,
    properties: { ...measured, audioLanguages: ["eng"] },
    subtitles: [],
  };
  expect(requestPlayback({ ...request, asset: dub })).toEqual({
    status: "watchable_upgrading",
    ready: true,
    path: "dub",
  });
  expect(
    requestPlayback({ ...request, asset: dub, subtitleLanguages: ["zh-Hans"] }),
  ).toMatchObject({ status: "tracks_missing", missing: "subtitles" });
  expect(
    requestPlayback({
      ...request,
      asset: { ...asset, properties: { ...measured, qualityFallback: true } },
    }),
  ).toMatchObject({ status: "watchable_upgrading" });
  expect(requestPlayback({ ...request, originalLanguage: "en" })).toMatchObject(
    { status: "tracks_missing", missing: "audio" },
  );
});

test.each([
  { forced: true },
  { forced: null },
  { state: "validated" },
  { videoVersion: 2 },
  { videoChecksum: "other" },
  { ownershipEpoch: 4 },
  { assetId: "other-cut" },
])("rejects inapplicable English captions %j", (change) => {
  expect(
    requestPlayback({
      ...request,
      asset: { ...asset, subtitles: [{ ...english, ...change }] },
    }),
  ).toEqual({ status: "tracks_missing", ready: false, missing: "subtitles" });
});
