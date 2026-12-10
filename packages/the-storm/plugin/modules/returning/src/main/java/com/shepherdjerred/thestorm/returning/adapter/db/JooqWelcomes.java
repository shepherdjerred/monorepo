package com.shepherdjerred.thestorm.returning.adapter.db;

import static com.shepherdjerred.thestorm.returning.adapter.db.generated.Tables.RETURNING_WELCOMED;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.returning.app.Welcomes;
import java.time.Instant;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** Welcomes in SQLite ({@code returning_welcomed}). */
public final class JooqWelcomes implements Welcomes {

  private final StormDatabase database;

  public JooqWelcomes(StormDatabase database) {
    this.database = database;
  }

  @Override
  public CompletableFuture<Boolean> welcomed(UUID player) {
    var id = player.toString();
    return database.read(
        dsl -> dsl.fetchExists(RETURNING_WELCOMED, RETURNING_WELCOMED.PLAYER_ID.eq(id)));
  }

  @Override
  public CompletableFuture<Void> record(UUID player, Instant at) {
    var id = player.toString();
    var millis = at.toEpochMilli();
    return database
        .write(dsl ->
            dsl.insertInto(RETURNING_WELCOMED)
                .set(RETURNING_WELCOMED.PLAYER_ID, id)
                .set(RETURNING_WELCOMED.WELCOMED_AT, millis)
                .onConflictDoNothing()
                .execute())
        .thenAccept(ignored -> {});
  }

  @Override
  public CompletableFuture<Void> reset(UUID player) {
    var id = player.toString();
    return database
        .write(dsl ->
            dsl.deleteFrom(RETURNING_WELCOMED).where(RETURNING_WELCOMED.PLAYER_ID.eq(id)).execute())
        .thenAccept(ignored -> {});
  }
}
