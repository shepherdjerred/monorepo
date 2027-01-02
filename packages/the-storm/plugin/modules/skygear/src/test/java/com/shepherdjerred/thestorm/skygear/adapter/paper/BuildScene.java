package com.shepherdjerred.thestorm.skygear.adapter.paper;

import com.shepherdjerred.thestorm.core.players.PlayerNames;
import com.shepherdjerred.thestorm.core.protection.SettledLand;
import com.shepherdjerred.thestorm.skygear.adapter.paper.GearItems.Gear;
import com.shepherdjerred.thestorm.skygear.domain.Cell;
import com.shepherdjerred.thestorm.skygear.domain.GearKind;
import com.shepherdjerred.thestorm.skygear.domain.Piece;
import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.stream.Collectors;
import java.util.stream.IntStream;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.block.Block;
import org.bukkit.event.block.BlockBreakEvent;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

/** An owner, a short bridge across two chunks, and a server that can restart. */
final class BuildScene {

  static final String SLAB = "minecraft:spruce_slab[type=top]";

  final Harness harness = new Harness();
  final PlayerMock owner = harness.player("Owner");
  BuildBlocks blocks = new BuildBlocks(harness.runtime, harness.changes);
  Builds builds = new Builds(harness.runtime, harness.items, harness.store, blocks);
  BuildUse use = wire();

  /** A short bridge across the border of two chunks. */
  final List<Piece> pieces =
      IntStream.range(12, 20).mapToObj(x -> new Piece(new Cell(x, 100, 0), SLAB)).toList();

  BuildScene() {
    owner.teleport(new Location(harness.world, 0.5, 120, 40.5));
    harness.world.loadChunk(0, 0);
    harness.world.loadChunk(1, 0);
    harness.world.loadChunk(0, 63);
    builds.load(List.of());
  }

  private BuildUse wire() {
    return new BuildUse(
        harness.runtime,
        builds,
        blocks,
        new BuildUse.Neighbours(
            Optional.of(_ -> List.of(new SettledLand.Chunk(0, 63))), new Names()));
  }

  /** The server stops and starts again with the same world and database. */
  void restart() {
    blocks = new BuildBlocks(harness.runtime, harness.changes);
    builds = new Builds(harness.runtime, harness.items, harness.store, blocks);
    use = wire();
    builds.load(List.copyOf(harness.store.deployments.values()));
  }

  Block at(int x) {
    return harness.world.getBlockAt(x, 100, 0);
  }

  long slabs() {
    return pieces.stream()
        .filter(piece -> at(piece.at().x()).getType() == Material.SPRUCE_SLAB)
        .count();
  }

  int carried() {
    return harness.count(owner.getInventory(), GearKind.ROPE_BRIDGE_SHORT);
  }

  Gear giveBridge() {
    var item = harness.items.create(GearKind.ROPE_BRIDGE_SHORT, 1);
    owner.getInventory().addItem(item);
    return harness.items.read(item).orElseThrow();
  }

  Gear built() {
    var gear = giveBridge();
    builds.build(owner, gear, pieces);
    harness.main.settle();
    return gear;
  }

  BlockBreakEvent breaks(PlayerMock player, Block block) {
    var event = new BlockBreakEvent(block, player);
    use.onBreak(event);
    return event;
  }

  /** Names nobody reads in these tests. */
  private static final class Names implements PlayerNames {
    @Override
    public CompletableFuture<Map<UUID, String>> displayNames(Collection<UUID> players) {
      return accountNames(players);
    }

    @Override
    public CompletableFuture<Map<UUID, String>> accountNames(Collection<UUID> players) {
      return CompletableFuture.completedFuture(
          players.stream().collect(Collectors.toUnmodifiableMap(id -> id, _ -> "Owner")));
    }
  }
}
