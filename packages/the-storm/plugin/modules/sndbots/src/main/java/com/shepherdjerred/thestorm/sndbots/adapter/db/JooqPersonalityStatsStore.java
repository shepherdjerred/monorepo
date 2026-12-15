package com.shepherdjerred.thestorm.sndbots.adapter.db;

import static com.shepherdjerred.thestorm.sndbots.adapter.db.generated.Tables.SNDBOTS_PERSONALITY_STATS;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.sndbots.app.PersonalityStats;
import com.shepherdjerred.thestorm.sndbots.app.PersonalityStatsStore;
import com.shepherdjerred.thestorm.sndbots.domain.director.Rating;
import java.time.Instant;
import java.util.Collection;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import org.jooq.Record;

/** {@link PersonalityStatsStore} over {@code sndbots_personality_stats}. */
public final class JooqPersonalityStatsStore implements PersonalityStatsStore {

  private final StormDatabase database;

  public JooqPersonalityStatsStore(StormDatabase database) {
    this.database = database;
  }

  @Override
  public CompletableFuture<List<PersonalityStats>> loadAll() {
    return database.read(dsl ->
        dsl.selectFrom(SNDBOTS_PERSONALITY_STATS)
            .orderBy(SNDBOTS_PERSONALITY_STATS.PERSONALITY_ID)
            .fetch(JooqPersonalityStatsStore::stats));
  }

  @Override
  public CompletableFuture<Void> save(Collection<PersonalityStats> stats) {
    var rows = List.copyOf(stats);
    return database
        .write(dsl -> {
          for (var row : rows) {
            dsl.insertInto(SNDBOTS_PERSONALITY_STATS)
                .set(SNDBOTS_PERSONALITY_STATS.PERSONALITY_ID, row.personalityId())
                .set(SNDBOTS_PERSONALITY_STATS.MATCHES, row.matches())
                .set(SNDBOTS_PERSONALITY_STATS.WINS, row.wins())
                .set(SNDBOTS_PERSONALITY_STATS.KILLS, row.kills())
                .set(SNDBOTS_PERSONALITY_STATS.DEATHS, row.deaths())
                .set(SNDBOTS_PERSONALITY_STATS.PLANTS, row.plants())
                .set(SNDBOTS_PERSONALITY_STATS.DEFUSES, row.defuses())
                .set(SNDBOTS_PERSONALITY_STATS.MU, row.rating().mu())
                .set(SNDBOTS_PERSONALITY_STATS.SIGMA, row.rating().sigma())
                .set(SNDBOTS_PERSONALITY_STATS.LAST_SEEN, row.lastSeen().toEpochMilli())
                .onConflict(SNDBOTS_PERSONALITY_STATS.PERSONALITY_ID)
                .doUpdate()
                .set(SNDBOTS_PERSONALITY_STATS.MATCHES, row.matches())
                .set(SNDBOTS_PERSONALITY_STATS.WINS, row.wins())
                .set(SNDBOTS_PERSONALITY_STATS.KILLS, row.kills())
                .set(SNDBOTS_PERSONALITY_STATS.DEATHS, row.deaths())
                .set(SNDBOTS_PERSONALITY_STATS.PLANTS, row.plants())
                .set(SNDBOTS_PERSONALITY_STATS.DEFUSES, row.defuses())
                .set(SNDBOTS_PERSONALITY_STATS.MU, row.rating().mu())
                .set(SNDBOTS_PERSONALITY_STATS.SIGMA, row.rating().sigma())
                .set(SNDBOTS_PERSONALITY_STATS.LAST_SEEN, row.lastSeen().toEpochMilli())
                .execute();
          }
          return rows.size();
        })
        .thenAccept(count -> {});
  }

  private static PersonalityStats stats(Record row) {
    return new PersonalityStats(
        row.get(SNDBOTS_PERSONALITY_STATS.PERSONALITY_ID),
        row.get(SNDBOTS_PERSONALITY_STATS.MATCHES),
        row.get(SNDBOTS_PERSONALITY_STATS.WINS),
        row.get(SNDBOTS_PERSONALITY_STATS.KILLS),
        row.get(SNDBOTS_PERSONALITY_STATS.DEATHS),
        row.get(SNDBOTS_PERSONALITY_STATS.PLANTS),
        row.get(SNDBOTS_PERSONALITY_STATS.DEFUSES),
        new Rating(row.get(SNDBOTS_PERSONALITY_STATS.MU), row.get(SNDBOTS_PERSONALITY_STATS.SIGMA)),
        Instant.ofEpochMilli(row.get(SNDBOTS_PERSONALITY_STATS.LAST_SEEN)));
  }
}
