/**
 * Compile-time type tests for Scout's structural cross-server isolation.
 *
 * Included in `@scout-for-lol/backend` typecheck (`tsconfig.json` `src/**\/*`)
 * and excluded from runtime test suites by the `.test-d.ts` convention.
 * Every `@ts-expect-error` assertion below fails the build if the corresponding
 * tenant-isolation invariant ever weakens.
 */

import type {
  AccountIdSchema,
  CanonicalMatch,
  DiscordAccountId,
  DiscordChannelId,
  DiscordGuildId,
  LeaguePuuid,
  PlayerConfigEntry,
  RiotMatchId,
} from "@scout-for-lol/data";
import type { GameResult } from "@scout-for-lol/domain/artifacts/game-result.ts";
import type { z } from "zod";
import type { ExtendedPrismaClient } from "#src/database/index.ts";
import type {
  AuthorizedGuildScope,
  GuildTrackedRoster,
  PollableRiotAccount,
} from "#src/database/tenancy/scope.ts";
import { prepareMatchReport } from "#src/league/tasks/postmatch/match-report-generator.ts";
import { buildScoreboardReport } from "#src/league/tasks/postmatch/scoreboard-report.ts";
import { formatPrematchMessage } from "#src/league/tasks/prematch/prematch-copy.ts";
import { startChallengeRun } from "#src/progression/challenges/run-store.ts";
import { preparePostmatchNotification } from "#src/temporal/notification/postmatch-notification.ts";

declare const db: ExtendedPrismaClient;
declare const guildId: DiscordGuildId;
declare const guildIds: DiscordGuildId[];
declare const channelId: DiscordChannelId;
declare const userId: DiscordAccountId;
declare const puuid: LeaguePuuid;
declare const matchId: RiotMatchId;
declare const matchData: CanonicalMatch;
declare const gameResult: GameResult;
declare const rawPlayers: PlayerConfigEntry[];
declare const guildRoster: GuildTrackedRoster;
declare const authScope: AuthorizedGuildScope;
declare const accountId: z.infer<typeof AccountIdSchema>;

export async function validTenantScopedCalls(): Promise<void> {
  await db.player.findMany({ where: { serverId: guildId } });
  await db.player.findMany({ where: { serverId: { in: guildIds } } });
  await db.player.findUnique({ where: { id: 1, serverId: guildId } });
  await db.account.findMany({ where: { serverId: guildId, puuid } });
  await db.account.findMany({ where: { player: { serverId: guildId } } });
  await db.account.findUnique({
    where: { serverId_puuid: { serverId: guildId, puuid } },
  });
  await db.subscription.findMany({ where: { serverId: guildId, channelId } });
  await db.dare.findUnique({ where: { id: 1, serverId: guildId } });
  await db.duelSeries.findMany({ where: { guildId } });
  await db.competition.findMany({ where: { serverId: guildId } });
  await db.confirmationIntent.findMany({ where: { serverId: guildId } });
  await db.report.findMany({ where: { serverId: guildId } });

  await prepareMatchReport(matchData, guildRoster);
  formatPrematchMessage(guildRoster, "solo", "CLASSIC");
  buildScoreboardReport(gameResult, guildRoster);
  await preparePostmatchNotification(matchId, guildId);
  await startChallengeRun(db, {
    scope: authScope,
    templateId: "t1",
    templateVersionId: "v1",
    accountIds: [accountId],
    mode: { kind: "clean_slate" },
    stage: "beta",
  });
}

export async function invalidUnscopedCalls(): Promise<void> {
  // @ts-expect-error — player.findMany without serverId
  await db.player.findMany({});

  // @ts-expect-error — player.findMany with undefined serverId cannot bypass
  await db.player.findMany({ where: { serverId: undefined } });

  // @ts-expect-error — player.findUnique by id without serverId
  await db.player.findUnique({ where: { id: 1 } });

  // @ts-expect-error — account.findMany by puuid without serverId or player.serverId
  await db.account.findMany({ where: { puuid } });

  // @ts-expect-error — account.findUnique by id without serverId
  await db.account.findUnique({ where: { id: 1 } });

  // @ts-expect-error — subscription.findMany without serverId
  await db.subscription.findMany({ where: { channelId } });

  // @ts-expect-error — dare.findUnique by id without serverId
  await db.dare.findUnique({ where: { id: 1 } });

  // @ts-expect-error — duelSeries.findMany without guildId
  await db.duelSeries.findMany({ where: { status: "active" } });

  // @ts-expect-error — competition.findMany without serverId
  await db.competition.findMany({ where: { isCancelled: false } });

  // @ts-expect-error — confirmationIntent.findUnique by id without serverId
  await db.confirmationIntent.findUnique({ where: { id: "intent-1" } });

  // @ts-expect-error — report.findUnique by id without serverId
  await db.report.findUnique({ where: { id: "report-1" } });

  // @ts-expect-error — unbranded PlayerConfigEntry[] rejected by prepareMatchReport
  await prepareMatchReport(matchData, rawPlayers);

  // @ts-expect-error — structurally forged GuildTrackedRoster without symbol brand
  await prepareMatchReport(matchData, { guildId, players: rawPlayers });

  // @ts-expect-error — unbranded PlayerConfigEntry[] rejected by formatPrematchMessage
  formatPrematchMessage(rawPlayers, "solo", "CLASSIC");

  // @ts-expect-error — unbranded PlayerConfigEntry[] rejected by buildScoreboardReport
  buildScoreboardReport(gameResult, rawPlayers);

  // @ts-expect-error — preparePostmatchNotification requires guildId
  await preparePostmatchNotification(matchId);

  await startChallengeRun(db, {
    // @ts-expect-error — unbranded AuthorizedGuildScope rejected by startChallengeRun
    scope: { userId, guildIds },
    templateId: "t1",
    templateVersionId: "v1",
    accountIds: [accountId],
    mode: { kind: "clean_slate" },
    stage: "beta",
  });
}

// @ts-expect-error — PollableRiotAccount intentionally carries no alias
export type PollableAliasForbidden = PollableRiotAccount["alias"];
