package com.shepherdjerred.thestorm.advancements.adapter.db;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.stream.Collectors;

/** Durable Stargate journey counts. */
public final class JourneyStore {
  private final StormDatabase database;

  public JourneyStore(StormDatabase database) {
    this.database = database;
  }

  public CompletableFuture<Integer> increment(UUID player) {
    return database.write(dsl -> {
      var id = player.toString();
      dsl.execute(
          "INSERT INTO advancements_gate_journeys (player_id, journeys) VALUES (?, 1) ON CONFLICT(player_id) DO UPDATE SET journeys = journeys + 1",
          id);
      var row =
          dsl.fetchOne("SELECT journeys FROM advancements_gate_journeys WHERE player_id = ?", id);
      if (row == null) throw new IllegalStateException("missing journeys row for " + id);
      var count = row.get(0, Integer.class);
      if (count == null) throw new IllegalStateException("null journeys count for " + id);
      return count;
    });
  }

  public CompletableFuture<Integer> count(UUID player) {
    return database.read(dsl -> {
      var row =
          dsl.fetchOne(
              "SELECT journeys FROM advancements_gate_journeys WHERE player_id = ?",
              player.toString());
      return row == null ? 0 : row.get(0, Integer.class);
    });
  }

  public CompletableFuture<Void> reset(UUID player) {
    return database
        .write(dsl -> {
          dsl.execute(
              "DELETE FROM advancements_gate_journeys WHERE player_id = ?", player.toString());
          dsl.execute(
              "DELETE FROM advancements_player_facts WHERE player_id = ?", player.toString());
          return true;
        })
        .thenAccept(ignored -> {});
  }

  public CompletableFuture<Set<String>> recordFact(UUID player, String fact) {
    return database.write(dsl -> {
      dsl.execute(
          "INSERT INTO advancements_player_facts (player_id, fact) VALUES (?, ?) ON CONFLICT DO NOTHING",
          player.toString(),
          fact);
      return facts(dsl, player);
    });
  }

  public CompletableFuture<Set<String>> facts(UUID player) {
    return database.read(dsl -> facts(dsl, player));
  }

  private static Set<String> facts(org.jooq.DSLContext dsl, UUID player) {
    return dsl
        .fetch("SELECT fact FROM advancements_player_facts WHERE player_id = ?", player.toString())
        .stream()
        .map(row -> row.get(0, String.class))
        .collect(Collectors.toUnmodifiableSet());
  }
}
