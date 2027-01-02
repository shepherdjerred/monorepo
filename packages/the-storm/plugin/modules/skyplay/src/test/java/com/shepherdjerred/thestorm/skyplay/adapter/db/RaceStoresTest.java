package com.shepherdjerred.thestorm.skyplay.adapter.db;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.core.snapshot.EffectRecord;
import com.shepherdjerred.thestorm.core.snapshot.Experience;
import com.shepherdjerred.thestorm.core.snapshot.ItemData;
import com.shepherdjerred.thestorm.core.snapshot.Position;
import com.shepherdjerred.thestorm.core.snapshot.Snapshot;
import com.shepherdjerred.thestorm.core.snapshot.SqlSnapshotStore;
import com.shepherdjerred.thestorm.core.snapshot.Vitals;
import com.shepherdjerred.thestorm.skyplay.domain.race.BestTime;
import java.nio.file.Path;
import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

final class RaceStoresTest {

  private static final UUID ALICE = new UUID(0, 1);
  private static final UUID BOB = new UUID(0, 2);
  private static final Instant NOON = Instant.parse("2027-01-01T12:00:00Z");

  @TempDir Path directory;

  private StormDatabase open() {
    var database = StormDatabase.open(directory.resolve("races.db"));
    database.migrate("skyplay", getClass().getClassLoader());
    return database;
  }

  private static Snapshot snapshot(UUID player) {
    return new Snapshot(
        player,
        "race",
        new Position("skylands", 1.5, 64, -3.25, 90f, -12.5f),
        new Vitals(
            new Vitals.Condition(17.5, 13, 2.5f, 0.75f),
            "SURVIVAL",
            new Vitals.Flight(false, false, 0.1f),
            20),
        new Experience(31, 0.5f, 1_700),
        ItemData.of(new byte[] {1, 2, 3}),
        List.of(
            new EffectRecord("minecraft:speed", 1, 600, false, true, true),
            new EffectRecord("minecraft:luck", 0, 90, true, false, true)),
        NOON);
  }

  private static BestTime time(UUID player, String course, long millis) {
    return new BestTime(player, course, Duration.ofMillis(millis), NOON.plusMillis(millis));
  }

  @Test
  void belongingsSurviveARestartUntilTheyAreGivenBack() {
    try (var database = open()) {
      var store = new SqlSnapshotStore(database, "skyplay");
      store.save(snapshot(ALICE)).join();
      store.save(snapshot(BOB)).join();
      store.deleteRestored(ALICE).join();
      assertThat(store.markRestored(BOB, NOON).join()).isTrue();
      assertThat(store.markRestored(BOB, NOON).join()).isFalse();
    }
    try (var database = open()) {
      var store = new SqlSnapshotStore(database, "skyplay");
      assertThat(store.loadAll().join()).containsExactly(snapshot(ALICE));
      store.deleteRestored(BOB).join();
      store.save(snapshot(BOB)).join();
      assertThat(store.loadAll().join()).containsExactlyInAnyOrder(snapshot(ALICE), snapshot(BOB));
    }
  }

  @Test
  void timesSurviveARestartAndAResetTouchesOnePlayer() {
    try (var database = open()) {
      var store = new JooqBestTimeStore(database);
      store.save(time(ALICE, "dash", 20_123)).join();
      store.save(time(ALICE, "dash", 19_001)).join();
      store.save(time(ALICE, "drop", 40_000)).join();
      store.save(time(BOB, "dash", 21_000)).join();
      new SqlSnapshotStore(database, "skyplay").save(snapshot(ALICE)).join();
    }
    try (var database = open()) {
      var store = new JooqBestTimeStore(database);
      assertThat(store.all().join())
          .containsExactlyInAnyOrder(
              time(ALICE, "dash", 19_001), time(ALICE, "drop", 40_000), time(BOB, "dash", 21_000));
      store.reset(ALICE).join();
      assertThat(store.all().join()).containsExactly(time(BOB, "dash", 21_000));
      assertThat(new SqlSnapshotStore(database, "skyplay").loadAll().join()).isEmpty();
    }
  }
}
