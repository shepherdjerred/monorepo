import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { DiscordGuildIdSchema, PlayerIdSchema } from "@scout-for-lol/data";
import configuration from "#src/configuration.ts";
import { prisma } from "#src/database/index.ts";
import {
  assertDuelsEnabled,
  duelRolloutAllowed,
} from "#src/progression/duels/access.ts";
import { guildFeatureStatus } from "#src/trpc/guild-feature-status.ts";
import { advanceDuelEvent } from "#src/progression/duels/advancement.ts";
import {
  eligibleDuelAccounts,
  linkedDuelAccounts,
} from "#src/progression/duels/competitors.ts";
import {
  createDuelEvent,
  startDuelEvent,
} from "#src/progression/duels/events.ts";
import {
  acceptDuelEventRegistration,
  registerDuelEventEntrant,
} from "#src/progression/duels/registration.ts";
import {
  launchDuelSeries,
  signalDuelSeries,
} from "#src/progression/duels/launch.ts";
import {
  getDuelEvent,
  getDuelEventStandings,
  getDuelHeadToHead,
  getRollingDuelRecords,
  listGuildDuels,
} from "#src/progression/duels/read.ts";
import { decideDuelSeries } from "#src/progression/duels/review.ts";
import {
  acceptDuelChallenge,
  acceptDuelDisclosure,
  createDirectDuel,
  getDuelSeries,
  markDuelReady,
} from "#src/progression/duels/series.ts";
import {
  guildMutationProcedure,
  guildProcedure,
  resolveGuildPermissions,
} from "#src/trpc/guild-permission.ts";
import { assertChannelInGuild } from "#src/trpc/guild-guard.ts";
import {
  router,
  discordMutationProcedure,
  discordProcedure,
} from "#src/trpc/trpc.ts";
import {
  DirectDuelChallengeInputSchema,
  DuelCompetitorSelectionInputSchema,
  DuelEventInputSchema,
  DuelGuildInputSchema,
  duelCompetitorSelection,
} from "#src/trpc/router/competitions/duel-router-contracts.ts";

const DuelSeriesInputSchema = z.strictObject({
  guildId: DiscordGuildIdSchema,
  seriesId: z.uuid(),
});

function domainError(error: unknown): never {
  if (error instanceof TRPCError) throw error;
  throw new TRPCError({
    code: "BAD_REQUEST",
    message: error instanceof Error ? error.message : "Duel request failed",
    cause: error,
  });
}

async function assertMemberAndFeature(
  user: Parameters<typeof resolveGuildPermissions>[0],
  guildId: ReturnType<typeof DiscordGuildIdSchema.parse>,
) {
  const permissions = await resolveGuildPermissions(user, guildId);
  await assertDuelsEnabled(guildId);
  return permissions;
}

export const duelRouter = router({
  /**
   * Non-throwing availability probe for navigation, mirroring hall.status:
   * every other duel procedure throws NOT_FOUND where the flag is off.
   */
  status: discordProcedure.query(
    async ({ ctx }) => await guildFeatureStatus(ctx.user, duelRolloutAllowed),
  ),
  list: discordProcedure
    .input(DuelGuildInputSchema)
    .query(async ({ ctx, input }) => {
      await assertMemberAndFeature(ctx.user, input.guildId);
      return await listGuildDuels(prisma, input.guildId, ctx.user.discordId);
    }),
  linkedAccounts: discordProcedure
    .input(DuelGuildInputSchema)
    .query(async ({ ctx, input }) => {
      await assertMemberAndFeature(ctx.user, input.guildId);
      return await linkedDuelAccounts(
        prisma,
        input.guildId,
        ctx.user.discordId,
      );
    }),
  eligibleAccounts: discordProcedure
    .input(DuelGuildInputSchema)
    .query(async ({ ctx, input }) => {
      await assertMemberAndFeature(ctx.user, input.guildId);
      return await eligibleDuelAccounts(prisma, input.guildId);
    }),
  challenge: discordMutationProcedure
    .input(DirectDuelChallengeInputSchema)
    .mutation(async ({ ctx, input }) => {
      await assertMemberAndFeature(ctx.user, input.guildId);
      await assertChannelInGuild({
        guildId: input.guildId,
        channelId: input.channelId,
      });
      try {
        const request = await createDirectDuel(prisma, {
          ...input,
          first: duelCompetitorSelection(input.first),
          second: duelCompetitorSelection(input.second),
          organizerDiscordId: ctx.user.discordId,
          stage: configuration.environment,
        });
        await launchDuelSeries({
          stage: configuration.environment,
          ...request,
        });
        return request;
      } catch (error) {
        return domainError(error);
      }
    }),
  acceptDisclosure: discordMutationProcedure
    .input(
      z.strictObject({
        guildId: DiscordGuildIdSchema,
        playerId: PlayerIdSchema,
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await assertMemberAndFeature(ctx.user, input.guildId);
      try {
        return await acceptDuelDisclosure(prisma, {
          ...input,
          discordId: ctx.user.discordId,
        });
      } catch (error) {
        return domainError(error);
      }
    }),
  acceptChallenge: discordMutationProcedure
    .input(DuelSeriesInputSchema)
    .mutation(async ({ ctx, input }) => {
      await assertMemberAndFeature(ctx.user, input.guildId);
      try {
        const result = await acceptDuelChallenge(
          prisma,
          input.seriesId,
          ctx.user.discordId,
          input.guildId,
        );
        await signalDuelSeries({
          stage: configuration.environment,
          seriesId: input.seriesId,
          deadlineAt: result.deadlineAt,
          requestId: `accept:${crypto.randomUUID()}`,
        });
        return { accepted: true };
      } catch (error) {
        return domainError(error);
      }
    }),
  ready: discordMutationProcedure
    .input(DuelSeriesInputSchema)
    .mutation(async ({ ctx, input }) => {
      await assertMemberAndFeature(ctx.user, input.guildId);
      try {
        const result = await markDuelReady(
          prisma,
          input.seriesId,
          ctx.user.discordId,
          input.guildId,
        );
        await signalDuelSeries({
          stage: configuration.environment,
          seriesId: input.seriesId,
          deadlineAt: result.deadlineAt,
          requestId: `ready:${crypto.randomUUID()}`,
        });
        return { ready: true };
      } catch (error) {
        return domainError(error);
      }
    }),
  series: discordProcedure
    .input(DuelSeriesInputSchema)
    .query(async ({ ctx, input }) => {
      await assertMemberAndFeature(ctx.user, input.guildId);
      try {
        return await getDuelSeries(
          prisma,
          input.seriesId,
          ctx.user.discordId,
          input.guildId,
        );
      } catch (error) {
        return domainError(error);
      }
    }),
  createEvent: guildMutationProcedure("competitions", "create")
    .input(DuelEventInputSchema)
    .mutation(async ({ ctx, input }) => {
      await assertDuelsEnabled(input.guildId);
      await assertChannelInGuild({
        guildId: input.guildId,
        channelId: input.channelId,
      });
      try {
        return await createDuelEvent(prisma, {
          guildId: input.guildId,
          channelId: input.channelId,
          name: input.name,
          format: input.format,
          competitorKind: input.competitorKind,
          bestOf: input.bestOf,
          ruleset: input.ruleset,
          registrationMode: input.registrationMode,
          seedMethod: input.seedMethod,
          matchWindowHours: input.matchWindowHours,
          roundOverrides: input.roundOverrides,
          organizerDiscordId: ctx.user.discordId,
          ...(input.registrationClosesAt === undefined
            ? {}
            : { registrationClosesAt: input.registrationClosesAt }),
        });
      } catch (error) {
        return domainError(error);
      }
    }),
  register: discordMutationProcedure
    .input(
      z.strictObject({
        guildId: DiscordGuildIdSchema,
        eventId: z.uuid(),
        selection: DuelCompetitorSelectionInputSchema,
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await assertMemberAndFeature(ctx.user, input.guildId);
      try {
        return await registerDuelEventEntrant(prisma, {
          guildId: input.guildId,
          eventId: input.eventId,
          actorDiscordId: ctx.user.discordId,
          selection: duelCompetitorSelection(input.selection),
          source: "open",
        });
      } catch (error) {
        return domainError(error);
      }
    }),
  invite: guildMutationProcedure("competitions", "invite")
    .input(
      z.strictObject({
        guildId: DiscordGuildIdSchema,
        eventId: z.uuid(),
        selection: DuelCompetitorSelectionInputSchema,
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await assertDuelsEnabled(input.guildId);
      try {
        return await registerDuelEventEntrant(prisma, {
          guildId: input.guildId,
          eventId: input.eventId,
          actorDiscordId: ctx.user.discordId,
          selection: duelCompetitorSelection(input.selection),
          source: "invitation",
        });
      } catch (error) {
        return domainError(error);
      }
    }),
  acceptRegistration: discordMutationProcedure
    .input(
      z.strictObject({
        guildId: DiscordGuildIdSchema,
        eventId: z.uuid(),
        competitorId: z.uuid(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await assertMemberAndFeature(ctx.user, input.guildId);
      try {
        await acceptDuelEventRegistration(prisma, {
          guildId: input.guildId,
          eventId: input.eventId,
          competitorId: input.competitorId,
          actorDiscordId: ctx.user.discordId,
        });
        return { accepted: true };
      } catch (error) {
        return domainError(error);
      }
    }),
  startEvent: guildMutationProcedure("competitions", "update")
    .input(
      z.strictObject({
        guildId: DiscordGuildIdSchema,
        eventId: z.uuid(),
        manualOrder: z.uuid().array().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await assertDuelsEnabled(input.guildId);
      try {
        return await startDuelEvent(prisma, {
          guildId: input.guildId,
          eventId: input.eventId,
          actorDiscordId: ctx.user.discordId,
          stage: configuration.environment,
          ...(input.manualOrder === undefined
            ? {}
            : { manualOrder: input.manualOrder }),
        });
      } catch (error) {
        return domainError(error);
      }
    }),
  event: discordProcedure
    .input(z.strictObject({ guildId: DiscordGuildIdSchema, eventId: z.uuid() }))
    .query(async ({ ctx, input }) => {
      await assertMemberAndFeature(ctx.user, input.guildId);
      return await getDuelEvent(
        prisma,
        input.guildId,
        input.eventId,
        ctx.user.discordId,
      );
    }),
  standings: guildProcedure("competitions", "read")
    .input(z.strictObject({ guildId: DiscordGuildIdSchema, eventId: z.uuid() }))
    .query(async ({ input }) => {
      await assertDuelsEnabled(input.guildId);
      return await getDuelEventStandings(prisma, input.guildId, input.eventId);
    }),
  rollingRecords: guildProcedure("competitions", "read")
    .input(
      z.strictObject({
        guildId: DiscordGuildIdSchema,
        scope: z.enum(["individual", "pair"]),
      }),
    )
    .query(async ({ input }) => {
      await assertDuelsEnabled(input.guildId);
      return await getRollingDuelRecords(prisma, input.guildId, input.scope);
    }),
  headToHead: guildProcedure("competitions", "read")
    .input(
      z.strictObject({
        guildId: DiscordGuildIdSchema,
        scope: z.enum(["individual", "pair"]),
        firstSubjectKey: z.string().min(1).max(100),
        secondSubjectKey: z.string().min(1).max(100),
      }),
    )
    .query(async ({ input }) => {
      await assertDuelsEnabled(input.guildId);
      return await getDuelHeadToHead(prisma, input);
    }),
  reviewResult: discordMutationProcedure
    .input(
      z.strictObject({
        guildId: DiscordGuildIdSchema,
        seriesId: z.uuid(),
        idempotencyKey: z.string().min(8).max(200),
        reason: z.string().trim().min(3).max(1000),
        decision: z.discriminatedUnion("kind", [
          z.strictObject({ kind: z.literal("replay") }),
          z.strictObject({ kind: z.literal("no_contest") }),
          z.strictObject({
            kind: z.literal("advance"),
            winnerCompetitorId: z.uuid(),
          }),
        ]),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const permissions = await assertMemberAndFeature(ctx.user, input.guildId);
      try {
        const result = await decideDuelSeries(prisma, {
          guildId: input.guildId,
          seriesId: input.seriesId,
          actorDiscordId: ctx.user.discordId,
          allowPrivilegedReviewer: permissions.can("competitions", "update"),
          idempotencyKey: input.idempotencyKey,
          reason: input.reason,
          decision: input.decision,
        });
        await signalDuelSeries({
          stage: configuration.environment,
          requestId: input.idempotencyKey,
          seriesId: result.seriesId,
          deadlineAt: result.deadlineAt,
        });
        if (result.seriesComplete && result.eventId !== null) {
          await advanceDuelEvent(result.eventId, configuration.environment);
        }
        return { decided: true };
      } catch (error) {
        return domainError(error);
      }
    }),
});
