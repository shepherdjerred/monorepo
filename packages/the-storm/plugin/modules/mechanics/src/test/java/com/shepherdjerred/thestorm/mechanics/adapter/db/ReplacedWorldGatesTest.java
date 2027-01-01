package com.shepherdjerred.thestorm.mechanics.adapter.db;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.core.world.GeneratedWorlds;
import com.shepherdjerred.thestorm.core.world.ReplacedWorldData;
import com.shepherdjerred.thestorm.mechanics.domain.grid.Direction;
import com.shepherdjerred.thestorm.mechanics.domain.grid.Pos;
import com.shepherdjerred.thestorm.mechanics.domain.stargate.NetworkAccess;
import com.shepherdjerred.thestorm.mechanics.domain.stargate.Stargate;
import com.shepherdjerred.thestorm.mechanics.domain.stargate.StargateFrame;
import com.shepherdjerred.thestorm.mechanics.domain.stargate.StargateNetwork;
import java.nio.file.Path;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

final class ReplacedWorldGatesTest {
  private static final UUID MAIN = new UUID(1, 1);
  private static final UUID OLD_SKYLANDS = new UUID(1, 2);
  private static final UUID NEW_SKYLANDS = new UUID(1, 3);
  private static final StargateNetwork NETWORK =
      new StargateNetwork(new UUID(2, 1), "Road", new NetworkAccess.Public());

  @TempDir private Path directory;

  @Test
  void onlyTheGatesOfTheReplacedWorldGoAndOnlyOnce() {
    try (var database = StormDatabase.open(directory.resolve("t.db"))) {
      database.migrate("core", StormDatabase.class.getClassLoader());
      database.migrate("mechanics", getClass().getClassLoader());
      var store = new JooqStargateStore(database);
      store.createNetwork(NETWORK).join();
      var kept = gate(1, MAIN);
      store.createGate(kept).join();
      store.createGate(gate(2, OLD_SKYLANDS)).join();

      assertThat(clear(database, List.of(MAIN, NEW_SKYLANDS))).isOne();
      assertThat(store.load().join().gates()).containsExactly(kept);
      assertThat(store.load().join().networks()).containsExactly(NETWORK);

      // A later start leaves the gates of a world that is only absent for now alone.
      assertThat(clear(database, List.of(NEW_SKYLANDS))).isZero();
      assertThat(store.load().join().gates()).containsExactly(kept);
    }
  }

  private static int clear(StormDatabase database, List<UUID> loaded) {
    var generated = new GeneratedWorlds();
    generated.loaded("skylands", new GeneratedWorlds.Generation("isles-v1-1", false));
    return new ReplacedWorldData(database, generated)
        .clear("stargates", ReplacedWorldGates.outside(loaded))
        .join();
  }

  private static Stargate gate(int id, UUID world) {
    var frame = new StargateFrame(new Pos(0, 65, 0), Direction.EAST);
    return new Stargate(
        new UUID(3, id),
        NETWORK.id(),
        "Gate " + id,
        new UUID(4, 1),
        world,
        frame.controls().getFirst().offset(Direction.NORTH),
        frame,
        null,
        false);
  }
}
