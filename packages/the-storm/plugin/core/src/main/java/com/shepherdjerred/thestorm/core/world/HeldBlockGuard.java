package com.shepherdjerred.thestorm.core.world;

import java.util.List;
import java.util.function.Predicate;
import org.bukkit.block.Block;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.BlockBreakEvent;
import org.bukkit.event.block.BlockBurnEvent;
import org.bukkit.event.block.BlockExplodeEvent;
import org.bukkit.event.block.BlockFadeEvent;
import org.bukkit.event.block.BlockPistonExtendEvent;
import org.bukkit.event.block.BlockPistonRetractEvent;
import org.bukkit.event.entity.EntityChangeBlockEvent;
import org.bukkit.event.entity.EntityExplodeEvent;

/**
 * Keeps blocks a module put up for a while exactly as placed: nothing breaks, burns, melts, moves
 * or blows them up, so they never drop an item and taking them down always finds them. {@link
 * HeldBlockReplaceGuard} stops the ways they could be replaced instead.
 */
public final class HeldBlockGuard implements Listener {

  private final Predicate<Block> held;

  /**
   * @param held whether a block is one of the guarded ones
   */
  public HeldBlockGuard(Predicate<Block> held) {
    this.held = held;
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  public void onBreak(BlockBreakEvent event) {
    if (held.test(event.getBlock())) {
      event.setCancelled(true);
    }
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  public void onBurn(BlockBurnEvent event) {
    if (held.test(event.getBlock())) {
      event.setCancelled(true);
    }
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  public void onFade(BlockFadeEvent event) {
    if (held.test(event.getBlock())) {
      event.setCancelled(true);
    }
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  public void onEntityChange(EntityChangeBlockEvent event) {
    if (held.test(event.getBlock())) {
      event.setCancelled(true);
    }
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  public void onPistonPush(BlockPistonExtendEvent event) {
    if (anyHeld(event.getBlocks())) {
      event.setCancelled(true);
    }
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  public void onPistonPull(BlockPistonRetractEvent event) {
    if (anyHeld(event.getBlocks())) {
      event.setCancelled(true);
    }
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  public void onBlockExplode(BlockExplodeEvent event) {
    event.blockList().removeIf(held);
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  public void onEntityExplode(EntityExplodeEvent event) {
    event.blockList().removeIf(held);
  }

  private boolean anyHeld(List<Block> moved) {
    return moved.stream().anyMatch(held);
  }
}
