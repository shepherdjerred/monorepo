/**
 * Main tRPC Router
 *
 * Combines all sub-routers into a single app router.
 */

import { authRouter } from "#src/trpc/router/auth.router.ts";
import { riotAccountRouter } from "#src/trpc/riot/router.ts";
import { challengeRouter } from "#src/trpc/router/challenge.router.ts";
import { clashRouter } from "#src/trpc/router/clash/clash.router.ts";
import { competitionRouter } from "#src/trpc/router/competitions/competition.router.ts";
import { duelRouter } from "#src/trpc/router/competitions/duel.router.ts";
import { consumerChampionRouter } from "#src/trpc/router/consumer/consumer-champion.router.ts";
import { consumerGuildRouter } from "#src/trpc/router/consumer/consumer-guild.router.ts";
import { consumerHomeRouter } from "#src/trpc/router/consumer/consumer-home.router.ts";
import { consumerLiveRouter } from "#src/trpc/router/consumer/consumer-live.router.ts";
import { consumerMatchRouter } from "#src/trpc/router/consumer/consumer-match.router.ts";
import { consumerPlayerRouter } from "#src/trpc/router/consumer/consumer-player.router.ts";
import { consumerTooltipRouter } from "#src/trpc/router/consumer/consumer-tooltip.router.ts";
import { customsHistoryRouter } from "#src/trpc/router/customs-history.router.ts";
import { daresRouter } from "#src/trpc/router/dares/dares.router.ts";
import { discordRouter } from "#src/trpc/router/discord.router.ts";
import { exploreMatchRouter } from "#src/trpc/router/explore/explore-match.router.ts";
import { exploreRouter } from "#src/trpc/router/explore/explore.router.ts";
import { feedbackRouter } from "#src/trpc/router/feedback.router.ts";
import { guildRouter } from "#src/trpc/router/guild.router.ts";
import { hallRouter } from "#src/trpc/router/hall.router.ts";
import { installAttributionRouter } from "#src/trpc/router/install-attribution.router.ts";
import {
  hostedOperationsRouter,
  operationsRouter,
} from "#src/trpc/router/operations/operations.router.ts";
import { playerRouter } from "#src/trpc/router/player.router.ts";
import { reportRouter } from "#src/trpc/router/report.router.ts";
import { riotRouter } from "#src/trpc/router/riot.router.ts";
import { rolesRouter } from "#src/trpc/router/roles.router.ts";
import { scoutClientRouter } from "#src/trpc/router/scout-client.router.ts";
import { subscriptionRouter } from "#src/trpc/router/subscription.router.ts";
import { telemetryRouter } from "#src/trpc/router/telemetry.router.ts";
import { router } from "#src/trpc/trpc.ts";
import type { AnyRouter, inferRouterOutputs } from "@trpc/server";

const commonRoutes = {
  auth: authRouter,
  riotAccount: riotAccountRouter,
  telemetry: telemetryRouter,
  installAttribution: installAttributionRouter,
  feedback: feedbackRouter,
  guild: guildRouter,
  subscription: subscriptionRouter,
  player: playerRouter,
  competition: competitionRouter,
  report: reportRouter,
  explore: exploreRouter,
  discord: discordRouter,
  riot: riotRouter,
  roles: rolesRouter,
  consumerPlayer: consumerPlayerRouter,
  consumerChampion: consumerChampionRouter,
  consumerMatch: consumerMatchRouter,
  consumerGuild: consumerGuildRouter,
  consumerHome: consumerHomeRouter,
  consumerLive: consumerLiveRouter,
  consumerTooltip: consumerTooltipRouter,
  exploreMatch: exploreMatchRouter,
  dares: daresRouter,
  customsHistory: customsHistoryRouter,
  hall: hallRouter,
  challenge: challengeRouter,
  clash: clashRouter,
  duel: duelRouter,
  scoutClient: scoutClientRouter,
};

export const appRouter = router({
  ...commonRoutes,
  operations: operationsRouter,
});
export const hostedAppRouter = router({
  ...commonRoutes,
  operations: hostedOperationsRouter,
});

export type AppRouter = typeof appRouter;
type OutputsFor<TRouter extends AnyRouter> = inferRouterOutputs<TRouter>;
export type AppRouterOutputs = OutputsFor<AppRouter>;
