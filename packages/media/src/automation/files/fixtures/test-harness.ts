import { rm, writeFile } from "node:fs/promises";
import nodePath from "node:path";
import { afterAll, beforeAll, expect } from "vitest";
import type { Database } from "#infrastructure/database.ts";
import { lockDefaultScopes } from "#infrastructure/editions/locks.ts";
import { targetWhere } from "#infrastructure/editions/targets.ts";
import { defaultScope } from "#shared/editions/scope.ts";
import { startMediaTestPostgres } from "#testing/postgres.ts";
import { createMediaFileActivities } from "#automation/files/activities.ts";
import { FilePlanSchema, type FileContext } from "#automation/files/types.ts";

export function filePostgresTestHarness() {
  let cluster: Awaited<ReturnType<typeof startMediaTestPostgres>> | undefined;
  const directories: string[] = [];
  beforeAll(async () => {
    cluster = await startMediaTestPostgres();
  }, 60_000);
  afterAll(async () => {
    if (cluster !== undefined) await cluster.close();
    for (const directory of directories)
      await rm(directory, { recursive: true, force: true });
  });
  return {
    get database() {
      if (cluster === undefined)
        throw new Error("File test Postgres cluster not initialized");
      return cluster.database;
    },
    trackDirectory: (directory: string) => {
      directories.push(directory);
    },
  };
}

async function loadAttemptPlan(db: Database, attemptId: string) {
  const attempt = await db.acquisitionAttempt.findUniqueOrThrow({
    where: { id: attemptId },
  });
  return { attempt, plan: FilePlanSchema.parse(attempt.filePlan) };
}

export async function stageFixtureAttempt(
  context: FileContext,
  db: Database,
  acquired: {
    attempt: { id: string };
    input: { attemptId: string; operationId: string };
  },
  label = "Fixture",
) {
  const activities = createMediaFileActivities(context);
  expect(await activities.inspectAndStageMedia(acquired.input)).toEqual({
    status: "staged",
  });
  const { attempt, plan } = await loadAttemptPlan(db, acquired.attempt.id);
  const entry = plan[0];
  if (entry === undefined) throw new Error(`${label} plan missing`);
  return { activities, attempt, entry };
}

export async function stageAndPromotePlan(
  context: FileContext,
  db: Database,
  acquired: {
    attempt: { id: string };
    input: { attemptId: string; operationId: string };
  },
) {
  const activities = createMediaFileActivities(context);
  expect(await activities.inspectAndStageMedia(acquired.input)).toEqual({
    status: "staged",
  });
  expect(await activities.promoteMediaFiles(acquired.input)).toEqual({
    status: "published",
  });
  const { attempt, plan } = await loadAttemptPlan(db, acquired.attempt.id);
  return { activities, attempt, plan };
}

export async function createSecondEpisodeWithIntent(
  db: Database,
  f: {
    media: { parentId: string | null };
    profile: { id: string };
    user: { id: string };
    request: { id: string };
  },
  options: {
    seriesId?: string;
    title?: string;
    linkSponsorRequest?: boolean;
  } = {},
) {
  const seriesId = options.seriesId ?? f.media.parentId;
  if (seriesId === null) throw new Error("Episode fixture has no series");
  const second = await db.mediaItem.create({
    data: {
      kind: "episode",
      parentId: seriesId,
      title: options.title ?? "Second Episode",
      seasonNumber: 1,
      episodeNumber: 2,
    },
  });
  await db.$transaction(async (tx) => {
    await lockDefaultScopes(tx, [defaultScope(second.id)], {
      createMissing: true,
    });
    await tx.mediaIntent.update({
      where: targetWhere(defaultScope(second.id)),
      data: {
        profileId: f.profile.id,
        automationEpoch: 0,
        desiredPresence: true,
        monitoring: true,
      },
    });
    await tx.mediaRequest.create({
      data: {
        mediaId: second.id,
        userId: f.user.id,
        ...(options.linkSponsorRequest === false
          ? {}
          : { sponsorRequestId: f.request.id }),
      },
    });
  });
  return second;
}

export async function writeTwoEpisodePackDownload(
  db: Database,
  f: { roots: { downloads: string } },
  acquired: { attempt: { torrentId: string | null }; content: string },
  names: readonly string[],
) {
  for (const name of names)
    await writeFile(nodePath.join(f.roots.downloads, name), acquired.content);
  await db.torrent.update({
    where: { id: acquired.attempt.torrentId ?? "" },
    data: {
      observation: {
        torrent: { progress: 1, save_path: f.roots.downloads },
        files: names.map((name) => ({
          name,
          size: Buffer.byteLength(acquired.content),
          progress: 1,
        })),
      },
    },
  });
}

export function overrideVideoDimensions(
  context: FileContext,
  width: number,
  height: number,
) {
  const inspect = context.inspect;
  if (inspect === undefined) throw new Error("Inspector missing");
  context.inspect = async (filePath) => {
    const probe = await inspect(filePath);
    return {
      ...probe,
      streams: probe.streams.map((stream) =>
        stream.codec_type === "video" ? { ...stream, width, height } : stream,
      ),
    };
  };
}

export async function prepareOwnerRemovalOverride(
  db: Database,
  f: { user: { id: string }; media: { id: string } },
  entry: { assetId: string; checksum: string },
) {
  await db.mediaUser.update({
    where: { id: f.user.id },
    data: { role: "owner" },
  });
  const media = await db.mediaItem.update({
    where: { id: f.media.id },
    data: { version: { increment: 1 } },
  });
  const intent = await db.mediaIntent.update({
    where: targetWhere(defaultScope(media.id)),
    data: { desiredPresence: false, generation: 1 },
  });
  return {
    media,
    intent,
    ownerOverride: {
      ownerId: f.user.id,
      media: [
        {
          id: media.id,
          title: media.title,
          version: media.version,
          generation: intent.generation,
        },
      ],
      assets: [
        {
          id: entry.assetId,
          version: 0,
          checksum: entry.checksum,
        },
      ],
    },
  };
}

export async function createRestoreOperation(db: Database, mediaId: string) {
  const intent = await db.mediaIntent.update({
    where: targetWhere(defaultScope(mediaId)),
    data: { generation: { increment: 1 } },
  });
  const operation = await db.operation.create({
    data: {
      kind: "restore_media",
      payload: { mediaId, generation: intent.generation },
    },
  });
  return { intent, operation };
}
