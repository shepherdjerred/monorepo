package com.shepherdjerred.thestorm.titles.adapter.db;

import static com.shepherdjerred.thestorm.titles.adapter.db.generated.Tables.TITLES_CUSTOM;
import static com.shepherdjerred.thestorm.titles.adapter.db.generated.Tables.TITLES_EQUIPPED;
import static com.shepherdjerred.thestorm.titles.adapter.db.generated.Tables.TITLES_UNLOCKS;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.titles.app.TitleStore;
import com.shepherdjerred.thestorm.titles.domain.CustomTitleText;
import com.shepherdjerred.thestorm.titles.domain.TitleCatalog;
import com.shepherdjerred.thestorm.titles.domain.TitleUnlock;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Optional;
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
      dsl.select(
              TITLES_UNLOCKS.TITLE_ID,
              TITLES_UNLOCKS.UNLOCKED_AT,
              TITLES_UNLOCKS.BACKFILLED,
              org.jooq.impl.DSL.field("display_name", String.class))
          .from(TITLES_UNLOCKS)
          .where(TITLES_UNLOCKS.PLAYER_ID.eq(id))
          .forEach(row ->
              unlocks.put(
                  row.value1(),
                  new TitleUnlock(Instant.ofEpochMilli(row.value2()), row.value3(), row.value4())));
      return Map.copyOf(unlocks);
    });
  }

  @Override
  public CompletableFuture<Void> recordSeasonalUnlock(
      UUID playerId, String titleId, String displayName, Instant at) {
    return database
        .write(dsl ->
            dsl.execute(
                "INSERT INTO titles_unlocks (player_id, title_id, unlocked_at, backfilled, display_name) VALUES (?, ?, ?, 0, ?) ON CONFLICT DO NOTHING",
                playerId.toString(),
                titleId,
                at.toEpochMilli(),
                displayName))
        .thenAccept(ignored -> {});
  }

  @Override
  public CompletableFuture<Void> recordUnlocks(UUID playerId, Map<String, TitleUnlock> unlocks) {
    if (unlocks.isEmpty()) {
      return CompletableFuture.completedFuture(null);
    }
    var id = playerId.toString();
    return database
        .write(dsl -> {
          var insert =
              dsl.insertInto(
                  TITLES_UNLOCKS,
                  TITLES_UNLOCKS.PLAYER_ID,
                  TITLES_UNLOCKS.TITLE_ID,
                  TITLES_UNLOCKS.UNLOCKED_AT,
                  TITLES_UNLOCKS.BACKFILLED);
          for (var entry : unlocks.entrySet()) {
            var unlock = entry.getValue();
            insert =
                insert.values(
                    id, entry.getKey(), unlock.unlockedAt().toEpochMilli(), unlock.backfilled());
          }
          return insert.onConflictDoNothing().execute();
        })
        .thenAccept(ignored -> {});
  }

  @Override
  public CompletableFuture<Optional<CustomTitleText>> customText(UUID playerId) {
    var id = playerId.toString();
    return database.read(dsl ->
        Optional.ofNullable(
                dsl.select(TITLES_CUSTOM.TEXT)
                    .from(TITLES_CUSTOM)
                    .where(TITLES_CUSTOM.PLAYER_ID.eq(id))
                    .fetchOne(TITLES_CUSTOM.TEXT))
            .map(CustomTitleText::new));
  }

  @Override
  public CompletableFuture<Void> setCustomText(UUID playerId, CustomTitleText text, Instant at) {
    var id = playerId.toString();
    var millis = at.toEpochMilli();
    return database
        .write(dsl ->
            dsl.insertInto(TITLES_CUSTOM)
                .set(TITLES_CUSTOM.PLAYER_ID, id)
                .set(TITLES_CUSTOM.TEXT, text.value())
                .set(TITLES_CUSTOM.SET_AT, millis)
                .onConflict(TITLES_CUSTOM.PLAYER_ID)
                .doUpdate()
                .set(TITLES_CUSTOM.TEXT, text.value())
                .set(TITLES_CUSTOM.SET_AT, millis)
                .execute())
        .thenAccept(ignored -> {});
  }

  @Override
  public CompletableFuture<Boolean> clearCustomText(UUID playerId) {
    var id = playerId.toString();
    return database.write(
        dsl -> dsl.deleteFrom(TITLES_CUSTOM).where(TITLES_CUSTOM.PLAYER_ID.eq(id)).execute() > 0);
  }

  @Override
  public CompletableFuture<Void> reset(UUID playerId) {
    var id = playerId.toString();
    return database
        .write(dsl -> {
          dsl.deleteFrom(TITLES_EQUIPPED).where(TITLES_EQUIPPED.PLAYER_ID.eq(id)).execute();
          dsl.deleteFrom(TITLES_UNLOCKS).where(TITLES_UNLOCKS.PLAYER_ID.eq(id)).execute();
          dsl.deleteFrom(TITLES_CUSTOM).where(TITLES_CUSTOM.PLAYER_ID.eq(id)).execute();
          return true;
        })
        .thenAccept(ignored -> {});
  }
}
