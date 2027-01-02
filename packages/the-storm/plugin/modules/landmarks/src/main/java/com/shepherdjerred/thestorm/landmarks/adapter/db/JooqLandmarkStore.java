package com.shepherdjerred.thestorm.landmarks.adapter.db;

import static com.shepherdjerred.thestorm.landmarks.adapter.db.generated.Tables.LANDMARK_OPENED;
import static com.shepherdjerred.thestorm.landmarks.adapter.db.generated.Tables.LANDMARK_RESTS;
import static com.shepherdjerred.thestorm.landmarks.adapter.db.generated.Tables.LANDMARK_WINS;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.landmarks.app.LandmarkStore;
import com.shepherdjerred.thestorm.landmarks.app.Owed;
import java.time.Instant;
import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.jooq.Condition;

/** Keeps the landmarks of one world in the shared SQLite file. */
public final class JooqLandmarkStore implements LandmarkStore {
  private final StormDatabase database;
  private final String world;

  public JooqLandmarkStore(StormDatabase database, UUID world) {
    this.database = database;
    this.world = world.toString();
  }

  @Override
  public CompletableFuture<Map<String, Instant>> rests() {
    return database.read(dsl ->
        dsl.selectFrom(LANDMARK_RESTS)
            .where(LANDMARK_RESTS.WORLD.eq(world))
            .fetchMap(LANDMARK_RESTS.SITE, row -> Instant.ofEpochMilli(row.getReadyAt())));
  }

  @Override
  public CompletableFuture<Void> won(String site, Collection<UUID> winners, Instant ready) {
    var all = List.copyOf(winners);
    return done(
        database.write(dsl -> {
          dsl.insertInto(LANDMARK_RESTS)
              .set(LANDMARK_RESTS.WORLD, world)
              .set(LANDMARK_RESTS.SITE, site)
              .set(LANDMARK_RESTS.READY_AT, ready.toEpochMilli())
              .onConflict(LANDMARK_RESTS.WORLD, LANDMARK_RESTS.SITE)
              .doUpdate()
              .set(LANDMARK_RESTS.READY_AT, ready.toEpochMilli())
              .execute();
          for (var winner : all) {
            dsl.insertInto(LANDMARK_WINS)
                .set(LANDMARK_WINS.WORLD, world)
                .set(LANDMARK_WINS.SITE, site)
                .set(LANDMARK_WINS.PLAYER, winner.toString())
                .set(LANDMARK_WINS.WINS, 1)
                .set(LANDMARK_WINS.OWED_FIRST, 1)
                .set(LANDMARK_WINS.OWED_AGAIN, 0)
                .onConflict(LANDMARK_WINS.WORLD, LANDMARK_WINS.SITE, LANDMARK_WINS.PLAYER)
                .doUpdate()
                .set(LANDMARK_WINS.WINS, LANDMARK_WINS.WINS.plus(1))
                .set(LANDMARK_WINS.OWED_AGAIN, LANDMARK_WINS.OWED_AGAIN.plus(1))
                .execute();
          }
          return true;
        }));
  }

  @Override
  public CompletableFuture<Set<String>> wins(UUID player) {
    return database.read(dsl ->
        dsl.select(LANDMARK_WINS.SITE)
            .from(LANDMARK_WINS)
            .where(LANDMARK_WINS.WORLD.eq(world))
            .and(LANDMARK_WINS.PLAYER.eq(player.toString()))
            .fetchSet(LANDMARK_WINS.SITE));
  }

  @Override
  public CompletableFuture<Owed> take(String site, UUID player) {
    return database.write(dsl -> {
      var owed =
          dsl.select(LANDMARK_WINS.OWED_FIRST, LANDMARK_WINS.OWED_AGAIN)
              .from(LANDMARK_WINS)
              .where(win(site, player))
              .fetchOne(row -> new Owed(row.value1(), row.value2()));
      if (owed == null || owed.nothing()) return Owed.NOTHING;
      dsl.update(LANDMARK_WINS)
          .set(LANDMARK_WINS.OWED_FIRST, 0)
          .set(LANDMARK_WINS.OWED_AGAIN, 0)
          .where(win(site, player))
          .execute();
      return owed;
    });
  }

  @Override
  public CompletableFuture<Void> giveBack(String site, UUID player, Owed owed) {
    return done(
        database.write(dsl ->
            dsl.update(LANDMARK_WINS)
                .set(LANDMARK_WINS.OWED_FIRST, LANDMARK_WINS.OWED_FIRST.plus(owed.first()))
                .set(LANDMARK_WINS.OWED_AGAIN, LANDMARK_WINS.OWED_AGAIN.plus(owed.again()))
                .where(win(site, player))
                .execute()));
  }

  private Condition win(String site, UUID player) {
    return LANDMARK_WINS
        .WORLD
        .eq(world)
        .and(LANDMARK_WINS.SITE.eq(site))
        .and(LANDMARK_WINS.PLAYER.eq(player.toString()));
  }

  @Override
  public CompletableFuture<Boolean> open(String container, UUID player, Instant now) {
    return database.write(dsl ->
        dsl.insertInto(LANDMARK_OPENED)
                .set(LANDMARK_OPENED.WORLD, world)
                .set(LANDMARK_OPENED.CONTAINER, container)
                .set(LANDMARK_OPENED.PLAYER, player.toString())
                .set(LANDMARK_OPENED.OPENED_AT, now.toEpochMilli())
                .onConflictDoNothing()
                .execute()
            == 1);
  }

  @Override
  public CompletableFuture<Void> close(String container, UUID player) {
    return done(
        database.write(dsl ->
            dsl.deleteFrom(LANDMARK_OPENED)
                .where(LANDMARK_OPENED.WORLD.eq(world))
                .and(LANDMARK_OPENED.CONTAINER.eq(container))
                .and(LANDMARK_OPENED.PLAYER.eq(player.toString()))
                .execute()));
  }

  @Override
  public CompletableFuture<Void> reset(UUID player) {
    return done(
        database.write(dsl -> {
          dsl.deleteFrom(LANDMARK_WINS).where(LANDMARK_WINS.PLAYER.eq(player.toString())).execute();
          dsl.deleteFrom(LANDMARK_OPENED)
              .where(LANDMARK_OPENED.PLAYER.eq(player.toString()))
              .execute();
          return true;
        }));
  }

  private static CompletableFuture<Void> done(CompletableFuture<?> write) {
    return write.thenAccept(_ -> {});
  }
}
