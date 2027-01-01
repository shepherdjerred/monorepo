package com.shepherdjerred.thestorm.mechanics.adapter.db;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.mechanics.app.StargateStatsRead.GateOwner;
import com.shepherdjerred.thestorm.mechanics.app.StargateStatsRead.NetworkSummary;
import com.shepherdjerred.thestorm.mechanics.domain.grid.Direction;
import com.shepherdjerred.thestorm.mechanics.domain.grid.Pos;
import com.shepherdjerred.thestorm.mechanics.domain.stargate.NetworkAccess;
import com.shepherdjerred.thestorm.mechanics.domain.stargate.Stargate;
import com.shepherdjerred.thestorm.mechanics.domain.stargate.StargateFrame;
import com.shepherdjerred.thestorm.mechanics.domain.stargate.StargateNetwork;
import java.nio.file.Path;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

final class JooqStargateStatsReadTest {

  private static final UUID ALICE = new UUID(0, 1);
  private static final UUID BOB = new UUID(0, 2);
  private static final UUID TOWN_A = new UUID(1, 1);
  private static final UUID TOWN_B = new UUID(1, 2);
  private static final UUID WORLD = new UUID(9, 9);

  private Instant now = Instant.parse("2026-12-20T12:00:00Z");

  @TempDir Path directory;

  private StormDatabase database;
  private JooqStargateStore store;
  private JooqStargateStatsRead stats;

  @BeforeEach
  void open() {
    database = StormDatabase.open(directory.resolve("stargate-stats.db"));
    database.migrate("mechanics", JooqStargateStatsReadTest.class.getClassLoader());
    store = new JooqStargateStore(database, () -> now);
    stats = new JooqStargateStatsRead(database);
  }

  @AfterEach
  void close() {
    database.close();
  }

  private static <T> T await(CompletableFuture<T> future) throws Exception {
    return future.get(30, TimeUnit.SECONDS);
  }

  private static Stargate gate(UUID networkId, String name, UUID owner, int index) {
    var frame =
        new StargateFrame(new Pos(index * 10, 63, 0), Direction.EAST, StargateFrame.Shape.PLAYER);
    var facing = frame.across().clockwise().clockwise().clockwise();
    var sign = frame.controls().iterator().next().offset(facing);
    return new Stargate(
        new UUID(3, index), networkId, name, owner, WORLD, sign, frame, null, false);
  }

  private GateOwner built(UUID owner, int gates) {
    return new GateOwner(owner, gates, now);
  }

  @Test
  void onlyABuiltGateHasABuildTimeAndItsNewestIsKept() throws Exception {
    var network = new StargateNetwork(new UUID(2, 1), "Central", new NetworkAccess.Public());
    var old = gate(network.id(), "Old", ALICE, 1);
    var first = gate(network.id(), "First", BOB, 2);
    // A gate found from its sign was built at an unknown time.
    await(store.indexGate(network, old));
    await(store.buildGate(network, first));
    var firstBuilt = now;
    now = now.plusSeconds(60);
    await(store.indexGate(network, first));
    await(store.indexGate(network, old));

    assertThat(await(stats.networks()).getFirst().gates())
        .containsExactly(new GateOwner(ALICE, 1, null), new GateOwner(BOB, 1, firstBuilt));

    await(store.buildGate(network, gate(network.id(), "Second", BOB, 3)));
    await(store.buildGate(network, gate(network.id(), "New", ALICE, 4)));
    assertThat(await(stats.networks()).getFirst().gates())
        .containsExactly(built(ALICE, 2), built(BOB, 2));

    await(store.resetPlayer(ALICE));
    assertThat(await(stats.networks()).getFirst().gates()).containsExactly(built(BOB, 2));
  }

  @Test
  void emptyDatabaseReturnsEmptyStats() throws Exception {
    assertThat(await(stats.networks())).isEmpty();
    assertThat(await(stats.playerGateCount(ALICE))).isZero();
    assertThat(await(stats.townGateCounts())).isEmpty();
  }

  @Test
  void networksPlayerGateCountAndTownGateCountsAggregateAllNetworkKinds() throws Exception {
    var centralId = new UUID(2, 1);
    var friendsId = new UUID(2, 2);
    var riverdaleId = new UUID(2, 3);
    var emptyTownId = new UUID(2, 4);

    await(
        store.createNetwork(new StargateNetwork(centralId, "Central", new NetworkAccess.Public())));
    await(
        store.createNetwork(
            new StargateNetwork(friendsId, "Friends", new NetworkAccess.Private(ALICE, Set.of()))));
    await(
        store.createNetwork(
            new StargateNetwork(riverdaleId, "Riverdale", new NetworkAccess.Town(TOWN_A))));
    await(
        store.createNetwork(
            new StargateNetwork(emptyTownId, "QuietTown", new NetworkAccess.Town(TOWN_B))));

    await(store.createGate(gate(centralId, "Spawn", ALICE, 1)));
    await(store.createGate(gate(centralId, "North", BOB, 2)));
    await(store.createGate(gate(centralId, "South", ALICE, 3)));
    await(store.createGate(gate(riverdaleId, "Plaza", ALICE, 4)));
    await(store.createGate(gate(riverdaleId, "Harbor", BOB, 5)));
    await(store.createGate(gate(friendsId, "Base", ALICE, 6)));

    assertThat(await(stats.networks()))
        .containsExactly(
            new NetworkSummary(
                "Central", "public", null, null, List.of(built(ALICE, 2), built(BOB, 1))),
            new NetworkSummary(
                "Riverdale", "town", null, TOWN_A, List.of(built(ALICE, 1), built(BOB, 1))),
            new NetworkSummary("Friends", "private", ALICE, null, List.of(built(ALICE, 1))),
            new NetworkSummary("QuietTown", "town", null, TOWN_B, List.of()));
    assertThat(await(stats.playerGateCount(ALICE))).isEqualTo(4);
    assertThat(await(stats.playerGateCount(BOB))).isEqualTo(2);
    assertThat(await(stats.townGateCounts())).containsOnly(Map.entry(TOWN_A, 2));
  }
}
