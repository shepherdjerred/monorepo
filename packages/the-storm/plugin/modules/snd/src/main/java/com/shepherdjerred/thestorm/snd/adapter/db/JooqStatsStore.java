package com.shepherdjerred.thestorm.snd.adapter.db;

import static com.shepherdjerred.thestorm.snd.adapter.db.generated.Tables.SND_MATCH;
import static com.shepherdjerred.thestorm.snd.adapter.db.generated.Tables.SND_MATCH_PLAYER;
import static com.shepherdjerred.thestorm.snd.adapter.db.generated.Tables.SND_PLAYER_PREFS;
import static com.shepherdjerred.thestorm.snd.adapter.db.generated.Tables.SND_PLAYER_STATS;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.snd.adapter.db.generated.tables.records.SndPlayerStatsRecord;
import com.shepherdjerred.thestorm.snd.app.store.StatsStore;
import java.time.Duration;
import java.time.Instant;
import java.util.HashSet;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.jooq.Field;

/**
 * {@link StatsStore} over {@code snd_player_stats}, {@code snd_match_player} and {@code
 * snd_player_prefs}.
 */
public final class JooqStatsStore implements StatsStore {

  private final StormDatabase database;

  public JooqStatsStore(StormDatabase database) {
    this.database = database;
  }

  @Override
  public CompletableFuture<Optional<Totals>> totals(UUID player) {
    return database.read(dsl ->
        dsl.selectFrom(SND_PLAYER_STATS)
            .where(SND_PLAYER_STATS.PLAYER.eq(player.toString()))
            .fetchOptional()
            .map(JooqStatsStore::totals));
  }

  @Override
  public CompletableFuture<Objectives> objectives(UUID player) {
    return database.read(dsl -> {
      var rows =
          dsl.select(
                  SND_MATCH.MAP,
                  SND_MATCH_PLAYER.KIT,
                  SND_MATCH_PLAYER.RESULT,
                  SND_MATCH_PLAYER.ARMS,
                  SND_MATCH_PLAYER.DEFUSES,
                  SND_MATCH_PLAYER.EXPLOSIONS)
              .from(SND_MATCH_PLAYER)
              .join(SND_MATCH)
              .on(SND_MATCH.ID.eq(SND_MATCH_PLAYER.MATCH_ID))
              .where(SND_MATCH_PLAYER.PLAYER.eq(player.toString()))
              .and(SND_MATCH_PLAYER.RESULT.notIn("STOPPED", "LEFT"))
              .and(SND_MATCH_PLAYER.AFK.isFalse())
              .fetch();
      var maps = new HashSet<String>();
      var kits = new HashSet<String>();
      int arms = 0;
      int defuses = 0;
      int explosions = 0;
      for (var row : rows) {
        maps.add(row.value1());
        if ("WIN".equals(row.value3()) && row.value2() != null) {
          kits.add(row.value2());
        }
        arms += java.util.Objects.requireNonNullElse(row.value4(), 0);
        defuses += java.util.Objects.requireNonNullElse(row.value5(), 0);
        explosions += java.util.Objects.requireNonNullElse(row.value6(), 0);
      }
      return new Objectives(arms, defuses, explosions, maps.size(), kits.size());
    });
  }

  @Override
  public CompletableFuture<List<Totals>> top(Stat stat, int limit) {
    if (limit < 1) {
      throw new IllegalArgumentException("limit must be positive");
    }
    return database.read(dsl ->
        dsl
            .selectFrom(SND_PLAYER_STATS)
            .orderBy(field(stat).desc(), SND_PLAYER_STATS.NAME.asc())
            .limit(limit)
            .fetch()
            .stream()
            .map(JooqStatsStore::totals)
            .toList());
  }

  private static Field<Integer> field(Stat stat) {
    return switch (stat) {
      case KILLS -> SND_PLAYER_STATS.KILLS;
      case ASSISTS -> SND_PLAYER_STATS.ASSISTS;
      case DEATHS -> SND_PLAYER_STATS.DEATHS;
      case WINS -> SND_PLAYER_STATS.WINS;
      case LOSSES -> SND_PLAYER_STATS.LOSSES;
      case BEST_STREAK -> SND_PLAYER_STATS.BEST_STREAK;
      case BEST_WIN_STREAK -> SND_PLAYER_STATS.BEST_WIN_STREAK;
      case MATCHES -> SND_PLAYER_STATS.MATCHES;
      case STEAKS -> SND_PLAYER_STATS.STEAKS;
    };
  }

  @Override
  public CompletableFuture<List<HistoryRow>> history(UUID player, int limit) {
    if (limit < 1) {
      throw new IllegalArgumentException("limit must be positive");
    }
    return database.read(dsl ->
        dsl.select(
                SND_MATCH.ID,
                SND_MATCH.MAP,
                SND_MATCH.ENDED_AT,
                SND_MATCH_PLAYER.KIT,
                SND_MATCH_PLAYER.RESULT,
                SND_MATCH_PLAYER.KILLS,
                SND_MATCH_PLAYER.ASSISTS,
                SND_MATCH_PLAYER.DEATHS)
            .from(SND_MATCH_PLAYER)
            .join(SND_MATCH)
            .on(SND_MATCH.ID.eq(SND_MATCH_PLAYER.MATCH_ID))
            .where(SND_MATCH_PLAYER.PLAYER.eq(player.toString()))
            .orderBy(SND_MATCH.ENDED_AT.desc())
            .limit(limit)
            .fetch(row ->
                new HistoryRow(
                    UUID.fromString(row.get(SND_MATCH.ID)),
                    row.get(SND_MATCH.MAP),
                    Instant.ofEpochMilli(row.get(SND_MATCH.ENDED_AT)),
                    row.get(SND_MATCH_PLAYER.KIT),
                    row.get(SND_MATCH_PLAYER.RESULT),
                    row.get(SND_MATCH_PLAYER.KILLS),
                    Optional.ofNullable(row.get(SND_MATCH_PLAYER.ASSISTS)),
                    row.get(SND_MATCH_PLAYER.DEATHS))));
  }

  @Override
  public CompletableFuture<Prefs> prefs(UUID player) {
    return database.read(dsl ->
        dsl.selectFrom(SND_PLAYER_PREFS)
            .where(SND_PLAYER_PREFS.PLAYER.eq(player.toString()))
            .fetchOptional()
            .map(row -> new Prefs(Optional.ofNullable(row.getLastKit()), row.getTeamChat()))
            .orElse(Prefs.DEFAULT));
  }

  @Override
  public CompletableFuture<Void> teamChat(UUID player, boolean on) {
    return Writes.done(
        database.write(dsl -> {
          var updated =
              dsl.update(SND_PLAYER_PREFS)
                  .set(SND_PLAYER_PREFS.TEAM_CHAT, on)
                  .where(SND_PLAYER_PREFS.PLAYER.eq(player.toString()))
                  .execute();
          if (updated == 0) {
            dsl.insertInto(SND_PLAYER_PREFS)
                .set(SND_PLAYER_PREFS.PLAYER, player.toString())
                .set(SND_PLAYER_PREFS.TEAM_CHAT, on)
                .set(SND_PLAYER_PREFS.KIT_LAYOUTS, "{}")
                .execute();
          }
          return true;
        }));
  }

  private static Totals totals(SndPlayerStatsRecord row) {
    return new Totals(
        UUID.fromString(row.getPlayer()),
        row.getName(),
        row.getMatches(),
        row.getKills(),
        row.getAssists(),
        row.getDeaths(),
        row.getSuicides(),
        row.getWins(),
        row.getLosses(),
        row.getWinStreak(),
        row.getBestWinStreak(),
        row.getBestStreak(),
        Duration.ofMillis(row.getTimeMs()),
        row.getSteaks());
  }
}
