package com.shepherdjerred.thestorm.titles.adapter.db;

import static com.shepherdjerred.thestorm.titles.adapter.db.generated.Tables.TITLES_EQUIPPED;
import static com.shepherdjerred.thestorm.titles.adapter.db.generated.Tables.TITLES_GRANTED;
import static com.shepherdjerred.thestorm.titles.adapter.db.generated.Tables.TITLES_UNLOCKS;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.titles.app.TitleStore;
import com.shepherdjerred.thestorm.titles.domain.TitleCatalog;
import com.shepherdjerred.thestorm.titles.domain.TitleUnlock;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import org.jspecify.annotations.Nullable;

/** jOOQ-backed persistence for each player's equipped title, unlock history and OG wording. */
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
  public CompletableFuture<Map<String, TitleUnlock>> unlocks(UUID playerId) {
    var id = playerId.toString();
    return database.read(dsl -> {
      var unlocks = new LinkedHashMap<String, TitleUnlock>();
      dsl.select(TITLES_UNLOCKS.TITLE_ID, TITLES_UNLOCKS.UNLOCKED_AT, TITLES_UNLOCKS.BACKFILLED)
          .from(TITLES_UNLOCKS)
          .where(TITLES_UNLOCKS.PLAYER_ID.eq(id))
          .forEach(row ->
              unlocks.put(
                  row.value1(), new TitleUnlock(Instant.ofEpochMilli(row.value2()), row.value3())));
      return Map.copyOf(unlocks);
    });
  }

  @Override
  public CompletableFuture<Void> recordUnlocks(
      UUID playerId, Set<String> titleIds, Instant at, boolean backfilled) {
    if (titleIds.isEmpty()) {
      return CompletableFuture.completedFuture(null);
    }
    var id = playerId.toString();
    var millis = at.toEpochMilli();
    return database
        .write(dsl -> {
          var insert =
              dsl.insertInto(
                  TITLES_UNLOCKS,
                  TITLES_UNLOCKS.PLAYER_ID,
                  TITLES_UNLOCKS.TITLE_ID,
                  TITLES_UNLOCKS.UNLOCKED_AT,
                  TITLES_UNLOCKS.BACKFILLED);
          for (var titleId : titleIds) {
            insert = insert.values(id, titleId, millis, backfilled);
          }
          return insert.onConflictDoNothing().execute();
        })
        .thenAccept(ignored -> {});
  }

  @Override
  public CompletableFuture<Set<String>> granted(UUID playerId) {
    var id = playerId.toString();
    return database.read(dsl ->
        Set.copyOf(
            dsl.select(TITLES_GRANTED.TITLE_ID)
                .from(TITLES_GRANTED)
                .where(TITLES_GRANTED.PLAYER_ID.eq(id))
                .fetch(TITLES_GRANTED.TITLE_ID)));
  }

  @Override
  public CompletableFuture<Boolean> grant(
      UUID playerId, String titleId, String note, TitleUnlock unlock) {
    var id = playerId.toString();
    var millis = unlock.unlockedAt().toEpochMilli();
    return database.write(dsl -> {
      var added =
          dsl.insertInto(TITLES_GRANTED)
                  .set(TITLES_GRANTED.PLAYER_ID, id)
                  .set(TITLES_GRANTED.TITLE_ID, titleId)
                  .set(TITLES_GRANTED.NOTE, note)
                  .set(TITLES_GRANTED.GRANTED_AT, millis)
                  .onConflictDoNothing()
                  .execute()
              > 0;
      if (added) {
        dsl.insertInto(TITLES_UNLOCKS)
            .set(TITLES_UNLOCKS.PLAYER_ID, id)
            .set(TITLES_UNLOCKS.TITLE_ID, titleId)
            .set(TITLES_UNLOCKS.UNLOCKED_AT, millis)
            .set(TITLES_UNLOCKS.BACKFILLED, unlock.backfilled())
            .onConflictDoNothing()
            .execute();
      }
      return added;
    });
  }

  @Override
  public CompletableFuture<Void> reset(UUID playerId) {
    var id = playerId.toString();
    return database
        .write(dsl -> {
          dsl.deleteFrom(TITLES_EQUIPPED).where(TITLES_EQUIPPED.PLAYER_ID.eq(id)).execute();
          dsl.deleteFrom(TITLES_UNLOCKS).where(TITLES_UNLOCKS.PLAYER_ID.eq(id)).execute();
          dsl.deleteFrom(TITLES_GRANTED).where(TITLES_GRANTED.PLAYER_ID.eq(id)).execute();
          return true;
        })
        .thenAccept(ignored -> {});
  }
}
