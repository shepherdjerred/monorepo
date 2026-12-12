import type { MediaActor } from "#application/auth.ts";
import type { Database } from "#infrastructure/database.ts";
import { LEAVING_SOON_ATTEMPT_KIND } from "#automation/retention/collection/attempt.ts";
import { OperationListSchema } from "#shared/api.ts";

export async function readOperationActivity(db: Database, actor: MediaActor) {
  const select = {
    id: true,
    kind: true,
    targetId: true,
    status: true,
    createdAt: true,
    updatedAt: true,
  } as const;
  const unresolved = {
    kind: LEAVING_SOON_ATTEMPT_KIND,
    status: "reconciling",
  } as const;
  const owner = actor.role === "owner";
  const pending = owner
    ? await db.operation.findMany({
        where: unresolved,
        orderBy: { updatedAt: "desc" },
        take: 100,
        select,
      })
    : [];
  const recent =
    pending.length < 100
      ? await db.operation.findMany({
          where: owner ? { NOT: unresolved } : { userId: actor.id },
          orderBy: { updatedAt: "desc" },
          take: 100 - pending.length,
          select,
        })
      : [];
  const operations = [...pending, ...recent];
  const mediaTargets = operations.filter((operation) =>
    [
      "reconcile_media",
      "acquire_release",
      "restore_media",
      "retain_media",
      "acquire_subtitles",
      "refresh_catalog",
      "expand_catalog_requests",
    ].includes(operation.kind),
  );
  const media = await db.mediaItem.findMany({
    where: {
      id: {
        in: mediaTargets.flatMap((operation) =>
          operation.targetId === null ? [] : [operation.targetId],
        ),
      },
    },
    select: { id: true },
  });
  const ids = new Set(media.map((item) => item.id));
  return OperationListSchema.parse(
    operations.map((operation) => ({
      ...operation,
      mediaId:
        mediaTargets.includes(operation) &&
        operation.targetId !== null &&
        ids.has(operation.targetId)
          ? operation.targetId
          : null,
    })),
  );
}
