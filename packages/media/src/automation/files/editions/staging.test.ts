import { expect, test } from "vitest";
import type { Prisma } from "#generated/prisma/client.ts";
import { FileGuardError, type FilePlanEntry } from "#automation/files/types.ts";
import { assertPlanProfiles, type PlanProfileReader } from "./staging.ts";

function planEntry(
  mediaId: string,
  profileVersion: number,
  generation: number,
): FilePlanEntry {
  return {
    assetId: crypto.randomUUID(),
    mediaIds: [mediaId],
    generations: { [mediaId]: generation },
    libraryKind: "tv",
    downloadPath: `ep-${mediaId}.mkv`,
    libraryPath: `Show/Season 01/ep-${mediaId}.mkv`,
    checksum: "a".repeat(64),
    sizeBytes: "1024",
    operationId: crypto.randomUUID(),
    properties: { profileVersions: { [mediaId]: profileVersion } },
    previousAssetId: null,
    previousChecksum: null,
    previousVersion: null,
    previousSidecars: [],
    embeddedSubtitles: [],
  };
}

function mockProfileTx(input: {
  intents: { mediaId: string; profileId: string | null; generation: number }[];
  profiles: { id: string; version: number }[];
}) {
  const calls: string[] = [];
  const lockedProfileIds: string[][] = [];
  const tx: PlanProfileReader = {
    mediaIntent: {
      findMany: async () => {
        calls.push("mediaIntent.findMany");
        return input.intents;
      },
    },
    $queryRaw: async (sql: Prisma.Sql) => {
      calls.push("queryRaw:QualityProfile:FOR SHARE");
      lockedProfileIds.push(sql.values.map(String));
      return [];
    },
    qualityProfile: {
      findMany: async () => {
        calls.push("qualityProfile.findMany");
        return input.profiles;
      },
    },
  };
  return { tx, calls, lockedProfileIds };
}

async function runBatchedCheck(count: number) {
  const entries: FilePlanEntry[] = [];
  const generations: Record<string, number> = {};
  const intents: { mediaId: string; profileId: string; generation: number }[] =
    [];
  for (let index = 0; index < count; index++) {
    const mediaId = `ep-${String(index)}`;
    const profileId = index % 2 === 0 ? "profile-b" : "profile-a";
    const profileVersion = profileId === "profile-a" ? 3 : 7;
    entries.push(planEntry(mediaId, profileVersion, index + 1));
    generations[mediaId] = index + 1;
    intents.push({ mediaId, profileId, generation: index + 1 });
  }
  const mock = mockProfileTx({
    intents,
    profiles: [
      { id: "profile-a", version: 3 },
      { id: "profile-b", version: 7 },
    ],
  });
  await assertPlanProfiles(mock.tx, entries, generations);
  return mock;
}

test("assertPlanProfiles batches intent lookup, sorted FOR SHARE lock, and profile read into 3 constant queries", async () => {
  const small = await runBatchedCheck(2);
  const large = await runBatchedCheck(20);
  expect(small.calls).toEqual([
    "mediaIntent.findMany",
    "queryRaw:QualityProfile:FOR SHARE",
    "qualityProfile.findMany",
  ]);
  expect(large.calls).toEqual(small.calls);
  expect(large.lockedProfileIds).toEqual([["profile-a", "profile-b"]]);
});

test("assertPlanProfiles rejects missing profiles, version drift, and generation drift", async () => {
  const missing = mockProfileTx({
    intents: [{ mediaId: "ep-1", profileId: null, generation: 1 }],
    profiles: [],
  });
  await expect(
    assertPlanProfiles(missing.tx, [planEntry("ep-1", 1, 1)], { "ep-1": 1 }),
  ).rejects.toMatchObject({ reason: "profile_missing" });
  expect(missing.calls).toEqual(["mediaIntent.findMany"]);

  const versionDrift = mockProfileTx({
    intents: [{ mediaId: "ep-1", profileId: "profile-1", generation: 1 }],
    profiles: [{ id: "profile-1", version: 2 }],
  });
  await expect(
    assertPlanProfiles(versionDrift.tx, [planEntry("ep-1", 1, 1)], {
      "ep-1": 1,
    }),
  ).rejects.toEqual(new FileGuardError("profile_obsolete"));

  const generationDrift = mockProfileTx({
    intents: [{ mediaId: "ep-1", profileId: "profile-1", generation: 2 }],
    profiles: [{ id: "profile-1", version: 1 }],
  });
  await expect(
    assertPlanProfiles(generationDrift.tx, [planEntry("ep-1", 1, 1)], {
      "ep-1": 1,
    }),
  ).rejects.toEqual(new FileGuardError("profile_obsolete"));
});

test("assertPlanProfiles issues no queries for an empty plan", async () => {
  const mock = mockProfileTx({ intents: [], profiles: [] });
  await assertPlanProfiles(mock.tx, [], {});
  expect(mock.calls).toEqual([]);
});
