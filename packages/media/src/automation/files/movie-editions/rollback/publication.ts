import { FileGuardError, type FileContext } from "#automation/files/types.ts";
import {
  MovieAttemptOperationV4Schema,
  type MovieAttemptOperationV4,
} from "#shared/movie-editions/lifecycle/automation-v4.ts";
import {
  publicationInvocation,
  requirePublicationExecution,
} from "#automation/publication-proof/invocation.ts";
import { prepareContentProof } from "#automation/files/content-proof.ts";
import { publicationReferences } from "#automation/publication-proof/participants.ts";
import { recordedSubtitleDependencies } from "#automation/publication-proof/subtitle-lineage.ts";
import { lockMovieCommand } from "#infrastructure/movie-editions/locks.ts";
import { lockRuntimeAuthority } from "#infrastructure/handoff/authority.ts";
import {
  readMovieRollbackIntentV1,
  movieRollbackPhysicalFromIntentV1,
} from "#infrastructure/movie-editions/rollback/records.ts";
import { captureAutomaticMovieRollbackAuthorityV1 } from "#infrastructure/movie-editions/rollback/authority.ts";
import { captureMovieRollbackBindingV1 } from "#infrastructure/movie-editions/rollback/binding.ts";
import { commitMovieRollbackPhysicalV1 } from "#infrastructure/movie-editions/rollback/commit.ts";
import { prepareMovieRollbackEffectsV1 } from "./effects.ts";
import { reserveMovieRollbackPhysicalSqlV1 } from "#infrastructure/movie-editions/rollback/read-budget.ts";
import type { MovieRollbackHandoffExecutionV1 } from "#infrastructure/movie-editions/rollback/retry/handoff-execution.ts";
import {
  loadVerifiedMovieRollbackParentV1,
  captureMovieRollbackHandoffFreshnessV1,
  makeMovieRollbackAuthorizerV1,
} from "./shared.ts";

type Outcome = {
  status: "physically_rolled_back" | "blocked";
  reason: string | null;
};

/** Failed Plex upgrade only: restore actual A and retain rejected B. A successful
 * B serving receipt requires a different explicit manual command. */
export async function rollbackMoviePublicationV4(
  base: FileContext,
  raw: MovieAttemptOperationV4,
  takeover?: MovieRollbackHandoffExecutionV1,
): Promise<Outcome> {
  const execution = requirePublicationExecution(base.publicationExecution?.());
  const input = MovieAttemptOperationV4Schema.parse(raw);
  const invocation = base.movieManagement;
  if (invocation === undefined)
    throw new FileGuardError("movie_management_context_missing");
  const request = { mode: "automatic_failed_plex" as const, source: input };
  const initial = publicationInvocation(base, execution);
  try {
    const resolved = await loadVerifiedMovieRollbackParentV1(base, {
      request,
      execution,
      budget: invocation.budget,
      mediaId: input.scope.mediaId,
      takeover,
    });
    if (resolved.status === "already_rolled_back")
      return { status: "physically_rolled_back", reason: null };
    const { parent, access } = resolved;
    const entry = parent.intent.source.reference.intent.entries[0].entry;
    const dependencies = recordedSubtitleDependencies(
      parent.intent.source.reference.intent,
    );
    const prepared = await prepareContentProof(initial, [
      ...publicationReferences([entry]),
      ...dependencies.references,
    ]);
    const context = {
      ...publicationInvocation(prepared, execution),
      publicationDependencies: dependencies,
    };
    const inverse = await prepareMovieRollbackEffectsV1(context, parent.intent);
    await context.db.$transaction(
      async (tx) => {
        await lockMovieCommand(tx, input.scope);
        if (
          !(await lockRuntimeAuthority(
            tx,
            parent.intent.authority.recoveryEpoch,
          ))
        )
          throw new FileGuardError("runtime_protected");
        await tx.$queryRaw`SELECT id FROM "Operation" WHERE id=${input.operationId} FOR UPDATE`;
        const current = await readMovieRollbackIntentV1(
          tx,
          request,
          invocation.budget,
        );
        if (current?.intentHash !== parent.intentHash)
          throw new FileGuardError("movie_rollback_admission_changed");
        if (movieRollbackPhysicalFromIntentV1(current) !== null) return;
        const authority = await captureAutomaticMovieRollbackAuthorityV1(tx, {
          context,
          source: input,
          access,
          assetIds: [parent.intent.predecessor.id, parent.intent.successor.id],
          birthEpoch: parent.intent.authority.recoveryEpoch,
          intent: parent.intent,
        });
        const { handoff, freshness } =
          await captureMovieRollbackHandoffFreshnessV1(tx, current, {
            takeover,
            invocation,
            access,
            authorityFreshness: authority.freshness,
          });
        const binding = await captureMovieRollbackBindingV1(
          tx,
          parent.intent,
          invocation.budget,
        );
        if (handoff !== null)
          invocation.budget.consume(4 + (handoff.playback === null ? 0 : 1));
        reserveMovieRollbackPhysicalSqlV1(
          invocation.budget,
          authority.authority.identity.schemaVersion,
          parent.intent,
          handoff !== null,
        );
        const authorize = makeMovieRollbackAuthorizerV1(context, {
          checkpointName: "movie-rollback-authorization",
          mediaId: input.scope.mediaId,
          access,
          freshness,
        });
        await inverse.execute({
          authorize,
          assertActive: freshness.assertActive,
          commit: async (evidence) => {
            await authorize();
            await commitMovieRollbackPhysicalV1(tx, {
              context,
              intent: parent.intent,
              evidence,
              freshness,
              binding,
            });
          },
        });
        freshness.assertActive();
      },
      { timeout: 30_000, maxWait: 30_000 },
    );
    execution.assertActive();
    return { status: "physically_rolled_back", reason: null };
  } catch (error) {
    execution.assertActive();
    if (!(error instanceof FileGuardError)) throw error;
    return { status: "blocked", reason: error.reason };
  }
}
