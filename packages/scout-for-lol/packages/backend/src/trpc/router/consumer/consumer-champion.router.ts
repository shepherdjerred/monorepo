import type { LeaguePuuid } from "@scout-for-lol/domain/identity/league-account.ts";
import { z } from "zod";
import {
  ChampionComparisonCohortSchema,
  ChampionComparisonCursorSchema,
  ChampionComparisonSortSchema,
  ChampionIdSchema,
  computeKda,
  DiscordGuildIdSchema,
  PersonRefSchema,
  PlayerProfileGameWindowSchema,
  PlayerProfileQueueSelectionSchema,
  getChampionDisplayName,
  LaneSchema,
  type PersonId,
} from "@scout-for-lol/data";
import { fetchChampionIndex } from "#src/reports/duckdb/consumer/pages/champion-index-reads.ts";
import { fetchChampionBuildInputs } from "#src/reports/duckdb/consumer/pages/champion-build-reads.ts";
import { fetchChampionMatchupInputs } from "#src/reports/duckdb/consumer/pages/champion-matchup-reads.ts";
import { fetchChampionComparisons } from "#src/reports/duckdb/consumer/profile-champion-comparison.ts";
import {
  getChampionPagePeople,
  getScopedChampionPlayers,
  pageEntries,
} from "#src/trpc/router/consumer/consumer-champion-people.ts";
import {
  buildChampionIndex,
  QUALIFYING_GAMES,
} from "#src/trpc/router/consumer/consumer-champion-index.ts";
import { buildChampionBuilds } from "#src/trpc/router/consumer/champion-builds/champion-builds.ts";
import { buildChampionMatchups } from "#src/trpc/router/consumer/consumer-champion-matchups.ts";
import { getChampionMatchup } from "#src/trpc/router/consumer/champion-matchup/get-champion-matchup.ts";
import { getPublicMatchup } from "#src/trpc/router/consumer/champion-matchup/get-public-matchup.ts";
import { assertPlayerViewer } from "#src/consumer/viewer/player-viewer.ts";
import {
  byGuildThenPlayer,
  comparisonOrder,
  rowGuild,
  type ComparisonRow,
  type RowGuild,
} from "#src/trpc/router/consumer/champion-rows.ts";
import { publishedMetaReader } from "#src/meta/published-meta-reader.ts";
import { LANE_DELTA_CHECKPOINT_MS } from "#src/reports/lanes/role-matchups.ts";
import { webProcedure, router } from "#src/trpc/trpc.ts";
import { enqueueChampionMasteryRefresh } from "#src/temporal/starts.ts";
import {
  getCachedChampionMasterySnapshots,
  masteryForChampion,
} from "#src/league/champion-mastery/snapshots.ts";

const PAGE_SIZE = 25;

const GuildSelectionSchema = z
  .array(DiscordGuildIdSchema)
  .min(1)
  .superRefine((guildIds, context) => {
    if (new Set(guildIds).size !== guildIds.length) {
      context.addIssue({ code: "custom", message: "Guilds must be unique" });
    }
  });

const ComparisonInput = z.object({
  championId: ChampionIdSchema,
  games: PlayerProfileGameWindowSchema.default(20),
  queues: PlayerProfileQueueSelectionSchema.optional(),
  guildIds: GuildSelectionSchema.optional(),
  /**
   * One player's row only, whatever its cohort: the Live lobby asks how one
   * friend does on the champion they are playing. A player outside the
   * viewer's scope has no row, as for any player that does not exist.
   */
  playerId: PersonRefSchema.optional(),
  cohort: ChampionComparisonCohortSchema.default("qualified"),
  sort: ChampionComparisonSortSchema.default("win_rate"),
  cursor: ChampionComparisonCursorSchema.optional(),
});

const PageScopeInput = z.object({
  games: PlayerProfileGameWindowSchema.default(20),
  queues: PlayerProfileQueueSelectionSchema.optional(),
  guildIds: GuildSelectionSchema.optional(),
});

const MatchupsInput = PageScopeInput.extend({
  championId: ChampionIdSchema,
  lane: LaneSchema,
});

const MatchupInput = z.object({
  championId: ChampionIdSchema,
  opponentChampionId: ChampionIdSchema,
  lane: LaneSchema,
  guildIds: GuildSelectionSchema.optional(),
});

const PublicMatchupInput = MatchupInput.omit({ guildIds: true });

const BuildsInput = PageScopeInput.extend({
  championId: ChampionIdSchema,
  lane: LaneSchema.optional(),
});

type MasteryRow = {
  playerId: PersonId;
  alias: string;
  guild: RowGuild | null;
  viewerLinked: boolean;
  account: {
    gameName: string | null;
    tagLine: string | null;
    region: string | null;
  };
  level: number;
  points: number;
  fetchedAt: Date;
  freshness: "fresh" | "stale";
};

export const consumerChampionRouter = router({
  index: webProcedure.input(PageScopeInput).query(async ({ ctx, input }) => {
    const { accessibleGuilds, people, servers } = await getChampionPagePeople(
      ctx.user,
      input.guildIds,
    );
    const rows = await fetchChampionIndex({
      entries: pageEntries(people),
      games: input.games,
      queues: input.queues,
    });
    return {
      qualifyingGames: QUALIFYING_GAMES,
      availableGuilds: accessibleGuilds.map((guild) => ({
        guildId: guild.id,
        name: guild.name,
      })),
      servers,
      champions: buildChampionIndex({ rows, people }),
    };
  }),
  matchups: webProcedure.input(MatchupsInput).query(async ({ ctx, input }) => {
    const { people } = await getChampionPagePeople(ctx.user, input.guildIds);
    const inputs = await fetchChampionMatchupInputs({
      championId: input.championId,
      lane: input.lane,
      entries: pageEntries(people),
      games: input.games,
      queues: input.queues,
      checkpointMs: LANE_DELTA_CHECKPOINT_MS,
    });
    return {
      champion: {
        championId: input.championId,
        name: getChampionDisplayName(input.championId),
      },
      lane: input.lane,
      matchups: buildChampionMatchups({
        lane: input.lane,
        inputs,
        people,
      }),
    };
  }),
  matchup: webProcedure
    .input(MatchupInput)
    .query(async ({ ctx, input }) => await getChampionMatchup(ctx.user, input)),
  /**
   * The public win rate of a matchup (games, patch, queue and rank bracket),
   * for the Matchup page's hero. Behind the same consumer gate as the page.
   */
  publicMatchup: webProcedure
    .input(PublicMatchupInput)
    .query(async ({ ctx, input }) => {
      await assertPlayerViewer(ctx.user);
      return await getPublicMatchup(publishedMetaReader, input);
    }),
  builds: webProcedure.input(BuildsInput).query(async ({ ctx, input }) => {
    const { people } = await getChampionPagePeople(ctx.user, input.guildIds);
    const inputs = await fetchChampionBuildInputs({
      championId: input.championId,
      lane: input.lane,
      entries: pageEntries(people),
      games: input.games,
      queues: input.queues,
    });
    return buildChampionBuilds({
      championId: input.championId,
      lane: input.lane,
      inputs,
      people,
    });
  }),
  masteryLeaderboard: webProcedure
    .input(
      z.object({
        championId: ChampionIdSchema,
        guildIds: GuildSelectionSchema.optional(),
      }),
    )
    .query(async ({ ctx, input }) => {
      const { accessibleGuilds, players } = await getScopedChampionPlayers(
        ctx.user,
        input.guildIds,
      );
      const snapshots = await getCachedChampionMasterySnapshots({
        puuids: players.flatMap((player) =>
          player.accounts.map((account) => account.puuid),
        ),
      });
      const refreshesByPuuid = new Map<
        string,
        { puuid: LeaguePuuid; region: string; fetchedAt: Date | undefined }
      >();
      for (const player of players) {
        for (const account of player.accounts) {
          const snapshot = snapshots.get(account.puuid);
          // Riot answers mastery by region, which a linked account lacks.
          if (snapshot?.freshness === "fresh" || account.region === null) {
            continue;
          }
          refreshesByPuuid.set(account.puuid, {
            puuid: account.puuid,
            region: account.region,
            fetchedAt: snapshot?.fetchedAt,
          });
        }
      }
      await Promise.allSettled(
        [...refreshesByPuuid.values()].map(async (refresh) => {
          await enqueueChampionMasteryRefresh(refresh);
        }),
      );
      const guildById = new Map(
        accessibleGuilds.map((guild) => [guild.id, guild] as const),
      );
      const rows = players.flatMap((player): MasteryRow[] => {
        const candidates = player.accounts.flatMap((account) => {
          const snapshot = snapshots.get(account.puuid);
          if (snapshot === undefined) return [];
          const mastery = masteryForChampion(
            snapshot.entries,
            input.championId,
          );
          return mastery === undefined ? [] : [{ account, snapshot, mastery }];
        });
        const best = candidates.toSorted((left, right) => {
          const points =
            right.mastery.championPoints - left.mastery.championPoints;
          return points === 0
            ? right.mastery.championLevel - left.mastery.championLevel
            : points;
        })[0];
        if (best === undefined) return [];
        return [
          {
            playerId: player.id,
            alias: player.alias,
            guild: rowGuild(player, guildById),
            viewerLinked: player.isViewer,
            account: {
              gameName: best.account.riotGameName,
              tagLine: best.account.riotTagLine,
              region: best.account.region,
            },
            level: best.mastery.championLevel,
            points: best.mastery.championPoints,
            fetchedAt: best.snapshot.fetchedAt,
            freshness: best.snapshot.freshness,
          },
        ];
      });
      const ordered = rows.toSorted((left, right) => {
        const points = right.points - left.points;
        if (points !== 0) return points;
        const level = right.level - left.level;
        if (level !== 0) return level;
        const alias = left.alias.localeCompare(right.alias);
        if (alias !== 0) return alias;
        return byGuildThenPlayer(left, right);
      });
      const accountCount = players.reduce(
        (count, player) => count + player.accounts.length,
        0,
      );
      const cachedAccountCount = players.reduce(
        (count, player) =>
          count +
          player.accounts.filter((account) => snapshots.has(account.puuid))
            .length,
        0,
      );
      return {
        champion: {
          championId: input.championId,
          name: getChampionDisplayName(input.championId),
        },
        rows: ordered.slice(0, 25),
        cachedAccountCount,
        accountCount,
      };
    }),
  compare: webProcedure.input(ComparisonInput).query(async ({ ctx, input }) => {
    const {
      accessibleGuilds,
      players: scopedPlayers,
      servers,
    } = await getScopedChampionPlayers(ctx.user, input.guildIds);
    const players =
      input.playerId === undefined
        ? scopedPlayers
        : scopedPlayers.filter((player) => player.id === input.playerId);
    const lakeRows = await fetchChampionComparisons({
      championId: input.championId,
      games: input.games,
      entries: players.map((player) => ({
        entryKey: player.id.toString(),
        puuids: player.accounts.map((account) => account.puuid),
      })),
      ...(input.queues === undefined ? {} : { queues: input.queues }),
    });
    const playerById = new Map(
      players.map((player) => [player.id.toString(), player] as const),
    );
    const guildById = new Map(
      accessibleGuilds.map((guild) => [guild.id, guild] as const),
    );
    const rows = lakeRows.map((lakeRow): ComparisonRow => {
      const player = playerById.get(lakeRow.entry_key);
      if (player === undefined) {
        throw new Error("Champion comparison returned an unrequested player");
      }
      const minutes = lakeRow.time_played / 60;
      return {
        playerId: player.id,
        alias: player.alias,
        guild: rowGuild(player, guildById),
        viewerLinked: player.isViewer,
        games: lakeRow.games,
        wins: lakeRow.wins,
        losses: lakeRow.games - lakeRow.wins,
        winRate: lakeRow.wins / lakeRow.games,
        ahead15: lakeRow.ahead15,
        last10: lakeRow.recent,
        kda: computeKda(lakeRow),
        csPerMinute: minutes > 0 ? lakeRow.creep_score / minutes : 0,
        damagePerMinute:
          minutes > 0 ? lakeRow.damage_to_champions / minutes : 0,
        goldPerMinute: minutes > 0 ? lakeRow.gold_earned / minutes : 0,
        visionPerMinute: minutes > 0 ? lakeRow.vision_score / minutes : 0,
      };
    });
    const cohortRows = rows
      .filter(
        (row) =>
          input.playerId !== undefined ||
          (input.cohort === "qualified"
            ? row.games >= QUALIFYING_GAMES
            : row.games < QUALIFYING_GAMES),
      )
      .toSorted(comparisonOrder(input.sort));
    const offset = input.cursor?.offset ?? 0;
    const page = cohortRows.slice(offset, offset + PAGE_SIZE);
    const nextOffset = offset + page.length;
    return {
      champion: {
        championId: input.championId,
        name: getChampionDisplayName(input.championId),
      },
      qualifyingGames: QUALIFYING_GAMES,
      availableGuilds: accessibleGuilds.map((guild) => ({
        guildId: guild.id,
        name: guild.name,
      })),
      servers,
      rows: page,
      nextCursor:
        nextOffset < cohortRows.length ? { offset: nextOffset } : null,
    };
  }),
});
