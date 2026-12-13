import type { Operation } from "#generated/prisma/client.ts";
import type { MovieInterventionNoticeV4 } from "#shared/movie-editions/intervention/v4.ts";
import {
  automaticCommand,
  needsOwnerReview,
} from "#automation/notifications/intervention-policy.ts";
import { identityHash } from "#infrastructure/acquisition-identity/snapshot.ts";
import { readMovieRetryDispatchV4 } from "#automation/movie-editions/retry/dispatch.ts";

export function movieInterventionPolicy(
  operation: Operation,
  notice: Pick<
    MovieInterventionNoticeV4,
    "source" | "recoveryEpoch" | "failure" | "attemptId"
  >,
) {
  const retry = readMovieRetryDispatchV4(operation, notice.source);
  const automatic =
    retry === null
      ? automaticCommand(operation)
      : retry.capture.mode === "automatic";
  if (
    automatic &&
    !needsOwnerReview(notice.failure.status, notice.failure.reason)
  )
    return null;
  if (
    operation.kind !== "reconcile_movie_edition_v4" ||
    retry?.capture.mode === "manual"
  )
    return { automatic, reconciliationKey: undefined };
  // Before renewal the failed command has no attempt of its own. Use its
  // selected attempt for deduplication only, never as proof of coordination.
  const attemptId =
    notice.attemptId ??
    (retry?.kind === "plex_committed"
      ? retry.capture.originalInput.attemptId
      : retry?.capture.attemptId);
  return {
    automatic,
    reconciliationKey: identityHash({
      scope: notice.source.scope,
      generation: notice.source.generation,
      recoveryEpoch: notice.recoveryEpoch,
      failure: notice.failure,
      ...(attemptId === undefined ? {} : { attemptId }),
    }),
  };
}

export function interventionKey(
  payload: MovieInterventionNoticeV4,
  reconciliationKey: string | undefined,
) {
  return reconciliationKey === undefined
    ? `movie-intervention-v4:${payload.source.operationId}:${payload.recipient.kind}:${payload.recipient.userId}`
    : `movie-reconciliation-intervention-v4:${reconciliationKey}:${identityHash(payload.recipient)}`;
}
