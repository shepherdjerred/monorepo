import type { Prisma } from "#generated/prisma/client.ts";
import type { MediaAutomationContext } from "#automation/context.ts";
import type { PlexBindingExecution } from "#shared/plex-binding/activities.ts";
import { movieManagementContext } from "#automation/movie-editions/management-context.ts";
import { networkMovieAccess } from "#automation/editions/access.ts";
import {
  requireMovieChoiceAccess,
  type MovieChoiceAccess,
} from "#infrastructure/movie-editions/access.ts";
import { PlexBindingProtection } from "#infrastructure/plex-binding/errors.ts";
import { MovieChoiceProtection } from "#infrastructure/movie-editions/errors.ts";
import { FileGuardError } from "#automation/files/types.ts";
import { verifyMoviePlexV2 } from "#automation/movie-editions/plex-verification.ts";
import { plexRead } from "#automation/publication/association/io.ts";
import { identityHash } from "#infrastructure/acquisition-identity/snapshot.ts";
import type { MovieChoiceFreshness } from "#infrastructure/movie-editions/freshness.ts";

export function createMoviePlexExecutionContext(
  base: MediaAutomationContext,
  execution: PlexBindingExecution,
) {
  execution.assertActive();
  execution.signal.throwIfAborted();
  const initial = movieManagementContext({
    ...base,
    plexBindingExecution: () => execution,
  });
  const context = {
    ...initial,
    plexBindingExecution: () => execution,
    movieManagement: { ...initial.movieManagement, execution },
  };
  return { context, invocation: context.movieManagement };
}

type VerifyArgs = Parameters<typeof verifyMoviePlexV2>[1];
type VerifiedMoviePlex = Exclude<
  Awaited<ReturnType<typeof verifyMoviePlexV2>>,
  { status: string }
>;

export async function refreshAndVerifyMovieServingPlex(
  context: MediaAutomationContext,
  input: {
    access: MovieChoiceAccess;
    mediaId: string;
    expected: VerifyArgs["expected"];
    canonicalTargets: VerifyArgs["canonicalTargets"];
    freshness: MovieChoiceFreshness;
    execution: PlexBindingExecution;
  },
): Promise<
  | { status: "waiting"; reason: string }
  | { status: "verified"; verified: VerifiedMoviePlex }
> {
  await plexRead(
    {
      plex: context.plex,
      execution: input.execution,
      freshness: input.freshness,
    },
    () =>
      context.plex.refresh(input.access.movieSectionId, input.execution.signal),
    "wrong_section",
  );
  const verified = await verifyMoviePlexV2(
    context,
    {
      purpose: "current_serving",
      expected: input.expected,
      canonicalTargets: input.canonicalTargets,
      access: input.expected.access,
      observed: input.execution.observed,
      expiresAtMs: input.freshness.expiresAtMs,
      guards: [input.freshness],
    },
    input.execution,
  );
  if ("status" in verified)
    return { status: "waiting", reason: verified.reason };
  const configured = requireMovieChoiceAccess(
    (await networkMovieAccess(context, [input.mediaId])) ?? {},
  );
  if (identityHash(configured) !== identityHash(input.access))
    throw new PlexBindingProtection("wrong_section");
  return { status: "verified", verified };
}

export function classifyMoviePlexVerificationError(error: unknown): {
  status: "obsolete" | "waiting";
  reason: string;
} | null {
  if (
    !(error instanceof PlexBindingProtection) &&
    !(error instanceof MovieChoiceProtection)
  )
    return null;
  return {
    status:
      error instanceof MovieChoiceProtection ||
      error.reason === "scope_changed" ||
      error.reason === "ownership_changed"
        ? "obsolete"
        : "waiting",
    reason: error instanceof MovieChoiceProtection ? error.code : error.reason,
  };
}

export async function runMovieServingPlexVerification<
  TPrepared extends {
    expected: VerifyArgs["expected"];
    canonicalTargets: VerifyArgs["canonicalTargets"];
    freshness: MovieChoiceFreshness;
  },
>(
  context: MediaAutomationContext,
  input: {
    mediaId: string;
    execution: PlexBindingExecution;
    assertPreparedActive?: boolean;
    checkGateBeforeCommit?: boolean;
    prepare: (
      tx: Prisma.TransactionClient,
      access: MovieChoiceAccess,
    ) => Promise<TPrepared>;
    commit: (
      tx: Prisma.TransactionClient,
      ctx: {
        access: MovieChoiceAccess;
        prepared: TPrepared;
        verified: VerifiedMoviePlex;
      },
    ) => Promise<void>;
    handleError: (error: unknown) => Promise<{
      status: "available" | "waiting" | "blocked" | "obsolete";
      reason: string | null;
    } | null>;
  },
): Promise<{
  status: "available" | "waiting" | "blocked" | "obsolete";
  reason: string | null;
}> {
  const { execution } = input;
  try {
    if (!(await context.gates.acquisition()))
      return { status: "blocked", reason: "acquisition_disabled" };
    const access = requireMovieChoiceAccess(
      (await networkMovieAccess(context, [input.mediaId])) ?? {},
    );
    const prepared = await context.db.$transaction((tx) =>
      input.prepare(tx, access),
    );
    if (input.assertPreparedActive === true) {
      prepared.freshness.assertActive();
      execution.assertActive();
    }
    const check = await refreshAndVerifyMovieServingPlex(context, {
      access,
      mediaId: input.mediaId,
      expected: prepared.expected,
      canonicalTargets: prepared.canonicalTargets,
      freshness: prepared.freshness,
      execution,
    });
    if (check.status === "waiting") return check;
    const { verified } = check;
    await context.db.$transaction(
      async (tx) => {
        if (
          input.checkGateBeforeCommit === true &&
          !(await context.gates.acquisition())
        )
          throw new PlexBindingProtection("scope_changed");
        await input.commit(tx, { access, prepared, verified });
      },
      { timeout: 30_000, maxWait: 30_000 },
    );
    execution.assertActive();
    return { status: "available", reason: null };
  } catch (error) {
    execution.assertActive();
    execution.signal.throwIfAborted();
    const handled = await input.handleError(error);
    if (handled !== null) return handled;
    throw error;
  }
}

export async function recheckMovieAccessAndCommit(
  context: MediaAutomationContext,
  input: {
    mediaId: string;
    access: MovieChoiceAccess;
    commit: (tx: Prisma.TransactionClient) => Promise<void>;
  },
) {
  const configured = requireMovieChoiceAccess(
    (await networkMovieAccess(context, [input.mediaId])) ?? {},
  );
  if (identityHash(configured) !== identityHash(input.access))
    throw new FileGuardError("wrong_section");
  await context.db.$transaction(
    async (tx) => {
      if (!(await context.gates.acquisition()))
        throw new FileGuardError("acquisition_disabled");
      await input.commit(tx);
    },
    { timeout: 30_000, maxWait: 30_000 },
  );
}
