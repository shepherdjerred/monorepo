package com.shepherdjerred.thestorm.core.snapshot;

import static org.jooq.impl.DSL.field;
import static org.jooq.impl.DSL.table;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.function.Consumer;
import org.jooq.DSLContext;

/** Main key shared by all snapshot writers, within the same transaction as the original. */
public final class SnapshotOwnership {
  private SnapshotOwnership() {}

  /** Acquire ownership before writing the original survival state in the same transaction. */
  public static CompletableFuture<Void> save(
      StormDatabase database, Snapshot snapshot, String mode, Consumer<DSLContext> writeBody) {
    return database
        .write(dsl -> {
          acquire(dsl, snapshot.player().toString(), mode);
          writeBody.accept(dsl);
          return true;
        })
        .thenAccept(ignored -> {});
  }

  /** Clear the mode's ownership alongside its account data during a player reset. */
  public static CompletableFuture<Void> reset(
      StormDatabase database, UUID player, String mode, Consumer<DSLContext> deletePlayer) {
    return database
        .write(dsl -> {
          release(dsl, player.toString(), mode);
          deletePlayer.accept(dsl);
          return true;
        })
        .thenAccept(ignored -> {});
  }

  public static void acquire(DSLContext dsl, String player, String mode) {
    dsl.insertInto(table("storm_snapshot_owner"))
        .set(field("player", String.class), player)
        .set(field("mode", String.class), mode)
        .execute();
  }

  public static void release(DSLContext dsl, String player, String mode) {
    dsl.deleteFrom(table("storm_snapshot_owner"))
        .where(field("player", String.class).eq(player))
        .and(field("mode", String.class).eq(mode))
        .execute();
  }
}
