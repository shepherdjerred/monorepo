package com.shepherdjerred.thestorm.mobs.adapter.db;

import static java.util.Objects.requireNonNull;
import static org.jooq.impl.DSL.field;
import static org.jooq.impl.DSL.table;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.mobs.app.MobProgressionTimeStore;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.jooq.DSLContext;

/** Imports existing active time once and saves absolute, monotonic checkpoints. */
public final class JooqMobProgressionTimeStore implements MobProgressionTimeStore {
  private final StormDatabase database;

  public JooqMobProgressionTimeStore(StormDatabase database) {
    this.database = database;
  }

  @Override
  public CompletableFuture<Map<UUID, Long>> load() {
    return database.write(dsl -> {
      if (dsl.execute("INSERT OR IGNORE INTO mobs_progression_import (id) VALUES (1)") == 1) {
        importHistory(dsl);
      }
      return dsl.select(field("player", String.class), field("active_ms", Long.class))
          .from(table("mobs_progression_time"))
          .fetchMap(
              row -> UUID.fromString(requireNonNull(row.value1())),
              row -> requireNonNull(row.value2()));
    });
  }

  private static void importHistory(DSLContext dsl) {
    dsl.execute(
        "INSERT INTO mobs_progression_time (player, active_ms) "
            + "SELECT player, active_ms FROM mobs_beginner_time");
    var hasStats =
        dsl.fetchExists(
            dsl.selectOne().from(table("sqlite_schema")).where(field("name").eq("stats_player")));
    if (hasStats) {
      dsl.execute(
          "INSERT INTO mobs_progression_time (player, active_ms) "
              + "SELECT player_uuid, active_ms FROM stats_player WHERE true "
              + "ON CONFLICT(player) DO UPDATE SET active_ms = MAX(active_ms, excluded.active_ms)");
    }
  }

  @Override
  public CompletableFuture<Void> save(UUID player, long activeMillis) {
    return database
        .write(dsl ->
            dsl.execute(
                "INSERT INTO mobs_progression_time (player, active_ms) VALUES (?, ?) "
                    + "ON CONFLICT(player) DO UPDATE SET active_ms = MAX(active_ms, excluded.active_ms)",
                player.toString(),
                activeMillis))
        .thenAccept(_ -> {});
  }

  @Override
  public CompletableFuture<Void> reset(UUID player) {
    return database
        .write(dsl ->
            dsl.deleteFrom(table("mobs_progression_time"))
                .where(field("player", String.class).eq(player.toString()))
                .execute())
        .thenAccept(_ -> {});
  }
}
