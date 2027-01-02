package com.shepherdjerred.thestorm.core.world;

import com.destroystokyo.paper.event.block.BlockDestroyEvent;
import java.util.function.Predicate;
import org.bukkit.block.Block;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.BlockFormEvent;
import org.bukkit.event.block.BlockFromToEvent;
import org.bukkit.event.block.BlockPlaceEvent;
import org.bukkit.event.player.PlayerBucketEmptyEvent;
import org.bukkit.event.player.PlayerBucketFillEvent;

/**
 * {@link HeldBlockGuard}'s companion for the ways a held block could be replaced rather than
 * broken: a block placed into it, a bucket emptied into or filled from it, liquid flowing into it,
 * snow or ice forming in it, fire spreading into it, or physics destroying it. Each would leave a
 * block its owner does not recognise. Most of them only happen to blocks a creature can walk
 * through.
 */
public final class HeldBlockReplaceGuard implements Listener {

  private final Predicate<Block> held;

  /**
   * @param held whether a block is one of the guarded ones
   */
  public HeldBlockReplaceGuard(Predicate<Block> held) {
    this.held = held;
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  public void onPlace(BlockPlaceEvent event) {
    if (held.test(event.getBlockPlaced())) {
      event.setCancelled(true);
    }
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  public void onBucketEmpty(PlayerBucketEmptyEvent event) {
    if (held.test(event.getBlock()) || held.test(event.getBlockClicked())) {
      event.setCancelled(true);
    }
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  public void onBucketFill(PlayerBucketFillEvent event) {
    if (held.test(event.getBlock()) || held.test(event.getBlockClicked())) {
      event.setCancelled(true);
    }
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  public void onFlow(BlockFromToEvent event) {
    if (held.test(event.getToBlock())) {
      event.setCancelled(true);
    }
  }

  /** Snow and ice forming, and (as {@code BlockSpreadEvent}) fire, grass and vines spreading. */
  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  public void onForm(BlockFormEvent event) {
    if (held.test(event.getBlock())) {
      event.setCancelled(true);
    }
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  public void onDestroy(BlockDestroyEvent event) {
    if (held.test(event.getBlock())) {
      event.setCancelled(true);
    }
  }
}
