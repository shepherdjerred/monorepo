package com.shepherdjerred.thestorm.skills.adapter.paper;

import com.shepherdjerred.thestorm.skills.app.BlockMove;
import com.shepherdjerred.thestorm.skills.app.BlockPosition;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import org.bukkit.NamespacedKey;
import org.bukkit.TreeType;
import org.bukkit.block.Block;
import org.bukkit.block.BlockFace;
import org.bukkit.block.BlockState;
import org.bukkit.entity.Enderman;
import org.bukkit.entity.FallingBlock;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.BlockFertilizeEvent;
import org.bukkit.event.block.BlockMultiPlaceEvent;
import org.bukkit.event.block.BlockPistonExtendEvent;
import org.bukkit.event.block.BlockPistonRetractEvent;
import org.bukkit.event.block.BlockPlaceEvent;
import org.bukkit.event.entity.EntityChangeBlockEvent;
import org.bukkit.event.entity.EntityRemoveEvent;
import org.bukkit.event.world.StructureGrowEvent;
import org.bukkit.persistence.PersistentDataType;
import org.jspecify.annotations.Nullable;

/** Tracks player-placed, fertilized, grown, pushed, falling, and mob-moved block provenance. */
final class BlockProvenanceListener implements Listener {

  private final SkillRuntime runtime;
  private final NamespacedKey fallingOriginKey;

  BlockProvenanceListener(SkillRuntime runtime) {
    this.runtime = runtime;
    this.fallingOriginKey = new NamespacedKey(runtime.context().plugin(), "skills_falling_origin");
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onPlace(BlockPlaceEvent event) {
    var blocks = new ArrayList<Block>();
    blocks.add(event.getBlockPlaced());
    if (event instanceof BlockMultiPlaceEvent multiPlace) {
      multiPlace.getReplacedBlockStates().stream().map(BlockState::getBlock).forEach(blocks::add);
    }
    blocks.stream()
        .distinct()
        .filter(BlockProvenanceListener::shouldTrackPlacement)
        .forEach(this::markPlaced);
  }

  private static boolean shouldTrackPlacement(Block block) {
    // Newly planted crops and saplings are immature now but can later earn XP.
    return SkillActivities.block(block).isPresent()
        || SkillActivities.isCrop(block.getType())
        || SkillActivities.isTreeStarter(block.getType());
  }

  private void markPlaced(Block block) {
    var _ =
        runtime
            .levels()
            .markPlaced(SkillRuntime.position(block))
            .whenComplete((_, failure) -> {
              if (failure != null) {
                runtime.context().logger().error("Could not mark placed skill block", failure);
              }
            });
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onFertilize(BlockFertilizeEvent event) {
    event.getBlocks().stream()
        .filter(state -> SkillActivities.isFertilizedTrackable(state.getType()))
        .map(BlockState::getBlock)
        .distinct()
        .forEach(this::markPlaced);
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onTreeGrow(StructureGrowEvent event) {
    var source = event.getLocation().getBlock();
    if (!SkillActivities.isTreeStarter(source.getType())) {
      return;
    }
    var saplings = treeSaplings(source, event.getSpecies());
    var generated =
        event.getBlocks().stream()
            .filter(state -> SkillActivities.isGeneratedHarvestable(state.getType()))
            .map(BlockState::getBlock)
            .map(SkillRuntime::position)
            .distinct()
            .toList();
    var _ =
        runtime
            .levels()
            .growPlacedTree(saplings, generated)
            .whenComplete((_, failure) -> {
              if (failure != null) {
                runtime.context().logger().error("Could not track generated tree blocks", failure);
              }
            });
  }

  private static List<BlockPosition> treeSaplings(Block source, TreeType species) {
    // Only these tree variants consume a 2x2 square. Four adjacent oak or birch
    // saplings still grow independently, so their other markers must survive.
    if (species != TreeType.DARK_OAK
        && species != TreeType.JUNGLE
        && species != TreeType.MEGA_REDWOOD
        && species != TreeType.MEGA_PINE
        && species != TreeType.PALE_OAK
        && species != TreeType.PALE_OAK_CREAKING) {
      return List.of(SkillRuntime.position(source));
    }
    for (int dx = -1; dx <= 0; dx++) {
      for (int dz = -1; dz <= 0; dz++) {
        var square =
            List.of(
                source.getRelative(dx, 0, dz),
                source.getRelative(dx + 1, 0, dz),
                source.getRelative(dx, 0, dz + 1),
                source.getRelative(dx + 1, 0, dz + 1));
        if (square.stream().allMatch(block -> block.getType() == source.getType())) {
          return square.stream().map(SkillRuntime::position).toList();
        }
      }
    }
    return List.of(SkillRuntime.position(source));
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onPistonExtend(BlockPistonExtendEvent event) {
    movePistonBlocks(event.getBlocks(), event.getDirection());
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onPistonRetract(BlockPistonRetractEvent event) {
    movePistonBlocks(event.getBlocks(), event.getDirection().getOppositeFace());
  }

  private void movePistonBlocks(List<Block> blocks, BlockFace direction) {
    var moves = new ArrayList<BlockMove>();
    for (var block : blocks) {
      moves.add(
          new BlockMove(
              SkillRuntime.position(block), SkillRuntime.position(block.getRelative(direction))));
    }
    if (!moves.isEmpty()) {
      var _ =
          runtime.levels().movePlaced(moves).whenComplete((_, failure) -> logMoveFailure(failure));
    }
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onFallingBlockChange(EntityChangeBlockEvent event) {
    if (event.getEntity() instanceof Enderman enderman) {
      moveEndermanBlock(event, enderman);
      return;
    }
    if (!(event.getEntity() instanceof FallingBlock falling)) {
      return;
    }
    var data = falling.getPersistentDataContainer();
    if (event.getTo().isAir()) {
      var from = SkillRuntime.position(event.getBlock());
      data.set(
          fallingOriginKey,
          PersistentDataType.STRING,
          from.world() + "," + from.x() + "," + from.y() + "," + from.z());
      var _ =
          runtime
              .levels()
              .launchFalling(from, falling.getUniqueId())
              .whenComplete((_, failure) -> logMoveFailure(failure));
      return;
    }
    var encoded = data.get(fallingOriginKey, PersistentDataType.STRING);
    var destination = SkillRuntime.position(event.getBlock());
    if (encoded == null) {
      // An entity created outside this listener has no trustworthy source position.
      var _ =
          runtime
              .levels()
              .markPlaced(destination)
              .whenComplete((_, failure) -> logMoveFailure(failure));
      return;
    }
    data.remove(fallingOriginKey);
    var _ =
        runtime
            .levels()
            .landFalling(falling.getUniqueId(), destination)
            .whenComplete((_, failure) -> logMoveFailure(failure));
  }

  private void moveEndermanBlock(EntityChangeBlockEvent event, Enderman enderman) {
    var id = enderman.getUniqueId();
    var destination = SkillRuntime.position(event.getBlock());
    if (event.getTo().isAir()) {
      var _ =
          runtime
              .levels()
              .launchFalling(destination, id)
              .whenComplete((_, failure) -> logMoveFailure(failure));
      return;
    }
    // Even an untracked natural source was moved by a mob, not generated in place.
    var _ =
        runtime
            .levels()
            .landFalling(id, destination)
            .thenCompose(marked ->
                marked
                    ? CompletableFuture.completedFuture(true)
                    : runtime.levels().markPlaced(destination))
            .whenComplete((_, failure) -> logMoveFailure(failure));
  }

  @EventHandler(priority = EventPriority.MONITOR)
  void onEntityRemove(EntityRemoveEvent event) {
    if (event.getCause() == EntityRemoveEvent.Cause.UNLOAD
        || !(event.getEntity() instanceof FallingBlock || event.getEntity() instanceof Enderman)) {
      return;
    }
    var _ =
        runtime
            .levels()
            .forgetFalling(event.getEntity().getUniqueId())
            .whenComplete((_, failure) -> logMoveFailure(failure));
  }

  private void logMoveFailure(@Nullable Throwable failure) {
    if (failure != null) {
      runtime.context().logger().error("Could not move placed skill block marker", failure);
    }
  }
}
