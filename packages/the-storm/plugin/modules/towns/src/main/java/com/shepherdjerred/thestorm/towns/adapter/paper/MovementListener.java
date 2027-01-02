package com.shepherdjerred.thestorm.towns.adapter.paper;

import com.shepherdjerred.thestorm.core.players.VisitPass;
import com.shepherdjerred.thestorm.towns.domain.protection.Act;
import com.shepherdjerred.thestorm.towns.domain.protection.Action;
import com.shepherdjerred.thestorm.towns.domain.protection.Subject;
import com.shepherdjerred.thestorm.towns.domain.world.WorldEffect;
import io.papermc.paper.event.block.TargetHitEvent;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.entity.ProjectileHitEvent;
import org.bukkit.event.player.PlayerPortalEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.event.player.PlayerTeleportEvent;

/**
 * Projectiles hitting blocks (targets, buttons, plates, bells, pots, chorus, dripstone, campfires,
 * candles), arrivals by ender pearl, chorus fruit, portal and end gateway, and forgetting players
 * who leave.
 */
final class MovementListener implements Listener {

  private final Guard guard;
  private final BlockKinds kinds;
  private final VisitPass visits;

  MovementListener(Guard guard, BlockKinds kinds, VisitPass visits) {
    this.guard = guard;
    this.kinds = kinds;
    this.visits = visits;
  }

  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onProjectileHit(ProjectileHitEvent event) {
    impact(event);
  }

  /** A target block fires its own event after the hit; it follows the same rule. */
  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onTargetHit(TargetHitEvent event) {
    impact(event);
  }

  private void impact(ProjectileHitEvent event) {
    var block = event.getHitBlock();
    if (block == null) {
      return;
    }
    var act = kinds.impact(block.getType());
    if (act.isEmpty()) {
      return;
    }
    var projectile = event.getEntity();
    var land = guard.land(block);
    var culprit = guard.culprit(projectile);
    var allowed =
        culprit.isPresent()
            ? guard.permits(culprit.get(), act.get(), land)
            : Guard.flows(WorldEffect.PROJECTILE_IMPACT, guard.land(Origins.of(projectile)), land)
                && !breaksPlace(act.get(), land);
    if (!allowed) {
      event.setCancelled(true);
    }
  }

  /** A skeleton's stray arrow rings a place's bell, but leaves its pots whole. */
  private static boolean breaksPlace(
      Act act, com.shepherdjerred.thestorm.towns.domain.land.Land land) {
    return land.isPlace() && act.action() != Action.INTERACT;
  }

  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onTeleport(PlayerTeleportEvent event) {
    if (acceptedVisit(visits, event.getPlayer().getUniqueId(), event.getCause())) {
      return;
    }
    if (event.getCause() == PlayerTeleportEvent.TeleportCause.ENDER_PEARL
        && (guard.inBoundArena(event.getFrom()) || guard.inBoundArena(event.getTo()))) {
      event.setCancelled(!guard.arenaMovement(event.getPlayer(), event.getTo()));
      return;
    }
    var subject =
        switch (event.getCause()) {
          case ENDER_PEARL -> Subject.ENDER_PEARL;
          case CONSUMABLE_EFFECT -> Subject.CHORUS_FRUIT;
          default -> Subject.LOCATION;
        };
    var act = new Act(Action.TELEPORT_INTO, subject);
    if (!guard.permits(event.getPlayer(), act, guard.land(event.getTo()))) {
      event.setCancelled(true);
    }
  }

  /** Travelling by portal arrives like any teleport; a portal out cannot land in a town. */
  @EventHandler(priority = EventPriority.LOW, ignoreCancelled = true)
  void onPortal(PlayerPortalEvent event) {
    var act = new Act(Action.TELEPORT_INTO, Subject.LOCATION);
    if (!guard.permits(event.getPlayer(), act, guard.land(event.getTo()))) {
      event.setCancelled(true);
    }
  }

  /**
   * True when this plugin or command teleport spends an accepted-visit pass. Other causes leave the
   * pass armed for the landing that follows.
   */
  static boolean acceptedVisit(
      VisitPass visits, java.util.UUID player, PlayerTeleportEvent.TeleportCause cause) {
    return switch (cause) {
      case PLUGIN, COMMAND -> visits.consumePluginTeleport(player);
      default -> false;
    };
  }

  @EventHandler(priority = EventPriority.MONITOR)
  void onQuit(PlayerQuitEvent event) {
    if (!com.shepherdjerred.thestorm.core.players.Humans.isHuman(event.getPlayer())) return;
    guard.forget(event.getPlayer());
  }
}
