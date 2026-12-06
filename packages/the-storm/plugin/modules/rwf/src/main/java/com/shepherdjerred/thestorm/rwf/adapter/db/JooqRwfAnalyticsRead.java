package com.shepherdjerred.thestorm.rwf.adapter.db;

import static com.shepherdjerred.thestorm.rwf.adapter.db.generated.Tables.RWF_KIT_OWNED;
import static com.shepherdjerred.thestorm.rwf.adapter.db.generated.Tables.RWF_MATCH;
import static com.shepherdjerred.thestorm.rwf.adapter.db.generated.Tables.RWF_MATCH_PLAYER;
import static com.shepherdjerred.thestorm.rwf.adapter.db.generated.Tables.RWF_PLAYER_KIT_STATS;
import static com.shepherdjerred.thestorm.rwf.adapter.db.generated.Tables.RWF_PLAYER_STATS;
import static org.jooq.impl.DSL.avg;
import static org.jooq.impl.DSL.coalesce;
import static org.jooq.impl.DSL.count;
import static org.jooq.impl.DSL.sum;
import static org.jooq.impl.DSL.when;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.rwf.adapter.db.generated.tables.records.RwfMatchPlayerRecord;
import com.shepherdjerred.thestorm.rwf.adapter.db.generated.tables.records.RwfMatchRecord;
import com.shepherdjerred.thestorm.rwf.adapter.db.generated.tables.records.RwfPlayerKitStatsRecord;
import com.shepherdjerred.thestorm.rwf.app.store.RwfAnalyticsRead;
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
import org.jspecify.annotations.Nullable;

/**
 * {@link RwfAnalyticsRead} over {@code rwf_match}, {@code rwf_match_player}, {@code
 * rwf_player_stats}, {@code rwf_player_kit_stats}, and {@code rwf_kit_owned}.
 */
public final class JooqRwfAnalyticsRead implements RwfAnalyticsRead {

  private final StormDatabase database;

  public JooqRwfAnalyticsRead(StormDatabase database) {
    this.database = database;
  }

  private record MapPlayerTotals(int kills, int arms, int defuses) {
    static final MapPlayerTotals ZERO = new MapPlayerTotals(0, 0, 0);
  }

  @Override
  public CompletableFuture<PlayerRwfExtras> playerExtras(UUID player) {
    var playerId = player.toString();
    var arms = coalesce(sum(RWF_MATCH_PLAYER.ARMS), BigDecimal.ZERO);
    var defuses = coalesce(sum(RWF_MATCH_PLAYER.DEFUSES), BigDecimal.ZERO);
    var explosions = coalesce(sum(RWF_MATCH_PLAYER.EXPLOSIONS), BigDecimal.ZERO);
    var damageDealt = coalesce(sum(RWF_MATCH_PLAYER.DAMAGE_DEALT), BigDecimal.ZERO);
    var shotsFired = coalesce(sum(RWF_MATCH_PLAYER.SHOTS_FIRED), BigDecimal.ZERO);
    var shotsHit = coalesce(sum(RWF_MATCH_PLAYER.SHOTS_HIT), BigDecimal.ZERO);
    return database.read(dsl -> {
      var row =
          dsl.select(arms, defuses, explosions, damageDealt, shotsFired, shotsHit)
              .from(RWF_MATCH_PLAYER)
              .where(RWF_MATCH_PLAYER.PLAYER.eq(playerId))
              .fetchSingle();
      int kitsOwned = dsl.fetchCount(RWF_KIT_OWNED, RWF_KIT_OWNED.PLAYER.eq(playerId));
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
            .selectFrom(RWF_PLAYER_KIT_STATS)
            .where(RWF_PLAYER_KIT_STATS.PLAYER.eq(player.toString()))
            .orderBy(
                RWF_PLAYER_KIT_STATS.MATCHES.desc(),
                RWF_PLAYER_KIT_STATS.WINS.desc(),
                RWF_PLAYER_KIT_STATS.KIT.asc())
            .fetch()
            .stream()
            .map(JooqRwfAnalyticsRead::toKitStatsRow)
            .toList());
  }

  @Override
  public CompletableFuture<List<MapSummaryRow>> mapSummaries() {
    var matchesCount = count();
    var redWins = coalesce(sum(when(RWF_MATCH.WINNER.eq("RED"), 1).otherwise(0)), BigDecimal.ZERO);
    var blueWins =
        coalesce(sum(when(RWF_MATCH.WINNER.eq("BLUE"), 1).otherwise(0)), BigDecimal.ZERO);
    var draws = coalesce(sum(when(RWF_MATCH.WINNER.isNull(), 1).otherwise(0)), BigDecimal.ZERO);
    var avgDuration =
        coalesce(
            avg(coalesce(RWF_MATCH.DURATION_MS, RWF_MATCH.ENDED_AT.minus(RWF_MATCH.STARTED_AT))),
            BigDecimal.ZERO);
    return database.read(dsl -> {
      var playerTotalsByMap = loadMapPlayerTotals(dsl);
      return dsl.select(RWF_MATCH.MAP, matchesCount, redWins, blueWins, draws, avgDuration)
          .from(RWF_MATCH)
          .groupBy(RWF_MATCH.MAP)
          .orderBy(matchesCount.desc(), RWF_MATCH.MAP.asc())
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
          dsl.selectFrom(RWF_MATCH)
              .orderBy(RWF_MATCH.ENDED_AT.desc(), RWF_MATCH.ID.asc())
              .limit(limit)
              .fetch();
      if (matches.isEmpty()) {
        return List.of();
      }
      var matchIds = matches.stream().map(RwfMatchRecord::getId).toList();
      var playersByMatch = loadPlayersByMatch(dsl, matchIds);
      return matches.stream().map(match -> toMatchSummary(match, playersByMatch)).toList();
    });
  }

  @Override
  public CompletableFuture<Optional<MatchSummary>> matchDetail(UUID matchId) {
    var id = matchId.toString();
    return database.read(dsl ->
        dsl.selectFrom(RWF_MATCH)
            .where(RWF_MATCH.ID.eq(id))
            .fetchOptional()
            .map(match -> toMatchSummary(match, loadPlayersByMatch(dsl, List.of(id)))));
  }

  @Override
  public CompletableFuture<Set<UUID>> knownPlayers() {
    return database.read(dsl ->
        Set.copyOf(
            dsl.select(RWF_PLAYER_STATS.PLAYER)
                .from(RWF_PLAYER_STATS)
                .fetchSet(row -> UUID.fromString(row.value1()))));
  }

  private static Map<String, MapPlayerTotals> loadMapPlayerTotals(DSLContext dsl) {
    var totalKills = coalesce(sum(RWF_MATCH_PLAYER.KILLS), BigDecimal.ZERO);
    var totalArms = coalesce(sum(RWF_MATCH_PLAYER.ARMS), BigDecimal.ZERO);
    var totalDefuses = coalesce(sum(RWF_MATCH_PLAYER.DEFUSES), BigDecimal.ZERO);
    var rows =
        dsl.select(RWF_MATCH.MAP, totalKills, totalArms, totalDefuses)
            .from(RWF_MATCH_PLAYER)
            .join(RWF_MATCH)
            .on(RWF_MATCH.ID.eq(RWF_MATCH_PLAYER.MATCH_ID))
            .groupBy(RWF_MATCH.MAP)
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
        dsl.selectFrom(RWF_MATCH_PLAYER)
            .where(RWF_MATCH_PLAYER.MATCH_ID.in(matchIds))
            .orderBy(
                RWF_MATCH_PLAYER.TEAM.asc(),
                RWF_MATCH_PLAYER.KILLS.desc(),
                RWF_MATCH_PLAYER.PLAYER.asc())
            .fetch();
    if (rows.isEmpty()) {
      return Map.of();
    }
    var playerIds =
        rows.stream().map(RwfMatchPlayerRecord::getPlayer).collect(Collectors.toUnmodifiableSet());
    var namesByPlayer =
        dsl.select(RWF_PLAYER_STATS.PLAYER, RWF_PLAYER_STATS.NAME)
            .from(RWF_PLAYER_STATS)
            .where(RWF_PLAYER_STATS.PLAYER.in(playerIds))
            .fetchMap(RWF_PLAYER_STATS.PLAYER, RWF_PLAYER_STATS.NAME);
    var grouped = new HashMap<String, List<MatchPlayerSummary>>();
    for (var row : rows) {
      grouped
          .computeIfAbsent(row.getMatchId(), _ -> new ArrayList<>())
          .add(toPlayerSummary(row, namesByPlayer));
    }
    return grouped;
  }

  private static KitStatsRow toKitStatsRow(RwfPlayerKitStatsRecord row) {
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
      RwfMatchRecord match, Map<String, List<MatchPlayerSummary>> playersByMatch) {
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
      RwfMatchPlayerRecord row, Map<String, String> namesByPlayer) {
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

  private static long durationMs(RwfMatchRecord match) {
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
