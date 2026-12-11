package com.shepherdjerred.thestorm.towns.adapter.db;

import static com.shepherdjerred.thestorm.towns.domain.Fixtures.NOMAD;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.OWNER;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.towns.domain.land.BlockPos;
import com.shepherdjerred.thestorm.towns.domain.lock.Lock;
import com.shepherdjerred.thestorm.towns.domain.lock.LockModes;
import java.nio.file.Path;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** Lock preferences and friend sharing survive a save and a reload, and a reset clears them. */
final class JooqLockPreferencesStoreTest {

  @TempDir Path directory;

  private StormDatabase database;
  private JooqLocksStore store;

  @BeforeEach
  void open() {
    database = StormDatabase.open(directory.resolve("t.db"));
    database.migrate("towns", JooqLockPreferencesStoreTest.class.getClassLoader());
    store = new JooqLocksStore(database);
  }

  @AfterEach
  void close() {
    database.close();
  }

  private static <T> T await(CompletableFuture<T> future) throws Exception {
    return future.get(10, TimeUnit.SECONDS);
  }

  @Test
  void everyPreferenceRoundTrips() throws Exception {
    var template = UUID.randomUUID();
    var changed =
        new LockModes(
            true, false, false, true, false, false, true, true, true, true, Optional.of(template));

    await(store.saveMode(OWNER, changed));
    await(store.saveMode(NOMAD, LockModes.NONE));
    await(
        store.saveMode(OWNER, changed.tipShown().toggled(LockModes.Mode.QUIET, Optional.empty())));

    var loaded = await(store.loadModes());
    var owner = Objects.requireNonNull(loaded.get(OWNER));
    assertThat(owner.quiet()).isFalse();
    assertThat(owner.placementTipShown()).isTrue();
    assertThat(owner.template()).contains(template);
    assertThat(loaded.get(NOMAD)).isEqualTo(LockModes.NONE);
  }

  @Test
  void aLocksFriendSharingRoundTripsAndResetClearsThePlayersPreferences() throws Exception {
    var lock =
        Lock.of(
            UUID.randomUUID(),
            OWNER,
            Set.of(new BlockPos("world", 1, 64, 1)),
            Lock.Options.TOWN_AND_FRIENDS);
    await(store.save(lock));
    await(store.save(lock.withOptions(lock.options().withFriends(false))));
    await(store.saveMode(OWNER, LockModes.NONE.tipShown()));
    await(store.saveMode(NOMAD, LockModes.NONE.tipShown()));

    assertThat(await(store.loadAll()))
        .singleElement()
        .satisfies(found -> assertThat(found.options().sharedWithFriends()).isFalse());

    await(new JooqPlayerReset(database).reset(OWNER));

    assertThat(await(store.loadModes())).containsOnlyKeys(NOMAD);
    assertThat(await(store.loadAll())).isEmpty();
  }
}
