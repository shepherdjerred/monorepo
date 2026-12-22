import { expect, test } from "vitest";
import { importResolvedProfiles } from "#automation/resolved-evidence/profile-import.ts";
import snapshot from "#automation/resolved-evidence/fixtures/resolved-profiles.json";
import { fileFixture } from "./test-support.ts";
import {
  filePostgresTestHarness,
  stageFixtureAttempt,
} from "./fixtures/test-harness.ts";
import { QualityRulesSchema } from "#shared/api.ts";
import { PrismaMediaCommands } from "#infrastructure/commands.ts";
import {
  storedMeasuredRelease,
  assertMeasuredUpgrade,
} from "./quality-guide/guard.ts";

const cluster = filePostgresTestHarness();
test("real inspection/promotion uses resolved quality and preserves measured evidence for final guards", async () => {
  const db = cluster.database;
  const f = await fileFixture(db);
  cluster.trackDirectory(f.directory);
  const resolved = importResolvedProfiles(snapshot)[0]?.profiles.find(
    (profile) => profile.profile.name === "Best Available",
  );
  if (resolved === undefined) throw new Error("Fixture profile missing");
  // Tiny physical fixture has explicit size-free policy; all source quality group/cutoff semantics remain intact.
  for (const definition of resolved.qualityDefinitions) {
    definition.minSize = 0;
    definition.maxSize = 0;
  }
  resolved.profile.language = { id: -2, name: "Original" };
  await db.mediaItem.update({
    where: { id: f.media.id },
    data: { originalLanguage: "en", runtimeMinutes: 2 },
  });
  const rules = { ...QualityRulesSchema.parse(f.profile.rules), resolved };
  await db.qualityProfile.update({
    where: { id: f.profile.id },
    data: { rules },
  });
  const acquired = await f.acquisition();
  await db.releaseCandidate.update({
    where: { id: acquired.attempt.releaseId },
    data: { title: "Test.Film.2026.1080p.WEB-DL.H264-GROUP" },
  });
  const { activities, entry } = await stageFixtureAttempt(
    f.context,
    db,
    acquired,
    "Resolved profile fixture",
  );
  const measured = storedMeasuredRelease(entry.properties);
  expect(measured.resolvedEvidence?.release).toMatchObject({
    qualityId: 3,
    originalLanguage: "en",
    audioLanguages: ["en"],
    runtimeMinutes: 2,
  });
  expect(await activities.promoteMediaFiles(acquired.input)).toEqual({
    status: "published",
  });
  expect(
    await assertMeasuredUpgrade(db, measured, [f.media.id], entry.assetId),
  ).toEqual({
    profileVersions: { [f.media.id]: 0 },
    qualityFallbackReasons: [],
  });
  // A current profile edit is evaluated from measured evidence, never the old candidate's tags.
  resolved.profile.minFormatScore = 1;
  await db.qualityProfile.update({
    where: { id: f.profile.id },
    data: { rules: { ...rules, resolved } },
  });
  expect(await activities.promoteMediaFiles(acquired.input)).toEqual({
    status: "blocked",
    reason: "committed_profile_rejected",
  });
  const asset = await db.libraryAsset.findUniqueOrThrow({
    where: { id: entry.assetId },
  });
  expect(asset.version).toBe(0);
  const request = await db.mediaRequest.findUniqueOrThrow({
    where: { id: f.request.id },
  });
  await new PrismaMediaCommands(db, { keepDays: 30 }).cancelRequest(
    { ...f.user, role: "member" },
    crypto.randomUUID(),
    request.id,
    request.version,
  );
  expect(await activities.promoteMediaFiles(acquired.input)).toEqual({
    status: "obsolete",
    reason: "intent_obsolete",
  });
});
