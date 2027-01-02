package com.shepherdjerred.thestorm.skygear.adapter.db;

import static com.shepherdjerred.thestorm.skygear.adapter.db.generated.Tables.SKYGEAR_DEPLOYMENTS;
import static com.shepherdjerred.thestorm.skygear.adapter.db.generated.Tables.SKYGEAR_PLAYERS;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.skygear.app.SkygearStore;
import com.shepherdjerred.thestorm.skygear.domain.Deployment;
import com.shepherdjerred.thestorm.skygear.domain.GearKind;
import com.shepherdjerred.thestorm.skygear.domain.Piece;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** {@link SkygearStore} in the plugin's SQLite database. */
public final class JooqSkygearStore implements SkygearStore {

  private static final String STANDING = "STANDING";
  private static final String OWED = "OWED";

  private final StormDatabase database;

  public JooqSkygearStore(StormDatabase database) {
    this.database = database;
  }

  @Override
  public CompletableFuture<List<Kept>> deployments() {
    return database.read(dsl ->
        dsl.selectFrom(SKYGEAR_DEPLOYMENTS)
            .fetch(row ->
                new Kept(
                    new Deployment(
                        UUID.fromString(row.getId()),
                        GearKind.valueOf(row.getKind()),
                        UUID.fromString(row.getOwner()),
                        new Deployment.Site(
                            row.getWorld(),
                            UUID.fromString(row.getWorldId()),
                            Piece.read(row.getPieces()))),
                    row.getState().equals(STANDING))));
  }

  @Override
  public CompletableFuture<Void> keep(Kept kept) {
    var built = kept.deployment();
    var state = kept.standing() ? STANDING : OWED;
    var pieces = Piece.write(built.site().pieces());
    return database
        .write(dsl ->
            dsl.insertInto(SKYGEAR_DEPLOYMENTS)
                .set(SKYGEAR_DEPLOYMENTS.ID, built.id().toString())
                .set(SKYGEAR_DEPLOYMENTS.OWNER, built.owner().toString())
                .set(SKYGEAR_DEPLOYMENTS.KIND, built.kind().name())
                .set(SKYGEAR_DEPLOYMENTS.STATE, state)
                .set(SKYGEAR_DEPLOYMENTS.WORLD, built.site().world())
                .set(SKYGEAR_DEPLOYMENTS.WORLD_ID, built.site().worldId().toString())
                .set(SKYGEAR_DEPLOYMENTS.PIECES, pieces)
                .onConflict(SKYGEAR_DEPLOYMENTS.ID)
                .doUpdate()
                .set(SKYGEAR_DEPLOYMENTS.OWNER, built.owner().toString())
                .set(SKYGEAR_DEPLOYMENTS.STATE, state)
                .set(SKYGEAR_DEPLOYMENTS.WORLD, built.site().world())
                .set(SKYGEAR_DEPLOYMENTS.WORLD_ID, built.site().worldId().toString())
                .set(SKYGEAR_DEPLOYMENTS.PIECES, pieces)
                .execute())
        .thenAccept(ignored -> {});
  }

  @Override
  public CompletableFuture<Void> forget(UUID deployment) {
    return database
        .write(dsl ->
            dsl.deleteFrom(SKYGEAR_DEPLOYMENTS)
                .where(SKYGEAR_DEPLOYMENTS.ID.eq(deployment.toString()))
                .execute())
        .thenAccept(ignored -> {});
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
        .write(dsl -> {
          dsl.deleteFrom(SKYGEAR_DEPLOYMENTS)
              .where(SKYGEAR_DEPLOYMENTS.OWNER.eq(player.toString()))
              .execute();
          return dsl.deleteFrom(SKYGEAR_PLAYERS)
              .where(SKYGEAR_PLAYERS.PLAYER.eq(player.toString()))
              .execute();
        })
        .thenAccept(ignored -> {});
  }
}
