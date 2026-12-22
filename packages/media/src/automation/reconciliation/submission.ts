import {
  assertActiveRuntime,
  lockRuntimeAuthority,
} from "#infrastructure/runtime/authority.ts";
import { z } from "zod";
import {
  type AcquisitionAccess,
  assertLegacySubmissionSponsor,
} from "#infrastructure/acquisition-identity/sponsor.ts";
import { MediaError } from "#application/errors.ts";
import { type AcquisitionAttempt, Prisma } from "#generated/prisma/client.ts";
import type { MediaAutomationContext } from "#automation/context.ts";
import { lockAcquisitionMedia } from "#infrastructure/acquisition-identity/locks.ts";
import { assertNoPendingSeriesPackPublicationV1 } from "#infrastructure/acquisition-identity/series-pack/publication/fence.ts";
import { assertAttemptIdentity } from "#infrastructure/acquisition-identity/authority.ts";
import { managedSeriesIdentity } from "#shared/acquisition/library-management.ts";
import {
  effectiveRequestWhere,
  lockEffectiveRequests,
} from "#infrastructure/request-claims.ts";

/** No automatic transaction retry: the enclosed qBit mutation may have happened. */
export async function authorizedSubmission(
  context: MediaAutomationContext,
  attempt: AcquisitionAttempt,
  effect: (signal: AbortSignal) => Promise<void>,
): Promise<boolean> {
  const execution =
    context.libraryManagement === undefined
      ? undefined
      : context.plexBindingExecution();
  execution?.signal.throwIfAborted();
  return context.db.$transaction(
    async (tx) => {
      await lockAcquisitionMedia(tx, attempt.mediaIds);
      await assertNoPendingSeriesPackPublicationV1(tx, {
        mediaIds: attempt.mediaIds,
      });
      await lockEffectiveRequests(tx, attempt.mediaIds);
      if (!(await lockRuntimeAuthority(tx, attempt.recoveryEpoch)))
        return false;
      await tx.$queryRaw`SELECT id FROM "MediaRuntimeState" WHERE id = 'singleton' FOR SHARE`;
      const runtime = await tx.mediaRuntimeState.findUniqueOrThrow({
        where: { id: "singleton" },
      });
      const current = await tx.acquisitionAttempt.findUniqueOrThrow({
        where: { id: attempt.id },
      });
      if (
        !(await submissionIdentityAuthorized(tx, current, {
          serverMachineId: context.serverMachineId,
          libraryManagement: context.libraryManagement,
        }))
      )
        return false;
      if (
        current.edition !== "default" ||
        runtime.mode !== "active" ||
        runtime.recoveryEpoch !== attempt.recoveryEpoch ||
        current.state !== "submitting" ||
        current.coordinatorOperationId !== attempt.coordinatorOperationId
      )
        return false;
      const generations = z
        .record(z.string(), z.number().int())
        .parse(current.generations);
      const snapshot = z
        .object({ profileId: z.string(), profileVersion: z.number().int() })
        .parse(current.failure);
      await tx.$queryRaw(
        Prisma.sql`SELECT id FROM "QualityProfile" WHERE id = ${snapshot.profileId} FOR SHARE`,
      );
      const profile = await tx.qualityProfile.findUnique({
        where: { id: snapshot.profileId },
      });
      if (profile?.version !== snapshot.profileVersion) return false;
      const intents = await tx.mediaIntent.findMany({
        where: { edition: "default", mediaId: { in: attempt.mediaIds } },
      });
      if (
        intents.length !== attempt.mediaIds.length ||
        intents.some(
          (intent) =>
            !intent.desiredPresence ||
            intent.automationEpoch !== attempt.recoveryEpoch ||
            !intent.monitoring ||
            intent.intentionallyRemovedAt !== null ||
            intent.generation !== generations[intent.mediaId] ||
            intent.profileId !== snapshot.profileId,
        )
      )
        return false;
      const claims = await tx.mediaRequest.findMany({
        where: { mediaId: { in: attempt.mediaIds }, ...effectiveRequestWhere },
        distinct: ["mediaId"],
        select: { mediaId: true },
      });
      if (
        (managedSeriesIdentity(current.identityEvidence) === null &&
          claims.length !== attempt.mediaIds.length) ||
        !(await context.gates.acquisition())
      )
        return false;
      if (execution !== undefined) await assertActiveRuntime(tx);
      const signal =
        execution === undefined
          ? AbortSignal.timeout(10_000)
          : AbortSignal.any([execution.signal, AbortSignal.timeout(10_000)]);
      signal.throwIfAborted();
      await effect(signal);
      execution?.signal.throwIfAborted();
      return true;
    },
    { timeout: 20_000 },
  );
}

async function submissionIdentityAuthorized(
  tx: Prisma.TransactionClient,
  attempt: AcquisitionAttempt,
  access: AcquisitionAccess,
) {
  try {
    await assertAttemptIdentity(tx, attempt, access);
    await assertLegacySubmissionSponsor(tx, attempt, access);
    return true;
  } catch (error) {
    if (
      error instanceof MediaError &&
      (error.code === "acquisition_sponsor_changed" ||
        error.code === "library_management_unconfirmed" ||
        error.code.startsWith("edition_"))
    )
      return false;
    throw error;
  }
}
