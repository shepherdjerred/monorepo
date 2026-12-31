import { z } from "zod";
import {
  type AccountIdSchema,
  ChallengeContractV1Schema,
  ChallengeCoverageSchema,
  ChallengeProgressSchema,
  ChallengeRunStatusSchema,
  LeaguePuuidSchema,
  SelectableAccountIdSchema,
  freezeChallengeCatalogs,
  type ScoutUserId,
} from "@scout-for-lol/data";
import {
  scoutChallengeRunRecomputeWorkflowId,
  type ScoutStage,
} from "@scout-for-lol/temporal";
import type { Db, ExtendedPrismaClient } from "#src/database/index.ts";
import { authorizedGuildsWhere } from "#src/database/tenancy/prisma.ts";
import type { AuthorizedGuildScope } from "#src/database/tenancy/scope.ts";
import { lockChallengeProgression } from "#src/progression/challenges/locking.ts";
import { resolveNonOwnerAccountDisplayNames } from "#src/progression/challenges/run-display.ts";
import { parseProgressionJson } from "#src/progression/json.ts";
import { fetchProgressionMatches } from "#src/progression/progression-lake-reads.ts";

/**
 * One stored account of a run. Every active run is read for every finished
 * match, so this accepts an id form before anything writes it: a run this
 * could not read would stop the step for everybody.
 */
export const ChallengeSelectedAccountSchema = z.strictObject({
  accountId: SelectableAccountIdSchema,
  puuid: LeaguePuuidSchema,
  alias: z.string().min(1),
});
export const ChallengeSelectedAccountsSchema =
  ChallengeSelectedAccountSchema.array().min(1);

async function lockChallengeTemplate(
  tx: Db,
  templateId: string,
): Promise<void> {
  await tx.$executeRaw`SELECT 1 FROM "ChallengeTemplate" WHERE "id" = ${templateId} FOR UPDATE`;
}

async function selectOwnedAccounts(
  db: ExtendedPrismaClient,
  scope: AuthorizedGuildScope,
  accountIds: readonly z.infer<typeof AccountIdSchema>[],
) {
  if (new Set(accountIds).size !== accountIds.length) {
    throw new Error("A challenge run cannot select an account twice");
  }
  const accounts = await db.account.findMany({
    where: authorizedGuildsWhere(scope, {
      id: { in: [...accountIds] },
      player: { discordId: scope.discordId },
    }),
  });
  if (accounts.length !== accountIds.length) {
    throw new Error(
      "Every selected Riot account must belong to the signed-in user",
    );
  }
  return ChallengeSelectedAccountsSchema.parse(
    accounts.map((account) => ({
      accountId: account.id,
      puuid: account.puuid,
      alias: account.alias,
    })),
  );
}

async function earliestKnownMatch(
  puuids: string[],
  fallback: Date,
): Promise<Date> {
  const rows = await fetchProgressionMatches({
    puuids,
    startAt: new Date(0),
    limit: 1,
  });
  const earliest = rows[0];
  return earliest === undefined ? fallback : new Date(earliest.game_end_ms);
}

function runSnapshotFromRow(row: {
  readonly progressJson: string;
  readonly coverageJson: string;
  readonly evaluatedThroughAt: Date | null;
  readonly completedAt: Date | null;
  readonly revision: number;
}) {
  return {
    revision: row.revision,
    progress: parseProgressionJson(row.progressJson, ChallengeProgressSchema),
    coverage: parseProgressionJson(row.coverageJson, ChallengeCoverageSchema),
    evaluatedThroughAt: row.evaluatedThroughAt?.toISOString() ?? null,
    completedAt: row.completedAt?.toISOString() ?? null,
  };
}

export async function startChallengeRun(
  db: ExtendedPrismaClient,
  options: {
    readonly scope: AuthorizedGuildScope;
    readonly templateId: string;
    readonly templateVersionId: string;
    readonly accountIds: z.infer<typeof AccountIdSchema>[];
    readonly mode:
      | { readonly kind: "clean_slate" }
      | { readonly kind: "import"; readonly startAt: Date }
      | { readonly kind: "earliest_known" };
    readonly stage: ScoutStage;
  },
) {
  const ownerId = options.scope.userId;
  const accounts = await selectOwnedAccounts(
    db,
    options.scope,
    options.accountIds,
  );
  const now = new Date();
  const startAt =
    options.mode.kind === "clean_slate"
      ? now
      : options.mode.kind === "import"
        ? options.mode.startAt
        : await earliestKnownMatch(
            accounts.map((account) => account.puuid),
            now,
          );
  if (startAt > now)
    throw new Error("Challenge runs cannot start in the future");
  return await db.$transaction(async (tx) => {
    await lockChallengeProgression(
      tx,
      accounts.map((account) => account.puuid),
    );
    await lockChallengeTemplate(tx, options.templateId);
    const version = await tx.challengeTemplateVersion.findFirstOrThrow({
      where: {
        id: options.templateVersionId,
        templateId: options.templateId,
      },
    });
    const contract = freezeChallengeCatalogs(
      parseProgressionJson(version.contractJson, ChallengeContractV1Schema),
    );
    await tx.challengeRun.updateMany({
      where: {
        ownerId,
        templateId: options.templateId,
        runState: { not: "archived" },
      },
      data: { runState: "archived", archivedAt: now, recomputing: false },
    });
    await tx.challengeActiveRun.deleteMany({
      where: {
        ownerId,
        templateId: options.templateId,
      },
    });
    const run = await tx.challengeRun.create({
      data: {
        ownerId,
        templateId: options.templateId,
        templateVersionId: version.id,
        originalStartAt: startAt,
        importRequestedAt:
          options.mode.kind === "clean_slate" ? null : new Date(),
        frozenContractJson: JSON.stringify(contract),
        runState: "active",
      },
    });
    const revision = 1;
    const workflowId = scoutChallengeRunRecomputeWorkflowId(
      options.stage,
      run.id,
      revision,
    );
    await tx.challengeRunRevision.create({
      data: {
        runId: run.id,
        revision,
        selectedAccountsJson: JSON.stringify(accounts),
        workflowId,
      },
    });
    await tx.challengeActiveRun.create({
      data: {
        ownerId,
        templateId: options.templateId,
        runId: run.id,
      },
    });
    return { runId: run.id, revision, workflowId };
  });
}

export async function changeChallengeRunAccounts(
  db: ExtendedPrismaClient,
  options: {
    readonly scope: AuthorizedGuildScope;
    readonly runId: string;
    readonly accountIds: z.infer<typeof AccountIdSchema>[];
    readonly stage: ScoutStage;
  },
) {
  const ownerId = options.scope.userId;
  const accounts = await selectOwnedAccounts(
    db,
    options.scope,
    options.accountIds,
  );
  return await db.$transaction(async (tx) => {
    await lockChallengeProgression(
      tx,
      accounts.map((account) => account.puuid),
      [options.runId],
    );
    const runReference = await tx.challengeRun.findFirstOrThrow({
      where: { id: options.runId, ownerId },
      select: { templateId: true },
    });
    await lockChallengeTemplate(tx, runReference.templateId);
    await tx.$executeRaw`SELECT 1 FROM "ChallengeRun" WHERE "id" = ${options.runId} FOR UPDATE`;
    const run = await tx.challengeRun.findFirstOrThrow({
      where: { id: options.runId, ownerId },
    });
    if (run.runState === "archived") {
      throw new Error("Archived challenge runs cannot be changed");
    }
    const current = await tx.challengeRun.findFirst({
      where: {
        ownerId,
        templateId: run.templateId,
        runState: { not: "archived" },
      },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: { id: true },
    });
    if (current?.id !== run.id) {
      throw new Error("Historical challenge runs cannot be changed");
    }
    const revision = run.evaluationRevision + 1;
    const workflowId = scoutChallengeRunRecomputeWorkflowId(
      options.stage,
      run.id,
      revision,
    );
    await tx.challengeRun.update({
      where: { id: run.id },
      data: {
        evaluationRevision: revision,
        recomputing: true,
        runState: "active",
        completedAt: null,
      },
    });
    await tx.challengeRunRevision.create({
      data: {
        runId: run.id,
        revision,
        selectedAccountsJson: JSON.stringify(accounts),
        workflowId,
      },
    });
    await tx.challengeActiveRun.upsert({
      where: {
        ownerId_templateId: {
          ownerId,
          templateId: run.templateId,
        },
      },
      create: {
        ownerId,
        templateId: run.templateId,
        runId: run.id,
      },
      update: { runId: run.id },
    });
    return { runId: run.id, revision, workflowId };
  });
}

export async function getChallengeRun(
  db: ExtendedPrismaClient,
  runId: string,
  viewerScope?: AuthorizedGuildScope,
) {
  const run = await db.challengeRun.findUniqueOrThrow({
    where: { id: runId },
    include: {
      templateVersion: true,
      revisions: { orderBy: { revision: "desc" } },
      snapshots: { orderBy: { revision: "desc" } },
    },
  });
  const parsedRevisions = run.revisions.map((revision) => ({
    revision,
    accounts: parseProgressionJson(
      revision.selectedAccountsJson,
      ChallengeSelectedAccountsSchema,
    ),
  }));
  const shouldRedact =
    viewerScope !== undefined && viewerScope.userId !== run.ownerId;
  const displayLabels = shouldRedact
    ? await resolveNonOwnerAccountDisplayNames(
        db,
        viewerScope,
        parsedRevisions.flatMap((entry) => entry.accounts),
      )
    : undefined;
  const current = run.snapshots.find(
    (snapshot) => snapshot.id === run.currentSnapshotId,
  );
  return {
    id: run.id,
    templateId: run.templateId,
    templateVersionId: run.templateVersionId,
    title: run.templateVersion.title,
    summary: run.templateVersion.summary,
    status: ChallengeRunStatusSchema.parse(run.runState),
    originalStartAt: run.originalStartAt.toISOString(),
    recomputing: run.recomputing,
    evaluationRevision: run.evaluationRevision,
    currentSnapshot: current === undefined ? null : runSnapshotFromRow(current),
    revisions: parsedRevisions.map(({ revision, accounts }) => ({
      revision: revision.revision,
      state: revision.revisionState,
      errorMessage: revision.errorMessage,
      accounts:
        displayLabels === undefined
          ? accounts
          : accounts.map((account) => ({
              ...account,
              alias:
                displayLabels.get(account.accountId) ?? "Linked Riot account",
            })),
      createdAt: revision.createdAt.toISOString(),
    })),
    history: run.snapshots.map((snapshot) => runSnapshotFromRow(snapshot)),
  };
}

export async function getChallengeRunHistory(
  db: ExtendedPrismaClient,
  ownerId: ScoutUserId,
) {
  const runs = await db.challengeRun.findMany({
    where: { ownerId },
    orderBy: { createdAt: "desc" },
    include: { templateVersion: true },
  });
  return runs.map((run) => ({
    id: run.id,
    templateId: run.templateId,
    title: run.templateVersion.title,
    status: ChallengeRunStatusSchema.parse(run.runState),
    recomputing: run.recomputing,
    originalStartAt: run.originalStartAt.toISOString(),
    completedAt: run.completedAt?.toISOString() ?? null,
    archivedAt: run.archivedAt?.toISOString() ?? null,
  }));
}
