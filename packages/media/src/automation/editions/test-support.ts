import type { MediaActor } from "#application/auth.ts";
import type { Database } from "#infrastructure/database.ts";
import type { PrismaMediaApplication } from "#infrastructure/media-service.ts";

export async function revokeDefaultMovieEditionChoice(
  db: Database,
  app: PrismaMediaApplication,
  input: {
    user: Omit<MediaActor, "role">;
    mediaId: string;
    requestId?: string;
    targetVersion?: number;
  },
) {
  const { user, mediaId, requestId } = input;
  const request = await db.mediaRequest.findUniqueOrThrow({
    where:
      requestId === undefined
        ? {
            userId_mediaId_edition: {
              userId: user.id,
              mediaId,
              edition: "default",
            },
          }
        : { id: requestId },
  });
  let targetVersion = input.targetVersion;
  if (targetVersion === undefined) {
    const target = await db.mediaIntent.findUniqueOrThrow({
      where: { mediaId_edition: { mediaId, edition: "default" } },
    });
    targetVersion = target.version;
  }
  await app.revokeMovieEditionChoice(
    { ...user, role: "member" },
    crypto.randomUUID(),
    {
      schemaVersion: 3,
      action: "revoke_choice",
      subjectUserId: user.id,
      scope: { rootMediaId: mediaId, mediaId, edition: "default" },
      requestId: request.id,
      expected: {
        targetVersion,
        requestVersion: request.version,
        choiceRevision: request.movieEditionChoiceRevision,
      },
    },
  );
}
