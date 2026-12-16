import { expect } from "vitest";
import type { Database } from "#infrastructure/database.ts";
import type { movieFilesV4Fixture } from "#testing/movie-files-v4.ts";
import { promoteMovieV4 } from "./publication.ts";

type MovieFilesV4Fixture = Awaited<ReturnType<typeof movieFilesV4Fixture>>;

export async function cancelMovieEditionFixtureRequest(
  db: Database,
  f: MovieFilesV4Fixture,
) {
  const user = await db.mediaUser.findUniqueOrThrow({
    where: { id: f.result.subjectUserId },
  });
  await f.commands.cancelMovieEditionRequest(
    { ...user, role: "member" },
    crypto.randomUUID(),
    {
      schemaVersion: 3,
      action: "cancel_request",
      subjectUserId: user.id,
      scope: f.input.scope,
      requestId: f.result.requestId,
      expected: {
        targetVersion: f.result.applied.targetVersion,
        requestVersion: f.result.applied.requestVersion,
        choiceRevision: f.result.applied.choiceRevision,
      },
    },
  );
}

export async function crashMoviePromotionAtCheckpoint(
  db: Database,
  f: MovieFilesV4Fixture,
  crash: string,
) {
  f.files.context.checkpoint = (phase) =>
    phase === crash
      ? Promise.reject(new Error("crash fixture"))
      : Promise.resolve();
  await expect(promoteMovieV4(f.files.context, f.input)).rejects.toThrow(
    "crash fixture",
  );
  return db.mediaPublicationTransition.findUniqueOrThrow({
    where: { attemptId: f.attempt.id },
  });
}
