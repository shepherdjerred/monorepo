package com.shepherdjerred.thestorm.sndbots.adapter.db;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import java.net.URL;
import java.net.URLClassLoader;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Arrays;
import java.util.List;
import java.util.Objects;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

final class SndBotsTablesUpgradeTest {
  @TempDir Path directory;

  @Test
  void retainsStatsBondsMemoriesAndHistory() throws Exception {
    var root = directory.resolve("v2");
    var target = root.resolve("db/migration/rwfbots");
    Files.createDirectories(target);
    for (var name : List.of("V1__rwfbots.sql", "V2__rwfbots_bonds.sql")) {
      try (var input =
          Objects.requireNonNull(getClass().getResourceAsStream("/db/migration/rwfbots/" + name))) {
        Files.copy(input, target.resolve(name));
      }
    }
    var player = new UUID(0, 1).toString();
    try (var database = StormDatabase.open(directory.resolve("upgrade.db"));
        var old =
            new URLClassLoader(
                new URL[] {root.toUri().toURL()}, ClassLoader.getPlatformClassLoader())) {
      database.migrate("rwfbots", old);
      database
          .write(dsl -> {
            dsl.execute(
                "INSERT INTO rwfbots_personality_stats VALUES ('bot', 4, 2, 7, 3, 1, 2, 25.0, 8.0, 10)");
            dsl.execute(
                "INSERT INTO rwfbots_player_bonds VALUES (?, 'bot', 1, 30, 4, 2, 1, 3, 2, 1, 1, 1, '', 10, 20)",
                player);
            dsl.execute(
                "INSERT INTO rwfbots_bond_memories VALUES ('memory', ?, 'bot', 'LAST_STAND', 5, 'yard', 1, 'ALLY', 20)",
                player);
            return true;
          })
          .join();
      var history =
          database
              .read(dsl ->
                  dsl
                      .fetch(
                          "SELECT version, checksum FROM flyway_rwfbots_history ORDER BY installed_rank")
                      .stream()
                      .map(row -> Arrays.asList(row.intoArray()))
                      .toList())
              .join();
      database.migrate("rwfbots", getClass().getClassLoader());
      assertThat(
              database
                  .read(dsl ->
                      dsl
                          .fetch(
                              "SELECT version, checksum FROM flyway_rwfbots_history WHERE version IN ('1', '2') ORDER BY installed_rank")
                          .stream()
                          .map(row -> Arrays.asList(row.intoArray()))
                          .toList())
                  .join())
          .isEqualTo(history);
      assertThat(new JooqPersonalityStatsStore(database).loadAll().join()).hasSize(1);
      assertThat(new JooqBondStore(database).loadAll().join())
          .singleElement()
          .satisfies(bond -> {
            assertThat(bond.personalityId()).isEqualTo("bot");
            assertThat(bond.points()).isEqualTo(30);
            assertThat(bond.memories()).hasSize(1);
          });
      assertThat(
              database
                  .read(dsl ->
                      dsl.fetch(
                          "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'rwfbots_%'"))
                  .join())
          .isEmpty();
    }
  }
}
