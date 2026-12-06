package com.shepherdjerred.thestorm.titles.adapter.db;

import static com.shepherdjerred.thestorm.titles.adapter.db.generated.Tables.TITLES_EQUIPPED;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.titles.app.TitleStore;
import com.shepherdjerred.thestorm.titles.domain.TitleCatalog;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.jspecify.annotations.Nullable;

/** jOOQ-backed persistence for each player's equipped title. */
public final class JooqTitleStore implements TitleStore {

  private final StormDatabase database;

  public JooqTitleStore(StormDatabase database) {
    this.database = database;
  }

  @Override
  public CompletableFuture<Optional<String>> equipped(UUID playerId) {
    var id = playerId.toString();
    return database.read(dsl -> {
      var row =
          dsl.select(TITLES_EQUIPPED.TITLE_ID)
              .from(TITLES_EQUIPPED)
              .where(TITLES_EQUIPPED.PLAYER_ID.eq(id))
              .fetchOne();
      if (row == null) {
        return Optional.of(TitleCatalog.DEFAULT_ID);
      }
      return Optional.ofNullable(row.value1());
    });
  }

  @Override
  public CompletableFuture<Void> setEquipped(UUID playerId, @Nullable String titleId) {
    var id = playerId.toString();
    return database
        .write(dsl -> {
          dsl.insertInto(TITLES_EQUIPPED)
              .set(TITLES_EQUIPPED.PLAYER_ID, id)
              .set(TITLES_EQUIPPED.TITLE_ID, titleId)
              .onConflict(TITLES_EQUIPPED.PLAYER_ID)
              .doUpdate()
              .set(TITLES_EQUIPPED.TITLE_ID, titleId)
              .execute();
          return true;
        })
        .thenAccept(ignored -> {});
  }

  @Override
  public CompletableFuture<Void> reset(UUID playerId) {
    var id = playerId.toString();
    return database
        .write(dsl -> {
          dsl.deleteFrom(TITLES_EQUIPPED).where(TITLES_EQUIPPED.PLAYER_ID.eq(id)).execute();
          return true;
        })
        .thenAccept(ignored -> {});
  }
}
