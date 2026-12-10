package com.shepherdjerred.thestorm.towns.adapter.db;

import static com.shepherdjerred.thestorm.towns.domain.Fixtures.MEMBER;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.NOMAD;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.OWNER;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.towns.domain.land.BlockPos;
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
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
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

  private static BlockPos at(int x) {
    return new BlockPos("world", x, 64, 0);
  }

  @Test
  void ordinaryLocksAreSharedOnceAndRestoredLocksKeepTheirRecord() throws Exception {
    var privateLock =
        Lock.of(UUID.randomUUID(), OWNER, Set.of(at(0)), Lock.Options.NONE)
            .withTrust(NOMAD, LockGrant.USE)
            .withType(LockType.DONATION, "");
    var alreadyShared = Lock.of(UUID.randomUUID(), MEMBER, Set.of(at(1)), Lock.Options.TOWN_SHARED);
    var restored =
        new Lock(
            UUID.randomUUID(),
            OWNER,
            Set.of(at(2)),
            Map.of(),
            Lock.Options.NONE,
            new Lock.Restoration(
                UUID.randomUUID(), "parcel:old", Map.of(OWNER, "Owner", MEMBER, "Member")));
    for (var lock : List.of(privateLock, alreadyShared, restored)) {
      await(locks.save(lock));
    }

    database.migrate("towns", LockShareMigrationTest.class.getClassLoader());

    assertThat(await(locks.loadAll()))
        .containsExactlyInAnyOrder(
            privateLock.withOptions(privateLock.options().withShared(true)),
            alreadyShared,
            restored);

    var keptPrivate = privateLock.withOptions(privateLock.options().withShared(false));
    await(locks.save(keptPrivate));
    database.migrate("towns", LockShareMigrationTest.class.getClassLoader());
    assertThat(await(locks.loadAll())).contains(keptPrivate);
  }
}
