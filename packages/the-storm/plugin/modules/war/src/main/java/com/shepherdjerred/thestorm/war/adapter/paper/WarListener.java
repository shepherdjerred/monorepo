package com.shepherdjerred.thestorm.war.adapter.paper;

import java.util.Optional;
import org.bukkit.World;
import org.bukkit.block.Container;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.EntityDamageByEntityEvent;
import org.bukkit.event.entity.EntityDamageEvent;
import org.bukkit.event.entity.ItemSpawnEvent;
import org.bukkit.event.entity.PlayerDeathEvent;
import org.bukkit.event.player.PlayerDropItemEvent;
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.event.player.PlayerQuitEvent;

/**
 * Holds a running war to its rules: no friendly fire but from blasts, players sit out instead of
 * dying, and nothing the town is made of can be carried off.
 */
public final class WarListener implements Listener {

  private final DemoWars wars;

  public WarListener(DemoWars wars) {
    this.wars = wars;
  }

  private Optional<DemoWar> in(World world) {
    return wars.running().filter(war -> war.world().equals(world));
  }

  /**
   * Blades and arrows spare their own side. Blasts hurt everyone in reach, whoever set them off.
   */
  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void friendlyFire(EntityDamageByEntityEvent event) {
    if (blast(event.getCause())) return;
    in(event.getEntity().getWorld())
        .ifPresent(war -> {
          var one = war.side(event.getDamager());
          var other = war.side(event.getEntity());
          if (one.isPresent() && one.equals(other)) event.setCancelled(true);
        });
  }

  private static boolean blast(EntityDamageEvent.DamageCause cause) {
    return cause == EntityDamageEvent.DamageCause.ENTITY_EXPLOSION
        || cause == EntityDamageEvent.DamageCause.BLOCK_EXPLOSION;
  }

  @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
  void fall(EntityDamageEvent event) {
    if (!(event.getEntity() instanceof Player player)) return;
    in(player.getWorld())
        .filter(war -> war.has(player.getUniqueId()) && !war.automaton(player.getUniqueId()))
        .filter(war -> event.getFinalDamage() >= player.getHealth())
        .ifPresent(war -> {
          event.setCancelled(true);
          war.fall(player);
        });
  }

  @EventHandler(priority = EventPriority.LOWEST)
  void automatonDies(PlayerDeathEvent event) {
    in(event.getEntity().getWorld())
        .filter(war -> war.automaton(event.getEntity().getUniqueId()))
        .ifPresent(war -> {
          event.getDrops().clear();
          event.setDroppedExp(0);
          event.deathMessage(null);
        });
  }

  @EventHandler(ignoreCancelled = true)
  void litter(ItemSpawnEvent event) {
    if (in(event.getEntity().getWorld()).isPresent()) event.setCancelled(true);
  }

  @EventHandler(ignoreCancelled = true)
  void drop(PlayerDropItemEvent event) {
    in(event.getPlayer().getWorld())
        .filter(war -> war.has(event.getPlayer().getUniqueId()))
        .ifPresent(war -> event.setCancelled(true));
  }

  @EventHandler
  void loot(PlayerInteractEvent event) {
    var block = event.getClickedBlock();
    if (block != null
        && event.getAction().isRightClick()
        && block.getState(false) instanceof Container
        && in(block.getWorld()).isPresent()) {
      event.setCancelled(true);
    }
  }

  @EventHandler
  void quit(PlayerQuitEvent event) {
    wars.running().ifPresent(war -> war.leave(event.getPlayer()));
  }
}
