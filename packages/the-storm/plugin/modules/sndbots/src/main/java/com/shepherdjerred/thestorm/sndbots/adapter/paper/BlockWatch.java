package com.shepherdjerred.thestorm.sndbots.adapter.paper;

import com.destroystokyo.paper.event.block.BlockDestroyEvent;
import java.util.function.Consumer;
import org.bukkit.block.Block;
import org.bukkit.block.BlockState;
import org.bukkit.block.data.Openable;
import org.bukkit.event.Event;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.Action;
import org.bukkit.event.block.BlockBreakEvent;
import org.bukkit.event.block.BlockBurnEvent;
import org.bukkit.event.block.BlockExplodeEvent;
import org.bukkit.event.block.BlockFadeEvent;
import org.bukkit.event.block.BlockFormEvent;
import org.bukkit.event.block.BlockFromToEvent;
import org.bukkit.event.block.BlockMultiPlaceEvent;
import org.bukkit.event.block.BlockPistonExtendEvent;
import org.bukkit.event.block.BlockPistonRetractEvent;
import org.bukkit.event.block.BlockPlaceEvent;
import org.bukkit.event.block.BlockRedstoneEvent;
import org.bukkit.event.block.FluidLevelChangeEvent;
import org.bukkit.event.entity.EntityChangeBlockEvent;
import org.bukkit.event.entity.EntityExplodeEvent;
import org.bukkit.event.player.PlayerBucketEmptyEvent;
import org.bukkit.event.player.PlayerBucketFillEvent;
import org.bukkit.event.player.PlayerInteractEvent;

/**
 * Says which blocks are about to change. Most of these events come before the change itself, so
 * whoever listens has to look at the blocks later.
 */
final class BlockWatch implements Listener {

  private final Consumer<Block> changing;

  BlockWatch(Consumer<Block> changing) {
    this.changing = changing;
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void explode(EntityExplodeEvent event) {
    event.blockList().forEach(changing);
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void explode(BlockExplodeEvent event) {
    event.blockList().forEach(changing);
    changing.accept(event.getBlock());
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void dig(BlockBreakEvent event) {
    changing.accept(event.getBlock());
  }

  /** A block that lost what held it up. */
  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void crumble(BlockDestroyEvent event) {
    changing.accept(event.getBlock());
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void build(BlockPlaceEvent event) {
    changing.accept(event.getBlock());
    if (event instanceof BlockMultiPlaceEvent several) {
      several.getReplacedBlockStates().stream().map(BlockState::getBlock).forEach(changing);
    }
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void flow(BlockFromToEvent event) {
    changing.accept(event.getToBlock());
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void dry(FluidLevelChangeEvent event) {
    changing.accept(event.getBlock());
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void pour(PlayerBucketEmptyEvent event) {
    changing.accept(event.getBlock());
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void scoop(PlayerBucketFillEvent event) {
    changing.accept(event.getBlock());
  }

  /** Sand that starts to fall or lands, among others. */
  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void fall(EntityChangeBlockEvent event) {
    changing.accept(event.getBlock());
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void fade(BlockFadeEvent event) {
    changing.accept(event.getBlock());
  }

  /** Ice, snow, stone from lava, and whatever spreads. */
  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void form(BlockFormEvent event) {
    changing.accept(event.getBlock());
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void burn(BlockBurnEvent event) {
    changing.accept(event.getBlock());
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void push(BlockPistonExtendEvent event) {
    changing.accept(event.getBlock());
    changing.accept(event.getBlock().getRelative(event.getDirection()));
    for (var block : event.getBlocks()) {
      changing.accept(block);
      changing.accept(block.getRelative(event.getDirection()));
    }
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void pull(BlockPistonRetractEvent event) {
    var piston = event.getBlock();
    changing.accept(piston);
    for (var face : org.bukkit.block.BlockFace.values()) {
      if (face.isCartesian()) changing.accept(piston.getRelative(face));
    }
    // What is pulled moves one block, whichever way the event means by its direction.
    for (var block : event.getBlocks()) {
      changing.accept(block);
      changing.accept(block.getRelative(event.getDirection()));
      changing.accept(block.getRelative(event.getDirection().getOppositeFace()));
    }
  }

  /** A door, trapdoor or gate somebody opens or shuts. */
  @EventHandler(priority = EventPriority.MONITOR)
  void use(PlayerInteractEvent event) {
    var block = event.getClickedBlock();
    if (block == null || event.getAction() != Action.RIGHT_CLICK_BLOCK) return;
    if (event.useInteractedBlock() == Event.Result.DENY) return;
    if (block.getBlockData() instanceof Openable) changing.accept(block);
  }

  /** A door, trapdoor or gate that a button, lever or plate opens or shuts. */
  @EventHandler(priority = EventPriority.MONITOR)
  void power(BlockRedstoneEvent event) {
    if (event.getBlock().getBlockData() instanceof Openable) changing.accept(event.getBlock());
  }
}
