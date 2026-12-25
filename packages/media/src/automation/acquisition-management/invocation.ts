import type { MediaAutomationContext } from "#automation/context.ts";
import { DefaultAcquisitionIdentitySchema } from "#shared/acquisition/library-management.ts";
import { effectiveRequestWhere } from "#infrastructure/request-claims.ts";
import { MediaError } from "#application/errors.ts";
import type { PlexExecution } from "#shared/plex-events/contract.ts";
import { managedSponsorActor } from "#infrastructure/acquisition-identity/sponsor.ts";

/** Capture once before the first await. Never mutate a cached worker context or replace a caller's allowance. */
export async function acquisitionInvocation(
  initial: MediaAutomationContext,
  target: { mediaId: string } | { attemptId: string },
) {
  if (initial.libraryManagement !== undefined) {
    initial.plexBindingExecution().signal.throwIfAborted();
    return initial;
  }
  const execution = initial.plexBindingExecution();
  execution.signal.throwIfAborted();
  const attempt =
    "attemptId" in target
      ? await initial.db.acquisitionAttempt.findUniqueOrThrow({
          where: { id: target.attemptId },
          select: { mediaIds: true, identityEvidence: true },
        })
      : null;
  const mediaIds = "mediaId" in target ? [target.mediaId] : attempt?.mediaIds;
  if (mediaIds === undefined)
    throw new Error("Acquisition invocation lost its target");
  const episode = await initial.db.mediaItem.findFirst({
    where: { id: { in: mediaIds }, kind: "episode" },
    select: { id: true },
  });
  const context = { ...initial, plexBindingExecution: () => execution };
  const access = episode === null ? null : await initial.plexAccess("show");
  execution.signal.throwIfAborted();
  // Nobody need be using Media when a release turns up, so ask Plex again here.
  await refreshPersonalAccess(context, {
    target,
    mediaIds,
    attempt,
    execution,
  });
  execution.signal.throwIfAborted();
  if (access === null) return context;
  return {
    ...context,
    libraryManagement: {
      access,
    },
  };
}

async function refreshPersonalAccess(
  context: MediaAutomationContext,
  input: {
    target: { mediaId: string } | { attemptId: string };
    mediaIds: string[];
    attempt: { identityEvidence: unknown } | null;
    execution: PlexExecution;
  },
) {
  const reservation =
    "mediaId" in input.target
      ? await context.db.acquisitionReservation.findUnique({
          where: {
            mediaId_edition: {
              mediaId: input.target.mediaId,
              edition: "default",
            },
          },
          select: { attempt: { select: { identityEvidence: true } } },
        })
      : null;
  const retained = input.attempt ?? reservation?.attempt;
  const identity =
    retained?.identityEvidence == null
      ? null
      : DefaultAcquisitionIdentitySchema.parse(retained.identityEvidence);
  if (identity !== null && identity.schemaVersion !== 1) return;
  const requests =
    identity === null
      ? await context.db.mediaRequest.findMany({
          where: { mediaId: { in: input.mediaIds }, ...effectiveRequestWhere },
          select: {
            id: true,
            userId: true,
            sponsorRequestId: true,
            user: { select: { plexIdentity: { select: { kind: true } } } },
          },
          take: 101,
        })
      : [];
  if (requests.length > 100)
    throw new MediaError(
      "acquisition_sponsor_unproven",
      "Requester refresh exceeds the bounded acquisition scope",
      409,
    );
  const sponsors =
    identity === null
      ? await Promise.all(
          requests.map(async (request) => {
            const actorId =
              request.user.plexIdentity?.kind === "managed"
                ? await managedSponsorActor(context.db, request)
                : request.userId;
            if (actorId === null)
              throw new MediaError(
                "plex_library_access_required",
                "Managed requester has no recorded owner coordinator",
                403,
              );
            return { userId: request.userId, actorId };
          }),
        )
      : [identity.sponsorAuthority];
  await context.refreshRequesterAccess(sponsors, input.execution);
}
