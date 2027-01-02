package com.shepherdjerred.thestorm.skylands.adapter.db;

import static com.shepherdjerred.thestorm.skylands.adapter.db.generated.Tables.SKYLANDS_BOSS_KILLS;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.skylands.app.BossKillStore;
import com.shepherdjerred.thestorm.skylands.domain.EntryBoss;
import java.time.Instant;
import java.util.EnumSet;
import java.util.HashMap;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;

/** Boss kills in SQLite ({@code skylands_boss_kills}). */
public final class JooqBossKillStore implements BossKillStore {
  private final StormDatabase database;

  public JooqBossKillStore(StormDatabase database) {
    this.database = database;
  }

  @Override
  public CompletableFuture<Map<UUID, Set<EntryBoss>>> all() {
    return database.read(dsl -> {
      var kills = new HashMap<UUID, Set<EntryBoss>>();
      dsl.selectFrom(SKYLANDS_BOSS_KILLS)
          .forEach(row ->
              kills
                  .computeIfAbsent(
                      UUID.fromString(row.getPlayerId()), _ -> EnumSet.noneOf(EntryBoss.class))
                  .add(EntryBoss.valueOf(row.getBoss())));
      return kills;
    });
  }

  @Override
  public CompletableFuture<Void> record(UUID player, EntryBoss boss, Instant at) {
    return database
        .write(dsl ->
            dsl.insertInto(SKYLANDS_BOSS_KILLS)
                .set(SKYLANDS_BOSS_KILLS.PLAYER_ID, player.toString())
                .set(SKYLANDS_BOSS_KILLS.BOSS, boss.name())
                .set(SKYLANDS_BOSS_KILLS.CREDITED_AT, at.toEpochMilli())
                .onConflictDoNothing()
                .execute())
        .thenAccept(_ -> {});
  }

  @Override
  public CompletableFuture<Void> reset(UUID player) {
    return database
        .write(dsl ->
            dsl.deleteFrom(SKYLANDS_BOSS_KILLS)
                .where(SKYLANDS_BOSS_KILLS.PLAYER_ID.eq(player.toString()))
                .execute())
        .thenAccept(_ -> {});
  }
}
