package com.shepherdjerred.thestorm.towns.adapter.db;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.towns.domain.land.ClaimFlag;
import java.io.InputStream;
import java.net.URL;
import java.net.URLClassLoader;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Objects;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * V16 lets a claim carry the friends flag. The table is rebuilt to widen its check, so every flag
 * stored before it must come through unchanged.
 */
final class ClaimFriendsMigrationTest {

  private static final List<String> BEFORE_FRIENDS_FLAG =
      List.of(
          "V1__towns_and_claims.sql",
          "V2__ranks_locks_pvp.sql",
          "V3__lock_grants_and_options.sql",
          "V4__pending_treasury_payouts.sql",
          "V5__parcels.sql",
          "V6__historical_container_locks.sql",
          "V7__camps.sql",
          "V8__lock_types.sql",
          "V9__lock_access_and_modes.sql",
          "V10__heritage_town_import.sql",
          "V11__historical_custody.sql",
          "V14__locks_shared_with_town.sql",
          "V15__lock_friends_and_preferences.sql");

  private static final UUID TOWN = UUID.fromString("00000000-0000-4000-8000-0000000000f1");

  @TempDir Path directory;

  private StormDatabase database;

  @BeforeEach
  void openBeforeFriendsFlag() throws Exception {
    var migrations = directory.resolve("v15/db/migration/towns");
    Files.createDirectories(migrations);
    for (var name : BEFORE_FRIENDS_FLAG) {
      try (InputStream in =
          Objects.requireNonNull(
              ClaimFriendsMigrationTest.class.getResourceAsStream("/db/migration/towns/" + name),
              name)) {
        Files.copy(in, migrations.resolve(name));
      }
    }
    database = StormDatabase.open(directory.resolve("t.db"));
    try (var older =
        new URLClassLoader(
            new URL[] {directory.resolve("v15").toUri().toURL()},
            ClassLoader.getPlatformClassLoader())) {
      database.migrate("towns", older);
    }
  }

  @AfterEach
  void close() {
    database.close();
  }

  private static <T> T await(CompletableFuture<T> future) throws Exception {
    return future.get(10, TimeUnit.SECONDS);
  }

  private void sql(String statement) throws Exception {
    await(database.write(dsl -> dsl.execute(statement)));
  }

  private List<String> flagsOf(int chunkX) throws Exception {
    return await(
        database.read(dsl ->
            dsl.fetch("SELECT flag FROM towns_claim_flag WHERE chunk_x = ? ORDER BY flag", chunkX)
                .getValues("flag", String.class)));
  }

  @Test
  void flagsStoredBeforeComeThroughAndFriendsIsNowAllowed() throws Exception {
    sql("INSERT INTO towns_town (id, name, created_at) VALUES ('%s', 'Aegis', 0)".formatted(TOWN));
    sql(
        "INSERT INTO towns_claim (world, chunk_x, chunk_z, town_id, claimed_at) VALUES ('world', 0, 0, '%s', 0)"
            .formatted(TOWN));
    sql(
        "INSERT INTO towns_claim (world, chunk_x, chunk_z, town_id, claimed_at) VALUES ('world', 1, 0, '%s', 0)"
            .formatted(TOWN));
    sql("INSERT INTO towns_claim_flag VALUES ('world', 0, 0, 'PVP')");
    sql("INSERT INTO towns_claim_flag VALUES ('world', 0, 0, 'PUBLIC_BUILD')");
    sql("INSERT INTO towns_claim_flag VALUES ('world', 1, 0, 'EXPLOSIONS')");
    assertThatThrownBy(() -> sql("INSERT INTO towns_claim_flag VALUES ('world', 1, 0, 'FRIENDS')"))
        .hasMessageContaining("CHECK");

    database.migrate("towns", ClaimFriendsMigrationTest.class.getClassLoader());

    assertThat(flagsOf(0)).containsExactly("PUBLIC_BUILD", "PVP");
    assertThat(flagsOf(1)).containsExactly("EXPLOSIONS");
    sql("INSERT INTO towns_claim_flag VALUES ('world', 1, 0, '" + ClaimFlag.FRIENDS.name() + "')");
    assertThat(flagsOf(1)).containsExactly("EXPLOSIONS", "FRIENDS");
    sql("DELETE FROM towns_claim WHERE chunk_x = 1");
    assertThat(flagsOf(1)).isEmpty();
  }
}
