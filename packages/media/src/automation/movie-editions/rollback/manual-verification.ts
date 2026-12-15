import type { MediaAutomationContext } from "#automation/context.ts";
import { z } from "zod";
import type { PlexBindingExecution } from "#shared/plex-binding/activities.ts";
import {
  MovieRollbackOperationV1Schema,
  type MovieRollbackOperationV1,
} from "#shared/movie-editions/rollback/operation.ts";
import { PlexBindingProtection } from "#infrastructure/plex-binding/errors.ts";
import { MediaError } from "#application/errors.ts";
import { readRequestedMovieRollbackCommandV1 } from "#infrastructure/movie-editions/rollback/manual/manual-command-records.ts";
import { readMovieRollbackPlexV1 } from "#infrastructure/movie-editions/rollback/records.ts";
import { captureRequestedMovieRollbackPlexExpectedV1 } from "#infrastructure/movie-editions/rollback/manual/manual-plex-expected.ts";
import { commitMovieRollbackPlexV1 } from "#infrastructure/movie-editions/rollback/plex-commit.ts";
import type { MovieRollbackHandoffExecutionV1 } from "#infrastructure/movie-editions/rollback/retry/handoff-execution.ts";
import {
  createMoviePlexExecutionContext,
  runMovieServingPlexVerification,
} from "./plex-shared.ts";

export async function verifyRequestedMovieRollbackV1(
  base: MediaAutomationContext,
  raw: MovieRollbackOperationV1,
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
  const input = MovieRollbackOperationV1Schema.parse(raw);
  const command = await readRequestedMovieRollbackCommandV1(
    context.db,
    input,
    invocation.budget,
  );
  const completed = z
    .object({ movieRollbackPlexV1: z.unknown().optional() })
    .nullable()
    .parse(command.operation.result)?.movieRollbackPlexV1;
  // The actual queried command selects only a completed-history read. Pending
  // publication is fully reproved in both current captures under their locks.
  const historical =
    completed === undefined
      ? null
      : await readMovieRollbackPlexV1(
          context.db,
          { mode: "manual_verified", command: input, source: command.source },
          invocation.budget,
        );
  execution.assertActive();
  if (historical !== null) return { status: "available", reason: null };
  return await runMovieServingPlexVerification(context, {
    mediaId: input.scope.mediaId,
    execution,
    checkGateBeforeCommit: true,
    prepare: (tx, access) =>
      captureRequestedMovieRollbackPlexExpectedV1(tx, {
        command: input,
        access,
        invocation,
        ...(takeover === undefined ? {} : { handoff: takeover }),
      }),
    commit: async (tx, { access, prepared, verified }) => {
      await commitMovieRollbackPlexV1(tx, {
        source: command.source,
        manualCommand: input,
        ...(takeover === undefined ? {} : { handoff: takeover }),
        access,
        expected: prepared.expected,
        verified,
        invocation,
      });
    },
    handleError: (error) => {
      if (error instanceof MediaError)
        return Promise.resolve({ status: "obsolete", reason: error.code });
      if (error instanceof PlexBindingProtection)
        return Promise.resolve({ status: "waiting", reason: error.reason });
      return Promise.resolve(null);
    },
  });
}
