package com.shepherdjerred.thestorm.shops.adapter.db;

import static com.shepherdjerred.thestorm.shops.adapter.db.generated.Tables.SHOPS_QUIET_OWNER;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.shops.app.TradeNoticeStore;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.stream.Collectors;

/** Owners with trade messages off, in SQLite; owners with them on have no row. */
public final class JooqTradeNoticeStore implements TradeNoticeStore {

  private final StormDatabase database;

  public JooqTradeNoticeStore(StormDatabase database) {
    this.database = database;
  }

  @Override
  public CompletableFuture<Set<UUID>> quiet() {
    return database.read(dsl ->
        dsl.select(SHOPS_QUIET_OWNER.PLAYER).from(SHOPS_QUIET_OWNER).fetch().stream()
            .map(row -> UUID.fromString(row.value1()))
            .collect(Collectors.toUnmodifiableSet()));
  }

  @Override
  public CompletableFuture<Void> save(UUID owner, boolean notices) {
    var id = owner.toString();
    return database
        .write(dsl -> {
          if (notices) {
            return dsl.deleteFrom(SHOPS_QUIET_OWNER)
                .where(SHOPS_QUIET_OWNER.PLAYER.eq(id))
                .execute();
          }
          return dsl.insertInto(SHOPS_QUIET_OWNER)
              .set(SHOPS_QUIET_OWNER.PLAYER, id)
              .onConflictDoNothing()
              .execute();
        })
        .thenAccept(changed -> {});
  }
}
