package com.shepherdjerred.thestorm.war.adapter.paper;

import org.bukkit.block.Block;
import org.bukkit.event.Cancellable;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.BlockBreakEvent;
import org.bukkit.event.block.BlockBurnEvent;
import org.bukkit.event.block.BlockDispenseEvent;
import org.bukkit.event.block.BlockExplodeEvent;
import org.bukkit.event.block.BlockFadeEvent;
import org.bukkit.event.block.BlockFormEvent;
import org.bukkit.event.block.BlockFromToEvent;
import org.bukkit.event.block.BlockGrowEvent;
import org.bukkit.event.block.BlockIgniteEvent;
import org.bukkit.event.block.BlockPhysicsEvent;
import org.bukkit.event.block.BlockPistonExtendEvent;
import org.bukkit.event.block.BlockPistonRetractEvent;
import org.bukkit.event.block.BlockPlaceEvent;
import org.bukkit.event.block.BlockSpreadEvent;
import org.bukkit.event.block.FluidLevelChangeEvent;
import org.bukkit.event.block.LeavesDecayEvent;
import org.bukkit.event.block.SpongeAbsorbEvent;
import org.bukkit.event.entity.EntityChangeBlockEvent;
import org.bukkit.event.entity.EntityExplodeEvent;
import org.bukkit.event.entity.ItemSpawnEvent;
import org.bukkit.event.inventory.InventoryMoveItemEvent;
import org.bukkit.event.player.PlayerBucketEmptyEvent;
import org.bukkit.event.player.PlayerBucketFillEvent;
import org.bukkit.inventory.Inventory;

/**
 * Keeps a battlefield still while it is put back. Registered only for that long, because the server
 * does extra work for every block update while anybody listens for them.
 */
final class Stillness implements Listener {

  private final Restore.Plot plot;

  Stillness(Restore.Plot plot) {
    this.plot = plot;
  }

  private void keep(Block block, Cancellable event) {
    if (plot.keeps(block)) event.setCancelled(true);
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void update(BlockPhysicsEvent event) {
    keep(event.getBlock(), event);
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void flow(BlockFromToEvent event) {
    keep(event.getToBlock(), event);
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void dry(FluidLevelChangeEvent event) {
    keep(event.getBlock(), event);
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void fall(EntityChangeBlockEvent event) {
    keep(event.getBlock(), event);
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void form(BlockFormEvent event) {
    keep(event.getBlock(), event);
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void fade(BlockFadeEvent event) {
    keep(event.getBlock(), event);
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void grow(BlockGrowEvent event) {
    keep(event.getBlock(), event);
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void spread(BlockSpreadEvent event) {
    keep(event.getBlock(), event);
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void ignite(BlockIgniteEvent event) {
    keep(event.getBlock(), event);
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void burn(BlockBurnEvent event) {
    keep(event.getBlock(), event);
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void decay(LeavesDecayEvent event) {
    keep(event.getBlock(), event);
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void dig(BlockBreakEvent event) {
    keep(event.getBlock(), event);
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void build(BlockPlaceEvent event) {
    keep(event.getBlock(), event);
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void pour(PlayerBucketEmptyEvent event) {
    keep(event.getBlock(), event);
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void scoop(PlayerBucketFillEvent event) {
    keep(event.getBlock(), event);
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void soak(SpongeAbsorbEvent event) {
    keep(event.getBlock(), event);
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void push(BlockPistonExtendEvent event) {
    keep(event.getBlock(), event);
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void pull(BlockPistonRetractEvent event) {
    keep(event.getBlock(), event);
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void blast(EntityExplodeEvent event) {
    event.blockList().removeIf(plot::keeps);
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void blast(BlockExplodeEvent event) {
    event.blockList().removeIf(plot::keeps);
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void dispense(BlockDispenseEvent event) {
    keep(event.getBlock(), event);
  }

  /** Hoppers would empty chests that are full again. */
  @EventHandler(priority = EventPriority.LOWEST)
  void carry(InventoryMoveItemEvent event) {
    if (keeps(event.getSource()) || keeps(event.getDestination())) event.setCancelled(true);
  }

  private boolean keeps(Inventory inventory) {
    var at = inventory.getLocation();
    return at != null && plot.keeps(at);
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void litter(ItemSpawnEvent event) {
    if (plot.keeps(event.getLocation())) event.setCancelled(true);
  }
}
