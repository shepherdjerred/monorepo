package com.shepherdjerred.thestorm.skygear.adapter.db;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.skygear.app.SkygearStore.Traveller;
import java.nio.file.Path;
import java.time.Instant;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

final class JooqSkygearStoreTest {

  private static final UUID ALICE = new UUID(0, 1);
  private static final UUID BOB = new UUID(0, 2);

  @TempDir Path directory;

  @Test
  void everythingSurvivesARestartAndAResetTouchesOnePlayer() {
    var file = directory.resolve("gear.db");
    var ready = Instant.parse("2027-01-01T12:10:00Z");
    try (var database = StormDatabase.open(file)) {
      database.migrate("skygear", getClass().getClassLoader());
      var store = new JooqSkygearStore(database);
      store.save(new Traveller(ALICE, false, ready)).join();
      store.save(new Traveller(ALICE, true, ready)).join();
      store.save(new Traveller(BOB, false, ready)).join();
    }
    try (var database = StormDatabase.open(file)) {
      var store = new JooqSkygearStore(database);
      assertThat(store.travellers().join())
          .containsExactlyInAnyOrder(
              new Traveller(ALICE, true, ready), new Traveller(BOB, false, ready));
      store.reset(ALICE).join();
      assertThat(store.travellers().join()).containsExactly(new Traveller(BOB, false, ready));
    }
  }
}
