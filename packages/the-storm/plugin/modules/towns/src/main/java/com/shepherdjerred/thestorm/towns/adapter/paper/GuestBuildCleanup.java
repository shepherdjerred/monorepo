package com.shepherdjerred.thestorm.towns.adapter.paper;

import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.BlockBurnEvent;
import org.bukkit.event.block.BlockExplodeEvent;
import org.bukkit.event.block.BlockFadeEvent;
import org.bukkit.event.block.BlockFromToEvent;
import org.bukkit.event.block.BlockPistonExtendEvent;
import org.bukkit.event.block.BlockPistonRetractEvent;
import org.bukkit.event.block.LeavesDecayEvent;
import org.bukkit.event.entity.EntityChangeBlockEvent;
import org.bukkit.event.entity.EntityExplodeEvent;

/**
 * Forgets a guest's mark when something other than the guest removes or moves the block, so a mark
 * never outlives the block it was made for. A moved block loses its mark rather than carrying it.
 */
final class GuestBuildCleanup implements Listener {

  private final GuestBuilds builds;

  GuestBuildCleanup(GuestBuilds builds) {
    this.builds = builds;
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onBlockExplode(BlockExplodeEvent event) {
    builds.forgetAll(event.blockList());
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onEntityExplode(EntityExplodeEvent event) {
    builds.forgetAll(event.blockList());
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onBurn(BlockBurnEvent event) {
    builds.forget(event.getBlock());
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onFade(BlockFadeEvent event) {
    builds.forget(event.getBlock());
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onDecay(LeavesDecayEvent event) {
    builds.forget(event.getBlock());
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onFlow(BlockFromToEvent event) {
    builds.forget(event.getToBlock());
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onEntityChange(EntityChangeBlockEvent event) {
    builds.forget(event.getBlock());
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onPistonExtend(BlockPistonExtendEvent event) {
    builds.forgetAll(event.getBlocks());
    event.getBlocks().forEach(block -> builds.forget(block.getRelative(event.getDirection())));
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onPistonRetract(BlockPistonRetractEvent event) {
    builds.forgetAll(event.getBlocks());
    event.getBlocks().forEach(block -> builds.forget(block.getRelative(event.getDirection())));
  }
}
