package com.shepherdjerred.thestorm.towns.adapter.db;

import static com.shepherdjerred.thestorm.towns.domain.Fixtures.MEMBER;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.NOMAD;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.OWNER;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.towns.domain.lock.Lock;
import com.shepherdjerred.thestorm.towns.domain.lock.LockModes;
import java.io.InputStream;
import java.net.URL;
import java.net.URLClassLoader;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * V15 shares every ordinary lock stored before it with its owner's friends, leaves restored
 * historical locks as recorded, and turns the {@code nolock} switch into the {@code auto_lock}
 * master switch with every other preference at its default.
 */
final class LockPreferencesMigrationTest {

  private static final List<String> BEFORE_FRIENDS =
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
          "V14__locks_shared_with_town.sql");

  private static final UUID ORDINARY = UUID.fromString("00000000-0000-4000-8000-0000000000e1");
  private static final UUID RESTORED = UUID.fromString("00000000-0000-4000-8000-0000000000e2");
  private static final UUID TEMPLATE = UUID.fromString("00000000-0000-4000-8000-0000000000e3");

  @TempDir Path directory;

  private StormDatabase database;
  private JooqLocksStore locks;

  @BeforeEach
  void openBeforeFriends() throws Exception {
    var migrations = directory.resolve("v14/db/migration/towns");
    Files.createDirectories(migrations);
    for (var name : BEFORE_FRIENDS) {
      try (InputStream in =
          Objects.requireNonNull(
              LockPreferencesMigrationTest.class.getResourceAsStream("/db/migration/towns/" + name),
              name)) {
        Files.copy(in, migrations.resolve(name));
      }
    }
    database = StormDatabase.open(directory.resolve("t.db"));
    try (var older =
        new URLClassLoader(
            new URL[] {directory.resolve("v14").toUri().toURL()},
            ClassLoader.getPlatformClassLoader())) {
      database.migrate("towns", older);
    }
    locks = new JooqLocksStore(database);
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

  @Test
  void ordinaryLocksAreSharedWithFriendsOnceAndRestoredLocksKeepTheirRecord() throws Exception {
    sql(
        "INSERT INTO towns_lock (id, owner_id, shared_with_town) VALUES ('%s', '%s', 1)"
            .formatted(ORDINARY, OWNER));
    sql("INSERT INTO towns_lock (id, owner_id) VALUES ('%s', '%s')".formatted(RESTORED, MEMBER));
    sql(
        "INSERT INTO towns_lock_restoration (lock_id, request_id, holding_id) VALUES ('%s', '%s', 'parcel:old')"
            .formatted(RESTORED, UUID.randomUUID()));
    sql(
        "INSERT INTO towns_lock_historical_owner (lock_id, player_id, player_name) VALUES ('%s', '%s', 'Member')"
            .formatted(RESTORED, MEMBER));
    sql(
        "INSERT INTO towns_lock_block (world, x, y, z, lock_id) VALUES ('world', 1, 64, 1, '%s')"
            .formatted(ORDINARY));
    sql(
        "INSERT INTO towns_lock_block (world, x, y, z, lock_id) VALUES ('world', 2, 64, 1, '%s')"
            .formatted(RESTORED));

    database.migrate("towns", LockPreferencesMigrationTest.class.getClassLoader());

    var stored = await(locks.loadAll());
    assertThat(stored).extracting(Lock::id).containsExactlyInAnyOrder(ORDINARY, RESTORED);
    for (var lock : stored) {
      assertThat(lock.options().sharedWithFriends()).isEqualTo(lock.id().equals(ORDINARY));
    }
  }

  @Test
  void noLockBecomesAutoLockOffAndEveryOtherPreferenceKeepsItsDefault() throws Exception {
    sql(
        "INSERT INTO towns_lock_mode (player_id, persist, nolock, drop_transfer, quiet, template_id) VALUES ('%s', 0, 1, 0, 1, NULL)"
            .formatted(OWNER));
    sql(
        "INSERT INTO towns_lock_mode (player_id, persist, nolock, drop_transfer, quiet, template_id) VALUES ('%s', 1, 0, 1, 0, '%s')"
            .formatted(NOMAD, TEMPLATE));

    database.migrate("towns", LockPreferencesMigrationTest.class.getClassLoader());

    var modes = await(locks.loadModes());
    assertThat(modes.get(OWNER))
        .isEqualTo(
            new LockModes(
                false, false, true, true, true, true, true, false, true, false, Optional.empty()));
    assertThat(modes.get(NOMAD))
        .isEqualTo(
            new LockModes(
                true,
                true,
                true,
                true,
                true,
                true,
                true,
                true,
                false,
                false,
                Optional.of(TEMPLATE)));
    assertThat(modes).hasSize(2);
    assertThat(Map.copyOf(modes).get(MEMBER)).isNull();
  }
}
