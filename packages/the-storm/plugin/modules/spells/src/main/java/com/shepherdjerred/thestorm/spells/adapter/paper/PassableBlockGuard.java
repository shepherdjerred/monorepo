package com.shepherdjerred.thestorm.spells.adapter.paper;

import com.destroystokyo.paper.event.block.BlockDestroyEvent;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.BlockFormEvent;
import org.bukkit.event.block.BlockFromToEvent;
import org.bukkit.event.block.BlockPlaceEvent;
import org.bukkit.event.player.PlayerBucketEmptyEvent;
import org.bukkit.event.player.PlayerBucketFillEvent;

/**
 * {@link TemporaryBlockGuard}'s companion for the ways a non-solid temporary block (light, cobweb,
 * powder snow) could be replaced rather than broken: a block placed into it, a bucket emptied into
 * or filled from it, liquid flowing into it, snow or ice forming in it, fire spreading into it, or
 * physics destroying it. Each would leave a block the revert does not recognise, so the original
 * would never come back. Solid temporary blocks get the same protection.
 */
final class PassableBlockGuard implements Listener {

  private final TemporaryBlocks blocks;

  PassableBlockGuard(TemporaryBlocks blocks) {
    this.blocks = blocks;
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void onPlace(BlockPlaceEvent event) {
    if (blocks.holds(event.getBlockPlaced())) {
      event.setCancelled(true);
    }
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void onBucketEmpty(PlayerBucketEmptyEvent event) {
    if (blocks.holds(event.getBlock()) || blocks.holds(event.getBlockClicked())) {
      event.setCancelled(true);
    }
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void onBucketFill(PlayerBucketFillEvent event) {
    if (blocks.holds(event.getBlock()) || blocks.holds(event.getBlockClicked())) {
      event.setCancelled(true);
    }
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void onFlow(BlockFromToEvent event) {
    if (blocks.holds(event.getToBlock())) {
      event.setCancelled(true);
    }
  }

  /** Snow and ice forming, and (as {@code BlockSpreadEvent}) fire, grass and vines spreading. */
  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void onForm(BlockFormEvent event) {
    if (blocks.holds(event.getBlock())) {
      event.setCancelled(true);
    }
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void onDestroy(BlockDestroyEvent event) {
    if (blocks.holds(event.getBlock())) {
      event.setCancelled(true);
    }
  }
}
