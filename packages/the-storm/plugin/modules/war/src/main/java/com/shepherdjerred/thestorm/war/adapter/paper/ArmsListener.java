package com.shepherdjerred.thestorm.war.adapter.paper;

import com.shepherdjerred.thestorm.war.domain.Side;
import java.util.Optional;
import org.bukkit.World;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Player;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.EntityDamageByEntityEvent;
import org.bukkit.event.entity.EntityDamageEvent;
import org.bukkit.event.entity.EntityDeathEvent;
import org.bukkit.event.entity.EntityExplodeEvent;
import org.bukkit.event.entity.EntityShootBowEvent;
import org.bukkit.event.entity.EntityTargetEvent;
import org.bukkit.event.entity.ProjectileHitEvent;
import org.bukkit.event.entity.ProjectileLaunchEvent;
import org.bukkit.event.player.PlayerInteractEntityEvent;
import org.bukkit.event.player.PlayerInteractEvent;
import org.bukkit.inventory.EquipmentSlot;

/** Puts bomb arrows, satchels, turrets and creatures to use in a running war. */
public final class ArmsListener implements Listener {

  private final DemoWars wars;

  public ArmsListener(DemoWars wars) {
    this.wars = wars;
  }

  private Optional<DemoWar> in(World world) {
    return wars.running().filter(war -> war.world().equals(world));
  }

  @EventHandler
  void use(PlayerInteractEvent event) {
    if (event.getHand() != EquipmentSlot.HAND) return;
    in(event.getPlayer().getWorld())
        .filter(war -> war.has(event.getPlayer().getUniqueId()))
        .ifPresent(war -> {
          if (event.getAction().isLeftClick()) {
            if (war.arsenal().adjust(event.getPlayer())) event.setCancelled(true);
            return;
          }
          if (war.arsenal().use(event.getPlayer(), event.getItem(), event.getInteractionPoint())) {
            event.setCancelled(true);
          }
        });
  }

  /** Somebody in the way is no reason for a whistle not to work. */
  @EventHandler
  void use(PlayerInteractEntityEvent event) {
    if (event.getHand() != EquipmentSlot.HAND) return;
    var player = event.getPlayer();
    in(player.getWorld())
        .ifPresent(war -> {
          var item = player.getInventory().getItemInMainHand();
          if (war.arsenal().use(player, item, event.getRightClicked().getLocation())) {
            event.setCancelled(true);
          }
        });
  }

  @EventHandler(priority = EventPriority.HIGHEST, ignoreCancelled = true)
  void shoot(EntityShootBowEvent event) {
    if (!(event.getEntity() instanceof Player player)) return;
    in(player.getWorld())
        .filter(war -> war.has(player.getUniqueId()))
        .filter(war -> !war.arsenal().shot(player, event.getBow(), event.getProjectile()))
        .ifPresent(war -> event.setCancelled(true));
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void launch(ProjectileLaunchEvent event) {
    if (!(event.getEntity().getShooter() instanceof Player shooter)) return;
    in(shooter.getWorld())
        .filter(war -> war.automaton(shooter.getUniqueId()))
        .ifPresent(war -> war.arsenal().loosed(event.getEntity(), shooter));
  }

  @EventHandler(ignoreCancelled = true)
  void land(ProjectileHitEvent event) {
    var arrow = event.getEntity();
    if (!(arrow.getShooter() instanceof Entity shooter)) return;
    in(arrow.getWorld()).ifPresent(war -> war.arsenal().landed(arrow, shooter));
  }

  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void blast(EntityExplodeEvent event) {
    in(event.getLocation().getWorld())
        .ifPresent(war -> {
          event.setYield(0);
          war.arsenal().blasts().spare(event.blockList());
          war.arsenal().engineers().lost(event.blockList());
        });
  }

  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void hurt(EntityDamageByEntityEvent event) {
    if (event.getCause() != EntityDamageEvent.DamageCause.ENTITY_EXPLOSION) return;
    in(event.getEntity().getWorld())
        .ifPresent(war -> event.setDamage(event.getDamage() * war.arsenal().blasts().harm()));
  }

  @EventHandler(ignoreCancelled = true)
  void target(EntityTargetEvent event) {
    var target = event.getTarget();
    if (target == null) return;
    in(event.getEntity().getWorld())
        .ifPresent(war -> {
          Optional<Side> one = war.side(event.getEntity());
          if (one.isPresent() && one.equals(war.side(target))) event.setCancelled(true);
        });
  }

  @EventHandler
  void die(EntityDeathEvent event) {
    in(event.getEntity().getWorld())
        .filter(war -> war.side(event.getEntity()).isPresent())
        .ifPresent(war -> {
          event.getDrops().clear();
          event.setDroppedExp(0);
        });
  }
}
