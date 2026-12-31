package com.shepherdjerred.thestorm.arena.adapter.db;

import static com.shepherdjerred.thestorm.arena.adapter.db.generated.Tables.ARENA_CLASS_RUNS;

import com.shepherdjerred.thestorm.arena.app.ArenaRun;
import com.shepherdjerred.thestorm.arena.app.store.ClassRunStore;
import com.shepherdjerred.thestorm.core.db.StormDatabase;
import java.util.concurrent.CompletableFuture;

/** {@link ClassRunStore} over {@code arena_class_runs}. */
public final class JooqClassRunStore implements ClassRunStore {

  private final StormDatabase database;

  public JooqClassRunStore(StormDatabase database) {
    this.database = database;
  }

  @Override
  public CompletableFuture<Void> record(ArenaRun run) {
    var at = run.course().endedAt().toEpochMilli();
    return Writes.done(
        database.write(dsl -> {
          for (var fighter : run.fighters()) {
            fighter
                .who()
                .arenaClass()
                .ifPresent(played ->
                    dsl.insertInto(ARENA_CLASS_RUNS)
                        .set(ARENA_CLASS_RUNS.PLAYER, fighter.who().id().toString())
                        .set(ARENA_CLASS_RUNS.CLASS, played)
                        .set(ARENA_CLASS_RUNS.RUNS, 1)
                        .set(ARENA_CLASS_RUNS.LAST_PLAYED_AT, at)
                        .onConflict(ARENA_CLASS_RUNS.PLAYER, ARENA_CLASS_RUNS.CLASS)
                        .doUpdate()
                        .set(ARENA_CLASS_RUNS.RUNS, ARENA_CLASS_RUNS.RUNS.plus(1))
                        .set(ARENA_CLASS_RUNS.LAST_PLAYED_AT, at)
                        .execute());
          }
          return true;
        }));
  }
}
