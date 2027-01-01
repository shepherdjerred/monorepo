package com.shepherdjerred.thestorm.quests.adapter.paper;

import com.destroystokyo.paper.event.block.BlockDestroyEvent;
import com.shepherdjerred.thestorm.quests.app.PlacedBlockStore;
import com.shepherdjerred.thestorm.quests.domain.engine.PlacedBlocks;
import io.papermc.paper.event.block.BlockBreakBlockEvent;
import java.time.Duration;
import java.time.InstantSource;
import java.util.List;
import java.util.concurrent.Executor;
import java.util.concurrent.Future;
import java.util.function.Consumer;
import org.bukkit.Material;
import org.bukkit.block.Block;
import org.bukkit.block.BlockFace;
import org.bukkit.block.BlockState;
import org.bukkit.block.PistonMoveReaction;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.BlockBurnEvent;
import org.bukkit.event.block.BlockExplodeEvent;
import org.bukkit.event.block.BlockFadeEvent;
import org.bukkit.event.block.BlockFormEvent;
import org.bukkit.event.block.BlockMultiPlaceEvent;
import org.bukkit.event.block.BlockPistonExtendEvent;
import org.bukkit.event.block.BlockPistonRetractEvent;
import org.bukkit.event.block.BlockPlaceEvent;
import org.bukkit.event.block.BlockSpreadEvent;
import org.bukkit.event.block.LeavesDecayEvent;
import org.bukkit.event.entity.EntityChangeBlockEvent;
import org.bukkit.event.entity.EntityExplodeEvent;

/** Collects value snapshots of successful world changes before submitting them to the writer. */
final class PlacedBlockEvents implements Listener {

  private final PlacedBlockStore store;
  private final InstantSource time;
  private final Duration retention;
  private final Executor mainThread;

  PlacedBlockEvents(
      PlacedBlockStore store, InstantSource time, Duration retention, Executor mainThread) {
    this.store = store;
    this.time = time;
    this.retention = retention;
    this.mainThread = mainThread;
  }

  void placed(BlockPlaceEvent event, boolean eligible) {
    var blocks =
        event instanceof BlockMultiPlaceEvent multi
            ? multi.getReplacedBlockStates().stream().map(BlockState::getBlock).toList()
            : List.of(event.getBlockPlaced());
    if (eligible) {
      store.place(
          blocks.stream().map(PlacedBlockEvents::sample).toList(),
          time.instant().plus(retention).toEpochMilli());
    } else {
      remove(blocks);
    }
  }

  void broken(Block block, boolean eligible, Consumer<Boolean> credit) {
    if (eligible) {
      var decision = store.broken(sample(block), time.millis());
      if (decision.state() == Future.State.SUCCESS) {
        credit.accept(decision.resultNow());
      } else {
        var _ = decision.thenAcceptAsync(credit, mainThread);
      }
    } else {
      remove(List.of(block));
    }
  }

  void expire() {
    store.expire(time.millis());
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void extend(BlockPistonExtendEvent event) {
    move(event.getBlocks(), event.getDirection());
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void retract(BlockPistonRetractEvent event) {
    move(event.getBlocks(), event.getDirection());
  }

  /** Paper supplies the direction of motion and includes destroyed blocks in the piston list. */
  private void move(List<Block> blocks, BlockFace direction) {
    store.move(
        blocks.stream()
            .filter(block -> block.getPistonMoveReaction() != PistonMoveReaction.BREAK)
            .map(block ->
                new PlacedBlocks.Move(sample(block), position(block.getRelative(direction))))
            .toList(),
        blocks.stream()
            .filter(block -> block.getPistonMoveReaction() == PistonMoveReaction.BREAK)
            .map(PlacedBlockEvents::position)
            .toList(),
        time.millis());
  }

  @EventHandler(priority = EventPriority.MONITOR)
  void brokenByBlock(BlockBreakBlockEvent event) {
    // The piston event already cleared its destroyed blocks and may have moved another
    // placed block into one of their positions.
    var source = event.getSource().getType();
    if (source != Material.PISTON
        && source != Material.STICKY_PISTON
        && source != Material.MOVING_PISTON) {
      remove(List.of(event.getBlock()));
    }
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void destroyed(BlockDestroyEvent event) {
    remove(List.of(event.getBlock()));
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void burn(BlockBurnEvent event) {
    remove(List.of(event.getBlock()));
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void decay(LeavesDecayEvent event) {
    remove(List.of(event.getBlock()));
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void fade(BlockFadeEvent event) {
    replaced(event.getBlock(), event.getNewState());
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void form(BlockFormEvent event) {
    replaced(event.getBlock(), event.getNewState());
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void spread(BlockSpreadEvent event) {
    replaced(event.getBlock(), event.getNewState());
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void changeByEntity(EntityChangeBlockEvent event) {
    if (event.getBlock().getType() != event.getTo()) {
      remove(List.of(event.getBlock()));
    }
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void blockExplosion(BlockExplodeEvent event) {
    remove(event.blockList());
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void entityExplosion(EntityExplodeEvent event) {
    remove(event.blockList());
  }

  private void replaced(Block block, BlockState replacement) {
    if (block.getType() != replacement.getType()) {
      remove(List.of(block));
    }
  }

  private void remove(List<Block> blocks) {
    if (!blocks.isEmpty()) {
      store.remove(blocks.stream().map(PlacedBlockEvents::position).toList());
    }
  }

  private static PlacedBlocks.Block sample(Block block) {
    return new PlacedBlocks.Block(position(block), block.getType().name());
  }

  private static PlacedBlocks.Position position(Block block) {
    return new PlacedBlocks.Position(
        block.getWorld().getUID().toString(), block.getX(), block.getY(), block.getZ());
  }
}
