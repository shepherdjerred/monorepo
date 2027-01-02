package com.shepherdjerred.thestorm.skygear.adapter.db;

import static com.shepherdjerred.thestorm.skygear.adapter.db.generated.Tables.SKYGEAR_PLAYERS;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.skygear.app.SkygearStore;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** {@link SkygearStore} in the plugin's SQLite database. */
public final class JooqSkygearStore implements SkygearStore {

  private final StormDatabase database;

  public JooqSkygearStore(StormDatabase database) {
    this.database = database;
  }

  @Override
  public CompletableFuture<List<Traveller>> travellers() {
    return database.read(dsl ->
        dsl.selectFrom(SKYGEAR_PLAYERS)
            .fetch(row ->
                new Traveller(
                    UUID.fromString(row.getPlayer()),
                    row.getGifted() == 1,
                    Instant.ofEpochMilli(row.getCharmReadyAt()))));
  }

  @Override
  public CompletableFuture<Void> save(Traveller traveller) {
    var gifted = traveller.gifted() ? 1 : 0;
    var readyAt = traveller.charmReadyAt().toEpochMilli();
    return database
        .write(dsl ->
            dsl.insertInto(SKYGEAR_PLAYERS)
                .set(SKYGEAR_PLAYERS.PLAYER, traveller.player().toString())
                .set(SKYGEAR_PLAYERS.GIFTED, gifted)
                .set(SKYGEAR_PLAYERS.CHARM_READY_AT, readyAt)
                .onConflict(SKYGEAR_PLAYERS.PLAYER)
                .doUpdate()
                .set(SKYGEAR_PLAYERS.GIFTED, gifted)
                .set(SKYGEAR_PLAYERS.CHARM_READY_AT, readyAt)
                .execute())
        .thenAccept(ignored -> {});
  }

  @Override
  public CompletableFuture<Void> reset(UUID player) {
    return database
        .write(dsl ->
            dsl.deleteFrom(SKYGEAR_PLAYERS)
                .where(SKYGEAR_PLAYERS.PLAYER.eq(player.toString()))
                .execute())
        .thenAccept(ignored -> {});
  }
}
