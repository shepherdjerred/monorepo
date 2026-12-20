import type { Prisma } from "#generated/prisma/client.ts";
import { FileGuardError, type FileContext } from "#automation/files/types.ts";
import {
  MovieRollbackOperationV1Schema,
  type MovieRollbackOperationV1,
} from "#shared/movie-editions/rollback/operation.ts";
import {
  publicationInvocation,
  requirePublicationExecution,
} from "#automation/publication-proof/invocation.ts";
import { fileMovieAccess } from "#automation/editions/access.ts";
import {
  requireMovieChoiceAccess,
  type MovieChoiceAccess,
} from "#infrastructure/movie-editions/access.ts";
import { identityHash } from "#infrastructure/acquisition-identity/snapshot.ts";
import { readRequestedMovieRollbackCommandV1 } from "#infrastructure/movie-editions/rollback/manual/manual-command-records.ts";
import {
  readMovieRollbackIntentV1,
  movieRollbackPhysicalFromIntentV1,
} from "#infrastructure/movie-editions/rollback/records.ts";
import type { PublicationAuthorityReadBudget } from "#infrastructure/publication-proof/read-budget.ts";
import type { PublicationExecution } from "#automation/publication-proof/invocation.ts";
import {
  captureMovieRollbackHandoffExecutionV1,
  movieRollbackExecutionFreshnessV1,
  type MovieRollbackHandoffExecutionV1,
} from "#infrastructure/movie-editions/rollback/retry/handoff-execution.ts";
import { bindPlexTransactionDeadline } from "#infrastructure/plex-binding/freshness.ts";
import type { MovieChoiceFreshness } from "#infrastructure/movie-editions/freshness.ts";

type MovieRollbackIntentRecord = NonNullable<
  Awaited<ReturnType<typeof readMovieRollbackIntentV1>>
>;

export async function parseRequestedMovieRollbackInvocationV1(
  base: FileContext,
  raw: MovieRollbackOperationV1,
) {
  const execution = requirePublicationExecution(base.publicationExecution?.());
  const input = MovieRollbackOperationV1Schema.parse(raw);
  const initial = publicationInvocation(base, execution);
  const invocation = initial.movieManagement;
  if (invocation === undefined)
    throw new FileGuardError("movie_management_context_missing");
  const command = await readRequestedMovieRollbackCommandV1(
    base.db,
    input,
    invocation.budget,
  );
  const request = {
    mode: "manual_verified" as const,
    command: input,
    source: command.source,
  };
  return { execution, input, initial, invocation, command, request };
}

export async function loadVerifiedMovieRollbackParentV1(
  base: FileContext,
  input: {
    request: Parameters<typeof readMovieRollbackIntentV1>[1];
    execution: PublicationExecution;
    budget: PublicationAuthorityReadBudget;
    mediaId: string;
    takeover: MovieRollbackHandoffExecutionV1 | undefined;
  },
) {
  const parent = await readMovieRollbackIntentV1(
    base.db,
    input.request,
    input.budget,
  );
  return verifyMovieRollbackParentV1(base, { ...input, parent });
}

export async function verifyMovieRollbackParentV1(
  base: FileContext,
  input: {
    parent: MovieRollbackIntentRecord | null;
    execution: PublicationExecution;
    mediaId: string;
    takeover: MovieRollbackHandoffExecutionV1 | undefined;
  },
): Promise<
  | { status: "already_rolled_back" }
  | {
      status: "ready";
      parent: MovieRollbackIntentRecord;
      access: MovieChoiceAccess;
    }
> {
  const { parent } = input;
  input.execution.assertActive();
  if (parent !== null && movieRollbackPhysicalFromIntentV1(parent) !== null)
    return { status: "already_rolled_back" };
  if (parent === null)
    throw new FileGuardError("movie_rollback_admission_required");
  if (!(await base.enabled.acquisition()))
    throw new FileGuardError("acquisition_disabled");
  const access = requireMovieChoiceAccess(
    (await fileMovieAccess(base, [input.mediaId])) ?? {},
  );
  const owner = base.movieRollbackExecution;
  const expectedOwner = input.takeover?.owner ?? parent.intent.owner;
  if (
    owner?.workflowId !== expectedOwner.workflowId ||
    owner.runId !== expectedOwner.runId
  )
    throw new FileGuardError("movie_rollback_previous_workflow_not_closed");
  return { status: "ready", parent, access };
}

export async function captureMovieRollbackHandoffFreshnessV1(
  tx: Prisma.TransactionClient,
  current: MovieRollbackIntentRecord,
  input: {
    takeover: MovieRollbackHandoffExecutionV1 | undefined;
    invocation: NonNullable<FileContext["movieManagement"]>;
    access: MovieChoiceAccess;
    authorityFreshness: MovieChoiceFreshness;
  },
) {
  const handoff = await captureMovieRollbackHandoffExecutionV1(tx, current, {
    ...(input.takeover === undefined ? {} : { handoff: input.takeover }),
    invocation: input.invocation,
    access: input.access,
    phase: "physical",
  });
  const freshness = movieRollbackExecutionFreshnessV1(
    input.invocation,
    input.authorityFreshness,
    handoff,
  );
  if (handoff !== null) await bindPlexTransactionDeadline(tx, freshness);
  return { handoff, freshness };
}

export function makeMovieRollbackAuthorizerV1(
  context: FileContext,
  input: {
    checkpointName: string;
    mediaId: string;
    access: MovieChoiceAccess;
    freshness: MovieChoiceFreshness;
  },
) {
  return async () => {
    await context.checkpoint(input.checkpointName);
    if (!(await context.enabled.acquisition()))
      throw new FileGuardError("acquisition_disabled");
    const configured = requireMovieChoiceAccess(
      (await fileMovieAccess(context, [input.mediaId])) ?? {},
    );
    if (identityHash(configured) !== identityHash(input.access))
      throw new FileGuardError("wrong_section");
    input.freshness.assertActive();
  };
}
