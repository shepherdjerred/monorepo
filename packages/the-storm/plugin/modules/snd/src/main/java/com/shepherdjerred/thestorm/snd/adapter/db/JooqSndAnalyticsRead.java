package com.shepherdjerred.thestorm.snd.adapter.db;

import static com.shepherdjerred.thestorm.snd.adapter.db.generated.Tables.SND_KIT_OWNED;
import static com.shepherdjerred.thestorm.snd.adapter.db.generated.Tables.SND_MATCH;
import static com.shepherdjerred.thestorm.snd.adapter.db.generated.Tables.SND_MATCH_EVENT;
import static com.shepherdjerred.thestorm.snd.adapter.db.generated.Tables.SND_MATCH_PLAYER;
import static com.shepherdjerred.thestorm.snd.adapter.db.generated.Tables.SND_PLAYER_KIT_STATS;
import static com.shepherdjerred.thestorm.snd.adapter.db.generated.Tables.SND_PLAYER_STATS;
import static org.jooq.impl.DSL.avg;
import static org.jooq.impl.DSL.coalesce;
import static org.jooq.impl.DSL.count;
import static org.jooq.impl.DSL.row;
import static org.jooq.impl.DSL.sum;
import static org.jooq.impl.DSL.when;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.snd.adapter.db.generated.tables.records.SndMatchPlayerRecord;
import com.shepherdjerred.thestorm.snd.adapter.db.generated.tables.records.SndMatchRecord;
import com.shepherdjerred.thestorm.snd.adapter.db.generated.tables.records.SndPlayerKitStatsRecord;
import com.shepherdjerred.thestorm.snd.app.store.SndAnalyticsRead;
import java.math.BigDecimal;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.stream.Collectors;
import org.jooq.DSLContext;
import org.jooq.impl.DSL;
import org.jspecify.annotations.Nullable;

/**
 * {@link SndAnalyticsRead} over {@code snd_match}, {@code snd_match_player}, {@code
 * snd_match_event}, {@code snd_player_stats}, {@code snd_player_kit_stats}, and {@code
 * snd_kit_owned}.
 */
public final class JooqSndAnalyticsRead implements SndAnalyticsRead {

  private final StormDatabase database;

  public JooqSndAnalyticsRead(StormDatabase database) {
    this.database = database;
  }

  private record MapPlayerTotals(int kills, int arms, int defuses) {
    static final MapPlayerTotals ZERO = new MapPlayerTotals(0, 0, 0);
  }

  @Override
  public CompletableFuture<List<RecordedName>> recordedNames() {
    return database.read(dsl ->
        dsl.select(SND_PLAYER_STATS.PLAYER, SND_PLAYER_STATS.NAME)
            .from(SND_PLAYER_STATS)
            .fetch(row -> new RecordedName(UUID.fromString(row.value1()), row.value2(), null)));
  }

  @Override
  public CompletableFuture<PlayerRwfExtras> playerExtras(UUID player) {
    var playerId = player.toString();
    var arms = coalesce(sum(SND_MATCH_PLAYER.ARMS), BigDecimal.ZERO);
    var defuses = coalesce(sum(SND_MATCH_PLAYER.DEFUSES), BigDecimal.ZERO);
    var explosions = coalesce(sum(SND_MATCH_PLAYER.EXPLOSIONS), BigDecimal.ZERO);
    var damageDealt = coalesce(sum(SND_MATCH_PLAYER.DAMAGE_DEALT), BigDecimal.ZERO);
    var shotsFired = coalesce(sum(SND_MATCH_PLAYER.SHOTS_FIRED), BigDecimal.ZERO);
    var shotsHit = coalesce(sum(SND_MATCH_PLAYER.SHOTS_HIT), BigDecimal.ZERO);
    return database.read(dsl -> {
      var row =
          dsl.select(arms, defuses, explosions, damageDealt, shotsFired, shotsHit)
              .from(SND_MATCH_PLAYER)
              .where(SND_MATCH_PLAYER.PLAYER.eq(playerId))
              .fetchSingle();
      int kitsOwned = dsl.fetchCount(SND_KIT_OWNED, SND_KIT_OWNED.PLAYER.eq(playerId));
      return new PlayerRwfExtras(
          intVal(row.value1()),
          intVal(row.value2()),
          intVal(row.value3()),
          roundedLong(row.value4()),
          intVal(row.value5()),
          intVal(row.value6()),
          kitsOwned);
    });
  }

  @Override
  public CompletableFuture<List<KitStatsRow>> kitStats(UUID player) {
    return database.read(dsl ->
        dsl
            .selectFrom(SND_PLAYER_KIT_STATS)
            .where(SND_PLAYER_KIT_STATS.PLAYER.eq(player.toString()))
            .orderBy(
                SND_PLAYER_KIT_STATS.MATCHES.desc(),
                SND_PLAYER_KIT_STATS.WINS.desc(),
                SND_PLAYER_KIT_STATS.KIT.asc())
            .fetch()
            .stream()
            .map(JooqSndAnalyticsRead::toKitStatsRow)
            .toList());
  }

  @Override
  public CompletableFuture<List<MapSummaryRow>> mapSummaries() {
    var matchesCount = count();
    var redWins = coalesce(sum(when(SND_MATCH.WINNER.eq("RED"), 1).otherwise(0)), BigDecimal.ZERO);
    var blueWins =
        coalesce(sum(when(SND_MATCH.WINNER.eq("BLUE"), 1).otherwise(0)), BigDecimal.ZERO);
    var draws = coalesce(sum(when(SND_MATCH.WINNER.isNull(), 1).otherwise(0)), BigDecimal.ZERO);
    var avgDuration =
        coalesce(
            avg(coalesce(SND_MATCH.DURATION_MS, SND_MATCH.ENDED_AT.minus(SND_MATCH.STARTED_AT))),
            BigDecimal.ZERO);
    return database.read(dsl -> {
      var playerTotalsByMap = loadMapPlayerTotals(dsl);
      return dsl.select(SND_MATCH.MAP, matchesCount, redWins, blueWins, draws, avgDuration)
          .from(SND_MATCH)
          .groupBy(SND_MATCH.MAP)
          .orderBy(matchesCount.desc(), SND_MATCH.MAP.asc())
          .fetch(row -> {
            var mapId = row.value1();
            var totals = playerTotalsByMap.getOrDefault(mapId, MapPlayerTotals.ZERO);
            return new MapSummaryRow(
                mapId,
                intOrZero(row.value2()),
                intVal(row.value3()),
                intVal(row.value4()),
                intVal(row.value5()),
                roundedLong(row.value6()),
                totals.kills(),
                totals.arms(),
                totals.defuses());
          });
    });
  }

  @Override
  public CompletableFuture<List<MatchSummary>> recentMatches(int limit) {
    if (limit < 1) {
      throw new IllegalArgumentException("limit must be positive");
    }
    return database.read(dsl -> {
      var matches =
          dsl.selectFrom(SND_MATCH)
              .orderBy(SND_MATCH.ENDED_AT.desc(), SND_MATCH.ID.asc())
              .limit(limit)
              .fetch();
      if (matches.isEmpty()) {
        return List.of();
      }
      var matchIds = matches.stream().map(SndMatchRecord::getId).toList();
      var playersByMatch = loadPlayersByMatch(dsl, matchIds);
      return matches.stream().map(match -> toMatchSummary(match, playersByMatch)).toList();
    });
  }

  @Override
  public CompletableFuture<Optional<MatchSummary>> matchDetail(UUID matchId) {
    var id = matchId.toString();
    return database.read(dsl ->
        dsl.selectFrom(SND_MATCH)
            .where(SND_MATCH.ID.eq(id))
            .fetchOptional()
            .map(match -> toMatchSummary(match, loadPlayersByMatch(dsl, List.of(id)))));
  }

  @Override
  public CompletableFuture<List<Kill>> kills(Instant since, Optional<LogEntry> after, int limit) {
    var next =
        after
            .map(last ->
                row(SND_MATCH_EVENT.MATCH_ID, SND_MATCH_EVENT.SEQ)
                    .gt(last.matchId().toString(), last.sequence()))
            .orElseGet(DSL::noCondition);
    return database.read(dsl ->
        dsl.select(
                SND_MATCH_EVENT.MATCH_ID,
                SND_MATCH_EVENT.SEQ,
                SND_MATCH_EVENT.AT,
                SND_MATCH_EVENT.ACTOR,
                SND_MATCH_EVENT.TARGET,
                SND_MATCH_EVENT.KIT,
                SND_MATCH_EVENT.CAUSE)
            .from(SND_MATCH_EVENT)
            .where(SND_MATCH_EVENT.KIND.eq("kill"))
            .and(SND_MATCH_EVENT.AT.ge(since.toEpochMilli()))
            .and(next)
            .orderBy(SND_MATCH_EVENT.MATCH_ID, SND_MATCH_EVENT.SEQ)
            .limit(limit)
            .fetch(kill -> {
              @Nullable String killer = kill.value4();
              return new Kill(
                  new LogEntry(UUID.fromString(kill.value1()), kill.value2()),
                  Instant.ofEpochMilli(kill.value3()),
                  new Fighters(
                      killer == null ? null : UUID.fromString(killer),
                      UUID.fromString(kill.value5())),
                  new KillMethod(kill.value6(), kill.value7()));
            }));
  }

  @Override
  public CompletableFuture<Set<UUID>> knownPlayers() {
    return database.read(dsl ->
        Set.copyOf(
            dsl.select(SND_PLAYER_STATS.PLAYER)
                .from(SND_PLAYER_STATS)
                .fetchSet(row -> UUID.fromString(row.value1()))));
  }

  private static Map<String, MapPlayerTotals> loadMapPlayerTotals(DSLContext dsl) {
    var totalKills = coalesce(sum(SND_MATCH_PLAYER.KILLS), BigDecimal.ZERO);
    var totalArms = coalesce(sum(SND_MATCH_PLAYER.ARMS), BigDecimal.ZERO);
    var totalDefuses = coalesce(sum(SND_MATCH_PLAYER.DEFUSES), BigDecimal.ZERO);
    var rows =
        dsl.select(SND_MATCH.MAP, totalKills, totalArms, totalDefuses)
            .from(SND_MATCH_PLAYER)
            .join(SND_MATCH)
            .on(SND_MATCH.ID.eq(SND_MATCH_PLAYER.MATCH_ID))
            .groupBy(SND_MATCH.MAP)
            .fetch();
    var totalsByMap = new HashMap<String, MapPlayerTotals>();
    for (var row : rows) {
      totalsByMap.put(
          row.value1(),
          new MapPlayerTotals(intVal(row.value2()), intVal(row.value3()), intVal(row.value4())));
    }
    return totalsByMap;
  }

  private static Map<String, List<MatchPlayerSummary>> loadPlayersByMatch(
      DSLContext dsl, List<String> matchIds) {
    var rows =
        dsl.selectFrom(SND_MATCH_PLAYER)
            .where(SND_MATCH_PLAYER.MATCH_ID.in(matchIds))
            .orderBy(
                SND_MATCH_PLAYER.TEAM.asc(),
                SND_MATCH_PLAYER.KILLS.desc(),
                SND_MATCH_PLAYER.PLAYER.asc())
            .fetch();
    if (rows.isEmpty()) {
      return Map.of();
    }
    var playerIds =
        rows.stream().map(SndMatchPlayerRecord::getPlayer).collect(Collectors.toUnmodifiableSet());
    var namesByPlayer =
        dsl.select(SND_PLAYER_STATS.PLAYER, SND_PLAYER_STATS.NAME)
            .from(SND_PLAYER_STATS)
            .where(SND_PLAYER_STATS.PLAYER.in(playerIds))
            .fetchMap(SND_PLAYER_STATS.PLAYER, SND_PLAYER_STATS.NAME);
    var grouped = new HashMap<String, List<MatchPlayerSummary>>();
    for (var row : rows) {
      grouped
          .computeIfAbsent(row.getMatchId(), _ -> new ArrayList<>())
          .add(toPlayerSummary(row, namesByPlayer));
    }
    return grouped;
  }

  private static KitStatsRow toKitStatsRow(SndPlayerKitStatsRecord row) {
    return new KitStatsRow(
        row.getKit(),
        row.getMatches(),
        row.getWins(),
        row.getLosses(),
        row.getKills(),
        row.getAssists(),
        row.getDeaths(),
        row.getBestStreak(),
        row.getTimeMs());
  }

  private static MatchSummary toMatchSummary(
      SndMatchRecord match, Map<String, List<MatchPlayerSummary>> playersByMatch) {
    var players = playersByMatch.getOrDefault(match.getId(), List.of());
    return new MatchSummary(
        UUID.fromString(match.getId()),
        match.getMap(),
        Instant.ofEpochMilli(match.getStartedAt()),
        Instant.ofEpochMilli(match.getEndedAt()),
        durationMs(match),
        match.getWinner(),
        match.getEndReason(),
        match.getHumans(),
        match.getBots(),
        players);
  }

  private static MatchPlayerSummary toPlayerSummary(
      SndMatchPlayerRecord row, Map<String, String> namesByPlayer) {
    var playerId = row.getPlayer();
    return new MatchPlayerSummary(
        UUID.fromString(playerId),
        namesByPlayer.getOrDefault(playerId, playerId),
        row.getTeam(),
        row.getKit(),
        row.getResult(),
        row.getKills(),
        row.getDeaths(),
        intOrZero(row.getAssists()),
        roundedInt(row.getDamageDealt()),
        roundedInt(row.getDamageTaken()),
        intOrZero(row.getArms()),
        intOrZero(row.getDefuses()),
        intOrZero(row.getExplosions()),
        intOrZero(row.getStreaksEarned()),
        intOrZero(row.getAbilityUses()),
        intOrZero(row.getShotsFired()),
        intOrZero(row.getShotsHit()),
        intOrZero(row.getSteaks()),
        longOrZero(row.getTimeAliveMs()),
        row.getCreditsPaid());
  }

  private static long durationMs(SndMatchRecord match) {
    @Nullable Long stored = match.getDurationMs();
    return stored != null ? stored : match.getEndedAt() - match.getStartedAt();
  }

  private static int intVal(@Nullable BigDecimal value) {
    return value == null ? 0 : value.intValue();
  }

  private static long roundedLong(@Nullable BigDecimal value) {
    return value == null ? 0L : Math.round(value.doubleValue());
  }

  private static int roundedInt(@Nullable Double value) {
    return value == null ? 0 : (int) Math.round(value);
  }

  private static int intOrZero(@Nullable Integer value) {
    return value == null ? 0 : value;
  }

  private static long longOrZero(@Nullable Long value) {
    return value == null ? 0L : value;
  }
}
