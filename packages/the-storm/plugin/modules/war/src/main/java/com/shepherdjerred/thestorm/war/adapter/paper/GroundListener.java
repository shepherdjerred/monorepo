package com.shepherdjerred.thestorm.war.adapter.paper;

import com.destroystokyo.paper.event.block.BlockDestroyEvent;
import io.papermc.paper.event.player.PlayerItemFrameChangeEvent;
import java.util.List;
import java.util.Optional;
import org.bukkit.World;
import org.bukkit.block.Block;
import org.bukkit.entity.Entity;
import org.bukkit.entity.FallingBlock;
import org.bukkit.entity.Player;
import org.bukkit.event.Cancellable;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.block.BlockBreakEvent;
import org.bukkit.event.block.BlockBurnEvent;
import org.bukkit.event.block.BlockFromToEvent;
import org.bukkit.event.block.BlockIgniteEvent;
import org.bukkit.event.block.BlockPlaceEvent;
import org.bukkit.event.block.FluidLevelChangeEvent;
import org.bukkit.event.entity.EntityChangeBlockEvent;
import org.bukkit.event.entity.EntityDamageEvent;
import org.bukkit.event.entity.EntityExplodeEvent;
import org.bukkit.event.hanging.HangingBreakEvent;
import org.bukkit.event.hanging.HangingPlaceEvent;
import org.bukkit.event.player.PlayerArmorStandManipulateEvent;
import org.bukkit.event.vehicle.VehicleDamageEvent;
import org.bukkit.event.vehicle.VehicleDestroyEvent;

/**
 * Lets a battlefield's water, lava, sand and gravel move, but nothing change outside the ground
 * that is put back afterwards. Fire spreads only when {@code war.yml} says so, and the town's item
 * frames, paintings, armour stands, animals, villagers and vehicles come to no harm.
 */
public final class GroundListener implements Listener {

  private final DemoWars wars;

  public GroundListener(DemoWars wars) {
    this.wars = wars;
  }

  /** The ground a war has hold of in {@code world}. */
  private Optional<Restore.Plot> in(World world) {
    return wars.plot().filter(plot -> plot.world().equals(world));
  }

  private void keepInside(Block block, Cancellable event) {
    in(block.getWorld())
        .filter(plot -> !plot.covers(block))
        .ifPresent(plot -> event.setCancelled(true));
  }

  @EventHandler(ignoreCancelled = true)
  void flow(BlockFromToEvent event) {
    keepInside(event.getToBlock(), event);
  }

  /** Water beyond the edge whose source was inside would run dry. */
  @EventHandler(ignoreCancelled = true)
  void dry(FluidLevelChangeEvent event) {
    keepInside(event.getBlock(), event);
  }

  @EventHandler(ignoreCancelled = true)
  void fall(EntityChangeBlockEvent event) {
    if (event.getEntity() instanceof FallingBlock) keepInside(event.getBlock(), event);
  }

  /** Ground that falls away leaves a hole like one a blast makes. */
  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void slip(EntityChangeBlockEvent event) {
    if (!(event.getEntity() instanceof FallingBlock) || event.getTo().isSolid()) return;
    wars.running()
        .filter(war -> war.world().equals(event.getBlock().getWorld()))
        .ifPresent(war -> war.arsenal().engineers().lost(List.of(event.getBlock())));
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void blast(EntityExplodeEvent event) {
    in(event.getLocation().getWorld())
        .ifPresent(plot -> event.blockList().removeIf(block -> !plot.covers(block)));
  }

  @EventHandler(ignoreCancelled = true)
  void dig(BlockBreakEvent event) {
    if (fighting(event.getPlayer())) keepInside(event.getBlock(), event);
  }

  @EventHandler(ignoreCancelled = true)
  void build(BlockPlaceEvent event) {
    if (fighting(event.getPlayer())) keepInside(event.getBlock(), event);
  }

  /** What hung on a block that went would drop, and be there twice once the ground is put back. */
  @EventHandler(ignoreCancelled = true)
  void crumble(BlockDestroyEvent event) {
    in(event.getBlock().getWorld())
        .filter(plot -> plot.keeps(event.getBlock()))
        .ifPresent(plot -> event.setWillDrop(false));
  }

  private boolean fighting(Player player) {
    return wars.running().filter(war -> war.has(player.getUniqueId())).isPresent();
  }

  @EventHandler(ignoreCancelled = true)
  void ignite(BlockIgniteEvent event) {
    switch (event.getCause()) {
      case SPREAD, LAVA -> smother(event.getBlock(), event);
      case FLINT_AND_STEEL, LIGHTNING, FIREBALL, ENDER_CRYSTAL, EXPLOSION, ARROW -> {}
    }
  }

  @EventHandler(ignoreCancelled = true)
  void burn(BlockBurnEvent event) {
    smother(event.getBlock(), event);
  }

  private void smother(Block block, Cancellable event) {
    if (!wars.fireSpreads() && in(block.getWorld()).isPresent()) event.setCancelled(true);
  }

  private void protect(Entity fixture, Cancellable event) {
    if (!Fixtures.is(fixture)) return;
    in(fixture.getWorld())
        .filter(plot -> plot.keeps(fixture.getLocation()))
        .ifPresent(plot -> event.setCancelled(true));
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void tearDown(HangingBreakEvent event) {
    protect(event.getEntity(), event);
  }

  @EventHandler(ignoreCancelled = true)
  void hang(HangingPlaceEvent event) {
    protect(event.getEntity(), event);
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void hurt(EntityDamageEvent event) {
    switch (event.getCause()) {
      // Whatever falls out of the world must not fall for ever.
      case VOID, KILL -> {}
      default -> spare(event.getEntity(), event);
    }
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void dent(VehicleDamageEvent event) {
    spare(event.getVehicle(), event);
  }

  @EventHandler(priority = EventPriority.LOWEST, ignoreCancelled = true)
  void wreck(VehicleDestroyEvent event) {
    spare(event.getVehicle(), event);
  }

  /** Keeps whoever does not fight from harm: nobody brings the dead back afterwards. */
  private void spare(Entity bystander, Cancellable event) {
    if (bystander instanceof Player) return;
    in(bystander.getWorld())
        .filter(plot -> plot.keeps(bystander.getLocation()))
        .filter(plot -> wars.running().flatMap(war -> war.side(bystander)).isEmpty())
        .ifPresent(plot -> event.setCancelled(true));
  }

  @EventHandler(ignoreCancelled = true)
  void swap(PlayerItemFrameChangeEvent event) {
    protect(event.getItemFrame(), event);
  }

  @EventHandler(ignoreCancelled = true)
  void undress(PlayerArmorStandManipulateEvent event) {
    protect(event.getRightClicked(), event);
  }
}
