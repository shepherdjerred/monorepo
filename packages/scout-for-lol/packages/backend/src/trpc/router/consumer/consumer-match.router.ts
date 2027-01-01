import { z } from "zod";
import { TRPCError } from "@trpc/server";
import {
  RiotMatchIdSchema,
  PersonRefSchema,
  TimelineCursorSchema,
  TimelineEventFilterSchema,
  isArenaQueueOrMode,
  type PersonId,
} from "@scout-for-lol/data";
import type { AccountUser } from "#src/lib/account-user.ts";
import type { DiscordGuildId } from "@scout-for-lol/domain/identity/discord.ts";
import {
  findPersonRef,
  loadPeopleInScope,
  type ScopedPlayer as PlayerInScope,
} from "#src/lib/viewer/people-in-scope.ts";
import { assertPlayerViewer } from "#src/consumer/viewer/player-viewer.ts";
import { viewerGuilds } from "#src/lib/viewer/scope.ts";
import { resolveMatchAliasesByPuuid } from "#src/trpc/router/consumer/consumer-match-aliases.ts";
import {
  groupPeople,
  personOfPlayer,
  personOfViewer,
  personPuuids,
} from "#src/lib/player-profile/people.ts";
import { arenaAugmentsFromLakeRow } from "#src/report-lake/arena.ts";
import {
  matchRowChampionName,
  matchRowLoadout,
  orderMatchRows,
} from "#src/explore-match/match-row-view.ts";
import { normalizeRiotIdPart } from "#src/explore-match/match-view.ts";
import {
  fetchFullMatch,
  fetchTimelineChartFrames,
  type LakeMatchParticipantRow,
} from "#src/reports/duckdb/consumer/profile-lake-reads.ts";
import { fetchMatchDetailRead } from "#src/reports/duckdb/consumer/match-detail-reads.ts";
import { fetchMatchStoryRead } from "#src/reports/duckdb/consumer/match-story-reads.ts";
import { buildGoldLead } from "#src/trpc/router/consumer/match-gold-lead.ts";
import {
  loadMatchLpDeltas,
  type MatchLpDelta,
} from "#src/trpc/router/consumer/match-lp-delta.ts";
import {
  buildMatchStory,
  matchWasRemade,
} from "#src/trpc/router/consumer/consumer-match-story.ts";
import { teamObjectives } from "#src/trpc/router/consumer/match-team-objectives.ts";
import {
  buildRoleMatchups,
  LANE_DELTA_CHECKPOINT_MS,
} from "#src/reports/lanes/role-matchups.ts";
import {
  fetchMatchTimelineEvents,
  fetchMatchReviewTimeline,
  fetchMatchTimelineFrames,
  MATCH_KEY_EVENT_TYPES,
} from "#src/trpc/router/match-timeline.ts";
import { webProcedure, router } from "#src/trpc/trpc.ts";

const MatchInput = z.object({
  playerId: PersonRefSchema,
  matchId: RiotMatchIdSchema,
});

const TimelinePageInput = MatchInput.extend({
  participantIds: TimelineEventFilterSchema.shape.participantIds,
  cursor: TimelineCursorSchema.optional(),
});

const TimelineEventPageInput = TimelinePageInput.extend({
  eventTypes: TimelineEventFilterSchema.shape.eventTypes,
});

type AuthorizedMatch = {
  player: { id: PersonId; puuids: Set<string> };
  /** Every account of the signed-in viewer's person in the scoped servers. */
  viewerPuuids: Set<string>;
  rows: LakeMatchParticipantRow[];
  aliasesByPuuid: Map<
    string,
    { playerId: PersonId; alias: string; guildName: string | null }[]
  >;
};

type ScopedPlayer = {
  guilds: readonly { id: DiscordGuildId; name: string }[];
  people: readonly PlayerInScope[];
  player: {
    id: PersonId;
    serverId: DiscordGuildId | null;
    puuids: Set<string>;
  };
  viewerPuuids: Set<string>;
};

/**
 * The viewer's guilds, the person the named player row belongs to and the
 * viewer themself, before any lake read. Both are resolved as every consumer
 * page resolves a person (`groupPeople`), over the rows in the viewer's scoped
 * servers only: a game on any account of the person opens through any of
 * their row ids, and a row or account outside that scope is never reached.
 */
async function findScopedPlayer(
  user: AccountUser,
  input: z.infer<typeof MatchInput>,
): Promise<ScopedPlayer> {
  const viewer = await assertPlayerViewer(user);
  const players = await loadPeopleInScope(viewer);
  const selected = findPersonRef(players, input.playerId);
  if (selected === undefined) {
    if (viewer.servers.state === "unavailable") throw viewer.servers.error;
    throw new TRPCError({ code: "NOT_FOUND", message: "Match was not found" });
  }
  const people = groupPeople(players);
  const person = personOfPlayer(people, selected.id);
  if (person === undefined) {
    throw new Error("A player in scope belongs to no person");
  }
  return {
    guilds: viewerGuilds(viewer),
    people: players,
    viewerPuuids: new Set<string>(personPuuids(personOfViewer(people) ?? [])),
    player: {
      id: selected.id,
      serverId: selected.serverId,
      puuids: new Set<string>(personPuuids(person)),
    },
  };
}

/**
 * Confirms the person played in the match, on any of their accounts, and names
 * the tracked participants.
 */
function completeAuthorization(
  scoped: ScopedPlayer,
  rows: LakeMatchParticipantRow[],
): AuthorizedMatch {
  const { guilds, people, player, viewerPuuids } = scoped;
  if (!rows.some((row) => isPlayerRow(row, player.puuids))) {
    throw new TRPCError({ code: "NOT_FOUND", message: "Match was not found" });
  }
  const aliasesByPuuid = resolveMatchAliasesByPuuid({
    guilds,
    people,
    rows,
    preferredServerId: player.serverId,
  });
  return { player, viewerPuuids, rows, aliasesByPuuid };
}

async function authorizeMatch(
  user: AccountUser,
  input: z.infer<typeof MatchInput>,
): Promise<AuthorizedMatch> {
  const scoped = await findScopedPlayer(user, input);
  const rows = await fetchFullMatch({ matchId: input.matchId });
  return completeAuthorization(scoped, rows);
}

/** Whether a roster row is one of these accounts; a non-player row never is. */
function isPlayerRow(
  row: Pick<LakeMatchParticipantRow, "puuid">,
  puuids: ReadonlySet<string>,
): boolean {
  return row.puuid !== null && puuids.has(row.puuid);
}

function teamTotals(rows: LakeMatchParticipantRow[]) {
  const totals = new Map<number, { kills: number; damage: number }>();
  for (const row of rows) {
    const current = totals.get(row.team_id) ?? { kills: 0, damage: 0 };
    current.kills += row.kills;
    current.damage += row.total_damage_dealt_to_champions;
    totals.set(row.team_id, current);
  }
  return totals;
}

function ratio(part: number, total: number): number | null {
  return total > 0 ? part / total : null;
}

function matchView(
  match: AuthorizedMatch,
  lpByPuuid: ReadonlyMap<string, MatchLpDelta>,
) {
  const first = match.rows[0];
  if (first === undefined) {
    throw new Error("Authorized match has no participants");
  }
  const totals = teamTotals(match.rows);
  const participants = orderMatchRows(match.rows).map((row) => {
    const team = totals.get(row.team_id);
    if (team === undefined) {
      throw new Error("Match participant has no team totals");
    }
    return {
      participantId: row.participant_id,
      teamId: row.team_id,
      subteamId: row.player_subteam_id,
      placement: row.subteam_placement ?? row.placement,
      augments: arenaAugmentsFromLakeRow(row),
      selectedPlayer: isPlayerRow(row, match.player.puuids),
      /** This participant is the signed-in viewer, whoever the page is about. */
      isViewer: isPlayerRow(row, match.viewerPuuids),
      riotId: {
        gameName: normalizeRiotIdPart(row.riot_id_game_name),
        tagLine: normalizeRiotIdPart(row.riot_id_tagline),
      },
      championId: row.champion_id,
      championName: matchRowChampionName(row),
      position: row.team_position,
      win: row.win,
      kills: row.kills,
      deaths: row.deaths,
      assists: row.assists,
      creepScore: row.creep_score,
      goldEarned: row.gold_earned,
      visionScore: row.vision_score,
      damageToChampions: row.total_damage_dealt_to_champions,
      killParticipation: ratio(row.kills + row.assists, team.kills),
      damageShare: ratio(row.total_damage_dealt_to_champions, team.damage),
      objectives: {
        turrets: row.turret_kills,
        inhibitors: row.inhibitor_kills,
        barons: row.baron_kills,
        dragons: row.dragon_kills,
      },
      loadout: matchRowLoadout(row),
      scoutAliases:
        row.puuid === null ? [] : (match.aliasesByPuuid.get(row.puuid) ?? []),
      lpDelta: row.puuid === null ? null : (lpByPuuid.get(row.puuid) ?? null),
    };
  });
  const arenaSubteamIds = isArenaQueueOrMode(first.queue_id, first.game_mode)
    ? match.rows.map((row) => {
        if (row.player_subteam_id === null) {
          throw new Error(
            `Arena match ${first.match_id} is missing a participant subteam ID`,
          );
        }
        return row.player_subteam_id;
      })
    : null;
  const teams = [...new Set(match.rows.map((row) => row.team_id))].map(
    (teamId) => {
      const teamRows = participants.filter(
        (participant) => participant.teamId === teamId,
      );
      const teamFirst = teamRows[0];
      if (teamFirst === undefined) {
        throw new Error("Match team has no participants");
      }
      return {
        teamId,
        win: teamFirst.win,
        participants: teamRows,
        objectives: teamObjectives(teamRows),
      };
    },
  );
  return {
    matchId: first.match_id,
    gameCreationMs: first.game_creation_ms,
    gameDurationSeconds: first.game_duration_seconds,
    queue: first.queue,
    queueId: first.queue_id,
    remake: matchWasRemade(match.rows),
    gameMode: first.game_mode,
    gameType: first.game_type,
    gameVersion: first.game_version,
    mapId: first.map_id,
    arenaSubteams:
      arenaSubteamIds === null
        ? null
        : [...new Set(arenaSubteamIds)]
            .map((subteamId) => ({
              subteamId,
              participants: participants.filter(
                (participant) => participant.subteamId === subteamId,
              ),
            }))
            .toSorted(
              (left, right) =>
                (left.participants[0]?.placement ?? Number.MAX_SAFE_INTEGER) -
                (right.participants[0]?.placement ?? Number.MAX_SAFE_INTEGER),
            ),
    teams,
  };
}

export const consumerMatchRouter = router({
  detail: webProcedure.input(MatchInput).query(async ({ ctx, input }) => {
    const scoped = await findScopedPlayer(ctx.user, input);
    // One lake slot for the roster and the timeline reads. Nothing read here
    // reaches the caller until the roster confirms the viewer's player played.
    const read = await fetchMatchDetailRead({
      matchId: input.matchId,
      checkpointMs: LANE_DELTA_CHECKPOINT_MS,
      keyEventTypes: MATCH_KEY_EVENT_TYPES,
    });
    const authorized = completeAuthorization(scoped, read.rows);
    const first = authorized.rows[0];
    if (first === undefined) {
      throw new Error("Authorized match has no participants");
    }
    const lpByPuuid = await loadMatchLpDeltas({
      matchId: input.matchId,
      queueId: first.queue_id,
      remake: matchWasRemade(authorized.rows),
      puuids: [...authorized.aliasesByPuuid.keys()],
    });
    return {
      match: {
        ...matchView(authorized, lpByPuuid),
        roleMatchups: buildRoleMatchups({
          rows: authorized.rows,
          frames: read.laneDeltaFrames,
        }),
      },
      timeline: { coverage: read.coverage, keyEvents: read.keyEvents },
    };
  }),

  events: webProcedure
    .input(TimelineEventPageInput)
    .query(async ({ ctx, input }) => {
      await authorizeMatch(ctx.user, input);
      return await fetchMatchTimelineEvents(input);
    }),

  frames: webProcedure
    .input(TimelinePageInput)
    .query(async ({ ctx, input }) => {
      await authorizeMatch(ctx.user, input);
      return await fetchMatchTimelineFrames(input);
    }),

  reviewTimeline: webProcedure
    .input(MatchInput)
    .query(async ({ ctx, input }) => {
      await authorizeMatch(ctx.user, input);
      return await fetchMatchReviewTimeline({ matchId: input.matchId });
    }),

  chartSeries: webProcedure.input(MatchInput).query(async ({ ctx, input }) => {
    const authorized = await authorizeMatch(ctx.user, input);
    const frames = await fetchTimelineChartFrames({
      matchId: input.matchId,
    });
    const teamByParticipant = new Map(
      authorized.rows.map((row) => [row.participant_id, row.team_id] as const),
    );
    const selectedParticipants = new Set(
      authorized.rows
        .filter((row) => isPlayerRow(row, authorized.player.puuids))
        .map((row) => row.participant_id),
    );
    const points = new Map<
      number,
      {
        teamGold: Map<number, number>;
        selectedGold: number | null;
        selectedXp: number | null;
      }
    >();
    for (const frame of frames) {
      const teamId = teamByParticipant.get(frame.participant_id);
      if (teamId === undefined) {
        throw new Error("Timeline frame references an unknown participant");
      }
      const point = points.get(frame.frame_timestamp_ms) ?? {
        teamGold: new Map<number, number>(),
        selectedGold: null,
        selectedXp: null,
      };
      point.teamGold.set(
        teamId,
        (point.teamGold.get(teamId) ?? 0) + frame.total_gold,
      );
      if (selectedParticipants.has(frame.participant_id)) {
        point.selectedGold = frame.total_gold;
        point.selectedXp = frame.xp;
      }
      points.set(frame.frame_timestamp_ms, point);
    }
    const viewerTeamId = authorized.rows.find((row) =>
      isPlayerRow(row, authorized.player.puuids),
    )?.team_id;
    return {
      goldLead:
        viewerTeamId === undefined
          ? null
          : buildGoldLead({
              frames,
              teamByParticipant: new Map(
                [...teamByParticipant].flatMap(([id, teamId]) =>
                  id === null ? [] : [[id, teamId] as const],
                ),
              ),
              viewerTeamId,
            }),
      points: [...points.entries()]
        .toSorted(([left], [right]) => left - right)
        .map(([timestampMs, point]) => ({
          timestampMs,
          teamGold: [...point.teamGold.entries()]
            .toSorted(([left], [right]) => left - right)
            .map(([teamId, gold]) => ({ teamId, gold })),
          selectedGold: point.selectedGold,
          selectedXp: point.selectedXp,
        })),
    };
  }),

  story: webProcedure.input(MatchInput).query(async ({ ctx, input }) => {
    const scoped = await findScopedPlayer(ctx.user, input);
    // One lake slot for the roster and the whole timeline. Nothing read here
    // reaches the caller until the roster confirms the viewer's player played.
    const read = await fetchMatchStoryRead({ matchId: input.matchId });
    const authorized = completeAuthorization(scoped, read.rows);
    return buildMatchStory({
      read,
      aliasesByPuuid: authorized.aliasesByPuuid,
      viewerPuuids: authorized.player.puuids,
    });
  }),
});
