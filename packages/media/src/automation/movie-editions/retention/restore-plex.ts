import type { MediaAutomationContext } from "#automation/context.ts";
import type { PlexBindingExecution } from "#shared/plex-binding/activities.ts";
import {
  MovieOperationV4Schema,
  type MovieOperationV4,
} from "#shared/movie-editions/lifecycle/automation-v4.ts";
import { PlexBindingProtection } from "#infrastructure/plex-binding/errors.ts";
import { readMovieRestorePlexReceiptV1 } from "#infrastructure/movie-editions/retention/restore-plex-receipt.ts";
import { captureMovieRestorePlexExpectedV1 } from "#infrastructure/movie-editions/retention/restore-plex-expected.ts";
import { commitMovieRestorePlexV1 } from "#infrastructure/movie-editions/retention/restore-plex-commit.ts";
import { lockMovieCommand } from "#infrastructure/movie-editions/locks.ts";
import {
  createMoviePlexExecutionContext,
  runMovieServingPlexVerification,
  classifyMoviePlexVerificationError,
} from "#automation/movie-editions/rollback/plex-shared.ts";

type Result = {
  status: "available" | "waiting" | "blocked" | "obsolete";
  reason: string | null;
};

/** Rebind actual restored bytes without manufacturing an acquisition or resetting their original publication clock. */
export async function publishRestoredMovieToPlexV4(
  base: MediaAutomationContext,
  raw: MovieOperationV4,
  execution: PlexBindingExecution,
): Promise<Result> {
  const { context, invocation } = createMoviePlexExecutionContext(
    base,
    execution,
  );
  const input = MovieOperationV4Schema.parse(raw);
  if (await readMovieRestorePlexReceiptV1(context.db, input, invocation.budget))
    return { status: "available", reason: null };
  return await runMovieServingPlexVerification(context, {
    mediaId: input.mediaId,
    execution,
    assertPreparedActive: true,
    prepare: (tx, access) =>
      captureMovieRestorePlexExpectedV1(tx, {
        command: input,
        access,
        invocation,
      }),
    commit: async (tx, { access, prepared, verified }) => {
      await lockMovieCommand(tx, input.scope);
      await tx.$queryRaw`SELECT id FROM "Operation" WHERE id=${input.operationId} FOR UPDATE`;
      if (await readMovieRestorePlexReceiptV1(tx, input, invocation.budget))
        return;
      if (!(await context.gates.acquisition()))
        throw new PlexBindingProtection("scope_changed");
      await commitMovieRestorePlexV1(tx, {
        command: input,
        access,
        expected: prepared.expected,
        verified,
        invocation,
      });
      verified.freshness.assertActive();
    },
    handleError: async (error) => {
      const classified = classifyMoviePlexVerificationError(error);
      if (classified === null) return null;
      if (
        await readMovieRestorePlexReceiptV1(
          context.db,
          input,
          invocation.budget,
        )
      )
        return { status: "available", reason: null };
      return classified;
    },
  });
}
