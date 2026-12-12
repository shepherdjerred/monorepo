package com.shepherdjerred.thestorm.mobs.app;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.mobs.MobsModule;
import com.shepherdjerred.thestorm.mobs.adapter.db.JooqBeginnerTimeStore;
import com.shepherdjerred.thestorm.mobs.adapter.db.JooqMobProgressionTimeStore;
import java.nio.file.Path;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

final class MobProgressionTimeStoreTest {
  private static final UUID BEGINNER_GREATER =
      UUID.fromString("00000000-0000-0000-0000-000000000001");
  private static final UUID STATS_GREATER = UUID.fromString("00000000-0000-0000-0000-000000000002");
  private static final UUID STATS_ONLY = UUID.fromString("00000000-0000-0000-0000-000000000003");

  @TempDir Path directory;

  @Test
  void importsTheGreaterActiveTimeOnceAndDoesNotReseedAReset() {
    var path = directory.resolve("progression.db");
    try (var database = StormDatabase.open(path)) {
      database.migrate("mobs", MobsModule.class.getClassLoader());
      var beginners = new JooqBeginnerTimeStore(database);
      beginners.save(BEGINNER_GREATER, 40_000).join();
      beginners.save(STATS_GREATER, 10_000).join();
      database
          .write(dsl -> {
            dsl.execute(
                "CREATE TABLE stats_player (player_uuid TEXT PRIMARY KEY, active_ms INTEGER)");
            return dsl.execute(
                "INSERT INTO stats_player (player_uuid, active_ms) VALUES (?, ?), (?, ?), (?, ?)",
                BEGINNER_GREATER.toString(),
                30_000,
                STATS_GREATER.toString(),
                20_000,
                STATS_ONLY.toString(),
                60_000);
          })
          .join();

      var store = new JooqMobProgressionTimeStore(database);
      assertThat(store.load().join())
          .containsExactlyInAnyOrderEntriesOf(
              Map.of(BEGINNER_GREATER, 40_000L, STATS_GREATER, 20_000L, STATS_ONLY, 60_000L));
      store.save(BEGINNER_GREATER, 90_000).join();
      store.save(BEGINNER_GREATER, 80_000).join();
      store.reset(STATS_GREATER).join();
    }
    try (var database = StormDatabase.open(path)) {
      var store = new JooqMobProgressionTimeStore(database);
      assertThat(store.load().join())
          .containsExactlyInAnyOrderEntriesOf(
              Map.of(BEGINNER_GREATER, 90_000L, STATS_ONLY, 60_000L));
    }
  }

  @Test
  void canImportFromTheBeginnerClockWhenTheStatsModuleHasNoTables() {
    try (var database = StormDatabase.open(directory.resolve("beginner-only.db"))) {
      database.migrate("mobs", MobsModule.class.getClassLoader());
      new JooqBeginnerTimeStore(database).save(BEGINNER_GREATER, 40_000).join();

      assertThat(new JooqMobProgressionTimeStore(database).load().join())
          .containsExactlyEntriesOf(Map.of(BEGINNER_GREATER, 40_000L));
    }
  }
}
