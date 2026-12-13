package com.shepherdjerred.thestorm.snd.adapter.db;

import static com.shepherdjerred.thestorm.snd.testing.Samples.T0;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import java.net.URL;
import java.net.URLClassLoader;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** An operator's quarantines outlast a restart: they are read back from the database. */
final class JooqQuarantineStoreTest {

  @TempDir Path directory;

  @Test
  void upgradesHistoricalQuarantinesWithoutChangingMigrationHistory() throws Exception {
    var oldRoot = directory.resolve("v6");
    var migrations = oldRoot.resolve("db/migration/rwf");
    Files.createDirectories(migrations);
    for (var migration :
        List.of(
            "V1__rwf.sql",
            "V2__credits_currency.sql",
            "V2_1__legacy_crystal_earnings.sql",
            "V3__match_stats.sql",
            "V4__kit_shop.sql",
            "V5__snapshot_flight_and_immunity.sql",
            "V6__killstreak_preferences.sql")) {
      try (var input =
          Objects.requireNonNull(
              getClass().getResourceAsStream("/db/migration/rwf/" + migration))) {
        Files.copy(input, migrations.resolve(migration));
      }
    }

    var file = directory.resolve("upgrade.db");
    try (var database = StormDatabase.open(file);
        var old =
            new URLClassLoader(
                new URL[] {oldRoot.toUri().toURL()}, ClassLoader.getPlatformClassLoader())) {
      database.migrate("rwf", old);
      database
          .write(dsl ->
              dsl.execute(
                  "INSERT INTO rwf_map_quarantine (map_id, reason, quarantined_by, quarantined_at)"
                      + " VALUES ('harbour', 'blocked spawn', 'Operator', 12345)"))
          .join();
      var history =
          database
              .read(dsl ->
                  dsl
                      .fetch(
                          "SELECT version, checksum FROM flyway_rwf_history ORDER BY installed_rank")
                      .stream()
                      .map(row -> Arrays.asList(row.intoArray()))
                      .toList())
              .join();

      database.migrate("rwf", getClass().getClassLoader());

      var rows =
          database
              .read(dsl ->
                  dsl
                      .fetch(
                          "SELECT map_id, reason, quarantined_by, quarantined_at FROM snd_map_quarantine")
                      .stream()
                      .map(row -> Arrays.asList(row.intoArray()))
                      .toList())
              .join();
      assertThat(rows).containsExactly(List.of("harbour", "blocked spawn", "Operator", 12345L));
      var after =
          database
              .read(dsl ->
                  dsl
                      .fetch(
                          "SELECT version, checksum FROM flyway_rwf_history WHERE version IN ('1', '2', '2.1', '3', '4', '5', '6') ORDER BY installed_rank")
                      .stream()
                      .map(row -> Arrays.asList(row.intoArray()))
                      .toList())
              .join();
      assertThat(after).isEqualTo(history);
      assertThat(
              database
                  .read(dsl ->
                      dsl.fetch(
                          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'rwf_map_quarantine'"))
                  .join())
          .isEmpty();
      assertThat(new JooqQuarantineStore(database).all().join())
          .containsEntry("harbour", "blocked spawn");
    }
  }

  @Test
  void aQuarantineIsKeptAcrossARestartUntilItIsReleased() {
    var file = directory.resolve("t.db");
    try (var database = StormDatabase.open(file)) {
      database.migrate("rwf", getClass().getClassLoader());
      var store = new JooqQuarantineStore(database);
      store.quarantine("harbour", "a bomb nobody can reach", "Op", T0).join();
      store.quarantine("harbour", "still broken", "Op", T0.plusSeconds(5)).join();
      store.quarantine("canyon", "testing", "Op", T0).join();
    }
    try (var database = StormDatabase.open(file)) {
      database.migrate("rwf", getClass().getClassLoader());
      var store = new JooqQuarantineStore(database);

      assertThat(store.all().join())
          .isEqualTo(Map.of("harbour", "still broken", "canyon", "testing"));
      store.release("canyon").join();
      assertThat(store.all().join()).containsOnlyKeys("harbour");
    }
  }
}
