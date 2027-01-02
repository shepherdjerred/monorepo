package com.shepherdjerred.thestorm.skyplay.adapter.db;

import static com.shepherdjerred.thestorm.skyplay.adapter.db.generated.Tables.SKYPLAY_BEST_TIMES;
import static com.shepherdjerred.thestorm.skyplay.adapter.db.generated.Tables.SKYPLAY_SNAPSHOTS;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.skyplay.app.BestTimeStore;
import com.shepherdjerred.thestorm.skyplay.domain.race.BestTime;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** {@link BestTimeStore} over {@code skyplay_best_times}. */
public final class JooqBestTimeStore implements BestTimeStore {

  private final StormDatabase database;

  public JooqBestTimeStore(StormDatabase database) {
    this.database = database;
  }

  @Override
  public CompletableFuture<List<BestTime>> all() {
    return database.read(dsl ->
        dsl.selectFrom(SKYPLAY_BEST_TIMES)
            .fetch(row ->
                new BestTime(
                    UUID.fromString(row.getPlayer()),
                    row.getCourse(),
                    Duration.ofMillis(row.getMillis()),
                    Instant.ofEpochMilli(row.getFlownAt()))));
  }

  @Override
  public CompletableFuture<Void> save(BestTime time) {
    var millis = time.time().toMillis();
    var at = time.at().toEpochMilli();
    return database
        .write(dsl ->
            dsl.insertInto(SKYPLAY_BEST_TIMES)
                .set(SKYPLAY_BEST_TIMES.PLAYER, time.player().toString())
                .set(SKYPLAY_BEST_TIMES.COURSE, time.course())
                .set(SKYPLAY_BEST_TIMES.MILLIS, millis)
                .set(SKYPLAY_BEST_TIMES.FLOWN_AT, at)
                .onConflict(SKYPLAY_BEST_TIMES.PLAYER, SKYPLAY_BEST_TIMES.COURSE)
                .doUpdate()
                .set(SKYPLAY_BEST_TIMES.MILLIS, millis)
                .set(SKYPLAY_BEST_TIMES.FLOWN_AT, at)
                .execute())
        .thenAccept(ignored -> {});
  }

  @Override
  public CompletableFuture<Void> reset(UUID player) {
    return database
        .write(dsl -> {
          dsl.deleteFrom(SKYPLAY_SNAPSHOTS)
              .where(SKYPLAY_SNAPSHOTS.PLAYER.eq(player.toString()))
              .execute();
          return dsl.deleteFrom(SKYPLAY_BEST_TIMES)
              .where(SKYPLAY_BEST_TIMES.PLAYER.eq(player.toString()))
              .execute();
        })
        .thenAccept(ignored -> {});
  }
}
