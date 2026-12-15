import type { Database } from "#infrastructure/database.ts";
import { PrismaMediaApplication } from "#infrastructure/media-service.ts";
import { grantTestRequesterAccess } from "#testing/authority.ts";
import { movieRequestV3 } from "#testing/system/movie-request-v3.ts";
import { DefaultCommandV2Schema } from "#shared/editions/commands.ts";

export async function holdMediaItemLock(db: Database, mediaId: string) {
  const held = Promise.withResolvers<undefined>();
  const release = Promise.withResolvers<undefined>();
  const blocker = db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "MediaItem" WHERE id = ${mediaId} FOR UPDATE`;
    held.resolve(undefined);
    await release.promise;
  });
  await held.promise;
  return async () => {
    release.resolve(undefined);
    await blocker;
  };
}

export async function defaultMovieRequestV3(
  f: Awaited<ReturnType<typeof commandFixture>>,
  subjectUserId = f.actor.id,
) {
  const context = await f.service.getMovieEditionContext(
    f.actor,
    f.media.id,
    subjectUserId,
  );
  return movieRequestV3(context, "default", []);
}

export async function commandFixture(
  db: Database,
  role: "owner" | "member" = "member",
) {
  const actor = await db.mediaUser.create({
    data: {
      plexAccountId: crypto.randomUUID(),
      displayName: "Command requester",
      role,
    },
  });
  await grantTestRequesterAccess(db, actor.id, "command-server");
  const media = await db.mediaItem.create({
    data: {
      kind: "movie",
      title: "Scoped command fixture",
      externalIds: { plexSectionId: "1" },
    },
  });
  const service = new PrismaMediaApplication(db, {
    keepDays: 30,
    serverMachineId: "command-server",
    visibilitySections: { movie: "1", series: "2" },
  });
  async function command(
    action: unknown,
    expected?: { mediaVersion: number; targetVersion: number | null },
  ) {
    const context =
      expected === undefined
        ? await service.getDefaultCommandContext(actor, media.id)
        : null;
    return DefaultCommandV2Schema.parse({
      schemaVersion: 2,
      scope: { mediaId: media.id, edition: "default" },
      expected: expected ?? context?.expected,
      command: action,
    });
  }
  return { actor, media, service, command };
}
