package com.shepherdjerred.thestorm.arena;

import static com.shepherdjerred.thestorm.arena.ArenaHarness.diamonds;
import static com.shepherdjerred.thestorm.arena.ArenaHarness.messages;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.arena.adapter.db.JooqSnapshotStore;
import com.shepherdjerred.thestorm.core.snapshot.Snapshot;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.concurrent.CompletableFuture;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.event.entity.EntityPickupItemEvent;
import org.bukkit.event.player.PlayerDropItemEvent;
import org.bukkit.inventory.ItemStack;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

/** A durable snapshot is required before Arena can take over a player's survival inventory. */
final class ArenaJoinTest {

  @TempDir Path directory;

  @Test
  void aJoiningPlayerKeepsFrozenBelongingsUntilTheSnapshotIsStored() {
    try (var harness = ArenaHarness.start(directory)) {
      var alice = harness.survivalPlayer("Alice");
      var before = alice.getLocation();
      var sessions = harness.services.require(SealedWorlds.class).sessions();
      harness.until(() -> !sessions.frozen(alice.getUniqueId()));
      var releaseWriter = new CompletableFuture<Void>();
      var pausedWrite = harness.database.write(_ -> releaseWriter.join());
      try {
        harness.startJoining(alice);
        harness.server.getScheduler().performOneTick();

        assertThat(sessions.frozen(alice.getUniqueId())).isTrue();
        assertThat(diamonds(alice)).as("belongings still in the survival inventory").isEqualTo(5);
        assertPendingGuards(harness, alice, before);
      } finally {
        releaseWriter.complete(null);
        pausedWrite.join();
      }

      harness.until(() -> harness.inLobby(alice));
      assertThat(new JooqSnapshotStore(harness.database).loadAll().join())
          .extracting(Snapshot::player)
          .containsExactly(alice.getUniqueId());
      assertThat(diamonds(alice)).as("survival inventory is cleared on lobby entry").isZero();

      alice.performCommand("arena leave");
      assertThat(diamonds(alice)).isEqualTo(5);
      assertThat(alice.getLocation()).isEqualTo(before);
    }
  }

  private static void assertPendingGuards(
      ArenaHarness harness, PlayerMock player, Location before) {
    var loose = harness.world.dropItem(before, ItemStack.of(Material.DIAMOND, 5));
    var drop = new PlayerDropItemEvent(player, loose);
    var pickup = new EntityPickupItemEvent(player, loose, 0);
    var events = harness.server.getPluginManager();
    events.callEvent(drop);
    events.callEvent(pickup);
    assertThat(drop.isCancelled()).isTrue();
    assertThat(pickup.isCancelled()).isTrue();
    player.teleport(new Location(harness.world, 900.5, 64, 900.5));
    assertThat(player.getLocation()).isEqualTo(before);
    loose.remove();
  }

  @Test
  void aFailedSnapshotWriteLeavesThePlayerInSurvivalAndUnfreezesThem() {
    try (var harness = ArenaHarness.start(directory)) {
      var alice = harness.survivalPlayer("Alice");
      // The first join waits for startup recovery, and leaving retires its snapshot.
      harness.enterLobby(alice);
      alice.performCommand("arena leave");
      harness.rejoinAfterSave(alice);
      harness.until(() -> new JooqSnapshotStore(harness.database).loadAll().join().isEmpty());
      harness
          .database
          .write(dsl -> {
            dsl.execute("DROP TABLE arena_snapshot_effects");
            return dsl.execute("DROP TABLE arena_snapshots");
          })
          .join();
      messages(alice);

      var before = alice.getLocation();
      harness.startJoining(alice);
      assertThat(diamonds(alice)).as("survival inventory while the write runs").isEqualTo(5);

      var seen = new ArrayList<String>();
      harness.until(() -> {
        seen.addAll(messages(alice));
        return seen.stream().anyMatch(m -> m.contains("could not be saved"));
      });

      assertThat(harness.presence().arenaOf(alice.getUniqueId())).isEmpty();
      assertThat(diamonds(alice)).isEqualTo(5);
      assertThat(alice.getLocation()).isEqualTo(before);
      var sessions = harness.services.require(SealedWorlds.class).sessions();
      assertThat(sessions.frozen(alice.getUniqueId())).isFalse();
    }
  }
}
