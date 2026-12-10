package com.shepherdjerred.thestorm.tracks.adapter.db;

import static com.shepherdjerred.thestorm.tracks.app.Track.GOVERNOR;
import static com.shepherdjerred.thestorm.tracks.app.Track.MECHANIC;
import static com.shepherdjerred.thestorm.tracks.app.Track.SHOPKEEPER;
import static com.shepherdjerred.thestorm.tracks.app.Track.SPELLCASTER;
import static com.shepherdjerred.thestorm.tracks.domain.Progressions.owning;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import java.io.InputStream;
import java.net.URLClassLoader;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Arrays;
import java.util.List;
import java.util.Objects;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * V2 retires the Engineer track: each Engineer level becomes a Mechanic level, a player who owned
 * both keeps the higher level at the earlier position, and positions close up without gaps.
 */
final class EngineerRetirementMigrationTest {

  private static final UUID ENGINEER_ONLY = new UUID(1, 1);
  private static final UUID ENGINEER_SECONDARY = new UUID(1, 2);
  private static final UUID ENGINEER_FIRST = new UUID(1, 3);
  private static final UUID MECHANIC_FIRST = new UUID(1, 4);
  private static final UUID NO_ENGINEER = new UUID(1, 5);
  private static final UUID EVERY_TRACK = new UUID(1, 6);

  @TempDir Path directory;

  private StormDatabase database;

  @BeforeEach
  void openAtVersionOne() throws Exception {
    var migrations = directory.resolve("v1/db/migration/tracks");
    Files.createDirectories(migrations);
    var name = "V1__progress.sql";
    try (InputStream in =
        Objects.requireNonNull(
            EngineerRetirementMigrationTest.class.getResourceAsStream(
                "/db/migration/tracks/" + name),
            name)) {
      Files.copy(in, migrations.resolve(name));
    }
    database = StormDatabase.open(directory.resolve("t.db"));
    try (var v1 =
        new URLClassLoader(
            new java.net.URL[] {directory.resolve("v1").toUri().toURL()},
            ClassLoader.getPlatformClassLoader())) {
      database.migrate("tracks", v1);
    }
  }

  @AfterEach
  void close() {
    database.close();
  }

  private static <T> T await(CompletableFuture<T> future) throws Exception {
    return future.get(30, TimeUnit.SECONDS);
  }

  private void seed(UUID player, @Nullable Long lastPurchase, Object... trackLevelPairs)
      throws Exception {
    await(
        database.write(dsl ->
            dsl.execute(
                "INSERT INTO tracks_player (player_id, last_purchase_at) VALUES (?, ?)",
                player.toString(),
                lastPurchase)));
    for (var index = 0; index < trackLevelPairs.length; index += 2) {
      var track = trackLevelPairs[index];
      var level = trackLevelPairs[index + 1];
      var position = index / 2;
      await(
          database.write(dsl ->
              dsl.execute(
                  "INSERT INTO tracks_level (player_id, track, level, position)"
                      + " VALUES (?, ?, ?, ?)",
                  player.toString(),
                  track,
                  level,
                  position)));
    }
  }

  private List<List<Object>> rows(String query) throws Exception {
    return await(
        database.read(dsl ->
            dsl.fetch(query).stream().map(record -> Arrays.asList(record.intoArray())).toList()));
  }

  @Test
  void engineerLevelsBecomeMechanicLevelsAndPositionsCloseUp() throws Exception {
    seed(ENGINEER_ONLY, 1_000L, "engineer", 1);
    seed(ENGINEER_SECONDARY, 2_000L, "governor", 4, "engineer", 2, "shopkeeper", 1);
    seed(ENGINEER_FIRST, null, "engineer", 4, "spellcaster", 2, "mechanic", 3);
    seed(MECHANIC_FIRST, 3_000L, "mechanic", 3, "engineer", 2, "governor", 1);
    seed(NO_ENGINEER, 4_000L, "spellcaster", 5, "mechanic", 2);
    seed(
        EVERY_TRACK,
        5_000L,
        "governor",
        5,
        "shopkeeper",
        4,
        "engineer",
        5,
        "mechanic",
        3,
        "spellcaster",
        1);
    var playersBefore = rows("SELECT player_id, last_purchase_at FROM tracks_player ORDER BY 1");

    database.migrate("tracks", EngineerRetirementMigrationTest.class.getClassLoader());

    var store = new JooqTrackStore(database);
    assertThat(await(store.load(ENGINEER_ONLY)).owned()).isEqualTo(owning(MECHANIC, 1).owned());
    assertThat(await(store.load(ENGINEER_SECONDARY)).owned())
        .isEqualTo(owning(GOVERNOR, 4, MECHANIC, 2, SHOPKEEPER, 1).owned());
    assertThat(await(store.load(ENGINEER_FIRST)).owned())
        .isEqualTo(owning(MECHANIC, 4, SPELLCASTER, 2).owned());
    assertThat(await(store.load(MECHANIC_FIRST)).owned())
        .isEqualTo(owning(MECHANIC, 3, GOVERNOR, 1).owned());
    assertThat(await(store.load(NO_ENGINEER)).owned())
        .isEqualTo(owning(SPELLCASTER, 5, MECHANIC, 2).owned());
    assertThat(await(store.load(EVERY_TRACK)).owned())
        .isEqualTo(owning(GOVERNOR, 5, SHOPKEEPER, 4, MECHANIC, 5, SPELLCASTER, 1).owned());
    assertThat(rows("SELECT player_id, last_purchase_at FROM tracks_player ORDER BY 1"))
        .isEqualTo(playersBefore);
    assertThat(rows("SELECT COUNT(*) FROM tracks_level WHERE track = 'engineer'"))
        .containsExactly(List.of(0));
    assertThat(rows("SELECT name FROM sqlite_master WHERE name LIKE '%_v2'")).isEmpty();
  }
}
