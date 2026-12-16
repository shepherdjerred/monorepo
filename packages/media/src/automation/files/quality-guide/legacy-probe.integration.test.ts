import { afterEach, expect, test } from "vitest";
import { rm } from "node:fs/promises";
import { z } from "zod";
import { automationTestHarness } from "#testing/automation.ts";
import { fileFixture } from "#automation/files/test-support.ts";
import { createMediaFileActivities } from "#automation/files/activities.ts";
import { compileQualityGuide } from "#domain/quality-guide/compile.ts";
import guides from "#domain/quality-guide/guide-fixture.json";
import { playbackProperties } from "#infrastructure/quality-guide/legacy-probe.ts";
import { managedRequestPlayback } from "#infrastructure/quality-guide/request-playback.ts";

const h = automationTestHarness();
const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

test("legacy playback measurement is checksum bound, resumable and leaves the exact publication intact", async () => {
  const db = h.database();
  const f = await fileFixture(db);
  directories.push(f.directory);
  const { entry } = await f.published();
  const { videoCompatibility: _video, ...original } = z
    .record(z.string(), z.json())
    .parse(entry.properties);
  const asset = await db.libraryAsset.update({
    where: { id: entry.assetId },
    data: {
      properties: { ...original, audioLanguages: [] },
      plexPublishedAt: new Date(),
    },
    include: { subtitles: true },
  });
  const profile = await db.qualityProfile.update({
    where: { id: f.profile.id },
    data: {
      rules: compileQualityGuide("movie", {
        revision: guides.revision,
        committedAt: guides.committedAt,
        ...guides.sources.movie,
      }).rules,
    },
  });
  const input = {
    originalLanguage: "en",
    asset,
    epoch: asset.ownershipEpoch,
    subtitleLanguages: [],
  };
  expect(await managedRequestPlayback(db, profile, input)).toMatchObject({
    status: "unverified",
  });
  const files = createMediaFileActivities(f.context);
  const inspect = f.context.inspect;
  if (inspect === undefined) throw new Error("Fixture probe missing");
  f.context.inspect = async (path) => {
    const probe = await inspect(path);
    await db.libraryAsset.update({
      where: { id: asset.id },
      data: { version: { increment: 1 } },
    });
    return probe;
  };
  const start = { afterAssetId: null };
  expect(await files.measureLegacyPlaybackV1(start)).toEqual({
    status: "protected",
    nextAssetId: asset.id,
  });
  expect(await playbackProperties(db, asset)).toEqual(asset.properties);
  f.context.inspect = inspect;
  const current = await db.libraryAsset.findUniqueOrThrow({
    where: { id: asset.id },
    include: { subtitles: true },
  });
  expect(await files.measureLegacyPlaybackV1(start)).toEqual({
    status: "measured",
    nextAssetId: asset.id,
  });
  expect(await files.measureLegacyPlaybackV1(start)).toEqual({
    status: "empty",
    nextAssetId: null,
  });
  expect(await playbackProperties(db, current)).toMatchObject({
    videoCompatibility: "compatible",
    audioLanguages: ["en"],
  });
  expect(
    await managedRequestPlayback(db, profile, { ...input, asset: current }),
  ).toEqual({
    status: "watchable_upgrading",
    ready: true,
    path: "original",
  });
  expect(await playbackProperties(db, asset)).toEqual(asset.properties);
  const unchanged = await db.libraryAsset.findUniqueOrThrow({
    where: { id: asset.id },
  });
  expect(unchanged.properties).toEqual(asset.properties);
});
