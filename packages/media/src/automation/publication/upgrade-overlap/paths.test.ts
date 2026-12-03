import { expect, test } from "vitest";
import { FilePlanEntrySchema } from "#shared/file-plan.ts";
import { upgradeAliasLibraryPath } from "#automation/files/paths/upgrade-overlap.ts";
import { upgradeExposureRoot } from "./paths.ts";

const assetId = "10000000-0000-4000-8000-000000000001";
const mediaId = "10000000-0000-4000-8000-000000000002";
const previousAssetId = "10000000-0000-4000-8000-000000000003";
const libraryPath = "Movies/Movie.mkv";
const aliasLibraryPath = upgradeAliasLibraryPath(
  libraryPath,
  assetId,
  "Source.mkv",
);
const entry = FilePlanEntrySchema.parse({
  assetId,
  mediaIds: [mediaId],
  generations: { [mediaId]: 1 },
  libraryKind: "movies",
  libraryPath,
  downloadPath: "Source.mkv",
  operationId: "import",
  checksum: "a".repeat(64),
  sizeBytes: "200",
  properties: {},
  previousAssetId,
  previousChecksum: "b".repeat(64),
  previousVersion: 0,
  previousSidecars: [],
  embeddedSubtitles: [],
  upgradeOverlap: { schemaVersion: 1, aliasLibraryPath },
});
const exposure = {
  entryOperationId: entry.operationId,
  assetId,
  candidatePath: `/mounted/library/${aliasLibraryPath}`,
  predecessorPath: `/mounted/library/${libraryPath}`,
};

test("the exposure must use the sealed temporary alias and existing permanent file on one mount", () => {
  expect(upgradeExposureRoot(entry, exposure)).toBe("/mounted/library");
  expect(
    upgradeExposureRoot(entry, {
      ...exposure,
      candidatePath: `/different/mount/${aliasLibraryPath}`,
    }),
  ).toBeNull();
  expect(
    upgradeExposureRoot(entry, {
      ...exposure,
      predecessorPath: exposure.candidatePath,
    }),
  ).toBeNull();
});

test("a first copy in an upgrade plan derives the same alias and has no predecessor", () => {
  const { upgradeOverlap: _overlap, ...unassigned } = entry;
  expect(
    upgradeExposureRoot(
      {
        ...unassigned,
        previousAssetId: null,
        previousVersion: null,
        previousChecksum: null,
      },
      { ...exposure, predecessorPath: null },
    ),
  ).toBe("/mounted/library");
});
