package com.shepherdjerred.thestorm.skygear.adapter.db;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.skygear.app.SkygearStore.Kept;
import com.shepherdjerred.thestorm.skygear.app.SkygearStore.Traveller;
import com.shepherdjerred.thestorm.skygear.domain.Cell;
import com.shepherdjerred.thestorm.skygear.domain.Deployment;
import com.shepherdjerred.thestorm.skygear.domain.GearKind;
import com.shepherdjerred.thestorm.skygear.domain.Piece;
import java.nio.file.Path;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

final class JooqSkygearStoreTest {

  private static final UUID ALICE = new UUID(0, 1);
  private static final UUID BOB = new UUID(0, 2);

  @TempDir Path directory;

  private static Deployment bridge(long id, UUID owner) {
    return new Deployment(
        new UUID(9, id),
        GearKind.ROPE_BRIDGE_SHORT,
        owner,
        new Deployment.Site(
            "skylands",
            new UUID(5, 5),
            List.of(new Piece(new Cell(1, 2, 3), "minecraft:spruce_slab[type=top]"))));
  }

  @Test
  void everythingSurvivesARestartAndAResetTouchesOnePlayer() {
    var file = directory.resolve("gear.db");
    var ready = Instant.parse("2027-01-01T12:10:00Z");
    try (var database = StormDatabase.open(file)) {
      database.migrate("skygear", getClass().getClassLoader());
      var store = new JooqSkygearStore(database);
      store.keep(new Kept(bridge(1, ALICE), true)).join();
      store.keep(new Kept(bridge(1, ALICE), false)).join();
      store.keep(new Kept(bridge(2, BOB), true)).join();
      store.keep(new Kept(bridge(3, BOB), true)).join();
      store.forget(new UUID(9, 3)).join();
      store.save(new Traveller(ALICE, false, ready)).join();
      store.save(new Traveller(ALICE, true, ready)).join();
    }
    try (var database = StormDatabase.open(file)) {
      var store = new JooqSkygearStore(database);
      assertThat(store.deployments().join())
          .containsExactlyInAnyOrder(
              new Kept(bridge(1, ALICE), false), new Kept(bridge(2, BOB), true));
      assertThat(store.travellers().join()).containsExactly(new Traveller(ALICE, true, ready));
      store.reset(ALICE).join();
      assertThat(store.deployments().join()).containsExactly(new Kept(bridge(2, BOB), true));
      assertThat(store.travellers().join()).isEmpty();
    }
  }
}
