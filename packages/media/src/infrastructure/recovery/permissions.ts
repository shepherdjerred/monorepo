import type { Prisma } from "#generated/prisma/client.ts";
import type { Database } from "#infrastructure/database.ts";
import type { MediaActor } from "#application/auth.ts";
import { authorizeRequester } from "#infrastructure/requester-authorization.ts";
import {
  isRecoveryScopeV2,
  respondentMediaIds,
  type RecoveryScope,
} from "#shared/recovery.ts";
import { MediaError } from "#application/errors.ts";

export async function currentRecoveryOwner(
  db: Prisma.TransactionClient,
  actor: MediaActor,
) {
  const user = await db.mediaUser.findUniqueOrThrow({
    where: { id: actor.id },
  });
  if (user.role !== "owner" || user.restricted)
    throw new MediaError(
      "owner_required",
      "A current unrestricted owner must review recovery",
      403,
    );
}

export async function assertRecoveryRespondent(
  db: Prisma.TransactionClient,
  input: {
    scope: RecoveryScope;
    machineId: string;
    actor: MediaActor;
    subjectUserId: string;
  },
) {
  const { scope, actor, subjectUserId, machineId } = input;
  const expected = scope.users.find((user) => user.id === subjectUserId);
  const mapping = await db.plexIdentityMapping.findUnique({
    where: { userId: subjectUserId },
  });
  const ids = respondentMediaIds(scope, subjectUserId);
  const proxy = subjectUserId !== actor.id;
  if (
    expected === undefined ||
    mapping === null ||
    ids.length === 0 ||
    (proxy
      ? !isRecoveryScopeV2(scope) ||
        mapping.kind !== "managed" ||
        mapping.homeUserId === null
      : mapping.kind !== "account" ||
        mapping.homeUserId !== null ||
        mapping.plexRestricted)
  ) {
    throw new MediaError(
      "recovery_respondent_forbidden",
      "Independent accounts must respond themselves; only an exact managed identity permits an owner declaration",
      403,
    );
  }
  let currentActor: MediaActor | undefined;
  for (const mediaId of ids) {
    const media = scope.media.find((item) => item.id === mediaId);
    if (
      media?.sectionId === undefined ||
      media.sectionId === null ||
      (media.kind !== "movie" && media.kind !== "episode")
    )
      throw new MediaError(
        "recovery_scope_protected",
        "Refresh exact library identity and prepare a new review",
        409,
      );
    currentActor = await authorizeRequester(db, actor, subjectUserId, {
      kind: media.kind,
      serverMachineId: machineId,
      sectionId: media.sectionId,
    });
  }
  if (currentActor === undefined)
    throw new Error("Respondent has no applicable reviewed media");
  return {
    mode: proxy ? ("managed_owner" as const) : ("self" as const),
    actorId: currentActor.id,
    actorVersion: currentActor.version,
    subjectUserId,
    mappingVersion: mapping.version,
  };
}

export async function refreshStaleManagedIdentities(
  db: Database,
  actor: MediaActor,
  refreshManaged:
    | ((actor: MediaActor, userId: string) => Promise<void>)
    | undefined,
  overflowError: () => Error,
) {
  if (refreshManaged === undefined) return;
  const rows = await db.plexIdentityMapping.findMany({
    where: {
      kind: "managed",
      OR: [
        { verifiedAt: null },
        { verifiedAt: { lt: new Date(Date.now() - 300_000) } },
        { verifiedAt: { gt: new Date() } },
      ],
    },
    select: { userId: true },
    orderBy: { userId: "asc" },
    take: 101,
  });
  if (rows.length > 100) throw overflowError();
  for (const row of rows) await refreshManaged(actor, row.userId);
}

export async function recordRecoveryReviewResponse(
  tx: Prisma.TransactionClient,
  input: {
    reviewId: string;
    reviewVersion: number;
    subjectUserId: string;
    actorId: string;
    response: Prisma.InputJsonObject;
  },
) {
  await tx.recoveryResponse.create({
    data: {
      reviewId: input.reviewId,
      userId: input.subjectUserId,
      actorId: input.actorId,
      response: input.response,
    },
  });
  await tx.recoveryReview.update({
    where: { id: input.reviewId },
    data: { version: { increment: 1 } },
  });
  return {
    recoveryReviewId: input.reviewId,
    status: "completed" as const,
    version: input.reviewVersion + 1,
  };
}
