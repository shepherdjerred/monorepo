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
import java.time.InstantSource;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

final class ReplacedWorldGatesTest {
  /** Stands for any other world. Nothing here says whether it is loaded, and nothing asks. */
  private static final UUID OTHER = new UUID(1, 1);

  private static final UUID OLD_SKYLANDS = new UUID(1, 2);
  private static final UUID NEW_SKYLANDS = new UUID(1, 3);
  private static final StargateNetwork NETWORK =
      new StargateNetwork(new UUID(2, 1), "Road", new NetworkAccess.Public());

  @TempDir private Path directory;

  private StormDatabase database;
  private JooqStargateStore store;

  @BeforeEach
  void open() {
    database = StormDatabase.open(directory.resolve("t.db"));
    database.migrate("core", StormDatabase.class.getClassLoader());
    database.migrate("mechanics", getClass().getClassLoader());
    store = new JooqStargateStore(database, InstantSource.system());
    store.createNetwork(NETWORK).join();
    store.createGate(gate(1, OTHER)).join();
  }

  @AfterEach
  void close() {
    database.close();
  }

  @Test
  void theFirstSwapKnowsNoOldIdAndDeletesNothing() {
    store.createGate(gate(2, OLD_SKYLANDS)).join();

    assertThat(start(1, NEW_SKYLANDS)).isZero();
    assertThat(worlds()).containsExactlyInAnyOrder(OTHER, OLD_SKYLANDS);
  }

  @Test
  void aSecondResetClearsOnlyTheRecordedWorld() {
    start(1, OLD_SKYLANDS);
    store.createGate(gate(2, OLD_SKYLANDS)).join();
    store.createGate(gate(3, NEW_SKYLANDS)).join();
    assertThat(start(1, OLD_SKYLANDS)).isZero();

    assertThat(start(2, NEW_SKYLANDS)).isOne();
    assertThat(worlds()).containsExactlyInAnyOrder(OTHER, NEW_SKYLANDS);
    assertThat(store.load().join().networks()).containsExactly(NETWORK);
    assertThat(start(2, NEW_SKYLANDS)).isZero();
  }

  private List<UUID> worlds() {
    return store.load().join().gates().stream().map(Stargate::worldId).toList();
  }

  /** One server start with only Skylands loaded, so that every other world is missing. */
  private int start(int reset, UUID world) {
    var generated = new GeneratedWorlds();
    generated.loaded("skylands", new GeneratedWorlds.Generation("isles-v1-" + reset, false, world));
    return new ReplacedWorldData(database, generated)
        .clear("stargates", ReplacedWorldGates::clear)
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
