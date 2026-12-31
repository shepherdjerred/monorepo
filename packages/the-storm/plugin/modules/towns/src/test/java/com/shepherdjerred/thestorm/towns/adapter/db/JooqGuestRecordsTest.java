package com.shepherdjerred.thestorm.towns.adapter.db;

import static com.shepherdjerred.thestorm.towns.domain.Fixtures.NOMAD;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.OTHER_TOWN_OWNER;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.OWNER;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.TOWN_A;
import static com.shepherdjerred.thestorm.towns.domain.Fixtures.TOWN_B;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.towns.app.TownPayout;
import com.shepherdjerred.thestorm.towns.domain.Fixtures;
import com.shepherdjerred.thestorm.towns.domain.town.GuestPass;
import com.shepherdjerred.thestorm.towns.domain.town.TownAlliance;
import java.nio.file.Path;
import java.time.Instant;
import java.time.InstantSource;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

/** Guest passes and alliances in the real towns database. */
final class JooqGuestRecordsTest {

  private static final Instant EXPIRES = Instant.parse("2026-09-10T00:00:00Z");

  @TempDir Path directory;

  private StormDatabase database;
  private JooqTownsStore store;

  @BeforeEach
  void open() {
    database = StormDatabase.open(directory.resolve("t.db"));
    database.migrate("towns", JooqGuestRecordsTest.class.getClassLoader());
    store = new JooqTownsStore(database, InstantSource.system());
  }

  @AfterEach
  void close() {
    database.close();
  }

  private static <T> T await(CompletableFuture<T> future) throws Exception {
    return future.get(10, TimeUnit.SECONDS);
  }

  @ParameterizedTest
  @ValueSource(booleans = {false, true})
  void recordsLoadBackAndGoWithTheirTownOrCamp(boolean camp) throws Exception {
    await(store.createTown(Fixtures.townA()));
    await(store.createTown(Fixtures.townB()));
    var gone = new GuestPass(TOWN_A, NOMAD, OWNER, EXPIRES);
    var kept = new GuestPass(TOWN_B, NOMAD, OTHER_TOWN_OWNER, EXPIRES);
    var alliance = TownAlliance.between(TOWN_A, TOWN_B, TOWN_B, TownAlliance.Status.ACTIVE);
    await(store.saveGuestPass(gone));
    await(store.saveGuestPass(kept));
    await(store.saveAlliance(alliance));

    var saved = await(store.loadAll());
    assertThat(saved.guestPasses()).containsExactlyInAnyOrder(gone, kept);
    assertThat(saved.alliances()).containsExactly(alliance);

    await(
        camp
            ? store.deleteCamp(TOWN_A, Map.of())
            : store.deleteTown(TownPayout.of(Fixtures.townA())));

    var left = await(store.loadAll());
    assertThat(left.guestPasses()).containsExactly(kept);
    assertThat(left.alliances()).isEmpty();
  }
}
