import type { MediaAutomationContext } from "#automation/context.ts";
import type { PlexBindingExecution } from "#shared/plex-binding/activities.ts";
import {
  MovieAttemptOperationV4Schema,
  type MovieAttemptOperationV4,
} from "#shared/movie-editions/lifecycle/automation-v4.ts";
import { readMovieRollbackPlexV1 } from "#infrastructure/movie-editions/rollback/records.ts";
import { captureMovieRollbackPlexExpectedV1 } from "#infrastructure/movie-editions/rollback/plex-expected.ts";
import { commitMovieRollbackPlexV1 } from "#infrastructure/movie-editions/rollback/plex-commit.ts";
import type { MovieRollbackHandoffExecutionV1 } from "#infrastructure/movie-editions/rollback/retry/handoff-execution.ts";
import {
  createMoviePlexExecutionContext,
  runMovieServingPlexVerification,
  classifyMoviePlexVerificationError,
} from "./plex-shared.ts";

/** Only fresh verification of A's exact original ratingKey/Part can make it
 * available; a physical inverse alone cannot restore serving authority. */
export async function verifyRolledBackMoviePlexV4(
  base: MediaAutomationContext,
  raw: MovieAttemptOperationV4,
  execution: PlexBindingExecution,
  takeover?: MovieRollbackHandoffExecutionV1,
): Promise<{
  status: "available" | "waiting" | "blocked" | "obsolete";
  reason: string | null;
}> {
  const { context, invocation } = createMoviePlexExecutionContext(
    base,
    execution,
  );
  const input = MovieAttemptOperationV4Schema.parse(raw);
  const request = { mode: "automatic_failed_plex" as const, source: input };
  const historical = await readMovieRollbackPlexV1(
    context.db,
    request,
    invocation.budget,
  );
  execution.assertActive();
  if (historical !== null) return { status: "available", reason: null };
  return await runMovieServingPlexVerification(context, {
    mediaId: input.scope.mediaId,
    execution,
    assertPreparedActive: true,
    checkGateBeforeCommit: true,
    prepare: (tx, access) =>
      captureMovieRollbackPlexExpectedV1(tx, {
        source: input,
        access,
        invocation,
        ...(takeover === undefined ? {} : { handoff: takeover }),
      }),
    commit: async (tx, { access, prepared, verified }) => {
      await commitMovieRollbackPlexV1(tx, {
        source: input,
        access,
        expected: prepared.expected,
        verified,
        invocation,
        ...(takeover === undefined ? {} : { handoff: takeover }),
      });
      verified.freshness.assertActive();
    },
    handleError: (error) =>
      Promise.resolve(classifyMoviePlexVerificationError(error)),
  });
}
