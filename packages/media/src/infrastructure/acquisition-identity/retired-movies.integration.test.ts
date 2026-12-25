import { afterAll, beforeAll, expect, test } from "vitest";
import { startMediaTestPostgres } from "#testing/postgres.ts";
import { recordedAcquisitionIdentity } from "#shared/acquisition/recorded-identity.ts";

const MIGRATION = "20261224000200_retired_movie_acquisitions";
let cluster: Awaited<ReturnType<typeof startMediaTestPostgres>>;
beforeAll(async () => {
  cluster = await startMediaTestPostgres();
});
afterAll(() => cluster.close());

test("an unplanned retired movie download keeps its movie and becomes readable", async () => {
  const f = await fixture({ filePlan: null, hasFile: true });
  expect(() => recordedAcquisitionIdentity(f.identity)).toThrow();

  cluster.applyMigration(MIGRATION);

  const attempt = await stored(f.attemptId);
  expect(attempt.state).toBe("downloading");
  expect(attempt.reservations).toHaveLength(1);
  expect(recordedAcquisitionIdentity(attempt.identityEvidence)).toMatchObject({
    schemaVersion: 1,
    sponsorRequestId: f.identity.sponsorRequestId,
    coverage: [f.mediaId],
  });
  expect(await availability(f.mediaId)).toBe("downloading");
});

test.each([
  { hasFile: true, expected: "available" },
  { hasFile: false, expected: "wanted" },
])(
  "a planned retired movie download closes and its movie becomes $expected",
  async ({ hasFile, expected }) => {
    const f = await fixture({
      filePlan: { schemaVersion: 2, entries: [] },
      hasFile,
    });

    cluster.applyMigration(MIGRATION);

    const attempt = await stored(f.attemptId);
    expect(attempt).toMatchObject({
      state: "obsolete",
      failure: { reason: "retired_movie_workflow" },
      reservations: [],
    });
    expect(await availability(f.mediaId)).toBe(expected);
  },
);

async function fixture(input: {
  filePlan: { schemaVersion: number; entries: never[] } | null;
  hasFile: boolean;
}) {
  const db = cluster.database;
  const media = await db.mediaItem.create({
    data: { kind: "movie", title: "Fixture" },
  });
  await db.mediaIntent.create({
    data: {
      mediaId: media.id,
      editionRootId: media.id,
      availability: "downloading",
    },
  });
  if (input.hasFile)
    await db.libraryAsset.create({
      data: {
        path: `/data/movies/${media.id}.mkv`,
        sizeBytes: 1n,
        properties: {},
        state: "published",
        coverage: { create: { mediaId: media.id, current: true } },
      },
    });
  const release = await db.releaseCandidate.create({
    data: {
      providerId: "knaben",
      providerReleaseId: crypto.randomUUID(),
      title: "Fixture",
      attributes: {},
      evaluation: {},
    },
  });
  const operation = await db.operation.create({
    data: { kind: "reconcile_movie_edition_v4", payload: {} },
  });
  const hash = "a".repeat(64);
  const actorId = crypto.randomUUID();
  const identity = {
    schemaVersion: 2,
    scope: { edition: "default", mediaId: media.id, rootMediaId: media.id },
    assessment: { id: crypto.randomUUID(), hash },
    source: { releaseId: release.id, candidateDigest: hash },
    proof: {
      kind: "automatic",
      basis: "title_year",
      references: [],
      evidenceHash: hash,
    },
    canonical: {
      kind: "movie",
      mediaId: media.id,
      mediaVersion: 0,
      catalogDigest: hash,
    },
    coverage: [media.id],
    sponsorRequestId: crypto.randomUUID(),
    sponsorAuthority: { userId: actorId, actorId, serverMachineId: "server" },
    birthEpoch: 0,
  };
  const attempt = await db.acquisitionAttempt.create({
    data: {
      operationId: operation.id,
      releaseId: release.id,
      sponsorRequestId: identity.sponsorRequestId,
      mediaIds: [media.id],
      generations: { [media.id]: 0 },
      state: input.filePlan === null ? "downloading" : "validating",
      identityEvidence: identity,
      ...(input.filePlan === null ? {} : { filePlan: input.filePlan }),
      reservations: { create: { mediaId: media.id, generation: 0 } },
    },
  });
  return { mediaId: media.id, attemptId: attempt.id, identity };
}

function stored(id: string) {
  return cluster.database.acquisitionAttempt.findUniqueOrThrow({
    where: { id },
    include: { reservations: true },
  });
}

async function availability(mediaId: string) {
  const intent = await cluster.database.mediaIntent.findUniqueOrThrow({
    where: { mediaId_edition: { mediaId, edition: "default" } },
  });
  return intent.availability;
}
