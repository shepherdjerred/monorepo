package com.shepherdjerred.thestorm.spells.app;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.spells.domain.FocusKey;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** Durable evidence of successfully delivered focus bindings. */
public final class FocusReceipts {
  private final StormDatabase database;

  public FocusReceipts(StormDatabase database) {
    this.database = database;
  }

  public CompletableFuture<Void> record(FocusKey key) {
    return database
        .write(dsl -> {
          dsl.execute(
              "INSERT INTO spells_focus_receipt (player_id, spell) VALUES (?, ?) ON CONFLICT DO NOTHING",
              key.player().toString(),
              key.spell().id());
          return true;
        })
        .thenAccept(ignored -> {});
  }

  public CompletableFuture<Integer> count(UUID player) {
    return database.read(dsl ->
        java.util.Objects.requireNonNull(
            java.util.Objects.requireNonNull(
                    dsl.fetchOne(
                        "SELECT COUNT(*) FROM spells_focus_receipt WHERE player_id = ?",
                        player.toString()))
                .get(0, Integer.class)));
  }
}
