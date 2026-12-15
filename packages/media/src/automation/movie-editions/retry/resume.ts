import type { AcquisitionAttempt, Prisma } from "#generated/prisma/client.ts";
import type { MediaAutomationContext } from "#automation/context.ts";
import type { MovieOperationV4 } from "#shared/movie-editions/lifecycle/automation-v4.ts";
import type { MovieNetworkActivitiesV4 } from "#shared/movie-editions/lifecycle/activities-v4.ts";
import type { PlexBindingExecution } from "#shared/plex-binding/activities.ts";
import type { PublicationAuthorityReadBudget } from "#infrastructure/publication-proof/read-budget.ts";
import { readRuntimeProof } from "#infrastructure/handoff/runtime-proof.ts";
import { plexBindingFreshness } from "#infrastructure/plex-binding/freshness.ts";
import { networkMovieAccess } from "#automation/editions/access.ts";
import {
  requireMovieChoiceAccess,
  type MovieChoiceAccess,
} from "#infrastructure/movie-editions/access.ts";
import type { MovieChoiceFreshness } from "#infrastructure/movie-editions/freshness.ts";
import { identityHash } from "#infrastructure/acquisition-identity/snapshot.ts";
import { MediaError } from "#application/errors.ts";
import { readMovieAttemptIdentityV4 } from "#infrastructure/movie-editions/lifecycle/attempt-identity.ts";
import { validMovieAttemptV4 } from "#automation/movie-editions/submission.ts";
import { refreshMovieAttemptRequesterAccessV4 } from "#automation/movie-editions/requester-access.ts";

export async function captureMovieRetryRenewalFreshness(
  tx: Prisma.TransactionClient,
  context: MediaAutomationContext,
  input: {
    mediaId: string;
    access: MovieChoiceAccess;
    execution: PlexBindingExecution;
    authority: MovieChoiceFreshness;
  },
) {
  const writer = await readRuntimeProof(tx);
  const freshness = plexBindingFreshness({
    observed: input.execution.observed,
    expiresAtMs: Math.min(
      input.execution.expiresAtMs,
      writer.expiresAt.getTime(),
      input.authority.expiresAtMs,
    ),
    guards: [input.execution, input.authority],
  });
  const configured = requireMovieChoiceAccess(
    (await networkMovieAccess(context, [input.mediaId])) ?? {},
  );
  freshness.assertActive();
  if (identityHash(configured) !== identityHash(input.access))
    throw new MediaError(
      "plex_scope_unconfigured",
      "Movie retry configured library changed",
      409,
    );
  return freshness;
}

export async function resumeMovieAttempt(
  context: MediaAutomationContext,
  input: MovieOperationV4,
  existing: AcquisitionAttempt,
  budget?: PublicationAuthorityReadBudget,
): ReturnType<MovieNetworkActivitiesV4["reconcileMovieIntentV4"]> {
  await readMovieAttemptIdentityV4(
    context.db,
    existing,
    input.scope,
    budget ?? context.movieManagement?.budget,
  );
  if (existing.coordinatorOperationId !== input.operationId)
    return {
      status: "obsolete",
      attemptId: null,
      reason: "coordinator_changed",
    };
  if (["imported", "completed"].includes(existing.state))
    return {
      status: "acquire",
      attemptId: existing.id,
      reason: "resume_committed_publication",
    };
  if (["cancelled", "failed", "obsolete"].includes(existing.state))
    return { status: "obsolete", attemptId: null, reason: "attempt_terminal" };
  if (["submitting", "submission_unknown"].includes(existing.state))
    return { status: "acquire", attemptId: existing.id, reason: null };
  await refreshMovieAttemptRequesterAccessV4(context, input.scope, existing);
  if (
    await validMovieAttemptV4(context, {
      schemaVersion: 4,
      operationId: input.operationId,
      attemptId: existing.id,
      scope: input.scope,
    })
  )
    return { status: "acquire", attemptId: existing.id, reason: null };
  return {
    status: existing.filePlan === null ? "obsolete" : "blocked",
    attemptId: null,
    reason:
      existing.filePlan === null
        ? "intent_changed"
        : "movie_publication_reconciliation_required",
  };
}
