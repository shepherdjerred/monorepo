package com.shepherdjerred.thestorm.stats.adapter.db;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import java.time.Instant;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** Persists mining samples on the database writer. */
public final class MiningSampleStore {
  public record Sample(
      UUID id,
      UUID player,
      String name,
      String world,
      Instant started,
      Instant ended,
      int diamond,
      int other,
      long activeMs,
      int placed) {}

  private final StormDatabase database;

  public MiningSampleStore(StormDatabase database) {
    this.database = database;
  }

  public CompletableFuture<Integer> save(Sample s) {
    return database.write(dsl ->
        dsl.execute(
            """
            INSERT INTO stats_mining_sample
            (event_id, player_uuid, player_name, world, started_at, ended_at, diamond_ore,
             other_blocks, active_ms, placed_ore_excluded) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            s.id().toString(),
            s.player().toString(),
            s.name(),
            s.world(),
            s.started().toString(),
            s.ended().toString(),
            s.diamond(),
            s.other(),
            s.activeMs(),
            s.placed()));
  }
}
