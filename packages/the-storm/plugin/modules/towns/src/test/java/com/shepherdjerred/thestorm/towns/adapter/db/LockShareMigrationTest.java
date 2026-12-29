package com.shepherdjerred.thestorm.towns.adapter.db;

import static com.shepherdjerred.thestorm.towns.domain.Fixtures.MEMBER;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.NOMAD;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.OWNER;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.towns.domain.lock.Lock;
import com.shepherdjerred.thestorm.towns.domain.lock.LockGrant;
import com.shepherdjerred.thestorm.towns.domain.lock.LockType;
import java.io.InputStream;
import java.net.URL;
import java.net.URLClassLoader;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.util.stream.Collectors;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/**
 * V14 shares every ordinary lock stored before it with its owner's town, once, and leaves restored
 * historical locks exactly as recorded.
 */
final class LockShareMigrationTest {

  private static final List<String> BEFORE_SHARING =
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
          "V11__historical_custody.sql");

  @TempDir Path directory;

  private StormDatabase database;
  private JooqLocksStore locks;

  @BeforeEach
  void openAtVersionEleven() throws Exception {
    var migrations = directory.resolve("v11/db/migration/towns");
    Files.createDirectories(migrations);
    for (var name : BEFORE_SHARING) {
      try (InputStream in =
          Objects.requireNonNull(
              LockShareMigrationTest.class.getResourceAsStream("/db/migration/towns/" + name),
              name)) {
        Files.copy(in, migrations.resolve(name));
      }
    }
    database = StormDatabase.open(directory.resolve("t.db"));
    try (var v11 =
        new URLClassLoader(
            new URL[] {directory.resolve("v11").toUri().toURL()},
            ClassLoader.getPlatformClassLoader())) {
      database.migrate("towns", v11);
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

  /** A lock as stored before V15, which has no friend sharing column. */
  private void storeBeforeFriends(UUID id, UUID owner, int x, String extra) throws Exception {
    sql(
        "INSERT INTO towns_lock (id, owner_id, shared_with_town) VALUES ('%s', '%s', 0)"
            .formatted(id, owner));
    sql(
        "INSERT INTO towns_lock_block (world, x, y, z, lock_id) VALUES ('world', %d, 64, 0, '%s')"
            .formatted(x, id));
    if (!extra.isEmpty()) {
      sql(extra);
    }
  }

  @Test
  void membershipPinsLegacyTownAudienceWithoutChangingOwnerOrGrants() throws Exception {
    var id = UUID.randomUUID();
    var town = UUID.randomUUID();
    sql("INSERT INTO towns_town (id,name,created_at) VALUES ('%s','Pines',0)".formatted(town));
    sql(
        "INSERT INTO towns_member (player_id,town_id,role) VALUES ('%s','%s','OWNER')"
            .formatted(OWNER, town));
    storeBeforeFriends(id, OWNER, 4, "");
    sql(
        "INSERT INTO towns_lock_trust (lock_id,player_id,grant_level) VALUES ('%s','%s','MANAGE')"
            .formatted(id, NOMAD));
    database.migrate("towns", LockShareMigrationTest.class.getClassLoader());
    var lock = await(locks.loadAll()).getFirst();
    assertThat(lock.owner()).isEqualTo(OWNER);
    assertThat(lock.sharedWith(town)).isTrue();
    assertThat(lock.trusted()).containsEntry(NOMAD, LockGrant.MANAGE);
    sql("UPDATE towns_town SET name='Birches' WHERE id='%s'".formatted(town));
    assertThat(await(locks.loadAll())).containsExactly(lock);
    sql("DELETE FROM towns_town WHERE id='%s'".formatted(town));
    assertThat(await(locks.loadAll())).containsExactly(lock);
  }

  @Test
  void ordinaryLocksAreSharedOnceAndRestoredLocksKeepTheirRecord() throws Exception {
    var privateId = UUID.randomUUID();
    var sharedId = UUID.randomUUID();
    var restoredId = UUID.randomUUID();
    storeBeforeFriends(privateId, OWNER, 0, "");
    sql("UPDATE towns_lock SET lock_type = 'DONATION' WHERE id = '%s'".formatted(privateId));
    sql(
        "INSERT INTO towns_lock_trust (lock_id, player_id, grant_level) VALUES ('%s', '%s', 'USE')"
            .formatted(privateId, NOMAD));
    storeBeforeFriends(sharedId, MEMBER, 1, "");
    sql("UPDATE towns_lock SET shared_with_town = 1 WHERE id = '%s'".formatted(sharedId));
    storeBeforeFriends(restoredId, OWNER, 2, "");
    sql(
        "INSERT INTO towns_lock_restoration (lock_id, request_id, holding_id) VALUES ('%s', '%s', 'parcel:old')"
            .formatted(restoredId, UUID.randomUUID()));
    sql(
        "INSERT INTO towns_lock_historical_owner (lock_id, player_id, player_name) VALUES ('%s', '%s', 'Owner'), ('%s', '%s', 'Member')"
            .formatted(restoredId, OWNER, restoredId, MEMBER));

    database.migrate("towns", LockShareMigrationTest.class.getClassLoader());

    var stored =
        await(locks.loadAll()).stream()
            .collect(Collectors.toUnmodifiableMap(Lock::id, lock -> lock));
    var privateLock = Objects.requireNonNull(stored.get(privateId));
    assertThat(privateLock.options().sharedWithTown()).isTrue();
    assertThat(privateLock.options().type()).isEqualTo(LockType.DONATION);
    assertThat(privateLock.trusted()).isEqualTo(Map.of(NOMAD, LockGrant.USE));
    assertThat(Objects.requireNonNull(stored.get(sharedId)).options().sharedWithTown()).isTrue();
    var restored = Objects.requireNonNull(stored.get(restoredId));
    assertThat(restored.options().sharedWithTown()).isFalse();
    assertThat(restored.restoration().imported()).isTrue();

    var keptPrivate =
        privateLock.withOptions(privateLock.options().withShared(false).withFriends(false));
    await(locks.save(keptPrivate));
    database.migrate("towns", LockShareMigrationTest.class.getClassLoader());
    assertThat(await(locks.loadAll())).contains(keptPrivate);
  }
}
