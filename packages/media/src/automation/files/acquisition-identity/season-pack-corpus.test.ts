import { expect, test } from "vitest";
import { fileIdentityEvidence } from "./evidence.ts";
import { isSampleOrExtraFile } from "./inspection.ts";
import type { AcquisitionIdentitySnapshot } from "#shared/acquisition/identity.ts";

const seriesId = "131ed072-93ce-44af-abcf-509ba57b928e";
const ep1 = "28921559-38cb-4a54-85fb-63cc9f12c790";
const ep2 = "39921559-38cb-4a54-85fb-63cc9f12c791";
const s2ep1 = "49921559-38cb-4a54-85fb-63cc9f12c792";

function makeEpisode(
  mediaId: string,
  seasonNumber: number,
  episodeNumber: number,
  absoluteNumber: number,
) {
  return {
    mediaId,
    mediaVersion: 1,
    seriesId,
    seasonNumber,
    episodeNumber,
    tmdbEpisodeId: seasonNumber * 100 + episodeNumber,
    absoluteNumber,
    numberingProvenance: { kind: "canonical" as const },
  };
}

const identity: AcquisitionIdentitySnapshot = {
  birthEpoch: 0,
  coverage: [ep1, ep2, s2ep1],
  sponsorRequestId: "4f65a3a1-ec52-4af2-9f25-c3fb8d3b3a79",
  sponsorAuthority: {
    actorId: "ce71ad9e-edbb-4dd4-88be-20ce76871a84",
    serverMachineId: "fixture-server",
    userId: "ce71ad9e-edbb-4dd4-88be-20ce76871a84",
  },
  canonical: {
    kind: "series",
    coordinates: {
      catalogComplete: true,
      digest: "d".repeat(64),
      episodes: [
        makeEpisode(ep1, 1, 1, 1),
        makeEpisode(ep2, 1, 2, 2),
        makeEpisode(s2ep1, 2, 1, 3),
      ],
      fullSeriesNumberingDigest: "c".repeat(64),
      schemaVersion: 1,
      seriesId,
      seriesVersion: 1,
    },
  },
  proof: {
    basis: "title_year",
    evidenceHash: "b".repeat(64),
    kind: "automatic",
    references: [],
  },
  schemaVersion: 1,
  source: {
    candidateDigest: "a".repeat(64),
    releaseId: "9f9d799f-9549-411d-a990-80e3be223047",
  },
};

test("maps anime CRC batch filenames, multi-season folders, and skips SPs/NCOP/Extras", () => {
  const files = [
    {
      index: 0,
      name: "Example Anime S01 1080p Dual Audio/S01E01-Opening Episode [A1B2C3D4].mkv",
      size: 600_000_000,
      progress: 1,
    },
    {
      index: 1,
      name: "Example Anime S01 1080p Dual Audio/S01E02-Second Episode [F66779A4].mkv",
      size: 610_000_000,
      progress: 1,
    },
    {
      index: 2,
      name: "Example Anime/Season 02/01.mkv",
      size: 620_000_000,
      progress: 1,
    },
    {
      index: 3,
      name: "Example Anime S01 1080p Dual Audio/SPs/NCOP1.mkv",
      size: 50_000_000,
      progress: 1,
    },
    {
      index: 4,
      name: "Example Anime S01 1080p Dual Audio/Extras/PV01.mkv",
      size: 40_000_000,
      progress: 1,
    },
  ];
  const kept = files.filter((file) => !isSampleOrExtraFile(file.name));
  expect(kept.map((file) => file.index)).toEqual([0, 1, 2]);
  const [first, second, third] = kept;
  if (first === undefined || second === undefined || third === undefined) {
    throw new Error("Expected three episode files");
  }
  expect(fileIdentityEvidence(identity, first).coverage).toEqual([ep1]);
  expect(fileIdentityEvidence(identity, second).coverage).toEqual([ep2]);
  expect(fileIdentityEvidence(identity, third).coverage).toEqual([s2ep1]);
});

test("still rejects genuinely unmapped episode numbers", () => {
  expect(() =>
    fileIdentityEvidence(identity, {
      index: 0,
      name: "Example Anime/S01E99.mkv",
      size: 600_000_000,
      progress: 1,
    }),
  ).toThrow("coordinate_unmapped");
});
