import type {
  AccountLakeRow,
  CachedLeaderboard,
  CanonicalMatch,
  CanonicalParticipant,
  CompetitionRankHistoryLakeRow,
  MatchLakeRow,
  MatchTeamBanLakeRow,
  MatchTeamLakeRow,
  PrematchLakeRow,
  RawCurrentGameInfo,
} from "@scout-for-lol/data";
import {
  BOT_PARTICIPANT_PUUID,
  canonicalMatchCreatedAt,
  canonicalMatchTournamentCode,
  computeKda,
  matchCoverageOf,
  matchDataSourceOf,
  participantKindOf,
  rankToLeaguePoints,
  resolveQueueTypeFromGame,
} from "@scout-for-lol/data";
import type { Prisma } from "#generated/prisma/client/index.js";
import { participantAugmentLakeFields } from "#src/report-lake/arena.ts";
import { lakeMonth, lakeTimestamp } from "#src/report-lake/schema.ts";
import { participantLoadoutLakeRow } from "#src/report-lake/loadout.ts";

/**
 * Flatten raw Riot documents into report-lake rows.
 *
 * These are the ONLY places lake rows are produced (staging appends at ingest
 * and compaction rebuilds), so the derivations below define lake semantics.
 *
 * A match is a Match-V5 document or an end-of-game record. The record's rows
 * say so in `coverage` and carry `NULL` for what it does not state: the
 * participant number, creation time, game version, the unstated team
 * objectives and firsts, and the bans (no ban rows). Its `month` partition
 * comes from the game's start, the closest stated instant.
 */

type AccountWithPlayer = Prisma.AccountGetPayload<{
  include: { player: true };
}>;

function participantKda(participant: CanonicalParticipant): number {
  return computeKda(participant);
}

function participantCreepScore(participant: CanonicalParticipant): number {
  return participant.totalMinionsKilled + participant.neutralMinionsKilled;
}

function participantSurrendered(participant: CanonicalParticipant): boolean {
  return participant.gameEndedInSurrender || participant.teamEarlySurrendered;
}

function participantEarlySurrendered(
  participant: CanonicalParticipant,
): boolean {
  return (
    participant.gameEndedInEarlySurrender || participant.teamEarlySurrendered
  );
}

/**
 * Summoner spells and the rune page. Riot lists the primary tree then the
 * secondary; perk0 is the keystone. A mode without runes (Arena) records no
 * styles, which stays NULL rather than a made-up page.
 */
function participantLoadout(participant: CanonicalParticipant) {
  const loadout = participantLoadoutLakeRow(participant);
  return {
    summoner1_id: participant.summoner1Id,
    summoner2_id: participant.summoner2Id,
    perk_primary_style: loadout.primary_rune_style_id,
    perk_sub_style: loadout.secondary_rune_style_id,
    perk0: loadout.primary_rune_0_id,
    perk1: loadout.primary_rune_1_id,
    perk2: loadout.primary_rune_2_id,
    perk3: loadout.primary_rune_3_id,
    perk4: loadout.secondary_rune_0_id,
    perk5: loadout.secondary_rune_1_id,
    stat_perk_offense: loadout.stat_perk_offense_id,
    stat_perk_flex: loadout.stat_perk_flex_id,
    stat_perk_defense: loadout.stat_perk_defense_id,
  };
}

export function flattenMatch(match: CanonicalMatch): MatchLakeRow[] {
  const queue =
    resolveQueueTypeFromGame(
      match.info.queueId,
      match.info.gameMode,
      match.info.gameType,
      canonicalMatchTournamentCode(match),
    ) ?? null;
  const matchId = match.metadata.matchId;

  // Every participant gets a row, bots and unresolved players included: a
  // non-player row has a NULL puuid and says what it is in participant_kind.
  // A League-client UUID is never copied, so it cannot reach the lake.
  return match.info.participants.map((participant) => ({
    match_id: matchId,
    game_id: match.info.gameId.toString(),
    platform_id: match.info.platformId,
    month: lakeMonth(canonicalMatchCreatedAt(match)),
    game_creation_at:
      match.info.gameCreation === null
        ? null
        : lakeTimestamp(match.info.gameCreation),
    game_start_at: lakeTimestamp(match.info.gameStartTimestamp),
    game_end_at: lakeTimestamp(match.info.gameEndTimestamp),
    game_duration_seconds: match.info.gameDuration,
    queue_id: match.info.queueId,
    queue,
    game_mode: match.info.gameMode,
    game_type: match.info.gameType,
    game_version: match.info.gameVersion,
    data_source: matchDataSourceOf(match.metadata),
    coverage: matchCoverageOf(match.metadata),
    end_of_game_result: match.info.endOfGameResult ?? null,
    map_id: match.info.mapId,
    puuid:
      participant.puuid === BOT_PARTICIPANT_PUUID ? null : participant.puuid,
    participant_kind: participantKindOf(participant),
    participant_id: participant.participantId,
    team_id: participant.teamId,
    riot_id_game_name: participant.riotIdGameName ?? null,
    riot_id_tagline: participant.riotIdTagline,
    summoner_name: participant.summonerName ?? null,
    champion_id: participant.championId,
    champion_name: participant.championName,
    team_position: participant.teamPosition,
    individual_position: participant.individualPosition,
    lane: participant.lane ?? null,
    role: participant.role ?? null,
    ...participantLoadoutLakeRow(participant),
    win: participant.win,
    surrendered: participantSurrendered(participant),
    early_surrendered: participantEarlySurrendered(participant),
    game_ended_in_surrender: participant.gameEndedInSurrender,
    game_ended_in_early_surrender: participant.gameEndedInEarlySurrender,
    team_early_surrendered: participant.teamEarlySurrendered,
    kills: participant.kills,
    deaths: participant.deaths,
    assists: participant.assists,
    kda: participantKda(participant),
    creep_score: participantCreepScore(participant),
    total_minions_killed: participant.totalMinionsKilled,
    neutral_minions_killed: participant.neutralMinionsKilled,
    gold_earned: participant.goldEarned,
    gold_spent: participant.goldSpent,
    total_damage_dealt: participant.totalDamageDealt,
    total_damage_dealt_to_champions: participant.totalDamageDealtToChampions,
    magic_damage_dealt_to_champions: participant.magicDamageDealtToChampions,
    physical_damage_dealt_to_champions:
      participant.physicalDamageDealtToChampions,
    true_damage_dealt_to_champions: participant.trueDamageDealtToChampions,
    total_damage_taken: participant.totalDamageTaken,
    damage_self_mitigated: participant.damageSelfMitigated,
    damage_dealt_to_objectives: participant.damageDealtToObjectives,
    damage_dealt_to_turrets: participant.damageDealtToTurrets,
    total_heal: participant.totalHeal,
    total_heals_on_teammates: participant.totalHealsOnTeammates,
    vision_score: participant.visionScore,
    wards_placed: participant.wardsPlaced,
    wards_killed: participant.wardsKilled,
    vision_wards_bought_in_game: participant.visionWardsBoughtInGame,
    detector_wards_placed: participant.detectorWardsPlaced,
    all_in_pings: participant.allInPings,
    assist_me_pings: participant.assistMePings,
    basic_pings: participant.basicPings,
    command_pings: participant.commandPings,
    danger_pings: participant.dangerPings,
    enemy_missing_pings: participant.enemyMissingPings,
    enemy_vision_pings: participant.enemyVisionPings,
    get_back_pings: participant.getBackPings,
    hold_pings: participant.holdPings,
    need_vision_pings: participant.needVisionPings,
    on_my_way_pings: participant.onMyWayPings,
    push_pings: participant.pushPings,
    vision_cleared_pings: participant.visionClearedPings,
    double_kills: participant.doubleKills,
    triple_kills: participant.tripleKills,
    quadra_kills: participant.quadraKills,
    penta_kills: participant.pentaKills,
    largest_multi_kill: participant.largestMultiKill,
    killing_sprees: participant.killingSprees,
    first_blood_kill: participant.firstBloodKill,
    champ_level: participant.champLevel,
    champ_experience: participant.champExperience,
    time_played: participant.timePlayed,
    total_time_spent_dead: participant.totalTimeSpentDead,
    longest_time_spent_living: participant.longestTimeSpentLiving,
    time_ccing_others: participant.timeCCingOthers,
    turret_kills: participant.turretKills,
    inhibitor_kills: participant.inhibitorKills,
    baron_kills: participant.baronKills,
    dragon_kills: participant.dragonKills,
    placement: participant.placement ?? null,
    subteam_placement: participant.subteamPlacement ?? null,
    player_subteam_id: participant.playerSubteamId ?? null,
    item0: participant.item0,
    item1: participant.item1,
    item2: participant.item2,
    item3: participant.item3,
    item4: participant.item4,
    item5: participant.item5,
    item6: participant.item6,
    ...participantAugmentLakeFields(participant),
    ...participantLoadout(participant),
  }));
}

function isArenaMatch(match: CanonicalMatch): boolean {
  return (
    resolveQueueTypeFromGame(
      match.info.queueId,
      match.info.gameMode,
      match.info.gameType,
      canonicalMatchTournamentCode(match),
    ) === "arena"
  );
}

export function flattenMatchTeams(match: CanonicalMatch): MatchTeamLakeRow[] {
  // Arena's raw `teams` are keyed by the two sides (100 and 0), while
  // participants are keyed by eight player subteams (1 through 8). There is
  // no truthful team-level aggregate to expose until Riot supplies matching
  // subteam rows, so omit this relation rather than publishing misleading
  // joins.
  if (isArenaMatch(match)) return [];
  const matchId = match.metadata.matchId;
  const month = lakeMonth(canonicalMatchCreatedAt(match));
  return match.info.teams.map((team) => ({
    match_id: matchId,
    month,
    team_id: team.teamId,
    win: team.win,
    baron_kills: team.objectives.baron.kills,
    first_baron: team.objectives.baron.first,
    champion_kills: team.objectives.champion.kills,
    first_champion_kill: team.objectives.champion.first,
    dragon_kills: team.objectives.dragon.kills,
    first_dragon: team.objectives.dragon.first,
    inhibitor_kills: team.objectives.inhibitor.kills,
    first_inhibitor: team.objectives.inhibitor.first,
    rift_herald_kills: team.objectives.riftHerald.kills,
    first_rift_herald: team.objectives.riftHerald.first,
    tower_kills: team.objectives.tower.kills,
    first_tower: team.objectives.tower.first,
    void_grub_kills: team.objectives.horde?.kills ?? null,
    first_void_grub: team.objectives.horde?.first ?? null,
    atakhan_kills: team.objectives.atakhan?.kills ?? null,
    first_atakhan: team.objectives.atakhan?.first ?? null,
    epic_monster_feat_state: team.feats?.EPIC_MONSTER_KILL.featState ?? null,
    first_blood_feat_state: team.feats?.FIRST_BLOOD.featState ?? null,
    first_turret_feat_state: team.feats?.FIRST_TURRET.featState ?? null,
  }));
}

export function flattenMatchTeamBans(
  match: CanonicalMatch,
): MatchTeamBanLakeRow[] {
  if (isArenaMatch(match)) return [];
  const matchId = match.metadata.matchId;
  const month = lakeMonth(canonicalMatchCreatedAt(match));
  // An end-of-game record's bans are `null` unless gameflow stated them.
  return match.info.teams.flatMap((team) =>
    (team.bans ?? []).map((ban) => ({
      match_id: matchId,
      month,
      team_id: team.teamId,
      pick_turn: ban.pickTurn,
      champion_id: ban.championId,
    })),
  );
}

/**
 * Flatten a spectator observation. A bot gets a row with a NULL puuid, so
 * pre-match data covers bot games too. A privacy-scrubbed player (null puuid,
 * not a bot) is skipped: a hidden player stays hidden, and Riot's stand-in
 * Riot ID for one is the champion's name, which must not read as a person.
 */
export function flattenPrematch(
  gameInfo: RawCurrentGameInfo,
  observedAt: Date,
): PrematchLakeRow[] {
  const queue =
    resolveQueueTypeFromGame(
      gameInfo.gameQueueConfigId,
      gameInfo.gameMode,
      gameInfo.gameType,
    ) ?? null;
  const dedupeKey = `${gameInfo.platformId}:${gameInfo.gameId.toString()}`;
  const observedMs = observedAt.getTime();
  const gameStartAt =
    gameInfo.gameStartTime > 0 ? lakeTimestamp(gameInfo.gameStartTime) : null;

  return gameInfo.participants.flatMap((participant): PrematchLakeRow[] => {
    if (participant.puuid === null && !participant.bot) {
      return [];
    }
    return [
      {
        dedupe_key: dedupeKey,
        game_id: gameInfo.gameId.toString(),
        platform_id: gameInfo.platformId,
        month: lakeMonth(observedMs),
        observed_at: lakeTimestamp(observedMs),
        game_start_at: gameStartAt,
        queue_id: gameInfo.gameQueueConfigId,
        queue,
        game_mode: gameInfo.gameMode,
        game_type: gameInfo.gameType,
        map_id: gameInfo.mapId,
        puuid: participant.bot ? null : participant.puuid,
        team_id: participant.teamId,
        player_subteam_id: participant.playerSubteamId ?? null,
        champion_id: participant.championId,
        riot_id: participant.riotId,
        summoner_name: participant.summonerName ?? null,
        selected_skin_index: participant.lastSelectedSkinIndex,
        bot: participant.bot,
      },
    ];
  });
}

export function accountToLakeRow(account: AccountWithPlayer): AccountLakeRow {
  return {
    server_id: account.serverId,
    puuid: account.puuid,
    account_id: account.id,
    account_alias: account.alias,
    region: account.region,
    player_id: account.player.id,
    player_alias: account.player.alias,
    discord_id: account.player.discordId,
  };
}

export function flattenCompetitionRankHistory(
  leaderboard: CachedLeaderboard,
): CompetitionRankHistoryLakeRow[] {
  const calculatedAt = new Date(leaderboard.calculatedAt);
  return leaderboard.entries.map((entry) => ({
    competition_id: leaderboard.competitionId,
    calculated_at: lakeTimestamp(calculatedAt.getTime()),
    month: lakeMonth(calculatedAt.getTime()),
    player_id: entry.playerId,
    player_name: entry.playerName,
    score:
      typeof entry.score === "number"
        ? entry.score
        : rankToLeaguePoints(entry.score),
    rank: entry.rank,
  }));
}
