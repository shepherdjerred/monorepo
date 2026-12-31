import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
  ChallengeContractV1Schema,
  DiscordGuildIdSchema,
  PersonRefSchema,
  SelectableAccountIdSchema,
  type DiscordAccountId,
} from "@scout-for-lol/data";
import configuration from "#src/configuration.ts";
import { isPolicyEnabled } from "#src/configuration/flags.ts";
import { prisma } from "#src/database/index.ts";
import type { AuthorizedGuildScope } from "#src/database/tenancy/scope.ts";
import {
  assertChallengeRunsEnabled,
  assertChallengeRunsReadable,
  challengeRunsStatus,
} from "#src/trpc/challenge-access.ts";
import { personalChallengesEnabled } from "#src/progression/challenges/access.ts";
import {
  getChallengeTemplate,
  publishChallengeDraft,
  searchChallengeCatalog,
} from "#src/progression/challenges/catalog.ts";
import {
  getChallengeDraft,
  previewChallengeDraft,
  validateChallengeDraft,
} from "#src/progression/challenges/drafts.ts";
import { launchChallengeRunRecompute } from "#src/progression/challenges/launch.ts";
import {
  changeChallengeRunAccounts,
  getChallengeRun,
  getChallengeRunHistory,
  startChallengeRun,
} from "#src/progression/challenges/run-store.ts";
import {
  discordProcedure,
  router,
  webMutationProcedure,
  webProcedure,
} from "#src/trpc/trpc.ts";
import {
  accountIdentityFields,
  asDiscordLinked,
  discordIdOf,
  findUserByDiscordId,
  playersLinkedTo,
} from "#src/database/identity/account.ts";
import { requirePersonInScope } from "#src/lib/viewer/people-in-scope.ts";
import { assertPlayerViewer } from "#src/consumer/viewer/player-viewer.ts";
import type { AccountUser } from "#src/lib/account-user.ts";
import { listSelectableAccounts } from "#src/progression/challenges/selectable-accounts.ts";
import { resolveGuildPermissions } from "#src/trpc/guild-permission.ts";
import { fetchUserGuildsForRequest } from "#src/trpc/discord-upstream.ts";

const TemplateInputSchema = z.strictObject({ templateId: z.uuid() });
const DraftInputSchema = z.strictObject({
  contract: ChallengeContractV1Schema,
  sourceTemplateId: z.uuid().optional(),
});
const PreviewInputSchema = z.strictObject({
  draftId: z.uuid(),
  accountIds: SelectableAccountIdSchema.array().min(1),
  startAt: z.date(),
  endAt: z.date(),
});
const RunModeSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("clean_slate") }),
  z.strictObject({ kind: z.literal("import"), startAt: z.date() }),
  z.strictObject({ kind: z.literal("earliest_known") }),
]);
const StartRunInputSchema = z.strictObject({
  templateId: z.uuid(),
  templateVersionId: z.uuid(),
  accountIds: SelectableAccountIdSchema.array().min(1),
  mode: RunModeSchema,
});
type StartRunInput = z.infer<typeof StartRunInputSchema>;

function userInputError(error: unknown): never {
  if (error instanceof TRPCError) throw error;
  throw new TRPCError({
    code: "BAD_REQUEST",
    message:
      error instanceof Error ? error.message : "Challenge request failed",
    cause: error,
  });
}

async function startRunForUser(
  scope: AuthorizedGuildScope,
  input: StartRunInput,
): Promise<{ readonly runId: string; readonly revision: number }> {
  const request = await startChallengeRun(prisma, {
    scope,
    templateId: input.templateId,
    templateVersionId: input.templateVersionId,
    accountIds: input.accountIds,
    mode: input.mode,
    stage: configuration.environment,
  });
  await launchChallengeRunRecompute({
    stage: configuration.environment,
    runId: request.runId,
    revision: request.revision,
  });
  return request;
}

/** A server player's own runs; none for a player with no Scout account. */
async function playerRunHistory(discordId: DiscordAccountId | null) {
  const owner =
    discordId === null ? null : await findUserByDiscordId(prisma, discordId);
  return owner === null ? [] : await getChallengeRunHistory(prisma, owner.id);
}

async function assertRunVisibility(
  user: AccountUser,
  runId: string,
): Promise<boolean> {
  const run = await prisma.challengeRun.findUniqueOrThrow({
    where: { id: runId },
    select: {
      ownerId: true,
      owner: { select: accountIdentityFields },
    },
  });
  if (run.ownerId === user.id) return true;

  // Another person's run is visible through a server in common, so someone
  // with no Discord has none to see it through.
  const linked = asDiscordLinked(user);
  const guilds = linked === null ? [] : await fetchUserGuildsForRequest(linked);
  const guildIds = guilds.map((guild) => DiscordGuildIdSchema.parse(guild.id));
  const sharedPlayers = await prisma.player.findMany({
    where: {
      ...playersLinkedTo(discordIdOf(run.owner)),
      serverId: { in: guildIds },
    },
    select: { serverId: true },
  });
  const enabled = await Promise.all(
    sharedPlayers.map((player) =>
      isPolicyEnabled("challenge_runs_enabled", {
        server: DiscordGuildIdSchema.parse(player.serverId),
      }),
    ),
  );
  if (enabled.some(Boolean)) return false;
  throw new TRPCError({
    code: "FORBIDDEN",
    message: "Challenge runs are visible only to members of the owner's guild",
  });
}

export const challengeRouter = router({
  status: webProcedure.query(
    async ({ ctx }) => await challengeRunsStatus(ctx.user),
  ),
  catalogSearch: webProcedure
    .input(z.strictObject({ query: z.string().max(120).optional() }))
    .query(async ({ ctx, input }) => {
      await assertChallengeRunsReadable(ctx.user);
      return await searchChallengeCatalog(prisma, input.query);
    }),
  detail: webProcedure
    .input(TemplateInputSchema)
    .query(async ({ ctx, input }) => {
      await assertChallengeRunsReadable(ctx.user);
      return await getChallengeTemplate(prisma, input.templateId);
    }),
  linkedAccounts: webProcedure.query(async ({ ctx }) => {
    const scope = await assertChallengeRunsReadable(ctx.user);
    return await listSelectableAccounts(prisma, scope);
  }),
  getDraft: webProcedure
    .input(z.strictObject({ draftId: z.uuid() }))
    .query(async ({ ctx, input }) => {
      await assertChallengeRunsReadable(ctx.user);
      try {
        return await getChallengeDraft(prisma, {
          ownerId: ctx.user.id,
          draftId: input.draftId,
        });
      } catch (error) {
        return userInputError(error);
      }
    }),
  validateDraft: webMutationProcedure
    .input(DraftInputSchema)
    .mutation(async ({ ctx, input }) => {
      await assertChallengeRunsEnabled(ctx.user);
      try {
        return await validateChallengeDraft(prisma, {
          ownerId: ctx.user.id,
          contract: input.contract,
          ...(input.sourceTemplateId === undefined
            ? {}
            : { sourceTemplateId: input.sourceTemplateId }),
        });
      } catch (error) {
        return userInputError(error);
      }
    }),
  previewDraft: webMutationProcedure
    .input(PreviewInputSchema)
    .mutation(async ({ ctx, input }) => {
      const scope = await assertChallengeRunsEnabled(ctx.user);
      try {
        return await previewChallengeDraft(prisma, {
          scope,
          draftId: input.draftId,
          accountIds: input.accountIds,
          startAt: input.startAt,
          endAt: input.endAt,
        });
      } catch (error) {
        return userInputError(error);
      }
    }),
  publishDraft: webMutationProcedure
    .input(z.strictObject({ draftId: z.uuid(), confirmed: z.literal(true) }))
    .mutation(async ({ ctx, input }) => {
      await assertChallengeRunsEnabled(ctx.user);
      try {
        return await publishChallengeDraft(prisma, {
          ownerId: ctx.user.id,
          draftId: input.draftId,
        });
      } catch (error) {
        return userInputError(error);
      }
    }),
  startRun: webMutationProcedure
    .input(StartRunInputSchema)
    .mutation(async ({ ctx, input }) => {
      const scope = await assertChallengeRunsEnabled(ctx.user);
      try {
        return await startRunForUser(scope, input);
      } catch (error) {
        return userInputError(error);
      }
    }),
  restartRun: webMutationProcedure
    .input(StartRunInputSchema)
    .mutation(async ({ ctx, input }) => {
      const scope = await assertChallengeRunsEnabled(ctx.user);
      try {
        return await startRunForUser(scope, input);
      } catch (error) {
        return userInputError(error);
      }
    }),
  changeAccounts: webMutationProcedure
    .input(
      z.strictObject({
        runId: z.uuid(),
        accountIds: SelectableAccountIdSchema.array().min(1),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const scope = await assertChallengeRunsEnabled(ctx.user);
      try {
        const request = await changeChallengeRunAccounts(prisma, {
          scope,
          runId: input.runId,
          accountIds: input.accountIds,
          stage: configuration.environment,
        });
        await launchChallengeRunRecompute({
          stage: configuration.environment,
          runId: request.runId,
          revision: request.revision,
        });
        return request;
      } catch (error) {
        return userInputError(error);
      }
    }),
  getRun: webProcedure
    .input(z.strictObject({ runId: z.uuid() }))
    .query(async ({ ctx, input }) => {
      const scope = await assertChallengeRunsReadable(ctx.user);
      try {
        const canManage = await assertRunVisibility(ctx.user, input.runId);
        return {
          ...(await getChallengeRun(
            prisma,
            input.runId,
            canManage ? undefined : scope,
          )),
          canManage,
        };
      } catch (error) {
        return userInputError(error);
      }
    }),
  runHistory: webProcedure.query(async ({ ctx }) => {
    await assertChallengeRunsReadable(ctx.user);
    return await getChallengeRunHistory(prisma, ctx.user.id);
  }),
  profileRuns: discordProcedure
    .input(
      z.strictObject({
        guildId: DiscordGuildIdSchema,
        alias: z.string().min(1),
      }),
    )
    .query(async ({ ctx, input }) => {
      await assertChallengeRunsEnabled(ctx.user);
      await resolveGuildPermissions(ctx.user, input.guildId);
      if (
        !(await isPolicyEnabled("challenge_runs_enabled", {
          server: input.guildId,
        }))
      ) {
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Challenge runs are unavailable",
        });
      }
      const player = await prisma.player.findFirstOrThrow({
        where: { serverId: input.guildId, alias: input.alias },
      });
      return await playerRunHistory(player.discordId);
    }),
  profileRunsByPlayerId: webProcedure
    .input(z.strictObject({ playerId: PersonRefSchema }))
    .query(async ({ ctx, input }) => {
      const viewer = await assertPlayerViewer(ctx.user);
      const player = await requirePersonInScope(viewer, input.playerId);
      const enabled =
        player.serverId === null
          ? await personalChallengesEnabled(ctx.user)
          : await isPolicyEnabled("challenge_runs_enabled", {
              server: player.serverId,
            });
      if (!enabled) {
        if (viewer.servers.state === "unavailable") throw viewer.servers.error;
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Challenge runs are unavailable",
        });
      }
      // The person asking owns their runs whether or not they have Discord.
      if (player.serverId === null) {
        return await getChallengeRunHistory(prisma, viewer.accountId);
      }
      return await playerRunHistory(player.discordId);
    }),
});
