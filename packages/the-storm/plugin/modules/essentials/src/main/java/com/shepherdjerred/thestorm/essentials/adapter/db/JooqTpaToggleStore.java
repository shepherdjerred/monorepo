package com.shepherdjerred.thestorm.essentials.adapter.db;

import static com.shepherdjerred.thestorm.essentials.adapter.db.generated.Tables.ESSENTIALS_TPA_DECLINING;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.essentials.app.store.TpaToggleStore;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.stream.Collectors;

/** {@code /tptoggle} choices in SQLite; only players who turned requests off have a row. */
public final class JooqTpaToggleStore implements TpaToggleStore {

  private final StormDatabase database;

  public JooqTpaToggleStore(StormDatabase database) {
    this.database = database;
  }

  @Override
  public CompletableFuture<Set<UUID>> declining() {
    return database.read(dsl ->
        dsl.select(ESSENTIALS_TPA_DECLINING.PLAYER).from(ESSENTIALS_TPA_DECLINING).fetch().stream()
            .map(row -> UUID.fromString(row.value1()))
            .collect(Collectors.toUnmodifiableSet()));
  }

  @Override
  public CompletableFuture<Void> save(UUID player, boolean accepting) {
    var id = player.toString();
    return database
        .write(dsl -> {
          if (accepting) {
            return dsl.deleteFrom(ESSENTIALS_TPA_DECLINING)
                .where(ESSENTIALS_TPA_DECLINING.PLAYER.eq(id))
                .execute();
          }
          return dsl.insertInto(ESSENTIALS_TPA_DECLINING)
              .set(ESSENTIALS_TPA_DECLINING.PLAYER, id)
              .onConflictDoNothing()
              .execute();
        })
        .thenAccept(changed -> {});
  }
}
