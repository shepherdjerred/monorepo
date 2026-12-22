import { afterAll, beforeAll, expect, test } from "vitest";
import type { MediaActor } from "#application/auth.ts";
import { MediaError } from "#application/errors.ts";
import { startMediaTestPostgres } from "#testing/postgres.ts";
import { replaceMediaSubtitle } from "./subtitle-replace.ts";

let cluster: Awaited<ReturnType<typeof startMediaTestPostgres>>;

beforeAll(async () => {
  cluster = await startMediaTestPostgres();
});

afterAll(async () => {
  if (cluster !== undefined) await cluster.close();
});

async function seedPublishedMovie() {
  const db = cluster.database;
  await db.mediaRuntimeState.upsert({
    where: { id: "singleton" },
    create: { id: "singleton", mode: "active", recoveryEpoch: 1 },
    update: { mode: "active", recoveryEpoch: 1 },
  });
  const owner = await db.mediaUser.create({
    data: {
      plexAccountId: `owner-${crypto.randomUUID()}`,
      displayName: "Owner",
      role: "owner",
    },
  });
  const member = await db.mediaUser.create({
    data: {
      plexAccountId: `member-${crypto.randomUUID()}`,
      displayName: "Member",
      role: "member",
    },
  });
  const media = await db.mediaItem.create({
    data: {
      kind: "movie",
      tmdbId: Math.floor(Math.random() * 1_000_000) + 1000,
      title: "Arrival",
      year: 2016,
      availability: "available",
      intents: {
        create: {
          edition: "default",
          desiredPresence: true,
          automationEpoch: 1,
          generation: 1,
        },
      },
    },
  });
  const asset = await db.libraryAsset.create({
    data: {
      path: `/data/movies/Arrival (2016)/Arrival (2016)-${crypto.randomUUID()}.mkv`,
      sizeBytes: 1024n,
      checksum: "a".repeat(64),
      properties: {},
      owned: true,
      ownershipEpoch: 1,
      state: "published",
      coverage: {
        create: { mediaId: media.id, current: true },
      },
    },
  });
  const subtitle = await db.subtitleAsset.create({
    data: {
      assetId: asset.id,
      language: "en",
      providerId: "opensubtitles",
      provenance: { format: "srt" },
      matchingEvidence: {},
      path: `${asset.path}.en.srt`,
      state: "installed",
      ownershipEpoch: 1,
      qualityStatus: "accepted",
      storageKind: "sidecar",
      checksum: "b".repeat(64),
      videoChecksum: asset.checksum,
      videoVersion: asset.version,
      forced: false,
    },
  });
  const ownerActor: MediaActor = {
    id: owner.id,
    plexAccountId: owner.plexAccountId,
    displayName: owner.displayName,
    role: "owner",
    restricted: false,
    version: owner.version,
  };
  const memberActor: MediaActor = {
    id: member.id,
    plexAccountId: member.plexAccountId,
    displayName: member.displayName,
    role: "member",
    restricted: false,
    version: member.version,
  };
  return { db, media, asset, subtitle, ownerActor, memberActor };
}

test("replaceMediaSubtitle atomically supersedes active sidecar and enqueues acquire_subtitles", async () => {
  const { db, media, asset, subtitle, ownerActor, memberActor } =
    await seedPublishedMovie();

  await expect(
    replaceMediaSubtitle(db, memberActor, {
      mediaId: media.id,
      request: { language: "en", forced: false },
    }),
  ).rejects.toThrow(MediaError);

  const key = crypto.randomUUID();
  const result = await replaceMediaSubtitle(db, ownerActor, {
    mediaId: media.id,
    request: {
      language: "en",
      forced: false,
      provider: "subf2m",
      reason: "out of sync",
    },
    idempotencyKey: key,
  });
  expect(result).toMatchObject({
    ok: true,
    mediaId: media.id,
    assetId: asset.id,
    language: "en",
    forced: false,
    supersededCount: 1,
    enqueued: true,
  });

  const updated = await db.subtitleAsset.findUniqueOrThrow({
    where: { id: subtitle.id },
  });
  expect(updated.state).toBe("replaced");
  expect(updated.version).toBe(subtitle.version + 1);

  const outbox = await db.outboxCommand.findUniqueOrThrow({
    where: { operationId: result.operationId },
  });
  expect(outbox.kind).toBe("acquire_subtitles");

  const replayed = await replaceMediaSubtitle(db, ownerActor, {
    mediaId: media.id,
    request: { language: "en", forced: false },
    idempotencyKey: key,
  });
  expect(replayed.operationId).toBe(result.operationId);
  expect(replayed.supersededCount).toBe(0);
});
