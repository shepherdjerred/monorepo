package com.shepherdjerred.thestorm.arena.adapter.db;

import static com.shepherdjerred.thestorm.arena.adapter.db.generated.Tables.ARENA_BEST_WAVES;
import static com.shepherdjerred.thestorm.arena.adapter.db.generated.Tables.ARENA_CLASS_RUNS;
import static com.shepherdjerred.thestorm.arena.adapter.db.generated.Tables.ARENA_SURVIVAL_CREDITS;
import static com.shepherdjerred.thestorm.arena.adapter.db.generated.Tables.ARENA_VAULT_CLAIMS;

import com.shepherdjerred.thestorm.arena.app.store.ArenaStatsRead;
import com.shepherdjerred.thestorm.core.db.StormDatabase;
import java.time.Instant;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.jooq.DSLContext;

/**
 * {@link ArenaStatsRead} over {@code arena_best_waves}, {@code arena_vault_claims}, {@code
 * arena_survival_credits} and {@code arena_class_runs}.
 */
public final class JooqArenaStatsRead implements ArenaStatsRead {

  private static final String ROUND_PREFIX = "round:";

  private final StormDatabase database;

  public JooqArenaStatsRead(StormDatabase database) {
    this.database = database;
  }

  @Override
  public CompletableFuture<List<RecordedName>> recordedNames() {
    return database.read(dsl ->
        dsl.select(ARENA_BEST_WAVES.PLAYER, ARENA_BEST_WAVES.NAME, ARENA_BEST_WAVES.REACHED_AT)
            .from(ARENA_BEST_WAVES)
            .fetch(row ->
                new RecordedName(
                    UUID.fromString(row.value1()),
                    row.value2(),
                    Instant.ofEpochMilli(row.value3()))));
  }

  @Override
  public CompletableFuture<PlayerArenaSummary> playerSummary(UUID player) {
    var playerId = player.toString();
    return database.read(dsl -> {
      var bestWaves =
          dsl.select(ARENA_BEST_WAVES.ARENA, ARENA_BEST_WAVES.BEST_WAVE)
              .from(ARENA_BEST_WAVES)
              .where(ARENA_BEST_WAVES.PLAYER.eq(playerId))
              .fetchMap(ARENA_BEST_WAVES.ARENA, ARENA_BEST_WAVES.BEST_WAVE);
      int vaultsClaimed =
          dsl.fetchCount(ARENA_VAULT_CLAIMS, ARENA_VAULT_CLAIMS.PLAYER.eq(playerId));
      var survivalProgress = readSurvivalProgress(dsl, playerId);
      var favoriteClass =
          dsl.select(ARENA_CLASS_RUNS.CLASS)
              .from(ARENA_CLASS_RUNS)
              .where(ARENA_CLASS_RUNS.PLAYER.eq(playerId))
              .orderBy(ARENA_CLASS_RUNS.RUNS.desc(), ARENA_CLASS_RUNS.LAST_PLAYED_AT.desc())
              .limit(1)
              .fetchOptional(ARENA_CLASS_RUNS.CLASS);
      return new PlayerArenaSummary(bestWaves, vaultsClaimed, survivalProgress, favoriteClass);
    });
  }

  @Override
  public CompletableFuture<Set<UUID>> knownPlayers() {
    return database.read(dsl -> {
      var players = new HashSet<UUID>();
      addPlayers(
          players,
          dsl.selectDistinct(ARENA_BEST_WAVES.PLAYER)
              .from(ARENA_BEST_WAVES)
              .fetch(ARENA_BEST_WAVES.PLAYER));
      addPlayers(
          players,
          dsl.selectDistinct(ARENA_VAULT_CLAIMS.PLAYER)
              .from(ARENA_VAULT_CLAIMS)
              .fetch(ARENA_VAULT_CLAIMS.PLAYER));
      addPlayers(
          players,
          dsl.selectDistinct(ARENA_SURVIVAL_CREDITS.PLAYER)
              .from(ARENA_SURVIVAL_CREDITS)
              .fetch(ARENA_SURVIVAL_CREDITS.PLAYER));
      return Set.copyOf(players);
    });
  }

  private static Map<String, SurvivalRunProgress> readSurvivalProgress(
      DSLContext dsl, String playerId) {
    var rows =
        dsl.select(
                ARENA_SURVIVAL_CREDITS.RUN, ARENA_SURVIVAL_CREDITS.EVENT, ARENA_SURVIVAL_CREDITS.XP)
            .from(ARENA_SURVIVAL_CREDITS)
            .where(ARENA_SURVIVAL_CREDITS.PLAYER.eq(playerId))
            .fetch();
    if (rows.isEmpty()) {
      return Map.of();
    }
    var runs = new HashSet<String>();
    long xp = 0L;
    int bestEvent = 0;
    for (var row : rows) {
      runs.add(row.value1());
      xp += row.value3();
      bestEvent = Math.max(bestEvent, parseRoundEvent(row.value2()));
    }
    return Map.of(
        SURVIVAL_SCOPE, new SurvivalRunProgress(SURVIVAL_SCOPE, runs.size(), xp, bestEvent));
  }

  private static int parseRoundEvent(String event) {
    if (!event.startsWith(ROUND_PREFIX)) {
      return 0;
    }
    try {
      return Math.max(0, Integer.parseInt(event.substring(ROUND_PREFIX.length())));
    } catch (NumberFormatException ignored) {
      return 0;
    }
  }

  private static void addPlayers(Set<UUID> target, List<String> playerIds) {
    for (var id : playerIds) {
      target.add(UUID.fromString(id));
    }
  }
}
